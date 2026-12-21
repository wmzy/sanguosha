// core/apply.ts — atom apply 管线核心。
// before hooks → validate → apply → emit event → after hooks → pending。
// 这是从 index.ts 提取的循环依赖枢纽替代品:消费者直接 import applyAtom 而非通过 index.ts。
import type {
  AppliedAtom,
  Atom,
  AtomAfterContext,
  AtomBeforeContext,
  AtomDefinition,
  AtomHookEntry,
  GameState,
  PendingResult,
  PendingSlot,
} from '../types';
import { applyAtom as applyAtomImpl, getAtomDef, resolveViewEvents } from './atom';
import {
  getAfterHooks,
  getBeforeHooks,
  getHookRevision,
  getJudgeModifierMap,
  hookGuardPasses,
} from './skill';
import { isHookSuppressed } from './skill-suppression';
import { assertCardInvariants } from '../util/invariants';
import { resolveTimeoutMs } from './timeout';
import {
  pushNotify,
  notifyStateChange,
  removePendingSlot,
  extractPendingTarget,
} from './notify';
import { topFrame, emptyFrame } from './frame';
import { beginRun, createSlotGroup, type SlotGroup } from './run-tracker';

// 非锁定技失效扩展点(skill-suppression.ts)提供,引擎核心不感知具体技能/标签。
// 提供者由各技能自行注册(义绝/界铁骑/界完杀 等),predicate 内部读自己的 tag/vars。

/** 多角色结算顺序排序(原则 §2.2b):从当前回合角色起按 ownerId 逆时针排列玩家 hook。
 *  系统级 hook(ownerId<0)非"角色",不受多角色原则约束,统一排在最后——保持既有
 *  "系统级 hook 最后执行"语义(延时锦囊判定在勇略等玩家技能之后、濒死/死亡检查在
 *  受伤害技能之后)。同一玩家的多个 hook 维持注册序(Array.sort 在 V8/Node 下稳定)。
 *
 *  历史:仅 '摸牌' before-hook 与 '伤害结算结束后' after-hook 做了逆时针排序,其余
 *  atom 一律按注册插入序(从 0 号座起)遍历,在 currentPlayerIndex≠0 时违反多角色
 *  结算原则——此处泛化到所有 atom。'伤害结算结束后' 原把系统级 hook(连环传导)排最前,
 *  经核实其传导/重置与玩家"伤害结算结束后"技能(遗计/节命/忘隙)无共享状态、且每次
 *  atom 仅命中单一目标玩家,系统级排前/排后功能等价,故统一为排最后。返回新数组,
 *  不修改注册表中的原数组。 */
function sortHooksCounterclockwise<T extends { ownerId: number }>(hooks: T[], state: GameState): T[] {
  if (hooks.length <= 1) return [...hooks];
  const cur = state.currentPlayerIndex;
  const n = state.players.length;
  return [...hooks].sort((a, b) => {
    const aSys = a.ownerId < 0;
    const bSys = b.ownerId < 0;
    if (aSys && bSys) return 0; // 系统级之间维持注册序
    if (aSys) return 1; // 系统级排最后
    if (bSys) return -1;
    return ((a.ownerId - cur + n) % n) - ((b.ownerId - cur + n) % n);
  });
}

interface HookOrderCache {
  hookRevision: number;
  currentPlayerIndex: number;
  playerCount: number;
  before: Map<string, AtomHookEntry[]>;
  after: Map<string, AtomHookEntry[]>;
}

/** 每个 state 一份排序缓存。键 = (hookRevision, currentPlayerIndex, players.length),按
 *  atomType 分开存 before/after 的「排序后、未过滤 hook 数组」;guard 过滤每次按当前
 *  atom 重新求值,不缓存过滤结果。注册表增删会递增 hookRevision 使缓存整体失效。 */
const hookOrderCaches = new WeakMap<GameState, HookOrderCache>();

function isFreshHookOrderCache(
  cache: HookOrderCache | undefined,
  hookRevision: number,
  currentPlayerIndex: number,
  playerCount: number,
): cache is HookOrderCache {
  if (!cache) return false;
  return (
    cache.hookRevision === hookRevision &&
    cache.currentPlayerIndex === currentPlayerIndex &&
    cache.playerCount === playerCount
  );
}

function getSortedHooks(
  state: GameState,
  phase: 'before' | 'after',
  atomType: string,
): AtomHookEntry[] {
  const hookRevision = getHookRevision(state);
  const currentPlayerIndex = state.currentPlayerIndex;
  const playerCount = state.players.length;
  let cache = hookOrderCaches.get(state);
  if (!isFreshHookOrderCache(cache, hookRevision, currentPlayerIndex, playerCount)) {
    cache = {
      hookRevision,
      currentPlayerIndex,
      playerCount,
      before: new Map(),
      after: new Map(),
    };
    hookOrderCaches.set(state, cache);
  }
  const table = phase === 'before' ? cache.before : cache.after;
  let sorted = table.get(atomType);
  if (!sorted) {
    const raw = phase === 'before'
      ? getBeforeHooks(state, atomType)
      : getAfterHooks(state, atomType);
    sorted = sortHooksCounterclockwise(raw, state);
    table.set(atomType, sorted);
  }
  return sorted;
}

/** 运行 after hooks:按多角色结算顺序(逆时针,系统级排最后)遍历。 */
async function runAfterHooks(state: GameState, atom: Atom): Promise<void> {
  // 排序结果来自缓存(全量未过滤);guard 每次按当前 atom 过滤得到新数组:
  // 被跳过的 hook 等价于 handler 首行提前 return(不占一次异步调用),存活 hook 维持相对顺序。
  const sortedHooks = getSortedHooks(state, 'after', atom.type).filter((h) =>
    hookGuardPasses(h.guard, state, h.ownerId, atom),
  );
  for (const h of sortedHooks) {
    // 界铁骑:目标本回合非锁定技失效 → 跳过非锁定技 hook
    if (isHookSuppressed(state, h.ownerId, h.skillId)) continue;
    const curFrame = topFrame(state) ?? emptyFrame();
    const afterCtx: AtomAfterContext = {
      state,
      atom,
      ownerId: h.ownerId,
      frame: curFrame,
      params: curFrame.params,
    };
    await h.handler(afterCtx);
  }
}

/** 运行判定改判钩子(鬼才/鬼道):从当前判定角色起,逆时针依次询问每个
 *  存活玩家的改判能力。在 判定牌生效前 atom 的 afterApply 阶段调用。
 *
 *  与普通 after-hook 的区别:遍历顺序不依赖 hook 注册序,而由判定目标座次
 *  逆时针推导,确保「改判方座次靠后于消费方也能生效」——旧实现挂在判定
 *  after-hook 靠注册序混排,改判方须座次靠前才能生效,此处彻底修正。
 */
export async function runJudgeModifiers(state: GameState): Promise<void> {
  // 从 atomStack 栈顶取当前 判定牌生效前 atom(afterApply 在 push 之后、pop 之前调用)
  const atom = state.atomStack[state.atomStack.length - 1];
  if (!atom) return;
  const player = (atom as { player?: number }).player;
  if (typeof player !== 'number') return;
  const modifiers = getJudgeModifierMap(state);
  if (modifiers.size === 0) return;
  const n = state.players.length;
  // 从判定目标起逆时针遍历(含目标自身:目标自带鬼才/鬼道也要问)
  for (let i = 0; i < n; i++) {
    const idx = (player - i + n) % n;
    const entry = modifiers.get(idx);
    if (!entry) continue;
    const p = state.players[idx];
    if (!p?.alive) continue;
    const curFrame = topFrame(state) ?? emptyFrame();
    const afterCtx: AtomAfterContext = {
      state,
      atom,
      ownerId: entry.ownerId,
      frame: curFrame,
      params: curFrame.params,
    };
    await entry.handler(afterCtx);
  }
}

/** 把 slot 的回应结果写回等待型 atom(纯内存运行期字段,PendingResult 的语义见 types/atom.ts)。
 *  Atom 联合里只有等待型成员声明了 result,经此窄化写入——调用方从 applyAtom 的返回值读。 */
function setPendingResult(atom: Atom, result: PendingResult): void {
  (atom as Atom & { result?: PendingResult }).result = result;
}

/** 等待型 atom 的挂起与收尾(def.pending 必存在):创建 PendingSlot(单 target)或多个
 *  slot(并行选将多 target)并 await 全部 resolve,把各 slot 的回应结果写回对应等待型
 *  atom 的 result,之后按序跑 afterApply → 技能 after hooks → def.afterHooks。在
 *  atomHistory.push 之后调用;closeStack 与不变量检查由 applyAtomAsync 统一收尾。 */
async function awaitPendingResolution(
  state: GameState,
  atom: Atom,
  def: AtomDefinition,
): Promise<void> {
  const pending = def.pending!;
  // 等待型 atom:创建 PendingSlot(单 target) 或多个 slot(并行选将多 target)。
  // parallelSplit 声明在 atom 定义上,引擎不再硬编码 type 偏序。
  let targets: number[];
  let slotAtoms: Atom[];
  const splits = def.parallelSplit?.(atom);
  if (splits && splits.length > 0) {
    // 并行型:拆出多个 slotAtom,各自类型不同(如 请求回应/选将询问),用各自的 def
    targets = splits.map((s) => s.target);
    slotAtoms = splits.map((s) => s.slotAtom);
  } else {
    // 单 target:原样
    targets = [extractPendingTarget(atom)];
    slotAtoms = [atom];
  }

  // 卡牌回应型 atom 的响应可用性预检(skip/silent/normal)。
  //   skip   —— target 手牌为 0:不创建任何 slot、无延时,Promise.all([]) 立即继续。
  //             父流程(如杀的结算)看到处理区无响应牌 → 正常结算。
  //   silent —— target 有手牌但无匹配牌:创建短延时 slot(silentDelayMs,不走 timeoutSec),
  //             target 不被询问(toViewEvents/applyView 给 target 观察型 pending)。
  //   null   —— 正常询问。
  // 预检在 apply→emit event→after hooks 之后、创建 slot 之前,与 toViewEvents 看到同一份 state。
  const pre = pending.preResolve?.(state, atom) ?? null;
  const isSkip = pre === 'skip';
  const silentDelayMs =
    !isSkip && pre && typeof pre === 'object' ? pre.delayMs : undefined;

  if (isSkip) {
    // 不创建 slot:仍需广播已 emit 的 event(skip 模式 applyView 不设置 pending)。
    // 无人被问 = 无回应:等待方读到的 result 与超时同为 null。
    for (const slotAtom of slotAtoms) setPendingResult(slotAtom, null);
    notifyStateChange(state);
  } else {
    // 并行多 target 时先整体检查覆盖冲突:任一 target 冲突都在创建任何 slot 之前抛错,
    // 避免先创建的前几个 slot 留下定时器 / 半创建状态。
    for (let i = 0; i < slotAtoms.length; i++) {
      assertPendingSlotWritable(state, targets[i], slotAtoms[i]);
    }
    const slotPromises: Promise<PendingSlot>[] = [];
    // 并行 slot 共用一个挂起组:全部创建后当前执行链转入 suspended,
    // 最后一个 slot resolve 时同步恢复 active(见 run-tracker.ts)。
    const group = createSlotGroup(state, slotAtoms.length);
    for (let i = 0; i < slotAtoms.length; i++) {
      const slotAtom = slotAtoms[i];
      const slotTarget = targets[i];
      // 每个 slot 用自己 atom type 对应的 def(并行选将→选将询问)
      const slotDef = slotAtom.type !== atom.type ? getAtomDef(slotAtom.type) : def;
      slotPromises.push(
        createAndAwaitSlot(state, slotAtom, slotDef, slotTarget, group, silentDelayMs),
      );
    }
    group.suspend();
    const slots = await Promise.all(slotPromises);
    // 回应结果回到等待方:dispatch 在 execute 成功后写 slot.result(= message.params);
    // 超时 / 跳过 / execute 抛错时 slot.result 保持 undefined → 归一为 null。
    // 并行 slot 各自写回自己的 slotAtom(每个 slotAtom 携带自己的 result)。
    for (let i = 0; i < slotAtoms.length; i++) {
      setPendingResult(slotAtoms[i], slots[i].result ?? null);
    }
  }

  // 等待型 atom:技能 after hooks 和 def.afterHooks 都在 pending resolve 之后跑
  // ——这样贯石斧/青龙偃月刀等技能能在看到 P2 出完闪/不出后再做决策。
  if (def.afterApply) await def.afterApply(state, atom);
  await runAfterHooks(state, atom);

  if (def.afterHooks) {
    def.afterHooks(state, atom);
  }
}

/**
 * 应用一个 atom:走完整 pipeline(before hooks → validate → apply → emit event → after hooks → pending)。
 * 等待型 atom 的 Promise 会挂起直到回应/超时;resolve 后返回值上的 `result` 是本次回应结果
 * (respond/主动动作 execute 成功后的 params;超时/跳过/preResolve skip/execute 抛错为 null),
 * 等待方直接读返回值,不经 state.localVars 中继(见 PendingResult)。
 *
 * 返回**折叠后真正被应用的 atom**:before hook 的 modify 已逐个叠加,调用方直接从返回值读终值
 * (如伤害时机的 amount/source),不经 state 中转。被 before hook cancel 时返回 null——atom 没有
 * 进入 validate/apply/after,调用方按「未应用」处理。
 *
 * 泛型 A 的依据:hook 的 modify 约定为 `{ ...ctx.atom, <字段>: 新值 }`(只改字段不改 type),
 * 故折叠结果仍是 A。
 *
 * 时序契约:无 hook、非等待型的 atom 由 tryApplySync 在**本次调用返回之前**跑完整条管线
 * (调用方 `void applyAtom(...)` 后立即读 state / buildView 依赖它);其余 atom 交给
 * applyAtomAsync,其首个真实 await 之前的段同样同步执行。抛错(validate 失败 / 不变量)
 * 只以 rejected promise 出现,绝不同步抛——fire-and-forget 调用方靠 `.catch` 接住。
 */
export function applyAtom<A extends Atom>(
  state: GameState,
  atom: A,
): Promise<AppliedAtom<A> | null> {
  try {
    const fast = tryApplySync(state, atom);
    if (fast.done) return Promise.resolve(fast.result as AppliedAtom<A> | null);
  } catch (error) {
    return Promise.reject(error);
  }
  return applyAtomAsync(state, atom) as Promise<AppliedAtom<A> | null>;
}

/** 同步提交段:validate → resolveViewEvents → apply → seq++/atomHistory.push。
 *  两条管线(tryApplySync / applyAtomAsync)共用,保持完全一致的错误文案、时间戳与入队顺序。
 *  必须保持纯同步(不得改 async/无内部 await):tryApplySync 的零挂起时序契约依赖它。 */
function commitAtomSync(state: GameState, atom: Atom, def: AtomDefinition): void {
  const error = def.validate(state, atom);
  if (error !== null) {
    throw new Error(`applyAtom validate 失败: ${atom.type} → ${error}`);
  }

  // toViewEvents 必须在 apply 之前调用——此时 state 尚未变更
  const viewEvents = resolveViewEvents(state, atom);

  applyAtomImpl(state, atom);

  // seq 在每次 push atomHistory 前递增:一次 dispatch 内可能有多个 applyAtom
  // (如 respond → 分配武将 → 并行选将),它们必须有各自唯一的 seq,
  // 否则 broadcastNewState 的水位过滤会跳过同 seq 的后续事件(选将 bug 根因)。
  state.seq += 1;
  state.atomHistory.push({
    kind: 'atom',
    seq: state.seq,
    timestamp: state.clock.now() - state.startedAt,
    atom,
    viewEvents,
  });
}

/**
 * 无 hook、非等待型 atom 的同步快速路径:整条管线在一次调用内同步跑完,不产生任何微任务让出。
 *
 * 这是「零挂起」时序契约的出处(此前只靠「折叠循环不得抽出 helper」的注释约定维持,
 * 重构时被悄悄破坏过)。契约是显式代码后,applyAtomAsync 可以放心重构。
 *
 * 资格判定在任何状态变更之前完成;不满足则返回 { done: false } 且什么都没动,交给完整管线:
 *   - 有 before hook:hook 可 modify/cancel,必须等它 resolve;
 *   - 有 after hook / def.afterApply:apply 之后还有异步结算;
 *   - 等待型(def.pending):要挂起到回应/超时。
 * 各步骤与完整管线在该情形下的同步段逐项同序(见 applyAtomAsync)。
 */
function tryApplySync<A extends Atom>(
  state: GameState,
  atom: A,
): { done: true; result: A | null } | { done: false } {
  const def = getAtomDef(atom.type);
  if (
    getBeforeHooks(state, atom.type).length > 0 ||
    getAfterHooks(state, atom.type).length > 0 ||
    def.pending !== undefined ||
    def.afterApply !== undefined
  ) {
    return { done: false };
  }

  state.atomStack.push(atom);
  try {
    commitAtomSync(state, atom, def);

    // 非等待型 atom:push 后立即广播
    notifyStateChange(state);
    // atom 自身的后处理(完整管线里排在技能 after hooks 之后;此处没有 after hook)
    def.afterHooks?.(state, atom);
    // 正常完成路径:受 state.assertInvariants 开关保护,护栏「同一张牌出现在多个区」的重复 bug。
    if (state.assertInvariants) assertCardInvariants(state);
    return { done: true, result: atom };
  } finally {
    const index = state.atomStack.lastIndexOf(atom);
    if (index >= 0) state.atomStack.splice(index, 1);
  }
}

/**
 * 完整管线(tryApplySync 判定不满足快速路径时进入):首个真实 await 之前的段同步执行,
 * 等待型 atom 的 Promise 会挂起直到回应/超时。返回值语义见 applyAtom。
 */
async function applyAtomAsync<A extends Atom>(state: GameState, atom: A): Promise<A | null> {
  state.atomStack.push(atom);
  let stackClosed = false;
  const closeStack = () => {
    if (stackClosed) return;
    stackClosed = true;
    const index = state.atomStack.lastIndexOf(atom);
    if (index >= 0) state.atomStack.splice(index, 1);
  };
  try {
    // before 阶段:折叠(folding)语义。hooks 按多角色结算顺序(逆时针,系统级排最后)依次跑,
    // 每个 hook 可 pass/modify/cancel。modify 叠加(藤甲-1 后白银狮子看到减过的值);
    // cancel 终止(仁王盾/检测有效性 cancel 后后续 hook 不跑,atom 不进入 validate/apply/after)。
    // 无 hook 的 atom 已在入口被 tryApplySync 同步处理,不会走到这里;本循环只在确有
    // before hook 时才执行,`await h.handler` 是真实挂起点,循环体可以重构。但不得无条件
    // 包进 `await helper(...)`:仅有 after hook / afterApply / pending 的 atom 不经过本循环
    // 也走本函数,它们要求首个真实 await 之前的段(validate / apply / atomHistory 入队 /
    // slot 创建)不让出微任务(tests/engine/sync-timing-contract.test.ts 守住)。
    let current: Atom = atom;
    let cancelled = false;
    const hooks = getSortedHooks(state, 'before', atom.type);
    for (const h of hooks) {
      // 界铁骑:目标本回合非锁定技失效 → 跳过非锁定技 hook
      if (isHookSuppressed(state, h.ownerId, h.skillId)) continue;
      // 注册级守卫按「当前折叠后的 atom」判定:handler 看到的 ctx.atom 就是 current,
      // 前序 hook modify 过的字段(如 target)必须已被看到
      if (!hookGuardPasses(h.guard, state, h.ownerId, current)) continue;
      const frame = topFrame(state) ?? emptyFrame();
      const beforeCtx: AtomBeforeContext = {
        state,
        atom: current,
        ownerId: h.ownerId,
        frame,
        params: frame.params,
      };
      const result = await h.handler(beforeCtx);
      if (result === undefined) continue; // void = pass(向后兼容)
      if (result.kind === 'cancel') {
        cancelled = true;
        break;
      }
      if (result.kind === 'modify') {
        current = result.atom;
      } // 后续 hook + validate + apply 用新值
    }

    if (cancelled) {
      closeStack();
      // cancel 非静默:推 notify 事件让前端感知(技能可据此显示"伤害被取消"/"目标无效")
      pushNotify(state, { skillId: '', eventType: 'atomCancelled', data: { atomType: atom.type } });
      notifyStateChange(state);
      return null; // 被 before hook cancel(如仁王盾:目标无效)
    }

    const def = getAtomDef(current.type);
    commitAtomSync(state, current, def);

    if (def.pending) {
      await awaitPendingResolution(state, current, def);

      closeStack();
      // 正常完成路径(等待型 atom):受 state.assertInvariants 开关保护,护栏牌重复 bug。
      // cancel/validate 失败路径不检查(状态已回滚)。
      if (state.assertInvariants) assertCardInvariants(state);
      return current as A;
    }

    // 非等待型 atom:push 后立即广播。必须在 after hooks 之前——after hooks 内
    // 嵌套的 applyAtom 会各自广播并推进 seq,若此处延后到 after hooks 之后才广播,
    // 当前 atom(seq 较小)会被 broadcastNewState 的水位过滤(sinceSeq)吞掉。
    // (等待型 atom 不在此广播——其 notifyStateChange 由 createAndAwaitSlot 在
    // pendingSlots.set 之后触发,确保 buildView.pending 已含候选将等 slot 数据。)
    notifyStateChange(state);
    // afterApply:apply+广播之后、技能 after hooks 之前的「就地改写」阶段。
    // 典型:判定 atom 在此触发改判钩子(鬼才/鬼道),改判完成后消费方 after hook 读到的即为最终牌。
    if (def.afterApply) await def.afterApply(state, current);
    // 非等待型 atom:技能 after hooks 立即跑(原顺序)
    await runAfterHooks(state, current);

    // atom 自身的后处理(在技能 after hooks 之后):如判定牌从处理区移入弃牌堆
    if (def.afterHooks) {
      def.afterHooks(state, current);
    }

    closeStack();
    // 正常完成路径(非等待型 atom):受 state.assertInvariants 开关保护,护栏「同一张牌出现在多个区」的重复 bug。
    if (state.assertInvariants) assertCardInvariants(state);
    return current as A;
  } finally {
    closeStack();
  }
}

/** 写入 pendingSlots 前的覆盖不变量:同一 target 已有活跃等待槽时拒绝覆盖(旧槽非本 slot,
 *  且既未 pause 也未 timeout)。允许覆盖的两类合法场景:
 *   - paused:dispatch 启动 respond execute 前先 pause 旧槽,execute 内可能为同座次创建新询问;
 *   - isTimeout:超时 onTimeout 编排期间旧槽仍在 map 中,finally 才删除。
 *  冲突抛错发生在任何副作用(slot 入 map / 定时器 / run-tracker)之前,不留半创建槽。 */
function assertPendingSlotWritable(state: GameState, target: number, atom: Atom): void {
  const existing = state.pendingSlots.get(target);
  if (!existing) return;
  if (existing.isPaused || existing.isTimeout) return;
  throw new Error(
    `pendingSlots 覆盖冲突:target=${target} 旧 atom.type=${existing.atom.type} 新 atom.type=${atom.type}`,
  );
}

/** 为单个 target 创建 PendingSlot 并 await 到它 resolve;resolve 值为该 slot(调用方
 *  awaitPendingResolution 读 slot.result 写回等待型 atom)。
 *  silentDelayMs:卡牌回应 silent 模式下的固定短延时(不走 timeoutSec 缩放)。
 *  undefined = 正常(走 resolveTimeoutMs)。 */
function createAndAwaitSlot(
  state: GameState,
  atom: Atom,
  def: AtomDefinition,
  target: number,
  group: SlotGroup,
  silentDelayMs?: number,
): Promise<PendingSlot> {
  // 在任何副作用(slot 构造 / 定时器 / pendingSlots 写入 / run-tracker)之前检查。
  assertPendingSlotWritable(state, target, atom);
  return new Promise<PendingSlot>((resolve) => {
    const pending = def.pending!;
    const atomTimeout = (atom as Record<string, unknown>).timeout;
    const timeoutSec = typeof atomTimeout === 'number' ? atomTimeout : pending.timeout;
    // 应用房间配置的 timeoutSec(0=无限)。
    // 广播型 pending(target<0,如无懈可击)在无限时仍使用 base timeout,避免死锁。
    // silent 模式直接用 silentDelayMs(固定短延时,不走房间配置),与其他人看到的短暂停顿一致。
    const isBroadcast = target < 0;
    const timeoutMs =
      silentDelayMs ?? resolveTimeoutMs(state, timeoutSec, isBroadcast);
    let resolveCalled = false;
    let timedOut = false;
    let paused = false;
    let claimed = false;
    // 超时定时器句柄;schedule/fireTimeoutNow 定义后赋值(此前不可能触发 cancel)。
    let cancelTimer: () => void;
    const safeResolve = () => {
      if (resolveCalled) return;
      resolveCalled = true;
      cancelTimer();
      // 先同步恢复挂起链的 active 计数,再让 promise 续体入队:
      // 回应 execute 结束(-1)与父 execute 恢复(+1)之间 active 不会假归零。
      group.slotResolved();
      resolve(slot);
    };
    const slot: PendingSlot = {
      atom,
      definition: def,
      startTime: state.clock.now() - state.startedAt,
      deadline: state.clock.now() - state.startedAt + timeoutMs,
      resolvedTimeoutMs: timeoutMs,
      createdSeq: state.seq,
      isBlocking: pending.isBlocking !== false,
      resolve: safeResolve,
      get isTimeout() {
        return timedOut;
      },
      get isPaused() {
        return paused;
      },
      pause() {
        if (timedOut) return;
        paused = true;
        cancelTimer();
      },
      get isClaimed() {
        return claimed;
      },
      claim() {
        if (resolveCalled || timedOut || paused || claimed) return false;
        claimed = true;
        return true;
      },
      releaseClaim() {
        if (!resolveCalled && !timedOut && !paused) claimed = false;
      },
      // 换时钟(switchClock)后把定时器重挂到新时间源:剩余时长按 deadline 推导,
      // 已过期的按 0 延时立即触发。与 fireTimeoutNow 的前置条件保持一致:
      //   · timedOut / resolveCalled:结局已定,定时器已取消,重挂会让已消亡的 slot 再次触发超时;
      //   · paused:dispatch 已让 respond execute 独占推进,定时器被显式取消;
      //   · claimed:claim 只存在于 dispatch 同步校验段内(其间无 await),稳定点上不会出现;
      //     若在此期间触发,fireTimeoutNow 会直接返回并白白消耗掉这次超时,故同样不重挂。
      reschedule() {
        if (timedOut || resolveCalled || paused || claimed) return;
        cancelTimer();
        const remaining = Math.max(0, slot.deadline - (state.clock.now() - state.startedAt));
        cancelTimer = state.clock.schedule(remaining, fireTimeoutNow);
      },
    };
    const fireTimeoutNow = async (): Promise<void> => {
      if (state.pendingSlots.get(target) !== slot) return;
      if (paused || claimed || timedOut || resolveCalled) return;
      timedOut = true;
      cancelTimer();
      // 运行时钩子:通知 session 本次超时(连续超时统计 → AFK 托管)。广播型 target<0
      // 也会上报;消费者自行忽略。
      state.onPendingTimeout?.(target);
      // 超时编排本身是一个 run:onTimeout 里的 applyAtom 可能再挂新 slot,
      // 在 safeResolve 恢复父链之后才结束,期间 active 不归零。
      const endRun = beginRun(state);
      try {
        // 超时行为:调用 atom 定义的 onTimeout 编排函数。
        // 内部可自由编排 applyAtom(支持多步操作),每个 applyAtom 走完整 pipeline(hooks 正常触发)。
        // 业务逻辑(弃牌超时/选将超时/出牌超时等)由各自 atom 定义声明,引擎核心只管调度。
        await pending.onTimeout(state, atom);
        notifyStateChange(state);
      } catch (raw) {
        // 超时编排抛错:fireTimeoutNow 由定时器/ fireTimeout 驱动,若继续向外抛会变成
        // unhandled rejection。归一为 Error 后按可恢复性上报:先 onError(记录),
        // 再 onFatalError(执行链已无法恢复的致命错误)。
        const error = raw instanceof Error ? raw : new Error(String(raw));
        state.onError?.(error);
        state.onFatalError?.(error);
      } finally {
        // 错误恢复边界(非防御性编程):onTimeout 内部编排若抛错,引擎状态已不可信,
        // 但仍必须清理 pendingSlots + resolve 父 execute 的 Promise,否则 execute
        // 永远 await → 游戏死锁。异常已在上方 catch 归一后经 onError/onFatalError 上报。
        removePendingSlot(state, slot, target);
        safeResolve();
        endRun();
      }
    };
    slot._fireTimeoutNow = fireTimeoutNow;
    cancelTimer = state.clock.schedule(timeoutMs, fireTimeoutNow);

    // 存入 pendingSlots Map(按 target 索引)。不同 target 的 slot 共存,各自独立 resolve。
    state.pendingSlots.set(target, slot);
    notifyStateChange(state);
  });
}

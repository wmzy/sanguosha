// core/skill.ts — action/hook 注册表 CRUD + state-bound 注册表(WeakMap 外挂)。
//
// 纯注册表操作:registerAction / registerBeforeHook / registerAfterHook /
// registerJudgeModifier / declareAlternativeResponse + 对应的查询/清理。
// 模块加载与实例生命周期(instantiateSkill / unloadSkillInstance / moduleCache)
// 已迁至 skills/lifecycle.ts,该处可直接 import skillLoaders 与 cardEffectMap,
// 无需 service locator setter。
//
// 注册表通过 WeakMap 外挂在 GameState 上,实现 state 隔离 = 注册表隔离。
// 这消除了模块级全局状态导致的跨对局泄漏(如 流离 hook 残留错误触发)。

import type {
  ActionEntry,
  Atom,
  AtomAfterContext,
  AtomBeforeContext,
  AtomHookEntry,
  AtomName,
  AtomOfName,
  GameState,
  HookGuard,
  HookResult,
  Json,
  ParamSchema,
  PendingSlot,
} from '../types';
import { TARGET_SYSTEM } from '../types';
import { isTrickBlocked } from '../rules/trick-quota';
import { trackRegistration } from './registration-scope';

// ─── state-bound 注册表(WeakMap 外挂) ────────────────────────

/** 替代回应能力声明:技能在 onInit 中通过 declareAlternativeResponse 注册,
 *  声明其拥有者能在指定 atom 类型(可选 requestType)下用非字面牌回应。
 *  hasAlternativeResponse 查此表(替代旧的硬编码技能名单)。
 *  所有提供替代回应路径的技能(转化/转交/action 型)都必须在此声明;只改候选 filter 或 cancel
 *  询问的 before-hook(完杀/界禁酒/界潜袭 等)不声明——hasAlternativeResponse 不再扫描 hook。 */
export interface AltResponseDecl {
  ownerId: number;
  atomType: string;
  /** 仅 '请求回应' 时有意义,如 '桃/求桃'。缺省=匹配该 atomType 的所有 requestType。 */
  requestType?: string;
}

interface SkillRegistry {
  actions: Map<string, ActionEntry>;
  beforeHooks: Map<string, AtomHookEntry[]>;
  afterHooks: Map<string, AtomHookEntry[]>;
  /** 判定改判钩子:key=ownerId(座次),每玩家至多一个改判能力(鬼才/鬼道)。
   *  由 判定 atom 的 afterApply 阶段遍历触发,与普通 after hook 解耦。 */
  judgeModifiers: Map<number, AtomHookEntry>;
  /** 技能 isLocked 元数据(实例化时写入):skillId → isLocked。
   *  供 skill-suppression 查询(锁定技不受"非锁定技失效"影响)。 */
  lockedSkills: Map<string, boolean>;
  /** 替代回应能力声明表(技能就近注册)。 */
  altResponseDecls: AltResponseDecl[];
  /** before/after hook 注册表修订号:任何增删都递增,供排序缓存失效判定。 */
  hookRevision: number;
}

/** state → 注册表的外挂映射。WeakMap 随 state 自动 GC,无需手动清理。 */
const registries = new WeakMap<GameState, SkillRegistry>();

/** 取(或懒创建)state 绑定的注册表。 */
function getRegistry(state: GameState): SkillRegistry {
  let r = registries.get(state);
  if (!r) {
    r = {
      actions: new Map(),
      beforeHooks: new Map(),
      afterHooks: new Map(),
      judgeModifiers: new Map(),
      lockedSkills: new Map(),
      altResponseDecls: [],
      hookRevision: 0,
    };
    registries.set(state, r);
  }
  return r;
}

function actionKey(skillId: string, ownerId: number, actionType: string): string {
  return `${skillId}:${ownerId}:${actionType}`;
}

// ─── pending slot / validateUseCard 等只读 helper(state 参数已有,无需改注册表) ───

/** 查找某玩家的活跃 pending slot。
 *  查找顺序:ownerId 阻塞型精确匹配 → 广播型(target<TARGET_SYSTEM) → 唯一活跃 slot(兜底)。
 *  无匹配返回 undefined。
 *
 *  ownerId 精确匹配仅接受阻塞型 slot:出牌窗口是非阻塞 pending(key=出牌者座次),
 *  若不排除,出牌者 respond 广播型无懈可击时第一步 get(ownerId) 会误命中出牌窗口
 *  而非无懈广播 slot(key=-2),导致无懈 validate 误判「当前不是无懈窗口」→ 出牌者本人
 *  无法 respond 无懈(含反无懈)。无懈是广播型,目标是锦囊牌本身,不应与使用者玩家绑定。 */
export function findPendingSlot(state: GameState, ownerId: number): PendingSlot | undefined {
  // 1. ownerId 精确匹配,仅限阻塞型 slot(排除出牌窗口等非阻塞 pending)。
  const direct = state.pendingSlots.get(ownerId);
  if (direct?.isBlocking) return direct;
  // 2. 广播型 slot(target<TARGET_SYSTEM,如无懈可击):所有玩家共用一个 slot。
  for (const s of state.pendingSlots.values()) {
    const t = (s.atom as { target?: unknown }).target;
    if (typeof t === 'number' && t < TARGET_SYSTEM) return s;
  }
  // 3. 唯一活跃 slot 兜底:仅当只剩一个且属于请求者(不误匹配其他玩家的出牌窗口等)。
  if (state.pendingSlots.size === 1) {
    const only = state.pendingSlots.values().next();
    if (!only.done) {
      const slot = only.value;
      const target =
        (slot.atom as { target?: number }).target ?? (slot.atom as { player?: number }).player;
      return typeof target === 'number' && target === ownerId ? slot : undefined;
    }
  }
  return undefined;
}

/** 是否存在阻塞型 pending——即需要玩家先回应的询问(询问闪/杀/无瓣/弃牌等)。
 *  非阻塞型 pending(出牌阶段的 出牌窗口)不阻止玩家出牌/用技,不计入此判断。
 *  判断依据是 slot.isBlocking 字段,由 atom 定义的 pending.isBlocking 声明。
 *  validateUseCard 和 end action 用此函数替代旧的 pendingSlots.size > 0 检查。 */
export function hasBlockingPending(state: GameState): boolean {
  for (const slot of state.pendingSlots.values()) {
    if (slot.isBlocking) return true;
  }
  return false;
}

/** 出牌阶段使用牌 action 的通用 validate,覆盖 90% 的 use 场景。
 *  检查:自己回合、出牌阶段、无阻塞型 pending、存活、手牌中有牌。
 *  返回 null=通过,字符串=拒绝理由。skills 可在此之上追加校验。
 *  @param opts.cardName 需要的卡牌名称。缺省则不校验牌名。
 *  @param opts.requireTarget 是否需要非空 targets 数组。缺省则不校验目标。 */
export function validateUseCard(
  state: GameState,
  ownerId: number,
  params: Record<string, Json>,
  opts?: { cardName?: string; requireTarget?: boolean },
): string | null {
  if (state.currentPlayerIndex !== ownerId) return '不是你的回合';
  if (state.phase !== '出牌') return '不是出牌阶段';
  if (hasBlockingPending(state)) return '当前有等待响应';
  const self = state.players[ownerId];
  if (!self.alive) return '你已死亡';
  const cardId = params.cardId as string | undefined;
  if (!cardId) return 'cardId required';
  if (!self.hand.includes(cardId)) return '牌不在手牌中';
  if (opts?.cardName && state.cardMap[cardId]?.name !== opts.cardName)
    return `不是${opts.cardName}`;
  // 普通锦囊牌阻断器(界简雍·巧说没赢后本回合禁用锦囊)。
  // 仅对普通锦囊牌生效(延时锦囊走 乐不思蜀/兵粮寸断 等独立技能,响应锦囊=无懈可击
  // 由 respond 路径出,不走 use)。普通锦囊牌 = type='锦囊牌' 且 trickSubtype !== '延时锦囊'/'响应锦囊'。
  const card = state.cardMap[cardId];
  if (
    card?.type === '锦囊牌' &&
    card.trickSubtype !== '延时锦囊' &&
    card.trickSubtype !== '响应锦囊' &&
    isTrickBlocked(state, ownerId)
  ) {
    return '本回合不能使用锦囊牌';
  }
  if (opts?.requireTarget) {
    const targets = params.targets as number[] | undefined;
    if (!Array.isArray(targets) || targets.length === 0) return 'target required';
  }
  return null;
}

// ─── 实例级注册表(action + hook,state-bound) ──────────────────

export function registerActionEntry(state: GameState, entry: ActionEntry): void {
  const k = actionKey(entry.skillId, entry.ownerId, entry.actionType);
  getRegistry(state).actions.set(k, entry);
  // 记账放在原语上:registerAction 与直接调用本函数的技能(如 开局)在 onInit 作用域内同此路径。
  trackRegistration(state, () =>
    unregisterActionEntry(state, entry.skillId, entry.ownerId, entry.actionType),
  );
}

export function findActionEntry(
  state: GameState,
  skillId: string,
  ownerId: number,
  actionType: string,
): ActionEntry | undefined {
  return getRegistry(state).actions.get(actionKey(skillId, ownerId, actionType));
}

export function unregisterActionEntry(
  state: GameState,
  skillId: string,
  ownerId: number,
  actionType: string,
): void {
  getRegistry(state).actions.delete(actionKey(skillId, ownerId, actionType));
}

export function unregisterActionsForInstance(
  state: GameState,
  skillId: string,
  ownerId: number,
): void {
  const reg = getRegistry(state);
  const prefix = `${skillId}:${ownerId}:`;
  for (const key of [...reg.actions.keys()]) {
    if (key.startsWith(prefix)) reg.actions.delete(key);
  }
  // 同实例的 before/after hook 也必须清理,否则 instantiateSkill 重注册时
  // 老 hook 仍挂在注册表里,与新 hook 同时触发 → 重复结算。
  let hooksChanged = false;
  for (const list of [reg.beforeHooks, reg.afterHooks]) {
    for (const [atomType, arr] of list) {
      const filtered = arr.filter((e) => !(e.skillId === skillId && e.ownerId === ownerId));
      if (filtered.length === arr.length) continue;
      hooksChanged = true;
      if (filtered.length === 0) list.delete(atomType);
      else list.set(atomType, filtered);
    }
  }
  if (hooksChanged) reg.hookRevision += 1;
  // 同实例的改判钩子也需清理(按 ownerId 键)
  const jm = reg.judgeModifiers.get(ownerId);
  if (jm?.skillId === skillId) reg.judgeModifiers.delete(ownerId);
}

/** 无命中时返回的共享空数组。调用方只读,不得 push/splice。 */
const EMPTY_HOOKS: AtomHookEntry[] = [];

export function getBeforeHooks(state: GameState, atomType: string): AtomHookEntry[] {
  return getRegistry(state).beforeHooks.get(atomType) ?? EMPTY_HOOKS;
}

export function getAfterHooks(state: GameState, atomType: string): AtomHookEntry[] {
  return getRegistry(state).afterHooks.get(atomType) ?? EMPTY_HOOKS;
}

/** 当前 state 的 before/after hook 注册表修订号(任何增删都会递增)。排序缓存据此失效。 */
export function getHookRevision(state: GameState): number {
  return getRegistry(state).hookRevision;
}

/** 取判定改判钩子表(key=ownerId 座次)。由 判定 atom 的 afterApply 阶段遍历调用。 */
export function getJudgeModifierMap(state: GameState): Map<number, AtomHookEntry> {
  return getRegistry(state).judgeModifiers;
}

/** 按 ownerIs 路径读 atom 上的「事件主体」座次;字段缺失返回 undefined(= 不匹配)。
 *  Atom 联合无公共基类,各成员按需声明 target/source/player/initiator,故逐路径以 in 收窄读取;
 *  ZoneLoc 仅「手牌」变体带 player(牌堆/弃牌堆/处理区无归属玩家),'获得' 的 from 是来源玩家座次
 *  (number)而非 ZoneLoc——'from.player' 只认「手牌」的 from.player。 */
function readEventOwner(atom: Atom, path: NonNullable<HookGuard['ownerIs']>): unknown {
  switch (path) {
    case 'from.player': {
      const from = 'from' in atom ? atom.from : undefined;
      return typeof from === 'object' && from.zone === '手牌' ? from.player : undefined;
    }
    case 'target':
      return 'target' in atom ? atom.target : undefined;
    case 'source':
      return 'source' in atom ? atom.source : undefined;
    case 'player':
      return 'player' in atom ? atom.player : undefined;
    case 'initiator':
      return 'initiator' in atom ? atom.initiator : undefined;
  }
}

/** 注册级守卫判定(HookGuard):派发器在调用 handler 之前调用,false = 跳过该 hook,
 *  等价于 handler 首行的同名提前 return。无守卫恒通过(既有注册零行为变化)。
 *  before 钩子由派发器按「当前折叠后的 atom」判定——handler 看到的 ctx.atom 就是它,
 *  守卫与手写前置守卫必须读到同一个 atom。 */
export function hookGuardPasses(
  guard: HookGuard | undefined,
  state: GameState,
  ownerId: number,
  atom: Atom,
): boolean {
  if (!guard) return true;
  if (guard.requireAlive && state.players[ownerId]?.alive !== true) return false;
  if (guard.ownerIs !== undefined && readEventOwner(atom, guard.ownerIs) !== ownerId) return false;
  return true;
}

// ─── 替代回应能力声明(技能 onInit 内就近注册) ───────────────

/**
 * 声明 ownerId 拥有者在指定 atomType(+可选 requestType)下的「替代回应能力」:
 * 能用非字面响应牌的方式回应(如龙胆杀当闪、急救红牌当桃、蛊惑声明当桃)。
 *
 * 卡牌回应预检(card-response-availability)据此决定是否走 normal 询问——
 * 拥有替代能力的 target 即使手牌中无字面匹配牌,也必须正常询问(skip/silent 会错误剥夺技能)。
 *
 * 与 before-hook 型替代(八卦阵/八阵自动检测)互补:本 API 用于 action/转化型技能。
 * 返回 unloader,随技能卸载自动清理(与 registerAction/registerBeforeHook 一致)。
 */
export function declareAlternativeResponse(
  state: GameState,
  ownerId: number,
  atomType: string,
  requestType?: string,
): () => void {
  const decl: AltResponseDecl = { ownerId, atomType, requestType };
  const reg = getRegistry(state);
  reg.altResponseDecls.push(decl);
  const unload = () => {
    const idx = reg.altResponseDecls.indexOf(decl);
    if (idx >= 0) reg.altResponseDecls.splice(idx, 1);
  };
  trackRegistration(state, unload);
  return unload;
}

/** 查询 target 是否声明了指定 atomType(+可选 requestType)的替代回应能力。 */
export function hasDeclaredAlternativeResponse(
  state: GameState,
  atomType: string,
  target: number,
  requestType?: string,
): boolean {
  const list = getRegistry(state).altResponseDecls;
  for (const d of list) {
    if (d.ownerId !== target) continue;
    if (d.atomType !== atomType) continue;
    if (d.requestType && requestType && d.requestType !== requestType) continue;
    return true;
  }
  return false;
}

// ─── 顶层注册 helper(skill 在 onInit 内直接调用) ─────────────

/**
 * 注册一个 action(主动出牌/使用技能/回应/开始等)。
 * 内部封装 registerActionEntry;返回 unloader。
 * paramsSchema:可选的 params 形状声明,dispatch 先于 validate 运行(见 util/paramSchema.ts)。
 */
export function registerAction(
  state: GameState,
  skillId: string,
  ownerId: number,
  actionType: string,
  validate: (state: GameState, params: Record<string, Json>) => string | null,
  execute: (state: GameState, params: Record<string, Json>) => Promise<void>,
  rollback?: (state: GameState, params: Record<string, Json>) => void | Promise<void>,
  paramsSchema?: ParamSchema<unknown>,
): () => void {
  registerActionEntry(state, {
    skillId,
    ownerId,
    actionType,
    ...(paramsSchema ? { paramsSchema } : {}),
    validate,
    execute,
    rollback,
  });
  return () => unregisterActionEntry(state, skillId, ownerId, actionType);
}

/** registerBeforeHook/registerAfterHook 共用:按 phase 选 hooks map,入队并返回
 *  按条目出队的 unloader。 */
function registerHook(
  phase: 'before' | 'after',
  state: GameState,
  skillId: string,
  ownerId: number,
  atomType: string,
  handler: AtomHookEntry['handler'],
  guard?: HookGuard,
): () => void {
  const entry: AtomHookEntry = { skillId, ownerId, atomType, phase, guard, handler };
  const reg = getRegistry(state);
  const map = phase === 'before' ? reg.beforeHooks : reg.afterHooks;
  const list = map.get(atomType) ?? [];
  list.push(entry);
  map.set(atomType, list);
  reg.hookRevision += 1;
  const unload = () => {
    const arr = map.get(atomType);
    if (!arr) return;
    const idx = arr.indexOf(entry);
    if (idx < 0) return;
    arr.splice(idx, 1);
    if (arr.length === 0) map.delete(atomType);
    reg.hookRevision += 1;
  };
  trackRegistration(state, unload);
  return unload;
}

/**
 * 注册一个 before atom 钩子。ownerId 在注册时绑定,handler 通过 ctx.ownerId 拿(无需闭包)。
 * before 钩子可返回 HookResult(pass/modify/cancel),after 钩子返回 void。
 * guard:注册级守卫(事件主体 ownerIs/存活 requireAlive),派发器在调用 handler 前判定,
 * 不通过则跳过该 hook(声明式的 handler 首行提前 return)。
 */
export function registerBeforeHook<T extends AtomName>(
  state: GameState,
  skillId: string,
  ownerId: number,
  atomType: T,
  handler: (ctx: AtomBeforeContext<AtomOfName<T>>) => Promise<HookResult | void>,
  guard?: HookGuard,
): () => void {
  // handler 收窄到 AtomBeforeContext<T>(按 atomType);存储擦除为宽类型——
  // 注册表按 atomType 分发,运行时 ctx.atom 必然匹配 T,擦除安全。
  return registerHook(
    'before',
    state,
    skillId,
    ownerId,
    atomType,
    handler as AtomHookEntry['handler'],
    guard,
  );
}

/**
 * 注册一个 after atom 钩子。ownerId 在注册时绑定。
 * guard:注册级守卫(同 registerBeforeHook),不通过则跳过该 hook。
 */
export function registerAfterHook<T extends AtomName>(
  state: GameState,
  skillId: string,
  ownerId: number,
  atomType: T,
  handler: (ctx: AtomAfterContext<AtomOfName<T>>) => Promise<void>,
  guard?: HookGuard,
): () => void {
  return registerHook(
    'after',
    state,
    skillId,
    ownerId,
    atomType,
    handler as AtomHookEntry['handler'],
    guard,
  );
}

/**
 * 注册判定改判钩子(鬼才/鬼道)。每玩家座次至多一个改判能力(key=ownerId)。
 *
 * 由 判定 atom 的 afterApply 阶段触发——在判定牌翻开(apply 完成)后、
 * 消费方(闪电/兵粮寸断/乐不思蜀/八卦阵…)的 after hook 读取判定牌之前。
 *
 * 与 registerAfterHook('判定', ...) 的关键差异:遍历顺序不依赖注册序,而是
 * 由 runJudgeModifiers 按「从判定目标起逆时针」依次询问存活玩家,
 * 彻底消除旧实现「改判方须座次靠前于消费方才能生效」的缺陷。
 */
export function registerJudgeModifier(
  state: GameState,
  skillId: string,
  ownerId: number,
  // handler 的 ctx.atom 运行时是「判定牌生效前」atom（由 judge-timing.ts 的 afterApply 调
  // runJudgeModifiers 从 atomStack 顶取出），而非注册元数据里的 '判定'。故用默认 Atom 全联合
  // 而非 AtomOfName<'判定'> 窄化——窄化会让 ctx.atom.type 收窄为 '判定'，与 '判定牌生效前'
  // 比较报 TS2367（无重叠）。
  handler: (ctx: AtomAfterContext) => Promise<void>,
): () => void {
  const entry: AtomHookEntry = {
    skillId,
    ownerId,
    atomType: '判定',
    phase: 'after',
    handler,
  };
  const reg = getRegistry(state);
  reg.judgeModifiers.set(ownerId, entry);
  const unload = () => {
    const cur = reg.judgeModifiers.get(ownerId);
    if (cur === entry) reg.judgeModifiers.delete(ownerId);
  };
  trackRegistration(state, unload);
  return unload;
}

// ─── 实例管理(state-bound) ──────────────────────────────────
// 实例化/卸载生命周期由 skills/lifecycle.ts 管理(那里可直接 import skillLoaders
// 和 cardEffectMap,无需 service locator setter)。本文件提供注册表读写原语;注册作用域与
// 实例卸载清单在叶子模块 ./registration-scope.ts(provider-registry 也要用,不能经本文件绕成环)。

/** 写入技能 isLocked 元数据(实例化时由 lifecycle.ts 调用)。 */
export function setSkillLocked(state: GameState, skillId: string, isLocked: boolean): void {
  getRegistry(state).lockedSkills.set(skillId, isLocked);
}

/** 查询技能是否为锁定技(suppression provider 用,锁定技永不压制)。 */
export function isSkillLocked(state: GameState, skillId: string): boolean {
  return getRegistry(state).lockedSkills.get(skillId) ?? false;
}

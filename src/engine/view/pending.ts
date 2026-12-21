import type { ActionPrompt, Atom, GameState, PendingSlot, PendingView, ViewEvent } from '../types';
import { TARGET_BROADCAST } from '../types';
import { getCardResponseMode, SILENT_RESPONSE_PROMPT } from '../core/card-response-availability';
import { resolveTimeoutMs } from '../core/timeout';
import { extractPendingTarget } from '../core/notify';
import { resolveChoosePlayerCandidates } from './choosePlayerCandidates';
import { resolveCardFilterCandidates } from './cardFilterCandidates';

// extractPendingTarget 主实现在 core/notify.ts(本模块原有等价副本 targetOf,已收敛)。
// notify.ts ↔ 本模块互为循环依赖:双方均只在函数体内调用对方导出,无顶层求值,
// ESM 活绑定安全(先例:core/index.ts ↔ core/restore.ts)。
const targetOf = extractPendingTarget;

const OBSERVABLE_TYPES = new Set(['询问闪', '询问杀', '请求回应', '出牌窗口']);
const WAITING_PROMPT: ActionPrompt = { type: 'confirm', title: '等待回应', cancelLabel: '' };

interface PublishedViewState {
  signature: string;
  pending: PendingView | null;
  /** 已发布的 projectHasOtherBlockingPending 值(翻转时发 cardMapSync 增量)。 */
  otherBlocking: boolean;
}

const publishedViews = new WeakMap<GameState['pendingSlots'], Map<number, PublishedViewState>>();

function visibleSlot(state: GameState, viewer: number): PendingSlot | undefined {
  const alive = viewer >= 0 && state.players[viewer]?.alive === true;
  if (alive) {
    const own = state.pendingSlots.get(viewer);
    if (own && !own.isPaused) return own;
  }
  // 广播型优先于其他可观察目标:单次遍历并提前在命中广播时返回(首个广播即胜出),
  // 否则记住首个可观察的其他目标。
  let observable: PendingSlot | undefined;
  for (const slot of state.pendingSlots.values()) {
    if (slot.isPaused) continue;
    const target = targetOf(slot.atom);
    if (alive && target === TARGET_BROADCAST) return slot;
    if (!observable && target >= 0 && target !== viewer && OBSERVABLE_TYPES.has(slot.atom.type)) {
      observable = slot;
    }
  }
  return observable;
}

function rawPrompt(slot: PendingSlot): ActionPrompt {
  const atom = slot.atom;
  if (atom.type === '选将询问') {
    return atom.prompt ?? { type: 'chooseCharacter', title: '请选择武将', candidates: atom.candidates };
  }
  // 防御:atom 未带 prompt(历史上 请求回应.prompt 在类型上必填,但旧客户端/构造路径可缺省)
  // 且 atom 定义也没给默认 prompt 时,退化为不可操作的确认提示,不让投影抛错。
  return (
    ('prompt' in atom ? atom.prompt : undefined) ??
    slot.definition.pending!.prompt ??
    { type: 'confirm' as const, title: '请回应' }
  );
}

/** Remove private atom fields even for observers: prompt candidates must never leak through atom. */
function publicAtom(atom: Atom, prompt?: ActionPrompt): Atom {
  switch (atom.type) {
    case '请求回应':
      return {
        type: atom.type, target: atom.target, requestType: atom.requestType,
        ...(atom.cancelTarget !== undefined ? { cancelTarget: atom.cancelTarget } : {}),
        ...(prompt ? { prompt } : {}),
      } as Atom;
    case '询问闪':
    case '询问杀':
      return { type: atom.type, target: atom.target, source: atom.source };
    case '出牌窗口':
      return { type: atom.type, player: atom.player };
    case '选将询问':
      return { type: atom.type, target: atom.target, candidates: [] };
    default:
      return atom;
  }
}

/** The sole visible-pending projection, shared by initial/reconnect views and incremental events. */
export function projectVisiblePending(state: GameState, viewer: number): PendingView | null {
  const slot = visibleSlot(state, viewer);
  return slot ? projectSlotPending(state, slot, viewer) : null;
}

function projectSlotPending(state: GameState, slot: PendingSlot, viewer: number): PendingView {
  const target = targetOf(slot.atom);
  const actionable = target === viewer || (target === TARGET_BROADCAST && state.players[viewer]?.alive === true);
  const mode = actionable ? getCardResponseMode(state, slot.atom) : undefined;
  const prompt = !actionable ? WAITING_PROMPT : mode === 'silent' ? SILENT_RESPONSE_PROMPT
    : resolveCardFilterCandidates(resolveChoosePlayerCandidates(rawPrompt(slot), state), state, viewer);
  const visibleAtom = slot.atom.type === '选将询问' && actionable
    ? {
        type: '选将询问',
        target: slot.atom.target,
        candidates: slot.atom.candidates,
      } as unknown as Atom
    : publicAtom(slot.atom, actionable && mode !== 'silent' ? prompt : undefined);
  const totalMs = slot.resolvedTimeoutMs ?? resolveTimeoutMs(
    state,
    ('timeout' in slot.atom ? slot.atom.timeout : undefined) ?? slot.definition.pending!.timeout,
    target < 0,
  );
  return {
    type: 'awaits', atom: visibleAtom,
    prompt, target, isBlocking: slot.isBlocking,
    ...(slot.atom.type === '请求回应' && slot.atom.mandatory === true ? { mandatory: true } : {}),
    ...(mode ? { responseMode: mode === 'silent' ? 'silent' : 'normal' } : {}),
    deadline: state.startedAt + slot.deadline, totalMs,
  };
}

/** 本视角之外的阻塞型 pending(自己的可见 pending 已由 PendingView.isBlocking 表达):
 *  存在任一 isBlocking slot 且不是 visibleSlot → true。与引擎 core/skill.ts 的
 *  hasBlockingPending(state) 同源(不跳过 isPaused,与引擎一致),保证
 *  「view.pending 阻塞 || hasOtherBlockingPending」≡ 引擎 hasBlockingPending。
 *  典型场景:自己持非阻塞出牌窗口时,他人/广播的无懈可击阻塞询问打开。 */
export function projectHasOtherBlockingPending(state: GameState, viewer: number): boolean {
  return hasOtherBlockingPending(state, visibleSlot(state, viewer));
}

function hasOtherBlockingPending(state: GameState, visible: PendingSlot | undefined): boolean {
  for (const slot of state.pendingSlots.values()) {
    if (slot.isBlocking && slot !== visible) return true;
  }
  return false;
}

/** signature 即 JSON.stringify(pending);'null' 表示无可见 pending。 */
function clonePending(signature: string): PendingView | null {
  return JSON.parse(signature) as PendingView | null;
}

/** Publish immutable, separately sequenced metadata only when a viewer's visible slot changes.
 * Parallel slot creation and pause/resume may happen without a new atom; never overwrite an old seq.
 * hasOtherBlockingPending 翻转复用 cardMapSync 事件(不新增事件类型:新类型会被前端播放层
 * 当横幅事件等待 400ms;cardMapSync 已在 STRUCTURAL_TYPES / 回放零等待名单内)。 */
export function publishPendingChanges(state: GameState): void {
  let previous = publishedViews.get(state.pendingSlots);
  if (state.pendingSlots.size === 0) {
    // 空 pending 快路径:没有待清除的已发布 pending / otherBlocking 时无需遍历每个视角。
    // 不创建 publishedViews 条目也没关系——之后首个 pending 出现仍走「首个基线」分支发布。
    if (!previous) return;
    let hasPublished = false;
    for (const entry of previous.values()) {
      if (entry.pending !== null || entry.otherBlocking) {
        hasPublished = true;
        break;
      }
    }
    if (!hasPublished) return;
  }
  if (!previous) publishedViews.set(state.pendingSlots, previous = new Map());
  const changes: Record<string, PendingView | null> = {};
  const blockingChanges = new Map<number, ViewEvent>();
  /** 非目标、非广播参与者的观察者投影对同一 slot 逐字相同,单次发布内按 slot 复用。 */
  const observerCache = new Map<PendingSlot, { pending: PendingView; signature: string }>();
  for (let viewer = -1; viewer < state.players.length; viewer++) {
    const slot = visibleSlot(state, viewer);
    let next: PendingView | null = null;
    let signature = 'null';
    let otherBlocking: boolean;
    if (slot) {
      const target = targetOf(slot.atom);
      const actionable = target === viewer || (target === TARGET_BROADCAST && state.players[viewer]?.alive === true);
      if (actionable) {
        next = projectSlotPending(state, slot, viewer);
        signature = JSON.stringify(next);
      } else {
        const cached = observerCache.get(slot);
        if (cached) {
          next = cached.pending;
          signature = cached.signature;
        } else {
          next = projectSlotPending(state, slot, viewer);
          signature = JSON.stringify(next);
          observerCache.set(slot, { pending: next, signature });
        }
      }
      otherBlocking = hasOtherBlockingPending(state, slot);
    } else {
      otherBlocking = hasOtherBlockingPending(state, undefined);
    }
    const before = previous.get(viewer);
    if (!before) {
      // 首个基线。pending 快照照常发布(客户端的初始视图可能早于本次变化建立);
      // hasOtherBlockingPending 同理——初始视图早于阻塞 slot 建立时它还是 false,这里为 true
      // 就必须发布(对晚于 slot 建立的初始视图是幂等重放,无害);只有 false 才无需发布。
      previous.set(viewer, { signature, pending: next, otherBlocking });
      if (next !== null) changes[String(viewer)] = clonePending(signature);
      if (otherBlocking) {
        blockingChanges.set(viewer, { type: 'cardMapSync', hasOtherBlockingPending: true });
      }
      continue;
    }
    if (before.signature !== signature) {
      changes[String(viewer)] = clonePending(signature);
    }
    if (before.otherBlocking !== otherBlocking) {
      blockingChanges.set(viewer, { type: 'cardMapSync', hasOtherBlockingPending: otherBlocking });
    }
    if (before.signature === signature && before.otherBlocking === otherBlocking) continue;
    previous.set(viewer, { signature, pending: next, otherBlocking });
  }
  if (Object.keys(changes).length > 0) {
    // pending 快照是独立序号的事件:并行 slot 创建 / pause-resume 可能不产生新 atom,
    // 必须有自己的 seq 才能被增量订阅(eventsForViewer 按 sinceSeq 水位过滤)取到。
    state.seq += 1;
    state.atomHistory.push({
      kind: 'notify', seq: state.seq, timestamp: state.clock.now() - state.startedAt,
      skillId: '', eventType: 'pendingChanged', data: {}, pendingViews: changes,
      // The metadata notification itself is private; eventsForViewer emits only the viewer's snapshot.
      views: new Map(),
    });
  }
  if (blockingChanges.size > 0) {
    // 与 cardMapSync 同形的 viewSync 条目:标准 viewer 逐个显式给值(未翻转者 null 屏蔽 othersView;
    // othersView 为 null,因为该值与视角相关,非标准 viewer 无可用通用投影)。
    const ownerViews = new Map<number, ViewEvent | null>();
    for (let viewer = -1; viewer < state.players.length; viewer++) {
      ownerViews.set(viewer, blockingChanges.get(viewer) ?? null);
    }
    state.seq += 1;
    state.atomHistory.push({
      kind: 'viewSync',
      seq: state.seq,
      timestamp: state.clock.now() - state.startedAt,
      viewEvents: { ownerViews, othersView: null },
    });
  }
}

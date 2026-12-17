// src/client/hooks/usePlayInteraction/actionIndex.ts
// 浏览器动作索引:把无头枚举器一次产出(enumerateAvailableActions +
// appendRespondActions)按「用在哪」分桶,供出牌交互派生的**全部合法性判定**读取:
// 哪些牌可点 / 出法与转化能否提交 / 再点一个目标是否仍合法 / 技能按钮能否选该目标 /
// distribute 能点哪些座位 / 回应窗口的候选牌与目标。判据与无头客户端、AI、bot 是
// **同一份枚举结果**(引擎 validate 是唯一权威);浏览器只保留 UI 选中态与事件处理,
// 不再从 prompt 反推 TargetFilter、也不按「牌名 = 技能名」猜 use 牌。
//
// 索引本身是不可变快照:memo 键 = 视图 / 座次 / 视角手牌 / 技能声明 / pending /
// respond 信息。同一 view 对象下的重渲染(动画、flash 定时器)不重跑枚举。

import { useMemo } from 'react';
import type { Card, GameView, Json, PendingView, TargetFilter } from '../../../engine/types';
import {
  toggleTargetSelection,
  validateTargetSelection,
} from '../../../engine/rules/target-selection';
import {
  appendRespondActions,
  enumerateAvailableActions,
  type ActionDetail,
  type ActionDetailSink,
} from '../../../gameview/availableActions';
import type { PendingRespondInfo } from '../../../gameview/pendingRespond';
import { findUseActionForCard, hasUseEntry } from '../../../gameview/gameViewHelpers';
import type { AvailableAction, SkillActionDef } from '../../../gameview/types';

/** 一个枚举动作 + 产出点附注(目标过滤 / use 牌约束 / 回应牌 / 变体下标)。 */
export interface IndexedAction {
  action: AvailableAction;
  detail: ActionDetail;
  /** 归属动作身份(见 identityOf);转化条目取 preceding[0] 的技能,不是产出牌名 */
  identity: string;
}

export interface ActionIndex {
  /** 出牌:牌 id → 条目(主出牌在前,替代出法按声明序) */
  byCard: ReadonlyMap<string, readonly IndexedAction[]>;
  /** 技能按钮 / 主动 distribute:身份 → 条目 */
  bySkill: ReadonlyMap<string, readonly IndexedAction[]>;
  /** 转化(出牌路径 + 回应路径):身份 → 条目 */
  transforms: ReadonlyMap<string, readonly IndexedAction[]>;
  /** 回应窗口(pending 驱动)条目 */
  respond: readonly IndexedAction[];
  /** 身份 → 技能声明(替代出法按钮的 label/style 回查) */
  defs: ReadonlyMap<string, SkillActionDef>;
  /** 视角手牌里没有主出牌条目、且技能声明中找不到其 use action 的牌 id
   *  (技能前端 action 异步注册间隙 / 视角切换,或本来就没有主动 use 入口的纯回应牌)。
   *  区分二者见 cardPlayabilityOf。 */
  cardsWithoutUseAction: ReadonlySet<string>;
}

/** 动作身份键。技能名/动作类型都是中文/协议 key,`:` 不出现其中。 */
function identityOf(skillId: string, actionType: string): string {
  return `${skillId}:${actionType}`;
}

/** 技能声明的身份键(`skillId:actionType`)。 */
export function actionIdentityOf(action: SkillActionDef): string {
  return identityOf(action.skillId, action.actionType);
}

/** 把一条动作放进分桶(保留枚举顺序)。 */
function push(map: Map<string, IndexedAction[]>, key: string, entry: IndexedAction): void {
  const list = map.get(key);
  if (list) list.push(entry);
  else map.set(key, [entry]);
}

/** 枚举器视角视图:权威 view + 视角手牌 / 当前 pending。
 *  真实对局里 GameView 下发的 perspectiveHand 就是 view.players[seat].hand 的同引用
 *  (两处一致 → 直接复用 view,不复制);测试/合成视图两处分叉时才浅拷贝替换。 */
function effectiveViewOf(
  view: GameView,
  seatIndex: number,
  hand: Card[],
  pending: PendingView | null,
): GameView {
  const seat = view.players[seatIndex];
  const handDiffers = !!seat && seat.hand !== hand;
  const pendingDiffers = pending !== view.pending;
  if (!handDiffers && !pendingDiffers) return view;
  return {
    ...view,
    ...(pendingDiffers ? { pending } : {}),
    ...(handDiffers ? { players: view.players.map((p) => (p === seat ? { ...p, hand } : p)) } : {}),
  };
}

export interface BuildActionIndexInput {
  view: GameView;
  seatIndex: number;
  /** 视角手牌(GameView 单独下发) */
  hand: Card[];
  skillActions: SkillActionDef[];
  /** 当前 pending(可与 view.pending 同引用) */
  pending: PendingView | null;
  /** 已 resolve 的 respond 信息(usePendingState memo 值) */
  pendingRespondInfo: PendingRespondInfo | null;
}

/** 构建动作索引(纯函数;hook 侧见 useActionIndex)。 */
export function buildActionIndex(input: BuildActionIndexInput): ActionIndex {
  const { view, seatIndex, hand, skillActions, pending, pendingRespondInfo } = input;
  const byCard = new Map<string, IndexedAction[]>();
  const bySkill = new Map<string, IndexedAction[]>();
  const transforms = new Map<string, IndexedAction[]>();
  const respond: IndexedAction[] = [];
  const defs = new Map<string, SkillActionDef>();
  for (const def of skillActions) defs.set(actionIdentityOf(def), def);

  const detailOf = new Map<AvailableAction, ActionDetail>();
  const sink: ActionDetailSink = (action, detail) => {
    if (detail) detailOf.set(action, detail);
  };
  const effectiveView = effectiveViewOf(view, seatIndex, hand, pending);

  const cardsWithoutUseAction = new Set<string>();
  for (const action of enumerateAvailableActions(effectiveView, seatIndex, skillActions, sink)) {
    const detail = detailOf.get(action);
    if (!detail) continue; // 无需索引的动作(结束出牌阶段等)
    const skillId = action.message.skillId;
    const actionType = action.message.actionType;
    if (detail.kind === 'card' || detail.kind === 'alt') {
      const cardId = action.message.params.cardId;
      if (typeof cardId !== 'string') continue;
      push(byCard, cardId, { action, detail, identity: identityOf(skillId, actionType) });
    } else if (detail.kind === 'transform') {
      const preceding = action.message.preceding?.[0];
      if (!preceding) continue;
      push(transforms, identityOf(preceding.skillId, preceding.actionType), {
        action,
        detail,
        identity: identityOf(preceding.skillId, preceding.actionType),
      });
    } else {
      // 技能按钮 / 主动 distribute:身份即自身
      push(bySkill, identityOf(skillId, actionType), {
        action,
        detail,
        identity: identityOf(skillId, actionType),
      });
    }
  }

  // 回应窗口:pending 归属本座次(或广播型 target<0)才枚举
  if (pending && (pending.target === seatIndex || pending.target < 0)) {
    const out: AvailableAction[] = [];
    appendRespondActions(effectiveView, skillActions, out, seatIndex, {
      respondInfo: pendingRespondInfo,
      details: sink,
    });
    for (const action of out) {
      respond.push({
        action,
        detail: detailOf.get(action) ?? {},
        identity: identityOf(action.message.skillId, action.message.actionType),
      });
    }
  }

  // 枚举器跳过(findUseActionForCard 找不到 use action)的手牌:与「有 use action 但此刻
  // 无合法出法」(未激活 / 无合法目标,枚举器同样不产条目)区分开——前者是注册间隙,
  // 牌的置灰/可点不得依赖它(见 cardPlayabilityOf)。
  for (const card of hand) {
    if ((byCard.get(card.id) ?? []).some((e) => e.detail.kind === 'card')) continue;
    if (!findUseActionForCard(skillActions, card)) cardsWithoutUseAction.add(card.id);
  }

  return { byCard, bySkill, transforms, respond, defs, cardsWithoutUseAction };
}

/** 动作索引(memo):同一 view 对象下的重渲染不重跑枚举。 */
export function useActionIndex(params: BuildActionIndexInput): ActionIndex {
  const { view, seatIndex, hand, skillActions, pending, pendingRespondInfo } = params;
  return useMemo(
    () => buildActionIndex({ view, seatIndex, hand, skillActions, pending, pendingRespondInfo }),
    [view, seatIndex, hand, skillActions, pending, pendingRespondInfo],
  );
}

// ─── 查询:出牌 / 替代出法 ───

/** 某张牌 + 某个 use action(身份)的条目;action 缺省时返回该牌的主出牌条目。 */
export function cardEntry(
  index: ActionIndex,
  cardId: string | null,
  action?: SkillActionDef,
): IndexedAction | undefined {
  if (!cardId) return undefined;
  const list = index.byCard.get(cardId);
  if (!list) return undefined;
  if (!action) return list.find((e) => e.detail.kind === 'card');
  const key = actionIdentityOf(action);
  return list.find((e) => e.identity === key);
}

/** 手牌在出牌阶段的可点性(浏览器置灰 / 可点的唯一判据,与无头枚举同一份产出):
 *  - playable     索引有该牌的主出牌条目(激活 + 有合法目标/目标契约可满足);
 *  - registering  枚举器找不到该牌的 use action 且 CardEffect 注册表声明它有主动 use
 *                 入口 → 技能前端 action 仍在异步注册(useSkillActions 间隙)/视角切换,
 *                 乐观放行,避免手牌全灰闪烁(注册完成后自然落回 playable/blocked);
 *  - respond-only 找不到 use action 且 CardEffect timing='生效前'(闪/无懈可击)→
 *                 本来就没有主动出牌入口,任何时刻都不可出;
 *  - blocked      有 use action 但此刻没有条目(未激活 / 无合法目标 / 目标契约不可满足)
 *                 → 置灰并给原因(展示文案,见 GameView.handDisabledReason)。 */
export type CardPlayability = 'playable' | 'registering' | 'respond-only' | 'blocked';

/** 某张手牌此刻的可点性(见 CardPlayability)。 */
export function cardPlayabilityOf(index: ActionIndex, card: Card): CardPlayability {
  if (cardEntry(index, card.id)) return 'playable';
  if (!index.cardsWithoutUseAction.has(card.id)) return 'blocked';
  return hasUseEntry(card) ? 'registering' : 'respond-only';
}

/** 选中牌的替代出法(排除当前选中的那个,与 findAltActionsForCard 的 primary 排除同义)。 */
export function altActionsOf(
  index: ActionIndex,
  cardId: string | null,
  selected?: SkillActionDef,
): SkillActionDef[] {
  if (!cardId) return [];
  const selectedKey = selected ? actionIdentityOf(selected) : null;
  const result: SkillActionDef[] = [];
  for (const entry of index.byCard.get(cardId) ?? []) {
    if (entry.detail.kind !== 'alt' || entry.identity === selectedKey) continue;
    const def = index.defs.get(entry.identity);
    if (def) result.push(def);
  }
  return result;
}

// ─── 查询:转化 ───

export interface TransformIdentity {
  skillId: string;
  actionType: string;
}

/** 转化条目携带的原料 id(单卡 cardId / 多卡 cardIds)。 */
function transformMaterials(action: AvailableAction): string[] {
  const preceding = action.message.preceding?.[0];
  if (!preceding) return [];
  const ids = preceding.params.cardIds;
  if (Array.isArray(ids)) return ids.map(String);
  const id = preceding.params.cardId;
  return id !== undefined ? [String(id)] : [];
}

/** 原料集合键(与选择顺序无关:引擎只按集合校验)。 */
function materialKey(ids: readonly string[]): string {
  return [...ids].sort().join('#');
}

/** 转化条目:技能身份 + 路径(出牌/回应)+ 原料集合完全一致。 */
export function transformEntry(
  index: ActionIndex,
  mode: TransformIdentity,
  path: 'use' | 'respond',
  materialIds: readonly string[],
): IndexedAction | undefined {
  const want = materialKey(materialIds);
  return (index.transforms.get(identityOf(mode.skillId, mode.actionType)) ?? []).find(
    (e) =>
      e.action.message.actionType === path && materialKey(transformMaterials(e.action)) === want,
  );
}

/** 该转化模式当前是否存在任何可提交条目:条目只在「产出牌可用(激活/有合法目标)
 *  且原料能构成合法组合」时被枚举,故非空 ⇔ 产出牌方向在当下可用——这是转化按钮的
 *  显示门(见 skillActivationKeysOf);具体这一组原料能否提交仍由 transformEntry 判定
 *  (数量/组合约束)。 */
export function someTransformEntry(index: ActionIndex, mode: TransformIdentity): boolean {
  return (index.transforms.get(identityOf(mode.skillId, mode.actionType)) ?? []).length > 0;
}

// ─── 查询:技能按钮激活(按钮「可点」的唯一判据) ───

/** 技能按钮激活键:`skillId:actionType#变体下标`。变体下标与枚举器同一份声明
 *  (selectTarget.paramVariants 序 / chooseOption 选项序;其余恒 0)。 */
export function skillVariantKey(action: SkillActionDef, variantIndex = 0): string {
  return `${actionIdentityOf(action)}#${variantIndex}`;
}

/** 技能按钮的激活键集合(内容可比的数组,供 memo comparator 与按钮渲染共用):
 *  直接提交型取 bySkill 条目的变体下标,进入模式型查 transforms / distribute 条目。
 *  引擎不接受的动作不产键 → 按钮不得渲染为可点(置灰或不出按钮,由组件决定)。 */
export function skillActivationKeysOf(
  index: ActionIndex,
  actions: readonly SkillActionDef[],
): string[] {
  const keys: string[] = [];
  for (const action of actions) {
    if (action.transform) {
      if (someTransformEntry(index, action)) keys.push(skillVariantKey(action));
      continue;
    }
    for (const entry of index.bySkill.get(actionIdentityOf(action)) ?? []) {
      const key = skillVariantKey(action, entry.detail.variantIndex ?? 0);
      if (!keys.includes(key)) keys.push(key);
    }
  }
  return keys;
}

/** 技能声明的任一变体是否为激活键(装备区「⚡ 可发动」等不区分变体的入口)。 */
export function skillAnyVariantActive(
  keys: readonly string[],
  action: SkillActionDef,
): boolean {
  const prefix = `${actionIdentityOf(action)}#`;
  return keys.some((key) => key.startsWith(prefix));
}

// ─── 查询:技能按钮(selectTarget / choosePlayer) ───

/** 主动技提交参数所属的 prompt 变体下标(无 paramVariants 恒 0)。 */
function variantIndexOf(action: SkillActionDef, params: Record<string, Json>): number {
  const variants = action.prompt.type === 'selectTarget' ? action.prompt.paramVariants : undefined;
  if (!variants) return 0;
  const found = variants.findIndex((v) => v.params === params);
  return found >= 0 ? found : 0;
}

/** 主动技选目标模式:该变体下有没有把 target 作为合法目标的条目。 */
export function skillTargetable(
  index: ActionIndex,
  action: SkillActionDef,
  params: Record<string, Json>,
  target: number,
): boolean {
  const variantIndex = variantIndexOf(action, params);
  return (index.bySkill.get(actionIdentityOf(action)) ?? []).some(
    (e) => (e.detail.variantIndex ?? 0) === variantIndex && e.action.validTargets.includes(target),
  );
}

// ─── 查询:distribute ───

/** distribute 可分配目标(主动 allocate 与被动 allocate 同口径:条目 validTargets)。 */
export function distributeTargets(
  index: ActionIndex,
  skillId: string,
  actionType: string,
): readonly number[] {
  const key = identityOf(skillId, actionType);
  const entry = index.bySkill.get(key)?.[0] ?? index.respond.find((e) => e.identity === key);
  return entry?.action.validTargets ?? [];
}

// ─── 查询:回应窗口 ───

/** 回应窗口候选牌(逐牌 respond 条目;含投影层 candidates 里的装备区牌)。 */
export function respondCardsOf(index: ActionIndex): Card[] {
  const cards: Card[] = [];
  const seen = new Set<string>();
  for (const entry of index.respond) {
    const card = entry.detail.respondCard;
    if (!card || seen.has(card.id)) continue;
    seen.add(card.id);
    cards.push(card);
  }
  return cards;
}

/** 回应窗口的候选牌条目(useCardAndTarget 型);cardId 为 null = 尚未选牌(任一候选牌)。 */
export function respondTargetEntries(index: ActionIndex, cardId: string | null): IndexedAction[] {
  return index.respond.filter(
    (e) =>
      e.detail.targetFilter !== undefined &&
      (cardId === null || e.detail.respondCard?.id === cardId),
  );
}

/** 回应窗口选中某张候选牌后的目标条目(用于目标就绪判定与提交)。 */
export function respondTargetEntry(
  index: ActionIndex,
  cardId: string | null,
): IndexedAction | undefined {
  if (!cardId) return undefined;
  return respondTargetEntries(index, cardId)[0];
}

// ─── 目标选择(引擎 toggle/validate 语义;条目附注的 filter/card 即枚举同一判据) ───

/** 点 target 后的目标选择:取第一个能真正加上/去掉该目标的条目。 */
export function toggleTargets(
  view: GameView,
  seatIndex: number,
  entries: readonly IndexedAction[],
  selected: readonly number[],
  target: number,
): number[] {
  let fallback = [...selected];
  for (const entry of entries) {
    const filter = entry.detail.targetFilter;
    if (!filter) continue;
    const next = toggleTargetSelection(view, seatIndex, filter, selected, target, entry.detail.card);
    if (next.includes(target) !== selected.includes(target)) return next;
    fallback = next;
  }
  return fallback;
}

/** target 在点击语义下是否可选(已选 = 可点掉;未选 = 至少一个条目能加选)。 */
export function targetToggleable(
  view: GameView,
  seatIndex: number,
  entries: readonly IndexedAction[],
  selected: readonly number[],
  target: number,
): boolean {
  return (
    selected.includes(target) ||
    toggleTargets(view, seatIndex, entries, selected, target).includes(target)
  );
}

/** 当前选择是否满足条目的目标契约(引擎 validateTargetSelection,与枚举收尾同源)。
 *  无目标过滤的条目(无目标 / selfTarget)恒合法:提交消息不带 targets,选中态被忽略。 */
export function selectionValid(
  view: GameView,
  seatIndex: number,
  entry: IndexedAction,
  selected: readonly number[],
): boolean {
  const filter: TargetFilter | undefined = entry.detail.targetFilter;
  if (!filter) return true;
  return validateTargetSelection(view, seatIndex, filter, selected, entry.detail.card);
}

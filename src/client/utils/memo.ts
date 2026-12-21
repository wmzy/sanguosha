// src/client/utils/memo.ts
// React.memo 自定义比较器工具集。
//
// 背景:WebSocket 驱动的三国杀前端,每次 view 更新会创建全新的 view 对象(JSON 反序列化),
// 导致所有接收 view 的子组件引用变化、触发重渲染。本模块提供浅比较工具,
// 供各组件的 React.memo comparator 使用,跳过"值未变但引用变了"的无意义重渲染。
//
// 设计原则:
// - 比较器必须比组件渲染本身更廉价,否则适得其反
// - 只比较影响渲染输出的字段(primitive + 可见数据),忽略不参与渲染的 prop
// - cardMap 查找是确定性的(cardId → 不可变 Card),所以只要 cardId 集合不变,
//   渲染结果不变——比较器中无需比较 cardMap 本身

import type { Card, GameView } from '../../engine/types';
import type { TransformMode } from '../hooks/usePlayInteraction/transform';
import type { ActiveDistribute } from '../hooks/usePlayInteraction/distribute';
import type { SkillActionDef } from '../skillActionRegistry';
import type { PlayRules } from '../../gameview/gameViewHelpers';

type Player = GameView['players'][number];

/** 浅比较两个只读数组(元素为 primitive,用 === 比较) */
export function shallowArrayEqual<T>(a: readonly T[], b: readonly T[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

/** 浅比较两个对象(比较 own enumerable keys + 值,值为 primitive) */
export function shallowObjectEqual<T extends object>(a: T, b: T): boolean {
  if (a === b) return true;
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  for (const k of keysA) {
    if (a[k as keyof T] !== b[k as keyof T]) return false;
  }
  return true;
}

/** 浅比较两个 Set */
export function shallowSetEqual<T>(a: Set<T>, b: Set<T>): boolean {
  if (a === b) return true;
  if (a.size !== b.size) return false;
  for (const v of a) {
    if (!b.has(v)) return false;
  }
  return true;
}

/** 比较 marks 数组(按 id + payload JSON 比较) */
function marksEqual(a: Player['marks'], b: Player['marks']): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i].id !== b[i].id) return false;
    if (JSON.stringify(a[i].payload) !== JSON.stringify(b[i].payload)) return false;
  }
  return true;
}

/**
 * 比较两个 Player 的**可见字段**(影响座位卡/角色卡渲染的字段)。
 * cardMap 查找不在此比较——cardId 不变则卡片显示不变。
 */
export function playerVisibleEqual(a: Player, b: Player): boolean {
  return (
    a.name === b.name &&
    a.character === b.character &&
    a.health === b.health &&
    a.maxHealth === b.maxHealth &&
    a.alive === b.alive &&
    a.identity === b.identity &&
    a.identityHidden === b.identityHidden &&
    a.handCount === b.handCount &&
    shallowArrayEqual(a.skills, b.skills) &&
    shallowObjectEqual(a.equipment, b.equipment) &&
    shallowArrayEqual(a.pendingTricks ?? [], b.pendingTricks ?? []) &&
    marksEqual(a.marks, b.marks)
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// 内容级可比较键
//
// 背景(消息形态限定,决定了 comparator 该比什么):
// viewReducer 现为 immer COW——每条带 view 的 event 只重建被写的 player/slice,
// 未触碰的 player 保持引用。因此「某个 player 引用是否变化」取决于事件内容,
// 不能作为稳定输入;对玩家集合仍必须比**内容**。
//
// 下面三个键分别对应三类被计划文档误判为「引用稳定」的输入:
//   perspectiveHand → card id 序列(handIdsEqual)
//   orderedPlayers  → (index, name, alive, character) 元组序列(seatOrderEqual)
//   view.players    → name/alive 序列(playerNamesAliveEqual,照抄 zoneInfoBarPropsEqual)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 比较两串手牌的**内容**(card id 序列)。
 * 牌内容按 cardId 不可变(create.ts 预填全部标准牌;选将/当作 只新增 id),
 * 故 cardId 序列一致 ⇒ 手牌渲染结果一致。
 */
export function handIdsEqual(a: readonly Card[], b: readonly Card[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i].id !== b[i].id) return false;
  }
  return true;
}

/**
 * 比较两串**座位序玩家**的内容:(index, name, alive, character) 元组序列。
 * orderedPlayers(useSeatOrder)每条 view 事件重建数组,但座位顺序与玩家内容
 * 只在真正变化时才变 → 元组序列是它的内容级形态。
 */
export function seatOrderEqual(a: readonly Player[], b: readonly Player[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (
      a[i].index !== b[i].index ||
      a[i].name !== b[i].name ||
      a[i].alive !== b[i].alive ||
      a[i].character !== b[i].character
    ) {
      return false;
    }
  }
  return true;
}

/**
 * 比较两串玩家的**名称/存活**序列(照抄 zoneInfoBarPropsEqual 的写法)。
 * 逐位比较,顺序敏感——players 的下标即座次。
 */
export function playerNamesAliveEqual(a: readonly Player[], b: readonly Player[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i].name !== b[i].name || a[i].alive !== b[i].alive) return false;
  }
  return true;
}

// ─────────────────────────────────────────────────────────────────────────────
// 出牌交互值对象的内容级比较键
//
// play(usePlayInteraction 的返回对象)每次渲染重建,其中几个字段是**值对象/集合**,
// 每次渲染都是新引用 → memo comparator 必须比内容。这里只覆盖各组件**渲染实际读取**
// 的字段:多比无意义(拖慢比较器),少比会陈旧(按钮/置灰状态停在旧值)。
// ─────────────────────────────────────────────────────────────────────────────

/**
 * transformMode 内容比较:技能/动作标识 + 选牌范围 + 已选牌 id 序列(顺序敏感)。
 * cardFilter/comboFilter/transform 来自技能声明(模块加载后不再变)→ 不比较。
 */
export function transformModeEqual(a: TransformMode | null, b: TransformMode | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.skillId === b.skillId &&
    a.actionType === b.actionType &&
    a.wrapperName === b.wrapperName &&
    a.minCards === b.minCards &&
    a.maxCards === b.maxCards &&
    shallowArrayEqual(a.selectedCardIds, b.selectedCardIds)
  );
}

/**
 * activeDistribute 内容比较:技能/动作标识 + 外部目标标记 +
 * prompt 的标题/模式/总张数上下限 + 候选牌 id 序列。
 */
export function activeDistributeEqual(
  a: ActiveDistribute | null,
  b: ActiveDistribute | null,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.skillId === b.skillId &&
    a.actionType === b.actionType &&
    a.externalTargetSelection === b.externalTargetSelection &&
    a.prompt.title === b.prompt.title &&
    a.prompt.mode === b.prompt.mode &&
    a.prompt.minTotal === b.prompt.minTotal &&
    a.prompt.maxTotal === b.prompt.maxTotal &&
    shallowArrayEqual(a.cardIds, b.cardIds)
  );
}

/** distAllocations 内容比较:分配目标 + 牌 id 序列(渲染读 cardIds 归属与总数)。 */
export function distAllocationsEqual(
  a: ReadonlyArray<{ target: number; cardIds: string[] }>,
  b: ReadonlyArray<{ target: number; cardIds: string[] }>,
): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  return a.every(
    (item, i) => item.target === b[i].target && shallowArrayEqual(item.cardIds, b[i].cardIds),
  );
}

/** playButtonState 内容比较:{canPlay, targetLabel}。 */
export function playButtonStateEqual(
  a: { canPlay: boolean; targetLabel: string } | null,
  b: { canPlay: boolean; targetLabel: string } | null,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.canPlay === b.canPlay && a.targetLabel === b.targetLabel;
}

/** transformSubmit 内容比较:{needsTarget, canSubmit}。 */
export function transformSubmitEqual(
  a: { needsTarget: boolean; canSubmit: boolean } | null,
  b: { needsTarget: boolean; canSubmit: boolean } | null,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.needsTarget === b.needsTarget && a.canSubmit === b.canSubmit;
}

/** altActions 内容比较:按钮 key 与文案用 skillId+actionType+label。 */
export function altActionsEqual(a: SkillActionDef[], b: SkillActionDef[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  return a.every(
    (act, i) =>
      act.skillId === b[i].skillId &&
      act.actionType === b[i].actionType &&
      act.label === b[i].label,
  );
}

/** playRules 内容比较:渲染只读 multiTarget;其余 primitive 字段一并比较。 */
export function playRulesEqual(a: PlayRules | null, b: PlayRules | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.needsTarget === b.needsTarget &&
    a.hasSlots === b.hasSlots &&
    a.slotCount === b.slotCount &&
    a.selfTarget === b.selfTarget &&
    a.multiTarget === b.multiTarget
  );
}

/** 求桃窗口无牌型救援按钮(AwaitingPrompt 壳按 view + activeWhen 投影):内容比较。 */
export interface RescueButton {
  skillId: string;
  label: string;
}

export function rescueButtonsEqual(
  a: readonly RescueButton[],
  b: readonly RescueButton[],
): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i].skillId !== b[i].skillId || a[i].label !== b[i].label) return false;
  }
  return true;
}

// tests/client/playFixture.ts
// PlayInteractionResult 夹具(usePlayInteraction 的返回对象)。
//
// 该对象有 ~50 个字段(状态 + 派生值 + handler),组件测试里手写全量字段容易漏字段
// (漏一个就是 TS 报错,补一个默认值又容易写错语义)→ 集中在此:默认值 + 局部覆盖。
//
// 非测试文件:vitest 只收集 tests/**/*.test.{ts,tsx}。
import type { PlayInteractionResult } from '@/hooks/usePlayInteraction';

const noop = () => {};

/** 造一份 play 结果;over 只需给出关心的字段。 */
export function makePlay(over: Partial<PlayInteractionResult> = {}): PlayInteractionResult {
  const base: PlayInteractionResult = {
    // ─── 选中的牌/目标 ───
    selectedCardId: null,
    selectedTarget: null,
    selectedKillTarget: null,
    selectedMultiTargets: [],
    selectedForDiscard: [],
    // ─── 索引派生 ───
    activeSkillKeys: [],
    canPlayHandCard: () => false,
    handCardPlayability: () => 'blocked',
    // ─── 转化模式 ───
    transformMode: null,
    transformWrapperName: null,
    transformEquipCandidateIds: null,
    transformSelectedEquipIds: [],
    // ─── distribute ───
    distributeMode: null,
    activeDistribute: null,
    isDistributeActive: false,
    distSelected: new Set<string>(),
    distAllocations: [],
    distTargetName: null,
    distExternalCandidates: [],
    // ─── 派生量 ───
    selectedCard: null,
    selectedUseAction: undefined,
    selectedTargetFilter: null,
    playRules: null,
    selectedActive: false,
    playButtonState: null,
    isRespondTransformContext: false,
    selectedRespondCardId: null,
    respondTargetName: null,
    respondTargets: [],
    respondCandidates: [],
    respondCard: undefined,
    respondNeedsTarget: false,
    respondTargetReady: false,
    altActions: [],
    // ─── handlers ───
    handleCardClick: noop,
    handlePlayCard: noop,
    handleTargetClick: noop,
    handleSkillAction: noop,
    handleTransformPlay: noop,
    handleRespond: noop,
    handlePlayRespond: noop,
    handleEndTurn: noop,
    endTurnArmed: false,
    handleConfirmDiscard: noop,
    handleDiscardSelectAll: noop,
    handleDiscardInvert: noop,
    handleTransformSelectAll: noop,
    handleTransformInvert: noop,
    isTargetable: () => false,
    skillTargetMode: false,
    clearRespondSelection: noop,
    handleCardDoubleClick: noop,
    transformSubmit: null,
    distSubmit: null,
    handleDistToggle: noop,
    handleDistSelectAll: noop,
    handleDistInvert: noop,
    handleDistAllocate: noop,
    handleDistSubmit: noop,
    handleDistClear: noop,
    cancelTransform: noop,
    cancelSelection: noop,
    clearDiscard: noop,
    setDistributeMode: noop,
  };
  return { ...base, ...over };
}

// src/client/hooks/usePlayInteraction.ts
// 出牌交互状态机 hook(外壳,组合子 hook)。从 GameView.tsx 抽出。
//
// 结构(1593 行拆分为 4 个子 hook + 外壳,纯结构搬运,props/返回接口不变):
//   - usePlayInteraction/discard.ts    弃牌阶段交互(selectedForDiscard/确认/全选/反选/兜底)
//   - usePlayInteraction/respond.ts    回应窗口交互(回应选牌/目标/handleRespond 族)
//   - usePlayInteraction/transform.ts  转化技模式+提交(useTransformMode + useTransformSubmit)
//   - usePlayInteraction/distribute.ts distribute 分配/选牌(主动技 + 被动遗计)
//   - usePlayInteraction/orderedSelection.ts 有序多选共享工具(FIFO 淘汰/全选/反选)
//   - usePlayInteraction/common.ts     子 hook 共享的 PlaySend 类型
//
// 外壳保留(跨模式状态与派生):
//   - 出牌选中(selectedCardId/selectedTarget/selectedKillTarget/selectedMultiTargets)
//   - 主动技选目标模式(pendingSkillAction)、altAction 覆盖(altActionOverride)
//   - 派生量 selectedUseAction/selectedTargetFilter/playRules/selectedActive/
//     altActions/playButtonState(转化方向 transformWrapperName 来自 transform 子 hook,
//     但产出牌 use action 的查找与出牌路径共享,故派生留在外壳)
//   - 跨模式 dispatcher:handleCardClick/handleTargetClick/handleCardDoubleClick/
//     handleSkillAction/isTargetable(各模式分支委托对应子 hook)
//
// 子 hook 挂载顺序约束:useTransformMode(状态+方向)必须先于 selectedUseAction/playRules
// 派生;useTransformSubmit 消费这些派生量,必须在其后(详见 transform.ts 头注)。
//
// 不管理:手牌拖拽重排(useHandReorder)、视角切换、WS 连接。

import { useState, useCallback, useEffect, useMemo, useRef, type RefObject } from 'react';
import { useEventCallback } from './useEventCallback';
import type {
  ActionPrompt,
  Card,
  GameView,
  Json,
  DistributePrompt,
  PendingView,
  TargetFilter,
} from '../../engine/types';
import type { SkillActionDef } from '../skillActionRegistry';
import {
  getPendingRequestedName,
  type PendingRespondInfo,
} from '../../gameview/pendingRespond';

import {
  buildPlayParams,
  derivePlayRules,
  findUseActionForCard,
  findUseActionByProducedName,
  isFreePlayWindow,
  extractCardFilter,
  getTargetFilter,
  getSelfTarget,
  materialPoolCardsFrom,
  materialZoneAllows,
  ownEquipCards,
  selectedTargetNamesOf,
  targetShapeFor,
  singleTargetParams,
  promptTargetBounds,
  resolveOwnCard,
} from '../../gameview/gameViewHelpers';
import { createCardFlyAnimation } from '../utils/cardFlyAnimation';
import {
  altActionsOf,
  cardEntry,
  cardPlayabilityOf,
  distributeTargets,
  skillActivationKeysOf,
  someTransformEntry,
  respondTargetEntries,
  selectionValid,
  skillTargetable,
  targetToggleable,
  toggleTargets,
  transformEntry,
  useActionIndex,
  type CardPlayability,
} from './usePlayInteraction/actionIndex';
import { useDiscardInteraction } from './usePlayInteraction/discard';
import { useRespondInteraction } from './usePlayInteraction/respond';
import {
  useTransformMode,
  useTransformSubmit,
  type TransformMode,
} from './usePlayInteraction/transform';
import {
  useDistributeInteraction,
  type ActiveDistribute,
} from './usePlayInteraction/distribute';

export interface PlayInteractionParams {
  view: GameView;
  perspectiveIdx: number;
  perspectiveHand: Card[];
  /** 当前视角玩家的技能 actions */
  skillActions: SkillActionDef[];
  /** pending 原始对象(可能 null) */
  pending: PendingView | null;
  /** 是否弃牌窗口 */
  isDiscardPhase: boolean;
  /** 弃牌窗口最少/最多张数 */
  discardMin: number;
  discardMax: number;
  /** 是否当前视角在等待回应(阻塞型) */
  isPerspectiveAwaiting: boolean;
  /** 已 resolve 的 respond 信息(usePendingState memo 后传入) */
  pendingRespondInfo: PendingRespondInfo | null;
  /** 广播型 pending 的去重 key */
  broadcastKey: string;
  /** 广播跳过标记函数(usePendingState 提供) */
  markBroadcastSkipped: (key: string) => void;
  /** pending target 座次 */
  pendingTargetIdx: number;
  /** 发送 action 的底层函数(GameView 的 send) */
  send: (
    skillId: string,
    actionType: string,
    params: Record<string, Json>,
    preceding?: Array<{ skillId: string; actionType: string; params: Record<string, Json> }>,
  ) => void;
  /** 手牌列表容器 ref(出牌飞行动画定位用) */
  handListRef: RefObject<HTMLDivElement | null>;
}

export interface PlayInteractionResult {
  // ─── 选中的牌/目标 ───
  selectedCardId: string | null;
  selectedTarget: string | null;
  selectedKillTarget: string | null;
  /** 多目标(铁索连环 1-2 人)已选目标 name 集合;单/槽位路径为空 */
  selectedMultiTargets: string[];
  /** 弃牌阶段多选(有序数组,插入顺序;FIFO 淘汰依赖此顺序) */
  selectedForDiscard: string[];
  // ─── 索引派生(技能按钮激活 / 手牌可点;与无头枚举同一份产出) ───
  /** 技能按钮激活键(`skillId:actionType#变体下标`,内容可比的数组):
   *  PlayerCardLarge 的变体按钮与 EquipColumn 的「⚡ 可发动」都以此为准 */
  activeSkillKeys: readonly string[];
  /** 手牌在出牌阶段能否点击(自由出牌窗口;索引有主出牌条目,或技能 action 仍在
   *  异步注册时乐观放行——见 CardPlayability) */
  canPlayHandCard: (card: Card) => boolean;
  /** 手牌的索引可点性(handDisabledReason 据此区分「仅用于响应」与「条件不满足」) */
  handCardPlayability: (card: Card) => CardPlayability;
  // ─── 转化模式 ───
  transformMode: TransformMode | null;
  /** 当前转化方向的产出牌名(由选中的牌决定;未选牌时为进入模式时的样本名)。
   *  按钮文案与主 action 查找都用它——多向转化技的方向必须跟随选牌。 */
  transformWrapperName: string | null;
  /** 当前转化模式下装备区可点的原料牌 id(内容可比;非转化模式 null),EquipColumn clickable 判据 */
  transformEquipCandidateIds: readonly string[] | null;
  /** 当前转化模式下已选中的装备区原料牌 id(内容可比;仅高亮用) */
  transformSelectedEquipIds: readonly string[];
  // ─── distribute ───
  distributeMode: { skillId: string; actionType: string; prompt: DistributePrompt } | null;
  activeDistribute: ActiveDistribute | null;
  isDistributeActive: boolean;
  distSelected: Set<string>;
  distAllocations: Array<{ target: number; cardIds: string[] }>;
  distTargetName: string | null;
  /**
   * distribute 外部候选牌:候选 id 中不在当前视角手牌/装备区里的牌。
   * 这些牌(牌堆顶/目标手牌/目标装备)必须单独渲染,因为手牌区/装备区的
   * 候选高亮逻辑无法覆盖它们(观星/界观星/界恂恂/界称象/界破军/界镇军)。
   * 牌内容通过 view.cardMap[id] 查得(全量标准牌已预填充)。
   */
  distExternalCandidates: Card[];
  // ─── 派生量 ───
  selectedCard: Card | null;
  selectedUseAction: SkillActionDef | undefined;
  selectedTargetFilter: import('../../engine/types').TargetFilter | null;
  playRules: import('../../gameview/gameViewHelpers').PlayRules | null;
  selectedActive: boolean;
  playButtonState: { canPlay: boolean; targetLabel: string } | null;
  /** 被询问杀(南蛮/决斗)时的回应上下文:转化技当杀打出走此路径 */
  /** 转化技回应上下文:pending 请求的牌名 = 转化后牌名(杀/闪/无懈可击 等)。
   *  转化技按钮据此在回应窗口激活,提交走 <请求牌名>.respond + preceding transform。 */
  isRespondTransformContext: boolean;
  /** useCard 类回应选中的牌 id(点牌选中,再点「打出」出牌);非回应窗口为 null */
  selectedRespondCardId: string | null;
  /** useCardAndTarget 类回应(借刀杀人/出杀)选中的目标座次 name;非此模式为 null */
  respondTargetName: string | null;
  respondTargets: number[];
  /** 回应窗口可选牌(与无头枚举共用 respondCandidates 单一口径;可能含装备区牌,
   *  供 GameView 的候选计数/装备区高亮与 AwaitingPrompt 可选数文案使用) */
  respondCandidates: Card[];
  /** 当前选中的回应牌(候选集内按 id 解析;未选中为 undefined;可能来自装备区) */
  respondCard: Card | undefined;
  /** 当前回应是否需要选目标(useCardAndTarget 且非 selfTarget) */
  respondNeedsTarget: boolean;
  /** respond 目标是否已满足(选了牌 + 选了目标) */
  respondTargetReady: boolean;
  /** 选中牌的可用替代动作(如铁索连环·重铸),均已 active */
  altActions: SkillActionDef[];
  // ─── handlers ───
  handleCardClick: (card: Card) => void;
  handlePlayCard: () => void;
  handleTargetClick: (name: string) => void;
  handleSkillAction: (action: SkillActionDef, extraParams?: Record<string, Json>) => void;
  handleTransformPlay: (targetName: string) => void;
  handleRespond: (cardId?: string) => void;
  /** useCard 类回应「打出」按钮:用选中的回应牌出牌 */
  handlePlayRespond: () => void;
  handleEndTurn: () => void;
  /** 结束回合待确认态(防误触):本回合未出过任何牌、且仍有可出动作时,第一次触发
   *  「结束回合」(按钮 / 快捷键 E)只置位本态,3 秒内再次触发才真正结束;
   *  超时、出牌、阻塞型询问出现、回合切换都会自动解除。 */
  endTurnArmed: boolean;
  handleConfirmDiscard: () => void;
  /** 弃牌阶段:全选(截断到 discardMax) */
  handleDiscardSelectAll: () => void;
  /** 弃牌阶段:反选(超 discardMax 时按 FIFO 取尾部) */
  handleDiscardInvert: () => void;
  /** 多卡转化:全选(截断到 maxCards) */
  handleTransformSelectAll: () => void;
  /** 多卡转化:反选(超 maxCards 时按 FIFO 取尾部) */
  handleTransformInvert: () => void;
  isTargetable: (i: number) => boolean;
  /** 主动技选目标模式:selectTarget/choosePlayer 型技能按钮已点开、等待点座位选目标。
   *  座位环据此进入「可选目标」高亮态(与 playRules.needsTarget 同一套 UI 语义)。 */
  skillTargetMode: boolean;
  /** 清空回应选牌/换目标(Esc 快捷键用):与 pending 切换自动清空同一对 setter */
  clearRespondSelection: () => void;
  /** 双击手牌:可回应牌直接打出(无需目标时);自由出牌无目标牌直接出,
   *  需目标的退化为单击选中。两步确认仍保留——双击是快捷路径,不是替代。 */
  handleCardDoubleClick: (card: Card) => void;
  /** 转化提交派生(与 CenterActionBar「使用」按钮同源,Enter 快捷键复用) */
  transformSubmit: { needsTarget: boolean; canSubmit: boolean } | null;
  /** distribute 提交派生(与 CenterActionBar 提交按钮同源,Enter 快捷键复用) */
  distSubmit: { canSubmit: boolean; label: string } | null;
  // distribute handlers
  handleDistToggle: (id: string) => void;
  /** distribute select 模式(制衡):全选所有候选,截断到 maxTotal */
  handleDistSelectAll: () => void;
  /** distribute select 模式(制衡):反选,取候选中未选的,超 maxTotal 取尾部 */
  handleDistInvert: () => void;
  handleDistAllocate: (targetIdx: number) => void;
  handleDistSubmit: () => void;
  handleDistClear: () => void;
  // 清理函数
  cancelTransform: () => void;
  cancelSelection: () => void;
  clearDiscard: () => void;
  setDistributeMode: (
    mode: { skillId: string; actionType: string; prompt: DistributePrompt } | null,
  ) => void;
}

/**
 * 出牌交互状态机。
 * 封装 GameView 原先散落在组件体内的所有出牌/回应/弃牌/转化/distribute 交互逻辑。
 */
export function usePlayInteraction(
  isMyTurn: boolean,
  canOperate: boolean,
  p: PlayInteractionParams,
): PlayInteractionResult {
  const { view, perspectiveIdx, perspectiveHand, skillActions } = p;
  const {
    pending,
    isDiscardPhase,
    discardMin,
    discardMax,
    isPerspectiveAwaiting,
    pendingRespondInfo,
    broadcastKey,
    markBroadcastSkipped,
    pendingTargetIdx,
    send,
    handListRef,
  } = p;

  const isMyAwaiting = isPerspectiveAwaiting && canOperate;

  // ─── 结束回合防误触 ───
  // 「本回合没有提交过任何出牌/技能动作,且此刻仍有可出的动作」时,结束回合疑似误触:
  // 第一次触发只进入待确认态(endTurnArmed),3 秒内再次触发才真正结束。
  // 已出过牌、或没有任何可出动作时保持一键结束。
  // 「已行动」按回合键(轮数 + 当前回合角色)记录:回合切换后自然失效。
  const turnKey = `${view.turn.round}#${view.currentPlayerIndex}`;
  const [actedTurnKey, setActedTurnKey] = useState<string | null>(null);
  /** 出牌/技能动作的发送入口:与 send 同签名,额外记下「本回合已行动」 */
  const sendPlay: PlayInteractionParams['send'] = useCallback(
    (skillId, actionType, params, preceding) => {
      setActedTurnKey(turnKey);
      // 保持 send 的实参个数:preceding 缺省时不传 undefined(调用方与测试按 3 参断言)
      if (preceding === undefined) send(skillId, actionType, params);
      else send(skillId, actionType, params, preceding);
    },
    [turnKey, send],
  );
  const [endTurnArmed, setEndTurnArmed] = useState(false);

  // 回应窗口请求的牌名:询问X → X(询问杀/询问闪);请求回应 'R/...' → R(杀/respondKill、
  // 无懈可击、闪、桃/求桃…)。转化技(武圣/丈八蛇矛/龙胆/倾国/看破)在该窗口下可"当 R 打出"。
  // 解析与无头 availableActions 共享 getPendingRequestedName(原两处逐字重复);
  // 此处仅叠加浏览器侧闸门:仅本视角被询问(isMyAwaiting)时生效。
  const pendingRequestedName = isMyAwaiting ? getPendingRequestedName(pending, perspectiveIdx) : null;

  /** 转化技回应上下文:当前 pending 请求的牌名与转化后的牌名一致 → 转化牌走 R.respond 路径。
   *  覆盖 杀(武圣/丈八蛇矛/龙胆/界龙胆:南蛮/决斗/激将)、闪(倾国/龙胆:被杀指定)、
   *  无懈可击(看破:广播窗口)等所有"被要求打出某牌"的窗口。
   *  此前只认 杀(询问杀 / 请求回应 杀/respondKill)→ 倾国/看破/龙胆的闪侧整类无法回应。 */
  const isRespondTransformContext =
    pendingRequestedName !== null &&
    !!pending &&
    (pending.target === perspectiveIdx || pending.target < 0);

  // ─── 状态(外壳:出牌选中 + 主动技选目标)───
  const [selectedCardId, setSelectedCardId] = useState<string | null>(null);
  const [selectedTarget, setSelectedTarget] = useState<string | null>(null);
  /** 主动技选目标模式:点击 selectTarget/choosePlayer 型技能按钮后置位(见 handleSkillAction),
   *  提交或取消时清空。座位可选性由 isTargetable 按该 action 的 prompt 判定;
   *  params 保存按钮变体参数(强袭代价 cost),提交时一并发出。 */
  const [pendingSkillAction, setPendingSkillAction] = useState<{
    action: SkillActionDef;
    params: Record<string, Json>;
    /** 进入选目标模式时已捕获的变体代价牌(强袭「先选武器→点按钮→选目标」顺序:
     *  入口即清空 selectedCardId,提交时重填拿不到,须快照于此)。 */
    cardId?: string;
  } | null>(null);
  const [selectedKillTarget, setSelectedKillTarget] = useState<string | null>(null);
  // 多目标(铁索连环 max>=2):点击目标累加为集合,与单选/槽位路径互斥
  const [selectedMultiTargets, setSelectedMultiTargets] = useState<string[]>([]);
  // altAction 覆盖:用户点击替代 use action(如断粮)按钮后,用它覆盖默认 selectedUseAction,
  // 使后续选目标 + 提交走该 action 而非主 use action(如杀)。选中牌变化/提交后清除。
  const [altActionOverride, setAltActionOverride] = useState<SkillActionDef | null>(null);

  const perspectiveEquipment = useMemo(
    () => view.players[perspectiveIdx]?.equipment ?? {},
    [view.players, perspectiveIdx],
  );

  const nameToIndex = useCallback(
    (name: string): number => {
      return view.players.findIndex((pl) => pl.name === name);
    },
    [view.players],
  );

  // ─── 动作索引(所有合法性判定的唯一来源)───
  // 无头枚举器一次产出(enumerateAvailableActions + appendRespondActions)+ 分桶:
  // 哪些牌可出(主出牌/替代出法/转化)、目标候选/能否再加一个、技能按钮可选哪些目标、
  // distribute 可点哪些座位、回应候选牌与目标。判据与无头/AI/bot 同一份(引擎
  // validate 唯一权威);同一 view 对象下的重渲染(动画/flash)不重跑枚举。
  const actionIndex = useActionIndex({
    view,
    seatIndex: perspectiveIdx,
    hand: perspectiveHand,
    skillActions,
    pending,
    pendingRespondInfo,
  });

  // ─── 索引派生:技能按钮激活键 / 手牌可点性 ───
  // 浏览器里「按钮可点 / 手牌可点」不再各自调 isActiveAction(第二份判据),统一取索引:
  // 引擎不接受的动作没有条目 → 组件置灰(带原因)或不出按钮。
  const activeSkillKeys = useMemo(
    () => skillActivationKeysOf(actionIndex, skillActions),
    [actionIndex, skillActions],
  );
  /** 此刻是否有可出的动作:任一技能按钮激活,或任一手牌可点(与浏览器按钮同一判据) */
  const hasPlayableNow = useMemo(
    () =>
      isMyTurn &&
      canOperate &&
      (activeSkillKeys.length > 0 ||
        perspectiveHand.some((card) => {
          const playability = cardPlayabilityOf(actionIndex, card);
          return playability === 'playable' || playability === 'registering';
        })),
    [isMyTurn, canOperate, activeSkillKeys, perspectiveHand, actionIndex],
  );
  const canPlayHandCardImpl = useCallback(
    (card: Card) => {
      if (!isMyTurn || !canOperate) return false;
      const playability = cardPlayabilityOf(actionIndex, card);
      return playability === 'playable' || playability === 'registering';
    },
    [isMyTurn, canOperate, actionIndex],
  );
  // 引用恒定:HandArea / GameView 的 memo comparator 比引用,依赖里有 view 相关值。
  const canPlayHandCard = useEventCallback(canPlayHandCardImpl);
  const handCardPlayabilityImpl = useCallback(
    (card: Card) => cardPlayabilityOf(actionIndex, card),
    [actionIndex],
  );
  const handCardPlayability = useEventCallback(handCardPlayabilityImpl);

  // ─── 子 hook 组合(各自的 state/reset effect 已随迁)───
  // 弃牌阶段交互
  const discard = useDiscardInteraction({
    pending,
    isDiscardPhase,
    discardMin,
    discardMax,
    perspectiveHand,
    pendingRespondInfo,
    send,
  });
  const {
    selectedForDiscard,
    toggleDiscardCard,
    handleConfirmDiscard,
    handleDiscardSelectAll,
    handleDiscardInvert,
    clearDiscard,
  } = discard;

  // 回应窗口交互(弃牌窗口的回应分支委托 discard)
  const respond = useRespondInteraction({
    view,
    perspectiveIdx,
    pending,
    isMyAwaiting,
    isDiscardPhase,
    pendingRespondInfo,
    pendingTargetIdx,
    broadcastKey,
    markBroadcastSkipped,
    send,
    discardRespond: discard.respondInDiscardWindow,
    actionIndex,
  });
  const {
    selectedRespondCardId,
    respondTargetName,
    respondTargets,
    respondTargetFilter,
    respondNeedsTarget,
    respondCandidates,
    respondCard,
    respondTargetReady,
    handleRespond,
    handlePlayRespond,
    clearRespondSelection,
    handleCardClick: handleRespondCardClick,
    handleCardDoubleClick: handleRespondCardDoubleClick,
    toggleSeatTarget: toggleRespondSeatTarget,
  } = respond;

  // 转化模式(状态 + 方向派生;先于下方 selectedUseAction/playRules 派生挂载)
  const transformModeState = useTransformMode({
    view,
    perspectiveIdx,
    perspectiveHand,
    perspectiveEquipment,
    skillActions,
    selectedCardId,
    setSelectedCardId,
    setSelectedTarget,
  });
  const {
    transformMode,
    setTransformMode,
    transformWrapperName,
    handleModeCardClick,
    handleTransformSelectAll,
    handleTransformInvert,
    cancelTransform,
    transformEquipCandidateIds,
    transformSelectedEquipIds,
  } = transformModeState;

  // distribute(主动技 + 被动遗计)
  const distribute = useDistributeInteraction({
    view,
    perspectiveIdx,
    perspectiveHand,
    perspectiveEquipment,
    skillActions,
    pending,
    isMyAwaiting,
    pendingRespondInfo,
    send: sendPlay,
    nameToIndex,
  });
  const { activeDistribute, isDistributeActive, setDistributeMode } = distribute;
  const {
    distSelected,
    distAllocations,
    distTargetName,
    distExternalCandidates,
    handleDistToggle,
    handleDistSelectAll,
    handleDistInvert,
    handleDistAllocate,
    handleDistSubmit,
    handleDistClear,
    handleSeatClick: handleDistSeatClick,
    distSubmit,
  } = distribute;

  // ─── state 重置 effects(外壳自有选中态;子 hook 的重置 effect 已随迁)───
  // 换牌时清空槽位 B 目标与多目标集合(与 selectedKillTarget 同源,覆盖所有选牌/重置路径)
  useEffect(() => {
    setSelectedKillTarget(null);
    setSelectedMultiTargets([]);
  }, [selectedCardId]);

  // 普通选牌:离开自由出牌窗口(回合结束/弃牌/阻塞询问)时清空,避免「取消选择」残留。
  useEffect(() => {
    if (
      isFreePlayWindow({
        isMyTurn,
        phase: view.phase,
        pending,
        hasOtherBlockingPending: view.hasOtherBlockingPending,
      })
    )
      return;
    setSelectedCardId(null);
    setSelectedTarget(null);
  }, [isMyTurn, view.phase, view.hasOtherBlockingPending, pending]);

  // 选中牌已不在手牌(被打出/被偷/视图更新移除,或误点装备区装备)时清空,
  // 避免 selectedCardId 指向已不存在的牌 → 「取消选择」按钮残留却无牌高亮。
  // 转化模式例外:原料区域允许装备区的转化技(界武圣/双雄/解围 等)选中装备区牌时保留。
  useEffect(() => {
    if (selectedCardId && !perspectiveHand.some((c) => c.id === selectedCardId)) {
      const equipCard = transformMode
        ? resolveOwnCard(perspectiveHand, perspectiveEquipment, view.cardMap, selectedCardId)
        : undefined;
      if (
        !transformMode ||
        !equipCard ||
        !transformMode.cardFilter(equipCard) ||
        !materialZoneAllows(transformMode.zones, '装备')
      ) {
        setSelectedCardId(null);
        setSelectedTarget(null);
      }
    }
    // 选中牌变化时清除 altAction 覆盖(避免覆盖指向已失效的牌)
    setAltActionOverride(null);
  }, [selectedCardId, perspectiveHand, transformMode, perspectiveEquipment, view.cardMap]);

  // ─── 派生:选中的牌 + use action ───
  // 转化模式允许装备区原料:选中牌解析与无头枚举同源(resolveOwnCard:手牌 ∪ 自己装备区)。
  const selectedCard = selectedCardId
    ? transformMode
      ? (resolveOwnCard(perspectiveHand, perspectiveEquipment, view.cardMap, selectedCardId) ??
        null)
      : (perspectiveHand.find((c) => c.id === selectedCardId) ?? null)
    : null;

  // (转化方向 transformWrapperName 由 transform 子 hook 派生,方向随选牌;
  //  方向求值与无头枚举共享 producedNameOf,见 transform.ts。)
  const selectedUseAction = (() => {
    if (transformMode) {
      if (!transformWrapperName) return undefined;
      // 产出牌 use action 查找与无头枚举(buildTransformUseAction → resolveProducedAction)
      // 同源:按「产出牌名 + 真实 type」的 cardFilter 匹配(findUseActionByProducedName),
      // 不再用 skillId===产出牌名 的字符串巧合等价。
      // 原料牌:单卡转化(武圣/龙胆)=当前选中牌;多卡转化(丈八蛇矛)=首张已选原料,
      // 未选时回退模式样本牌(transformWrapperName 未选牌时本就按该样本求名,同源)。
      const firstSelectedMaterial =
        transformMode.selectedCardIds.length > 0
          ? resolveOwnCard(perspectiveHand, perspectiveEquipment, view.cardMap, transformMode.selectedCardIds[0])
          : undefined;
      const sourceCard: Card | undefined =
        transformMode.minCards > 1
          ? (firstSelectedMaterial ??
            (materialZoneAllows(transformMode.zones, '手牌')
              ? perspectiveHand.find((c) => transformMode.cardFilter(c))
              : undefined))
          : (selectedCard ?? undefined);
      if (!sourceCard) return undefined;
      return findUseActionByProducedName(skillActions, transformWrapperName, sourceCard);
    }
    if (!selectedCard) return undefined;
    // altAction 覆盖:用户点了替代 use action(如断粮)后,用它而非默认匹配的主 use action。
    // 仅当 override 的 cardFilter 仍匹配当前选中牌时生效(防迷叠)。
    if (altActionOverride) {
      const filter = extractCardFilter(altActionOverride.prompt);
      if (filter?.(selectedCard)) return altActionOverride;
    }
    return findUseActionForCard(skillActions, selectedCard);
  })();
  // targetFilter/selfTarget 提取与无头枚举(buildCardPlaySkeleton)共享
  // getTargetFilter/getSelfTarget(selectedUseAction 的 prompt 恒为
  // useCard/useCardAndTarget——findUseActionForCard/altActionOverride 都经
  // extractCardFilter 匹配,产出牌 use action 亦然)。
  const selectedTargetFilter = selectedUseAction
    ? getTargetFilter(selectedUseAction.prompt)
    : null;

  // playRules 由 selectedUseAction 派生:selectedUseAction 是 skillActions 数组元素(state),
  // 引用稳定 → memo 后 playRules 引用同样稳定,isTargetable / handleTargetClick /
  // useTransformSubmit 的依赖不再随无关重渲染 churn。
  const playRules = useMemo(
    () =>
      selectedUseAction
        ? derivePlayRules(selectedTargetFilter, getSelfTarget(selectedUseAction.prompt))
        : null,
    [selectedUseAction, selectedTargetFilter],
  );

  // ─── 派生:选中牌的枚举条目(合法性唯一来源)───
  // 主出牌 / 替代出法 = 该牌 + 该 action 的条目是否存在(激活谓词、合法目标、
  // 目标收尾全由枚举器判定);转化 = 已选原料能否构成某个转化条目(产出牌门 /
  // 组合约束 / 目标可行性同理)。旧实现的 isActiveAction / findAltActionsForCard /
  // buildPlayParams(view) 是与之并行的第二份判据,已删除。
  const selectedEntry = cardEntry(actionIndex, selectedCardId, selectedUseAction);
  const transformMaterialIds = transformMode
    ? transformMode.minCards > 1
      ? transformMode.selectedCardIds
      : selectedCardId
        ? [selectedCardId]
        : []
    : [];
  const transformTargetEntry =
    transformMode && transformMaterialIds.length > 0
      ? transformEntry(actionIndex, transformMode, 'use', transformMaterialIds)
      : undefined;
  const selectedActive = selectedUseAction
    ? transformMode
      ? someTransformEntry(actionIndex, transformMode)
      : !!selectedEntry
    : false;

  // ─── 派生:选中牌的替代动作(如铁索连环·重铸)───
  // 替代出法条目由枚举器产出(与无头 findAltActionsForCard 同源);排除当前选中的那个,
  // 避免「已选替代出法」时再渲染一个指向自己的按钮。
  const altActions = useMemo(
    () => altActionsOf(actionIndex, selectedCardId, selectedUseAction),
    [actionIndex, selectedCardId, selectedUseAction],
  );

  // memo:同一 view 对象下的重渲染(动画驱动)不重算目标校验。
  const playButtonState = useMemo(() => {
    if (!selectedCardId) return null;
    const card = perspectiveHand.find((c) => c.id === selectedCardId);
    if (!card || !selectedUseAction || !playRules) return null;
    // 可提交性单判据:目标契约由枚举条目(引擎 validateTargetSelection)判定,参数形状
    // 由 buildPlayParams 装配(与 handlePlayCard 完全同一调用,不传 view:合法性不在此重算)。
    const selected = selectedTargetNamesOf(playRules, {
      target: selectedTarget,
      killTarget: selectedKillTarget,
      multiTargets: selectedMultiTargets,
    }).map((name) => view.players.findIndex((player) => player.name === name));
    const canPlay =
      !!selectedEntry &&
      selectionValid(view, perspectiveIdx, selectedEntry, selected) &&
      buildPlayParams(
        view.players,
        perspectiveIdx,
        card,
        playRules,
        selectedTarget,
        selectedKillTarget,
        selectedMultiTargets,
      ) !== null;
    let targetLabel: string;
    if (playRules.hasSlots) {
      targetLabel =
        canPlay ? ` → A=${selectedTarget} B=${selectedKillTarget}` : ' (请选 A/B 两个目标)';
    } else if (playRules.selfTarget) {
      targetLabel = '';
    } else if (playRules.multiTarget) {
      targetLabel =
        selectedMultiTargets.length > 0 ? ` → ${selectedMultiTargets.join('、')}` : ' (请选目标)';
    } else {
      targetLabel = selectedTarget
        ? ` → ${selectedTarget}`
        : playRules.needsTarget
          ? ' (请选目标)'
          : '';
    }
    return { canPlay, targetLabel };
  }, [
    selectedCardId,
    perspectiveHand,
    selectedUseAction,
    playRules,
    selectedTarget,
    selectedKillTarget,
    selectedMultiTargets,
    view,
    perspectiveIdx,
    selectedEntry,
  ]);

  // 转化提交逻辑:消费上方 playRules/条目派生,必须在其后挂载(见 transform.ts 头注)
  const { handleTransformPlay, transformSubmit } = useTransformSubmit({
    actionIndex,
    transformMode,
    setTransformMode,
    transformWrapperName,
    perspectiveIdx,
    playRules,
    selectedCardId,
    selectedTarget,
    isDistributeActive,
    isRespondTransformContext,
    pendingRequestedName,
    send: sendPlay,
    nameToIndex,
    setSelectedCardId,
    setSelectedTarget,
  });

  // ─── handlers ───
  /** 变体声明的额外代价牌(如强袭·弃武器需要一张武器牌)填入 params.cardId:
   *  优先当前选中的手牌(须满足变体 cardFilter),否则自己的装备区武器。
   *  装备区解析与无头枚举(costCardsOf/ownMaterialCards)共享 ownEquipCards。
   *  变体定位只按 params 引用:PlayerCardLarge 传入的 extraParams 即
   *  prompt.paramVariants[i].params 本体(skillActionVariants 保留引用),本 hook 的
   *  待定选目标模式也存该本体引用(见 handleSkillAction)——引用断链时不补 cardId,
   *  由引擎 validate 显式拒绝(不再做 JSON.stringify 内容兜底)。 */
  const fillVariantCostCard = useCallback(
    (prompt: ActionPrompt, extra: Record<string, Json>, params: Record<string, Json>): void => {
      if (prompt.type !== 'selectTarget' || !prompt.paramVariants) return;
      const variant = prompt.paramVariants.find((v) => v.params === extra);
      const filter = variant?.cardFilter;
      if (!filter || params.cardId !== undefined) return;
      const selected = selectedCardId
        ? perspectiveHand.find((c) => c.id === selectedCardId)
        : undefined;
      const handCard = selected && filter(selected) ? selected : undefined;
      const equipCard = ownEquipCards(perspectiveEquipment, view.cardMap, filter)[0];
      const cost = handCard ?? equipCard;
      if (cost) params.cardId = cost.id;
    },
    [selectedCardId, perspectiveHand, perspectiveEquipment, view.cardMap],
  );

  /** 提交 selectTarget/choosePlayer 型主动技(目标名 → 座次)。
   *  单选(max<=1)技能在点座位时即提交;当前全部 selectTarget/choosePlayer 均 max:1,单选提交。
   *  target/targets 双形状由 singleTargetParams 单点装配(契约注释见其定义)。
   *  @param extra 变体 params 引用(paramVariants[i].params 本体,供 fillVariantCostCard
   *         按引用定位变体) */
  const submitSkillTarget = useCallback(
    (action: SkillActionDef, targetName: string, extra: Record<string, Json>, capturedCardId?: string) => {
      const idx = nameToIndex(targetName);
      if (idx < 0) return;
      const params = singleTargetParams(idx, extra);
      // 变体声明的代价牌(强袭·弃武器):提交时兜底补 params.cardId ——
      // 覆盖「先点技能按钮、后选武器牌、再点目标」的顺序;
      // 「先选武器→点按钮」顺序下选中牌已被清空,用进入 pending 模式时的快照。
      if (params.cardId === undefined && capturedCardId !== undefined) {
        params.cardId = capturedCardId;
      }
      fillVariantCostCard(action.prompt, extra, params);
      sendPlay(action.skillId, action.actionType, params);
      setSelectedTarget(null);
      setSelectedCardId(null);
      setPendingSkillAction(null);
    },
    [nameToIndex, sendPlay, fillVariantCostCard],
  );

  const isTargetable = useCallback(
    (i: number): boolean => {
      // 主动技选目标模式(selectTarget/choosePlayer):该变体下枚举条目是否以 i 为目标
      if (pendingSkillAction) {
        const p = pendingSkillAction.action.prompt;
        if (!view.players[i]?.alive) return false;
        if (p.type === 'selectTarget' || p.type === 'choosePlayer') {
          return skillTargetable(actionIndex, pendingSkillAction.action, pendingSkillAction.params, i);
        }
      }
      if (isDistributeActive && activeDistribute) {
        // 制衡(select)无目标选择;allocate 的可分配目标来自 distribute 条目 validTargets
        if ((activeDistribute.prompt.mode ?? 'allocate') === 'select') return false;
        if (
          !distributeTargets(
            actionIndex,
            activeDistribute.skillId,
            activeDistribute.actionType,
          ).includes(i)
        ) {
          return false;
        }
        // 目标角色数上限(prompt.maxTargets,界仁德「每次只能交给一名角色」= 1):
        // 选满后其余座位不可再选;已选目标保持可点(再点取消,或内部 allocate 继续追加)。
        const maxTargets = activeDistribute.prompt.maxTargets;
        if (maxTargets === undefined) return true;
        const chosenTargets = activeDistribute.externalTargetSelection
          ? distTargetName
            ? [view.players.findIndex((player) => player.name === distTargetName)]
            : []
          : [...new Set(distAllocations.map((a) => a.target))];
        return chosenTargets.length < maxTargets || chosenTargets.includes(i);
      }
      if (isMyAwaiting && respondTargetFilter) {
        // 回应目标:条目契约(已选牌 → 该牌条目;未选牌 → 任一候选牌)
        return targetToggleable(
          view,
          perspectiveIdx,
          respondTargetEntries(actionIndex, selectedRespondCardId),
          respondTargets,
          i,
        );
      }
      if (transformMode) {
        // 转化:产出牌条目的目标契约(未构成条目 → 不可选)
        return transformTargetEntry?.detail.targetFilter
          ? targetToggleable(
              view,
              perspectiveIdx,
              [transformTargetEntry],
              selectedTargetNamesOf(playRules, {
                target: selectedTarget,
                killTarget: selectedKillTarget,
                multiTargets: selectedMultiTargets,
              }).map((name) => view.players.findIndex((player) => player.name === name)),
              i,
            )
          : false;
      }
      // 出牌:有目标契约的条目按引擎 toggle 语义(能否再加一个);无条目/无目标约束
      // (无目标牌、selfTarget)保持「存活即可点」——单选提交不读该选中态。
      if (!selectedEntry?.detail.targetFilter) return !!view.players[i]?.alive;
      return targetToggleable(
        view,
        perspectiveIdx,
        [selectedEntry],
        selectedTargetNamesOf(playRules, {
          target: selectedTarget,
          killTarget: selectedKillTarget,
          multiTargets: selectedMultiTargets,
        }).map((name) => view.players.findIndex((player) => player.name === name)),
        i,
      );
    },
    [
      isDistributeActive,
      activeDistribute,
      distTargetName,
      distAllocations,
      actionIndex,
      perspectiveIdx,
      view,
      selectedEntry,
      selectedTarget,
      playRules,
      selectedMultiTargets,
      selectedKillTarget,
      isMyAwaiting,
      respondTargetFilter,
      respondTargets,
      selectedRespondCardId,
      pendingSkillAction,
      transformMode,
      transformTargetEntry,
    ],
  );

  /** 出牌提交三连:捕卡(飞行动画定位)→ 飞行动画 → send → 清空选中。
   *  在牌元素消失前捕获位置;提交后清空选中,否则牌飞走、离开手牌后 selectedCardId
   *  仍指向它 →「取消选择」残留却无牌高亮。原在 handlePlayCard/handleCardDoubleClick
   *  各手写一份逐字重复。 */
  const submitWithFly = useCallback(
    (
      card: Card,
      skillId: string,
      actionType: string,
      params: Record<string, Json>,
    ) => {
      const cardEl = handListRef.current?.querySelector(
        `[data-card-id="${card.id}"]`,
      ) as HTMLElement | null;
      if (cardEl) createCardFlyAnimation(cardEl, card);
      sendPlay(skillId, actionType, params);
      setSelectedCardId(null);
      setSelectedTarget(null);
    },
    [handListRef, sendPlay],
  );

  const handlePlayCardImpl = useCallback(() => {
    if (!selectedCardId) return;
    const card = perspectiveHand.find((c) => c.id === selectedCardId);
    if (!card || !selectedUseAction) return;
    // rules 与上方 playRules 同源派生,不再重复 derivePlayRules
    if (!playRules) return;
    const rules = playRules;
    // 合法目标 = 枚举条目契约(引擎 validateTargetSelection);参数形状 = buildPlayParams。
    const selected = selectedTargetNamesOf(rules, {
      target: selectedTarget,
      killTarget: selectedKillTarget,
      multiTargets: selectedMultiTargets,
    }).map((name) => view.players.findIndex((player) => player.name === name));
    if (!selectedEntry || !selectionValid(view, perspectiveIdx, selectedEntry, selected)) return;
    const params = buildPlayParams(
      view.players,
      perspectiveIdx,
      card,
      rules,
      selectedTarget,
      selectedKillTarget,
      selectedMultiTargets,
    );
    if (params === null) return;
    // actionType 用 action 自己声明的(而非硬编码 'use'):声明型主动技(蛊惑/界蛊惑)把
    // 声明编码进 actionType(`use:杀`),硬编码 'use' 会让引擎侧找不到 action 条目 → 恒拒。
    submitWithFly(card, selectedUseAction.skillId, selectedUseAction.actionType, params);
  }, [
    selectedCardId,
    perspectiveHand,
    selectedUseAction,
    playRules,
    view,
    perspectiveIdx,
    selectedTarget,
    selectedKillTarget,
    selectedMultiTargets,
    selectedEntry,
    submitWithFly,
  ]);
  /** 引用恒定 + 调用最新闭包:memo impl(CenterActionBar)按引用收下该回调。 */
  const handlePlayCard = useEventCallback(handlePlayCardImpl);

  const handleTargetClickImpl = useCallback(
    (name: string) => {
      const idx = view.players.findIndex((pl) => pl.name === name);
      if (idx >= 0 && !isTargetable(idx)) return;
      // 主动技选目标模式:单选技能(挑衅/强袭/反间 等 max=1)点座位即提交,无需再点按钮
      if (pendingSkillAction) {
        const p = pendingSkillAction.action.prompt;
        const { max: maxTargets } = promptTargetBounds(p);
        if (maxTargets <= 1) {
          submitSkillTarget(
            pendingSkillAction.action,
            name,
            pendingSkillAction.params,
            pendingSkillAction.cardId,
          );
          return;
        }
      }
      if (isDistributeActive && activeDistribute) {
        // distribute 模式点座位(外部目标选择 toggle / 内部 allocate 分配)归 distribute 子 hook
        handleDistSeatClick(name, idx);
        return;
      }
      // respond 模式 useCardAndTarget(借刀杀人/出杀):点目标 toggle 选中,与出牌阶段 selectedTarget 独立
      // (不依赖 selectedCardId/selectedUseAction,respond 时两者均空)。
      if (isMyAwaiting && respondTargetFilter) {
        toggleRespondSeatTarget(idx);
        return;
      }
      // 出牌(含转化)的多目标 / 有序槽位:引擎 toggle 语义 + 条目附注(filter/card)
      if (playRules?.hasSlots || playRules?.multiTarget) {
        const entry = transformMode ? transformTargetEntry : selectedEntry;
        if (entry?.detail.targetFilter) {
          const current = selectedMultiTargets.map((target) =>
            view.players.findIndex((player) => player.name === target),
          );
          const next = toggleTargets(view, perspectiveIdx, [entry], current, idx);
          const names = next.map((target) => view.players[target].name);
          setSelectedMultiTargets(names);
          setSelectedTarget(names[0] ?? null);
          setSelectedKillTarget(playRules.hasSlots ? names[1] ?? null : null);
          return;
        }
      }
      setSelectedTarget(selectedTarget === name ? null : name);
    },
    [
      view,
      isTargetable,
      pendingSkillAction,
      submitSkillTarget,
      isDistributeActive,
      activeDistribute,
      handleDistSeatClick,
      isMyAwaiting,
      respondTargetFilter,
      toggleRespondSeatTarget,
      playRules,
      selectedEntry,
      transformMode,
      transformTargetEntry,
      selectedMultiTargets,
      selectedTarget,
      perspectiveIdx,
    ],
  );
  // 恒定引用:PlayerSeatView 的 playerSeatPropsEqual 比较 onTargetClick 引用;
  // 内层 useCallback 的依赖数组继续受 react-hooks/exhaustive-deps 校验。
  const handleTargetClick = useEventCallback(handleTargetClickImpl);

  const handleSkillActionImpl = useCallback(
    (
      action: SkillActionDef,
      /** 按钮变体参数(强袭 selectTarget 的代价 cost 等):与 prompt.paramVariants 对应,
       *  由 PlayerCardLarge 按变体渲染的按钮传入;无变体时缺省 {}。 */
      extraParams?: Record<string, Json>,
    ) => {
      const { skillId, actionType, prompt } = action;
      // extra 保留变体 params 本体引用(供 fillVariantCostCard 按引用定位变体);
      // params 是提交用的浅拷贝。
      const extra = extraParams ?? {};
      const params: Record<string, Json> = { ...extra };
      /** 转化技进入选牌模式(useCard 与 useCardAndTarget 两分支同构):wrapperName 由
       *  transform 对一张代表性匹配牌求值(无匹配牌时用技能名兜底),差异仅在目标
       *  约束(useCardAndTarget 携带产出牌 targetFilter,useCard 无)。 */
      const enterTransformMode = (
        cardFilter: (card: Card) => boolean,
        comboFilter: ((cards: Card[]) => boolean) | undefined,
        minCards: number,
        maxCards: number,
        targetFilter?: TargetFilter,
        zones?: ReadonlyArray<'手牌' | '装备'>,
      ): void => {
        // 样本牌取原料池首张(与无头枚举 materialPoolCardsFrom 同判据:声明了 zones 时只取声明
        // 区域,如解围 ['装备'] 的样本须是装备区牌 → wrapperName 才能求对产出牌名);
        // 未声明 zones 保持旧行为(仅手牌样本)。
        const sample = zones
          ? materialPoolCardsFrom(
              perspectiveHand,
              perspectiveEquipment,
              view.cardMap,
              cardFilter,
              minCards,
              zones,
            )[0]
          : perspectiveHand.find((c) => cardFilter(c));
        setTransformMode({
          skillId,
          actionType,
          cardFilter,
          comboFilter,
          transform: action.transform!,
          wrapperName: sample ? action.transform!(sample).name : skillId,
          minCards,
          maxCards,
          selectedCardIds: [],
          ...(zones ? { zones } : {}),
          ...(targetFilter ? { targetFilter } : {}),
        });
        setSelectedCardId(null);
        setSelectedTarget(null);
      };
      // 变体声明的代价牌(强袭·弃武器):点击变体按钮时已选中武器牌 → 立即带上 cardId
      fillVariantCostCard(prompt, extra, params);
      // selectTarget/choosePlayer 型主动技:需要目标。无目标时先进入选目标模式
      // (座位环按 prompt 的 targetFilter/filter 高亮),选好目标再点按钮提交——
      // 与出牌(选牌→选目标→出牌)同一交互范式。此前无目标直接 return,按钮点了没反应。
      if (prompt.type === 'selectTarget' || prompt.type === 'choosePlayer') {
        const { max: maxTargets } = promptTargetBounds(prompt);
        if (!selectedTarget) {
          // 未选目标:进入选目标模式(存变体 params 引用,点座位提交时按它定位变体;
          // cardId 为按钮点击时已填的代价牌快照——下方 setSelectedCardId(null) 后仍可提交)
          setPendingSkillAction({ action, params: extra, cardId: params.cardId as string | undefined });
          setSelectedCardId(null);
          return;
        }
        if (maxTargets <= 1) {
          // 已选目标 + 单选技能:直接提交(与点座位即提交同一路径)
          submitSkillTarget(action, selectedTarget, extra);
          return;
        }
        setPendingSkillAction(null);
      }

      switch (prompt.type) {
        case 'useCard':
          // 转化技(倾国黑牌当闪/看破黑牌当无懈):进入转化选牌模式,而非直接提交 cardId——
          // 主 action 是转化后的牌名(闪/无懈可击),牌面由影子卡承载。
          if (action.transform) {
            enterTransformMode(
              prompt.cardFilter.filter ?? (() => true),
              prompt.cardFilter.comboFilter,
              prompt.cardFilter.min ?? 1,
              prompt.cardFilter.max ?? 1,
              undefined,
              prompt.cardFilter.zones,
            );
            return;
          }
          if (!selectedCardId) return;
          params.cardId = selectedCardId;
          params.cardIds = [selectedCardId];
          break;
        case 'selectTarget':
        case 'choosePlayer':
          if (!selectedTarget) return;
          // target/targets 双形状由 singleTargetParams 单点装配:读 targets 的
          // 引擎路径(反间/攻心/雄乱)只发 target 会恒拒,读 target 的
          // (挑衅/强袭/激将)反之。
          Object.assign(params, singleTargetParams(nameToIndex(selectedTarget)));
          break;
        case 'useCardAndTarget':
          if (action.transform && prompt.cardFilter?.filter) {
            enterTransformMode(
              prompt.cardFilter.filter,
              prompt.cardFilter.comboFilter,
              prompt.cardFilter.min ?? 1,
              prompt.cardFilter.max ?? 1,
              prompt.targetFilter,
              prompt.cardFilter.zones,
            );
            return;
          }
          // 需要选中牌 + 目标。若已选牌但未选目标,设为 altActionOverride:
          // 后续选目标后,selectedUseAction 会走此 action 提交(handlePlayCard)。
          // 这让转化类主动技(断粮/界断粮)能从 altAction 按钮进入"选目标"流程。
          if (!selectedCardId) return;
          if (!selectedTarget) {
            setAltActionOverride(action);
            return;
          }
          {
            const idx = nameToIndex(selectedTarget);
            if (idx < 0) return;
            params.cardId = selectedCardId;
            // 延时锦囊 validate 用单数 target;其他牌用 targets 数组(targetShapeFor 与
            // buildPlayParams 单点同源)
            targetShapeFor(params, selectedCard ?? undefined, idx);
          }
          break;
        case 'distribute':
          setDistributeMode({ skillId, actionType, prompt });
          setSelectedCardId(null);
          setSelectedTarget(null);
          return;
        case 'chooseOption':
          // chooseOption 型主动技(决堰:废除哪个装备栏):选项值由按钮变体放进 extraParams
          // (skillActionVariants 每个选项展开一个按钮 → params.option)。缺 option 说明按钮
          // 未按变体渲染,直接不发 —— 与 pending 侧 send(skillId,'respond',{option}) 同源。
          if (typeof params.option !== 'string') return;
          break;
        default:
          break;
      }

      sendPlay(skillId, actionType, params);
      setSelectedCardId(null);
      setSelectedTarget(null);
    },
    [
      selectedCardId,
      selectedCard,
      selectedTarget,
      nameToIndex,
      perspectiveHand,
      perspectiveEquipment,
      view.cardMap,
      sendPlay,
      submitSkillTarget,
      fillVariantCostCard,
      setTransformMode,
      setDistributeMode,
    ],
  );
  // 恒定引用:PlayerCardLarge / EquipColumn 的 comparator 比较 onSkillAction 引用。
  const handleSkillAction = useEventCallback(handleSkillActionImpl);

  /** 待确认态的保持时长:超过后自动解除,按钮恢复「结束回合」 */
  const END_TURN_CONFIRM_MS = 3000;
  /** 进入待确认态时的回合键:回合切换后不再有效 */
  const armedTurnKeyRef = useRef<string | null>(null);
  // 结束回合:疑似误触时两步确认(见上方「结束回合防误触」);按钮与快捷键 E 共用本入口。
  const handleEndTurnImpl = useCallback(() => {
    if (!isMyTurn) return;
    if (!endTurnArmed && actedTurnKey !== turnKey && hasPlayableNow) {
      armedTurnKeyRef.current = turnKey;
      setEndTurnArmed(true);
      return;
    }
    setEndTurnArmed(false);
    send('回合管理', 'end', {});
  }, [isMyTurn, endTurnArmed, actedTurnKey, turnKey, hasPlayableNow, send]);
  // 引用恒定 + 调用最新闭包:memo impl(CenterActionBar)按引用收下该回调。
  const handleEndTurn = useEventCallback(handleEndTurnImpl);

  // 待确认态的解除:3 秒超时 / 回合切换 / 本回合已出牌 / 阻塞型询问出现
  useEffect(() => {
    if (!endTurnArmed) return;
    if (
      !isMyTurn ||
      actedTurnKey === turnKey ||
      armedTurnKeyRef.current !== turnKey ||
      !!pending?.isBlocking
    ) {
      setEndTurnArmed(false);
      return;
    }
    const id = setTimeout(() => setEndTurnArmed(false), END_TURN_CONFIRM_MS);
    return () => clearTimeout(id);
  }, [endTurnArmed, isMyTurn, actedTurnKey, turnKey, pending]);

  // 双击手牌(快速提交);误触风险由「仅无目标牌即时提交」约束兜底:
  //   - 回应窗口:可回应牌双击直接打出;需目标的(借刀杀人出杀)退化为选中,仍需点目标+「打出」。
  //   - 自由出牌:无目标牌(装备/无中生有/桃酒等)双击直接出;需目标的退化为单击选中。
  //   - 弃牌/转化/distribute 窗口:多选语义,双击不接(保持 toggle,由 hover 提示仍可见)。
  const handleCardDoubleClickImpl = useCallback(
    (card: Card) => {
      // 与 handleCardClick 首行一致:双击出牌即退出技能选目标模式,
      // 否则 armed 的 pendingSkillAction 残留,下一次点座位会用陈旧 variant 提交
      // (强袭·弃武器 → 误弃武器)。
      setPendingSkillAction(null);
      if (!canOperate || isDistributeActive) return;
      if (isDiscardPhase && isPerspectiveAwaiting) return;
      if (transformMode) return;
      // 回应窗口:双击语义归 respond 子 hook(可回应牌直接打出;需目标的退化为选中)。
      // 转化回应路径(询问杀/闪/无懈)的拦截由上方 `if (transformMode) return` 承担。
      if (isMyAwaiting) {
        handleRespondCardDoubleClick(card);
        return;
      }
      // 自由出牌窗口
      if (!isMyTurn) return;
      // 双击 = 提交该牌的主出牌条目(枚举器已判激活/合法目标,消息即最小合法消息);
      // 条目不存在 → 该牌此刻不可出,不处理。需目标的主出牌退化为选中(点目标/出牌按钮)。
      const entry = cardEntry(actionIndex, card.id);
      if (!entry) return;
      if (entry.detail.targetFilter) {
        setSelectedCardId(card.id);
        setSelectedTarget(null);
        return;
      }
      // 同 handlePlayCard:提交 action 自己声明的 actionType(声明型主动技不是 'use')
      submitWithFly(
        card,
        entry.action.message.skillId,
        entry.action.message.actionType,
        { ...entry.action.message.params },
      );
    },
    [
      canOperate,
      isDistributeActive,
      isDiscardPhase,
      isPerspectiveAwaiting,
      transformMode,
      isMyAwaiting,
      handleRespondCardDoubleClick,
      isMyTurn,
      actionIndex,
      submitWithFly,
    ],
  );
  // 恒定引用:HandCard 的 handCardPropsEqual 比较 onCardDoubleClick 引用。
  const handleCardDoubleClick = useEventCallback(handleCardDoubleClickImpl);

  const handleCardClickImpl = useCallback(
    (card: Card) => {
      // 选中手牌即退出主动技选目标模式(避免"技能选目标模式"与"出牌选目标"两套选择态并存)
      setPendingSkillAction(null);
      // distribute 选牌
      if (isDistributeActive && activeDistribute) {
        const candidateSet = new Set(activeDistribute.cardIds);
        if (!candidateSet.has(card.id)) return;
        handleDistToggle(card.id);
        return;
      }
      // 弃牌窗口
      if (isDiscardPhase && isPerspectiveAwaiting && canOperate) {
        toggleDiscardCard(card.id);
        return;
      }
      // 转化模式(优先于回应拦截:玩家主动进入转化模式,包括被询问杀时武圣转化杀打出)
      if (transformMode && canOperate && (isMyTurn || isRespondTransformContext)) {
        handleModeCardClick(card);
        return;
      }
      // 回应模式:点牌只选中(高亮),不直接出牌;再点同一张取消选中。
      // 真正出牌由「打出」按钮(handlePlayRespond)触发,避免误触。求桃/无懈可击同此路径。
      if (isMyAwaiting) {
        handleRespondCardClick(card);
        return;
      }
      // 出牌模式
      if (!isMyTurn || !canOperate) return;
      if (selectedCardId === card.id) {
        setSelectedCardId(null);
        setSelectedTarget(null);
      } else {
        setSelectedCardId(card.id);
        setSelectedTarget(null);
      }
    },
    [
      isDistributeActive,
      activeDistribute,
      handleDistToggle,
      isDiscardPhase,
      isPerspectiveAwaiting,
      canOperate,
      toggleDiscardCard,
      transformMode,
      isMyTurn,
      isRespondTransformContext,
      handleModeCardClick,
      isMyAwaiting,
      handleRespondCardClick,
      selectedCardId,
    ],
  );
  // 恒定引用:HandCard 的 handCardPropsEqual 比较 onCardClick 引用;
  // GameView 的 handleEquipCardClick 依赖 [handleCardClick],随之自动稳定。
  const handleCardClick = useEventCallback(handleCardClickImpl);

  const cancelSelection = useCallback(() => {
    setSelectedCardId(null);
    setSelectedTarget(null);
    setPendingSkillAction(null); // 退出主动技选目标模式(Esc / 取消选择)
  }, []);

  return {
    selectedCardId,
    selectedTarget,
    selectedKillTarget,
    selectedMultiTargets,
    selectedForDiscard,
    activeSkillKeys,
    canPlayHandCard,
    handCardPlayability,
    transformMode,
    transformWrapperName,
    transformEquipCandidateIds,
    transformSelectedEquipIds,
    distributeMode: distribute.distributeMode,
    activeDistribute,
    isDistributeActive,
    distSelected,
    distAllocations,
    distTargetName,
    distExternalCandidates,
    selectedCard,
    selectedUseAction,
    selectedTargetFilter,
    playRules,
    selectedActive,
    playButtonState,
    isRespondTransformContext,
    selectedRespondCardId,
    respondTargetName,
    respondTargets,
    respondCandidates,
    respondCard,
    respondNeedsTarget,
    respondTargetReady,
    altActions,
    handleCardClick,
    handlePlayCard,
    handleTargetClick,
    handleSkillAction,
    handleTransformPlay,
    handleRespond,
    handlePlayRespond,
    handleEndTurn,
    endTurnArmed,
    handleConfirmDiscard,
    handleDiscardSelectAll,
    handleDiscardInvert,
    handleTransformSelectAll,
    handleTransformInvert,
    isTargetable,
    skillTargetMode: pendingSkillAction !== null,
    clearRespondSelection,
    handleCardDoubleClick,
    transformSubmit,
    distSubmit,
    handleDistToggle,
    handleDistSelectAll,
    handleDistInvert,
    handleDistAllocate,
    handleDistSubmit,
    handleDistClear,
    cancelTransform,
    cancelSelection,
    clearDiscard,
    setDistributeMode,
  };
}

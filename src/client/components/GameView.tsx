// src/client/components/GameView.tsx
// 完整游戏界面主组件。
//
// 职责:编排子组件 + 转发 hook 产出的状态/handler 到对应展示组件。
// 共享横切数据(view/perspectiveIdx/perspectiveName/isSpectating/canOperate/
// currentPlayerName/skillActions/send)经 GameViewCtx 一次性下发(见 GameViewCtx.tsx),
// 子组件用 useGameView() 取用;本编排层自己仍用本地变量,不消费自己的 context。
// 展示逻辑全部委托给子组件(GameHeader/OverlaysLayer/AwaitingPrompt/PlayPhasePrompt/
// SeatArcLayout/ZoneInfoBar/HeaderToolbar/CenterActionBar/HandArea/PlayerCardLarge)。
// 状态派生委托给 hooks(useSkillActions/usePendingState/useCharSelect/useSeatOrder/
// useAnimationState/useHandReorder/usePlayInteraction)。
//
// 不感知视角切换:本组件只渲染 view.viewer 这一个视角的游戏画面。
//   正式模式:上层直接传入 view,viewer 就是当前玩家。
//   debug 模式:上层(DebugLobby)管理多连接 + 视角切换,把当前视角连接的 view 传入,
//   并通过 headerSlot/overlaySlot 注入视角控制 UI。切换视图、自动跟随、代打等逻辑
//   均在上层,本组件不可见。
//
// 布局: GameHeader → [Battlefield: SeatRing + CenterTable | SideDock] → BottomBar(装备|手牌|武将)
import { useState, useCallback, useRef, useEffect, useMemo, memo, type ReactNode } from 'react';
import { cx } from '@linaria/core';
import * as styles from './gameViewStyles';
import type { GameView as EngineGameView, Card, Json, ViewEvent } from '../../engine/types';
import { getAtomDef } from '../../engine/core/atom';
import { discardKeepPriorityOf } from '../../engine/atoms/请求回应';
import { CountdownBar } from './CountdownBar';
import { DEFAULT_COUNTDOWN_TOTAL_MS, useCountdownSeconds } from '../hooks/useCountdown';
import { useEventCallback } from '../hooks/useEventCallback';
import { viewSlashMax, viewSlashUsed } from '../../engine/rules/action-active';
import { viewEffectiveDistance, viewCanAttack } from '../../engine/rules/viewDistance';
import { PlayerCardLarge } from './PlayerCardLarge';
import { EventBanner } from './EventBanner';
import { ActionOverlay } from './ActionOverlay';
import { DevProfiler } from './DevProfiler';

// ─── 抽取的子组件 ───
import { GameHeader } from './GameHeader';
import { GameViewScaler } from './GameViewScaler';
import { useLayoutTier } from './layoutTier';
import { OverlaysLayer } from './OverlaysLayer';
import { AwaitingPrompt } from './AwaitingPrompt';
import { PlayPhasePrompt } from './PlayPhasePrompt';
import { SeatArcLayout } from './SeatArcLayout';
import { SeatInspectPopover } from './SeatInspectPopover';
import { ZoneInfoBar, ZoneCornerCounts } from './ZoneInfoBar';
import { HeaderToolbar } from './HeaderToolbar';
import { CenterActionBar } from './CenterActionBar';
import { HandArea } from './HandArea';
import { CancelButton } from './CancelButton';
import { EquipColumn } from './EquipColumn';
import { InfoDock } from './InfoDock';
import { PlayHistoryStrip } from './PlayHistoryStrip';
import { GameViewProvider, type GameViewCtxValue } from './GameViewCtx';
import {
  canShowCancelSelectionButton,
  canShowEndTurnButton,
  selectedTargetNamesOf,
  targetConstraintCard,
  usedCardNameOf,
} from '../../gameview/gameViewHelpers';
import { displaySkillName } from '../utils/skillDisplay';

// ─── 抽取的 hooks ───
import { useAnimationState } from '../hooks/useAnimationState';
import { useCardMoveAnimation } from '../hooks/useCardMoveAnimation';
import { useSkillActions } from '../hooks/useSkillActions';
import { usePendingState } from '../hooks/usePendingState';
import { respondCandidateCountOf } from '../hooks/usePlayInteraction/respond';
import { useCharSelect } from '../hooks/useCharSelect';
import { useSeatOrder } from '../hooks/useSeatOrder';
import { useHandReorder } from '../hooks/useHandReorder';
import { usePlayInteraction } from '../hooks/usePlayInteraction';
import { useHotkeys } from '../hooks/useHotkeys';
import { useProcessingPicks } from '../hooks/useProcessingPicks';
import { usePlayHistory } from '../hooks/usePlayHistory';
import { useSoundPlayback } from '../hooks/useSoundPlayback';
import { useVfxPlayback } from '../hooks/useVfxPlayback';

import { VfxLayer } from './VfxLayer';
import { useAutoSkipPrefs } from '../hooks/useAutoSkipPrefs';
import { useAutoSkip } from '../hooks/useAutoSkip';

import {
  hasBlockingPromptForPerspective,
  shouldDropEventBacklog,
  type QueuedEvent,
  type SkipEventsOptions,
} from '../hooks/useEventPlayback';

import type { ActionMsg } from '../types';

interface Props {
  view: EngineGameView;
  onAction: (action: ActionMsg) => void;
  /**
   * 缩放容器的可用高度来源(透传 GameViewScaler):
   * - 'viewport'(默认):占满整个视口。
   * - 'fill':占满 flex 父容器剩余高度(回放页顶部有控制条时用)。
   */
  fit?: 'viewport' | 'fill';
  /** 整理手牌:重排顺序(不走 action,直接 mutate 后端 hand) */
  onReorderHand?: (order: string[]) => void;
  /** 双击其他座次卡片(通用 UI 事件;上层决定行为,如切换视角)。 */
  onSeatDoubleClick?: (index: number) => void;
  /** 顶部栏右侧插槽:上层渲染视角控制/退出等 debug UI。不提供则右侧为空。 */
  headerSlot?: ReactNode;
  /** 遮罩角落插槽:上层在选将/等待遮罩内渲染视角控制 UI。 */
  overlaySlot?: ReactNode;
  /** 当前播放的事件(来自 useEventPlayback),用于 GameView 内部事件横幅展示。
   *  正式模式可不传(无事件播放队列)。 */
  currentEvent?: QueuedEvent | null;
  /** 刚入队的事件批次:出牌历史在「使用时」立即入条,不等播放队列延时。 */
  ingestedEvents?: QueuedEvent[];
  /** 待播事件队列积压数(来自 useEventPlayback;≥1 时 EventBanner 显示「+N 排队中」角标)。
   *  回放等无播放队列的场景不传。 */
  pendingCount?: number;
  /** 跳过事件播放(横幅角标 ⏭ / 翻牌动画挡住询问时的「跳过 ⏭」):
   *  无参 = 清空积压并打断 current(useEventPlayback.skipAll);
   *  { backlogOnly: true } = 只清积压、不打断 current(useEventPlayback.dropBacklog)。 */
  onSkipEvents?: (options?: SkipEventsOptions) => void;
  /** 只读模式(回放):禁用选将/身份揭示等阻塞性遮罩,避免遮挡游戏画面。
   *  正式/debug 模式不传(默认 false),保持原有选将流程。 */
  readOnly?: boolean;
  /** 聊天消息(可选)。传入后会在右下角 InfoDock 多 tab 浮窗显示「聊天」tab。
   *  不传 → InfoDock 仅显示「日志」tab。DebugLobby 不传。 */
  chatMessages?: import('../headless/types').ChatMessage[];
  /** 聊天配置(可选)。 */
  chatConfig?: import('../../server/protocol').ChatConfig;
  /** 发送聊天(可选)。 */
  onSendChat?: (text: string) => void;
  /** 游戏中已断线的座次集合(view player index),座位卡据此显示离线角标。
   *  正式多人模式由 useMultiplayerRoom 维护;debug/回放模式不传(默认无离线标识)。 */
  disconnectedSeats?: Set<number>;
}

// ─── 主组件 ───
// 纯净的单视角组件:只渲染 view.viewer 的游戏画面,不感知视角切换。
//   正式模式:上层直接传入当前玩家的 view。
//   debug 模式:上层(DebugLobby)管理多连接和视角切换,把当前视角连接的 view 传入,
//   并通过 headerSlot/overlaySlot 注入视角控制 UI。
export function GameViewComponentImpl({
  view,
  onAction,
  fit,
  onReorderHand,
  onSeatDoubleClick,
  headerSlot,
  overlaySlot,
  currentEvent,
  ingestedEvents,
  pendingCount,
  onSkipEvents,
  readOnly = false,
  chatMessages,
  chatConfig,
  onSendChat,
  disconnectedSeats,
}: Props) {
  // perspectiveIdx 必须是有效座次索引。旁观者(无授权 viewer=-1)或越界时回退到座次 0,
  // 避免 view.players[perspectiveIdx] 为 undefined 导致渲染崩溃。
  // 旁观者看不到任何手牌(buildView 按原始 viewer=-1 过滤 hand),仅借用座次 0 做展示视角。
  const perspectiveIdx = view.viewer >= 0 && view.viewer < view.players.length ? view.viewer : 0;
  // 旁观者公开视图(viewer<0):看不到任何手牌,底栏借用座次 0 仅做展示视角。
  const isSpectating = view.viewer < 0;
  const [showIdentityReveal, setShowIdentityReveal] = useState(
    () => !sessionStorage.getItem('sgs_identity_shown'),
  );

  // view ref:供 stabilized callback 访问最新 view,避免 view.cardMap 进入 useCallback deps
  const viewRef = useRef(view);
  viewRef.current = view;

  // ─── 状态派生(hooks) ───
  const { skillActions } = useSkillActions(view, perspectiveIdx);
  const pendingState = usePendingState(view, perspectiveIdx, skillActions);
  const {
    pending,
    pendingTargetIdx,
    isPerspectiveAwaiting,
    isDiscardPhase,
    discardMin,
    discardMax,
    broadcastSkipped,
    markBroadcastSkipped,
    deadline,
    deadlineTotalMs,
    pendingRespondInfo,
    broadcastKey,
  } = pendingState;
  // 自动跳过偏好(策略跳过开关)
  const { prefs: autoSkipPrefs, toggleOptIn: toggleAutoSkip } = useAutoSkipPrefs();
  const { isCharSelectPending, charSelect, charSelectInProgress } = useCharSelect(
    view,
    perspectiveIdx,
  );
  const orderedPlayers = useSeatOrder(view, perspectiveIdx);
  const anim = useAnimationState(view, perspectiveIdx);
  useCardMoveAnimation(ingestedEvents ?? [], view);
  const playHistoryItems = usePlayHistory(ingestedEvents, view);
  // 音效播放:监听 ingested 立即批次,与视觉动作(手牌±/飞牌动画)同帧响应。
  // 氛围音效(回合/阶段)fire-and-forget;动作音效串行(间隔基于音频时长)避免叠音。
  useSoundPlayback(ingestedEvents);
  // Lottie 特效:同样监听 ingested 批次,按 effect.vfx 查 ResourceManager 播放 anim/{id}
  // (使用时事件的出牌动效由前端按 cardName + damageType 自行计算)
  const vfxItems = useVfxPlayback(ingestedEvents, view.cardMap);
  // ─── 粘性展示卡(火攻/界火计/义绝/蛊惑 等「展示手牌」) ───
  // 展示事件退出 banner 定时队列(useEventPlayback STICKY_REVEAL_TYPES),
  // 从 ingested 立即批次派生:最新一条展示事件常驻显示(翻入后停住不淡出)。
  // 玩家可同时操作(不门控任何 pending);本地动作提交(send)、展示结束事件或新展示到达即消失/替换。
  const [revealEvent, setRevealEvent] = useState<ViewEvent | null>(null);
  useEffect(() => {
    const reveals = (ingestedEvents ?? []).filter((e) => e.event.type === '展示');
    if (reveals.length > 0) {
      setRevealEvent(reveals[reveals.length - 1].event);
    }
    // 展示结束(引擎收尾信号,如火攻弃牌/不弃/超时后):事件驱动收卡。
    // 必须由事件驱动——旁观/回放/其他座次没有本地 send 动作,且「不弃/超时」
    // 路径后续再无任何事件可推断展示交互已收尾。本地 send 清除仍保留(双保险)。
    if ((ingestedEvents ?? []).some((e) => e.event.type === '展示结束')) {
      setRevealEvent(null);
    }
  }, [ingestedEvents]);

  const handListRef = useRef<HTMLDivElement>(null);

  const perspectivePlayer = view.players[perspectiveIdx];
  const perspectiveName = perspectivePlayer.name ?? `P${perspectiveIdx}`;
  const isPerspectiveTurn = view.currentPlayerIndex === perspectiveIdx;
  const isMyTurn = isPerspectiveTurn;
  const currentPlayer = view.players[view.currentPlayerIndex];
  const currentPlayerName = currentPlayer.name;
  // 引用稳定:数组字面量每次渲染都是新引用,会让下游 useMemo/useCallback 依赖失效
  const perspectiveHand = useMemo<Card[]>(
    () => perspectivePlayer.hand ?? [],
    [perspectivePlayer.hand],
  );

  // 手牌拖拽重排(已抽出到 useHandReorder)
  const { orderedHand, handleDragStart, handleDrop } = useHandReorder(
    perspectiveHand,
    onReorderHand,
  );

  // 回放(只读)模式下禁用一切游戏操作:出牌/技能/弃牌/分配/结束回合等
  // 按钮均通过 canOperate 传导自动隐藏或 disabled。
  const canOperate = !readOnly;

  // 稳定 onAction:上层(PlayingStage 的 handleAction / SpectatingStage 的内联 `() => {}`)
  // 每次渲染都新建 → 会经 send 与 OverlaysLayer 等子组件 props 传染,使 memo 恒失配。
  // useEventCallback:引用恒定 + 永远调用最新闭包(不改变任何调用时序语义)。
  const onActionStable = useEventCallback(onAction);

  // 发送 action(出牌交互状态机共享的底层函数)。
  // 所有玩家动作(出牌/弃牌/技能/skip/结束回合)的唯一出口——在此清除粘性展示卡:
  // 火攻等「展示手牌」常驻显示到玩家做出下一个操作为止,操作即取消(用户看完即决策)。
  const send = useCallback(
    (
      skillId: string,
      actionType: string,
      params: Record<string, Json>,
      preceding?: Array<{ skillId: string; actionType: string; params: Record<string, Json> }>,
    ) => {
      setRevealEvent(null);
      onActionStable({ skillId, actionType, ownerId: perspectiveIdx, params, preceding });
    },
    [onActionStable, perspectiveIdx],
  );

  // ─── 出牌交互状态机(已抽出到 usePlayInteraction) ───
  // 五谷丰登选牌展示增强:通过对 view 快照的 diff 推导被选走的牌,标注选牌者
  const processingPicks = useProcessingPicks(view);

  // 自动跳过决策(无法响应/策略跳过时代发 skip)。需在 send 定义后调用。
  useAutoSkip({
    view,
    perspectiveIdx,
    skillActions,
    pendingRespondInfo,
    prefs: autoSkipPrefs,
    canOperate,
    isPerspectiveAwaiting,
    markBroadcastSkipped,
    broadcastKey,
    send,
  });

  const play = usePlayInteraction(isMyTurn, canOperate, {
    view,
    perspectiveIdx,
    perspectiveHand,
    skillActions,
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
  });
  const {
    selectedCardId,
    selectedCard,
    selectedUseAction,
    selectedTargetFilter,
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
    activeDistribute,
    isDistributeActive,
    distSelected,
    distTargetName,
    selectedActive,
    playButtonState,
    selectedRespondCardId,
    respondTargetName,
    respondCandidates,
    respondCard,
    respondNeedsTarget,
    respondTargetReady,
    altActions,
    playRules,
    handleCardClick,
    handlePlayCard,
    handleTargetClick,
    handleSkillAction,
    isRespondTransformContext,
    handleRespond,
    handlePlayRespond,
    handleEndTurn,
    isTargetable,
    skillTargetMode,
    clearRespondSelection,
    handleCardDoubleClick,
    handleTransformPlay,
    handleConfirmDiscard,
    handleDistSubmit,
    transformSubmit,
    distSubmit,
    cancelTransform,
    cancelSelection,
  } = play;

  // ─── 布局档位(桌面 / 手机横屏紧凑档)与座位详情弹层 ───
  // 档位交给 GameViewScaler(定画布尺寸 + data-tier)与 GameViewCtx(子组件分支);
  // 详情弹层由紧凑档点按头像位打开(桌面档座位卡信息本就完整,不打开)。
  const layoutTier = useLayoutTier();
  const [inspectIdx, setInspectIdx] = useState<number | null>(null);
  // 紧凑档的对局日志抽屉(桌面档的右侧边栏在手机横屏放不下)
  const [phoneLogOpen, setPhoneLogOpen] = useState(false);

  const isMyAwaiting = isPerspectiveAwaiting && canOperate;
  // 广播型 pending(无懈可击等)当前视角已点「不回应」的本地跳过标记:
  // broadcastSkipped 由 usePendingState 统一派生(隐藏自己的倒计时和「不回应」
  // 按钮;广播型 pending 仍在,其他座次照常显示)。

  // ─── 手牌可选性判定(渲染循环与数字键快捷键共用)───
  // 与点击置灰严格同源:自由出牌 canPlay、respond 回应 isAwaiting(候选集外的牌置灰)、
  // 弃牌 canDiscardClick(整手牌可选)。数字键 1-9 复用这三个判定,保证「点击置灰的牌
  // 数字键也无效果」。canPlayHandCard / handCardPlayability 由 usePlayInteraction 从
  // 动作索引派生(与无头枚举同一份产出:索引有主出牌条目才可点;技能 action 异步注册
  // 间隙乐观放行,避免手牌全灰闪烁),GameView 只负责分发与置灰文案。
  const canDiscardClick = isDiscardPhase && isPerspectiveAwaiting && canOperate;
  // 回应候选与无头枚举共用 respondCandidates(经 usePlayInteraction 派生):
  // 投影层 candidates(权威,可能含装备区牌)优先,否则 cardFilter 过滤手牌。
  const respondCandidateIdSet = useMemo(
    () => new Set(respondCandidates.map((c) => c.id)),
    [respondCandidates],
  );
  const isRespondableCardImpl = useCallback(
    (card: Card) => !isDistributeActive && isMyAwaiting && respondCandidateIdSet.has(card.id),
    [isDistributeActive, isMyAwaiting, respondCandidateIdSet],
  );
  const isRespondableCard = useEventCallback(isRespondableCardImpl);

  // ─── 不可用手牌的原因提示(出牌阶段置灰卡的 hover 说明,与 canPlayHandCard 同源)───
  // 纯展示文案:可点性由索引(cardPlayabilityOf)判定,这里只把「为什么不可点」翻译成
  // 玩家看得懂的说明;其他窗口(回应/弃牌/别人回合)的置灰属正常模式,不给原因。
  const handDisabledReasonImpl = useCallback(
    (card: Card): string | null => {
      if (canPlayHandCard(card)) return null;
      if (!isMyTurn || view.phase !== '出牌' || pending) return null;
      const playability = handCardPlayability(card);
      // 纯回应牌(闪/无懈可击):本来就没有主动 use 入口
      if (playability === 'respond-only') return '仅用于响应，出牌阶段不能主动使用';
      // playable / registering:置灰只因 canOperate=false(回放只读),无需提示
      if (playability !== 'blocked') return null;
      if (card.name === '杀') {
        const max = viewSlashMax(view, perspectiveIdx);
        const used = viewSlashUsed(view, perspectiveIdx);
        if (Number.isFinite(max) && used >= max) return `本回合杀次数已用完（${used}/${max}）`;
        return '当前没有合法目标或受到限制（攻击范围/出杀限制）';
      }
      if (card.name === '桃') {
        const me = view.players[perspectiveIdx];
        if (me && me.health >= me.maxHealth) return '体力已满，不需要使用桃';
      }
      if (card.name === '酒' && view.players[perspectiveIdx]?.turnUsage?.['酒/usedThisTurn']) {
        return '本回合已使用过酒';
      }
      return '当前不满足使用条件（阶段/次数/目标限制）';
    },
    [canPlayHandCard, handCardPlayability, isMyTurn, view, pending, perspectiveIdx],
  );
  const handDisabledReason = useEventCallback(handDisabledReasonImpl);

  // ─── 弃牌超时兜底预览(镜像引擎 请求回应.onTimeout 的保留优先级排序)───
  // 引擎权威兜底(src/engine/atoms/请求回应.ts,requestType==='__弃牌' 分支)把手牌按
  // 保留优先级升序排列后取前 excess 张——低价值先弃,与手牌位置无关:
  //   桃:100 无懈可击:90 闪:85 无中生有:78 杀:70 …闪电:35 装备牌:30,
  //   未列出的牌 40(该表由引擎导出,经上方 import 的 discardKeepPriorityOf 引入,
  //   预览与引擎兜底同源,无字面漂移)
  // 预览必须同一排序,否则最后 5 秒高亮的牌与实际自动弃置的牌不一致(标错牌)。
  // 已选满 min 时不预览(走确认分支)。
  const countdownSec = useCountdownSeconds(deadline);
  const discardFallbackIds = useMemo(() => {
    if (!isDiscardPhase || !isPerspectiveAwaiting) return null;
    if (countdownSec == null || countdownSec > 5) return null;
    if (selectedForDiscard.length >= discardMin) return null;
    const sorted = [...perspectiveHand].sort(
      (a, b) => discardKeepPriorityOf(a) - discardKeepPriorityOf(b),
    );
    return new Set(sorted.slice(0, discardMin).map((c) => c.id));
  }, [
    isDiscardPhase,
    isPerspectiveAwaiting,
    countdownSec,
    selectedForDiscard.length,
    discardMin,
    perspectiveHand,
  ]);

  // ─── 选目标阶段座位提示:距离徽章 + 不可选原因(hover title)───
  const seatTargetInfo = useCallback(
    (idx: number): { distance: number | null; reason: string | null } => {
      const empty = { distance: null, reason: null };
      const player = view.players[idx];
      if (!player) return empty;
      // 「正在使用的牌」与 usePlayInteraction.isTargetable 同源:usedCardName 判定与
      // 回应窗口 ternary 收敛为 gameViewHelpers 的 usedCardNameOf / targetConstraintCard
      // (不凭「牌名===杀」猜——技能代价牌恰好是杀(离间)或转化原料是杀(龙胆 杀→闪)
      // 时旧判据会误报攻击范围;回应窗口(useCardAndTarget 型 pending,借刀杀人)用
      // 正在打出的回应牌)。
      const respondWindow = isMyAwaiting && pending?.prompt?.type === 'useCardAndTarget';
      // 回应窗口的打出牌(含装备区候选,如界天香弃红桃装备)直接用 respond 子 hook
      // 派生的 respondCard(共享候选集内查找),不再局限于手牌。
      const usedCardName = usedCardNameOf(transformWrapperName, selectedUseAction, selectedCard);
      const usingCard = targetConstraintCard(
        respondWindow,
        respondCard,
        selectedCard,
        selectedTargetFilter,
        usedCardName,
      );
      // 替代出法(断粮/义绝 等 useCardAndTarget,skillId≠选中牌名)的选中牌按代价牌
      // 不按「杀」解释(usingCard 为 undefined),但其牌面(花色/点数)是目标过滤的
      // 牌面上下文:与枚举器 buildCardPlaySkeleton 的 filterCard 同源,严格距离提示
      // 需传入选中的原料牌(成略同花色豁免等按牌面判定)。
      const filterCard =
        usingCard ??
        (selectedUseAction?.prompt.type === 'useCardAndTarget' && selectedCard
          ? selectedCard
          : undefined);
      // 距离与无头枚举同源走 viewEffectiveDistance 严格模式(传入选中牌:per-card
      // 距离豁免 成略/界陷阵 按牌面判定,与引擎 effectiveDistance(cardId) 同判据)。
      const distance = viewEffectiveDistance(view.players, perspectiveIdx, idx, filterCard);
      if (!Number.isFinite(distance)) return empty;
      if (!player.alive) return { distance, reason: '已阵亡' };
      if (isTargetable(idx)) return { distance, reason: null };
      if (idx === perspectiveIdx) return { distance, reason: '不能选择自己' };
      // 攻击范围与引擎/无头枚举同源走 viewCanAttack(含攻击范围豁免),替代手写
      // distance > attackRange 比较;range 仅用于提示文案(与 viewCanAttack 内部同式)。
      const isSlashUse =
        usedCardName === '杀' || (respondWindow && usingCard?.name === '杀');
      if (
        isSlashUse &&
        usingCard &&
        !viewCanAttack(view.players, perspectiveIdx, idx, usingCard)
      ) {
        const range = view.players[perspectiveIdx]?.distanceVars?.attackRange ?? 1;
        return { distance, reason: `距离 ${distance}，超出攻击范围 ${range}` };
      }
      return { distance, reason: '不满足目标条件' };
    },
    [
      view,
      perspectiveIdx,
      isTargetable,
      selectedCard,
      selectedUseAction,
      selectedTargetFilter,
      transformWrapperName,
      respondCard,
      isMyAwaiting,
      pending,
    ],
  );

  // ─── stabilized callbacks（引用稳定，避免子组件 memo 失效） ───
  // 身份确认:无依赖,引用永远稳定
  const handleIdentityConfirm = useCallback(() => {
    setShowIdentityReveal(false);
    sessionStorage.setItem('sgs_identity_shown', '1');
  }, []);
  // 装备区点击 distribute 候选:用 viewRef 访问最新 cardMap,
  // 仅依赖 handleCardClick（状态变化时才变），不依赖 view.cardMap
  const handleEquipCardClick = useCallback(
    (cardId: string) => {
      const card = viewRef.current.cardMap[cardId];
      if (card) handleCardClick(card);
    },
    [handleCardClick],
  );

  // ─── 回应窗口的装备区候选(界天香弃红桃装备 / 界鬼才换判定牌)───
  // 共享候选集 respondCandidates 中落在自己装备区槽位里的牌:EquipColumn 据此
  // 点亮可点选(与手牌候选同一 handleCardClick 通道,点击走回应选中而非装备技能)。
  // 非回应窗口/distribute 激活时为 null(装备区保持装备技能按钮语义)。
  const respondCandidateEquipIds = useMemo(() => {
    if (!isMyAwaiting || isDistributeActive) return null;
    const equipIds = new Set(
      Object.values(view.players[perspectiveIdx]?.equipment ?? {}).filter(
        (id): id is string => typeof id === 'string',
      ),
    );
    const ids = respondCandidates.filter((c) => equipIds.has(c.id)).map((c) => c.id);
    return ids.length > 0 ? new Set(ids) : null;
  }, [isMyAwaiting, isDistributeActive, view.players, perspectiveIdx, respondCandidates]);

  // 判定翻牌动画(effect.animation='flip', blockUntilDone)期间,延迟询问类 pending 渲染。
  // 否则玩家会在判定结果(八卦阵/乐不思蜀等翻牌)还没看清时就被弹出「是否出闪」打断。
  // useEventPlayback 是非阻塞调度,这里据此实现 blockUntilDone 语义:翻牌动画播放完才显示 pending。
  // 同源门控倒计时条(底部操作坞 + 座位弧 suppressCountdown):flip 期间倒计时已扣掉动画时长
  // 但 prompt 还没出现,二者不同步;flip 结束后倒计时与 prompt 同时出现,显示真实剩余时间。
  const isPlayingFlipAnim =
    !!currentEvent &&
    (() => {
      const t =
        (currentEvent.event as { atomType?: string; type?: string }).atomType ??
        currentEvent.event.type;
      try {
        return getAtomDef(t)?.effect?.animation === 'flip';
      } catch {
        return false;
      }
    })();

  // ─── 阻塞型询问 × 动画队列 ───
  // 横幅队列串行播放(每条 ≥400ms,翻牌约 1800ms),而服务端询问超时按真实时钟照走:
  // 多人依次响应后轮到自己时,自己的询问会被前面一串事件挡住。阻塞型询问在场且队列
  // 仍有积压 → 只清积压(backlogOnly:正在播的一条保留,询问最多只等它)。
  // 判定与下方 AwaitingPrompt 的渲染条件同源(hasBlockingPromptForPerspective)。
  const isBlockingPrompt = hasBlockingPromptForPerspective({
    isPerspectiveAwaiting,
    pending,
    isDiscardPhase,
  });
  // 询问此刻正被 current 的翻牌动画挡住 → EventBanner 显示「跳过 ⏭」
  const gatingPrompt = isBlockingPrompt && isPlayingFlipAnim;
  // 询问存活期间又有新事件入队(pendingCount 增长)时再次清掉是预期行为(兜底)。
  const shouldDropBacklog = shouldDropEventBacklog(isBlockingPrompt, pendingCount);
  useEffect(() => {
    if (shouldDropBacklog) onSkipEvents?.({ backlogOnly: true });
  }, [shouldDropBacklog, onSkipEvents]);

  const showEndTurn = canShowEndTurnButton({
    canOperate,
    isMyTurn,
    phase: view.phase,
    pending,
    hasOtherBlockingPending: view.hasOtherBlockingPending,
    alive: view.players[perspectiveIdx]?.alive === true,
  });
  const showCancelSelection = canShowCancelSelectionButton({
    selectedCardId,
    isMyTurn,
    phase: view.phase,
    pending,
    hasOtherBlockingPending: view.hasOtherBlockingPending,
  });
  const isRespondPending =
    isMyAwaiting &&
    !isDiscardPhase &&
    !broadcastSkipped &&
    (pending?.prompt?.type === 'useCard' || pending?.prompt?.type === 'useCardAndTarget');

  // ─── 回应窗口候选数(0 时动作条显示「一键不回应」,替代置灰的「打出」)───
  // 判据单一口径在 usePlayInteraction/respond.ts 的 respondCandidateCountOf(与
  // AwaitingPrompt 的可选数文案同源,含装备区候选,界鬼才只持可换判定牌的装备时
  // 不误报 0);无 filter(非卡牌回应)时为 null(未知),与 0(无)语义由消费方
  // 区分。此处 memo 一次,CenterActionBar 与 AwaitingPrompt 取同一值。
  const respondCandidateCount = useMemo(
    () =>
      respondCandidateCountOf(
        isMyAwaiting,
        isDiscardPhase,
        pending,
        pendingRespondInfo,
        respondCandidates.length,
      ),
    [isMyAwaiting, isDiscardPhase, pending, pendingRespondInfo, respondCandidates],
  );
  const showCenterActionBar =
    isRespondPending ||
    (canOperate && !!selectedActive && !!transformMode) ||
    (canOperate && !!selectedActive && !transformMode && !!selectedCardId && !!playButtonState) ||
    (canOperate && !transformMode && !!selectedCardId && altActions.length > 0) ||
    (!transformMode && showCancelSelection) ||
    showEndTurn ||
    (canOperate && isDiscardPhase && isPerspectiveAwaiting) ||
    (canOperate && isDistributeActive && !!activeDistribute) ||
    (!!selectedCardId && !!selectedTarget && canOperate && isMyTurn);

  // ─── 键盘快捷键 ───
  // 语义与 actionBar 各按钮的 enabled 条件严格同源(复用同一批派生布尔量),
  // 保证「按钮能点时快捷键才生效」。回放(readOnly)不注册任何快捷键:传空表即可,
  // hook 内部无条件挂载,与 hooks 规则兼容。handlers 每次渲染重建闭包捕获最新状态,
  // useHotkeys 用 ref 读取,无需担心重挂。
  useHotkeys(
    readOnly
      ? {}
      : inspectIdx !== null
        ? // 座位详情弹层开着:Esc 由弹层自己处理(关闭后焦点回到座位),其余快捷键不透传到弹层下的牌局
          {}
        : {
          // Enter:转化模式最深(含回应窗口内进入的转化,如被询问杀时武圣/倾国选好牌后
          // Enter 提交——须先于 respond 分支,否则转化模式里 Enter 被吞);其后 respond
          // 窗口;再弃牌/distribute 各自窗口的确认键(与按钮 enabled 同源);最后自由出牌的「出牌」键。
          enter: () => {
            if (transformMode) {
              if (transformSubmit?.canSubmit) {
                handleTransformPlay(transformSubmit.needsTarget ? selectedTarget! : '');
              }
              return;
            }
            if (isRespondPending) {
              if (selectedRespondCardId && respondTargetReady) handlePlayRespond();
              return;
            }
            if (isDiscardPhase && isPerspectiveAwaiting) {
              if (
                selectedForDiscard.length >= discardMin &&
                selectedForDiscard.length <= discardMax
              ) {
                handleConfirmDiscard();
              }
              return;
            }
            if (isDistributeActive) {
              if (distSubmit?.canSubmit) handleDistSubmit();
              return;
            }
            if (playButtonState?.canPlay) handlePlayCard();
          },
          // Esc:转化模式最深,先退转化;其次撤销回应选牌/目标;再次取消出牌选择;
          // 最后主动技选目标模式(pendingSkillAction:showCancelSelection 恒 false,
          // 不补此分支则 Esc 退不出选目标态)。cancelSelection 已清 pendingSkillAction。
          escape: () => {
            if (phoneLogOpen) {
              setPhoneLogOpen(false);
              return;
            }
            if (transformMode) {
              cancelTransform();
            } else if (selectedRespondCardId || respondTargetName) {
              clearRespondSelection();
            } else if (showCancelSelection) {
              cancelSelection();
            } else if (skillTargetMode) {
              cancelSelection();
            }
          },
          // Space:不回应。preventDefault 阻止页面滚动(空格默认滚动行为)
          space: (e) => {
            if (isRespondPending) {
              e.preventDefault();
              handleRespond();
            }
          },
          // E:结束回合(仅按钮可见时,即轮到本视角出牌且无 pending)
          e: () => {
            if (showEndTurn) handleEndTurn();
          },
          // 1-9 + 0:选第 n 张手牌(0=第 10 张),三个窗口与点击走同一 handleCardClick(toggle 逻辑唯一):
          //   自由出牌(仅出牌阶段无 pending,置灰牌无效)、respond 回应(filter 排除无效)、
          //   弃牌多选。转化/distribute 模式的候选校验由 handleCardClick 内部分支兜底,
          //   键盘路径不绕过任何选中校验。输入框焦点过滤由 useHotkeys 统一处理。
          ...Object.fromEntries(
            [1, 2, 3, 4, 5, 6, 7, 8, 9, 0].map((n): [string, () => void] => [
              String(n),
              () => {
                const card = perspectiveHand[n === 0 ? 9 : n - 1];
                if (!card) return;
                const inFreePlay = isMyTurn && view.phase === '出牌' && !pending;
                const transformActive = !!transformMode && (isMyTurn || isRespondTransformContext);
                if (
                  (inFreePlay && canPlayHandCard(card)) ||
                  isRespondableCard(card) ||
                  canDiscardClick ||
                  transformActive ||
                  isDistributeActive
                ) {
                  handleCardClick(card);
                }
              },
            ]),
          ),
        },
  );

  // 底栏自己的大卡是否可作为目标（铁索连环含自己）：选目标模式四来源
  // (出牌 needsTarget / distribute 外部目标 / 回应窗口需目标 / 主动技选目标)。
  // SeatArcLayout 的 selectedNeedsTarget 直接复用本值(原两处各写一遍同一 OR)。
  const selfInTargetMode =
    (!!playRules && playRules.needsTarget) ||
    (isDistributeActive && !!activeDistribute?.externalTargetSelection) ||
    respondNeedsTarget ||
    skillTargetMode; // 主动技选目标模式(selectTarget/choosePlayer 型技能按钮)
  const selfTargetable = canOperate && selfInTargetMode && isTargetable(perspectiveIdx);
  const selfSelectedAsTarget =
    isDistributeActive && activeDistribute?.externalTargetSelection
      ? distTargetName === perspectiveName
      : playRules?.multiTarget
        ? selectedMultiTargets.includes(perspectiveName)
        : selectedTarget === perspectiveName;

  // ─── 共享数据 Context(消除编排层重复透传)───
  // 全树共享、随 view/技能注册变化的横切数据一次性下发;子组件经 useGameView() 取用,
  // 专属数据(pending/动画/交互 handler 等)仍走 props。编排层自己继续用本地变量,
  // 不消费自己的 context。value 必须 useMemo:每次 view 变化产生新引用是预期行为
  // (消费壳随之重渲染,但内部 memo impl 的 comparator 保证重活儿仍被拦截)。
  const ctxValue = useMemo<GameViewCtxValue>(
    () => ({
      view,
      perspectiveIdx,
      perspectiveName,
      isSpectating,
      canOperate,
      currentPlayerName,
      skillActions,
      send,
      layoutTier,
    }),
    [
      view,
      perspectiveIdx,
      perspectiveName,
      isSpectating,
      canOperate,
      currentPlayerName,
      skillActions,
      send,
      layoutTier,
    ],
  );

  return (
    <GameViewProvider value={ctxValue}>
      {/* 等比缩放容器:内部按档位设计高(桌面 900 / 手机横屏紧凑档 400)+ 流式画布宽渲染,
          整体 scale 适配视口;档位同时写在画布根节点的 data-tier 上 */}
      <GameViewScaler fit={fit} tier={layoutTier}>
        <div className={styles.pageRoot}>
          <OverlaysLayer
            isCharSelectPending={isCharSelectPending}
            charSelect={charSelect}
            charSelectInProgress={charSelectInProgress}
            showIdentityReveal={showIdentityReveal}
            onIdentityConfirm={handleIdentityConfirm}
            onAction={onActionStable}
            overlaySlot={overlaySlot}
            readOnly={readOnly}
          />

          <DevProfiler id="GameHeader">
            <GameHeader
              animTurnVersion={anim.turnVersion}
              animPhaseVersion={anim.phaseVersion}
              currentPlayerName={currentPlayerName}
              headerSlot={
                <HeaderToolbar prefs={autoSkipPrefs} onToggle={toggleAutoSkip}>
                  {layoutTier === 'phone' && (
                    <button
                      type="button"
                      className={styles.toolbarBtn}
                      onClick={() => setPhoneLogOpen((v) => !v)}
                      title="对局日志"
                      aria-label="对局日志"
                      aria-expanded={phoneLogOpen}
                    >
                      📜
                    </button>
                  )}
                  {headerSlot}
                </HeaderToolbar>
              }
            />
          </DevProfiler>

          {/* ─── 主内容:战场区 + 右侧边栏 ─── */}
          <div className={styles.mainContent}>
            <div className={styles.battleField}>
              {/* 牌桌中心装饰:纯视觉,不拦截交互 */}
              <div className={styles.battleFieldDecor} />
              {/* ─── 事件横幅(延时展示,非阻塞)+ 积压角标/跳过 + 粘性展示卡(常驻至操作) ─── */}
              <EventBanner
                current={currentEvent ?? null}
                reveal={revealEvent}
                pendingCount={pendingCount}
                onSkip={onSkipEvents}
                gatingPrompt={gatingPrompt}
              />
              {/* ─── 动作浮层+箭头(谁对谁用什么牌) ─── */}
              <ActionOverlay current={currentEvent ?? null} />

              {/* ─── 座位环 + 中央牌堆 + 底部操作坞 ─── */}
              <div className={styles.seatingArea}>
                <DevProfiler id="SeatArcLayout">
                  <SeatArcLayout
                    orderedPlayers={orderedPlayers}
                    currentPlayerName={currentPlayerName}
                    selectedNeedsTarget={selfInTargetMode}
                    selectedTargetNames={
                      // 独立选中态(distribute 外部目标/回应窗口目标)经 overrideNames
                      // 优先提供,其余走出牌选中态统一口径 selectedTargetNamesOf
                      // (与 isTargetable/buildPlayParams 同源)。优先级与原实现一致:
                      // distribute > playRules 槽位/多目标 > 回应窗口 > 单目标。
                      selectedTargetNamesOf(
                        playRules,
                        {
                          target: selectedTarget,
                          killTarget: selectedKillTarget,
                          multiTargets: selectedMultiTargets,
                        },
                        isDistributeActive && activeDistribute?.externalTargetSelection
                          ? distTargetName
                            ? [distTargetName]
                            : []
                          : playRules?.hasSlots || playRules?.multiTarget
                            ? null
                            : respondNeedsTarget
                              ? respondTargetName
                                ? [respondTargetName]
                                : []
                              : null,
                      )
                    }
                    isTargetable={isTargetable}
                    seatTargetInfo={seatTargetInfo}
                    broadcastSkipped={broadcastSkipped}
                    onTargetClick={handleTargetClick}
                    onSeatDoubleClick={onSeatDoubleClick}
                    // 紧凑档:点按头像位查看详情(桌面档座位卡信息已完整)
                    onSeatInspect={layoutTier === 'phone' ? setInspectIdx : undefined}
                    damageFlashIndices={anim.damageFlashIndices}
                    healFlashIndices={anim.healFlashIndices}
                    hpChangeNumbers={anim.hpChangeNumbers}
                    turnVersion={anim.turnVersion}
                    disconnectedSeats={disconnectedSeats}
                    suppressCountdown={isPlayingFlipAnim}
                    bottomSlot={
                      <>
                        {isBlockingPrompt &&
                          pending &&
                          !isPlayingFlipAnim && (
                            <AwaitingPrompt
                              pending={pending}
                              broadcastSkipped={broadcastSkipped}
                              respondCandidateCount={respondCandidateCount}
                              pendingRespondInfo={pendingRespondInfo}
                              processingPicks={processingPicks}
                              autoSkipPrefs={autoSkipPrefs}
                              onToggleAutoSkip={toggleAutoSkip}
                            />
                          )}
                        <PlayPhasePrompt
                          currentPlayerName={currentPlayerName}
                          isPerspectiveTurn={isPerspectiveTurn}
                          isPerspectiveAwaiting={isPerspectiveAwaiting}
                          isDiscardPhase={isDiscardPhase}
                          selectedCardId={selectedCardId}
                          selectedTarget={selectedTarget}
                          discardMin={discardMin}
                          discardMax={discardMax}
                          selectedForDiscard={selectedForDiscard}
                        />

                        {/* 倒计时条与 AwaitingPrompt 同步门控:翻牌动画期间不渲染,
                        动画结束后与 prompt 同时出现且为真实剩余时间。
                        不伪造暂停——服务端超时按真实时钟走,deadline 不可改。 */}
                        {(isPerspectiveAwaiting || (isMyTurn && view.phase === '出牌')) &&
                          !broadcastSkipped &&
                          !readOnly &&
                          !isPlayingFlipAnim && (
                            <CountdownBar
                              deadline={deadline}
                              totalMs={deadlineTotalMs || DEFAULT_COUNTDOWN_TOTAL_MS}
                            />
                          )}

                        {/* 转化模式(丈八蛇矛等多选转化)提示行:转化模式是另一套交互,
                        「取消选择」已移至 actionBar 与出牌按钮同行,这里只保留转化提示 */}
                        {transformMode && (
                          <div className={styles.handHeader}>
                            <span className={cx(styles.debugHint, styles.transformHint)}>
                              ⚡ 转化模式:选
                              {transformMode.minCards > 1 ? `${transformMode.minCards}张` : '1张'}
                              {transformWrapperName ?? transformMode.wrapperName}
                              {transformMode.minCards > 1
                                ? `(${transformMode.selectedCardIds.length}/${transformMode.maxCards})`
                                : ''}{' '}
                              · 源技能 {displaySkillName(transformMode.skillId)}
                            </span>
                            <CancelButton label="取消转化" onClick={cancelTransform} hotkey="Esc" />
                          </div>
                        )}

                        {showCenterActionBar && (
                          <CenterActionBar
                            play={play}
                            pending={pending}
                            isRespondPending={isRespondPending}
                            respondCandidateCount={respondCandidateCount}
                            showCancelSelection={showCancelSelection}
                            showEndTurn={showEndTurn}
                            isMyTurn={isMyTurn}
                            isDiscardPhase={isDiscardPhase}
                            isPerspectiveAwaiting={isPerspectiveAwaiting}
                            discardMin={discardMin}
                            discardMax={discardMax}
                          />
                        )}
                      </>
                    }
                  />
                </DevProfiler>

                {/* 中央:处理区 + 出牌历史条(牌堆/弃牌计数已移至左下角 HUD) */}
                <div className={styles.centerTable}>
                  <ZoneInfoBar />
                  <PlayHistoryStrip items={playHistoryItems} />
                </div>

                {/* 左下角:牌堆/弃牌堆计数(官方 p0 左下弃牌区位置;z-index 低于弹窗) */}
                <div className={styles.zoneCornerHud}>
                  <ZoneCornerCounts />
                </div>
              </div>
            </div>

            {/* 日志/聊天:桌面档在右侧边栏;紧凑档放不下,改由顶栏「📜」按钮打开抽屉 */}
            {layoutTier === 'phone' ? (
              phoneLogOpen && (
                <div className={styles.phoneLogDrawer} role="dialog" aria-label="对局日志">
                  <button
                    type="button"
                    className={styles.phoneLogClose}
                    onClick={() => setPhoneLogOpen(false)}
                    aria-label="关闭日志"
                  >
                    ✕
                  </button>
                  <InfoDock
                    chatMessages={chatMessages}
                    chatConfig={chatConfig}
                    onSendChat={onSendChat}
                    mySeatIndex={view.viewer}
                    embedded
                  />
                </div>
              )
            ) : (
              <div className={styles.rightSidebar}>
                <InfoDock
                  chatMessages={chatMessages}
                  chatConfig={chatConfig}
                  onSendChat={onSendChat}
                  mySeatIndex={view.viewer}
                  embedded
                />
              </div>
            )}
          </div>

          {/* ─── 底栏:装备 | 手牌 | 我方武将 ─── */}
          <div className={styles.bottomLayout}>
            <EquipColumn
              onSkillAction={handleSkillAction}
              activeSkillKeys={activeSkillKeys}
              distCandidateEquipIds={activeDistribute ? new Set(activeDistribute.cardIds) : null}
              distSelectedEquipIds={distSelected}
              isDistributeActive={isDistributeActive}
              onEquipCardClick={handleEquipCardClick}
              respondCandidateEquipIds={respondCandidateEquipIds}
              selectedRespondEquipId={selectedRespondCardId}
              transformCandidateEquipIds={transformEquipCandidateIds}
              transformSelectedEquipIds={transformSelectedEquipIds}
            />

            <HandArea
              play={play}
              phase={view.phase}
              isSpectating={isSpectating}
              perspectiveHand={perspectiveHand}
              spectatorHandCount={perspectivePlayer.handCount}
              handListRef={handListRef}
              orderedHand={orderedHand}
              handleDragStart={handleDragStart}
              handleDrop={handleDrop}
              canPlayHandCard={canPlayHandCard}
              isRespondableCard={isRespondableCard}
              canDiscardClick={canDiscardClick}
              disabledReason={handDisabledReason}
              onCardDoubleClick={handleCardDoubleClick}
              timeoutFallbackIds={discardFallbackIds}
              isMyAwaiting={isMyAwaiting}
              isMyTurn={isMyTurn}
              onReorderHand={onReorderHand}
            />

            <div
              className={cx(
                styles.playerCardLarge,
                isPerspectiveTurn && styles.playerCardTurn,
                anim.damageFlashIndices.has(perspectiveIdx) && styles.seatShaking,
                anim.damageFlashIndices.has(perspectiveIdx) && styles.seatDamageOverlay,
                anim.healFlashIndices.has(perspectiveIdx) && styles.seatHealOverlay,
                // 可选自己为目标(铁索连环含自己):高亮可点
                selfTargetable && styles.seatCardClickable,
                // 已选自己为目标:高亮选中
                selfSelectedAsTarget && styles.seatCardTargeted,
              )}
              data-seat-index={perspectiveIdx}
              onClick={() => selfTargetable && handleTargetClick(perspectiveName)}
            >
              <DevProfiler id="PlayerCardLarge">
                <PlayerCardLarge
                  viewer={view.viewer}
                  activeSkillKeys={activeSkillKeys}
                  damageFlashIndices={anim.damageFlashIndices}
                  healFlashIndices={anim.healFlashIndices}
                  hpChange={anim.hpChangeNumbers.get(perspectiveIdx)}
                  isPerspectiveTurn={isPerspectiveTurn}
                  onSkillAction={handleSkillAction}
                />
              </DevProfiler>
            </div>
          </div>

          {/* ─── 座位详情弹层(紧凑档点按头像位打开)─── */}
          <SeatInspectPopover index={inspectIdx} onClose={() => setInspectIdx(null)} />

          {/* ─── Lottie 特效层(顶层 fixed,不拦截交互)─── */}
          <VfxLayer items={vfxItems} view={view} />
        </div>
      </GameViewScaler>
    </GameViewProvider>
  );
}

/**
 * React.memo:顶层组件在 view 未变时跳过重渲染。
 * headerSlot/overlaySlot 是上层 JSX,引用每次变化——比较器中按引用比较,
 * 实际拦截发生在子组件层(PlayerSeatView/HandCard 等的自定义 comparator)。
 */
export const GameViewComponent = memo(GameViewComponentImpl);

// src/client/components/HandArea.tsx
// 底栏手牌区:阶段/手牌数标题条、distribute 外部候选区、手牌列表(选中/弃选/
// 回应选中/canPlay 置灰/转化高亮/distribute 高亮、拖拽重排)与无手牌/旁观空态。
//
// 职责:渲染 GameView bottomLayout 的 handColumn 区块。卡片级派生
// (isSelected/isDiscardSelected/isRespondSelected/canPlay/isAwaiting/isTransform*/
// isDist*)留在本组件渲染循环内;窗口级判定(canPlayHandCard/isRespondableCard/
// canDiscardClick 等)由 GameView 传入——它们与数字键快捷键共用同一判定源,
// 必须保持同源(「点击置灰的牌数字键也无效果」)。
// 共享数据(perspectiveName/canOperate)来自 GameViewCtx,专属数据仍走 props。
//
// 交互:手牌支持键盘漫游(role=button + 漫游 tabIndex + 方向键移焦点)与
// Pointer Events 拖拽重排(HTML5 DnD 触屏无效;按下移动超过阈值才算拖拽)。

import { cx } from '@linaria/core';
import {
  memo,
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type DragEvent as ReactDragEvent,
  type FocusEvent as ReactFocusEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from 'react';
import * as styles from './gameViewStyles';
import { HandCard } from './HandCard';
import { useEventCallback } from '../hooks/useEventCallback';
import { displayCardName } from '../../gameview/gameViewHelpers';
import {
  activeDistributeEqual,
  distAllocationsEqual,
  handIdsEqual,
  shallowArrayEqual,
  shallowSetEqual,
  transformModeEqual,
} from '../utils/memo';
import { SUIT_COLOR } from './gameViewConstants';
import type { Card } from '../../engine/types';
import type { PlayInteractionResult } from '../hooks/usePlayInteraction';
import { useGameView } from './GameViewCtx';

interface Props {
  /** 出牌交互状态机结果(选中/转化/distribute 状态 + handleCardClick) */
  play: PlayInteractionResult;
  /** 当前阶段名(标题条徽标) */
  phase: string;
  /** 是否旁观视角(手牌隐藏,显示空态提示) */
  isSpectating: boolean;
  /** 当前视角手牌(非旁观标题计数与空态判断) */
  perspectiveHand: Card[];
  /** 旁观标题展示的手牌张数(view 侧权威计数;旁观视角 hand 为空数组) */
  spectatorHandCount: number;
  /** 手牌列表容器 ref(出牌飞行动画定位用) */
  handListRef: RefObject<HTMLDivElement | null>;
  /** 按本地重排顺序排好的手牌(useHandReorder) */
  orderedHand: Card[];
  /** 拖拽重排 handler(useHandReorder) */
  handleDragStart: (idx: number) => void;
  /** 拖拽重排 handler(useHandReorder) */
  handleDrop: (targetIdx: number) => void;
  /** 出牌阶段置灰牌的原因(hover 提示,如「本回合杀次数已用完」);无原因返回 null */
  disabledReason?: (card: Card) => string | null;
  /** 双击手牌:可回应牌直接打出 / 无目标牌直接出(usePlayInteraction 统一处理) */
  onCardDoubleClick?: (card: Card) => void;
  /** 弃牌窗口超时兜底预览:最后 5 秒内将被自动弃置的牌 id 集合(高亮警示) */
  timeoutFallbackIds?: Set<string> | null;
  /** 自由出牌可选判定(与数字键快捷键同源) */
  canPlayHandCard: (card: Card) => boolean;
  /** respond 回应可选判定(与数字键快捷键同源) */
  isRespondableCard: (card: Card) => boolean;
  /** 弃牌窗口整手牌可选 */
  canDiscardClick: boolean;
  /** 当前视角在等待回应且可操作 */
  isMyAwaiting: boolean;
  /** 是否轮到当前视角出牌 */
  isMyTurn: boolean;
  /** 整理手牌:拖拽重排提交;不提供则手牌不可拖拽 */
  onReorderHand?: (order: string[]) => void;
}

/** 指针捕获(jsdom 等环境没有此 API:存在才调用,浏览器里一定存在)。 */
function capturePointer(el: HTMLElement, pointerId: number): void {
  if (typeof el.setPointerCapture === 'function') el.setPointerCapture(pointerId);
}

/** 释放指针捕获(仅在自己仍持有捕获时调用,避免 NotFoundError)。 */
function releasePointerIfHeld(el: HTMLElement, pointerId: number): void {
  if (typeof el.hasPointerCapture === 'function' && el.hasPointerCapture(pointerId)) {
    el.releasePointerCapture(pointerId);
  }
}

/** 拖拽激活阈值:按下后移动超过该距离才算拖拽,否则是普通点击(单击/双击不受影响)。 */
const DRAG_THRESHOLD_PX = 6;

/** 指针拖拽的进行时状态(放 ref:移动中高频读写,不进渲染状态/comparator)。 */
interface DragRecord {
  pointerId: number;
  /** 源牌下标(按下时的有序手牌下标) */
  srcIdx: number;
  /** 源牌元素(指针捕获目标) */
  el: HTMLElement;
  startX: number;
  startY: number;
  /** 已越过阈值、进入拖拽预览 */
  active: boolean;
  /** 按下时的手牌 id 快照:拖拽期间手牌变化则整次作废(下标已失效) */
  ids: string[];
  /** 激活瞬间各牌 x 中点(静态坐标系:预览重排后不再重新测量,避免指针判定抖动) */
  midX: number[];
  /** 当前插入槽位 0..n(= 指针左侧的牌中点数) */
  slot: number;
}

/** 渲染用拖拽预览状态:源下标 + 插入槽位 + 手牌 id 快照(与当前手牌一致才生效)。 */
interface DragView {
  srcIdx: number;
  slot: number;
  ids: string[];
}

/** 槽位 → 移出源牌后的插入下标(语义与 useHandReorder.handleDrop 的 targetIdx 一致)。 */
function slotToTargetIdx(srcIdx: number, slot: number): number {
  return slot > srcIdx ? slot - 1 : slot;
}

/** 按插入槽位计算拖拽预览顺序(与 useHandReorder.handleDrop 的 splice 语义一致)。 */
function previewOrder(cards: Card[], srcIdx: number, slot: number): Card[] {
  const target = slotToTargetIdx(srcIdx, slot);
  if (target === srcIdx) return cards;
  const arr = cards.slice();
  const [moved] = arr.splice(srcIdx, 1);
  if (moved) arr.splice(target, 0, moved);
  return arr;
}

/** impl props:Props + 壳投影的共享字段。
 *  impl 不得直接读 GameViewCtx——context 变化会穿透 memo 强制重渲染,拦截失效
 *  (见 GameViewCtx.tsx 顶部约定)。 */
interface HandAreaImplProps extends Props {
  /** 共享数据:展示视角玩家名 */
  perspectiveName: string;
  /** 共享数据:是否可操作 */
  canOperate: boolean;
}

/** 底栏手牌区(原 GameView bottomLayout handColumn 的整体搬移)。 */
function HandAreaImpl({
  play,
  phase,
  isSpectating,
  perspectiveHand,
  spectatorHandCount,
  handListRef,
  orderedHand,
  handleDragStart,
  handleDrop,
  canPlayHandCard,
  isRespondableCard,
  canDiscardClick,
  disabledReason,
  onCardDoubleClick,
  timeoutFallbackIds,
  isMyAwaiting,
  isMyTurn,
  onReorderHand,
  perspectiveName,
  canOperate,
}: HandAreaImplProps) {
  const {
    selectedCardId,
    selectedForDiscard,
    transformMode,
    activeDistribute,
    isDistributeActive,
    distSelected,
    distAllocations,
    distExternalCandidates,
    selectedRespondCardId,
    isRespondTransformContext,
    handleCardClick,
  } = play;

  // ── 键盘漫游:Tab 停靠点 = 最近聚焦的牌 > 首个选中牌 > 第一张 ──
  const [rovingId, setRovingId] = useState<string | null>(null);
  // 内部列表元素 ref(方向键聚焦查询用)+ 同步外部 handListRef(出牌飞行动画定位用)
  const listRef = useRef<HTMLDivElement | null>(null);
  const setListRef = useCallback(
    (el: HTMLDivElement | null) => {
      listRef.current = el;
      handListRef.current = el;
    },
    [handListRef],
  );

  // ── Pointer Events 拖拽重排(HTML5 DnD 触屏不可用)──
  const dragRef = useRef<DragRecord | null>(null);
  const [dragView, setDragView] = useState<DragView | null>(null);
  // 拖拽结束后的 click / dblclick 不算点击,下一次 pointerdown 解除
  const swallowClickRef = useRef(false);

  const orderedIds = orderedHand.map((c) => c.id);
  // 拖拽期间手牌被服务端更新(id 序列变了 → 下标失效):预览立即撤回,松开也不提交
  const liveDrag = dragView && shallowArrayEqual(dragView.ids, orderedIds) ? dragView : null;
  const displayHand = liveDrag
    ? previewOrder(orderedHand, liveDrag.srcIdx, liveDrag.slot)
    : orderedHand;
  const draggedId = liveDrag ? (orderedHand[liveDrag.srcIdx]?.id ?? null) : null;

  // 选中态判定:渲染循环、漫游默认停靠点与拖拽资格共用同一口径
  const isSelectedOf = useCallback(
    (card: Card) =>
      selectedCardId === card.id ||
      !!(
        transformMode &&
        transformMode.minCards > 1 &&
        transformMode.selectedCardIds.includes(card.id)
      ),
    [selectedCardId, transformMode],
  );
  const isDiscardSelectedOf = useCallback(
    (card: Card) => selectedForDiscard.includes(card.id),
    [selectedForDiscard],
  );
  // useCard 类回应:选中牌高亮(仅回应窗口生效,与弃牌/出牌阶段互斥)
  const isRespondSelectedOf = useCallback(
    (card: Card) =>
      isMyAwaiting && !isDistributeActive && selectedRespondCardId === card.id,
    [isMyAwaiting, isDistributeActive, selectedRespondCardId],
  );
  const isDistSelectedOf = useCallback(
    (card: Card) => isDistributeActive && distSelected.has(card.id),
    [isDistributeActive, distSelected],
  );
  const isAnySelectedOf = useCallback(
    (card: Card) =>
      isSelectedOf(card) ||
      isDiscardSelectedOf(card) ||
      isRespondSelectedOf(card) ||
      isDistSelectedOf(card),
    [isSelectedOf, isDiscardSelectedOf, isRespondSelectedOf, isDistSelectedOf],
  );

  const rovingIdx = rovingId === null ? -1 : displayHand.findIndex((c) => c.id === rovingId);
  const firstSelectedIdx = displayHand.findIndex(isAnySelectedOf);
  const tabStopIdx = rovingIdx >= 0 ? rovingIdx : firstSelectedIdx >= 0 ? firstSelectedIdx : 0;

  // 焦点落在哪张牌,哪张牌成为 Tab 停靠点(键盘方向键与鼠标聚焦走同一机制)
  const handleListFocus = useCallback((e: ReactFocusEvent<HTMLDivElement>) => {
    const cardEl = (e.target as HTMLElement).closest<HTMLElement>('[data-card-id]');
    if (cardEl?.dataset.cardId) setRovingId(cardEl.dataset.cardId);
  }, []);

  const handleArrowKeyImpl = useCallback(
    (index: number, delta: 1 | -1) => {
      const nextIdx = index + delta;
      const nextCard = displayHand[nextIdx];
      if (!nextCard) return; // 边界不循环
      setRovingId(nextCard.id);
      listRef.current?.querySelector<HTMLElement>(`[data-hand-index="${nextIdx}"]`)?.focus();
    },
    [displayHand],
  );
  const handleArrowKey = useEventCallback(handleArrowKeyImpl);

  // 结束/取消本次拖拽:清 ref、放捕获、清预览
  const endDrag = useCallback(() => {
    const d = dragRef.current;
    if (!d) return;
    dragRef.current = null;
    releasePointerIfHeld(d.el, d.pointerId);
    setDragView(null);
  }, []);

  // 窗口失焦(切走标签/系统弹窗):清理拖拽状态
  const dragging = dragView !== null;
  useEffect(() => {
    if (!dragging) return;
    window.addEventListener('blur', endDrag);
    return () => window.removeEventListener('blur', endDrag);
  }, [dragging, endDrag]);

  const handlePointerDownImpl = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      swallowClickRef.current = false; // 新手势开始:解除上一次拖拽后的点击屏蔽
      if (e.button !== 0) return; // 只响应主键 / 触控 / 笔(右键走 contextmenu)
      if (dragRef.current) return; // 已有在途按下/拖拽(多指):忽略第二根手指
      const cardEl = (e.target as HTMLElement).closest<HTMLElement>('[data-hand-index]');
      if (!cardEl) return;
      const srcIdx = Number(cardEl.dataset.handIndex);
      const card = orderedHand[srcIdx];
      // 选中态的牌不参与拖拽(与旧 draggable 条件一致);未提供 onReorderHand 不可拖拽
      if (
        !card ||
        !onReorderHand ||
        isSelectedOf(card) ||
        isDiscardSelectedOf(card) ||
        isDistSelectedOf(card)
      ) {
        return;
      }
      dragRef.current = {
        pointerId: e.pointerId,
        srcIdx,
        el: cardEl,
        startX: e.clientX,
        startY: e.clientY,
        active: false,
        ids: orderedHand.map((c) => c.id),
        midX: [],
        slot: srcIdx,
      };
      // 捕获到牌元素:指针移出牌面仍能跟踪;抬起后的 click 仍派发到牌元素
      capturePointer(cardEl, e.pointerId);
    },
    [orderedHand, onReorderHand, isSelectedOf, isDiscardSelectedOf, isDistSelectedOf],
  );
  const handlePointerDown = useEventCallback(handlePointerDownImpl);

  const handlePointerMoveImpl = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      const d = dragRef.current;
      if (d?.pointerId !== e.pointerId) return;
      if (!d.active) {
        if (Math.hypot(e.clientX - d.startX, e.clientY - d.startY) <= DRAG_THRESHOLD_PX) return;
        // 激活前手牌已变(按下后收到 WS 更新):放弃本次拖拽
        if (!shallowArrayEqual(orderedHand.map((c) => c.id), d.ids)) {
          endDrag();
          return;
        }
        d.active = true;
        // 静态坐标系快照:此刻 DOM 仍是按下时的顺序(预览重排尚未渲染)
        d.midX = Array.from(
          e.currentTarget.querySelectorAll<HTMLElement>('[data-hand-index]'),
        ).map((el) => {
          const rect = el.getBoundingClientRect();
          return rect.left + rect.width / 2;
        });
        d.slot = d.srcIdx;
        handleDragStart(d.srcIdx);
        setDragView({ srcIdx: d.srcIdx, slot: d.slot, ids: d.ids });
      }
      e.preventDefault(); // 拖拽中阻止文本选择 / 兼容鼠标事件
      // 插入槽位 = 指针左侧的牌中点数(静态中点,预览重排不改变判定)
      const slot = d.midX.reduce((n, m) => n + (e.clientX >= m ? 1 : 0), 0);
      if (slot !== d.slot) {
        d.slot = slot;
        setDragView({ srcIdx: d.srcIdx, slot, ids: d.ids });
      }
    },
    [orderedHand, endDrag, handleDragStart],
  );
  const handlePointerMove = useEventCallback(handlePointerMoveImpl);

  const handlePointerUpImpl = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      const d = dragRef.current;
      if (d?.pointerId !== e.pointerId) return;
      const { active, srcIdx, slot, ids } = d;
      endDrag();
      if (!active) return; // 未过阈值 = 普通点击:不拦后续 click / dblclick
      // 拖拽结束后的 click / dblclick 不是点击(浏览器仍会派发):吞掉,直到下一次按下
      swallowClickRef.current = true;
      // 拖拽期间手牌变了(下标已失效):不提交
      if (!shallowArrayEqual(ids, orderedHand.map((c) => c.id))) return;
      handleDrop(slotToTargetIdx(srcIdx, slot));
    },
    [orderedHand, endDrag, handleDrop],
  );
  const handlePointerUp = useEventCallback(handlePointerUpImpl);

  const handlePointerCancelImpl = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      if (dragRef.current?.pointerId === e.pointerId) endDrag();
    },
    [endDrag],
  );
  const handlePointerCancel = useEventCallback(handlePointerCancelImpl);
  // 捕获被浏览器收回(如源牌元素被移除)也清理
  const handleLostPointerCaptureImpl = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      if (dragRef.current?.pointerId === e.pointerId) endDrag();
    },
    [endDrag],
  );
  const handleLostPointerCapture = useEventCallback(handleLostPointerCaptureImpl);

  const swallowClick = useCallback((e: ReactMouseEvent<HTMLDivElement>) => {
    if (!swallowClickRef.current) return;
    e.preventDefault();
    e.stopPropagation();
  }, []);
  // 手牌区禁止原生拖拽(图片/文本):否则触屏长按 / 鼠标按住拖动会被系统拖拽接管
  const handleNativeDragStart = useCallback((e: ReactDragEvent<HTMLDivElement>) => {
    e.preventDefault();
  }, []);

  return (
      <div className={styles.handColumn}>
        <div className={styles.handHeader}>
          <div className={styles.phaseStrip}>
            <span className={styles.phaseStripBadge}>{phase}</span>
            <span className={styles.handTitle}>
              {isSpectating
                ? `👁 旁观 · ${perspectiveName} 手牌 ${spectatorHandCount} 张`
                : `手牌 (${perspectiveHand.length})`}
              {isDistributeActive && activeDistribute && (
                <span className={cx(styles.debugHint, styles.distHint)}>
                  {' '}
                  · {activeDistribute.prompt.title} · 已选 {distSelected.size}
                </span>
              )}
            </span>
          </div>
        </div>
        {/* distribute 外部候选区:候选牌不在手牌/装备区时(观星/界破军等),单独渲染。
            点点击触发同一 handleCardClick → handleDistToggle(复用主流程候选选择逻辑)。n                手牌区/装备区的候选高亮仍由原逻辑处理,本区只补充"不在那些区域"的牌。 */}
        {isDistributeActive && distExternalCandidates.length > 0 && (
          <div className={styles.distExternalWrap}>
            <span className={styles.distExternalLabel}>
              {activeDistribute?.prompt.title ?? '候选牌'} · 已选 {distSelected.size}
            </span>
            <div className={styles.distExternalList}>
              {distExternalCandidates.map((card) => {
                const isSelected = distSelected.has(card.id);
                const isAllocated = distAllocations.some((a) =>
                  a.cardIds.includes(card.id),
                );
                return (
                  <div
                    key={card.id}
                    data-card-id={card.id}
                    className={cx(
                      styles.distExternalCard,
                      isSelected && styles.handCardDistributeSelected,
                      isAllocated && styles.handCardDistributeAllocated,
                      !isSelected && !isAllocated && styles.handCardDistributeCandidate,
                    )}
                    style={
                      { '--suit-color': SUIT_COLOR[card.suit] ?? '#ccc' } as CSSProperties
                    }
                    onClick={() => handleCardClick(card)}
                    title={`${displayCardName(card.name, card.damageType)} ${card.suit}${card.rank}`}
                  >
                    <div className={styles.cardName}>{displayCardName(card.name, card.damageType)}</div>
                    <div className={styles.cardSuit}>
                      {card.suit}
                      {card.rank}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}
        {/* 手牌区:焦点/指针事件统一委托到容器(牌元素上 data-hand-index 定位) */}
        <div
          className={styles.handList}
          ref={setListRef}
          style={{ '--hand-n': displayHand.length } as CSSProperties}
          onFocus={handleListFocus}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerCancel}
          onLostPointerCapture={handleLostPointerCapture}
          onClickCapture={swallowClick}
          onDoubleClickCapture={swallowClick}
          onDragStart={handleNativeDragStart}
        >
          {displayHand.map((card, i) => {
            const isSelected = isSelectedOf(card);
            const isDiscardSelected = isDiscardSelectedOf(card);
            // useCard 类回应:选中牌高亮(仅回应窗口生效,与弃牌/出牌阶段互斥)
            const isRespondSelected = isRespondSelectedOf(card);
            // canPlay / isAwaiting / canDiscardClick 与数字键快捷键共用同一判定
            // (canPlayHandCard/isRespondableCard/canDiscardClick),保证键盘与点击
            // 的可选/置灰语义完全一致。
            const canPlay = canPlayHandCard(card);
            const isAwaiting = isRespondableCard(card);
            const isTransformCandidate = !!transformMode?.cardFilter(card);
            const isTransformActive =
              transformMode !== null && canOperate && (isMyTurn || isRespondTransformContext);
            const isTransformMatch =
              isTransformCandidate &&
              (transformMode?.minCards === 1 ||
                !!transformMode?.selectedCardIds.includes(card.id));
            const isTransformDisabled = isTransformActive && !isTransformCandidate;
            const distCandidateIds = activeDistribute ? new Set(activeDistribute.cardIds) : null;
            const isDistCandidate = isDistributeActive && !!distCandidateIds?.has(card.id);
            const isDistSelected = isDistSelectedOf(card);
            const isDistAllocated =
              isDistributeActive && distAllocations.some((a) => a.cardIds.includes(card.id));
            // 弃牌超时兜底预览:命中且未选中(已选中的牌会被玩家显式弃置)时高亮
            const isTimeoutFallback =
              !!timeoutFallbackIds?.has(card.id) && !isDiscardSelected;
            // transformWrapperName 逐牌跟随实际转化方向:transform 回调按当前牌求产出名
            // (龙胆 杀↔闪 双向),固定用进入模式时的样本名(wrapperName)会把方向钉死。
            // HandCard 直接作 flex 子项(不包一层 div):手牌的重叠步距靠相邻牌的负外边距,
            // `handCard:first-of-type` 与按容器宽度求值的百分比外边距都以「牌是 handList 的
            // 直接子元素」为前提——包一层 div 后每张牌都是各自包裹层的首个子元素,负外边距
            // 被整体抹掉(手牌不再重叠,牌多时溢出被裁)。
            return (
              <HandCard
                  key={card.id}
                  card={card}
                  index={i}
                  totalHand={orderedHand.length}
                  tabIndex={i === tabStopIdx ? 0 : -1}
                  isDragging={card.id === draggedId}
                  onArrowKey={handleArrowKey}
                  isSelected={isSelected}
                  isDiscardSelected={isDiscardSelected}
                  isRespondSelected={isRespondSelected}
                  canPlay={canPlay}
                  isAwaiting={isAwaiting}
                  canDiscardClick={canDiscardClick}
                  isTransformMatch={isTransformMatch}
                  isTransformActive={isTransformActive}
                  isTransformDisabled={isTransformDisabled}
                  transformWrapperName={
                    transformMode?.transform
                      ? transformMode.transform(card).name
                      : transformMode?.wrapperName
                  }
                  isDistributeCandidate={isDistCandidate}
                  isDistributeSelected={isDistSelected}
                  isDistributeAllocated={isDistAllocated}
                  isDistributeActive={isDistributeActive}
                  onCardClick={handleCardClick}
                  onCardDoubleClick={onCardDoubleClick}
                  isTimeoutFallback={isTimeoutFallback}
                  hint={
                    isTimeoutFallback
                      ? '超时未确认将自动弃置此牌'
                      : (disabledReason?.(card) ?? null)
                  }
                />
            );
          })}
          {isSpectating ? (
            <div className={styles.emptyHand}>手牌已隐藏 · 申请查看该玩家视角可见手牌</div>
          ) : (
            perspectiveHand.length === 0 && <div className={styles.emptyHand}>无手牌</div>
          )}
        </div>
      </div>
  );
}

// ─── memo 化 ────────────────────────────────────────────────────────────────
// 手牌区把整副手牌铺成一排 HandCard,每次 WS 事件都会重建牌数组与 play 对象。
// comparator 按「渲染实际读取的字段」比较:
//
//   · 手牌内容:perspectiveHand / orderedHand / distExternalCandidates → card id 序列
//     (handIdsEqual;牌内容按 id 不可变)。
//   · 值对象:transformMode / activeDistribute / distAllocations → 按内容比较
//     (共享比较键见 utils/memo.ts)。
//   · 集合:distSelected → 成员比较;timeoutFallbackIds → 成员比较。
//   · handler:canPlayHandCard / isRespondableCard / disabledReason / handleDrop /
//     handleDragStart / onCardDoubleClick / handleCardClick → 引用比较。
//     前四个的 useCallback 依赖里有 view / orderedHand(每条消息都变),已在产出侧
//     用 useEventCallback 包成引用恒定 + 调用走最新闭包。
//   · onReorderHand:只用于「是否可拖拽」→ 只需比较真值。
//
// 比较器不导出:正确性由 DOM 行为级守门测试保证(见 tests/client/hand-area.test.tsx)。

/** memo:手牌区只在「手牌区实际会变」时重渲染(逐字段比较,见上方说明)。 */
function handAreaPropsEqual(prev: HandAreaImplProps, next: HandAreaImplProps): boolean {
  if (
    prev.perspectiveName !== next.perspectiveName ||
    prev.canOperate !== next.canOperate ||
    prev.phase !== next.phase ||
    prev.isSpectating !== next.isSpectating ||
    prev.spectatorHandCount !== next.spectatorHandCount ||
    prev.handListRef !== next.handListRef ||
    prev.handleDragStart !== next.handleDragStart ||
    prev.handleDrop !== next.handleDrop ||
    prev.canPlayHandCard !== next.canPlayHandCard ||
    prev.isRespondableCard !== next.isRespondableCard ||
    prev.canDiscardClick !== next.canDiscardClick ||
    prev.disabledReason !== next.disabledReason ||
    prev.onCardDoubleClick !== next.onCardDoubleClick ||
    prev.isMyAwaiting !== next.isMyAwaiting ||
    prev.isMyTurn !== next.isMyTurn
  ) {
    return false;
  }
  // 弃牌超时兜底预览集合(可空)
  const aFb = prev.timeoutFallbackIds;
  const bFb = next.timeoutFallbackIds;
  if (aFb !== bFb && (!aFb || !bFb || !shallowSetEqual(aFb, bFb))) return false;
  // 拖拽排序提交回调只决定「能否拖拽」→ 比较真值即可。
  if (!!prev.onReorderHand !== !!next.onReorderHand) return false;
  // 手牌内容(牌 id 序列)
  if (!handIdsEqual(prev.perspectiveHand, next.perspectiveHand)) return false;
  if (!handIdsEqual(prev.orderedHand, next.orderedHand)) return false;

  const a = prev.play;
  const b = next.play;
  if (
    a.selectedCardId !== b.selectedCardId ||
    a.isDistributeActive !== b.isDistributeActive ||
    a.selectedRespondCardId !== b.selectedRespondCardId ||
    a.isRespondTransformContext !== b.isRespondTransformContext ||
    a.handleCardClick !== b.handleCardClick
  ) {
    return false;
  }
  if (!shallowArrayEqual(a.selectedForDiscard, b.selectedForDiscard)) return false;
  if (!transformModeEqual(a.transformMode, b.transformMode)) return false;
  if (!activeDistributeEqual(a.activeDistribute, b.activeDistribute)) return false;
  if (!shallowSetEqual(a.distSelected, b.distSelected)) return false;
  if (!distAllocationsEqual(a.distAllocations, b.distAllocations)) return false;
  if (!handIdsEqual(a.distExternalCandidates, b.distExternalCandidates)) return false;
  return true;
}

const HandAreaMemo = memo(HandAreaImpl, handAreaPropsEqual);

/** context 消费壳:从 GameViewCtx 取 perspectiveName/canOperate 投影给 memo impl。
 *  play/手牌等专属数据仍走 props。 */
export function HandArea(props: Props) {
  const { perspectiveName, canOperate } = useGameView();
  return (
    <HandAreaMemo
      {...props}
      perspectiveName={perspectiveName}
      canOperate={canOperate}
    />
  );
}

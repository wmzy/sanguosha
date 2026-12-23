import { memo } from 'react';
import { cx, css } from '@linaria/core';
import * as styles from './gameViewStyles';
import { SUIT_COLOR } from './gameViewConstants';
import { CardFace } from './CardFace';
import { cardTouchGuard, useCardDescOverlay } from './CardDescTooltip';
import type { Card } from '../../engine/types';

/**
 * hover 抬升补强:transform 位移 + 阴影加深(纯视觉,不改事件处理)。
 * 用 :hover:hover 提升一档优先级,确定性覆盖 gameViewStyles/hand.ts 中
 * handCard:hover 的 margin-bottom 抬升(margin 布局回流换成 GPU transform);
 * rotate(var(--fan-angle)) 必须保留,否则破坏扇形手牌排布。
 */
const handCardHoverLift = css`
  &:hover:hover {
    margin-bottom: 0;
    transform: rotate(var(--fan-angle, 0deg)) translateY(-10px) scale(1.04);
    box-shadow:
      0 12px 26px rgba(0, 0, 0, 0.65),
      0 0 16px rgba(217, 180, 92, 0.3);
    border-color: #e6c06a;
    filter: brightness(1.08);
  }
`;

/**
 * 指针拖拽重排进行中(已越过阈值):抬升 + 金边。
 * 与 hover 抬升同特异性(`:hover:hover` 在鼠标拖拽时仍命中被捕获的牌)且定义在后,
 * 覆盖 hover 的位移/阴影;触控没有 hover,同样由本规则给出抬升反馈。
 */
const handCardDragging = css`
  &,
  &:hover:hover {
    z-index: 100;
    margin-bottom: 0;
    transform: rotate(var(--fan-angle, 0deg)) translateY(-14px) scale(1.06);
    box-shadow:
      0 16px 30px rgba(0, 0, 0, 0.7),
      0 0 0 2px rgba(241, 196, 15, 0.9);
    border-color: #f1c40f;
    filter: brightness(1.08);
  }
`;

export interface HandCardProps {
  card: Card;
  index: number;
  totalHand: number;
  /** 键盘漫游 tabIndex:焦点牌 / 首个选中牌为 0,其余 -1(由 HandArea 计算) */
  tabIndex: number;
  /** 方向键在相邻手牌间移动焦点(HandArea 实现;index 为当前牌下标,delta = ±1) */
  onArrowKey?: (index: number, delta: 1 | -1) => void;
  /** 正在被指针拖拽重排(抬升高亮 + 置顶) */
  isDragging?: boolean;
  isSelected: boolean;
  isDiscardSelected: boolean;
  /** useCard 类回应:该牌已被选中(待点「打出」出牌) */
  isRespondSelected: boolean;
  canPlay: boolean;
  isAwaiting: boolean;
  canDiscardClick: boolean;
  isTransformMatch: boolean;
  isTransformActive: boolean;
  isTransformDisabled: boolean;
  transformWrapperName?: string;
  /** distribute(仁德/制衡/遗计):该牌是候选可分配牌 */
  isDistributeCandidate?: boolean;
  /** distribute:该牌已被选中(待分配或待提交) */
  isDistributeSelected?: boolean;
  /** distribute:该牌已分配给某目标(allocate 模式) */
  isDistributeAllocated?: boolean;
  /** distribute 上下文激活(控制禁用逻辑:非候选牌变灰) */
  isDistributeActive?: boolean;
  /** 点击手牌(传入 card 对象,稳定引用避免内联闭包破坏 memo) */
  onCardClick: (card: Card) => void;
  /** 双击手牌:快速提交(可回应牌立即打出 / 无目标牌立即出牌),由 usePlayInteraction 仲裁 */
  onCardDoubleClick?: (card: Card) => void;
  /** 弃牌窗口超时兜底预览:此牌将在超时时被自动弃置(高亮警示 + hint 文案) */
  isTimeoutFallback?: boolean;
  /** 附在描述浮层底部的提示(置灰原因 / 超时弃置预告),为 null 不显示 */
  hint?: string | null;
}

export function HandCardImpl(props: HandCardProps) {
  const {
    card,
    index,
    totalHand,
    tabIndex,
    onArrowKey,
    isDragging = false,
    isSelected,
    isDiscardSelected,
    isRespondSelected,
    canPlay,
    isAwaiting,
    canDiscardClick,
    isTransformMatch,
    isTransformActive,
    isTransformDisabled,
    transformWrapperName,
    isDistributeCandidate = false,
    isDistributeSelected = false,
    isDistributeAllocated = false,
    isDistributeActive = false,
    onCardClick,
    onCardDoubleClick,
    isTimeoutFallback = false,
    hint = null,
  } = props;

  const canClick =
    canPlay ||
    isAwaiting ||
    canDiscardClick ||
    isTransformActive ||
    (isDistributeActive && isDistributeCandidate);
  const isDistributeDisabled = isDistributeActive && !isDistributeCandidate;
  const suitColor = SUIT_COLOR[card.suit] ?? '#ccc';
  const displayName = isTransformMatch && transformWrapperName ? transformWrapperName : card.name;
  const fanAngle = totalHand > 1 ? -10 + 20 * (index / (totalHand - 1)) : 0;

  // 牌描述浮层(替代原生 title):桌面 hover / 触屏长按 500ms 触发。
  // 状态全在组件内部,不新增 props,不影响 memo 比较;卸载自动清理计时器。
  const tip = useCardDescOverlay({
    name: displayName,
    suit: card.suit,
    rank: card.rank,
    description: card.description,
    originName: isTransformMatch && transformWrapperName ? card.name : undefined,
    suitColor,
    hint,
  });

  // 无障碍标签:牌名 + 花色点数 + 状态(与视觉高亮同源;沿用浮层 hint 文案:置灰原因/超时预告)
  const selectedLabels: string[] = [];
  if (isSelected) selectedLabels.push('出牌已选中');
  if (isDiscardSelected) selectedLabels.push('弃牌已选中');
  if (isRespondSelected) selectedLabels.push('回应已选中');
  if (isDistributeSelected) selectedLabels.push('分配已选中');
  const actionLabels: string[] = [];
  if (canPlay) actionLabels.push('可出');
  if (isAwaiting) actionLabels.push('可回应');
  if (canDiscardClick) actionLabels.push('可弃置');
  if (isTransformActive && isTransformMatch) actionLabels.push('可用于转化');
  if (isDistributeActive && isDistributeCandidate) actionLabels.push('可分配');
  let status: string;
  if (selectedLabels.length > 0) status = selectedLabels.join('、');
  else if (actionLabels.length > 0) status = actionLabels.join('、');
  else if (isTransformDisabled || isDistributeDisabled) status = '当前不可选';
  else status = '当前不可出';
  if (hint) status += ` · ${hint}`;
  const ariaLabel = `${displayName} ${card.suit}${card.rank},${status}`;
  const isPressed =
    isSelected || isDiscardSelected || isRespondSelected || isDistributeSelected;

  // 单击 / Enter / Space 同一激活逻辑(置灰与转化/分配禁用判定保持一致)
  const activate = () => {
    // 长按触发后抬起的 click / 浮层开着时点卡关闭:均被浮层吞掉,不选牌
    if (tip.consumeClick()) return;
    if (canClick && !isTransformDisabled && !isDistributeDisabled) onCardClick(card);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault(); // 空格默认滚页
      if (!e.repeat) activate(); // 长按不连续触发选中
      return;
    }
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault(); // 方向键默认滚动可滚动容器
      onArrowKey?.(index, e.key === 'ArrowRight' ? 1 : -1);
    }
  };

  return (
    <div
      ref={tip.bind.ref}
      data-card-id={card.id}
      data-hand-index={index}
      role="button"
      tabIndex={tabIndex}
      aria-label={ariaLabel}
      aria-pressed={isPressed}
      className={cx(
        styles.handCard,
        handCardHoverLift,
        cardTouchGuard,
        styles.handCardInteractive,
        isDragging && handCardDragging,
        isSelected && styles.handCardSelected,
        !canPlay &&
          !isAwaiting &&
          !canDiscardClick &&
          !isTransformActive &&
          !isDistributeCandidate &&
          styles.handCardDisabled,
        // 弃牌阶段:未选中的可选牌紫色呼吸引导;已选中走 discardCardSelected
        canDiscardClick && !isDiscardSelected && styles.handCardDiscardable,
        // 出牌阶段:可主动打出的牌轻量提亮(回应/弃牌/转化/distribute 各有专属高亮)
        canPlay &&
          !isAwaiting &&
          !canDiscardClick &&
          !isTransformActive &&
          !isDistributeActive &&
          styles.handCardPlayable,
        isAwaiting && styles.handCardRespondable,
        isDiscardSelected && styles.discardCardSelected,
        isRespondSelected && styles.handCardRespondSelected,
        isTransformMatch && styles.handCardTransform,
        isTransformDisabled && styles.handCardTransformDisabled,
        isDistributeCandidate && styles.handCardDistributeCandidate,
        isDistributeSelected && styles.handCardDistributeSelected,
        isDistributeAllocated && styles.handCardDistributeAllocated,
        isDistributeDisabled && styles.handCardDisabled,
        isTimeoutFallback && styles.handCardTimeoutFallback,
      )}
      style={
        {
          '--fan-angle': `${fanAngle}deg`,
          '--card-z': index,
          '--suit-color': suitColor,
        } as React.CSSProperties
      }
      onClick={activate}
      onKeyDown={handleKeyDown}
      onDoubleClick={() => {
        if (tip.consumeClick()) return;
        if (canClick && !isTransformDisabled && !isDistributeDisabled)
          onCardDoubleClick?.(card);
      }}
      onMouseEnter={tip.bind.onMouseEnter}
      onMouseLeave={tip.bind.onMouseLeave}
      onTouchStart={tip.bind.onTouchStart}
      onTouchEnd={tip.bind.onTouchEnd}
      onTouchMove={tip.bind.onTouchMove}
      onContextMenu={tip.bind.onContextMenu}
    >
      {/* 卡牌牌面:cards-local 图片(object fallback)或 HTML 绘制牌面 */}
      <CardFace name={card.name} suit={card.suit} rank={card.rank} size="normal" damageType={card.damageType} />
      {/* 转化模式标注层:仅在武圣等转化牌时叠加显示转化后牌名 + 原牌名 */}
      {isTransformMatch && transformWrapperName && (
        <div className={styles.handCardMeta}>
          <div className={styles.cardName}>{displayName}</div>
          <div className={styles.cardOrigin}>(原: {card.name})</div>
        </div>
      )}
      {/* 牌描述浮层:portal 到 body,不受手牌区裁剪/扇形 z-index 影响 */}
      {tip.overlay}
    </div>
  );
}

/**
 * React.memo 自定义比较器:
 * 手牌渲染 N 次(每张牌),每次 view 更新都会重新 map。
 * card 对象引用每次变化,但 card 字段(name/suit/rank)不可变,用 card.id 比较即可。
 * onCardClick 来自 usePlayInteraction 的 useCallback,状态不变时引用稳定。
 */
function handCardPropsEqual(prev: HandCardProps, next: HandCardProps): boolean {
  return (
    prev.card.id === next.card.id &&
    prev.index === next.index &&
    prev.totalHand === next.totalHand &&
    prev.tabIndex === next.tabIndex &&
    prev.onArrowKey === next.onArrowKey &&
    prev.isDragging === next.isDragging &&
    prev.isSelected === next.isSelected &&
    prev.isDiscardSelected === next.isDiscardSelected &&
    prev.isRespondSelected === next.isRespondSelected &&
    prev.canPlay === next.canPlay &&
    prev.isAwaiting === next.isAwaiting &&
    prev.canDiscardClick === next.canDiscardClick &&
    prev.isTransformMatch === next.isTransformMatch &&
    prev.isTransformActive === next.isTransformActive &&
    prev.isTransformDisabled === next.isTransformDisabled &&
    prev.transformWrapperName === next.transformWrapperName &&
    prev.isDistributeCandidate === next.isDistributeCandidate &&
    prev.isDistributeSelected === next.isDistributeSelected &&
    prev.isDistributeAllocated === next.isDistributeAllocated &&
    prev.isDistributeActive === next.isDistributeActive &&
    prev.isTimeoutFallback === next.isTimeoutFallback &&
    prev.hint === next.hint &&
    prev.onCardClick === next.onCardClick &&
    prev.onCardDoubleClick === next.onCardDoubleClick
  );
}

export const HandCard = memo(HandCardImpl, handCardPropsEqual);

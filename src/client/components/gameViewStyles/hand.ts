// 手牌区样式:手牌列表/卡牌变体(选中/禁用/可回应/转化/distribute) + 翻牌动效 + 卡牌通用文案。

import { css } from '@linaria/core';
import { colors } from '../../theme';
import {
  eventCardMetaFade,
  goldCandidateColors,
  greenSelectedColors,
  handCardMetaFade,
} from './tokens';

/* 暗蓝卡面渐变:翻牌动效卡与判定待定卡共用(边框色随卡型,卡面同一设计) */
const darkBlueCardFace = 'linear-gradient(135deg, #2a2a3e 0%, #1a1a2e 100%)';
/* 暗棕卡面渐变:手牌卡与分配外部候选卡共用(distExternalCard 基于 handCard 样式派生) */
const darkBrownCardFace = 'linear-gradient(180deg, rgba(30, 20, 15, 0.95) 0%, rgba(20, 12, 8, 0.95) 100%)';

// ─── Hand cards ───
export const handHeader = css`
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 8px;

  /* 紧凑档(手机横屏,画布设计高 400) */
  [data-tier='phone'] & {
    margin-bottom: 0;
    min-height: 18px;
  }
`;
export const handTitle = css`
  font-size: 14px;
  color: #aaa;
  font-weight: bold;

  /* 紧凑档(手机横屏,画布设计高 400) */
  [data-tier='phone'] & {
    font-size: 11px;
  }
`;
export const debugHint = css`
  color: #666;
  font-weight: normal;
  font-size: 12px;
`;

// ─── Event card flip(翻牌动效,非阻塞) ───
// 铺满 battleField,卡片落在几何中心(与 centerTable / ActionOverlay 对齐)
export const eventCardLayer = css`
  position: absolute;
  inset: 0;
  z-index: 7;
  pointer-events: none;
  display: flex;
  justify-content: center;
  align-items: center;
`;
export const eventCardFlip = css`
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 2px;
  perspective: 800px;
  animation: cardFlipIn var(--flip-duration, 1800ms) cubic-bezier(0.22, 0.61, 0.36, 1) both;
`;
export const eventCardLabel = css`
  font-size: 11px;
  font-weight: bold;
  color: #b78bff;
  background: rgba(155, 89, 182, 0.2);
  padding: 1px 8px;
  border-radius: 8px;
  border: 1px solid rgba(155, 89, 182, 0.4);
`;
export const eventCardPlayer = css`
  font-size: 12px;
  font-weight: bold;
  color: #6fc3ff;
  background: rgba(52, 152, 219, 0.18);
  padding: 1px 10px;
  border-radius: 8px;
  border: 1px solid rgba(52, 152, 219, 0.4);
`;
// ─── 粘性展示卡(火攻等「展示手牌」):顶部中央常驻,翻入后停住不淡出 ───
// 与中央事件横幅(eventCardLayer)分层:互不遮挡——事件照常播放,展示常驻可看。
// 消失时机由 React 卸载驱动(玩家操作/新展示),不是 CSS 定时。
export const revealCardLayer = css`
  position: absolute;
  top: 8px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 30;
  display: flex;
  justify-content: center;
  pointer-events: none;
`;
// ─── 队列积压指示(useEventPlayback 待播 >1 条) ───
// 顶部中央小胶囊:「+N 排队中」+ ⏭ 一键清空按钮(走 reset 对齐最新事件)。
// 容器保持 pointer-events:none 不挡游戏交互,仅按钮开启命中。
// 配色沿用 slashCountBadge 的橙色小徽章模式。
export const eventBacklogLayer = css`
  position: absolute;
  top: 8px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 31;
  display: flex;
  align-items: center;
  gap: 4px;
  pointer-events: none;
`;
// 粘性展示卡在场时下移避让:revealCardLayer 占据 top:8 起约 185px(标签+卡体 160px)
export const eventBacklogBelowReveal = css`
  top: 196px;
`;
export const eventBacklogBadge = css`
  padding: 1px 8px;
  border-radius: 10px;
  border: 1px solid rgba(230, 126, 34, 0.6);
  background: rgba(0, 0, 0, 0.55);
  color: #f5b041;
  font-size: 12px;
  font-weight: bold;
  white-space: nowrap;
`;
export const eventBacklogSkipBtn = css`
  pointer-events: auto;
  padding: 1px 7px;
  border-radius: 10px;
  border: 1px solid rgba(230, 126, 34, 0.6);
  background: rgba(0, 0, 0, 0.55);
  color: #f5b041;
  font-size: 12px;
  line-height: 1.4;
  cursor: pointer;
  white-space: nowrap;
  &:hover {
    background: rgba(230, 126, 34, 0.35);
  }
`;
export const revealCard = css`
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 2px;
  perspective: 800px;
  animation: revealCardIn var(--flip-duration, 700ms) cubic-bezier(0.22, 0.61, 0.36, 1) both;
`;
export const eventCardBody = css`
  position: relative;
  box-sizing: border-box;
  min-width: 90px;
  width: 120px;
  height: 160px;
  padding: 0;
  border-radius: 8px;
  background: ${darkBlueCardFace};
  border: 2px solid #c9a227;
  box-shadow: 0 4px 20px rgba(201, 162, 39, 0.4);
  text-align: center;
  transform-style: preserve-3d;
  overflow: hidden;
`;
// 翻牌动效卡牌插画作背景:失败隐藏,保留文字回退
export const eventCardArt = css`
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
  object-position: center top;
  z-index: 0;
`;
// 文字内容层:底部渐变蒙版(与手牌文字层共用结构,tokens.bottomFadeGradient 生成)
export const eventCardMeta = css`
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  z-index: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: 16px 12px 8px;
  background: ${eventCardMetaFade};
`;
export const eventCardName = css`
  font-size: 16px;
  font-weight: bold;
  line-height: 1.3;
  color: var(--suit-color, #ccc);
`;
export const eventCardSuit = css`
  font-size: 13px;
  font-weight: bold;
  margin-top: 2px;
  color: var(--suit-color, #ccc);
`;
// ─── 判定组合:待判定牌(延时锦囊)+判定结果并排 ───
// 判定区的延时锦囊为明牌(不翻转),判定结果走 eventCardFlip 翻牌动画。
// 待判定牌走轻量淡入(cardJudgePendingIn),与判定结果翻牌同步出现/消失。
export const judgeGroup = css`
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 14px;
  perspective: 800px;
`;
export const judgePendingWrap = css`
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
  animation: cardJudgePendingIn var(--flip-duration, 1800ms) ease-out both;
`;
export const judgePendingBody = css`
  position: relative;
  box-sizing: border-box;
  width: 80px;
  height: 120px;
  border-radius: 8px;
  background: ${darkBlueCardFace};
  border: 2px solid #b78bff;
  box-shadow: 0 2px 12px rgba(155, 89, 182, 0.4);
  overflow: hidden;
`;
export const judgeConnector = css`
  font-size: 13px;
  font-weight: bold;
  color: #c9a227;
  text-shadow: 0 1px 4px rgba(0, 0, 0, 0.8);
  white-space: nowrap;
`;
export const cancelBtn = css`
  border: 1px solid #555;
  border-radius: 4px;
  padding: 2px 8px;
  cursor: pointer;
  background: transparent;
  color: #aaa;
  font-size: 11px;
`;
export const handList = css`
  display: flex;
  justify-content: center;
  align-items: flex-end;
  gap: 0;
  margin-bottom: 8px;
  min-height: 142px;
  padding: 8px 0 0;

  /* 紧凑档(手机横屏,画布设计高 400) */
  [data-tier='phone'] & {
    min-height: 92px;
    padding: 0;
    margin-bottom: 0;
  }
`;
export const handCard = css`
  position: relative;
  box-sizing: border-box;
  border: 2px solid rgba(126, 104, 66, 0.85);
  border-radius: 9px;
  padding: 0;
  cursor: pointer;
  background: ${darkBrownCardFace};
  min-width: 92px;
  width: 92px;
  /* 固定高度:文字层绝对定位,不再被插画撑高 */
  height: 134px;
  text-align: center;
  transition: all 0.2s;
  transform: rotate(var(--fan-angle, 0deg));
  transform-origin: bottom center;
  z-index: var(--card-z, 0);
  box-shadow:
    -1px 2px 6px rgba(0, 0, 0, 0.35),
    inset 0 1px 0 rgba(255, 232, 170, 0.07);
  /* 重叠步距:容器放得下时相邻牌露 74px(−18px);牌多放不下时按剩余宽度均分,最多压到露 22px。
     百分比相对 handList 的内容宽(HandCard 须是其直接 flex 子项);--hand-n = 手牌张数(HandArea 写入);
     张数为 1 时除零使整条声明失效,外边距回落为 0 */
  margin-left: max(
    -70px,
    min(-18px, calc((100% - 92px) / (var(--hand-n, 2) - 1) - 92px))
  );
  overflow: hidden;

  &:first-of-type {
    margin-left: 0;
  }
  &:hover {
    z-index: 100 !important;
    margin-bottom: 8px;
    box-shadow:
      0 6px 18px rgba(0, 0, 0, 0.55),
      0 0 14px rgba(217, 180, 92, 0.25);
    border-color: #d9b45c;
  }

  /* 紧凑档(手机横屏,画布设计高 400) */
  [data-tier='phone'] & {
    width: 62px;
    min-width: 62px;
    height: 90px;
    margin-left: max(
      -44px,
      min(-22px, calc((100% - 62px) / (var(--hand-n, 2) - 1) - 62px))
    );
    /* 扇形倾角减半:窄屏上两端牌旋转后的命中区更贴牌面 */
    transform: rotate(calc(var(--fan-angle, 0deg) * 0.4));
  }
`;
// 手牌牌面插画作背景:绝对定位填满卡牌,失败隐藏保留文字回退
export const handCardArt = css`
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
  object-position: center top;
  z-index: 0;
`;
// 手牌文字层:底部渐变蒙版覆盖,不撑高卡牌(与翻牌卡文字层共用结构,tokens.bottomFadeGradient 生成)
export const handCardMeta = css`
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  z-index: 1;
  display: flex;
  flex-direction: column;
  gap: 1px;
  padding: 14px 4px 6px;
  background: ${handCardMetaFade};
`;
export const handCardSelected = css`
  border: 2px solid #3498db;
  background: rgba(52, 152, 219, 0.18);
  margin-bottom: 8px;
  box-shadow: 0 4px 12px rgba(52, 152, 219, 0.3);
`;
export const handCardDisabled = css`
  opacity: 0.4;
  cursor: default;
`;
// 弃牌窗口超时兜底预览:最后几秒高亮「若不改选将被自动弃置」的牌(橙色虚线警示),
// 与紫色「可点选弃置」区分:紫=现在可以点,橙=不动手就会被弃。
export const handCardTimeoutFallback = css`
  border: 2px dashed #e67e22;
  box-shadow: 0 0 10px rgba(230, 126, 34, 0.55);
  animation: fallbackBlink 1s ease-in-out infinite;
  @keyframes fallbackBlink {
    0%,
    100% {
      box-shadow: 0 0 4px rgba(230, 126, 34, 0.3);
    }
    50% {
      box-shadow: 0 0 14px rgba(230, 126, 34, 0.7);
    }
  }
`;
export const handCardRespondable = css`
  border: 2px solid #ffd700;
  box-shadow: 0 0 10px rgba(255, 215, 0, 0.4);
  background: rgba(255, 215, 0, 0.08);
`;
// 弃牌阶段:整手牌可选(canDiscardClick)。紫色呼吸光引导——弃牌是义务,
// 玩家常忽略提示框文案,手牌本身必须传达「这些牌现在可以点」。
export const handCardDiscardable = css`
  border-color: #a86fd6;
  box-shadow: 0 0 8px rgba(168, 111, 214, 0.35);
  animation: discardPulse 1.8s ease-in-out infinite;
  & > :first-child {
    filter: brightness(1.12);
  }
  @keyframes discardPulse {
    0%,
    100% {
      box-shadow: 0 0 5px rgba(168, 111, 214, 0.25);
    }
    50% {
      box-shadow: 0 0 14px rgba(168, 111, 214, 0.55);
    }
  }
`;
// 出牌阶段:有主动 use 入口的牌轻量提亮,与置灰牌形成「能出/不能出」对比
export const handCardPlayable = css`
  border-color: #93a3ae;
  box-shadow: -1px 2px 6px rgba(0, 0, 0, 0.3), 0 0 5px rgba(255, 255, 255, 0.1);
`;
// useCard 类回应:已选中牌(待点「打出」出牌)绿色加粗高亮,区别于金色「可回应」
// (色系 tokens.greenSelectedColors,与装备已选/分配选中同源;光晕/背景挡位最强)
export const handCardRespondSelected = css`
  border: 3px solid ${greenSelectedColors.border};
  box-shadow: 0 0 14px rgba(${greenSelectedColors.rgb}, 0.6);
  background: rgba(${greenSelectedColors.rgb}, 0.22);
  margin-bottom: 8px;
`;
// 转化模式:匹配卡牌用金色高亮表示可作为“转化后的牌”点选(色系 tokens.goldCandidateColors)
export const handCardTransform = css`
  border: 2px solid ${goldCandidateColors.border};
  box-shadow: 0 0 10px rgba(${goldCandidateColors.rgb}, 0.5);
  background: rgba(${goldCandidateColors.rgb}, 0.08);
  cursor: pointer;
  &:hover {
    background: rgba(${goldCandidateColors.rgb}, 0.18);
  }
`;
// 转化模式:不匹配卡牌变灰、不可点
export const handCardTransformDisabled = css`
  opacity: 0.3;
  cursor: not-allowed;
`;
// distribute(仁德/制衡/遗计):候选可分配牌金色高亮
// (与装备 equipDistCandidate 同色系 tokens.goldCandidateColors,仅边框声明/hover 挡位随卡型)
export const handCardDistributeCandidate = css`
  border: 2px solid ${goldCandidateColors.border};
  box-shadow: 0 0 10px ${goldCandidateColors.glow};
  cursor: pointer;
  &:hover {
    background: rgba(${goldCandidateColors.rgb}, 0.15);
  }
`;
// distribute:已选中牌(待分配/待提交)绿色加粗边框(色系 tokens.greenSelectedColors)
export const handCardDistributeSelected = css`
  border: 2px solid ${greenSelectedColors.border};
  box-shadow: 0 0 12px rgba(${greenSelectedColors.rgb}, 0.5);
  background: rgba(${greenSelectedColors.rgb}, 0.15);
  margin-bottom: 8px;
`;
// distribute:已分配给目标(allocate 模式)半透明、不可再点
export const handCardDistributeAllocated = css`
  opacity: 0.4;
  cursor: default;
  border-color: #888;
`;
export const discardCardSelected = css`
  opacity: 0.5;
  border: 2px solid #e74c3c;
  border-radius: 6px;
  background: rgba(231, 76, 60, 0.18);
`;
export const cardName = css`
  font-weight: bold;
  font-size: 16px;
  letter-spacing: 1px;
  color: var(--suit-color, #ccc);
`;
export const cardSuit = css`
  font-size: 13px;
  color: var(--suit-color, #ccc);
`;
export const cardOrigin = css`
  font-size: 10px;
  opacity: 0.7;
  font-style: italic;
  color: var(--suit-color, #ccc);
`;
export const emptyHand = css`
  color: #555;
  font-size: 13px;
  padding: 12px;
`;

// ─── distribute 外部候选区(牌堆顶/目标牌等不在手牌区的候选)───
// 触发场景:观星/界观星/界恂恂/界称象(牌堆顶牌)、界破军/界镇军(目标的牌)。
// 这些牌不在操作者手牌/装备区,手牌区的 distribute 候选高亮逻辑无法覆盖,
// 故单独渲染为独立候选排。牌内容通过 view.cardMap 查得。
export const distExternalWrap = css`
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
  margin: 4px 0 4px;
  padding: 6px 8px;
  border: 1px dashed rgba(${goldCandidateColors.rgb}, 0.3);
  border-radius: 6px;
  background: rgba(${goldCandidateColors.rgb}, 0.04);
`;
export const distExternalLabel = css`
  color: ${goldCandidateColors.border};
  font-size: 12px;
  font-weight: bold;
  letter-spacing: 0.5px;
`;
export const distExternalList = css`
  display: flex;
  justify-content: center;
  align-items: flex-end;
  gap: 4px;
  min-height: 80px;
`;
// 外部候选卡片:基于 handCard 样式,但去掉扇形旋转和负 margin(独立横排)
export const distExternalCard = css`
  border: 2px solid #555;
  border-radius: 8px;
  padding: 6px 10px;
  cursor: pointer;
  background: ${darkBrownCardFace};
  min-width: 64px;
  width: 72px;
  text-align: center;
  transition: all 0.2s;
  &:hover {
    border-color: #888;
    transform: translateY(-2px);
  }
`;

// ─── 键盘焦点 / 触控拖拽(追加)───
// 焦点环只在 :focus-visible 出现:鼠标点击/指针按下聚焦不残留(键盘 Tab 进入才显示);
// 颜色取 theme.ts colors。touch-action 只声明在牌面本身:横向移动交给 Pointer Events
// 拖拽重排,竖向仍可由浏览器接管滚动/触发 pointercancel——不把整页滚动封死。
export const handCardInteractive = css`
  touch-action: pan-y;
  &:focus-visible {
    outline: 2px solid ${colors.accent.gold};
    outline-offset: 2px;
  }
`;

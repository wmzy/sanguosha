// src/client/components/IdentityRevealOverlay.tsx
// 身份揭示遮罩:开局亮明身份(主公金/忠臣蓝/反贼红/内奸紫),翻牌动画 + 确认按钮。
// 从 GameView.tsx 抽出,组件自包含样式,纯 props 控制。

import { css } from '@linaria/core';
import { colors } from '../theme';
import { IDENTITY_COLORS } from './gameViewConstants';

interface IdentityRevealOverlayProps {
  /** 当前 viewer 的身份(主公/忠臣/反贼/内奸) */
  identity: string;
  /** 玩家点击确认后的回调(隐藏遮罩 + 写 sessionStorage 由调用方决定) */
  onConfirm: () => void;
}

/**
 * 身份揭示遮罩。开局时弹出一张身份牌,玩家点击「确认」或遮罩背景任意处后消失。
 * - 点击背景/卡片(冒泡)即确认,避免用户找不到按钮被卡住;
 * - zIndex 高于选将遮罩(10110 vs 10100):两者同时出现时身份揭示绘制在上,
 *   玩家点「确认」后才露出下方选将界面;仍低于 tooltip(99999);
 * - 翻牌 + 渐入动画在 animations.css 中定义(`identityCardFlip`/`overlayFadeIn`)。
 */
export function IdentityRevealOverlay({ identity, onConfirm }: IdentityRevealOverlayProps) {
  const color = IDENTITY_COLORS[identity] || '#888';
  return (
    <div className={overlayRoot} onClick={onConfirm}>
      <div className={identityCard} style={{ '--identity-color': color } as React.CSSProperties}>
        <div className={identityLabel}>你的身份</div>
        <div className={identityName}>{identity}</div>
      </div>
      <button
        className={confirmBtn}
        onClick={(e) => {
          // 阻止冒泡到遮罩根节点,避免 onConfirm 被触发两次
          e.stopPropagation();
          onConfirm();
        }}
      >
        确认
      </button>
    </div>
  );
}

/* ── 样式定义 ── */

/** 全屏遮罩根节点:固定定位 + 黑色半透明 + 渐入动画 */
const overlayRoot = css`
  position: fixed;
  inset: 0;
  /* 10110:高于选将遮罩(10100),低于 tooltip(99999)。
     开局两者可能同时渲染,若同值则后渲染的选将遮罩盖住身份揭示(不可点)。 */
  z-index: 10110;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  background: rgba(0, 0, 0, 0.85);
  backdrop-filter: blur(4px);
  cursor: pointer;
  animation: overlayFadeIn 0.5s ease-out both;
`;

/** 身份卡片:200×280,圆角12,翻牌动画,背景色由 CSS 变量控制 */
const identityCard = css`
  width: 200px;
  height: 280px;
  border-radius: 12px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 16px;
  background: var(--identity-color);
  color: #fff;
  box-shadow: 0 0 40px rgba(0, 0, 0, 0.5);
  animation: identityCardFlip 1s cubic-bezier(0.23, 1, 0.32, 1) both;
  transform-style: preserve-3d;


  /* 紧凑档(手机横屏,画布设计高 400) */
  [data-tier='phone'] & {
    width: 150px;
    height: 190px;
    gap: 8px;
    border-radius: 8px;
  }
`;

/** 「你的身份」小标签 */
const identityLabel = css`
  font-size: 14px;
  opacity: 0.8;
  letter-spacing: 2px;


  /* 紧凑档(手机横屏,画布设计高 400) */
  [data-tier='phone'] & {
    font-size: 12px;
  }
`;

/** 身份名称(大号加粗 + 文字阴影) */
const identityName = css`
  font-size: 36px;
  font-weight: bold;
  text-shadow: 0 2px 8px rgba(0, 0, 0, 0.3);


  /* 紧凑档(手机横屏,画布设计高 400) */
  [data-tier='phone'] & {
    font-size: 26px;
  }
`;

/** 确认按钮:金色主题(高对比深色文字)+ hover 提亮 */
const confirmBtn = css`
  margin-top: 32px;
  padding: 10px 48px;
  font-size: 16px;
  font-weight: bold;
  color: ${colors.bg.page};
  background: ${colors.accent.gold};
  border: 1px solid rgba(0, 0, 0, 0.25);
  border-radius: 8px;
  cursor: pointer;
  box-shadow: 0 2px 12px rgba(241, 196, 15, 0.35);
  transition: filter 0.2s;

  &:hover {
    filter: brightness(1.12);
  }


  /* 紧凑档(手机横屏,画布设计高 400) */
  [data-tier='phone'] & {
    margin-top: 12px;
    padding: 8px 36px;
    font-size: 14px;
  }
`;

// src/client/components/NarrowScreenHint.tsx
// 小屏适配提示(全局,常驻 App):
//   1. 触屏手机竖屏 → 全屏「请横屏游玩」遮罩。游戏画布按 1280–2240 × 900 的设计尺寸整体等比
//      缩放(GameViewScaler),竖屏手机上按宽度缩到约 0.3 倍,牌面与文字都无法辨认且容易误触;
//      遮罩挡住对局画面,只留一个次要的「仍然继续」入口。横屏是手机端唯一有意义的方向。
//   2. 窄窗口(桌面浏览器拖窄 / 分屏,≤900px 且非触屏)→ 顶部不阻断的提示条「建议桌面浏览器游玩」。
//   宽屏零影响:matchMedia 驱动条件渲染,条件不满足时完全不挂载(非 CSS 隐藏)。
import { useEffect, useState } from 'react';
import { css } from '@linaria/core';
import { btnStyle, colors } from '../theme';

/** 触屏手机竖屏:粗指针 + 竖屏 + 短边 ≤600px(平板竖屏 768px 宽不拦,画布缩到约 0.6 倍仍可读) */
const PORTRAIT_PHONE_QUERY =
  '(pointer: coarse) and (orientation: portrait) and (max-width: 600px)';
/** 窄窗口提示条:视口宽度 ≤900px 的非触屏环境(手机 / 平板由缩放与横屏引导承担,不再提示换设备)。
 *  原 gameViewStyles 的 @media 断点已随缩放容器改造移除,此值不与任何样式断点对齐,仅作提示条件。 */
const NARROW_QUERY = '(max-width: 900px) and (pointer: fine)';

/** 当前是否匹配媒体查询;matchMedia 不存在(jsdom / 旧环境)或抛异常一律视为不匹配。 */
function matchesNow(query: string): boolean {
  try {
    return typeof window.matchMedia === 'function' && window.matchMedia(query).matches;
  } catch {
    return false;
  }
}

/** 媒体查询订阅(横竖屏切换 / 窗口拖拽实时响应)。初始值按当前视口求值,避免首帧闪烁。 */
function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() => matchesNow(query));
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const mql = window.matchMedia(query);
    const onChange = (e: MediaQueryListEvent) => setMatches(e.matches);
    mql.addEventListener('change', onChange);
    return () => mql.removeEventListener('change', onChange);
  }, [query]);
  return matches;
}

const bar = css`
  position: fixed;
  top: 0;
  left: 0;
  right: 0;
  z-index: 9500; /* 高于常规游戏 UI(header 1000 / 聊天 9000),低于全屏遮罩(9998+) */
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 6px 44px;
  background: rgba(13, 18, 32, 0.92);
  border-bottom: 1px solid ${colors.accent.amber};
  color: ${colors.text.secondary};
  font-size: 13px;
  font-family: 'Noto Sans SC', 'PingFang SC', sans-serif;
  pointer-events: none; /* 提示条本体不拦截点击,交互穿透到下方页面 */
`;

const closeBtn = css`
  position: absolute;
  right: 8px;
  top: 50%;
  transform: translateY(-50%);
  pointer-events: auto; /* 仅关闭按钮可点 */
  border: none;
  background: transparent;
  color: ${colors.text.muted};
  font-size: 16px;
  line-height: 1;
  padding: 4px 8px;
  cursor: pointer;

  &:hover {
    color: ${colors.text.primary};
  }
`;

/* 横屏引导遮罩:高于游戏内遮罩(10110)与错误提示(10200),低于应用内确认对话框(10300) */
const rotateOverlay = css`
  position: fixed;
  inset: 0;
  z-index: 10250;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 14px;
  padding: 24px;
  text-align: center;
  background: rgba(13, 18, 32, 0.97);
  color: ${colors.text.primary};
  font-family: 'Noto Sans SC', 'PingFang SC', sans-serif;
`;

const rotateIcon = css`
  font-size: 72px;
  line-height: 1;
  transform: rotate(90deg); /* 手机图标横过来:提示旋转方向 */
`;

const rotateTitle = css`
  margin: 0;
  font-size: 24px;
  font-weight: bold;
  letter-spacing: 2px;
`;

const rotateDesc = css`
  margin: 0;
  max-width: 300px;
  font-size: 14px;
  line-height: 1.7;
  color: ${colors.text.secondary};
`;

export function NarrowScreenHint() {
  const portraitPhone = useMediaQuery(PORTRAIT_PHONE_QUERY);
  const narrow = useMediaQuery(NARROW_QUERY);
  /** 竖屏遮罩被「仍然继续」关掉:本次竖屏期间不再出现;转回横屏后复位,下次竖屏重新提示 */
  const [dismissedRotate, setDismissedRotate] = useState(false);
  /** 窄窗口提示条关闭后本次会话不再出现(组件常驻 App 不随路由卸载,会话级 state,不持久化) */
  const [dismissedBar, setDismissedBar] = useState(false);

  useEffect(() => {
    if (!portraitPhone) setDismissedRotate(false);
  }, [portraitPhone]);

  if (portraitPhone && !dismissedRotate) {
    return (
      <div className={rotateOverlay} role="dialog" aria-modal="true" aria-labelledby="rotate-hint-title">
        <div className={rotateIcon} aria-hidden>
          📱
        </div>
        <h2 id="rotate-hint-title" className={rotateTitle}>
          请横屏游玩
        </h2>
        <p className={rotateDesc}>
          竖屏下牌面和文字会缩得太小。把手机横过来,就能看到完整的对局画面。
        </p>
        <button
          type="button"
          className={btnStyle}
          style={{ '--btn-bg': colors.bg.input } as React.CSSProperties}
          autoFocus
          onClick={() => setDismissedRotate(true)}
        >
          仍然继续
        </button>
      </div>
    );
  }

  // 关闭后本次会话内不再显示:dismissed 优先于后续的窄屏变化。
  if (!narrow || dismissedBar) return null;
  return (
    <div className={bar} role="status">
      当前窗口较窄,建议桌面浏览器游玩
      <button
        type="button"
        className={closeBtn}
        aria-label="关闭提示"
        onClick={() => setDismissedBar(true)}
      >
        ×
      </button>
    </div>
  );
}

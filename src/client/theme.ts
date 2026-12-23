import { css } from '@linaria/core';

export const colors = {
  bg: {
    page: '#1a1a2e',
    panel: '#2c3e50',
    input: '#34495e',
    nav: '#16213e',
    playerSelf: '#2c3e50',
    playerOther: '#1a252f',
  },
  text: {
    primary: '#eee',
    secondary: '#bdc3c7',
    muted: '#95a5a6',
    dim: '#7f8c8d',
    input: '#ecf0f1',
  },
  accent: {
    red: '#e74c3c',
    darkRed: '#c0392b',
    green: '#2ecc71',
    greenDark: '#27ae60',
    blue: '#3498db',
    orange: '#e67e22',
    amber: '#f39c12',
    gold: '#f1c40f',
    purple: '#8e44ad',
    purpleLight: '#9b59b6',
  },
  card: {
    playable: '#2c3e50',
    selected: '#34495e',
    discardSelected: '#4a235a',
    borderPlayable: '#555',
    borderSelected: '#e74c3c',
    borderDiscard: '#8e44ad',
    borderDefault: '#333',
  },
  disabled: '#555',
  white: 'white',
  overlay: 'rgba(0,0,0,0.8)',
} as const;

// ─── 全局重置:body 默认 margin 和背景色 ───
export const globalReset = css`
  :global(body) {
    margin: 0;
    background-color: ${colors.bg.page};
  }
`;

// ─── 页面/按钮/输入/提示通用样式(原 theme.ts styles 工厂,迁至 linaria css) ───
// 动态值(padding/背景色等)通过 CSS 自定义属性传入,使用时:
//   className={btnStyle} style={{ '--btn-bg': colors.accent.green } as React.CSSProperties}

/** 页面容器。padding 由 --page-padding 控制(默认 20px)。 */
export const pageStyle = css`
  padding: var(--page-padding, 20px);
  background-color: #1a1a2e;
  min-height: 100vh;
  color: #eee;
`;

/** 通用按钮。bg/padding/fontSize/cursor 由 CSS 变量控制。 */
export const btnStyle = css`
  padding: var(--btn-padding, 8px 24px);
  background-color: var(--btn-bg, #555);
  color: #fff;
  border: none;
  border-radius: 6px;
  cursor: var(--btn-cursor, pointer);
  font-size: var(--btn-font-size, 14px);
  font-weight: bold;
`;

/** 通用输入框(无参数,纯静态)。 */
export const inputStyle = css`
  width: 100%;
  padding: 10px 12px;
  background-color: #34495e;
  border: none;
  border-radius: 6px;
  color: #fff;
  font-size: 14px;
`;

// ─── 错误提示 toast ───
// 锚点(单条与堆叠容器共用):视口右侧、距底 32vh。依据 GameView 布局:画面是等比缩放
// 画布(设计高 900px),底部手牌/装备/大卡栏高 200px 设计高 + padding ≈ 24vh(常规宽高比
// 下 scale=H/900),询问面板与动作栏贴在底栏上方中轴(宽 ≤560px);右侧日志/聊天栏
// (设计宽 250px)所在竖列只有信息内容没有操作目标。因此距底 32vh 以上的右侧区域既不压
// 手牌/询问面板/动作栏,又贴近底部操作区,只可能盖住日志/聊天中段。
// z-index 10200:高于选将/结算遮罩(10100)与身份揭示(10110),低于应用内模态确认框(10300)。
const errorToastAnchor = css`
  position: fixed;
  right: 12px;
  bottom: 32vh;
  z-index: 10200;
`;
const errorToastLook = css`
  max-width: min(300px, 19.5vw);
  padding: 12px 18px;
  border-radius: 8px;
  background-color: #e74c3c;
  color: #fff;
  font-size: 14px;
  line-height: 1.5;
  text-align: left;
  box-shadow: 0 4px 14px rgba(0, 0, 0, 0.35);
`;
/** 单条错误提示 toast(固定定位;堆叠容器内的条目改用 errorToastStackItemStyle)。 */
export const errorToastStyle = `${errorToastAnchor} ${errorToastLook}`;
/** 多条错误的堆叠容器:与单条同锚点,自下而上纵向堆叠(新条目在最下)。 */
const errorToastStackLayout = css`
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 8px;
`;
export const errorToastStackStyle = `${errorToastAnchor} ${errorToastStackLayout}`;
/** 堆叠容器内的单条:固定定位交给容器,自身只保留外观。 */
const errorToastStackItem = css`
  position: static;
`;
export const errorToastStackItemStyle = `${errorToastLook} ${errorToastStackItem}`;

// ─── 视觉升级 token:深色卡牌质感(只增不删,纯 CSS 离线可用) ───

/** 金色主强调色系(accent.gold 的深浅/透明变体) */
export const goldColors = {
  light: '#ffe9a0',
  base: colors.accent.gold,
  soft: '#d4a017',
  deep: '#9a7208',
  faint: 'rgba(241, 196, 15, 0.12)',
  border: 'rgba(241, 196, 15, 0.32)',
} as const;

/** 阴影层级 token */
export const shadows = {
  panel: '0 8px 24px rgba(0, 0, 0, 0.35)',
  raise: '0 14px 36px rgba(0, 0, 0, 0.5)',
  glow: '0 0 18px rgba(241, 196, 15, 0.18)',
} as const;

/**
 * 页面背景:深蓝黑径向渐变层次。
 * 只含 background-image(不含 background-color),可与任意底色组合;
 * 需要深底时由使用方自行设置 background-color(如 #0d1220)。
 */
export const pageBgStyle = css`
  background-image:
    radial-gradient(1100px 620px at 50% -12%, rgba(58, 74, 120, 0.38), transparent 62%),
    radial-gradient(900px 520px at 86% 112%, rgba(122, 92, 40, 0.16), transparent 66%),
    radial-gradient(720px 420px at 6% 92%, rgba(40, 60, 100, 0.24), transparent 62%);
  background-attachment: fixed;
  background-repeat: no-repeat;
`;

/** 玻璃质感面板:半透明背景 + 模糊 + 1px 亮边框(圆角/内边距由使用方控制) */
export const glassPanelStyle = css`
  background-color: rgba(28, 36, 58, 0.55);
  backdrop-filter: blur(10px);
  -webkit-backdrop-filter: blur(10px);
  border: 1px solid rgba(241, 196, 15, 0.16);
  border-radius: 14px;
  box-shadow: ${shadows.panel};
`;

/** 暗色卡片面板:大厅/调试大厅列表卡片共用(渐变底 + 金边 + 双层阴影)。
 *  宽度差异(最小宽度)由使用方自己的类叠加。 */
export const panelCard = css`
  background: linear-gradient(rgba(22, 20, 30, 0.85), rgba(14, 13, 20, 0.88));
  border: 1px solid rgba(196, 162, 84, 0.28);
  border-radius: 12px;
  padding: 30px;
  max-width: 400px;
  box-shadow:
    0 6px 20px rgba(0, 0, 0, 0.4),
    inset 0 1px 0 rgba(255, 232, 170, 0.05);
`;

/** 页面主标题装饰:底部金色渐隐下边线(宽度固定 140px,不随标题拉伸) */
export const goldHeadingStyle = css`
  padding-bottom: 10px;
  background-image: linear-gradient(90deg, ${goldColors.soft}, rgba(241, 196, 15, 0));
  background-size: 140px 2px;
  background-position: 0 100%;
  background-repeat: no-repeat;
`;

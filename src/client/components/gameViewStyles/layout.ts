// 页面级布局样式:页面骨架 + Header + 主内容(战场区+右侧边栏) + 底部手牌区。
// 动画 keyframes 见 src/client/animations.css(由 main.tsx 全局引入)。
//
// 参照官方三国杀界面布局:
//   ┌─────────────────────────────────────────────────┐
//   │ topbar (固定高度,极简)                          │
//   ├──────────────────────────────────┬──────────────┤
//   │                                  │ 右侧边栏     │
//   │       battle-field (flex 1)      │ (固定宽250px)│
//   │   ┌─座位环绕中央─┐                │  日志+聊天   │
//   │   │  处理区/牌堆  │                │  tabs       │
//   │   └──────────────┘                │              │
//   │   [prompt 浮在战场底部]            │              │
//   ├──────────────────────────────────┴──────────────┤
//   │ bottombar (固定高度 160px):装备 | 手牌 | 我方武将 │
//   └─────────────────────────────────────────────────┘

import { css } from '@linaria/core';
import { colors } from '../../theme';
import { ghostPill } from '../pillStyles';
import { cornerBracket } from './tokens';

/* 战场区四角金色 L 装裱线:低透明度(颜色经 --orn 变量注入,运行时解析) */
const battleFieldCornerBracket = cornerBracket('var(--orn)', '0', '30px', '1px');

// ─── 页面骨架 ───
export const pageRoot = css`
  font-family: 'Noto Sans SC', 'PingFang SC', sans-serif;
  background-color: ${colors.bg.page};
  color: ${colors.text.primary};
  /* 撑满 GameViewScaler 画布(900px 设计高),不再直接用视口单位 */
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  /* 武将卡统一高度:大卡(PlayerCardLarge)在底栏 align-self:stretch,
     其渲染高度 = bottomLayout 内容高度(content-box)。座位卡(PlayerSeatView)
     与之共用此值,保证两者像素级一致。宽高比 15:19 由各处 aspect-ratio 推导宽度。 */
  --hero-card-h: 200px;

  /* 紧凑档(手机横屏,画布设计高 400) */
  [data-tier='phone'] & {
    --hero-card-h: 104px;
  }
`;

// ─── Header(顶部栏,固定高度) ───
export const headerBar = css`
  display: flex;
  justify-content: space-between;
  align-items: center;
  flex: 0 0 auto;
  padding: 6px 12px;
  background: linear-gradient(rgba(10, 10, 18, 0.72), rgba(6, 6, 12, 0.66));
  border-bottom: 1px solid rgba(196, 162, 84, 0.3);
  box-shadow: 0 1px 0 rgba(255, 232, 170, 0.04);

  /* 紧凑档(手机横屏,画布设计高 400) */
  [data-tier='phone'] & {
    padding: 2px 6px;
  }
`;
/* ── 顶栏按钮体系:统一幽灵药丸(ghost pill,基类与色相变体见 components/pillStyles) ──
   形状/字号/高度一致,仅以色相区分语义:中性(退出/查看)/蓝(视角)/绿(自动切换/快照)。 */
const headerPillSize = css`
  padding: 3px 12px;
  font-size: 12px;

  /* 紧凑档(手机横屏,画布设计高 400) */
  [data-tier='phone'] & {
    padding: 1px 8px;
    font-size: 11px;
  }
`;
export const backBtn = `${ghostPill} ${headerPillSize}`;
export const headerCenter = css`
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: 13px;

  /* 紧凑档(手机横屏,画布设计高 400) */
  [data-tier='phone'] & {
    gap: 6px;
    flex: 1 1 auto;
    min-width: 0;
  }
`;
export const roundBadge = css`
  background: rgba(20, 34, 62, 0.85);
  border: 1px solid rgba(90, 130, 190, 0.3);
  border-radius: 999px;
  padding: 2px 10px;
  font-size: 11px;
  color: #8fa8c8;

  /* 紧凑档(手机横屏,画布设计高 400) */
  [data-tier='phone'] & {
    padding: 1px 7px;
    font-size: 10px;
  }
`;
export const phaseBadge = css`
  background: linear-gradient(rgba(214, 118, 26, 0.9), rgba(180, 92, 16, 0.9));
  border-radius: 999px;
  padding: 2px 10px;
  font-size: 11px;
  color: #fff;
  font-weight: bold;
  box-shadow: inset 0 1px 0 rgba(255, 220, 160, 0.25);

  /* 紧凑档(手机横屏,画布设计高 400) */
  [data-tier='phone'] & {
    padding: 1px 7px;
    font-size: 10px;
  }
`;
export const currentPlayerText = css`
  color: #f0d78a;
  font-size: 12px;
  letter-spacing: 0.5px;

  /* 紧凑档(手机横屏,画布设计高 400) */
  [data-tier='phone'] & {
    flex: 0 1 auto;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: 11px;
  }
`;
export const headerRight = css`
  display: flex;
  gap: 6px;
  align-items: center;
`;
export const perspectiveBtn = css`
  border: 1px solid rgba(82, 150, 220, 0.55);
  border-radius: 999px;
  padding: 3px 12px;
  cursor: pointer;
  background: rgba(52, 120, 200, 0.12);
  color: #7db8e8;
  font-size: 12px;
  line-height: 1.5;
  transition: all 0.15s;
  &:hover {
    border-color: rgba(120, 180, 240, 0.8);
    background: rgba(52, 120, 200, 0.22);
  }

  /* 紧凑档(手机横屏,画布设计高 400) */
  [data-tier='phone'] & {
    padding: 1px 8px;
    font-size: 11px;
  }
`;
/** 「查看/跳转」类按钮:同 backBtn 尺寸,文字更暗(次要操作)。
 *  本地类声明在 pillStyles 之后,按样式表顺序覆盖基类的 #cfcabb。 */
const goToBtnDim = css`
  color: #b7b2a4;
`;
export const goToBtn = `${ghostPill} ${headerPillSize} ${goToBtnDim}`;

/** 顶部栏右侧工具组:资源包/音效等常驻游戏工具按钮(内嵌 headerBar 右上角) */
export const toolbarGroup = css`
  position: relative;
  display: flex;
  align-items: center;
  gap: 4px;
`;

/** 工具组内的图标按钮(📦 等),风格与 headerBar 其他按钮一致 */
const toolbarPillSize = css`
  padding: 3px 9px;
  font-size: 14px;
  line-height: 1;

  /* 紧凑档(手机横屏,画布设计高 400) */
  [data-tier='phone'] & {
    padding: 1px 7px;
    font-size: 13px;
  }
`;
export const toolbarBtn = `${ghostPill} ${toolbarPillSize}`;

/** 资源包管理下拉浮层(相对 toolbarGroup,从按钮下方弹出) */
export const packDropdown = css`
  position: absolute;
  top: calc(100% + 6px);
  right: 0;
  z-index: 1000;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.5);
`;

// ─── 主内容:左侧战场区 + 右侧边栏 ───
export const mainContent = css`
  flex: 1 1 auto;
  display: flex;
  flex-direction: row;
  min-height: 0;
  overflow: hidden;
`;

// 战场区:座位环绕中央(处理区/牌堆/弃牌堆 + CenterTable 操作区)
export const battleField = css`
  flex: 1 1 auto;
  position: relative;
  /* 桌面氛围:中央暖金顶光 + 边缘冷暗收拢(vignette),替代单层平光 */
  background:
    radial-gradient(ellipse 62% 55% at 50% 44%, rgba(112, 86, 44, 0.22), transparent 68%),
    radial-gradient(ellipse 90% 80% at 50% 50%, transparent 55%, rgba(4, 5, 12, 0.55) 100%);
  min-width: 0;
  overflow: hidden;

  /* 四角金色角饰:细 L 线,低透明度,给空旷四角以「装裱」感 */
  &::before {
    content: '';
    position: absolute;
    inset: 10px 14px;
    pointer-events: none;
    --orn: rgba(206, 172, 92, 0.22);
    background: ${battleFieldCornerBracket};
  }
`;

/** 中央牌堆/处理区 + 出牌历史条(须高于 ActionOverlay 9998,否则被盖住) */
export const centerTable = css`
  position: absolute;
  top: 48%;
  left: 50%;
  transform: translate(-50%, -50%);
  z-index: 10000;
  width: min(560px, 92%);
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  pointer-events: none;
  & > * {
    pointer-events: auto;
  }

  /* 紧凑档(手机横屏,画布设计高 400) */
  [data-tier='phone'] & {
    /* 上移到顶排头像位之下;宽度让开左右两侧的头像位(各 148px + 边距) */
    top: 66px;
    width: min(520px, calc(100% - 312px));
  }
`;

/** 左下角区域 HUD:牌堆/弃牌堆计数(官方 p0 弃牌区位置)。
 *  层级低于一切弹窗(选将 10100 / 结算 10100),不再与武将卡/弹窗争位。 */
export const zoneCornerHud = css`
  position: absolute;
  left: 12px;
  bottom: 10px;
  z-index: 6;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 4px;
  pointer-events: none;

  /* 紧凑档(手机横屏,画布设计高 400) */
  [data-tier='phone'] & {
    left: 4px;
    bottom: 4px;
    /* 牌堆 / 弃牌堆两枚药丸横排一行,让出左侧头像位下方的空间 */
    flex-direction: row;
    align-items: center;
    gap: 4px;
  }
`;

/** 牌桌中心装饰:低透明度同心圆纹样,营造「桌面」氛围并填补中央空旷感。
 *  纯装饰层:不拦截任何交互(pointer-events:none),z-index 低于 centerTable。
 *  层次(自上而下):中心微光 → 绸缎放射细纹 → 主金环 + 副细环。 */
export const battleFieldDecor = css`
  position: absolute;
  top: 48%;
  left: 50%;
  transform: translate(-50%, -50%);
  width: min(500px, 42%);
  aspect-ratio: 1;
  border-radius: 50%;
  background:
    radial-gradient(circle, rgba(241, 196, 15, 0.055) 0%, transparent 56%),
    repeating-conic-gradient(rgba(255, 228, 158, 0.014) 0deg 3deg, transparent 3deg 7.5deg),
    radial-gradient(circle, transparent 63.6%, rgba(241, 196, 15, 0.11) 64%, rgba(241, 196, 15, 0.11) 64.7%, transparent 65.1%),
    radial-gradient(circle, transparent 67.4%, rgba(241, 196, 15, 0.055) 67.8%, rgba(241, 196, 15, 0.055) 68.2%, transparent 68.6%);
  pointer-events: none;
  z-index: 0;
`;

/** CenterTable 内的牌堆/处理区信息(非绝对定位) */
export const centerZoneInfo = css`
  text-align: center;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
  max-width: 100%;
`;

/** 座位区底部操作坞:提示 / 倒计时 / 主按钮(贴 seatArcContainer 底边) */
export const seatBottomDock = css`
  position: absolute;
  left: 50%;
  bottom: 6px;
  transform: translateX(-50%);
  z-index: 6;
  width: min(560px, 92%);
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  pointer-events: none;
  & > * {
    pointer-events: auto;
  }

  /* 紧凑档(手机横屏,画布设计高 400) */
  [data-tier='phone'] & {
    bottom: 4px;
    width: min(560px, calc(100% - 312px));
    gap: 3px;
  }
`;

// 右侧边栏:固定宽 250px,承载日志+聊天(InfoDock 内嵌于此而非浮窗)
export const rightSidebar = css`
  flex: 0 0 250px;
  display: flex;
  flex-direction: column;
  background: rgba(0, 0, 0, 0.6);
  border-left: 1px solid #534629;
  min-height: 0;
  overflow: hidden;

  /* 紧凑档(手机横屏,画布设计高 400) */
  [data-tier='phone'] & {
    /* 日志/聊天改由顶栏按钮打开抽屉(见 phoneLogDrawer) */
    display: none;
  }
`;

// ─── 底部手牌区(固定高度):装备 | 手牌 | 我方武将 ───
export const bottomLayout = css`
  flex: 0 0 auto;
  /* content-box:height 即内容高度,= 大卡 stretch 高度(= --hero-card-h);padding 额外 */
  height: var(--hero-card-h);
  display: flex;
  align-items: stretch;
  gap: 10px;
  padding: 8px 12px 10px;
  border-top: 1px solid #534629;
  background: rgba(0, 0, 0, 0.5);
  position: relative;
  overflow: hidden;

  /* 紧凑档(手机横屏,画布设计高 400) */
  [data-tier='phone'] & {
    padding: 4px 6px;
    gap: 6px;
  }
`;
export const handColumn = css`
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
  justify-content: flex-end;
  height: 100%;

  /* 紧凑档(手机横屏,画布设计高 400) */
  [data-tier='phone'] & {
    gap: 2px;
  }
`;

/** 手牌区左侧阶段条(出牌/弃牌等) */
export const phaseStrip = css`
  display: inline-flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
`;
export const phaseStripBadge = css`
  background: #c0392b;
  color: #fff;
  font-size: 11px;
  font-weight: bold;
  padding: 3px 8px;
  border-radius: 2px 8px 8px 2px;
  letter-spacing: 1px;
  box-shadow: 0 1px 4px rgba(0, 0, 0, 0.35);

  /* 紧凑档(手机横屏,画布设计高 400) */
  [data-tier='phone'] & {
    font-size: 10px;
    padding: 1px 6px;
  }
`;

// ─── 快捷键说明(HotkeyHelp):顶栏 ⌨ 按钮的点按式说明面板 ───
/** 锚点:相对 ⌨ 按钮定位(面板右缘与按钮右缘对齐) */
export const hotkeyHelp = css`
  position: relative;
  display: inline-flex;
`;
export const hotkeyHelpPanel = css`
  position: absolute;
  top: calc(100% + 6px);
  right: 0;
  z-index: 1000;
  width: max-content;
  min-width: 260px;
  max-width: 340px;
  box-sizing: border-box;
  padding: 10px 12px;
  background: rgba(14, 13, 20, 0.96);
  border: 1px solid rgba(196, 162, 84, 0.45);
  border-radius: 8px;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.5);
  color: ${colors.text.primary};
  font-size: 12px;
  line-height: 1.6;
  text-align: left;
  cursor: default;
`;
export const hotkeyHelpSection = css`
  &:not(:first-child) {
    margin-top: 8px;
    padding-top: 8px;
    border-top: 1px solid rgba(196, 162, 84, 0.22);
  }
`;
export const hotkeyHelpSectionTitle = css`
  margin-bottom: 2px;
  color: ${colors.accent.gold};
  font-weight: bold;
`;
export const hotkeyHelpRow = css`
  display: flex;
  align-items: baseline;
  gap: 8px;
`;
export const hotkeyHelpKey = css`
  flex-shrink: 0;
  padding: 0 5px;
  border: 1px solid rgba(255, 255, 255, 0.18);
  border-radius: 4px;
  background: rgba(255, 255, 255, 0.08);
  color: ${colors.accent.gold};
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 11px;
  white-space: nowrap;
`;
export const hotkeyHelpFoot = css`
  margin-top: 8px;
  color: ${colors.text.muted};
  font-size: 11px;
  text-align: right;
`;

// ─── 紧凑档(手机横屏):对局日志抽屉 ───
// 桌面档的右侧边栏(日志 + 聊天)在手机横屏放不下:紧凑档隐藏边栏,由顶栏「📜」按钮
// 打开本抽屉。铺在画布内(scale 容器内的 fixed 相对画布定位),低于座位详情弹层(10050)。
export const phoneLogDrawer = css`
  position: fixed;
  top: 34px;
  right: 6px;
  bottom: 6px;
  left: 6px;
  z-index: 10040;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  border-radius: 10px;
  border: 1px solid #7a6335;
  background: rgba(12, 10, 7, 0.98);
  box-shadow: 0 12px 40px rgba(0, 0, 0, 0.6);
`;
export const phoneLogClose = css`
  position: absolute;
  top: 4px;
  right: 6px;
  z-index: 2;
  width: 32px;
  height: 32px;
  border: none;
  border-radius: 6px;
  background: rgba(12, 10, 7, 0.9);
  color: rgba(255, 255, 255, 0.65);
  font-size: 16px;
  cursor: pointer;
  &:hover {
    background: rgba(255, 255, 255, 0.08);
    color: #fff;
  }
`;

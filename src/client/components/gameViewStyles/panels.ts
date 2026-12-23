// 覆盖层与信息面板样式:Debug 面板 + 选将等待遮罩 + 已选武将卡 + Debug 快照。
// (游戏日志/聊天已整合进 InfoDock,样式内联于该组件;原底部 GameLog 面板样式已删。)

import { css } from '@linaria/core';

// ─── Debug panel ───
// fixed 悬浮于缩放画布之上(debug 页专用):原先跟流式布局会把页面顶出滚动条,
// 且遮挡的只是画布下缘,折叠后仅剩 summary 条,不影响游戏区交互。
export const debugPanel = css`
  position: fixed;
  left: 0;
  right: 0;
  bottom: 0;
  z-index: 9400; /* 高于常规游戏 UI,低于全屏遮罩(9998+) */
  border: 1px solid #333;
  border-radius: 8px 8px 0 0;
  background: rgba(10, 10, 14, 0.85);
`;
export const debugSummary = css`
  padding: 8px 12px;
  cursor: pointer;
  color: #888;
  font-size: 12px;
`;
export const debugContent = css`
  padding: 8px 12px;
  font-size: 12px;
  color: #aaa;
  font-family: monospace;
`;
export const debugHr = css`
  border: none;
  border-top: 1px solid #333;
  margin: 8px 0;
`;
export const debugPlayer = css`
  margin-bottom: 4px;
`;
export const debugDead = css`
  text-decoration: line-through;
  opacity: 0.5;
`;

// ─── 选将等待遮罩(并行选将:当前视角玩家已选完但其他人还在选)───
export const charSelectWaitingOverlay = css`
  position: fixed;
  inset: 0;
  z-index: 9998;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  background: rgba(0, 0, 0, 0.9);
  color: #f1c40f;
  font-size: 18px;
  gap: 12px;


  /* 紧凑档(手机横屏,画布设计高 400) */
  [data-tier='phone'] & {
    font-size: 14px;
    gap: 6px;
  }
`;
export const charSelectWaitingSub = css`
  font-size: 13px;
  color: #aaa;
`;
export const charSelectWaitingCountdown = css`
  width: 300px;
  margin-top: 8px;
`;
export const charSelectWaitingSwitchBtn = css`
  margin-top: 16px;
  padding: 8px 18px;
  font-size: 14px;
  font-weight: bold;
  color: #fff;
  background: rgba(255, 255, 255, 0.15);
  border: 1px solid rgba(255, 255, 255, 0.3);
  border-radius: 6px;
  cursor: pointer;
`;

// ─── 已选武将卡(选将完成后展示在等待遮罩中,明确反馈选择结果)───
// 立绘作整张卡背景,文字内容浮在其上
export const selectedCharCard = css`
  position: relative;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  padding: 0;
  border-radius: 12px;
  box-shadow:
    0 4px 24px rgba(255, 215, 0, 0.25),
    0 4px 16px rgba(0, 0, 0, 0.4);
  border: 2px solid rgba(255, 215, 0, 0.6);
  min-width: 220px;
  width: 220px;
  height: 300px;
  overflow: hidden;
  background: var(--faction-color, #8e44ad);


  /* 紧凑档(手机横屏,画布设计高 400) */
  [data-tier='phone'] & {
    width: 150px;
    min-width: 150px;
    height: 200px;
    border-radius: 8px;
  }
`;
// 立绘背景:绝对填满卡牌
export const selectedCharPortrait = css`
  position: absolute;
  inset: 0;
  z-index: 0;
  overflow: hidden;
  background: var(--faction-color, rgba(0, 0, 0, 0.35));
  box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.1);
`;
export const selectedCharPortraitImg = css`
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
  object-position: center top;
`;
// 文字内容层:底部渐变蒙版覆盖在立绘上
export const selectedCharMeta = css`
  position: relative;
  z-index: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  padding: 40px 18px 18px;
  margin-top: auto;
  width: 100%;
  background: linear-gradient(
    to top,
    rgba(0, 0, 0, 0.85) 0%,
    rgba(0, 0, 0, 0.55) 60%,
    rgba(0, 0, 0, 0) 100%
  );


  /* 紧凑档(手机横屏,画布设计高 400) */
  [data-tier='phone'] & {
    gap: 4px;
    padding: 20px 10px 10px;
  }
`;
export const selectedCharLabel = css`
  font-size: 12px;
  color: rgba(255, 255, 255, 0.7);
  letter-spacing: 2px;
`;
export const selectedCharName = css`
  font-size: 28px;
  font-weight: bold;
  color: #fff;
  text-shadow: 0 1px 4px rgba(0, 0, 0, 0.4);


  /* 紧凑档(手机横屏,画布设计高 400) */
  [data-tier='phone'] & {
    font-size: 18px;
  }
`;
export const selectedCharFaction = css`
  font-size: 13px;
  color: rgba(255, 255, 255, 0.8);
  background: rgba(0, 0, 0, 0.25);
  border-radius: 6px;
  padding: 3px 10px;
`;
export const selectedCharSkills = css`
  font-size: 12px;
  color: rgba(255, 255, 255, 0.75);
  text-align: center;
`;
export const selectedCharHpRow = css`
  display: flex;
  gap: 4px;
  margin-top: 2px;
`;
// 已选武将卡体力点(选将/等待遮罩共用)
export const selectedCharHpDot = css`
  display: inline-block;
  width: 14px;
  height: 14px;
  border-radius: 50%;
  background: #e74c3c;
  box-shadow: 0 0 4px rgba(231, 76, 60, 0.5);


  /* 紧凑档(手机横屏,画布设计高 400) */
  [data-tier='phone'] & {
    width: 10px;
    height: 10px;
  }
`;

// ─── Debug 快照 ───
export const snapshotBtn = css`
  background: rgba(94, 190, 120, 0.1);
  color: #86e0a0;
  border: 1px solid rgba(94, 190, 120, 0.55);
  padding: 3px 12px;
  border-radius: 999px;
  cursor: pointer;
  font-size: 12px;
  line-height: 1.5;
  transition: all 0.15s;
  &:hover {
    background: rgba(94, 190, 120, 0.18);
    border-color: rgba(130, 220, 155, 0.8);
  }
  &:disabled {
    opacity: 0.5;
    cursor: wait;
  }
`;
export const snapshotToast = css`
  position: fixed;
  top: 50px;
  left: 50%;
  transform: translateX(-50%);
  background: #1f3d1f;
  color: #7ee787;
  padding: 10px 20px;
  border-radius: 6px;
  border: 1px solid #4a8a4a;
  font-size: 13px;
  z-index: 9999;
  display: flex;
  align-items: center;
  gap: 10px;
`;
export const copyBtn = css`
  background: #2d4a2d;
  color: #7ee787;
  border: 1px solid #4a8a4a;
  padding: 2px 10px;
  border-radius: 4px;
  cursor: pointer;
  font-size: 12px;
  white-space: nowrap;
  &:hover {
    background: #3d5a3d;
  }
`;
export const copyBtnDone = css`
  background: #1a3d1a;
  border-color: #2a6a2a;
  cursor: default;
`;
export const snapshotErrorToast = css`
  position: fixed;
  top: 50px;
  left: 50%;
  transform: translateX(-50%);
  background: #3d1f1f;
  color: #ff7b72;
  padding: 10px 20px;
  border-radius: 6px;
  border: 1px solid #8a4a4a;
  font-size: 13px;
  z-index: 9999;
`;

// ─── 座位详情弹层(SeatInspectPopover)───
// 紧凑档点按头像位打开:左侧完整座位卡 + 右侧明细列表。铺满画布(scale 容器内的 fixed
// 相对画布定位),层级高于中央牌桌(10000)与动作浮层,低于选将/结算遮罩(10100)。
export const inspectBackdrop = css`
  position: fixed;
  inset: 0;
  z-index: 10050;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(6, 5, 10, 0.72);
`;
export const inspectPanel = css`
  position: relative;
  display: flex;
  gap: 14px;
  box-sizing: border-box;
  width: min(560px, 92%);
  max-height: 94%;
  padding: 14px 16px;
  border-radius: 12px;
  border: 1px solid #8a7448;
  background: linear-gradient(rgba(22, 18, 12, 0.98), rgba(14, 11, 8, 0.98));
  box-shadow: 0 12px 40px rgba(0, 0, 0, 0.6);
  outline: none;
`;
export const inspectClose = css`
  position: absolute;
  top: 6px;
  right: 8px;
  width: 32px;
  height: 32px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: rgba(255, 255, 255, 0.65);
  font-size: 16px;
  cursor: pointer;
  &:hover {
    background: rgba(255, 255, 255, 0.08);
    color: #fff;
  }
`;
/* 完整座位卡固定按桌面档尺寸渲染:紧凑档把 --hero-card-h 压到 104px(底栏大卡用),
   弹层里的座位卡不受影响 */
export const inspectCard = css`
  flex: 0 0 auto;
  --hero-card-h: 200px;
`;
export const inspectDetails = css`
  flex: 1 1 auto;
  min-width: 0;
  overflow-y: auto;
  padding-right: 20px;
`;
export const inspectTitle = css`
  margin: 0 0 8px;
  font-size: 17px;
  color: #f0d78a;
`;
export const inspectSubtitle = css`
  display: block;
  margin-top: 2px;
  font-size: 12px;
  font-weight: normal;
  color: rgba(255, 255, 255, 0.6);
`;
export const inspectList = css`
  margin: 0 0 10px;
`;
export const inspectItem = css`
  margin-bottom: 8px;
`;
export const inspectItemName = css`
  font-size: 13px;
  font-weight: bold;
  color: #e8d9a8;
`;
/** 明细项后的槽位标签(武器 / 防具 / 判定区 …) */
export const inspectItemTag = css`
  margin-left: 6px;
  padding: 0 4px;
  border-radius: 3px;
  border: 1px solid rgba(196, 162, 84, 0.35);
  font-size: 11px;
  font-weight: normal;
  color: rgba(255, 255, 255, 0.55);
`;
export const inspectItemDesc = css`
  margin: 2px 0 0;
  font-size: 12px;
  line-height: 1.55;
  color: rgba(255, 255, 255, 0.78);
`;

// 操作栏 + 技能/装备按钮 + 装备区纵向列 + 角色大卡样式。
// 角色大卡与座位卡(seat.ts)的同语言成对样式在此收敛:逐字同的族(徽章组/我/回合
// 徽章/连环徽章/身份章/竖排武将名/技能标签/判定行)别名复用 seat.ts 单一定义;
// 参数有差的族(体力数字 17/16px、珠列 z-index 5/4、死亡滤镜亮度 0.6/0.7、
// 手牌角标定位)共享 seat.ts 的 base 类 + 本文件的大卡变体。

import { css } from '@linaria/core';
import { handBadgeBase, hpBeadColBase, hpNumberBase } from './seat';
import {
  goldCandidateColors,
  greenSelectedColors,
  hpBeadPalette,
  largeCardDeadPortraitFilter,
  playerCardBottomFade,
} from './tokens';

// ─── Action bar(中央操作台内) ───
export const actionBar = css`
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  align-items: center;
  justify-content: center;
  padding: 6px 10px;
  background: rgba(0, 0, 0, 0.35);
  border-radius: 8px;
  border: 1px solid rgba(83, 70, 41, 0.6);
  &:empty {
    display: none;
  }

  /* 紧凑档(手机横屏,画布设计高 400) */
  [data-tier='phone'] & {
    padding: 3px 8px;
    gap: 6px;
  }
`;
export const playBtn = css`
  border: none;
  border-radius: 8px;
  padding: 8px 22px;
  cursor: pointer;
  background: linear-gradient(rgba(46, 204, 113, 0.95), rgba(30, 150, 85, 0.95));
  color: #fff;
  font-weight: bold;
  font-size: 14px;
  letter-spacing: 1px;
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.22),
    0 3px 10px rgba(0, 0, 0, 0.35);
  transition: all 0.15s;
  &:hover {
    filter: brightness(1.08);
    transform: translateY(-1px);
  }
  &:active {
    transform: translateY(0);
    filter: brightness(0.95);
  }

  /* 紧凑档(手机横屏,画布设计高 400) */
  [data-tier='phone'] & {
    padding: 5px 16px;
    font-size: 13px;
  }
`;
export const endTurnBtn = css`
  border: none;
  border-radius: 8px;
  /* 与待确认文案「确认结束?」等宽:进入 / 退出待确认态时按钮不跳宽 */
  min-width: 148px;
  padding: 8px 22px;
  cursor: pointer;
  background: linear-gradient(rgba(240, 82, 60, 0.96), rgba(196, 54, 38, 0.96));
  color: #fff;
  font-weight: bold;
  font-size: 14px;
  letter-spacing: 2px;
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.2),
    0 3px 12px rgba(196, 54, 38, 0.4),
    0 0 18px rgba(231, 76, 60, 0.25);
  transition: all 0.15s;
  animation: endTurnBreath 2.4s ease-in-out infinite;
  &:hover {
    filter: brightness(1.08);
    transform: translateY(-1px);
  }
  &:active {
    transform: translateY(0);
    filter: brightness(0.95);
    animation: none;
  }

  /* 紧凑档(手机横屏,画布设计高 400) */
  [data-tier='phone'] & {
    min-width: 112px;
    padding: 5px 14px;
    font-size: 13px;
  }
`;
/** 结束回合待确认态:疑似误触,再点一次才结束。深色实底 + 白描边,停掉呼吸动画 */
export const endTurnBtnArmed = css`
  background: linear-gradient(rgba(112, 16, 12, 0.98), rgba(74, 10, 8, 0.98));
  box-shadow:
    0 0 0 2px #fff,
    0 3px 12px rgba(0, 0, 0, 0.45);
  animation: none;
`;
export const targetHint = css`
  font-size: 13px;
  color: #ffd700;
  width: 100%;
  text-align: center;

  /* 紧凑档(手机横屏,画布设计高 400) */
  [data-tier='phone'] & {
    font-size: 12px;
  }
`;

// Skill buttons (技能在角色卡上显示，这里只保留按钮本体样式)
// 官方形态:暗色小牌叠放——暗铜底 + 金铜描边 + 金字,hover 亮金边微光
export const skillBtn = css`
  border: 1px solid #8a7448;
  border-radius: 3px;
  padding: 2px 7px;
  cursor: pointer;
  background: linear-gradient(rgba(58, 48, 32, 0.95), rgba(38, 32, 22, 0.95));
  color: #e8d9a8;
  font-size: 10px;
  font-weight: bold;
  margin-right: 3px;
  text-shadow: 0 1px 2px rgba(0, 0, 0, 0.6);
  box-shadow: inset 0 1px 0 rgba(255, 235, 180, 0.07);
  transition:
    border-color 0.15s,
    box-shadow 0.15s;
  &:hover {
    border-color: #d4a048;
    box-shadow:
      0 0 8px rgba(212, 160, 72, 0.4),
      inset 0 1px 0 rgba(255, 235, 180, 0.07);
  }

  /* 紧凑档(手机横屏,画布设计高 400) */
  [data-tier='phone'] & {
    font-size: 11px;
    padding: 3px 8px;
    margin-right: 0;
  }
`;
// 技能按钮禁用态:自己回合出牌阶段内,技能存在但当前不可发动(限一次已用/activeWhen 不满足)。
// 降饱和 + 禁用光标,保留按钮形态(不退化为被动标签),让玩家能区分「已用/条件不满足」与「不存在」。
export const skillBtnDisabled = css`
  cursor: not-allowed;
  border-color: #565043;
  background: linear-gradient(rgba(42, 38, 30, 0.95), rgba(30, 27, 21, 0.95));
  color: #6f6a58;
  &:hover {
    border-color: #565043;
    box-shadow: none;
  }
`;
// 装备卡片:技能可发动态(橙色发光,可点击发动)
export const equipSkillActive = css`
  cursor: pointer;
  border-color: #f39c12;
  background: rgba(243, 156, 18, 0.2);
  box-shadow: 0 0 8px rgba(243, 156, 18, 0.5);
  &:hover {
    background: rgba(243, 156, 18, 0.34);
  }
`;
// 装备卡片:distribute 候选态(金色边框,可点击选中;与手牌 handCardDistributeCandidate
// 同色系 tokens.goldCandidateColors,仅背景/光晕挡位按装备卡尺寸微调)
export const equipDistCandidate = css`
  cursor: pointer;
  border-color: ${goldCandidateColors.border};
  background: rgba(${goldCandidateColors.rgb}, 0.14);
  box-shadow: 0 0 8px ${goldCandidateColors.glow};
  &:hover {
    background: rgba(${goldCandidateColors.rgb}, 0.24);
  }
`;
// 装备卡片:已选中态(向右偏移 + 绿色高亮,与手牌选中一致;色系 tokens.greenSelectedColors)
export const equipSelected = css`
  transform: translateX(8px);
  border-color: ${greenSelectedColors.border};
  color: ${greenSelectedColors.border};
  background: rgba(${greenSelectedColors.rgb}, 0.16);
  box-shadow: 0 0 10px rgba(${greenSelectedColors.rgb}, 0.55);
`;
// 装备卡片:回应窗口候选态(金色高亮,与手牌 handCardRespondable 同色 #ffd700,
// 光晕/背景挡位按装备卡尺寸微调;界天香弃红桃装备/界鬼才换判定牌)
export const equipRespondCandidate = css`
  cursor: pointer;
  border-color: #ffd700;
  background: rgba(255, 215, 0, 0.08);
  box-shadow: 0 0 8px rgba(255, 215, 0, 0.35);
  &:hover {
    background: rgba(255, 215, 0, 0.18);
  }
`;
// 装备卡片:回应窗口已选中态(向右偏移 + 绿色高亮,与手牌 handCardRespondSelected /
// equipSelected 同构;色系 tokens.greenSelectedColors)
export const equipRespondSelected = css`
  transform: translateX(8px);
  border-color: ${greenSelectedColors.border};
  background: rgba(${greenSelectedColors.rgb}, 0.22);
  box-shadow: 0 0 12px rgba(${greenSelectedColors.rgb}, 0.5);
`;
// 装备卡片:转化模式候选态(金色高亮,与手牌 handCardTransform 同色系
// tokens.goldCandidateColors,光晕/背景挡位按装备卡尺寸微调;解围/界武圣/界父魂 等
// 装备区可作转化原料)
export const equipTransformCandidate = css`
  cursor: pointer;
  border-color: ${goldCandidateColors.border};
  background: rgba(${goldCandidateColors.rgb}, 0.1);
  box-shadow: 0 0 8px rgba(${goldCandidateColors.rgb}, 0.45);
  &:hover {
    background: rgba(${goldCandidateColors.rgb}, 0.2);
  }
`;
// 装备卡片:转化模式已选中态(向右偏移 + 绿色高亮,与 equipRespondSelected 同构;
// 色系 tokens.greenSelectedColors)
export const equipTransformSelected = css`
  transform: translateX(8px);
  border-color: ${greenSelectedColors.border};
  background: rgba(${greenSelectedColors.rgb}, 0.2);
  box-shadow: 0 0 10px rgba(${greenSelectedColors.rgb}, 0.5);
`;
// 装备卡片:可发动技能徽标(靠右)
export const equipSkillBadge = css`
  margin-left: auto;
  font-size: 11px;

  /* 紧凑档(手机横屏,画布设计高 400) */
  [data-tier='phone'] & {
    position: absolute;
    top: -3px;
    right: -3px;
    margin-left: 0;
    font-size: 10px;
  }
`;

// ─── 装备区纵向列(最左侧) ───
export const equipColumn = css`
  flex: 0 0 156px;
  border: 1px solid rgba(196, 162, 84, 0.28);
  border-radius: 12px;
  background: linear-gradient(rgba(16, 14, 10, 0.78), rgba(10, 9, 6, 0.82));
  box-shadow:
    0 4px 16px rgba(0, 0, 0, 0.35),
    inset 0 1px 0 rgba(255, 232, 170, 0.05);
  display: flex;
  flex-direction: column;
  overflow: hidden;
  align-self: stretch;

  /* 紧凑档(手机横屏,画布设计高 400) */
  [data-tier='phone'] & {
    flex-basis: 64px;
    border-radius: 8px;
  }
`;
export const equipColumnTitle = css`
  font-size: 11px;
  color: #e8c47a;
  font-weight: bold;
  padding: 8px 12px 6px;
  letter-spacing: 2px;
  border-bottom: 1px solid rgba(196, 162, 84, 0.18);

  /* 紧凑档(手机横屏,画布设计高 400) */
  [data-tier='phone'] & {
    display: none;
  }
`;
export const equipColumnList = css`
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 8px 10px;
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;

  /* 紧凑档(手机横屏,画布设计高 400) */
  [data-tier='phone'] & {
    /* 五个槽位收成 2×3 的小图标格 */
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 3px;
    padding: 3px;
    overflow: visible;
  }
`;
/** 进攻马 + 防御马并排一行 */
export const equipHorseRow = css`
  display: flex;
  gap: 4px;
  & > * {
    flex: 1 1 0;
    min-width: 0;
  }

  /* 紧凑档(手机横屏,画布设计高 400) */
  [data-tier='phone'] & {
    grid-column: 1 / -1;
  }
`;
export const equipColumnItem = css`
  display: flex;
  align-items: center;
  gap: 4px;
  font-size: 12px;
  color: #f39c12;
  padding: 2px 4px;
  border-radius: 4px;
  background: rgba(243, 156, 18, 0.06);
  border: 1px solid rgba(243, 156, 18, 0.15);
  overflow: hidden;
  /* 固定槽位高度:小图作为缩略图不撑高 */
  height: 48px;
  box-sizing: border-box;

  /* 紧凑档(手机横屏,画布设计高 400) */
  [data-tier='phone'] & {
    height: 31px;
    padding: 0;
    justify-content: center;
    position: relative;
  }
`;
export const equipColumnIcon = css`
  font-size: 13px;
  flex-shrink: 0;
`;
// 装备区卡牌牌面小图:填满左侧,失败时隐藏显示 icon 回退
export const equipCardArt = css`
  width: 32px;
  height: 44px;
  object-fit: cover;
  object-position: center top;
  flex-shrink: 0;
  border-radius: 3px;
  display: block;

  /* 紧凑档(手机横屏,画布设计高 400) */
  [data-tier='phone'] & {
    width: 100%;
    height: 100%;
  }
`;
// 空装备槽占位卡框:与 equipColumnItem 同尺寸,虚线边框 + 半透明,保证 5 槽布局固定
export const equipSlotEmpty = css`
  opacity: 0.4;
  border: 1px dashed rgba(243, 156, 18, 0.22);
  background: transparent;
`;
export const equipSlotEmptyLabel = css`
  color: #777;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;

  /* 紧凑档(手机横屏,画布设计高 400) */
  [data-tier='phone'] & {
    display: none;
  }
`;
export const equipItemName = css`
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;

  /* 紧凑档(手机横屏,画布设计高 400) */
  [data-tier='phone'] & {
    display: none;
  }
`;

// ─── 角色大卡 (底栏右侧,官方 OL 竖版武将卡) ───
// 立绘填满 + 细金铜描边 + 外圈深色;卡内左缘竖带(身份章/竖排武将名/体力数字)、
// 右缘体力珠列骑边、底部紧凑技能排。圆角裁剪由立绘/内容两层自担,根层 overflow
// 保持 visible 让体力珠骑在右边框上。
export const playerCardLarge = css`
  position: relative;
  box-sizing: border-box;
  /* 宽高比 = 武将立绘 750×950(15:19);高度跟随底栏 stretch,
     宽度由比例推导(200px 高 → ≈158px 宽),立绘完整不裁切 */
  flex: 0 0 auto;
  aspect-ratio: 15 / 19;
  border: 1px solid #8a7448;
  border-radius: 6px;
  background: #14110c;
  box-shadow:
    0 0 0 1px rgba(0, 0, 0, 0.6),
    0 6px 18px rgba(0, 0, 0, 0.45);
  display: flex;
  flex-direction: column;
  align-self: stretch;

  /* 紧凑档(手机横屏,画布设计高 400) */
  [data-tier='phone'] & {
    /* 头像位式自机位(参照官方手机版:自己的武将位在底栏一端,技能按钮贴在旁边):
    盒子放宽到 184px,立绘层只盖左侧 82px,右侧 102px 给技能按钮 */
    width: 184px;
    aspect-ratio: auto;
  }
`;
// 自己处于回合时:金绿双层辉光边框(谁的回合一目了然)
export const playerCardTurn = css`
  border-color: #d4a048;
  box-shadow:
    0 0 0 1px rgba(0, 0, 0, 0.6),
    0 0 16px rgba(255, 205, 92, 0.45),
    0 0 32px rgba(110, 190, 100, 0.22);
`;
// 名牌横条(卡顶):玩家名 + 徽章组(我/回合/⛓)
export const playerCardHeader = css`
  padding: 5px 8px;
  display: flex;
  flex-direction: column;
  gap: 2px;
  background: linear-gradient(rgba(20, 16, 10, 0.9), rgba(13, 10, 7, 0.74));
  border-bottom: 1px solid rgba(138, 116, 72, 0.5);

  /* 紧凑档(手机横屏,画布设计高 400) */
  [data-tier='phone'] & {
    padding: 2px 6px;
  }
`;
export const playerCardHeaderTop = css`
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 4px;
  min-width: 0;
`;
export const playerCardName = css`
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: bold;
  font-size: 13px;
  color: rgba(255, 255, 255, 0.94);
  text-shadow: 0 1px 2px rgba(0, 0, 0, 0.7);

  /* 紧凑档(手机横屏,画布设计高 400) */
  [data-tier='phone'] & {
    font-size: 11px;
  }
`;
// 名牌右侧徽章组 + 身份小方章:与座位卡名牌逐字同语言,别名复用 seat.ts 单一定义
// (连环徽章大卡版无 text-shadow,取 chainBadgeBase;色板见 tokens.identityStampPalette)。
export {
  seatBadgeGroup as playerCardBadges,
  youBadge as playerCardBadgeYou,
  turnBadge as playerCardBadgeTurn,
  chainBadgeBase as playerCardBadgeChain,
  seatIdentityStamp as playerCardStampBase,
  seatIdentityLord as playerCardStampLord,
  seatIdentityLoyalist as playerCardStampLoyalist,
  seatIdentityRebel as playerCardStampRebel,
  seatIdentityRenegade as playerCardStampRenegade,
  seatCharName as playerCardChar,
  skillTag as playerCardSkillTag,
  judgeRow as playerCardJudgeRow,
  judgeRowLabel as playerCardJudgeLabel,
  judgeTag as playerCardJudgeTag,
} from './seat';
// 卡内左缘竖带:自上而下渐变暗带;顶部身份章、中间竖排武将名、底部体力数字
export const playerCardSideBand = css`
  position: absolute;
  left: 0;
  top: 32px; /* 名牌条之下 */
  bottom: 4px;
  z-index: 3;
  width: 30px;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  padding: 5px 0 8px;
  background: linear-gradient(
    to bottom,
    rgba(0, 0, 0, 0.62) 0%,
    rgba(0, 0, 0, 0.42) 60%,
    rgba(0, 0, 0, 0.08) 100%
  );

  /* 紧凑档(手机横屏,画布设计高 400) */
  [data-tier='phone'] & {
    top: 22px;
    width: 22px;
    gap: 3px;
    padding: 3px 0 4px;
  }
`;
// 竖带底部体力数字(当前体力):共享 seat.hpNumberBase,大卡 17px(座位卡 16px);
// 伤害/回复红/绿闪烁挂在此处
const playerCardHpNumberSize = css`
  font-size: 17px;

  /* 紧凑档(手机横屏,画布设计高 400) */
  [data-tier='phone'] & {
    font-size: 13px;
  }
`;
export const playerCardHpNumber = `${hpNumberBase} ${playerCardHpNumberSize}`;
// 右缘体力珠列:共享 seat.hpBeadColBase(与座位卡同款水滴珠,尺寸由内联按 maxHealth
// 缩放);大卡 z-index 5,高于座位卡的 4,与大卡文字层(z-index 2)分层
const playerCardHpBeadColZ = css`
  z-index: 5;

  /* 紧凑档(手机横屏,画布设计高 400) */
  [data-tier='phone'] & {
    left: 77px;
    right: auto;
  }
`;
export const playerCardHpBeadCol = `${hpBeadColBase} ${playerCardHpBeadColZ}`;
// 满珠水滴珠(单类):三档分色经 --bead-c1/--bead-c2/--bead-border/--bead-glow CSS 变量
// 注入(缺省=绿档),色值统一来自 tokens.hpBeadPalette——剩余体力 >50% 绿 / >25% 黄 /
// ≤25% 红(濒危警示),由 HpBeadColumn(大卡/座位卡共用的珠列组件)按剩余比例内联选择。
export const playerCardHpBeadFull = css`
  box-sizing: border-box;
  flex-shrink: 0;
  border-radius: 50% 50% 50% 0;
  transform: rotate(-45deg);
  background: linear-gradient(
    135deg,
    var(--bead-c1, ${hpBeadPalette.green['--bead-c1']}) 8%,
    var(--bead-c2, ${hpBeadPalette.green['--bead-c2']}) 92%
  );
  border: 1px solid var(--bead-border, ${hpBeadPalette.green['--bead-border']});
  box-shadow:
    inset 0 2px 2px rgba(255, 255, 255, 0.35),
    inset 0 -1px 2px rgba(0, 0, 0, 0.25),
    0 0 6px var(--bead-glow, ${hpBeadPalette.green['--bead-glow']});
`;
export const playerCardHpBeadEmpty = css`
  box-sizing: border-box;
  flex-shrink: 0;
  border-radius: 50% 50% 50% 0;
  transform: rotate(-45deg);
  background: rgba(0, 0, 0, 0.22);
  border: 1px solid #444;
  box-shadow: inset 0 1px 2px rgba(0, 0, 0, 0.55);
`;
// 死亡「亡」印章:旋转 -12deg 红字大印盖在卡面(立绘同时 grayscale)
export const playerCardDeadStamp = css`
  position: absolute;
  top: 46%;
  left: 50%;
  z-index: 4;
  transform: translate(-50%, -50%) rotate(-12deg);
  padding: 2px 8px 2px 14px;
  border: 3px solid rgba(200, 40, 34, 0.85);
  border-radius: 8px;
  background: rgba(20, 6, 4, 0.35);
  color: rgba(226, 56, 48, 0.92);
  font-size: 34px;
  font-weight: 900;
  letter-spacing: 6px;
  text-shadow: 0 0 10px rgba(180, 30, 24, 0.6);
  pointer-events: none;

  /* 紧凑档(手机横屏,画布设计高 400) */
  [data-tier='phone'] & {
    font-size: 18px;
    letter-spacing: 2px;
    padding: 0 4px 0 6px;
  }
`;
// 武将大卡立绘:整个卡牌的背景层(自身圆角裁剪),文字内容在其上
export const playerCardPortrait = css`
  position: absolute;
  inset: 0;
  z-index: 0;
  overflow: hidden;
  border-radius: 5px;
  background: var(--faction-color, rgba(0, 0, 0, 0.45));

  /* 紧凑档(手机横屏,画布设计高 400) */
  [data-tier='phone'] & {
    right: 102px;
  }
`;
export const playerCardPortraitImg = css`
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
  object-position: center top;
  transition: filter 0.3s;
`;
// 死亡立绘:grayscale + 压亮 0.6(座位卡 0.7;滤镜值单一来源 tokens)
export const playerCardPortraitDead = css`
  filter: ${largeCardDeadPortraitFilter};
`;
// 横置(铁索连环):大卡铁链光泽脉冲,代表武将牌横置状态(chainPulse 定义在 animations.css)
export const playerCardChained = css`
  animation: chainPulse 1.8s ease-in-out infinite;
`;
// 大卡文字内容层:浮在立绘上;中部透出立绘,顶部名牌/底部技能排各自带暗底
export const playerCardContent = css`
  position: absolute;
  inset: 0;
  z-index: 2;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  border-radius: 5px;
`;
// 卡底部紧凑区:技能按钮排 + 判定行 + 手牌角标(官方为暗色小牌叠放);左让开竖带;
// 底部暖黑渐隐蒙版与手牌/翻牌卡文字层共用同一结构(tokens.bottomFadeGradient 生成)
export const playerCardBottom = css`
  margin-top: auto;
  margin-left: 30px;
  padding: 5px 12px 6px 2px;
  display: flex;
  flex-direction: column;
  gap: 3px;
  background: ${playerCardBottomFade};

  /* 紧凑档(手机横屏,画布设计高 400) */
  [data-tier='phone'] & {
    margin-left: 84px;
    margin-right: 2px;
    padding: 24px 0 2px;
    overflow-y: auto;
  }
`;
export const playerCardSkillRow = css`
  display: flex;
  flex-wrap: wrap;
  gap: 3px;
`;
// 被动技能标签/判定行(延时锦囊):与座位卡逐字同语言,别名复用 seat.ts
// (playerCardSkillTag / playerCardJudgeRow / playerCardJudgeLabel / playerCardJudgeTag,
//  见上方 re-export 块)
// 手牌数角标:共享 seat.handBadgeBase,底部紧凑区内右对齐(座位卡为卡内右下角绝对定位)
const playerCardHandChipAlign = css`
  align-self: flex-end;

  /* 紧凑档(手机横屏,画布设计高 400) */
  [data-tier='phone'] & {
    display: none;
  }
`;
export const playerCardHandChip = `${handBadgeBase} ${playerCardHandChipAlign}`;
export const playerCardEquip = css`
  padding: 6px 12px 8px;
  border-top: 1px solid rgba(255, 255, 255, 0.06);
  background: rgba(243, 156, 18, 0.05);
`;
export const playerCardEquipTitle = css`
  font-size: 11px;
  color: #f39c12;
  font-weight: bold;
  margin-bottom: 4px;
  letter-spacing: 1px;
`;

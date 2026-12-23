// src/client/components/PlayerSeatView.tsx
// 玩家座位视图(弧形座位上的每张武将卡) — 从 GameView.tsx 抽出。
// 结构对齐官方 OL 客户端:卡上方名牌(身份章+玩家名+徽章组) + 竖版立绘卡本体
// (卡内左缘竖带:势力章/竖排武将名/体力数字;右缘骑边体力珠列;右下手牌角标;
// 死亡「亡」印章) + 卡下小标签行(装备/判定/技能/标记)。
// 样式已迁至 gameViewStyles/seat.ts(座位卡段);本文件只留组件逻辑。
// 视觉派生(势力/立绘/身份章)与体力漂浮数字为座位卡/大卡/选将遮罩共享,
// 见 utils/characterVisuals 与 utils/HpFloatNumber。
import { memo, useEffect, useId, useState, type KeyboardEvent } from 'react';
import { cx } from '@linaria/core';
import type { EquipSlot, GameView } from '../../engine/types';
import { shallowArrayEqual, playerVisibleEqual } from '../utils/memo';
import { getSkillDescription } from '../../engine/skills/lifecycle';
import { useSkillDescReady } from '../hooks/useSkillDescReady';
import type { HpChangeNumber } from '../hooks/useAnimationState';
import { SkillTag } from './SkillTooltip';
import { SUIT_COLOR, EQUIP_SLOT_ICON, EQUIP_SLOT_ORDER } from './gameViewConstants';
import * as styles from './gameViewStyles';
import { HpBeadColumn, hpBeadHue } from './HpBeadColumn';
import { displaySkillName, groupDisplayMarks, visibleSkillsOf } from '../utils/skillDisplay';
import {
  getCharacterCardVisuals,
  hideImgOnError,
  identityStampClass,
} from '../utils/characterVisuals';
import { HpFloatNumber } from '../utils/HpFloatNumber';
import { isPlayerChained, isPlayerDead } from '../utils/characterDerived';
import { BadgeGroup, HandCountChip, JudgeTagRow } from './characterAnatomy';

export interface PlayerSeatProps {
  player: GameView['players'][number];
  index: number;
  /** 卡牌表(座位卡只按 cardId 查牌:装备牌名/牌面)。
   *  只收 cardMap 而非整个 view——座位卡不需要 view 的其余部分,
   *  也不必让父组件为此把整份 view 传下来(见 SeatArcLayout 的 memo 化说明)。 */
  cardMap: GameView['cardMap'];
  isCurrentPlayer: boolean;
  isPerspective: boolean;
  needsTarget: boolean;
  isTargetable: boolean;
  /** 已选中的目标 name 集合(借刀杀人等双目标会含 A+B) */
  selectedTargetNames: string[];
  onTargetClick: (name: string) => void;
  /** 双击座次卡片(通用 UI 事件;上层决定具体行为,如切换视角)。 */
  onSeatDoubleClick?: (index: number) => void;
  /** 该玩家是否刚受到伤害 */
  isDamaged?: boolean;
  /** 伤害动画版本号(每次伤害递增,触发 key 变化重放动画) */
  damageVersion?: number;
  /** 该玩家是否刚回复体力(桃/桃园结义/急救) */
  isHealed?: boolean;
  /** 回血动画版本号(每次回血递增,触发 key 变化重放动画) */
  healVersion?: number;
  /** 该玩家刚发生的体力变化(伤害 -N 红 / 回血 +N 绿 漂浮数字,动画期间存在) */
  hpChange?: HpChangeNumber;
  /** 是否触发新回合光环 */
  isTurnGlow?: boolean;
  /** debug 模式:是否在前端隐藏身份(非视角/非主公/非死亡) */
  hideIdentity?: boolean;
  /** 该座次对应玩家已断线(重连宽限期内),座位卡显示离线角标并置灰 */
  isDisconnected?: boolean;
  /** 选目标阶段:到我的实际距离(含马修正),非 null 时在座位卡上显示「距N」角标 */
  seatDistance?: number | null;
  /** 选目标阶段:该座次不可选的原因(hover title / aria-describedby / 点按气泡,如「距离 3，超出攻击范围 1」) */
  untargetableReason?: string | null;
  /** 键盘漫游(roving tabindex):该座位是否为整圈唯一的 Tab 停靠点(由 SeatArcLayout 壳管理)。
   *  不传时默认 -1(不进 Tab 序列,仍可被点按/脚本聚焦)。 */
  isTabStop?: boolean;
  /** 座位获得焦点时通知布局把 Tab 停靠点移过来(布局用 useEventCallback 保持引用稳定) */
  onSeatFocus?: (index: number) => void;
  /** 紧凑档(手机横屏):渲染为头像位(小立绘 + 身份/玩家名/武将名/体力·手牌数/装备槽·判定区),
   *  装备牌名、技能描述等明细不在头像位上展开。 */
  compact?: boolean;
  /** 查看座位详情(紧凑档下点按「不在选目标模式 / 不可选」的头像位;对应官方手机版
   *  「点一下武将牌查看信息」)。未提供时点按无动作。 */
  onSeatInspect?: (index: number) => void;
}

/** 不可选原因气泡显示时长(触屏点按不可选座位后的反馈窗口;再次点按可提前关闭) */
export const SEAT_REASON_BUBBLE_MS = 4000;

/** 选目标模式下在弧形座位间移动焦点:按 DOM 序取相邻座位并环绕。
 *  ARC_PRESETS 中 i=0 为右侧下家、序号沿弧线向左递增 → ArrowLeft = 下一个座位,ArrowRight = 上一个。 */
function moveSeatFocus(from: HTMLElement, dir: -1 | 1): void {
  const arc = from.closest('[data-seat-arc]');
  if (!arc) return;
  const seats = Array.from(arc.querySelectorAll<HTMLElement>('[data-seat-arc-slot] > [data-seat-index]'));
  const cur = seats.indexOf(from);
  if (cur < 0 || seats.length === 0) return;
  seats[(cur + dir + seats.length) % seats.length].focus();
}

/** 卡上方名牌:横向暗条(宽=卡宽)。左:身份小方章 + 座号 + 玩家名,右:徽章组(我/回合/⛓/离线)。 */
interface SeatNamePlateProps {
  player: PlayerSeatProps['player'];
  index: number;
  /** 身份是否展示(父组件按 hideIdentity/视角/主公/死亡 汇总算好) */
  showIdentity: boolean;
  isCurrentPlayer: boolean;
  isPerspective: boolean;
  isChained: boolean;
  isDisconnected: boolean;
}

function SeatNamePlate({
  player,
  index,
  showIdentity,
  isCurrentPlayer,
  isPerspective,
  isChained,
  isDisconnected,
}: SeatNamePlateProps) {
  const identity = player.identity;
  return (
    <div className={cx(styles.seatNamePlate, isCurrentPlayer && styles.seatNamePlateActive)}>
      {showIdentity && identity ? (
        <span
          className={cx(
            styles.seatIdentityStamp,
            identityStampClass(identity, {
              lord: styles.seatIdentityLord,
              loyalist: styles.seatIdentityLoyalist,
              rebel: styles.seatIdentityRebel,
              renegade: styles.seatIdentityRenegade,
              hidden: styles.seatIdentityHidden,
            }),
          )}
        >
          {identity}
        </span>
      ) : (
        !showIdentity &&
        player.identityHidden !== false && <span className={cx(styles.seatIdentityStamp, styles.seatIdentityHidden)}>暗</span>
      )}
      <span className={styles.seatIndexBadge}>#{index + 1}</span>
      <span className={styles.seatName}>{player.name.slice(0, 6)}</span>
      <BadgeGroup
        classes={{
          group: styles.seatBadgeGroup,
          you: styles.youBadge,
          turn: styles.turnBadge,
          chain: styles.chainBadge,
          offline: styles.offlineBadge,
        }}
        isYou={isPerspective}
        isTurn={isCurrentPlayer}
        isChained={isChained}
        isOffline={isDisconnected}
      />
    </div>
  );
}

/** 竖版立绘卡本体:包裹层(体力珠列/漂浮数字锚点) + 卡面(立绘/左缘竖带/角标/死亡印章) + 状态类。 */
interface SeatCardBodyProps {
  player: PlayerSeatProps['player'];
  displayChar: PlayerSeatProps['player']['character'];
  charImg: string | null;
  faction: string;
  factionColor: string;
  isCurrentPlayer: boolean;
  isPerspective: boolean;
  isDead: boolean;
  isClickable: boolean;
  isChained: boolean;
  /** 该座次已被选为目标(selectedTargetNames 命中) */
  isTargeted: boolean;
  isTurnGlow: boolean;
  isDamaged: boolean;
  isHealed: boolean;
  needsTarget: boolean;
  seatDistance: number | null;
  untargetableReason: string | null;
  hpChange?: HpChangeNumber;
}

function SeatCardBody({
  player,
  displayChar,
  charImg,
  faction,
  factionColor,
  isCurrentPlayer,
  isPerspective,
  isDead,
  isClickable,
  isChained,
  isTargeted,
  isTurnGlow,
  isDamaged,
  isHealed,
  needsTarget,
  seatDistance,
  untargetableReason,
  hpChange,
}: SeatCardBodyProps) {
  return (
    // 卡本体包裹层:relative 锚点,承载骑右边的体力珠列与漂浮数字(不被卡本体 overflow 裁剪)
    <div
      className={cx(
        styles.seatCardWrap,
        isDamaged && styles.seatCardDamageOverlay,
        isHealed && styles.seatCardHealOverlay,
      )}
    >
      {/* 卡本体:竖版立绘填满 + 细金铜描边 + 外圈深色,状态类全部挂在此层 */}
      <div
        className={cx(
          styles.seatCard,
          isCurrentPlayer && styles.seatCardActive,
          isPerspective && styles.seatCardPerspective,
          isDead && styles.seatCardDead,
          isClickable && styles.seatCardTargetable,
          isChained && styles.seatCardChained,
          isTargeted && styles.seatCardTargetPulse,
          isTurnGlow && styles.turnGlowing,
        )}
      >
        {/* 武将立绘:object-fit cover 填满卡面;无素材/404 时回退势力色背景 */}
        <div className={cx(styles.seatCharImgWrap, !charImg && styles.seatCharImgWrapEmpty, isChained && styles.seatCharImgChained)} aria-hidden>
          {charImg && (
            <img
              className={cx(styles.seatCharImg, isDead && styles.seatCharImgDead)}
              src={charImg}
              alt=""
              loading="lazy"
              decoding="async"
              onError={hideImgOnError}
            />
          )}
        </div>
        {/* 卡内左缘竖带:顶部势力印章 + 中间竖排武将名 + 底部体力数字 */}
        <div className={styles.seatSideBand}>
          <span className={styles.seatFactionStamp} style={{ background: factionColor }}>
            {faction}
          </span>
          <span className={styles.seatCharName}>{displayChar || '未知'}</span>
          <span className={cx(styles.seatHpNumber, isDamaged && styles.hpFlash, isHealed && styles.hpHealFlash)}>
            {player.health}
          </span>
        </div>
        {/* 手牌数角标:卡内右下角小暗章(title 保留完整手牌信息;共享实现见 characterAnatomy) */}
        <HandCountChip className={styles.seatHandBadge} count={player.handCount} />
        {/* 选目标阶段距离角标:卡内左下角「距N」(仅 needsTarget 时上层传入) */}
        {needsTarget && seatDistance != null && (
          <span
            className={styles.seatDistanceBadge}
            title={`与你的距离: ${seatDistance}${untargetableReason ? `（${untargetableReason}）` : ''}`}
          >
            距 {seatDistance}
          </span>
        )}
        {/* 死亡印章:身份+阵亡 两行红字大印(立绘同时 grayscale),对齐官方「反贼/阵亡」印 */}
        {isDead && (
          <span className={styles.seatDeadStamp} aria-hidden>
            {player.identity ? (
              <>
                <i>{player.identity}</i>
                <i>阵亡</i>
              </>
            ) : (
              '亡'
            )}
          </span>
        )}
      </div>
      {/* 右缘体力珠列:垂直排列,骑在卡右边框上;空珠(已损失)在上,满珠在下按余量分色
          (缩放/分色的共享实现见 HpBeadColumn) */}
      <HpBeadColumn
        className={styles.seatHpBeadCol}
        maxHealth={player.maxHealth}
        health={player.health}
      />
      {/* 体力变化漂浮数字:伤害「-N」红 / 回血「+N」绿,上浮渐隐(动画状态由 useAnimationState 定时清除) */}
      {hpChange && <HpFloatNumber hpChange={hpChange} variant="seat" />}
    </div>
  );
}

/** 卡下小标签行:装备 / 判定 / 技能 chips / 标记(每行独立、紧凑)。 */
function SeatLabelRows({
  player,
  cardMap,
}: {
  player: PlayerSeatProps['player'];
  cardMap: PlayerSeatProps['cardMap'];
}) {
  return (
    <div className={styles.seatLabelCol}>
      {/* 装备行:暗条 chip + 图标 + 牌名 + 花色点数 */}
      {Object.keys(player.equipment).length > 0 && (
        <div className={styles.equipRow}>
          {Object.entries(player.equipment).map(([slot, cardId]) => {
            const card = cardMap[cardId];
            const icon = EQUIP_SLOT_ICON[slot as EquipSlot] ?? '💎';
            const suitColor = SUIT_COLOR[card?.suit ?? '♠'] ?? '#ccc';
            return (
              <span
                key={slot}
                title={
                  card
                    ? `${card.name}（${slot}）${card.description ? `\n${card.description}` : ''}`
                    : String(cardId)
                }
              >
                {icon}
                {card?.name ?? cardId}
                {card && (
                  <span style={{ color: suitColor }}>
                    {card.rank}
                    {card.suit}
                  </span>
                )}
              </span>
            );
          })}
        </div>
      )}
      {/* 判定区(延时锦囊):紫边 chip(共享实现见 characterAnatomy.JudgeTagRow) */}
      <JudgeTagRow
        cardIds={player.pendingTricks ?? []}
        cardMap={cardMap}
        classes={{ row: styles.judgeRow, label: styles.judgeRowLabel, tag: styles.judgeTag }}
      />
      {/* 技能 chips:暗底金字小圆角 */}
      {(() => {
        // 过滤默认/装备技能;非主公隐藏主公技(共享逻辑见 utils/skillDisplay)
        const seatVisibleSkills = visibleSkillsOf(player);
        if (seatVisibleSkills.length === 0) return null;
        return (
          <div className={styles.skillRow}>
            {seatVisibleSkills.map((s) => (
              // 描述按原 id(s)查询;展示名去前导"界"
              <SkillTag key={s} name={displaySkillName(s)} description={getSkillDescription(s)} className={styles.skillTag} />
            ))}
          </div>
        );
      })()}
      {/* 标记行:原始 id(`技能名/属性:N`)聚合为「属性 ×N」徽章,明细进 tooltip */}
      {(() => {
        const badges = groupDisplayMarks(player.marks);
        if (badges.length === 0) return null;
        return (
          <div className={styles.markRow}>
            {badges.map((b) => (
              <span key={b.key} className={styles.markTag} title={b.title}>
                {b.label}
              </span>
            ))}
          </div>
        );
      })()}
    </div>
  );
}

/** 头像位装备槽小图标:EQUIP_SLOT_ICON 的马是「🐎-」「🐎+」三字,头像位一行放不下
 *  五个槽,这里改用「−马」「+马」。 */
const SEAT_CHIP_EQUIP_ICON: Record<EquipSlot, string> = {
  武器: EQUIP_SLOT_ICON.武器,
  防具: EQUIP_SLOT_ICON.防具,
  进攻马: '−马',
  防御马: '+马',
  宝物: EQUIP_SLOT_ICON.宝物,
};

/** 紧凑档头像位(手机横屏)的视觉子块:小立绘 + 四行信息(身份章·玩家名 / 武将名·座号 /
 *  体力·手牌数·徽章·距离 / 判定区·装备槽)。交互(点按/键盘/原因气泡)在 PlayerSeatView
 *  根节点,与桌面座位卡共用同一套 activate;状态类(回合金边/已选目标/阵亡…)也挂在根节点。 */
interface SeatChipProps {
  player: PlayerSeatProps['player'];
  index: number;
  cardMap: PlayerSeatProps['cardMap'];
  showIdentity: boolean;
  isCurrentPlayer: boolean;
  isChained: boolean;
  isDisconnected: boolean;
  isDead: boolean;
  /** 刚受到伤害 / 刚回复体力:体力数字红 / 绿闪烁(与桌面座位卡体力数字同款) */
  isDamaged: boolean;
  isHealed: boolean;
  displayChar: string | undefined;
  charImg: string | null;
  factionColor: string;
  needsTarget: boolean;
  seatDistance: number | null;
}

function SeatChip({
  player,
  index,
  cardMap,
  showIdentity,
  isCurrentPlayer,
  isChained,
  isDisconnected,
  isDead,
  isDamaged,
  isHealed,
  displayChar,
  charImg,
  factionColor,
  needsTarget,
  seatDistance,
}: SeatChipProps) {
  const identity = player.identity;
  // 体力色档与体力珠同判据(>50% 绿 / >25% 黄 / ≤25% 红)
  const hpHue = hpBeadHue(player.health, player.maxHealth);
  // 判定区小章:取牌名首字(乐 / 兵 / 电),完整牌名进详情弹层
  const judgeTags = (player.pendingTricks ?? []).map((cardId) => ({
    cardId,
    label: (cardMap[cardId]?.name ?? cardId).slice(0, 1),
  }));
  return (
    <>
      <div
        className={cx(styles.seatChipPortrait, !charImg && styles.seatCharImgWrapEmpty)}
        aria-hidden
      >
        {charImg && (
          <img
            className={cx(
              styles.seatChipPortraitImg,
              isDead && styles.seatCharImgDead,
              isChained && styles.seatCharImgChained,
            )}
            src={charImg}
            alt=""
            loading="lazy"
            decoding="async"
            onError={hideImgOnError}
          />
        )}
        {isDead && <span className={styles.seatChipDeadStamp}>阵亡</span>}
      </div>
      <div className={styles.seatChipInfo}>
        <div className={styles.seatChipRow}>
          {showIdentity && identity ? (
            <span
              className={cx(
                styles.seatIdentityStamp,
                identityStampClass(identity, {
                  lord: styles.seatIdentityLord,
                  loyalist: styles.seatIdentityLoyalist,
                  rebel: styles.seatIdentityRebel,
                  renegade: styles.seatIdentityRenegade,
                  hidden: styles.seatIdentityHidden,
                }),
              )}
            >
              {identity}
            </span>
          ) : (
            !showIdentity &&
            player.identityHidden !== false && (
              <span className={cx(styles.seatIdentityStamp, styles.seatIdentityHidden)}>暗</span>
            )
          )}
          <span className={styles.seatChipName}>{player.name.slice(0, 8)}</span>
        </div>
        <div className={styles.seatChipRow}>
          <span className={styles.seatChipChar} style={{ color: factionColor }}>
            {displayChar ?? '未知'}
          </span>
          <span className={styles.seatChipIndex}>#{index + 1}</span>
        </div>
        <div className={styles.seatChipRow}>
          <span
            className={cx(
              hpHue === 'green'
                ? styles.seatChipHpGreen
                : hpHue === 'yellow'
                  ? styles.seatChipHpYellow
                  : styles.seatChipHpRed,
              isDamaged && styles.hpFlash,
              isHealed && styles.hpHealFlash,
            )}
          >
            {player.health}
            <i>/{player.maxHealth}</i>
          </span>
          <HandCountChip className={styles.seatChipHand} count={player.handCount} />
          <BadgeGroup
            classes={{
              group: styles.seatChipBadgeGroup,
              you: styles.youBadge,
              turn: styles.turnBadge,
              chain: styles.chainBadge,
              offline: styles.offlineBadge,
            }}
            isYou={false}
            isTurn={isCurrentPlayer}
            isChained={isChained}
            isOffline={isDisconnected}
          />
          {needsTarget && seatDistance != null && (
            <span className={styles.seatChipDistance}>距 {seatDistance}</span>
          )}
        </div>
        {/* 判定区排在装备槽之前:选目标时乐不思蜀/兵粮寸断比宝物更要紧(行尾溢出的只会是宝物) */}
        <div className={cx(styles.seatChipRow, styles.seatChipGearRow)}>
          {judgeTags.map((tag) => (
            <span key={tag.cardId} className={styles.seatChipJudge}>
              {tag.label}
            </span>
          ))}
          {EQUIP_SLOT_ORDER.map((slot) => {
            const cardId = player.equipment[slot];
            return (
              <span
                key={slot}
                className={cx(styles.seatChipEquip, !cardId && styles.seatChipEquipEmpty)}
                title={cardId ? `${cardMap[cardId]?.name ?? cardId}（${slot}）` : `${slot}:无`}
              >
                {SEAT_CHIP_EQUIP_ICON[slot]}
              </span>
            );
          })}
        </div>
      </div>
    </>
  );
}

function PlayerSeatViewImpl({
  player,
  index,
  cardMap,
  isCurrentPlayer,
  isPerspective,
  needsTarget,
  isTargetable,
  selectedTargetNames = [],
  onTargetClick,
  onSeatDoubleClick,
  isDamaged = false,
  damageVersion = 0,
  isHealed = false,
  healVersion = 0,
  hpChange,
  isTurnGlow = false,
  hideIdentity = true,
  isDisconnected = false,
  seatDistance = null,
  untargetableReason = null,
  isTabStop = false,
  onSeatFocus,
  compact = false,
  onSeatInspect,
}: PlayerSeatProps) {
  useSkillDescReady(); // 技能模块加载后重渲染,确保 title 中 getSkillDescription 命中
  const isDead = isPlayerDead(player);
  // 横置(铁索连环):marks 含 'chained' —— 卡边框铁链光泽 + 立绘冷色调 + 连环徽章
  const isChained = isPlayerChained(player);
  const isClickable = needsTarget && !isDead && isTargetable;
  // 选目标阶段:不可选的活座位置灰(距离外/不满足槽位条件),与可选座位形成对比
  const isUntargetable = needsTarget && !isDead && !isTargetable;
  // 势力信息(与视角大卡/选将遮罩共享派生,见 utils/characterVisuals)
  const displayChar = player.character;
  const { faction, factionColor, charImg } = getCharacterCardVisuals(displayChar);
  const isSelected = selectedTargetNames.includes(player.name);

  // 身份(debug 模式非视角/非主公/未死亡时隐藏,显示「暗」章)
  const showIdentity =
    !!player.identity &&
    (!hideIdentity || isPerspective || player.identity === '主公' || !player.alive);

  // 不可选原因:读屏经 aria-describedby 始终可读;触屏/键盘点按座位时另以气泡显示(再次点按或数秒后消失)
  const reasonId = useId();
  const reasonText = isUntargetable ? (untargetableReason ?? '当前不可选择') : null;
  // 气泡绑定「原因文本」:原因变化 / 退出选目标模式后旧气泡自动失效,无需 effect 重置
  const [bubbleReason, setBubbleReason] = useState<string | null>(null);
  const showBubble = reasonText !== null && bubbleReason === reasonText;
  useEffect(() => {
    if (bubbleReason === null) return;
    const timer = setTimeout(() => setBubbleReason(null), SEAT_REASON_BUBBLE_MS);
    return () => clearTimeout(timer);
  }, [bubbleReason]);

  // 单击 / 键盘 Enter·Space 共用:可选 → 选目标;不可选 → 显示原因气泡(不再毫无反馈);
  // 紧凑档下不在选目标模式时 → 查看详情(头像位上没有装备牌名/技能描述)
  const activate = () => {
    if (isUntargetable) {
      setBubbleReason((prev) => (prev === reasonText ? null : reasonText));
      return;
    }
    if (bubbleReason !== null) setBubbleReason(null);
    if (isClickable) onTargetClick(player.name);
    else if (compact) onSeatInspect?.(index);
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    // 座位内目前无其他可聚焦元素;守卫避免未来内嵌控件时误触发
    if (e.target !== e.currentTarget) return;
    if (e.key === 'Enter' || e.key === ' ') {
      if (e.repeat) return;
      // Shift+Enter = 双击的键盘等价(查看详情 / 切换视角)
      if (e.key === 'Enter' && e.shiftKey && onSeatDoubleClick) {
        e.preventDefault();
        e.stopPropagation();
        onSeatDoubleClick(index);
        return;
      }
      // 非选目标模式的座位:桌面档没有单击行为——不吞键,Enter/Space 留给全局快捷键
      // (出牌 / 不回应);紧凑档可查看详情,吞键
      if (!needsTarget && !compact) return;
      e.preventDefault();
      e.stopPropagation(); // 选目标模式下焦点在座位上时座位优先于全局快捷键
      activate();
      return;
    }
    if (!needsTarget) return;
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault();
      moveSeatFocus(e.currentTarget, e.key === 'ArrowLeft' ? 1 : -1);
    }
  };

  // 读屏名称(替代/补充原生 title):名字、体力/上限、手牌数、与本视角的距离(沿用角标 title 文案)
  const seatLabel = [
    // 紧凑档头像位上武将名与玩家名并列可见,读屏名称一并给出
    compact && displayChar ? `${displayChar}(${player.name})` : player.name,
    `体力 ${player.health}/${player.maxHealth}`,
    `手牌: ${player.handCount}`,
    isDead ? '已阵亡' : null,
    needsTarget && seatDistance != null ? `与你的距离: ${seatDistance}` : null,
  ]
    .filter(Boolean)
    .join('，');

  return (
    <>
      <div
        className={cx(
          compact ? styles.seatChip : styles.seatRoot,
          // ── 以下为座位卡 / 头像位共用的状态类 ──
          isUntargetable && styles.seatCardUntargetable,
          isDisconnected && styles.seatCardDisconnected,
          isDamaged && styles.seatShaking,
          // ── 头像位:桌面档挂在卡本体(seatCard)上的状态类改挂根节点 ──
          compact && isCurrentPlayer && styles.seatChipActive,
          compact && isClickable && styles.seatChipTargetable,
          compact && isSelected && styles.seatChipTargeted,
          compact && isDead && styles.seatCardDead,
          compact && isChained && styles.seatCardChained,
          compact && isTurnGlow && styles.turnGlowing,
          compact && isDamaged && styles.seatCardDamageOverlay,
          compact && isHealed && styles.seatCardHealOverlay,
        )}
        role="button"
        tabIndex={isTabStop ? 0 : -1}
        aria-label={seatLabel}
        aria-pressed={needsTarget ? isSelected : undefined}
        aria-disabled={isUntargetable || undefined}
        aria-describedby={reasonText !== null ? reasonId : undefined}
        data-player-name={player.name}
        data-seat-index={index}
        key={damageVersion > 0 || healVersion > 0 ? `dmg-${damageVersion}-heal-${healVersion}` : undefined}
        style={{ '--faction-color': factionColor } as React.CSSProperties}
        onClick={activate}
        onDoubleClick={() => onSeatDoubleClick?.(index)}
        onKeyDown={handleKeyDown}
        onFocus={(e) => {
          if (e.target === e.currentTarget) onSeatFocus?.(index);
        }}
        // 选目标阶段不可选时给出原因(原生 title 悬停提示;读屏读 aria-describedby,触屏看气泡)
        title={isUntargetable && untargetableReason ? `不可选择：${untargetableReason}` : undefined}
      >
        {compact ? (
          <>
            <SeatChip
              player={player}
              index={index}
              cardMap={cardMap}
              showIdentity={showIdentity}
              isCurrentPlayer={isCurrentPlayer}
              isChained={isChained}
              isDisconnected={isDisconnected}
              isDead={isDead}
              isDamaged={isDamaged}
              isHealed={isHealed}
              displayChar={displayChar}
              charImg={charImg}
              factionColor={factionColor}
              needsTarget={needsTarget}
              seatDistance={seatDistance}
            />
            {hpChange && <HpFloatNumber hpChange={hpChange} variant="seat" />}
          </>
        ) : (
          <>
        {/* 卡上方名牌:身份章 + 座号 + 玩家名 + 徽章组(我/回合/⛓/离线) */}
        <SeatNamePlate
          player={player}
          index={index}
          showIdentity={showIdentity}
          isCurrentPlayer={isCurrentPlayer}
          isPerspective={isPerspective}
          isChained={isChained}
          isDisconnected={isDisconnected}
        />
        {/* 竖版立绘卡本体 + 右缘体力珠列 + 漂浮数字 */}
        <SeatCardBody
          player={player}
          displayChar={displayChar}
          charImg={charImg}
          faction={faction}
          factionColor={factionColor}
          isCurrentPlayer={isCurrentPlayer}
          isPerspective={isPerspective}
          isDead={isDead}
          isClickable={isClickable}
          isChained={isChained}
          isTargeted={isSelected}
          isTurnGlow={isTurnGlow}
          isDamaged={isDamaged}
          isHealed={isHealed}
          needsTarget={needsTarget}
          seatDistance={seatDistance}
          untargetableReason={untargetableReason}
          hpChange={hpChange}
        />
        {/* 卡下小标签行:装备 / 判定 / 技能 chips / 标记 */}
        <SeatLabelRows player={player} cardMap={cardMap} />
          </>
        )}
      </div>
      {/* 不可选原因气泡:与座位根节点同为座位槽位子元素,避免被根节点的置灰(opacity/filter)一起压暗;
          hidden 时读屏仍可经 aria-describedby 读到 */}
      {reasonText !== null && (
        <span id={reasonId} className={styles.seatReasonBubble} hidden={!showBubble}>
          不可选择：{reasonText}
        </span>
      )}
    </>
  );
}
/**
 * React.memo 自定义比较器:
 * WebSocket view 更新会创建全新的 view/player 对象引用,默认浅比较无法拦截。
 * 本比较器逐字段检查影响渲染的 primitive props + player 可见字段,
 * cardMap 查找(cardId → 不可变 Card)无需比较——cardId 不变则卡片显示不变。
 * 函数 props(onTargetClick/onSeatDoubleClick)依赖父组件 useCallback 保持稳定引用。
 */
function playerSeatPropsEqual(prev: PlayerSeatProps, next: PlayerSeatProps): boolean {
  return (
    // primitive props
    prev.index === next.index &&
    prev.isCurrentPlayer === next.isCurrentPlayer &&
    prev.isPerspective === next.isPerspective &&
    prev.needsTarget === next.needsTarget &&
    prev.isTargetable === next.isTargetable &&
    prev.isDamaged === next.isDamaged &&
    prev.damageVersion === next.damageVersion &&
    prev.isHealed === next.isHealed &&
    prev.healVersion === next.healVersion &&
    prev.hpChange?.kind === next.hpChange?.kind &&
    prev.hpChange?.amount === next.hpChange?.amount &&
    prev.hpChange?.version === next.hpChange?.version &&
    prev.isTurnGlow === next.isTurnGlow &&
    prev.hideIdentity === next.hideIdentity &&
    prev.isDisconnected === next.isDisconnected &&
    prev.seatDistance === next.seatDistance &&
    prev.untargetableReason === next.untargetableReason &&
    prev.isTabStop === next.isTabStop &&
    prev.compact === next.compact &&
    // 函数 props（引用相等，依赖父组件 useCallback / useEventCallback）
    prev.onTargetClick === next.onTargetClick &&
    prev.onSeatDoubleClick === next.onSeatDoubleClick &&
    prev.onSeatFocus === next.onSeatFocus &&
    prev.onSeatInspect === next.onSeatInspect &&
    // selectedTargetNames: string[]
    shallowArrayEqual(prev.selectedTargetNames ?? [], next.selectedTargetNames ?? []) &&
    // player 可见字段（view.cardMap 查找确定性，无需比较 view）
    playerVisibleEqual(prev.player, next.player)
  );
}

export const PlayerSeatView = memo(PlayerSeatViewImpl, playerSeatPropsEqual);

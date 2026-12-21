// src/client/components/PlayerCardLarge.tsx
// 视角玩家角色大卡(底栏右下,官方 OL 竖版武将卡形态):
// 立绘填满 + 左缘竖带(身份章/竖排武将名/体力数字)+ 右缘骑边体力珠列 +
// 底部紧凑技能按钮排(判定/手牌角标随排)。DOM 位置仍在 bottomLayout 内 stretch。
// 从 GameView.tsx 抽出的纯展示组件——内部无状态,所有数据/回调由父组件传入。
// 共享数据(view/perspectiveIdx/canOperate/skillActions)来自 GameViewCtx,专属数据仍走
// props。为保留 memo comparator 采用「context 消费壳 + 内部 memo impl」模式。
import { memo } from 'react';
import { cx } from '@linaria/core';
import * as styles from './gameViewStyles';
import { HpBeadColumn } from './HpBeadColumn';
import type { GameView, Json } from '../../engine/types';
import type { SkillActionDef } from '../skillActionRegistry';
import {
  isFreePlayWindow,
  skillActionVariants,
  hasBlockingPending,
  triggerableActionsOf,
} from '../../gameview/gameViewHelpers';
import { skillVariantKey } from '../hooks/usePlayInteraction/actionIndex';
import { getSkillDescription } from '../../engine/skills/lifecycle';
import { useSkillDescReady } from '../hooks/useSkillDescReady';
import type { HpChangeNumber } from '../hooks/useAnimationState';
import { SkillTag } from './SkillTooltip';
import { playerVisibleEqual, shallowArrayEqual } from '../utils/memo';
import { displaySkillName, visibleSkillsOf } from '../utils/skillDisplay';
import {
  getCharacterCardVisuals,
  hideImgOnError,
  identityStampClass,
} from '../utils/characterVisuals';
import { HpFloatNumber } from '../utils/HpFloatNumber';
import { isPlayerChained, isPlayerDead } from '../utils/characterDerived';
import { BadgeGroup, HandCountChip, JudgeTagRow } from './characterAnatomy';
import { useGameView } from './GameViewCtx';

export interface PlayerCardLargeProps {
  /** viewer 座次(用于显示「我」徽章) */
  viewer: number;
  /** 技能按钮激活键(`skillId:actionType#变体下标`,由动作索引派生,内容可比)。
   *  按钮可点的唯一判据:引擎不接受的动作/变体没有键 → 不渲染可点按钮。 */
  activeSkillKeys: readonly string[];
  /** 动画状态(体力闪烁) */
  damageFlashIndices: Map<number, number>;
  /** 回血动画状态(绿色闪烁) */
  healFlashIndices: Map<number, number>;
  /** 刚发生的体力变化(伤害 -N 红 / 回血 +N 绿 漂浮数字,动画期间存在) */
  hpChange?: HpChangeNumber;
  /** 是否当前回合(用于「回合」徽章) */
  isPerspectiveTurn: boolean;
  /** 点击技能按钮(武将技/装备技统一入口)。
   *  extraParams:按钮变体参数(强袭 selectTarget 的代价 cost 等),与 prompt 声明的
   *  paramVariants 一一对应;无变体时缺省 {}。 */
  onSkillAction: (action: SkillActionDef, extraParams?: Record<string, Json>) => void;
}

/** 内部 memo impl 的 props(含从 context 转发下来的共享字段)。 */
interface PlayerCardLargeImplProps extends PlayerCardLargeProps {
  /** 视角玩家在 view.players 中的下标 */
  perspectiveIdx: number;
  /** 引擎视图(取 players[perspectiveIdx] / cardMap / phase) */
  view: GameView;
  /** 是否可操作(debug 模式恒 true) */
  canOperate: boolean;
  /** 已注册的技能前端 actions(技能按钮 + 装备技能按钮) */
  skillActions: SkillActionDef[];
}

/** 技能按钮样式变体 → className 后缀 */
function skillBtnVariant(style: string | undefined): string {
  if (style === 'danger') return styles.skillBtnDanger;
  if (style === 'primary') return styles.skillBtnPrimary;
  return '';
}

export function PlayerCardLargeImpl({
  perspectiveIdx,
  viewer,
  view,
  activeSkillKeys,
  damageFlashIndices,
  healFlashIndices,
  hpChange,
  canOperate,
  isPerspectiveTurn,
  skillActions,
  onSkillAction,
}: PlayerCardLargeImplProps) {
  useSkillDescReady(); // 技能模块加载后重渲染,确保 title 中 getSkillDescription 命中
  const p = view.players[perspectiveIdx];
  if (!p) return null;

  const isDead = isPlayerDead(p);
  // 横置(铁索连环):marks 含 'chained' —— 大卡给出铁链光泽 + 连环徽章
  const isChained = isPlayerChained(p);
  // 势力信息(与座位卡/选将遮罩共享派生,见 utils/characterVisuals)
  const { factionColor, charImg } = getCharacterCardVisuals(p.character);
  const identity = p.identity;
  // 技能列表(过滤默认技能与装备技能;非主公隐藏主公技,见 utils/skillDisplay)
  const visibleSkills = visibleSkillsOf(p);
  // 主动技(confirm/choosePlayer/selectTarget/转化类/distribute)渲染为可点按钮。
  // 白名单与无头枚举共享 isTriggerablePromptType:selectTarget 型(挑衅/反间/强袭/
  // 攻心/雄乱/界翦灭/界势斩/界解烦/界献州)此前被漏掉 → 整类技能在浏览器里无按钮、
  // 无法发动(与 distribute 漏网同因);转化类(useCard/useCardAndTarget 携带
  // transform)与 distribute 仅浏览器纳入(需要按钮进入转化选牌/分配模式,无头侧
  // 各有独立枚举器)。
  // 过滤本体与 memo comparator 共用 triggerableActionsOf(白名单只有一处)
  const triggerableActions = triggerableActionsOf(skillActions);
  // 技能按钮显隐:由动作索引派生。激活 = 索引里有该「技能×变体」的条目(枚举器已按
  // activeWhen / 合法目标 / 代价牌三重过滤),不再在组件里调 isActiveAction 二次判定。
  // canOperate(debug 可操作性开关)作为外层闸门。
  const isVariantActive = (a: SkillActionDef, variantIndex: number) =>
    canOperate && activeSkillKeys.includes(skillVariantKey(a, variantIndex));
  // 「原则上可操作」场景:自由出牌窗口(自己回合+出牌阶段+无阻塞 pending),与
  // defaultPlayActive 缺省条件集一致。该窗口内 btn 存在但不激活(限一次已用/activeWhen
  // 不满足)→ 渲染置灰禁用按钮而非被动标签,让玩家能区分「已用/条件不满足」与「技能不存在」;
  // 其余场景(别人回合等)维持被动标签。
  const inFreePlayWindow =
    canOperate &&
    isFreePlayWindow({
      isMyTurn: isPerspectiveTurn,
      phase: view.phase,
      pending: view.pending,
      hasOtherBlockingPending: view.hasOtherBlockingPending,
    });
  // 身份小方章(左缘竖带顶部):主公金/忠臣蓝/反贼红/内奸紫
  // (身份→样式映射的共享逻辑见 utils/characterVisuals;大卡非四身份走 base 无追加样式)
  const identityBadgeClass = identityStampClass(identity, {
    lord: styles.playerCardStampLord,
    loyalist: styles.playerCardStampLoyalist,
    rebel: styles.playerCardStampRebel,
    renegade: styles.playerCardStampRenegade,
    hidden: '',
  });

  return (
    <>
      {/* 武将立绘:填满大卡(自身圆角裁剪);无素材/404 时回退势力色背景 */}
      <div
        className={styles.playerCardPortrait}
        style={{ '--faction-color': factionColor } as React.CSSProperties}
        aria-hidden
      >
        {charImg && (
          <img
            className={cx(styles.playerCardPortraitImg, isDead && styles.playerCardPortraitDead)}
            src={charImg}
            alt=""
            loading="lazy"
            decoding="async"
            onError={hideImgOnError}
          />
        )}
      </div>
      {/* 右缘体力珠列:垂直排列,骑在卡右边框上;空珠(已损失)在上,满珠在下按余量分色
          (缩放/分色的共享实现见 HpBeadColumn) */}
      <HpBeadColumn
        className={styles.playerCardHpBeadCol}
        maxHealth={p.maxHealth}
        health={p.health}
      />
      {/* 文字内容层:名牌横条(上) + 左缘竖带 + 底部紧凑技能排;中部透出立绘 */}
      <div className={cx(styles.playerCardContent, isChained && styles.playerCardChained)}>
      {/* 体力变化漂浮数字:伤害「-N」红 / 回血「+N」绿,上浮渐隐(动画状态由 useAnimationState 定时清除) */}
      {hpChange && <HpFloatNumber hpChange={hpChange} variant="large" />}
      {/* 名牌横条(卡顶):玩家名 + 徽章组(我/回合/⛓) */}
      <div
        className={styles.playerCardHeader}
        style={{ '--faction-color': factionColor } as React.CSSProperties}
        data-player-name={p.name}
      >
        <div className={styles.playerCardHeaderTop}>
          <span className={styles.playerCardName}>{p.name}</span>
          <BadgeGroup
            classes={{
              group: styles.playerCardBadges,
              you: styles.playerCardBadgeYou,
              turn: styles.playerCardBadgeTurn,
              chain: styles.playerCardBadgeChain,
              offline: '',
            }}
            isYou={perspectiveIdx === viewer}
            isTurn={isPerspectiveTurn}
            isChained={isChained}
          />
        </div>
      </div>
      {/* 卡内左缘竖带:身份章 + 竖排武将名 + 体力数字 */}
      <div className={styles.playerCardSideBand}>
        {identity && (
          <span className={cx(styles.playerCardStampBase, identityBadgeClass)}>{identity}</span>
        )}
        <span className={styles.playerCardChar}>{p.character || '未知'}</span>
        <span
          className={cx(
            styles.playerCardHpNumber,
            damageFlashIndices.has(perspectiveIdx) && styles.hpFlash,
            healFlashIndices.has(perspectiveIdx) && styles.hpHealFlash,
          )}
        >
          {p.health}
        </span>
      </div>
      {/* 死亡「亡」印章:旋转红字大印(立绘同时 grayscale) */}
      {isDead && (
        <span className={styles.playerCardDeadStamp} aria-hidden>
          亡
        </span>
      )}
      {/* 卡底部紧凑区:技能按钮排 + 判定行 + 手牌角标(官方为暗色小牌叠放) */}
      <div className={styles.playerCardBottom}>
      {/* 技能区:被动为标签,可主动点击的为按钮 */}
      {visibleSkills.length > 0 && (
        <div className={styles.playerCardSkillRow}>
          {visibleSkills.map((s) => {
            const btns = triggerableActions.filter((a) => a.skillId === s);
            const btn = btns[0];
            // 描述/资源按原 id(s)查询;展示名去前导"界"
            const desc = getSkillDescription(s) ?? btn?.prompt.title;
            const display = displaySkillName(s);
            // 变体展开:selectTarget + paramVariants(强袭代价)每个变体一个按钮,
            // 点击时把变体 params 一并提交;无变体时退化为单个按钮(label 为空)。
            // 同 skillId 多 action(界父魂 transform+武圣transform、界矫诏/界渐营 每个声明名
            // 一个 action)时,变体自身无 label 的(useCard/useCardAndTarget 类恒空)用
            // action 自己的 label(或 actionType)作变体名,保证按钮可区分、key 唯一。
            const variants = btns.flatMap((a) =>
              skillActionVariants(a).map((v, variantIndex) => ({
                ...v,
                action: a,
                variantIndex,
                label: v.label || (btns.length > 1 ? a.label || a.actionType : ''),
              })),
            );
            const activeVariants = variants.filter((v) => isVariantActive(v.action, v.variantIndex));
            if (activeVariants.length > 0) {
              const inactiveVariants = variants.filter(
                (v) => !isVariantActive(v.action, v.variantIndex),
              );
              const descOf = (label: string, own?: string) =>
                own ?? (label ? `${desc ?? ''}(${label})` : desc);
              return [
                ...activeVariants.map((v) => (
                  <SkillTag
                    key={v.label ? `${s}:${v.label}` : s}
                    as="button"
                    name={display}
                    description={descOf(v.label, v.description)}
                    className={cx(styles.skillBtn, skillBtnVariant(v.action.style))}
                    onClick={() => onSkillAction(v.action, v.params)}
                  >
                    {v.label
                      ? // label 已含展示名前缀(界矫诏 '矫诏·杀')时不重复拼接
                        v.label.startsWith(display)
                        ? v.label
                        : `${display}·${v.label}`
                      : undefined}
                  </SkillTag>
                )),
                // 索引里没有条目的变体 = 引擎此刻不接受(无合法目标 / 缺少代价牌 / 该方向
                // 未激活):不渲染可点按钮,仅置灰并给出原因(如强袭无武器时的「弃一张武器牌」)。
                // 全部变体不可用时落到下方单个置灰技能按钮。
                ...(inFreePlayWindow
                  ? inactiveVariants.map((v) => (
                      <SkillTag
                        key={`${v.label ? `${s}:${v.label}` : s}:off`}
                        as="button"
                        name={display}
                        description={descOf(v.label, v.description)}
                        className={cx(styles.skillBtn, styles.skillBtnDisabled)}
                        disabled
                        title="当前不可发动（无合法目标或缺少代价牌）"
                      >
                        {v.label
                          ? v.label.startsWith(display)
                            ? v.label
                            : `${display}·${v.label}`
                          : undefined}
                      </SkillTag>
                    ))
                  : []),
              ];
            }
            if (btn && inFreePlayWindow) {
              // 细分禁用原因:限一次技能已发动(turnUsage 投影) vs 其他条件不满足
              const usedThisTurn = !!p.turnUsage?.[`${s}/usedThisTurn`];
              const disabledTitle = usedThisTurn
                ? '本回合已发动过（每回合限一次）'
                : '当前条件不满足（阶段/体力/目标等限制）';
              return (
                <SkillTag
                  key={s}
                  as="button"
                  name={display}
                  description={desc}
                  className={cx(styles.skillBtn, styles.skillBtnDisabled)}
                  disabled
                  title={disabledTitle}
                />
              );
            }
            return (
              <SkillTag
                key={s}
                name={display}
                description={desc}
                className={styles.playerCardSkillTag}
              />
            );
          })}
        </div>
      )}
      {/* 判定区(延时锦囊):共享实现见 characterAnatomy.JudgeTagRow */}
      <JudgeTagRow
        cardIds={p.pendingTricks ?? []}
        cardMap={view.cardMap}
        classes={{
          row: styles.playerCardJudgeRow,
          label: styles.playerCardJudgeLabel,
          tag: styles.playerCardJudgeTag,
        }}
      />
      {/* 手牌数角标(共享实现见 characterAnatomy) */}
      <HandCountChip className={styles.playerCardHandChip} count={p.handCount} />
      </div>
      </div>
    </>
  );
}

type Player = GameView['players'][number];

/** 技能按钮禁用文案读 `turnUsage['<技能>/usedThisTurn']`(见上方禁用分支)。
 *  共享的 playerVisibleEqual 不比较 turnUsage:该对象由 projectPlayer 用
 *  Object.fromEntries 每条消息重建,引用比较必然失败;而座位卡不读 turnUsage,
 *  塞进共享函数只会无谓压低座位卡命中率。此处只比技能自身的标记——技能集合由
 *  playerVisibleEqual 保证相同,其余 turnUsage 键由 activeSkillKeys 覆盖。 */
function usedThisTurnEqual(a: Player, b: Player): boolean {
  const aUsage = a.turnUsage;
  const bUsage = b.turnUsage;
  if (aUsage === bUsage) return true;
  for (const skill of a.skills) {
    const key = `${skill}/usedThisTurn`;
    if (!!aUsage?.[key] !== !!bUsage?.[key]) return false;
  }
  return true;
}

/** memo: 角色大卡只在玩家可见字段/技能可用性/动画/操作权限变化时重渲染 */
function playerCardLargePropsEqual(
  prev: PlayerCardLargeImplProps,
  next: PlayerCardLargeImplProps,
): boolean {
  const prevP = prev.view.players[prev.perspectiveIdx];
  const nextP = next.view.players[next.perspectiveIdx];
  if (!prevP || !nextP) return prevP === nextP;
  const fieldsEqual =
    prev.perspectiveIdx === next.perspectiveIdx &&
    prev.viewer === next.viewer &&
    prev.canOperate === next.canOperate &&
    prev.isPerspectiveTurn === next.isPerspectiveTurn &&
    prev.damageFlashIndices.has(prev.perspectiveIdx) ===
      next.damageFlashIndices.has(next.perspectiveIdx) &&
    prev.healFlashIndices.has(prev.perspectiveIdx) ===
      next.healFlashIndices.has(next.perspectiveIdx) &&
    prev.hpChange?.kind === next.hpChange?.kind &&
    prev.hpChange?.amount === next.hpChange?.amount &&
    prev.hpChange?.version === next.hpChange?.version &&
    prev.onSkillAction === next.onSkillAction &&
    // skillActions:引用比较(useSkillActions 已 useMemo)
    prev.skillActions === next.skillActions &&
    // 玩家可见字段
    playerVisibleEqual(prevP, nextP) &&
    // 技能可用性依赖 phase + turn vars
    prev.view.phase === next.view.phase &&
    // 以及阻塞型 pending 的有无(自由出牌窗口开合,驱动按钮↔标签/置灰切换;
    // 含他人/广播阻塞 pending 视图投影 hasOtherBlockingPending)
    hasBlockingPending(prev.view.pending, prev.view.hasOtherBlockingPending) ===
      hasBlockingPending(next.view.pending, next.view.hasOtherBlockingPending);
  if (!fieldsEqual) return false;
  // 以下两项比较「派生状态」:比逐字段贵,故放在所有廉价比较之后短路。
  // - usedThisTurn:禁用按钮 title 的唯一输入(turnUsage 不在 playerVisibleEqual 内)
  // - activeSkillKeys:激活态由父组件从动作索引派生(内容可比的数组),与 activeWhen 的
  //   读取面无关——逐字段枚举 view 必然漏,比较键集合天然覆盖新增的 activeWhen。
  return (
    usedThisTurnEqual(prevP, nextP) &&
    shallowArrayEqual(prev.activeSkillKeys, next.activeSkillKeys)
  );
}

const PlayerCardLargeMemo = memo(PlayerCardLargeImpl, playerCardLargePropsEqual);

/** context 消费壳:共享数据(view/perspectiveIdx/canOperate/skillActions)来自
 *  GameViewCtx,转发给保持原 comparator 的 memo impl。 */
export function PlayerCardLarge(props: PlayerCardLargeProps) {
  const { view, perspectiveIdx, canOperate, skillActions } = useGameView();
  return (
    <PlayerCardLargeMemo
      {...props}
      perspectiveIdx={perspectiveIdx}
      view={view}
      canOperate={canOperate}
      skillActions={skillActions}
    />
  );
}

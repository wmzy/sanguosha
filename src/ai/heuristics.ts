// src/ai/heuristics.ts
// AI 启发式策略评分器。纯函数，零副作用。
//
// 定位：在 enumerateAvailableActions（动作枚举）与外部 LLM（慢决策）之间，
// 提供一层快速启发式评分，为每个 AvailableAction 打分（0-100）并推荐最优。
// 用途：
//   1. LLM 兜底——LLM 慢/不可用/超时时，pickBestAction 直接给出可执行动作；
//   2. 动作排序——把高分动作排到前面，降低 LLM 选错概率。
// 不替代 LLM：它只看局部、可见信息，做"合理但不一定最优"的判断。
//
// 评分总览（详见各 score* 函数）：
//   respond 救命（桃自救）=100  >  respond 出闪/出杀 =80-98  >  play 主动 =50-85
//   >  discard 弃牌 =50  >  skip 兜底 =30  >  无目标/满血无意义 =5-10
import type { AiViewSnapshot } from './types';
import type { AvailableAction } from '../gameview/types';
import type { Card, EquipSlot } from '../engine/types';
import { STRONG_CHARACTERS } from '../engine/data/character-strength';
import { discardKeepPriorityOf } from '../engine/atoms/请求回应';
import { identityCamp } from '../engine/rules/camp';
import { excludeBannedActions } from './loopGuard';

/** 单动作评分结果。 */
export interface ScoredAction {
  /** 0-100，越高越优（已四舍五入并钳制到区间）。 */
  score: number;
  /** 人类可读的评分理由，供 LLM/日志参考。 */
  reason: string;
}

const SCORE_FLOOR = 0;
const SCORE_CEIL = 100;

function clamp(n: number): number {
  if (!Number.isFinite(n)) return SCORE_FLOOR;
  return Math.max(SCORE_FLOOR, Math.min(SCORE_CEIL, Math.round(n)));
}

/** 取自身座次玩家视图。 */
function selfOf(view: AiViewSnapshot): AiViewSnapshot['players'][number] | undefined {
  return view.players[view.viewer];
}

/** 从 action.params.cardId 在自己手牌中查具体 Card（仅 viewer 自己手牌可见）。 */
function findCardInHand(view: AiViewSnapshot, cardId: string | undefined): Card | undefined {
  if (!cardId) return undefined;
  return selfOf(view)?.hand?.find((c) => c.id === cardId);
}

/** 从 action 提取要使用的卡牌 id 与名称。 */
function actionCard(action: AvailableAction): { id?: string; name: string } {
  const p = action.message.params as Record<string, unknown>;
  const id = typeof p.cardId === 'string' ? p.cardId : undefined;
  return { id, name: action.message.skillId };
}

/** 是否有人濒死（存活且体力 ≤ 0）。 */
function someoneDying(view: AiViewSnapshot): boolean {
  return view.players.some((p) => p.alive && p.health <= 0);
}

/** 自身是否濒死。 */
function selfDying(view: AiViewSnapshot): boolean {
  const me = selfOf(view);
  return !!me && me.alive && me.health <= 0;
}

/** 判定是否处于针对自己的阻塞型回应（被杀/被决斗/被求桃等）。 */
function isBlockingRespondToSelf(view: AiViewSnapshot): boolean {
  const p = view.pending;
  return !!p && p.isBlocking && p.target === view.viewer;
}

/** 判断目标是否为盟友（基于身份）。
 *  阵营归属单一来源:engine/rules/camp.ts 的 identityCamp(主公/忠臣→主公方,
 *  反贼→反贼,内奸→内奸,未知→null);同阵营互为盟友。
 *  身份规则：
 *  - 主公/忠臣互为盟友（反贼/内奸是敌人）
 *  - 反贼互为盟友（主公/忠臣是敌人）
 *  - 内奸：所有人都是敌人（除自己）——须特判,阵营判定对 内奸-内奸 会误判同盟
 *  - 目标身份未知(undefined)时：保守视为非盟友
 *  - 自己的身份未知时：保守视为非盟友（即所有人都当敌人处理）
 */
function isAlly(myIdentity: string | undefined, targetIdentity: string | undefined): boolean {
  if (!myIdentity || !targetIdentity) return false;
  // 内奸无盟友
  if (myIdentity === '内奸') return false;
  // 同阵营互为盟友(主公-忠臣同属主公方;未知身份经 identityCamp 得 null → 非盟友)
  const myCamp = identityCamp(myIdentity);
  return myCamp !== null && myCamp === identityCamp(targetIdentity);
}

/** 从 action.validTargets 中筛选敌方玩家（基于身份）。 */
function enemyTargets(
  view: AiViewSnapshot,
  action: AvailableAction,
): Array<AiViewSnapshot['players'][number]> {
  const myId = selfOf(view)?.identity;
  return action.validTargets
    .map((i) => view.players[i])
    .filter((p): p is NonNullable<typeof p> => !!p && !isAlly(myId, p.identity));
}

// ────────────────────────────────────────────────────────────────
// 无懈可击评分（威胁等级 × 目标价值 × 阵营 × 手牌/轮次修正）
// ────────────────────────────────────────────────────────────────

/** 轮次修正：前两轮保守(-5)，后期(round≥5)激进(+5)，中期不变。 */
function roundModifier(view: AiViewSnapshot): number {
  const round = view.turn.round;
  if (round <= 2) return -5;
  if (round >= 5) return 5;
  return 0;
}

/** 锦囊威胁等级（按牌名分类，不考虑目标状态）。
 *  - critical：关键单体锦囊（顺手牵羊/过河拆桥/决斗/乐不思蜀）= 90
 *  - high：借刀杀人/火攻/兵粮寸断 = 75
 *  - medium：南蛮入侵/万箭齐发（群体，视存活人数）= 60
 *  - low：桃园结义/五谷丰登/无中生有（一般不无懈）= 40
 *  - 未知：medium = 60 */
function wuxieThreatLevel(title: string): {
  level: 'critical' | 'high' | 'medium' | 'low';
  score: number;
} {
  if (/顺手牵羊|过河拆桥|决斗|乐不思蜀/.test(title)) {
    return { level: 'critical', score: 90 };
  }
  if (/借刀杀人|火攻|兵粮寸断/.test(title)) {
    return { level: 'high', score: 75 };
  }
  if (/南蛮入侵|万箭齐发/.test(title)) {
    return { level: 'medium', score: 60 };
  }
  if (/桃园结义|五谷丰登|无中生有/.test(title)) {
    return { level: 'low', score: 40 };
  }
  return { level: 'medium', score: 60 };
}

/** 被指定目标的"保护价值"评分（0-100）。
 *  综合目标血量（残血更需要保护）、手牌数（多牌被顺拆损失大）、武将强度。
 *  注：阵营归属（盟友/敌方）由调用方判断，本函数只评估目标本身的价值。 */
function wuxieTargetValue(view: AiViewSnapshot, targetIdx: number): number {
  const target = view.players[targetIdx];
  if (!target) return 50;
  let value = 50;
  // 残血目标保护价值更高（可能被关键锦囊击杀）
  if (target.health <= 1) value += 20;
  else if (target.health <= 2) value += 12;
  // 手牌多：被顺手牵羊/过河拆桥损失更大
  if (target.handCount >= 4) value += 10;
  // 核心武将更值得保护
  if (STRONG_CHARACTERS.has(target.character)) value += 10;
  return clamp(value);
}

/** 自己手牌中【无懈可击】的数量（仅 viewer 手牌可见）。 */
function countWuxieInHand(view: AiViewSnapshot): number {
  return selfOf(view)?.hand?.filter((c) => c.name === '无懈可击').length ?? 0;
}

/** 无懈可击综合评分。
 *  维度：锦囊威胁等级 × 目标保护价值 × 阵营（自己/盟友/敌方）× 手牌无懈数 × 轮次。 */
function scoreWuxie(view: AiViewSnapshot, _action: AvailableAction): ScoredAction {
  const title = view.pending?.promptTitle ?? '';
  const threat = wuxieThreatLevel(title);
  const targetIdx = view.pending?.target ?? -1;
  const me = selfOf(view);
  const myId = me?.identity;
  const roundMod = roundModifier(view);

  // 广播型 / 目标未知：以威胁等级为基础
  if (targetIdx < 0 || !view.players[targetIdx]) {
    let baseScore = threat.score;
    // 群体锦囊在场上存活人数少时威胁降低
    if (/南蛮|万箭/.test(title)) {
      const aliveCount = view.players.filter((p) => p.alive).length;
      if (aliveCount <= 2) baseScore -= 15;
    }
    const score = clamp(baseScore + roundMod);
    return {
      score,
      reason: `${title || '锦囊'}（广播型，威胁${threat.level}）${score >= 60 ? '考虑' : '暂不'}打出【无懈可击】`,
    };
  }

  const target = view.players[targetIdx];
  const targetVal = wuxieTargetValue(view, targetIdx);

  // 自己被指定：始终最高优先级
  if (targetIdx === view.viewer) {
    const score = clamp(threat.score + 5 + roundMod);
    return {
      score,
      reason: `自己被${title}指定（威胁${threat.level}），打出【无懈可击】自保`,
    };
  }

  // 盟友被指定：威胁等级 × 目标价值，并按手牌无懈数微调
  if (isAlly(myId, target.identity)) {
    const baseScore = Math.round((threat.score + targetVal) / 2);
    const wuxieCount = countWuxieInHand(view);
    const handMod = wuxieCount <= 1 ? -5 : 0;
    const score = clamp(baseScore + roundMod + handMod);
    return {
      score,
      reason: `盟友${target.name}被${title}指定（威胁${threat.level}/价值${targetVal}），打出【无懈可击】保护`,
    };
  }

  // 敌方被指定：默认保留无懈；但若锦囊对我方有利（桃园/五谷帮敌方），则考虑无懈阻止
  if (/桃园结义|五谷丰登/.test(title)) {
    return {
      score: 55,
      reason: `敌方${target.name}的${title}对我方有利，考虑无懈阻止`,
    };
  }
  return {
    score: 20,
    reason: `敌方${target.name}被${title}指定，保留【无懈可击】`,
  };
}

// ────────────────────────────────────────────────────────────────
// respond 类（最高优先级——不回应会受伤/死亡）
// ────────────────────────────────────────────────────────────────
function scoreRespond(view: AiViewSnapshot, action: AvailableAction): ScoredAction {
  const skillId = action.message.skillId;
  const me = selfOf(view);
  const hp = me?.health ?? 0;

  // 求桃救命：自己或他人濒死
  if (skillId === '桃' || skillId === '酒') {
    if (selfDying(view)) return { score: 100, reason: '自己濒死，出【桃】自救（救命）' };
    if (someoneDying(view)) return { score: 95, reason: '有人濒死，出【桃】相救' };
    // 非濒死时不应在 respond 窗口出桃（兜底）
    return { score: 60, reason: `回应【${skillId}】` };
  }

  // 被杀→出闪
  if (skillId === '闪') {
    if (hp <= 1) return { score: 98, reason: '残血被杀，出【闪】保命' };
    return { score: 90, reason: '被杀，出【闪】抵消伤害' };
  }

  // 询问杀（决斗/南蛮入侵）→出杀
  if (skillId === '杀') {
    if (hp <= 1) return { score: 92, reason: '残血，出【杀】避免伤害/输掉决斗' };
    return { score: 80, reason: '出【杀】回应（决斗/南蛮入侵）' };
  }

  // 无懈可击：综合评分（威胁×价值×阵营×手牌/轮次），见 scoreWuxie
  if (skillId === '无懈可击') {
    return scoreWuxie(view, action);
  }

  // confirm 类技能触发（突袭/苦肉等）
  return { score: 75, reason: `发动/回应【${skillId}】` };
}

// ────────────────────────────────────────────────────────────────
// skip 类（不回应/不打出）
// ────────────────────────────────────────────────────────────────
function scoreSkip(view: AiViewSnapshot, _action: AvailableAction): ScoredAction {
  const me = selfOf(view);
  const hp = me?.health ?? 0;

  // 无懈可击询问窗口的 skip（非阻塞 pending）
  if (view.pending && !view.pending.isBlocking) {
    const targetIdx = view.pending.target;
    const title = view.pending.promptTitle ?? '';
    const threat = wuxieThreatLevel(title);
    if (targetIdx >= 0 && targetIdx < view.players.length) {
      const myId = me?.identity;
      const isFriend =
        targetIdx === view.viewer || isAlly(myId, view.players[targetIdx]?.identity);
      if (isFriend) {
        // 关键威胁且目标是盟友/自己 → skip 进一步降低（强烈建议无懈）
        if (threat.level === 'critical') {
          return {
            score: 35,
            reason: `${title}威胁己方${view.players[targetIdx]?.name ?? ''}，不宜跳过（强烈建议无懈）`,
          };
        }
        // 盟友/自己被锦囊指定 → 降低 skip 分（可能需要无懈保护）
        return { score: 42, reason: '盟友/自己被锦囊指定，不宜跳过（可能需无懈保护）' };
      }
      // 敌方被指定：低威胁锦囊 → 更倾向保留（skip 分提高）
      if (threat.level === 'low') {
        return { score: 65, reason: `敌方被低威胁锦囊(${title})指定，保留【无懈可击】` };
      }
    }
    // 广播型或敌方被指定（非低威胁）：保留无懈通常正确
    return { score: 60, reason: '保留【无懈可击】，暂不打出' };
  }

  // 针对自己的阻塞型回应 skip = 承受伤害
  if (isBlockingRespondToSelf(view)) {
    if (hp <= 1) return { score: 20, reason: '残血仍不出牌，濒危（建议回应）' };
    return { score: 40, reason: '不出牌，承受伤害' };
  }

  // 通用兜底
  return { score: 30, reason: '跳过' };
}

// ────────────────────────────────────────────────────────────────
// play 类（主动出牌）
// ────────────────────────────────────────────────────────────────
/** 「指定目标」锦囊三段式评分：无合法目标→5 / 目标全为盟友(或身份不明)→18 /
 *  否则交 hit(enemies) 细化。顺手牵羊/过河拆桥不含第一段
 *  (无合法目标与全盟友同走 18 分)，经 requireValidTarget: false 关闭。 */
function scoreTargetedPlay(
  view: AiViewSnapshot,
  action: AvailableAction,
  cardName: string,
  hit: (enemies: AiViewSnapshot['players'][number][]) => ScoredAction,
  opts: { requireValidTarget?: boolean } = {},
): ScoredAction {
  if (opts.requireValidTarget !== false && action.validTargets.length === 0) {
    return { score: 5, reason: `【${cardName}】无合法目标` };
  }
  const enemies = enemyTargets(view, action);
  if (enemies.length === 0) {
    return { score: 18, reason: `【${cardName}】合法目标均为盟友/身份不明` };
  }
  return hit(enemies);
}

/** play 类单牌评分函数：按牌名注册于 PLAY_SCORERS 表。 */
type PlayScorer = (
  view: AiViewSnapshot,
  action: AvailableAction,
  cardName: string,
) => ScoredAction;

/** 桃：满血不出；残血保命 */
function scorePeachPlay(view: AiViewSnapshot): ScoredAction {
  const me = selfOf(view);
  const hp = me?.health ?? 0;
  const max = me?.maxHealth ?? 0;
  if (hp >= max) return { score: 10, reason: '满血，无需出【桃】' };
  if (hp <= 1) return { score: 88, reason: '残血，出【桃】回血保命' };
  return { score: 55, reason: '不满血，出【桃】回血' };
}

/** 杀：射程内（validTargets 已过滤射程/存活）有目标 */
function scoreSlashPlay(view: AiViewSnapshot, action: AvailableAction): ScoredAction {
  const me = selfOf(view);
  if (action.validTargets.length === 0) {
    return { score: 5, reason: '【杀】无合法目标（射程外/无敌人）' };
  }
  const myId = me?.identity;
  const enemies = enemyTargets(view, action);

  // 没有敌方目标（全是盟友或身份不明）
  if (enemies.length === 0) {
    return { score: 8, reason: '【杀】无敌方目标（合法目标均为盟友/身份不明）' };
  }

  // 内奸特殊：优先攻击当前血量最高的存活玩家（平衡局势）
  if (myId === '内奸') {
    const maxHp = Math.max(...enemies.map((p) => p.health));
    const prime = enemies.find((p) => p.health === maxHp)!;
    if (prime.health <= 1) {
      return { score: 85, reason: `【杀】攻击残血 ${prime.name}(${prime.health}血，可击杀)` };
    }
    return { score: 72, reason: `【杀】内奸平衡局势，攻击高血 ${prime.name}(${prime.health}血)` };
  }

  // 反贼优先攻击主公
  if (myId === '反贼') {
    const lord = enemies.find((p) => p.identity === '主公');
    if (lord) {
      if (lord.health <= 1) {
        return { score: 90, reason: `【杀】攻击残血主公 ${lord.name}(${lord.health}血，可击杀)` };
      }
      return { score: 82, reason: `【杀】反贼优先攻击主公 ${lord.name}(${lord.health}血)` };
    }
  }

  // 通用：选血量最低的敌人
  const minHp = Math.min(...enemies.map((p) => p.health));
  const prime = enemies.find((p) => p.health === minHp)!;
  if (prime.health <= 1) {
    return { score: 85, reason: `【杀】攻击残血 ${prime.name}(${prime.health}血，可击杀)` };
  }
  if (prime.health <= 2) {
    return { score: 78, reason: `【杀】攻击低血 ${prime.name}(${prime.health}血)` };
  }
  return { score: 72, reason: `【杀】攻击目标(${enemies.length}个敌方)` };
}

/** 顺手牵羊 / 过河拆桥：目标有牌且为敌方才值得（无合法目标与全盟友同走 18 分） */
function scoreSnatchPlay(
  view: AiViewSnapshot,
  action: AvailableAction,
  cardName: string,
): ScoredAction {
  return scoreTargetedPlay(
    view,
    action,
    cardName,
    (enemies) => {
      const hasCards = enemies.some(
        (p) => p.handCount > 0 || Object.keys(p.equipment ?? {}).length > 0,
      );
      if (!hasCards) return { score: 8, reason: `${cardName}目标无牌可取` };
      return { score: 75, reason: `【${cardName}】夺取敌方目标牌` };
    },
    { requireValidTarget: false },
  );
}

/** 南蛮入侵 / 万箭齐发：AOE，注意是否伤队友 */
function scoreAoePlay(
  view: AiViewSnapshot,
  _action: AvailableAction,
  cardName: string,
): ScoredAction {
  const myId = selfOf(view)?.identity;
  const allies = view.players.filter(
    (p) => p.alive && p.index !== view.viewer && isAlly(myId, p.identity),
  ).length;
  if (allies > 0) {
    return {
      score: Math.max(20, 68 - allies * 15),
      reason: `【${cardName}】会伤害${allies}名盟友，降分`,
    };
  }
  return { score: 68, reason: `【${cardName}】群体伤害（无盟友受波及）` };
}

/** 桃园结义：有人受伤才收益 */
function scorePeachGardenPlay(view: AiViewSnapshot): ScoredAction {
  const wounded = view.players.some((p) => p.alive && p.health < p.maxHealth);
  return wounded
    ? { score: 65, reason: '【桃园结义】群体回血' }
    : { score: 20, reason: '无人受伤，【桃园结义】收益低' };
}

/** 乐不思蜀 / 兵粮寸断：延时控场锦囊 */
function scoreDelayedControlPlay(
  view: AiViewSnapshot,
  action: AvailableAction,
  cardName: string,
): ScoredAction {
  return scoreTargetedPlay(view, action, cardName, () => ({
    score: 73,
    reason: `【${cardName}】控场敌方目标`,
  }));
}

/** play 类评分表：牌名 → 评分函数（表驱动）。决斗/借刀杀人/火攻等指定目标
 *  锦囊共用 scoreTargetedPlay 三段式；装备牌与未知名牌走 scorePlay 兜底分支。 */
const PLAY_SCORERS: Record<string, PlayScorer> = {
  桃: scorePeachPlay,
  // 酒：出牌阶段用作杀+1或自救（自救走 respond 分支，这里仅 buff）
  酒: () => ({ score: 35, reason: '出【酒】（杀+1伤害或留作自救）' }),
  杀: scoreSlashPlay,
  顺手牵羊: scoreSnatchPlay,
  过河拆桥: scoreSnatchPlay,
  // 无中生有：稳定摸2张
  无中生有: () => ({ score: 80, reason: '【无中生有】摸2张牌（稳定过牌）' }),
  决斗: (view, action, cardName) =>
    scoreTargetedPlay(view, action, cardName, () => ({
      score: 70,
      reason: `【${cardName}】敌方目标（注意己方杀数）`,
    })),
  南蛮入侵: scoreAoePlay,
  万箭齐发: scoreAoePlay,
  借刀杀人: (view, action, cardName) =>
    scoreTargetedPlay(view, action, cardName, () => ({
      score: 72,
      reason: `【${cardName}】夺取/借武器`,
    })),
  桃园结义: scorePeachGardenPlay,
  // 五谷丰登：双方都受益，中性
  五谷丰登: () => ({ score: 50, reason: '【五谷丰登】（双方都受益）' }),
  乐不思蜀: scoreDelayedControlPlay,
  兵粮寸断: scoreDelayedControlPlay,
  // 闪电：高风险延时锦囊（视局势）
  闪电: () => ({ score: 35, reason: '【闪电】高风险延时锦囊（视局势）' }),
  // 铁索连环（视局势）
  铁索连环: () => ({ score: 55, reason: '【铁索连环】（视局势）' }),
  火攻: (view, action, cardName) =>
    scoreTargetedPlay(view, action, cardName, () => ({
      score: 65,
      reason: `【${cardName}】敌方目标`,
    })),
};

/** 求援类主动技(令选中的其他角色代出牌,共用「选蜀角色代出杀」流程):激将 / 界激将。 */
const SOCIAL_ASK_SKILLS: ReadonlySet<string> = new Set(['激将', '界激将']);

/** 求援类主动技评分:目标手牌越多越可能握有可代出的杀;无手牌必然无法回应(引擎已拒绝该目标,
 *  这里兜底给极低分,防止 agent 自带的目标绕开枚举)。返回 null = 不是求援类动作。 */
function scoreSocialAsk(view: AiViewSnapshot, action: AvailableAction): ScoredAction | null {
  const { skillId, actionType, params } = action.message;
  if (actionType !== 'use' || !SOCIAL_ASK_SKILLS.has(skillId)) return null;
  const p = params as { target?: number; targets?: number[] };
  const target =
    typeof p.target === 'number'
      ? p.target
      : typeof p.targets?.[0] === 'number'
        ? p.targets[0]
        : action.validTargets[0];
  const targetPlayer = typeof target === 'number' ? view.players[target] : undefined;
  if (!targetPlayer) return { score: 5, reason: `【${skillId}】无有效目标` };
  if (targetPlayer.handCount <= 0) {
    return { score: 5, reason: `【${skillId}】目标 ${targetPlayer.name} 无手牌,无法代出杀` };
  }
  // 手牌 1~3 张分低于结束回合(50)——大概率无杀,优先结束回合;4 张以上才值得一试
  return {
    score: 40 + Math.min(targetPlayer.handCount, 5) * 3,
    reason: `【${skillId}】请 ${targetPlayer.name} 代出杀(手牌 ${targetPlayer.handCount} 张)`,
  };
}

function scorePlay(view: AiViewSnapshot, action: AvailableAction): ScoredAction {
  const { id, name } = actionCard(action);
  const card = findCardInHand(view, id);
  const cardName = card?.name ?? name ?? '';
  const scorer = PLAY_SCORERS[cardName];
  if (scorer) return scorer(view, action, cardName);

  // 装备牌：空槽 + 手牌不紧缺时优先装
  if (card?.type === '装备牌') {
    const me = selfOf(view);
    const slot = (card.subtype ?? undefined) as EquipSlot | undefined;
    const occupied = slot ? !!(me?.equipment?.[slot]) : false;
    if (occupied) {
      return { score: 15, reason: `${slot}槽已占用，装备【${cardName}】收益低` };
    }
    const handCount = me?.handCount ?? 0;
    const base = handCount > 2 ? 58 : 45;
    return { score: base, reason: `装备【${cardName}】(${slot ?? '未知槽位'})` };
  }

  // 默认 play
  return { score: 50, reason: `使用【${cardName}】` };
}

// ────────────────────────────────────────────────────────────────
// discard 类（弃牌阶段）
// ────────────────────────────────────────────────────────────────

/** 从手牌中选出建议弃掉的 cardIds（按保留优先级从低到高取前 N 张）。
 *  保留优先级单一来源：引擎 请求回应 atom 的 discardKeepPriorityOf
 *  （引擎超时兜底 / 客户端弃牌预览与本模块弃牌评分三方同表）。 */
function suggestDiscardCards(hand: Card[], count: number): string[] {
  if (count <= 0 || hand.length === 0) return [];
  return [...hand]
    .sort((a, b) => discardKeepPriorityOf(a) - discardKeepPriorityOf(b))
    .slice(0, count)
    .map((c) => c.id);
}

function scoreDiscard(view: AiViewSnapshot, action: AvailableAction): ScoredAction {
  const me = selfOf(view);
  const hand = me?.hand ?? [];
  const handCount = me?.handCount ?? hand.length;
  const max = me?.maxHealth ?? 0;
  const overflow = Math.max(0, handCount - max);

  if (overflow <= 0) {
    return { score: 50, reason: '弃牌阶段（手牌未超限，无需弃牌）' };
  }

  // 如果 action.params.cardIds 已有具体值，验证它们是否是低价值牌
  const existingCardIds = (action.message.params as { cardIds?: string[] }).cardIds;
  if (existingCardIds && existingCardIds.length > 0) {
    const selectedCards = existingCardIds
      .map((id) => hand.find((c) => c.id === id))
      .filter(Boolean) as Card[];
    if (selectedCards.length > 0) {
      const avgPriority =
        selectedCards.reduce((s, c) => s + discardKeepPriorityOf(c), 0) / selectedCards.length;
      // 弃了高价值牌则降分
      if (avgPriority >= 80) {
        return {
          score: 25,
          reason: `弃牌选择不佳：弃掉了高价值牌（均保留优先级${avgPriority.toFixed(0)}），建议保留桃/闪/无懈`,
        };
      }
      return { score: 55, reason: `弃牌选择合理（均保留优先级${avgPriority.toFixed(0)}）` };
    }
  }

  // 建议弃牌：按保留优先级从低到高排序
  const suggested = suggestDiscardCards(hand, overflow);
  if (suggested.length === 0) {
    // 手牌不可见或为空，给通用指导（保留旧文案以含 overflow 数量）
    return {
      score: 50,
      reason: `弃牌阶段（手牌${handCount}>体力${max}，需弃${overflow}张；优先弃多余装备>无用锦囊，保留桃>闪>杀）`,
    };
  }
  const suggestedCards = suggested
    .map((id) => hand.find((c) => c.id === id))
    .filter(Boolean) as Card[];
  const suggestedDesc = suggestedCards.map((c) => `${c.suit}${c.rank}${c.name}`).join('、');

  return {
    score: 50,
    reason: `弃牌阶段：建议弃 ${suggestedDesc}（保留桃>闪>无懈>杀>锦囊>装备）。建议弃牌cardIds: [${suggested.join(', ')}]`,
  };
}

// ────────────────────────────────────────────────────────────────
// selectChar 类（选将）
// ────────────────────────────────────────────────────────────────
// 偏好武将表(STRONG_CHARACTERS)移至 engine/data/character-strength.ts。

function scoreSelectChar(view: AiViewSnapshot, action: AvailableAction): ScoredAction {
  const params = action.message.params as Record<string, unknown>;
  const name = typeof params.character === 'string' ? params.character : '';
  const strong = STRONG_CHARACTERS.has(name);
  return {
    score: strong ? 60 : 45,
    reason: strong ? `选择强力武将【${name}】` : `选择武将【${name}】`,
  };
}

// ────────────────────────────────────────────────────────────────
// transform 类（转化出牌，如武圣红牌当杀）
// ────────────────────────────────────────────────────────────────
function scoreTransform(view: AiViewSnapshot, action: AvailableAction): ScoredAction {
  // 转化类一般产出杀/闪等，复用 play 的牌名判定
  const base = scorePlay(view, action);
  return { score: clamp(base.score - 2), reason: `转化：${base.reason}` };
}

// ────────────────────────────────────────────────────────────────
// distribute 类（分配，如仁德/制衡）
// ────────────────────────────────────────────────────────────────
function scoreDistribute(_view: AiViewSnapshot, action: AvailableAction): ScoredAction {
  return {
    score: 55,
    reason: `分配/调度【${action.message.skillId}】（视手牌结构）`,
  };
}

/**
 * 为单个动作评分。
 * 纯函数：只读 view 与 action，无副作用。
 */
export function scoreAction(view: AiViewSnapshot, action: AvailableAction): ScoredAction {
  let result: ScoredAction;
  switch (action.category) {
    case 'respond':
      result = scoreRespond(view, action);
      break;
    case 'skip':
      result = scoreSkip(view, action);
      break;
    case 'play':
      result = scoreSocialAsk(view, action) ?? scorePlay(view, action);
      break;
    case 'discard':
      result = scoreDiscard(view, action);
      break;
    case 'selectChar':
      result = scoreSelectChar(view, action);
      break;
    case 'transform':
      result = scoreTransform(view, action);
      break;
    case 'distribute':
      result = scoreDistribute(view, action);
      break;
    default:
      result = { score: 30, reason: action.description };
  }
  return { score: clamp(result.score), reason: result.reason };
}

/**
 * 按评分降序排序动作（同分保持稳定顺序）。
 * 返回新数组，不修改入参。
 */
export function rankActions(view: AiViewSnapshot, actions: AvailableAction[]): AvailableAction[] {
  const scored = actions.map((a, idx) => ({ a, idx, s: scoreAction(view, a).score }));
  scored.sort((x, y) => (y.s - x.s) || x.idx - y.idx);
  return scored.map((x) => x.a);
}

/**
 * 选择评分最高的动作；无动作时返回 null。
 */
/** 给推荐的「多目标」动作补默认目标:agent 按 recommendedAction.message 原样提交时,
 *  空 targets 会被引擎拒(「需要选择 N 名角色」)。从 validTargets 取前 minTarget 个,
 *  与无头枚举给出的目标约束同源。单目标/无目标/distribute 不动。 */
function withDefaultTargets(action: AvailableAction): AvailableAction {
  const min = action.minTarget;
  if (!min || min < 1) return action;
  const params = action.message.params as Record<string, unknown>;
  const current = Array.isArray(params.targets) ? params.targets : [];
  if (current.length >= min) return action;
  if (action.validTargets.length < min) return action;
  return {
    ...action,
    message: {
      ...action.message,
      params: { ...params, targets: action.validTargets.slice(0, min) },
    },
  };
}

/** pickBestAction 的可选参数(循环保护,见 ai/loopGuard.ts)。不传 = 原行为。 */
export interface PickBestActionOptions {
  /** 决策座次(动作键按座次区分)。 */
  seat?: number;
  /** 该局面下已证明无进展的动作键:该座次若还有别的候选则排除它们。 */
  bannedKeys?: ReadonlySet<string>;
}

export function pickBestAction(
  view: AiViewSnapshot,
  actions: AvailableAction[],
  options?: PickBestActionOptions,
): AvailableAction | null {
  if (actions.length === 0) return null;
  const pool =
    options?.seat !== undefined && options.bannedKeys
      ? excludeBannedActions(actions, options.seat, options.bannedKeys)
      : actions;
  const ranked = rankActions(view, pool);
  return withDefaultTargets(ranked[0]);
}

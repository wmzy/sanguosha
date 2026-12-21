// 合法性检测 helper（对齐文档 condition.md 三条件）。
// 从原 core/card-effect/validate.ts 移植,路径调整后的新位置。
import type { CardEffect, GameState, Json, CardTargetSpec } from '../../types';
import { effectiveDistance, inAttackRange } from '../../rules/distance';
import { canSlash } from '../../rules/slash-quota';
import { validateUseCard } from '../../core/skill';
import { alivePlayersClockwiseFrom } from '../../util/player-query';
import { hasNoDistanceLimit } from './_distanceOne';
import { getCardEffect } from '.';
import { PLAY_BLOCK_TAGS } from '../../rules/vars-keys';

/** 禁出牌判据(义绝/往烈 等,turn-scoped 标签,回合结束 hook 清除):
 *  与前端选牌动作 activeWhen 共用 PLAY_BLOCK_TAGS 同一列表。 */
export function isCardBanned(state: GameState, ownerId: number, _cardName: string): boolean {
  const player = state.players[ownerId];
  if (!player) return false;
  return player.tags.some((t) => PLAY_BLOCK_TAGS.includes(t));
}

function checkUsageLimit(
  state: GameState,
  ownerId: number,
  cardName: string,
  params: Record<string, Json>,
): string | null {
  if (cardName === '杀') {
    const cardId = params.cardId as string | undefined;
    if (!canSlash(state, ownerId, cardId)) return '出杀次数已达上限';
  }
  return null;
}

export function isLegalTarget(
  state: GameState,
  ownerId: number,
  cardName: string,
  target: number,
  cardId?: string,
): boolean {
  const effect = getCardEffect(cardName);
  if (!effect) return false;
  const spec: CardTargetSpec = effect.target;

  if (target === ownerId) {
    if (spec.kind === 'self' || spec.kind === 'allPlayers' || spec.kind === 'any') return true;
    if (spec.kind === 'wounded') {
      const p = state.players[ownerId];
      return !!p && p.health < p.maxHealth;
    }
    return false;
  }

  const targetPlayer = state.players[target];
  if (!targetPlayer?.alive) return false;

  switch (spec.kind) {
    case 'effect':
    case 'self':
      return false;
    case 'inAttackRange':
      return inAttackRange(state, ownerId, target);
    case 'distance': {
      // 奇才(无距离限制)豁免判据与 cards/_distanceOne 同源
      if (hasNoDistanceLimit(state, ownerId)) return true;
      return effectiveDistance(state, ownerId, target, cardId) <= spec.dist;
    }
    case 'allOthers':
    case 'allPlayers':
    case 'other':
    case 'any':
      return true;
    case 'wounded':
      return targetPlayer.health < targetPlayer.maxHealth;
    default:
      return false;
  }
}

export function computeAutoTargets(
  state: GameState,
  ownerId: number,
  cardName: string,
): number[] {
  const effect = getCardEffect(cardName);
  if (!effect) return [];
  const spec = effect.target;
  if (spec.kind === 'wounded') {
    // min 0 的 wounded 牌(桃):缺省目标 = 自己(与 canUsePeach 的 firstTarget ?? ownerId 同源)
    const self = state.players[ownerId];
    return self?.alive === true && self.health < self.maxHealth ? [ownerId] : [];
  }
  if (spec.kind !== 'allOthers' && spec.kind !== 'allPlayers') return [];
  // 多目标结算顺序:从使用者起逆时针(allOthers 不含使用者,allPlayers 含使用者时自己居首)。
  return alivePlayersClockwiseFrom(state, ownerId, { includeSelf: spec.kind === 'allPlayers' });
}

export function findLegalTargets(
  state: GameState,
  ownerId: number,
  cardName: string,
  cardId?: string,
): number[] {
  const result: number[] = [];
  for (let i = 0; i < state.players.length; i++) {
    if (isLegalTarget(state, ownerId, cardName, i, cardId)) result.push(i);
  }
  return result;
}

/** 声明型目标的数量上下界:直接读 CardTargetSpec 的 min/max(不另立映射表)。
 *  self / allOthers / allPlayers / effect 由引擎或结算自行决定目标数量,返回 null 不校验;
 *  preUse 牌(借刀杀人:双目标由 preUse 解析成 [借刀目标, 杀目标])由各自的 validate 校验形状。 */
function targetCountBounds(spec: CardTargetSpec): { min: number; max: number } | null {
  switch (spec.kind) {
    case 'inAttackRange':
    case 'distance':
    case 'any':
    case 'other':
    case 'wounded':
      return { min: spec.min, max: spec.max };
    default:
      return null;
  }
}

/** 目标数量校验:按牌声明的 CardTargetSpec 上下界核对 params.targets
 *  (dispatch 入口已把单数 target 归一成 targets,此处兼容直接调用时的 target 形状)。
 *  必须排在 canUse 之后:各牌 canUse 对 0 目标/动态上限有更精确的文案(决斗/铁索/杀/火攻)。 */
function checkTargetCount(effect: CardEffect, params: Record<string, Json>): string | null {
  if (effect.preUse) return null;
  const bounds = targetCountBounds(effect.target);
  if (!bounds) return null;
  const targets = Array.isArray(params.targets)
    ? (params.targets as unknown[])
    : typeof params.target === 'number'
      ? [params.target]
      : [];
  if (targets.length < bounds.min) {
    return bounds.min === 1 ? '请选择目标' : `至少选择 ${bounds.min} 个目标`;
  }
  if (targets.length > bounds.max) {
    return bounds.max === 1 ? '只能指定 1 个目标' : `最多指定 ${bounds.max} 个目标`;
  }
  return null;
}

export function validateCardUse(
  state: GameState,
  ownerId: number,
  params: Record<string, Json>,
  cardName: string,
  mode: 'play' | 'forced' = 'play',
): string | null {
  if (mode === 'play') {
    const base = validateUseCard(state, ownerId, params, { cardName });
    if (base) return base;
  } else {
    const cardId = params.cardId as string | undefined;
    if (!cardId) return 'cardId required';
    const card = state.cardMap[cardId];
    if (!card) return '牌不存在';
    if (card.name !== cardName) return `不是${cardName}`;
  }

  if (isCardBanned(state, ownerId, cardName)) return '你不能使用此牌';

  if (mode === 'play') {
    const limit = checkUsageLimit(state, ownerId, cardName, params);
    if (limit) return limit;
  }

  const effect = getCardEffect(cardName);
  if (!effect) return `${cardName} 尚未注册 CardEffect`;
  // '生效前' 牌(闪/无懈可击)只有 respond 入口,没有主动 use(与 use-card 的 onInit/onMount
  // 跳过 timing==='生效前' 同一边界;producedCardUseErrorInView 同文案)。
  if (effect.timing === '生效前') return `【${cardName}】不能在出牌阶段主动使用`;
  if (effect.target.kind !== 'self' && effect.target.kind !== 'effect') {
    const cardId = params.cardId as string | undefined;
    const legalTargets = findLegalTargets(state, ownerId, cardName, cardId);
    if (legalTargets.length === 0) return '没有合法目标';
  }

  if (effect.canUse) {
    const customErr = effect.canUse(state, ownerId, params);
    if (customErr) return customErr;
  }

  const countError = checkTargetCount(effect, params);
  if (countError) return countError;

  return null;
}

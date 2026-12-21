// skills/cards/_distanceOne.ts — 「距离1内 + 奇才豁免」目标判定的单一来源。
//
// 兵粮寸断/顺手牵羊 的「距离1内其他角色」判据原先散落三处、各写一份:
//   - 引擎侧 canUse(奇才豁免 + effectiveDistance<=1,两卡逐字重复)
//   - view 侧 prompt.targetFilter.filter(viewEffectiveDistance 投影,两卡逐字重复)
//   - validate.ts isLegalTarget 的 distance case(奇才豁免判据)
// 三处必须同源:引擎放行但 view 漏投影 = 客户端目标置灰发不出;反之 = 枚举出必拒目标。
// 兵粮寸断的延时锦囊工厂(cards/_delayedSkipEffect)同样消费本模块。
import type { GameState, GameView } from '../../types';
import { effectiveDistance } from '../../rules/distance';
import { viewEffectiveDistance, type ViewCardContext } from '../../rules/viewDistance';
import { hasObtainableCards } from '../../util/player-query';
import { QICAI_NO_DISTANCE_LIMIT_KEY } from '../../rules/vars-keys';

/** 奇才/界奇才 持久豁免 tag(两技能文件各自导出 QICAI_TAG 同字面量;
 *  此处不 import 技能文件,避免 cards → skills 反向依赖)。 */
const QICAI_NO_DISTANCE_TAG = QICAI_NO_DISTANCE_LIMIT_KEY;

/** 奇才(无距离限制)豁免判据 —— validate.ts 的 distance case 与
 *  distanceWithinOneOk 共用同一份判断。 */
export function hasNoDistanceLimit(state: GameState, ownerId: number): boolean {
  return !!state.players[ownerId]?.tags.includes(QICAI_NO_DISTANCE_TAG);
}

/** 引擎侧:ownerId 对 target 是否满足「距离1内」(含奇才豁免)。
 *  顺手牵羊/兵粮寸断 的 canUse 距离守卫同源消费。 */
export function distanceWithinOneOk(
  state: GameState,
  ownerId: number,
  target: number,
  cardId?: string,
): boolean {
  return (
    hasNoDistanceLimit(state, ownerId) || effectiveDistance(state, ownerId, target, cardId) <= 1
  );
}

/** view 侧:「距离1内其他角色」目标过滤(distanceWithinOneOk 的同源投影,不含任何「目标须有牌」
 *  约束)。兵粮寸断 的目标不需要有牌——引擎 canUse 也不要求,视图若额外要求就是「引擎放行但
 *  客户端发不出」。 */
export function distanceOneSeatFilter(
  view: GameView,
  target: number,
  card?: ViewCardContext,
): boolean {
  if (target === view.currentPlayerIndex) return false;
  const tp = view.players[target];
  if (!tp || tp.alive === false) return false;
  if (view.players[view.currentPlayerIndex]?.tags?.includes(QICAI_NO_DISTANCE_TAG)) return true;
  return viewEffectiveDistance(view.players, view.currentPlayerIndex, target, card) <= 1;
}

/** view 侧:顺手牵羊 的目标过滤 = 距离1内 + 目标须有可获取/弃置的牌(手牌/装备/判定区),
 *  与其引擎 canUse 同源。card = 正在使用的牌(严格模式 per-card 距离豁免判定)。 */
export function distanceOneTargetFilter(
  view: GameView,
  target: number,
  card?: ViewCardContext,
): boolean {
  const tp = view.players[target];
  if (!tp || tp.alive === false) return false;
  if (!hasObtainableCards(tp)) return false;
  return distanceOneSeatFilter(view, target, card);
}

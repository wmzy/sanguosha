// view/card-visibility.ts — cardMap 的按视角可见性规则(纯函数)。
//
// 规则(保守):
//   - 一张牌对 viewer 不可见 ⟺ 它在玩家 p ≠ viewer 的手牌里;
//   - 其余一律可见:自己手牌、装备区/判定区、处理区、牌堆、弃牌堆、
//     orphan / stash / 虚拟条目(不在任何玩家手牌里的条目);
//   - 例外「亮出的牌」:结算帧 params.revealedIds 里的牌(五谷丰登亮出的候选)在帧存活
//     期间对所有人可见——亮出即公开,被选走进入手牌后面值与归属仍是公开信息,前端选牌
//     面板据此展示「已被谁选走」;帧弹出后按手牌规则隐藏;
//   - viewer = -1(旁观)→ 所有玩家手牌都隐藏;
//   - debug = true(调试/上帝视角)→ 全量,不做任何过滤。
//
// 同一规则同时被 buildView 的全量视图与 view/cardMapSync 的增量发布消费,
// 保证「增量视图 == buildView」在 cardMap 过滤后仍然成立。
import type { Card, GameState } from '../types';

/** 结算帧 params 中「亮出的牌」字段名(帧存活期间对所有人可见)。只有明确标注为亮出的
 *  字段才算——帧 params 的其它位置若出现他人手牌 id 本身就是泄漏,不得因此被当成公开。 */
const REVEALED_IDS_KEY = 'revealedIds';

/** 当前结算帧 params.revealedIds 收集到的牌 id(帧存活期间对所有人可见)。 */
export function framePublicCardIds(state: GameState): ReadonlySet<string> {
  const out = new Set<string>();
  for (const frame of state.settlementStack) {
    const ids = frame.params[REVEALED_IDS_KEY];
    if (!Array.isArray(ids)) continue;
    for (const id of ids) if (typeof id === 'string') out.add(id);
  }
  return out;
}

/** 该牌是否因「在他人手牌里」而对 viewer 隐藏(framePublic = 亮出的牌,不隐藏)。 */
function hiddenByOthersHand(
  state: GameState,
  cardId: string,
  viewer: number,
  framePublic: ReadonlySet<string>,
): boolean {
  if (framePublic.has(cardId)) return false;
  for (let i = 0; i < state.players.length; i++) {
    if (i === viewer) continue;
    if (state.players[i].hand.includes(cardId)) return true;
  }
  return false;
}

/** 该牌 id 对 viewer 是否可见。
 *  纯可见性判定(不检查牌是否在 state.cardMap 中);debug 为 true 时恒可见。
 *  手牌归属以座次下标(players[i].hand)为准。 */
export function isCardVisibleTo(
  state: GameState,
  cardId: string,
  viewer: number,
  debug = false,
): boolean {
  if (debug) return true;
  return !hiddenByOthersHand(state, cardId, viewer, framePublicCardIds(state));
}

/** 组装 viewer 视角的 cardMap(总是返回新对象,不别名 state.cardMap)。
 *  debug 为 true 时返回全量表;否则剔除他人手牌里的条目(亮出的牌除外)。
 *  同一次调用内只遍历其他玩家的手牌一次(隐藏集合),再按条目过滤。 */
export function visibleCardMap(
  state: GameState,
  viewer: number,
  debug = false,
): Record<string, Card> {
  const out: Record<string, Card> = {};
  if (debug) {
    for (const [id, card] of Object.entries(state.cardMap)) out[id] = card;
    return out;
  }
  const framePublic = framePublicCardIds(state);
  const hidden = new Set<string>();
  for (let i = 0; i < state.players.length; i++) {
    if (i === viewer) continue;
    for (const id of state.players[i].hand) {
      if (!framePublic.has(id)) hidden.add(id);
    }
  }
  for (const [id, card] of Object.entries(state.cardMap)) {
    if (!hidden.has(id)) out[id] = card;
  }
  return out;
}

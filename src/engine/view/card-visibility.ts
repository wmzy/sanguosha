// view/card-visibility.ts — cardMap 的按视角可见性规则(纯函数)。
//
// 规则(保守):
//   - 一张牌对 viewer 不可见 ⟺ 它在玩家 p ≠ viewer 的手牌里,**或**它处于暗置状态
//     (core/face-down.ts 的生效记录:扣牌 / 拼点扣置 / 移出至暂存区 的牌)且 viewer
//     不在登记的可见座次里;
//   - 其余一律可见:自己手牌、装备区/判定区、处理区(未暗置的)、牌堆、弃牌堆(未暗置的)、
//     orphan / stash / 虚拟条目(不在任何玩家手牌里的条目);
//   - 例外「亮出的牌」:结算帧 params.revealedIds 里的牌(五谷丰登亮出的候选)在帧存活
//     期间对所有人可见——亮出即公开,被选走进入手牌后面值与归属仍是公开信息,前端选牌
//     面板据此展示「已被谁选走」;帧弹出后按手牌规则隐藏;
//   - viewer = -1(旁观)→ 所有玩家手牌都隐藏;暗置牌除非登记了旁观(-1)否则同样隐藏;
//   - debug = true(调试/上帝视角)→ 全量,不做任何过滤。
//
// 同一规则同时被 buildView 的全量视图(含处理区/帧牌区的 cardId 过滤)、view/cardMapSync
// 的增量发布、以及泄漏不变量(hiddenCardIdsFor)消费,保证「增量视图 == buildView」在
// cardMap 与处理区投影过滤后仍然成立。
import type { Card, GameState } from '../types';
import {
  activeFaceDown,
  derivedBaseId,
  faceDownVisibleTo,
  projectConcealedCard,
} from '../core/face-down';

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

/** 该牌是否因「暗置(面朝下)」而对 viewer 隐藏:记录生效且 viewer 不在可见座次里。 */
function hiddenByFaceDown(state: GameState, cardId: string, viewer: number): boolean {
  const seats = faceDownVisibleTo(state, cardId);
  return seats !== undefined && !seats.includes(viewer);
}

/** 可见性判据的纯函数形式(与 visibleCardMap / hiddenCardIdsFor 同一规则):
 *  - 暗置牌只对登记的可见座次可见;
 *  - 在他人手牌里(owner !== undefined && owner !== viewer)的隐藏,亮出的牌除外;
 *  - owner === undefined(orphan/stash/虚拟/装备等)的可见。
 *  cardMapSync 在派生每视角签名/投影时复用本函数,保证两条路径同一判据。 */
export function cardVisibleTo(
  id: string,
  owner: number | undefined,
  framePublic: ReadonlySet<string>,
  faceDown: ReadonlyMap<string, readonly number[]>,
  viewer: number,
): boolean {
  const seats = faceDown.get(id);
  if (seats !== undefined && !seats.includes(viewer)) return false;
  if (framePublic.has(id)) return true;
  return owner === undefined || owner === viewer;
}

/** 对 viewer 隐藏的牌 id 全集(他人手牌 ∪ 不可见的暗置牌)。无过滤(debug)时返回空集。
 *  visibleCardMap 与泄漏不变量共用本函数,保证判据只有一份。 */
export function hiddenCardIdsFor(state: GameState, viewer: number): Set<string> {
  const hidden = new Set<string>();
  const framePublic = framePublicCardIds(state);
  for (let i = 0; i < state.players.length; i++) {
    if (i === viewer) continue;
    for (const id of state.players[i].hand) {
      if (!framePublic.has(id)) hidden.add(id);
    }
  }
  for (const [id, seats] of activeFaceDown(state)) {
    if (!seats.includes(viewer)) hidden.add(id);
  }
  return hidden;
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
  if (hiddenByFaceDown(state, cardId, viewer)) return false;
  return !hiddenByOthersHand(state, cardId, viewer, framePublicCardIds(state));
}

/** 派生卡(影子的 shadowOf / 隐藏来源登记的虚拟杀)的底牌 id;无则 undefined。 */
export function derivedBaseOfCard(state: GameState, card: Card): string | undefined {
  return derivedBaseId(state, card);
}

/** 组装 viewer 视角的 cardMap(总是返回新对象,不别名 state.cardMap)。
 *  debug 为 true 时返回全量表;否则剔除他人手牌里的条目与对 viewer 暗置的牌(亮出的牌除外)。
 *  同一次调用内只遍历其他玩家的手牌一次(隐藏集合),再按条目过滤。
 *  可见的影子卡/派生卡按 projectConcealedCard 投影(底牌隐藏时剥 shadowOf 并脱敏继承属性)。
 *  客户端不读取 shadowOf(只在引擎侧结算/还原使用),去掉不影响 wire 视图一致性:
 *  cardMapSync 对同一 viewer 的快照/增量按同一规则投影。 */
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
  const hidden = hiddenCardIdsFor(state, viewer);
  const faceDown = activeFaceDown(state);
  for (const [id, card] of Object.entries(state.cardMap)) {
    if (hidden.has(id)) continue;
    const baseId = derivedBaseOfCard(state, card);
    out[id] = projectConcealedCard(card, viewer, baseId, baseId ? hidden.has(baseId) : false, faceDown);
  }
  return out;
}

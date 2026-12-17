// src/engine/atoms/弃置.ts
// 弃置:从玩家手牌/装备区将 cardIds 移至弃牌堆
//
// 本 atom 的 view 事件含信息分级;apply 的入堆路径经 pushToDiscardPile
// 单点裁决(临时牌销毁/影子卡还原,语义见 _helpers)。
import type { AtomDefinition, ViewEventSplit, ViewEvent } from '../types';
import { broadcast, pushToDiscardPile, removeCardsFromHand, removeFromEquipment, requirePlayer, viewPlayer } from './_helpers';

export const 弃置: AtomDefinition<{ player: number; cardIds: string[]; voluntary?: boolean }> = {
  type: '弃置',
  validate(state, atom) {
    if (atom.cardIds.length === 0) return 'no cards to discard';
    return requirePlayer(state, atom.player, 'player');
  },
  apply(state, atom) {
    const player = state.players[atom.player];
    const discardSet = new Set(atom.cardIds);
    player.hand = player.hand.filter((id) => !discardSet.has(id));
    player.equipment = removeFromEquipment(player.equipment, (id) => discardSet.has(id));
    for (const cardId of atom.cardIds) {
      pushToDiscardPile(state, cardId);
    }
  },
  effect: { sound: 'flip', animation: 'flip', duration: 600 },
  toViewEvents(state, atom): ViewEventSplit {
    // toViewEvents 在 apply 之前调用,此时 state 尚未变更。
    // 记录每张牌所在区域(zone),供 applyView 精确扣减 handCount/equipment。
    const player = state.players[atom.player];
    const equipSet = new Set(Object.values(player.equipment).filter(Boolean));
    const zones: Record<string, string> = {};
    for (const cardId of atom.cardIds) {
      if (player.hand.includes(cardId)) zones[cardId] = 'hand';
      else if (equipSet.has(cardId)) zones[cardId] = 'equipment';
      // 防御性兜底:既不在手牌也不在装备的牌标 'judge'。实际是 no-op——判定区弃置
      // 走 移除延时锦囊,不经本 atom;applyView 只按 'hand'/'equipment' 分支动作,
      // 'judge' 标签不触发任何视图变更。标签字面量保持不变(客户端可能按它分发)。
      else zones[cardId] = 'judge';
    }
    const view: ViewEvent = {
      type: '弃置',
      player: atom.player,
      cardIds: atom.cardIds,
      zones,
      // 弃牌堆是公开信息:所有玩家都能看到弃了什么牌
      cardNames: atom.cardIds.map((id) => state.cardMap[id]?.name).filter(Boolean),
    };
    return broadcast(view);
  },
  applyView(view, event) {
    const p = viewPlayer(view, event.player as number);
    if (!p) return;
    const cardIds = (event.cardIds as string[]) ?? [];
    const zones = (event.zones as Record<string, string>) ?? {};
    const discardSet = new Set(cardIds);
    // 装备区:清除被弃的装备(与 apply 对称)
    p.equipment = removeFromEquipment(p.equipment, (id) => discardSet.has(id));
    // 手牌:只移除在 hand 区域的牌(判定区牌不在 hand/equip,不应减 handCount)。
    // 传入 hand 区子集,数量按其长度递减;数组过滤按集合匹配,与全量 discardSet 等价
    // (手牌数组不含判定区/装备区的 id)。
    removeCardsFromHand(p, cardIds.filter((id) => zones[id] === 'hand'));
    if (view.zones) {
      view.zones.discardPileCount += cardIds.length;
    }
  },
  toViewLog(event, _viewer) {
    const cardIds = event.cardIds;
    const count = Array.isArray(cardIds) ? cardIds.length : 0;
    const cardNames = event.cardNames as string[] | undefined;
    if (cardNames && cardNames.length > 0) {
      const names = cardNames.join('、');
      return { player: event.player as number, text: `弃置了 ${count} 张牌：${names}` };
    }
    return { player: event.player as number, text: `弃置了 ${count} 张牌` };
  },
};


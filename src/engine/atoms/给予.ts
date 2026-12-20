// src/engine/atoms/给予.ts
// 给予:从 from 玩家手牌将 cardId 给予 to 玩家
//
// 本 atom 的 apply + view 事件含信息分级。
import type { AtomDefinition, Card, ViewEventSplit, ViewEvent } from '../types';
import { addCardToHand, removeCardFromHand, requirePlayer, viewPlayer } from './_helpers';

export const 给予: AtomDefinition<{ cardId: string; from: number; to: number }> = {
  type: '给予',
  validate(state, atom) {
    if (!state.cardMap[atom.cardId]) return `card ${atom.cardId} not found`;
    const fromErr = requirePlayer(state, atom.from, 'from');
    if (fromErr) return fromErr;
    if (!state.players[atom.from].hand.includes(atom.cardId)) return `card not in from's hand`;
    return requirePlayer(state, atom.to, 'to');
  },
  apply(state, atom) {
    const fromIdx = atom.from;
    const toIdx = atom.to;
    state.players[fromIdx].hand = state.players[fromIdx].hand.filter((id) => id !== atom.cardId);
    state.players[toIdx].hand.push(atom.cardId);
  },
  effect: { sound: 'flip', animation: 'slide', duration: 600 },
  toViewEvents(_state, atom): ViewEventSplit {
    const effect = { sound: 'flip' as const, animation: 'slide' as const, duration: 600 };
    // toViewEvents 在 apply 之前调用,此时 cardId 还在 from 手牌里。
    // ownerView (from+to):都应看到 cardId 和牌名(从谁给到谁,什么牌)。
    // card 带整卡:接收方的视图 cardMap 里没有这张刚离开他人手牌的牌(按视角过滤),
    // applyView 需要它把手牌数组补齐(随后 cardMapSync 的 upsert 以权威整卡覆盖)。
    const ownerView: ViewEvent = {
      type: '给予',
      cardId: atom.cardId,
      card: _state.cardMap[atom.cardId],
      cardName: _state.cardMap[atom.cardId]?.name,
      from: atom.from,
      to: atom.to,
      effect,
    };
    // othersView:第三方只看到「谁给了谁一张牌」,不暴露 cardId
    const othersView: ViewEvent = {
      type: '给予',
      from: atom.from,
      to: atom.to,
      effect,
    };
    return {
      ownerViews: new Map([
        [atom.from, ownerView],
        [atom.to, ownerView],
      ]),
      othersView,
    };
  },
  applyView(view, event) {
    const cardId = event.cardId as string | undefined;
    const fromP = viewPlayer(view, event.from as number);
    if (fromP) removeCardFromHand(fromP, cardId);
    addCardToHand(view, event.to as number, cardId, event.card as Card | undefined);
  },
  toViewLog(event, viewer, resolveName) {
    const from = event.from as number;
    const to = event.to as number;
    const cardName = event.cardName as string | undefined;
    const toName = resolveName?.(to) ?? `P${to}`;
    // owner 视角(from+to)能看到具体牌面
    const isOwner = from === viewer || to === viewer;
    if (isOwner && cardName) {
      return { player: from, text: `将 ${cardName} 给予了 ${toName}` };
    }
    return { player: from, text: `给 ${toName} 一张牌` };
  },
};


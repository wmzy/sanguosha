// src/engine/atoms/获得.ts
// 获得:玩家获得一张牌(可选从指定玩家处)
//
// 本 atom 的 apply + view 事件含信息分级。
import type { AtomDefinition, Card, ViewEventSplit, ViewEvent } from '../types';
import { addCardToHand, removeCardFromHand, removeFromEquipment, requirePlayer, viewPlayer } from './_helpers';

export const 获得: AtomDefinition<{ player: number; cardId: string; from?: number }> = {
  type: '获得',
  validate(state, atom) {
    if (!state.cardMap[atom.cardId]) return `card ${atom.cardId} not found`;
    const err =
      requirePlayer(state, atom.player, 'player') ??
      (atom.from !== undefined ? requirePlayer(state, atom.from, 'from') : null);
    return err;
  },
  apply(state, atom) {
    if (atom.from !== undefined) {
      const fromP = state.players[atom.from];
      fromP.hand = fromP.hand.filter((id) => id !== atom.cardId);
      fromP.equipment = removeFromEquipment(fromP.equipment, (id) => id === atom.cardId);
    }
    state.players[atom.player].hand.push(atom.cardId);
  },
  effect: { sound: 'flip', animation: 'slide', duration: 600 },
  toViewEvents(state, atom): ViewEventSplit {
    const effect = { sound: 'flip' as const, animation: 'slide' as const, duration: 600 };
    // 判断牌来自哪个区域(供 applyView 精确更新)
    const fromZone =
      atom.from !== undefined
        ? state.players[atom.from].hand.includes(atom.cardId)
          ? ('hand' as const)
          : ('equipment' as const)
        : undefined;
    // ownerView:获得者看到完整牌信息 + 整卡(从他人手牌获得时,获得者的视图 cardMap
    // 按可见性过滤不含该牌,applyView 用它补齐手牌数组;随后 cardMapSync 整卡覆盖)
    const ownerView: ViewEvent = {
      type: '获得',
      player: atom.player,
      cardId: atom.cardId,
      card: state.cardMap[atom.cardId],
      cardName: state.cardMap[atom.cardId]?.name,
      ...(atom.from !== undefined ? { from: atom.from, fromZone } : {}),
      effect,
    };
    // othersView:第三方只看到「谁从谁那里获得了一张牌」不暴露 cardId
    // 例外:from 为装备区时须带 cardId —— 装备牌为公开信息,且 applyView 需 cardId
    // 才能在第三方视角正确清空装备槽(否则第三方视图装备槽残留,与权威 buildView 不一致)
    const othersView: ViewEvent = {
      type: '获得',
      player: atom.player,
      ...(atom.from !== undefined ? { from: atom.from, fromZone } : {}),
      ...(fromZone === 'equipment' ? { cardId: atom.cardId } : {}),
      effect,
    };
    // 给予者也需要看到 cardId 以同步手牌移除(applyView 需要 cardId 做 filter)
    const ownerViews = new Map([[atom.player, ownerView]]);
    if (atom.from !== undefined) {
      ownerViews.set(atom.from, ownerView);
    }
    return { ownerViews, othersView };
  },
  applyView(view, event) {
    const cardId = event.cardId as string | undefined;
    // 获得者不在 view 中时整体跳过(from 玩家的对称移除也不做,与原实现一致)
    if (!viewPlayer(view, event.player as number)) return;
    addCardToHand(view, event.player as number, cardId, event.card as Card | undefined);
    // from 玩家:手牌/装备移除(与 apply 对称)
    const from = event.from as number | undefined;
    const fromZone = event.fromZone as 'hand' | 'equipment' | undefined;
    if (from !== undefined) {
      const fromP = viewPlayer(view, from);
      if (fromP) {
        if (fromZone === 'equipment') {
          // 从装备区移除
          fromP.equipment = removeFromEquipment(fromP.equipment, (id) => id === cardId);
        } else {
          // 从手牌移除(handCount - 1;可见时同步 hand 数组)
          removeCardFromHand(fromP, cardId);
        }
      }
    }
  },
  toViewLog(event, viewer, resolveName) {
    const player = event.player as number;
    const cardName = event.cardName as string | undefined;
    const from = event.from as number | undefined;
    // owner 视角(获得者/给予者)能看到具体牌面
    const isOwner = player === viewer || from === viewer;
    if (from !== undefined) {
      const fromName = resolveName?.(from) ?? `P${from}`;
      if (isOwner && cardName) {
        return { player, text: `从 ${fromName} 处获得了 ${cardName}` };
      }
      return { player, text: `从 ${fromName} 处获得了一张牌` };
    }
    if (isOwner && cardName) {
      return { player, text: `获得了 ${cardName}` };
    }
    return { player, text: '获得了一张牌' };
  },
};


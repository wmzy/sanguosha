// src/engine/atoms/扣牌.ts
// 扣牌:于吉「蛊惑」专用——将一张手牌扣置(面朝下),声明为某张基本牌。
//
// 设计(隐藏信息):
//   - apply:手牌 → 弃牌堆(面朝下暂存)。牌的真实身份对其他人隐藏:
//     弃牌堆在 view 中仅投影数量(discardPileCount),且该牌在 core/face-down.ts 登记为
//     暗置(可见座次 = [扣牌者])——cardMap / visibleCardMap / 处理区投影对其他人都不含它
//     (cardId 本身编码牌面,只藏弃牌堆牌面不够)。扣牌者本人知道(由 ownerView 携带 cardId/牌面)。
//   - cardId 同步写入 localVars['蛊惑/扣牌'],声明写入 localVars['蛊惑/声明'],
//     供蛊惑 execute 后续揭示(展示 atom 清除暗置记录 → 亮出后全员可见)/给牌(移动牌
//     弃牌堆→手牌)/按声明生效读取。
//
// 为什么入弃牌堆而非独立"蛊惑区":
//   弃牌堆在 view 中只投影数量、不下发身份;面朝下扣置的牌语义上等同于"已离开手牌、
//   身份未公开",入弃牌堆(数量+1)+ 暗置登记即可表达,且后续假牌分支可直接用
//   「移动牌」(弃牌堆→质疑者手牌)取回,无需新造"取回扣牌"atom。
//   成功(真牌/无人质疑)分支牌留在弃牌堆(仍暗置,其他人始终看不到真身);假牌分支牌被
//   质疑者取走(弃牌堆-1,进入其手牌后按手牌规则对他人隐藏)。
import type { AtomDefinition, ViewEventSplit, ViewEvent, Card } from '../types';
import { pushToDiscardPile, removeCardFromHand, requirePlayer, viewPlayer } from './_helpers';
import { setFaceDown } from '../core/face-down';
import { GUHUO_DECLARED_KEY, GUHUO_WITHHELD_KEY } from '../rules/vars-keys';

export const 扣牌: AtomDefinition<{
  player: number;
  cardId: string;
  declaredName: string;
}> = {
  type: '扣牌',
  validate(state, atom) {
    const err = requirePlayer(state, atom.player, 'player');
    if (err) return err;
    if (!state.cardMap[atom.cardId]) return `card ${atom.cardId} not found`;
    if (!state.players[atom.player].hand.includes(atom.cardId)) return `card not in hand`;
    return null;
  },
  apply(state, atom) {
    const p = state.players[atom.player];
    // 手牌 → 弃牌堆(面朝下:身份不下发,仅数量)。入堆走 pushToDiscardPile 单点,
    // 面朝下语义不变——弃牌堆在 view 中仅投影数量,入堆的是原卡还是影子 id 对其他玩家不可见。
    p.hand = p.hand.filter((id) => id !== atom.cardId);
    pushToDiscardPile(state, atom.cardId);
    // 登记暗置(可见座次只有扣牌者本人):直到 展示 亮出(清除记录)或离开弃牌堆;
    // 入堆 id 取实际入堆的那张(影子卡经 resolveDiscardEntry 还原为原卡 id)。
    const entryId = state.zones.discardPile[state.zones.discardPile.length - 1];
    if (entryId !== undefined) {
      setFaceDown(state, entryId, [atom.player], { zone: '弃牌堆' });
    }
    // 记录扣牌与声明,供蛊惑后续阶段读取
    state.localVars[GUHUO_WITHHELD_KEY] = atom.cardId;
    state.localVars[GUHUO_DECLARED_KEY] = atom.declaredName;
  },
  effect: { sound: 'flip', animation: 'flip', duration: 800 },
  toViewEvents(state, atom): ViewEventSplit {
    const card: Card | undefined = state.cardMap[atom.cardId];
    const cardInfo = card ? { name: card.name, suit: card.suit, rank: card.rank } : null;
    const effect = { sound: 'flip' as const, animation: 'flip' as const, duration: 800 };
    // 扣牌者:看到完整牌面(知道自己扣了什么)+ 声明
    const ownerView: ViewEvent = {
      type: '扣牌',
      player: atom.player,
      cardId: atom.cardId,
      card: cardInfo,
      declaredName: atom.declaredName,
      effect,
    };
    // 其他人:只看到"于吉扣置一张牌,声明为X",不暴露真实牌面/cardId
    const othersView: ViewEvent = {
      type: '扣牌',
      player: atom.player,
      declaredName: atom.declaredName,
      effect,
    };
    return { ownerViews: new Map([[atom.player, ownerView]]), othersView };
  },
  applyView(view, event) {
    // 手牌 -1(扣牌者);若当前视角是扣牌者,精确移除 cardId
    const p = viewPlayer(view, event.player as number);
    if (p) removeCardFromHand(p, event.cardId as string | undefined);
    // 弃牌堆 +1(面朝下:仅数量,不下发牌面)
    if (view.zones) view.zones.discardPileCount += 1;
  },
  toViewLog(event, viewer) {
    const declared = event.declaredName as string;
    const isOwner = viewer === (event.player as number);
    if (isOwner && event.card) {
      const c = event.card as { suit: string; rank: string };
      return { player: event.player as number, text: `蛊惑:扣置 ${c.suit}${c.rank},声明为【${declared}】` };
    }
    return { player: event.player as number, text: `蛊惑:扣置一张手牌,声明为【${declared}】` };
  },
};


// src/engine/atoms/rank-timing.ts
// 拼点两步化编排时机 atom 定义(对齐 出牌流程重设计.md 模块 G / rankcompare.md):
//   - 拼点扣置 / 拼点亮出 / 拼点后
//   由 src/engine/rank-flow.ts 的编排函数 runRankCompareFlow 在拼点流程中依次发出。
//
// 三时机职责:
//   拼点扣置(实质 atom):apply 把两张拼点牌从手牌移入处理区(面朝下),并在
//     core/face-down.ts 登记暗置(可见座次 = 各自的扣置者)。toViewEvents 实现信息分级——
//     发起方的事件只带自己的 initiatorCard(+牌面),目标方只带自己的 targetCard(+牌面),
//     其他人两张的 cardId/牌面都拿不到(cardId 本身编码牌面;扣置期间 cardMap、处理区投影、
//     拼点扣置事件三条通道都不向非扣置者暴露;参考 蛊惑 扣牌 atom 的 ownerViews 模式)。
//   拼点亮出(亮出 atom):apply 清除两张牌的暗置记录(亮出即公开);toViewEvents 向全员
//     公开两张牌面与 cardId,applyView 把两张牌 id 补进处理区(扣置期间只有扣置者视图持有
//     自己的 id,亮出后全员视图补齐,与 buildView 收敛)。参考 蛊惑 展示 atom。
//   拼点后(纯标记 atom):validate 恒通过、apply 无副作用,只提供 before/after hook 注册点。
//     无 before hook 时 toViewEvents 返回 null(与 damage-timing / move-timing 一致)。
import type { AtomDefinition, GameState, ViewEventSplit, ViewEvent, Card } from '../types';
import { broadcast, removeCardFromHand, requirePlayer, viewPlayer } from './_helpers';
import { clearFaceDown, setFaceDown } from '../core/face-down';
import { makeTimingAtom } from './_timing';

/** 拼点时机 atom 的公共形状(扣置/亮出)。 */
type RankCompareAtom = {
  initiator: number;
  target: number;
  initiatorCard: string;
  targetCard: string;
};

/** 校验 initiator/target 玩家存在(纯标记视角;不校验存活/手牌——编排函数前置保证)。 */
function validateRankCompare(state: GameState, atom: RankCompareAtom): string | null {
  const err = requirePlayer(state, atom.initiator, 'initiator');
  if (err) return err;
  return requirePlayer(state, atom.target, 'target');
}

function cardFace(card: Card | undefined): { name: string; suit: string; rank: string } | null {
  return card ? { name: card.name, suit: card.suit, rank: card.rank } : null;
}

// ── 时机1:拼点扣置(两张拼点牌从手牌移入处理区,面朝下) ──────────
// apply 直接搬运(不走 移动牌 atom——后者 toViewEvents 固定广播牌面为「打出」,会破坏面朝下)。
// 处理区优先用栈顶结算帧;无帧则用 zones.processing(与 移动牌/拼点 atom 一致)。
export const 拼点扣置: AtomDefinition<RankCompareAtom> = {
  type: '拼点扣置',
  validate: validateRankCompare,
  apply(state, atom) {
    const frame = state.settlementStack[state.settlementStack.length - 1];
    const dest = frame ? frame.cards : state.zones.processing;
    const moves: Array<{ player: number; cardId: string }> = [
      { player: atom.initiator, cardId: atom.initiatorCard },
      { player: atom.target, cardId: atom.targetCard },
    ];
    for (const { player, cardId } of moves) {
      if (!cardId) continue;
      const p = state.players[player];
      if (!p) continue;
      p.hand = p.hand.filter((id) => id !== cardId);
      dest.push(cardId);
      // 登记暗置:面朝下期间只有扣置者本人可见(cardMap / 处理区投影 / 本事件都不给他人 id)。
      setFaceDown(state, cardId, [player], { zone: '处理区' });
    }
  },
  effect: { sound: 'flip', animation: 'flip', duration: 800 },
  toViewEvents(state, atom): ViewEventSplit {
    const initFace = cardFace(state.cardMap[atom.initiatorCard]);
    const tgtFace = cardFace(state.cardMap[atom.targetCard]);
    const effect = { sound: 'flip' as const, animation: 'flip' as const, duration: 800 };
    const base = {
      type: '拼点扣置',
      initiator: atom.initiator,
      target: atom.target,
      effect,
    };
    // 发起方:只带自己的拼点牌 cardId + 牌面(目标牌的 cardId 编码牌面 → 不给)
    const initiatorView: ViewEvent = {
      ...base,
      initiatorCard: atom.initiatorCard,
      initiatorCardFace: initFace,
    };
    // 目标方:只带自己的拼点牌 cardId + 牌面(发起方牌面朝下)
    const targetView: ViewEvent = {
      ...base,
      targetCard: atom.targetCard,
      targetCardFace: tgtFace,
    };
    // 其他人:两张牌的 cardId 与牌面都不可见;applyView 据缺失的 id 只减手牌计数
    const othersView: ViewEvent = { ...base };
    return {
      ownerViews: new Map([
        [atom.initiator, initiatorView],
        [atom.target, targetView],
      ]),
      othersView,
    };
  },
  applyView(view, event) {
    const initiator = event.initiator as number;
    const target = event.target as number;
    // 只有扣置者自己的事件带自己的卡 id;缺失 → removeCardFromHand 只减计数。
    const initiatorCard = event.initiatorCard as string | undefined;
    const targetCard = event.targetCard as string | undefined;
    // 双方各从手牌移除一张(handCount -1,有 id 时按 id 精确过滤)
    const removeOne = (playerIdx: number, cardId: string | undefined): void => {
      const p = viewPlayer(view, playerIdx);
      if (p) removeCardFromHand(p, cardId);
    };
    removeOne(initiator, initiatorCard);
    removeOne(target, targetCard);
    // 扣置者把自己的牌 id 记入处理区(settlementStack 顶帧 + zones.processing 双写,
    // 与 移动牌「打出」对称);另一张牌在 拼点亮出 时由全员补齐。
    if (view.zones) {
      if (initiatorCard) view.zones.processing.push(initiatorCard);
      if (targetCard) view.zones.processing.push(targetCard);
    }
    const f = view.settlementStack[view.settlementStack.length - 1];
    if (f) {
      if (initiatorCard) f.cards.push(initiatorCard);
      if (targetCard) f.cards.push(targetCard);
    }
  },
  toViewLog(event, viewer) {
    const initiator = event.initiator as number;
    const target = event.target as number;
    const myFace =
      viewer === initiator
        ? (event.initiatorCardFace as { suit: string; rank: string } | undefined)
        : viewer === target
          ? (event.targetCardFace as { suit: string; rank: string } | undefined)
          : undefined;
    if (myFace) {
      return { player: initiator, text: `拼点:扣置 ${myFace.suit}${myFace.rank}(面朝下)` };
    }
    return { player: initiator, text: '拼点:扣置一张牌(面朝下)' };
  },
};


// ── 时机2:拼点亮出(同时亮出两张拼点牌,全员公开牌面) ──────────
// 亮出 atom:牌已在处理区(由 拼点扣置 移入);apply 清除两张牌的暗置记录 → cardMap /
// buildView 的处理区投影从此对全员可见。toViewEvents 向全员广播两张牌的 cardId/牌面
// (参考 蛊惑 展示 atom)。
export const 拼点亮出: AtomDefinition<RankCompareAtom> = {
  type: '拼点亮出',
  validate: validateRankCompare,
  apply(state, atom) {
    // 亮出即公开:清除暗置记录(牌仍在处理区,直到后续 移动牌/弃牌 移走)。
    clearFaceDown(state, atom.initiatorCard);
    clearFaceDown(state, atom.targetCard);
  },
  effect: { sound: 'flip', animation: 'flip', duration: 600 },
  toViewEvents(state, atom): ViewEventSplit {
    const view: ViewEvent = {
      type: '拼点亮出',
      initiator: atom.initiator,
      target: atom.target,
      initiatorCard: atom.initiatorCard,
      targetCard: atom.targetCard,
      initiatorCardFace: cardFace(state.cardMap[atom.initiatorCard]),
      targetCardFace: cardFace(state.cardMap[atom.targetCard]),
      effect: { sound: 'flip', animation: 'flip', duration: 600 },
    };
    return broadcast(view);
  },
  applyView(view, event) {
    const a = event.initiatorCard as string | undefined;
    const b = event.targetCard as string | undefined;
    if (!a || !b) return;
    // 亮出:两张牌 id 在此刻对所有视角公开。扣置期间只有扣置者视图持有自己那张的 id
    // (发起方视图尾有 a;目标方视图尾有 b;其他人视图两张都没有)。按 buildView 的权威
    // 顺序(拼点扣置 apply 先移 a 后移 b → [...已有, a, b])把两张补齐:
    // 与全量视图(亮出后暗置记录已清除 → 处理区投影含两张)逐位一致。
    const mergePair = (list: string[]): void => {
      const ia = list.indexOf(a);
      const ib = list.indexOf(b);
      if (ia >= 0 && ib >= 0) return;
      if (ia >= 0) list.splice(ia + 1, 0, b);
      else if (ib >= 0) list.splice(ib, 0, a);
      else list.push(a, b);
    };
    if (view.zones) mergePair(view.zones.processing);
    const f = view.settlementStack[view.settlementStack.length - 1];
    if (f) mergePair(f.cards);
  },
  toViewLog(event) {
    const iFace = event.initiatorCardFace as { suit: string; rank: string } | undefined;
    const tFace = event.targetCardFace as { suit: string; rank: string } | undefined;
    const initiator = event.initiator as number;
    const target = event.target as number;
    const iStr = iFace ? `${iFace.suit}${iFace.rank}` : '?';
    const tStr = tFace ? `${tFace.suit}${tFace.rank}` : '?';
    return { player: initiator, text: `拼点亮出:${iStr} vs ${tStr}(目标 ${target})` };
  },
};


// ── 时机3:拼点后(纯标记,after-hook 触发拼点后效果) ────────────
// result 由编排函数确定后透传('赢'/'没赢'),供 拼点后 hook 读取。
// 携带 initiatorCard/targetCard:钩子(酣战获杀/纵适获牌)据此定位拼点牌(在弃牌堆中)。
// 无 before hook 时静默(no-op 视图),与 damage-timing / move-timing 一致。
/** 拼点后 的公共形状(两张拼点牌 + 胜负结果)。 */
type RankAfterAtom = RankCompareAtom & { result: '赢' | '没赢' };

/** 通知事件 payload:initiator/target/两张拼点牌 + result(hook 据此分支)。 */
function rankAfterView(type: string, atom: RankAfterAtom): ViewEvent {
  return {
    type,
    initiator: atom.initiator,
    target: atom.target,
    initiatorCard: atom.initiatorCard,
    targetCard: atom.targetCard,
    result: atom.result,
  };
}

export const 拼点后: AtomDefinition<RankAfterAtom> = makeTimingAtom<RankAfterAtom>(
  '拼点后',
  validateRankCompare,
  rankAfterView,
);


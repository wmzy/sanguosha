// src/engine/atoms/当作.ts
// 转化技包装:将 N 张手牌"转化"为指定牌(如将红牌当【杀】)。
// - 单张(武圣):1 张手牌 → 影子卡(suit/color 继承原卡,shadowOf=原卡)
// - 多张(丈八蛇矛):N 张手牌 → 1 张影子卡(suit='',颜色取综合:同色→该色/异色→无色,shadowOf 留空)
//
// shadowId 由调用方(技能)生成并传入,atom 零感知技能名。
// outputName 决定转化后的牌名。rollback(删影子/还原卡)由调用方技能回调负责,本 atom 不处理。
import type { AtomDefinition, Card, ViewEventSplit, ViewEvent } from '../types';
import type { Color } from '../../engine/types';
import { removeCardsFromHand, requirePlayer, viewPlayer } from './_helpers';
import { upsertCard } from '../core/card-map';
import { 基本牌列表, 锦囊牌列表, 装备牌列表 } from '../data/card-defs';

/** 牌名→类型映射(从卡牌定义派生,数据驱动,不硬编码牌名)。
 *  模块加载时构建一次,覆盖所有标准卡牌(基本/锦囊/装备)。 */
const CARD_TYPE_MAP: ReadonlyMap<string, Card['type']> = (() => {
  const map = new Map<string, Card['type']>();
  for (const def of [...基本牌列表, ...锦囊牌列表, ...装备牌列表]) {
    map.set(def.name, def.type);
  }
  return map;
})();

/** 根据转化后的牌名推断卡牌类型。
 *  从卡牌定义派生的静态映射查询;未知牌名默认 '基本牌'(常见转化场景)。 */
function inferCardType(name: string): Card['type'] {
  return CARD_TYPE_MAP.get(name) ?? '基本牌';
}

/**
 * 转化后牌的颜色:
 * - 单张:继承原卡颜色
 * - 多张:全同色→该色;含异色→'无色'
 */
function transformColor(cardIds: string[], cardMap: Record<string, Card>): Color {
  if (cardIds.length === 1) return cardMap[cardIds[0]]?.color ?? '无色';
  let color: Color | undefined;
  for (const id of cardIds) {
    const c = cardMap[id]?.color;
    if (!c) return '无色';
    if (color === undefined) color = c;
    else if (color !== c) return '无色';
  }
  return color ?? '无色';
}

export const 当作: AtomDefinition<{
  player: number;
  cardIds: string[];
  shadowId: string;
  outputName: string;
  /** 可选:转化后牌的伤害属性(用于疠火等需要转化出火杀的场景)。不传则不设。 */
  outputDamageType?: '普通' | '火焰' | '雷电';
}> = {
  type: '当作',
  validate(state, atom) {
    const err = requirePlayer(state, atom.player, 'player');
    if (err) return err;
    const self = state.players[atom.player];
    if (!self.alive) return 'player not alive';
    const allInHand = atom.cardIds.every((id) => self.hand.includes(id));
    if (!allInHand) return 'cards not in hand';
    const allExist = atom.cardIds.every((id) => state.cardMap[id]);
    if (!allExist) return 'cards not found';
    return null;
  },
  apply(state, atom) {
    const self = state.players[atom.player];
    const firstCard = state.cardMap[atom.cardIds[0]];
    const single = atom.cardIds.length === 1;
    const shadow: Card = {
      id: atom.shadowId,
      name: atom.outputName,
      suit: single ? firstCard.suit : '',
      color: transformColor(atom.cardIds, state.cardMap),
      rank: firstCard.rank,
      type: inferCardType(atom.outputName),
      shadowOf: single ? atom.cardIds[0] : undefined,
      ...(atom.outputDamageType ? { damageType: atom.outputDamageType } : {}),
    };
    upsertCard(state, shadow);
    self.hand = self.hand.filter((c) => !atom.cardIds.includes(c));
    self.hand.push(atom.shadowId);
  },
  effect: { sound: 'flip', animation: 'flash', duration: 400 },
  toViewEvents(_state, atom): ViewEventSplit {
    const effect = { sound: 'flip' as const, animation: 'flash' as const, duration: 400 };
    const ownerView: ViewEvent = {
      type: '当作',
      player: atom.player,
      cardIds: atom.cardIds,
      shadowId: atom.shadowId,
      outputName: atom.outputName,
      outputDamageType: atom.outputDamageType,
      effect,
    };
    const othersView: ViewEvent = {
      type: '当作',
      player: atom.player,
      count: atom.cardIds.length,
      effect,
    };
    return {
      ownerViews: new Map([[atom.player, ownerView]]),
      othersView,
    };
  },
  applyView(view, event) {
    const p = viewPlayer(view, event.player as number);
    if (!p) return;

    const ev = event as Record<string, unknown>;
    const cardIds = ev.cardIds as string[] | undefined;
    const shadowId = ev.shadowId as string | undefined;
    const count = (ev.count as number | undefined) ?? cardIds?.length ?? 1;
    const outputName = typeof ev.outputName === 'string' ? ev.outputName : '杀';

    if (cardIds && shadowId && p.hand) {
      let shadowCard = view.cardMap[shadowId];
      if (!shadowCard) {
        const origCard = view.cardMap[cardIds[0]];
        const single = count === 1;
        const outputDamageType = ev.outputDamageType as '普通' | '火焰' | '雷电' | undefined;
        shadowCard = {
          id: shadowId,
          name: outputName,
          suit: single ? (origCard?.suit ?? '') : '',
          color: transformColor(cardIds, view.cardMap),
          rank: origCard?.rank ?? 'A',
          type: inferCardType(outputName),
          shadowOf: single ? cardIds[0] : undefined,
          ...(outputDamageType ? { damageType: outputDamageType } : {}),
        };
        view.cardMap[shadowId] = shadowCard;
      }
      // 转化净效果 = N 张原牌出、1 张影子进:分解为「集合移除 -N」+「影子回填 +1」
      removeCardsFromHand(p, cardIds);
      p.hand.push(shadowCard);
      p.handCount += 1;
    } else {
      // others 视角(无 cardIds / hand 不可见):只按净额 -(count-1) 调计数
      p.handCount = Math.max(0, p.handCount - (count - 1));
    }
  },
  toViewLog(event) {
    const ev = event as Record<string, unknown>;
    return {
      player: event.player as number,
      text: `使用转化出${typeof ev.outputName === 'string' ? ev.outputName : '牌'}`,
    };
  },
};


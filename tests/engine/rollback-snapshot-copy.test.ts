// 回滚快照必须隔离全部可变数据:快照后对活状态的原地修改不得改变快照,
// restoreState 必须把新副本交还活状态,同一快照可重复还原且互不污染。
import { describe, it, expect } from 'vitest';
import { snapshotState, restoreState } from '../../src/engine/core/rollback';
import { mutateCard } from '../../src/engine/core/card-map';
import { DISTANCE_ATTACK_RANGE_KEY } from '../../src/engine/rules/vars-keys';
import { createGameState, suitColor } from '../../src/engine/types';
import type { Card, GameState, PlayerState, SettlementFrame } from '../../src/engine/types';

function mkCard(
  id: string,
  name: string,
  suit: '♠' | '♥' | '♣' | '♦',
  rank: string,
  extra: Partial<Card> = {},
): Card {
  return {
    id,
    name,
    suit,
    color: suitColor(suit),
    rank,
    type: '基本牌',
    ...extra,
  };
}

function mkPlayer(index: number, name: string, hand: string[]): PlayerState {
  return {
    index,
    name,
    character: name,
    health: 4,
    maxHealth: 4,
    alive: true,
    hand,
    equipment: {},
    skills: [],
    vars: {},
    marks: [],
    pendingTricks: [],
    tags: [],
    judgeZone: [],
    faction: '群',
  };
}

function mkFrame(): SettlementFrame {
  return {
    skillId: '杀',
    from: 0,
    params: {
      cardId: 'c1',
      targets: [1, 2],
      resolvedTargets: [1, 2],
      nested: { list: [{ a: 1 }], flag: true },
    },
    cards: ['c1'],
    cancelled: false,
  };
}

function makeState(): GameState {
  const players = [
    mkPlayer(0, 'P0', ['c1', 'c2']),
    mkPlayer(1, 'P1', ['c3']),
  ];
  players[0].equipment = { 武器: 'w1' };
  players[0].vars = { pv: { list: [1, 2] } };
  const state = createGameState({
    players,
    cardMap: {
      c1: mkCard('c1', '杀', '♥', '5', { description: '原描述' }),
      c2: mkCard('c2', '闪', '♠', '6'),
      c3: mkCard('c3', '桃', '♦', '7'),
      w1: mkCard('w1', '青釭剑', '♠', '6', { type: '装备牌', subtype: '武器', range: 2 }),
    },
    currentPlayerIndex: 0,
    phase: '出牌',
    turn: { round: 1, phase: '出牌', vars: { turnProbe: { list: [1, 2] } } },
  });
  state.zones = { deck: ['c1', 'c2'], discardPile: ['c3'], processing: [] };
  state.settlementStack = [mkFrame()];
  state.atomStack = [{ type: '摸牌', player: 0, count: 2 }];
  state.localVars = { probe: { nested: { list: [1, 2] }, flag: true } };
  state.marks = [{ id: 'mark/1', scope: 0, payload: { nested: { list: [1, 2] } } }];
  return state;
}

const frameParams = (frame: SettlementFrame): {
  targets: number[];
  resolvedTargets: number[];
  nested: { list: Array<{ a: number }>; flag: boolean };
} => frame.params as unknown as {
  targets: number[];
  resolvedTargets: number[];
  nested: { list: Array<{ a: number }>; flag: boolean };
};

describe('rollback 快照隔离可变数据', () => {
  it('快照后 mutateCard 改既有牌 suit/color/description,restoreState 恢复原牌面与装备 vars', () => {
    const state = makeState();
    const mapRef = state.cardMap;
    const original = { ...state.cardMap['c1'] };
    const snap = snapshotState(state, true);

    mutateCard(state, 'c1', (card) => {
      card.suit = '♠';
      card.color = suitColor('♠');
      card.description = '被修改';
    });
    mutateCard(state, 'w1', (card) => {
      card.range = 9;
    });

    restoreState(state, snap);

    expect(state.cardMap['c1']).toEqual(original);
    expect(state.cardMap).toBe(mapRef);
    expect(state.cardMap['w1'].range).toBe(2);
    expect(state.players[0].vars[DISTANCE_ATTACK_RANGE_KEY]).toBe(2);
  });

  it('快照后修改结算帧嵌套 params/cards/cancelled 及帧字段,restoreState 恢复', () => {
    const state = makeState();
    const frame = state.settlementStack[0];
    const expected = structuredClone(frame);
    const snap = snapshotState(state, true);

    const params = frameParams(frame);
    params.targets.push(99);
    params.resolvedTargets[0] = 88;
    params.nested.list.push({ a: 2 });
    params.nested.flag = false;
    frame.cards.push('c9');
    frame.cancelled = true;
    frame.skillId = '顺手牵羊';
    frame.from = 1;

    restoreState(state, snap);

    expect(state.settlementStack).toEqual([expected]);
    expect(state.settlementStack[0]).not.toBe(frame);
  });

  it('同一快照连续 restore 两次结果一致,第一次 restore 后原地改活状态不污染第二次', () => {
    const state = makeState();
    const expectedCard = { ...state.cardMap['c1'] };
    const expectedFrame = structuredClone(state.settlementStack[0]);
    const snap = snapshotState(state, true);

    // 快照后首次原地修改 → 第一次 restore 应恢复
    mutateCard(state, 'c1', (card) => {
      card.suit = '♠';
      card.color = suitColor('♠');
      card.description = '首次改动';
    });
    const liveParams = frameParams(state.settlementStack[0]);
    liveParams.nested.flag = false;
    state.settlementStack[0].cards.push('c9');
    state.settlementStack[0].cancelled = true;
    restoreState(state, snap);

    const first = {
      card: { ...state.cardMap['c1'] },
      stack: structuredClone(state.settlementStack),
      localVars: structuredClone(state.localVars),
      turn: structuredClone(state.turn),
      marks: structuredClone(state.marks),
      hand: [...state.players[0].hand],
      playerVars: structuredClone(state.players[0].vars),
      deck: [...state.zones.deck],
      atomStackLength: state.atomStack.length,
    };
    expect(first.card).toEqual(expectedCard);
    expect(first.stack).toEqual([expectedFrame]);

    // 第一次 restore 后对活状态每个可变嵌套对象/数组/Card 原地修改 → 不得污染快照
    mutateCard(state, 'c1', (card) => {
      card.suit = '♣';
      card.color = suitColor('♣');
      card.description = '第二次改动';
    });
    const liveParamsAgain = frameParams(state.settlementStack[0]);
    liveParamsAgain.targets.push(7);
    liveParamsAgain.nested.list.push({ a: 3 });
    liveParamsAgain.nested.flag = false;
    state.settlementStack[0].cards.push('c10');
    state.settlementStack[0].cancelled = true;
    state.settlementStack.push(mkFrame());
    const localProbe = state.localVars.probe as unknown as {
      nested: { list: number[] };
      flag: boolean;
    };
    localProbe.nested.list.push(99);
    localProbe.flag = false;
    const turnProbe = state.turn.vars.turnProbe as unknown as { list: number[] };
    turnProbe.list.push(99);
    const markPayload = state.marks[0].payload as unknown as { nested: { list: number[] } };
    markPayload.nested.list.push(99);
    state.marks.push({ id: 'mark/2', scope: 1 });
    state.players[0].hand.push('c99');
    const playerVar = state.players[0].vars.pv as unknown as { list: number[] };
    playerVar.list.push(99);
    state.zones.deck.push('c99');
    state.atomStack.push({ type: '弃置', player: 0, cardIds: [] });

    restoreState(state, snap);

    expect(state.cardMap['c1']).toEqual(first.card);
    expect(state.settlementStack).toEqual(first.stack);
    expect(state.localVars).toEqual(first.localVars);
    expect(state.turn).toEqual(first.turn);
    expect(state.marks).toEqual(first.marks);
    expect(state.players[0].hand).toEqual(first.hand);
    expect(state.players[0].vars).toEqual(first.playerVars);
    expect(state.zones.deck).toEqual(first.deck);
    expect(state.atomStack.length).toBe(first.atomStackLength);
  });

  it('enabled=false 路径行为不变:restoreState 不做任何还原', () => {
    const state = makeState();
    state.viewBuffering = true;
    const snap = snapshotState(state, false);
    expect(snap.enabled).toBe(false);

    mutateCard(state, 'c1', (card) => {
      card.suit = '♠';
      card.color = suitColor('♠');
    });
    state.localVars['changed'] = true;
    state.settlementStack[0].cancelled = true;
    state.viewBuffering = false;

    restoreState(state, snap);

    expect(state.cardMap['c1'].suit).toBe('♠');
    expect(state.cardMap['c1'].color).toBe('黑');
    expect(state.localVars['changed']).toBe(true);
    expect(state.settlementStack[0].cancelled).toBe(true);
    expect(state.viewBuffering).toBe(false);
  });
});

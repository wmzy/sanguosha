// src/client/utils/memo.ts 的「内容级可比较键」单测 + 真实消息路径验证。
//
// 背景:viewReducer 现为 immer COW——msg.view 事件只重建被写的 slice,
// 未触碰的 player 保持引用。本文件把「内容级比较键」落成可执行规格:
//   1) 单元语义:键在何种差异下判不等;
//   2) 真实消息路径(applyServerMessage,浏览器经 HeadlessGameClient 走同一路径):
//      msg.view 事件 → 被写 player 换引用、未写 player 保持引用,内容键仍相等;
//      pending-only 事件 → view.players 引用保持(⇒ 消息形态限定)。
//
// 环境:node(不用 jsdom)。本文件只做纯逻辑与服务端渲染取样,
// 不引入 DOM 环境可避免 isolate:false 下 jsdom 拆环境时残留的异步任务外溢到后续测试文件。
import { describe, it, expect } from 'vitest';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import {
  handIdsEqual,
  playerNamesAliveEqual,
  seatOrderEqual,
} from '../../src/client/utils/memo';
import { applyServerMessage } from '../../src/client/headless/viewMaintainer';
import { useSeatOrder } from '../../src/client/hooks/useSeatOrder';
import type { Card, GameView } from '../../src/engine/types';

type Player = GameView['players'][number];

const makeCard = (id: string): Card => ({
  id,
  name: '杀',
  suit: '♠',
  color: '黑',
  rank: 'A',
  type: '基本牌',
});

const makePlayer = (
  index: number,
  name: string,
  character: string,
  over: Partial<Player> = {},
): Player => ({
  index,
  name,
  character,
  health: 4,
  maxHealth: 4,
  alive: true,
  equipment: {},
  skills: [],
  handCount: 0,
  marks: [],
  ...over,
});

const makeView = (): GameView => ({
  viewer: 0,
  currentPlayerIndex: 0,
  phase: '出牌',
  turn: { round: 1, phase: '出牌', vars: {} },
  players: [
    makePlayer(0, '刘备', '刘备', {
      handCount: 2,
      hand: [makeCard('c1'), makeCard('c2')],
    }),
    makePlayer(1, '孙权', '孙权', { handCount: 1 }),
  ],
  cardMap: { c1: makeCard('c1'), c2: makeCard('c2') },
  pending: null,
  deadline: null,
  deadlineTotalMs: 0,
  log: [],
  settlementStack: [],
  zones: { deckCount: 100, discardPileCount: 0, processing: [] },
});

/** 取 useSeatOrder 的真实输出(服务端渲染取样,无 DOM/调度器副作用)。 */
function captureSeatOrder(view: GameView, perspectiveIdx: number): GameView['players'] {
  let captured: GameView['players'] = [];
  function Capture(): null {
    captured = useSeatOrder(view, perspectiveIdx);
    return null;
  }
  renderToString(createElement(Capture));
  return captured;
}

describe('handIdsEqual · 手牌内容键(card id 序列)', () => {
  it('id 序列相同即判等(与对象引用无关)', () => {
    expect(handIdsEqual([makeCard('c1')], [makeCard('c1')])).toBe(true);
    expect(handIdsEqual([], [])).toBe(true);
  });

  it('id 不同 / 顺序不同 / 长度不同都判不等', () => {
    expect(handIdsEqual([makeCard('c1')], [makeCard('c2')])).toBe(false);
    expect(handIdsEqual([makeCard('c1'), makeCard('c2')], [makeCard('c2'), makeCard('c1')])).toBe(false);
    expect(handIdsEqual([makeCard('c1')], [makeCard('c1'), makeCard('c2')])).toBe(false);
  });
});

describe('seatOrderEqual · 座位序内容键(index/name/alive/character 元组)', () => {
  const a = [makePlayer(0, '刘备', '刘备'), makePlayer(1, '孙权', '孙权')];
  const b = [makePlayer(0, '刘备', '刘备'), makePlayer(1, '孙权', '孙权')];

  it('元组相同即判等', () => {
    expect(seatOrderEqual(a, b)).toBe(true);
  });

  it('name / alive / character 任一变化即判不等', () => {
    expect(seatOrderEqual(a, [b[0], makePlayer(1, '曹操', '孙权')])).toBe(false);
    expect(seatOrderEqual(a, [b[0], makePlayer(1, '孙权', '孙权', { alive: false })])).toBe(false);
    expect(seatOrderEqual(a, [b[0], makePlayer(1, '孙权', '曹操')])).toBe(false);
  });

  it('顺序不同即判不等', () => {
    expect(seatOrderEqual(a, [b[1], b[0]])).toBe(false);
    expect(seatOrderEqual(a, [b[0]])).toBe(false);
  });
});

describe('playerNamesAliveEqual · 玩家名/存活序列', () => {
  it('name/alive 相同即判等,任一变化即判不等', () => {
    const a = [makePlayer(0, '刘备', '刘备'), makePlayer(1, '孙权', '孙权')];
    const b = [makePlayer(0, '刘备', '刘备'), makePlayer(1, '孙权', '孙权')];
    expect(playerNamesAliveEqual(a, b)).toBe(true);
    expect(playerNamesAliveEqual(a, [b[0], makePlayer(1, '曹操', '孙权')])).toBe(false);
    expect(playerNamesAliveEqual(a, [b[0], makePlayer(1, '孙权', '孙权', { alive: false })])).toBe(false);
    expect(playerNamesAliveEqual(a, [b[0]])).toBe(false);
  });
});

describe('真实消息路径 · msg.view 事件只重建被写切片', () => {
  it('event+view:被写 player 换引用、其余 player 保持引用,三个内容键相等', () => {
    const prev = makeView();
    const res = applyServerMessage(prev, 1, {
      type: 'event',
      seq: 2,
      timestamp: 0,
      view: { type: '摸牌', player: 1, count: 1 },
    });
    const next = res.view!;

    // 事件确实生效(不是空转):他人手牌计数 +1
    expect(next.players[1].handCount).toBe(prev.players[1].handCount + 1);

    // immer COW:根/players 数组与「被写 player」换引用,未触碰的 player 保持引用
    expect(next).not.toBe(prev);
    expect(next.players).not.toBe(prev.players);
    expect(next.players[1]).not.toBe(prev.players[1]); // 摸牌者
    expect(next.players[0]).toBe(prev.players[0]); // 未触碰
    expect(next.players[0].hand).toBe(prev.players[0].hand);

    // 内容键保持相等 ⇒ comparator 在主流消息形态下可命中
    expect(handIdsEqual(prev.players[0].hand!, next.players[0].hand!)).toBe(true);
    expect(playerNamesAliveEqual(prev.players, next.players)).toBe(true);
    expect(seatOrderEqual(prev.players, next.players)).toBe(true);
  });

  it('orderedPlayers(真实 useSeatOrder)在同一事件下保持未触碰座位引用、内容键不变', () => {
    const prev = makeView();
    const res = applyServerMessage(prev, 1, {
      type: 'event',
      seq: 2,
      timestamp: 0,
      view: { type: '摸牌', player: 1, count: 1 },
    });
    const next = res.view!;

    const prevOrder = captureSeatOrder(prev, 0);
    const nextOrder = captureSeatOrder(next, 0);
    expect(nextOrder).not.toBe(prevOrder);
    expect(nextOrder[0]).toBe(prevOrder[0]); // 未触碰的视角座位
    expect(nextOrder[1]).not.toBe(prevOrder[1]); // 摸牌者
    expect(seatOrderEqual(prevOrder, nextOrder)).toBe(true);
  });

  it('pending-only 事件:仅顶层 view 变,view.players 引用保持(消息形态限定)', () => {
    const prev = makeView();
    const res = applyServerMessage(prev, 1, {
      type: 'event',
      seq: 2,
      timestamp: 0,
      pending: {
        type: 'awaits',
        atom: { type: '请求回应', requestType: '制衡', target: 0 } as never,
        prompt: { type: 'confirm', title: '制衡' },
        target: 0,
        isBlocking: true,
      },
    });
    const next = res.view!;

    expect(next).not.toBe(prev);
    expect(next.players).toBe(prev.players);
    expect(next.players[0]).toBe(prev.players[0]);
    expect(next.pending).not.toBe(null);
  });
});

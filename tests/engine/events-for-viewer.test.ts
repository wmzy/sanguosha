// tests/engine/events-for-viewer.test.ts
// eventsForViewer 的 sinceSeq 水位过滤:内部以二分定位首个 seq > sinceSeq 的条目
// (atomHistory 由引擎按 seq 严格递增写入:apply / notifyPendingResolved / pushNotify /
// pendingChanged 四处均先 state.seq += 1 再 push;rollback 同时截断 history 与回退 seq;
// 服务端裁剪只从头部摘除)。
//
// 这里用「线性参考实现」(改造前的逐条 skip)在大量边界/随机 sinceSeq 下逐项比对,
// 固定二分与线性的输出等价——包括重复 seq、越界值、NaN、±Infinity、小数水位。
import { describe, it, expect } from 'vitest';
import { createGameState } from '../../src/engine/types';
import type { AppliedAtomEntry, GameEventEnvelope, GameState, Json, ViewEvent } from '../../src/engine/types';
import { eventsForViewer } from '../../src/engine/view/events-for-viewer';

/** 改造前的线性实现(参考语义):逐条跳过 seq <= sinceSeq。 */
function linearEventsForViewer(state: GameState, viewer: number, sinceSeq = 0): GameEventEnvelope[] {
  const out: GameEventEnvelope[] = [];
  for (const entry of state.atomHistory) {
    if (entry.seq <= sinceSeq) continue;
    const envelope: GameEventEnvelope = { seq: entry.seq, timestamp: entry.timestamp };
    if (entry.kind === 'atom' || entry.kind === 'viewSync') {
      const owner = entry.viewEvents.ownerViews.get(viewer);
      const event = owner === null ? null : owner ?? entry.viewEvents.othersView;
      if (event) envelope.view = event;
    } else {
      const data = entry.views ? entry.views.get(String(viewer)) ?? null : entry.data;
      if (data !== null) envelope.notify = { skillId: entry.skillId, eventType: entry.eventType, data };
    }
    const pendingKey = String(viewer);
    if (entry.pendingViews && Object.prototype.hasOwnProperty.call(entry.pendingViews, pendingKey)) {
      envelope.pending = entry.pendingViews[pendingKey];
    }
    if (envelope.view || envelope.notify || envelope.pending !== undefined) out.push(envelope);
  }
  return out;
}

/**
 * 合成一段非递减 seq 的 history:含重复 seq(引擎实际不会产生,但契约上允许),
 * 覆盖五种条目形态——公开 atom / 对他人隐藏的 atom / viewSync(cardMap 增量) /
 * 带 views 分支的 notify / 仅带 pendingViews 的私有 notify。
 */
function buildHistory(): AppliedAtomEntry[] {
  const seqs = [1, 1, 2, 3, 3, 3, 4, 5, 6, 6, 7, 8, 9, 10, 10, 11, 12, 13, 14, 15];
  return seqs.map((seq, i): AppliedAtomEntry => {
    const viewer = i % 4;
    const timestamp = i * 100;
    switch (i % 5) {
      case 0: {
        const viewEvent = { type: '摸牌', player: viewer, count: 1 } as never;
        return {
          kind: 'atom',
          seq,
          timestamp,
          atom: { type: '摸牌', player: viewer, count: 1 } as never,
          viewEvents: {
            ownerViews: new Map<number, ViewEvent | null>([[viewer, viewEvent], [(viewer + 1) % 4, null]]),
            othersView: { type: '摸牌', player: viewer, count: 1 },
          },
        };
      }
      case 1:
        return {
          kind: 'atom',
          seq,
          timestamp,
          atom: { type: '弃置', player: viewer, cardIds: [] } as never,
          viewEvents: {
            ownerViews: new Map<number, ViewEvent | null>([[viewer, { type: '弃置', player: viewer }]]),
            othersView: null,
          },
        };
      case 2:
        return {
          kind: 'notify',
          seq,
          timestamp,
          skillId: 'test',
          eventType: 'reveal',
          data: { broadcast: true },
          views: new Map<string, Json>([
            ['0', { forP0: true }],
            ['1', { forP1: true }],
            ['2', { forP2: true }],
            ['3', { forP3: true }],
          ]),
        };
      case 3:
        return {
          kind: 'viewSync',
          seq,
          timestamp,
          viewEvents: {
            ownerViews: new Map(),
            othersView: { type: 'cardMapSync', removed: [`c${i}`] },
          },
        };
      default:
        return {
          kind: 'notify',
          seq,
          timestamp,
          skillId: '',
          eventType: 'pendingChanged',
          data: {},
          views: new Map(),
          pendingViews: {
            [String(viewer)]: { type: 'awaits', target: viewer } as never,
            '2': null,
          },
        };
    }
  });
}

function makeState(): GameState {
  return createGameState({ players: [], cardMap: {}, atomHistory: buildHistory() });
}

/** 确定性 LCG,避免依赖引擎 rng 接口。 */
function makeRand(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

describe('eventsForViewer —— 二分水位与线性实现等价', () => {
  const state = makeState();
  const distinctSeqs = [...new Set(state.atomHistory.map((e) => e.seq))];
  const maxSeq = Math.max(...distinctSeqs);
  const embedded: number[] = [
    -Infinity,
    -1000,
    -1,
    -0,
    0,
    0.5,
    1,
    maxSeq,
    maxSeq + 0.5,
    maxSeq + 1,
    maxSeq + 1000,
    Infinity,
    Number.MAX_SAFE_INTEGER - maxSeq,
    Number.MAX_SAFE_INTEGER,
    Number.MIN_SAFE_INTEGER,
    Number.MAX_VALUE,
    Number.MIN_VALUE,
    NaN,
  ];
  for (const seq of distinctSeqs) embedded.push(seq, seq + 0.5);

  it('边界水位(含越界 / 小数 / NaN / ±Infinity / 每个出现过的 seq)与线性一致', () => {
    for (const sinceSeq of embedded) {
      for (let viewer = 0; viewer <= 4; viewer++) {
        expect(eventsForViewer(state, viewer, sinceSeq), `viewer=${viewer} sinceSeq=${sinceSeq}`).toEqual(
          linearEventsForViewer(state, viewer, sinceSeq),
        );
      }
    }
  });

  it('随机水位(300 个 [-2, max+2] 均匀值)与线性一致', () => {
    const rand = makeRand(20261217);
    for (let k = 0; k < 300; k++) {
      // 混入整数与小数水位(随机值可能恰好落在条目 seq 上,也可能是其间的任意水位)
      const sinceSeq = k % 2 === 0 ? Math.floor(rand() * (maxSeq + 4)) - 2 : rand() * (maxSeq + 4) - 2;
      for (let viewer = 0; viewer <= 4; viewer++) {
        expect(eventsForViewer(state, viewer, sinceSeq), `viewer=${viewer} sinceSeq=${sinceSeq}`).toEqual(
          linearEventsForViewer(state, viewer, sinceSeq),
        );
      }
    }
  });

  it('重复 seq 不会被跳劈:水位恰等于某重复 seq 时,该 seq 的全部条目都被过滤', () => {
    // seq=3 出现三次:水位 3 → 三条都应被过滤;水位 2.999… → 三条都应保留
    const atThree = eventsForViewer(state, 0, 3);
    expect(atThree.every((e) => e.seq > 3)).toBe(true);
    const beforeThree = eventsForViewer(state, 0, 2.5);
    expect(beforeThree.some((e) => e.seq === 3)).toBe(true);
    expect(beforeThree.map((e) => e.seq)).toEqual(linearEventsForViewer(state, 0, 2.5).map((e) => e.seq));
  });

  it('空 history 任意水位返回空数组', () => {
    const empty = createGameState({ players: [], cardMap: {}, atomHistory: [] });
    for (const sinceSeq of [0, -1, 5, NaN, Infinity]) {
      expect(eventsForViewer(empty, 0, sinceSeq)).toEqual([]);
    }
  });

  it('水位超过末尾返回空数组,水位为负(-Infinity)返回全部可见条目', () => {
    expect(eventsForViewer(state, 0, maxSeq + 0.5)).toEqual([]);
    expect(eventsForViewer(state, 0, -Infinity)).toEqual(linearEventsForViewer(state, 0, -Infinity));
    expect(eventsForViewer(state, 0, -Infinity).length).toBe(
      eventsForViewer(state, 0, -Infinity).filter((e) => e.seq >= 1).length,
    );
  });
});

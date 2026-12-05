// tests/engine/pending-timeout-hook.test.ts
// state.onPendingTimeout 运行时钩子:等待型 atom 超时时上报被询问座次
// (session 用它统计连续超时 → AFK 托管)。
import { describe, it, expect } from 'vitest';
import { applyAtom } from '../../src/engine/core/apply';
import { fireTimeout } from '../../src/engine/core';
import { createGameState } from '../../src/engine/types';
import { makeCard, makePlayer } from '../engine-harness';
import '../../src/engine/atoms';

describe('pending 超时钩子', () => {
  it('询问闪超时 → onPendingTimeout(target)', async () => {
    const shan = makeCard('shan', '闪', '♥');
    const state = createGameState({
      players: [
        makePlayer({ index: 0, name: 'P0' }),
        makePlayer({ index: 1, name: 'P1', hand: [shan.id] }),
      ],
      cardMap: { [shan.id]: shan },
      phase: '出牌',
    });
    const calls: number[] = [];
    state.onPendingTimeout = (t) => calls.push(t);

    void applyAtom(state, { type: '询问闪', target: 1, source: 0 });
    expect(state.pendingSlots.get(1)?.atom.type).toBe('询问闪');

    await fireTimeout(state);
    expect(calls).toEqual([1]);
    expect(state.pendingSlots.size).toBe(0);
  });
});

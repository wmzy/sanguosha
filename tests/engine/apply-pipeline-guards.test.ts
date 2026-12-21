// tests/engine/apply-pipeline-guards.test.ts
// apply 管线护栏:
//   - 同一 target 已有活跃(未 pause / 未 timeout)pending 时拒绝覆盖,旧槽保留且无新定时器/栈泄漏;
//   - paused 旧槽允许被新等待槽覆盖,新槽 resolve 后正常收尾;
//   - fireTimeoutNow 中 onTimeout 抛错归一为 Error,依次上报 onError → onFatalError,
//     且 finally 仍清理 pendingSlots、resolve 父链、结束 run。
import { describe, it, expect } from 'vitest';
import '../../src/engine/atoms';
import { createGameState } from '../../src/engine/types';
import type { GameState } from '../../src/engine/types';
import { applyAtom } from '../../src/engine/core/apply';
import { fireTimeout, isIdle } from '../../src/engine/core';
import { getAtomDef } from '../../src/engine/core/atom';
import { VirtualClock } from '../../src/engine/core/clock';
import type { Clock } from '../../src/engine/core/clock';
import { makePlayer } from '../engine-harness';

const CONFIRM = { type: 'confirm' as const, title: '请回应' };

function makeState(playerCount = 3): GameState {
  return createGameState({
    players: Array.from({ length: playerCount }, (_, i) =>
      makePlayer({ index: i, name: `P${i}`, character: '测试' }),
    ),
    cardMap: {},
    currentPlayerIndex: 0,
    phase: '出牌',
    turn: { round: 1, phase: '出牌', vars: {} },
  });
}

/** 可观测的假时钟:不挂真实定时器,并记录 schedule / cancel 次数。 */
function makeTrackingClock(): {
  clock: Clock;
  stats: () => { scheduled: number; cancelled: number };
} {
  let scheduled = 0;
  let cancelled = 0;
  const now = 0;
  return {
    clock: {
      now: () => now,
      schedule: () => {
        scheduled += 1;
        let done = false;
        return () => {
          if (done) return;
          done = true;
          cancelled += 1;
        };
      },
    },
    stats: () => ({ scheduled, cancelled }),
  };
}

describe('pendingSlots 覆盖不变量', () => {
  it('同 target 已有活跃待回应槽时拒绝新等待槽:旧槽保留、不调度新定时器、无栈/run 残留', async () => {
    const state = makeState();
    const { clock, stats } = makeTrackingClock();
    state.clock = clock;

    const first = applyAtom(state, {
      type: '请求回应',
      requestType: '测试/先',
      target: 1,
      prompt: CONFIRM,
    });
    const oldSlot = state.pendingSlots.get(1);
    expect(oldSlot?.atom.type).toBe('请求回应');
    expect(stats().scheduled).toBe(1);

    const second = applyAtom(state, { type: '出牌窗口', player: 1 });
    const error = await second.catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    const message = (error as Error).message;
    expect(message).toContain('target=1');
    expect(message).toContain('请求回应');
    expect(message).toContain('出牌窗口');

    // 旧槽原样保留;冲突调用没有创建新槽 / 新定时器 / 留下 atomStack 或活跃 run。
    expect(state.pendingSlots.get(1)).toBe(oldSlot);
    expect(stats().scheduled).toBe(1);
    // 仅最初仍挂起的等待 atom 留在栈上;被拒绝的新 atom 已关闭自己的栈帧。
    expect(state.atomStack.map((a) => a.type)).toEqual(['请求回应']);
    expect(isIdle(state)).toBe(true);

    oldSlot!.resolve();
    await first;
    state.pendingSlots.delete(1);
    expect(state.atomStack).toHaveLength(0);
  });

  it('paused 旧槽允许被新等待槽覆盖,新槽 resolve 后正常完成', async () => {
    const state = makeState();
    const { clock, stats } = makeTrackingClock();
    state.clock = clock;

    const first = applyAtom(state, {
      type: '请求回应',
      requestType: '测试/旧',
      target: 1,
      prompt: CONFIRM,
    });
    const oldSlot = state.pendingSlots.get(1)!;
    oldSlot.pause();
    expect(oldSlot.isPaused).toBe(true);

    const secondAtom = {
      type: '请求回应' as const,
      requestType: '测试/新',
      target: 1,
      prompt: CONFIRM,
    };
    const second = applyAtom(state, secondAtom);

    const newSlot = state.pendingSlots.get(1);
    expect(newSlot).toBeDefined();
    expect(newSlot).not.toBe(oldSlot);
    expect(newSlot!.atom).toBe(secondAtom);
    expect(stats().scheduled).toBe(2);

    newSlot!.resolve();
    await expect(second).resolves.toMatchObject({ type: '请求回应', result: null });

    oldSlot.resolve();
    await first;
    state.pendingSlots.delete(1);
    expect(state.atomStack).toHaveLength(0);
  });

  it('isTimeout 旧槽允许被超时编排中新创建的等待槽覆盖', async () => {
    const state = makeState();
    state.clock = new VirtualClock();
    const def = getAtomDef('请求回应');
    const pending = def.pending!;
    const original = pending.onTimeout;
    let newSlotPromise: ReturnType<typeof applyAtom> | undefined;
    pending.onTimeout = async (s) => {
      // 旧槽此刻仍在 pendingSlots 且 isTimeout=true:同 target 新建等待槽应被允许。
      expect(s.pendingSlots.get(1)?.isTimeout).toBe(true);
      newSlotPromise = applyAtom(s, {
        type: '请求回应',
        requestType: '测试/超时中的新询问',
        target: 1,
        prompt: CONFIRM,
      });
    };

    try {
      const first = applyAtom(state, {
        type: '请求回应',
        requestType: '测试/超时中',
        target: 1,
        prompt: CONFIRM,
      });
      const oldSlot = state.pendingSlots.get(1)!;

      // fireTimeout 会等待 fireTimeoutNow 完成,而 onTimeout 只负责创建新槽(不等待新槽),
      // 新槽的 applyAtom 随即挂起;先检查旧槽被新槽覆盖。
      await fireTimeout(state);
      const newSlot = state.pendingSlots.get(1);
      expect(newSlot).toBeDefined();
      expect(newSlot).not.toBe(oldSlot);

      newSlot!.resolve();
      await newSlotPromise;
      const settled = await first;
      expect(settled?.result).toBeNull();
      state.pendingSlots.delete(1);
      expect(state.pendingSlots.size).toBe(0);
    } finally {
      pending.onTimeout = original;
    }
  });
});

describe('超时编排抛错上报', () => {
  it('onTimeout 抛非 Error:归一化 Error 并按 onError → onFatalError 上报,finally 清理槽并 resolve 父链', async () => {
    const state = makeState(2);
    state.clock = new VirtualClock();
    const order: string[] = [];
    state.onError = (e: Error) => order.push(`onError:${e.message}`);
    state.onFatalError = (e: Error) => order.push(`onFatalError:${e.message}`);

    const def = getAtomDef('请求回应');
    const pending = def.pending!;
    const original = pending.onTimeout;
    const rawFailure: unknown = '超时编排爆炸';
    pending.onTimeout = async () => {
      throw rawFailure;
    };

    try {
      const waiting = applyAtom(state, {
        type: '请求回应',
        requestType: '测试/超时报错',
        target: 1,
        prompt: CONFIRM,
      });
      expect(state.pendingSlots.has(1)).toBe(true);

      await fireTimeout(state);
      const settled = await waiting;

      expect(order).toEqual(['onError:超时编排爆炸', 'onFatalError:超时编排爆炸']);
      expect(state.pendingSlots.size).toBe(0);
      expect(state.atomStack).toHaveLength(0);
      expect(isIdle(state)).toBe(true);
      expect(settled?.result).toBeNull();
    } finally {
      pending.onTimeout = original;
    }
  });
});

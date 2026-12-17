// 重放恢复的时间线基础:switchClock(相对时间连续 + 存活 slot 定时器重挂)、isIdle。
// 纯虚拟时钟断言(除 RealClock 连续性一例外零真实等待),确定性。
import { describe, expect, it } from 'vitest';
import { applyAtom } from '../../src/engine/core/apply';
import { RealClock, VirtualClock, switchClock } from '../../src/engine/core/clock';
import { beginRun, isIdle } from '../../src/engine/core/run-tracker';
import { createGameState } from '../../src/engine/types';
import type { GameState, PlayerState } from '../../src/engine/types';

function player(index: number): PlayerState {
  return {
    index,
    name: `P${index}`,
    character: '',
    health: 4,
    maxHealth: 4,
    alive: true,
    hand: [],
    equipment: {},
    skills: [],
    vars: {},
    marks: [],
    pendingTricks: [],
    tags: [],
  };
}

function makeState(): GameState {
  return createGameState({ players: [player(0), player(1)], cardMap: {}, clock: new VirtualClock() });
}

/** 等 applyAtom 的 execute 推进到挂起(创建 pending slot)。 */
async function waitForSlot(state: GameState): Promise<number> {
  for (let i = 0; i < 500 && state.pendingSlots.size === 0; i++) {
    await new Promise<void>((r) => setImmediate(r));
  }
  const targets = [...state.pendingSlots.keys()];
  expect(targets).not.toHaveLength(0);
  return targets[0];
}

/** 开一个真实的等待型 pending(请求回应,confirm,默认 30s 超时)。 */
function openRequest(state: GameState): ReturnType<typeof applyAtom> {
  return applyAtom(state, {
    type: '请求回应',
    target: 0,
    requestType: '时钟/询问',
    prompt: { type: 'confirm', title: '请回应' },
  });
}

describe('switchClock — 换时钟保持相对时间连续', () => {
  it('虚拟→虚拟:相对时间不跳变,旧时钟事件作废,新时钟按剩余时长触发超时', async () => {
    const state = makeState();
    const oldClock = state.clock as VirtualClock;
    const waiting = openRequest(state);
    const target = await waitForSlot(state);
    const slot = state.pendingSlots.get(target)!;
    const timeoutMs = slot.deadline - slot.startTime;
    expect(timeoutMs).toBe(30_000);

    await oldClock.advanceTo(state.startedAt + 1_000);
    const relativeBefore = oldClock.now() - state.startedAt;
    expect(relativeBefore).toBe(1_000);

    const next = new VirtualClock();
    switchClock(state, next);
    expect(state.clock).toBe(next);
    // 相对时间连续:epoch 基准重定基,`now() - startedAt` 不变
    expect(next.now() - state.startedAt).toBe(relativeBefore);

    // 旧时钟上的定时器已取消:推进旧时钟不再触发超时
    await oldClock.advanceTo(1_000_000);
    expect(state.pendingSlots.has(target)).toBe(true);

    // 新时钟:在 now() + 剩余时长 之前不触发,到达即触发
    const firesAt = next.now() + (slot.deadline - (next.now() - state.startedAt));
    expect(firesAt).toBe(29_000);
    await next.advanceTo(firesAt - 1);
    expect(state.pendingSlots.has(target)).toBe(true);
    await next.advanceTo(firesAt);
    expect(state.pendingSlots.has(target)).toBe(false);
    await waiting;
  });

  it('虚拟→真实:relativetime 按切换瞬间的采样连续(不跳到 epoch)', async () => {
    const state = makeState();
    const oldClock = state.clock as VirtualClock;
    await oldClock.advanceTo(state.startedAt + 1_234);

    switchClock(state, new RealClock());
    const relative = state.clock.now() - state.startedAt;
    // 只容许两次 Date.now() 采样之间的毫秒级抖动
    expect(relative).toBeGreaterThanOrEqual(1_234);
    expect(relative).toBeLessThan(1_234 + 1_000);
  });

  it('无存活 slot 时换时钟只重定基', async () => {
    const state = makeState();
    const oldClock = state.clock as VirtualClock;
    await oldClock.advanceTo(5_000);
    const next = new VirtualClock();
    switchClock(state, next);
    expect(next.now() - state.startedAt).toBe(5_000);
    expect(state.pendingSlots.size).toBe(0);
  });
});

describe('isIdle — 稳定点查询', () => {
  it('active run 存在时非稳定点,结束后恢复', () => {
    const state = makeState();
    expect(isIdle(state)).toBe(true);

    const endRun = beginRun(state);
    expect(isIdle(state)).toBe(false);

    endRun();
    expect(isIdle(state)).toBe(true);
  });
});

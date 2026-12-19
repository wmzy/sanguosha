// tests/engine/apply-sync-fast-path.test.ts
// applyAtom 同步快速路径(tryApplySync)的可观察边界:
//   - 无 hook、非等待型的 atom:applyAtom() 返回前就完成 validate/apply/atomHistory 入队并清空 atomStack;
//   - 有 after hook / before hook 的 atom:走完整管线,其 apply/atomHistory 仍在首个真实 await 之前落盘,
//     hook 的挂起与副作用保留到 await 之后;
//   - validate 失败只以 rejected promise 出现(绝不同步抛),atomStack/atomHistory 无残留;
//   - 完整管线对无 hook atom 的产物与快速路径一致。
import { describe, it, expect } from 'vitest';
import { createGameState } from '../../src/engine/types';
import { applyAtom } from '../../src/engine/core/apply';
import { registerAfterHook, registerBeforeHook } from '../../src/engine/core/skill';
import type { Clock } from '../../src/engine/core/clock';
import { makePlayer } from '../engine-harness';
import type { GameState } from '../../src/engine/types';

function makeState(): GameState {
  return createGameState({
    players: [
      makePlayer({ index: 0, name: 'P1', character: '测试' }),
      makePlayer({ index: 1, name: 'P2', character: '测试' }),
    ],
    cardMap: {},
    currentPlayerIndex: 0,
    phase: '出牌',
    turn: { round: 1, phase: '出牌', vars: {} },
  });
}

describe('applyAtom 同步快速路径(tryApplySync)', () => {
  it('无 hook 的非等待型 atom:调用返回前已 apply / 入 atomHistory / 清空 atomStack,promise 解析为该 atom', async () => {
    const state = makeState();
    const atom = { type: '加标签' as const, player: 0, tag: 'x' };

    const promise = applyAtom(state, atom);

    // 刻意不 await:断言的是「调用返回前同步落盘」而不是「最终一致」
    expect(state.players[0].tags).toEqual(['x']);
    expect(state.atomHistory).toHaveLength(1);
    expect(state.atomHistory[0]).toMatchObject({ kind: 'atom', seq: 1, atom });
    expect(state.atomStack).toHaveLength(0);
    await expect(promise).resolves.toBe(atom);
  });

  it('有 after hook:不走快速路径,apply/atomHistory 仍在首个 await 之前落盘,hook 副作用在 await 之后', async () => {
    const state = makeState();
    registerAfterHook(state, '观察', 0, '加标签', async (ctx) => {
      // 模拟需要等待的 after hook:副作用排在 hook 自己的挂起点之后
      await Promise.resolve();
      ctx.state.localVars['__afterHookRan'] = true;
    });

    const promise = applyAtom(state, { type: '加标签', player: 0, tag: 'x' });

    expect(state.players[0].tags).toEqual(['x']);
    expect(state.atomHistory).toHaveLength(1);
    expect(state.localVars['__afterHookRan']).toBeUndefined();
    // 完整管线尚挂在 after hook 处:atom 仍留在 atomStack 上(快速路径返回时已清空)
    expect(state.atomStack).toHaveLength(1);

    await promise;

    expect(state.localVars['__afterHookRan']).toBe(true);
    expect(state.atomStack).toHaveLength(0);
  });

  it('有 before hook:不走快速路径,调用返回时尚未 apply,await 后 apply 且 hook 已跑', async () => {
    const state = makeState();
    let hookRan = false;
    registerBeforeHook(state, '观察', 0, '加标签', async () => {
      hookRan = true;
    });

    const promise = applyAtom(state, { type: '加标签', player: 0, tag: 'x' });

    expect(state.players[0].tags).toEqual([]);
    expect(state.atomHistory).toHaveLength(0);
    expect(state.atomStack).toHaveLength(1);

    await promise;

    expect(hookRan).toBe(true);
    expect(state.players[0].tags).toEqual(['x']);
    expect(state.atomHistory).toHaveLength(1);
    expect(state.atomStack).toHaveLength(0);
  });

  it('validate 失败:不同步抛,只以 rejected promise 出现,atomStack/atomHistory 无残留', async () => {
    const state = makeState();
    let promise!: ReturnType<typeof applyAtom>;
    expect(() => {
      promise = applyAtom(state, { type: '加标签', player: 9, tag: 'x' });
    }).not.toThrow();

    await expect(promise).rejects.toThrow(/applyAtom validate 失败/);
    expect(state.atomStack).toHaveLength(0);
    expect(state.atomHistory).toHaveLength(0);
  });

  it('等价性:完整管线对无 hook atom 的产物(seq / timestamp / atom / viewEvents / tags)与快速路径一致', async () => {
    const fastState = makeState();
    const asyncState = makeState();
    // 固定时钟:两边的相对时间戳可逐值比较
    const fixedClock: Clock = { now: () => 5000, schedule: () => () => {} };
    fastState.clock = fixedClock;
    asyncState.clock = fixedClock;
    // 一个不干预的 before hook:强制 asyncState 走完整管线,同时不改变任何结算结果
    registerBeforeHook(asyncState, '观察', 0, '加标签', async () => undefined);

    const first = { type: '加标签' as const, player: 0, tag: 'x' };
    const second = { type: '加标签' as const, player: 1, tag: 'y' };
    await applyAtom(fastState, first);
    await applyAtom(fastState, second);
    await applyAtom(asyncState, first);
    await applyAtom(asyncState, second);

    expect(fastState.players[0].tags).toEqual(['x']);
    expect(fastState.players[1].tags).toEqual(['y']);
    expect(asyncState.players[0].tags).toEqual(fastState.players[0].tags);
    expect(asyncState.players[1].tags).toEqual(fastState.players[1].tags);
    expect(fastState.seq).toBe(2);
    expect(asyncState.seq).toBe(fastState.seq);
    const fastEntries = fastState.atomHistory;
    const asyncEntries = asyncState.atomHistory;
    expect(fastEntries).toHaveLength(2);
    expect(asyncEntries).toHaveLength(2);
    const expectedAtoms = [first, second];
    for (let i = 0; i < expectedAtoms.length; i++) {
      const fastEntry = fastEntries[i];
      const asyncEntry = asyncEntries[i];
      if (fastEntry.kind !== 'atom' || asyncEntry.kind !== 'atom') {
        throw new Error('atomHistory 条目应为 atom');
      }
      expect(fastEntry.seq).toBe(i + 1);
      expect(asyncEntry.seq).toBe(fastEntry.seq);
      expect(fastEntry.timestamp).toBe(5000);
      expect(asyncEntry.timestamp).toBe(fastEntry.timestamp);
      expect(fastEntry.atom).toEqual(expectedAtoms[i]);
      expect(asyncEntry.atom).toEqual(fastEntry.atom);
      expect(asyncEntry.viewEvents).toEqual(fastEntry.viewEvents);
    }
  });
});

// tests/engine/hook-order-cache.test.ts
// hook 排序缓存(WeakMap per state,键 = hookRevision / currentPlayerIndex / players.length / atomType):
//   - 注册后按当前回合逆时针排序,同 owner 保持注册序,系统级排最后;
//   - 新注册 / 卸载(含 unregisterActionsForInstance)立即生效,不返回陈旧缓存;
//   - 切换 currentPlayerIndex 后顺序改变;
//   - guard 过滤每次按当前 atom 重新评估,不缓存过滤结果;
//   - before-hook 与 after-hook 分开缓存,同样随注册/卸载失效。
import { describe, it, expect } from 'vitest';
import '../../src/engine/atoms';
import { createGameState } from '../../src/engine/types';
import type { GameState, HookGuard, PlayerState } from '../../src/engine/types';
import { applyAtom } from '../../src/engine/core/apply';
import {
  registerAfterHook,
  registerBeforeHook,
  unregisterActionsForInstance,
} from '../../src/engine/core/skill';
import { makePlayer } from '../engine-harness';

function makeState(playerCount = 4, currentPlayerIndex = 0): GameState {
  const players: PlayerState[] = Array.from({ length: playerCount }, (_, i) =>
    makePlayer({ index: i, name: `P${i}`, character: '测试' }),
  );
  return createGameState({
    players,
    cardMap: {},
    currentPlayerIndex,
    phase: '出牌',
    turn: { round: 1, phase: '出牌', vars: {} },
  });
}

function pushOrder(state: GameState, label: string): void {
  const arr = (state.localVars['__order'] as string[] | undefined) ?? [];
  arr.push(label);
  state.localVars['__order'] = arr;
}

function orderLog(state: GameState): string[] {
  return (state.localVars['__order'] as string[] | undefined) ?? [];
}

function recordAfter(
  state: GameState,
  ownerId: number,
  label = String(ownerId),
  guard?: HookGuard,
  skillId = `观察后${label}`,
): () => void {
  return registerAfterHook(
    state,
    skillId,
    ownerId,
    '伤害结算结束后',
    async (ctx) => {
      pushOrder(ctx.state, label);
    },
    guard,
  );
}

function recordBefore(
  state: GameState,
  ownerId: number,
  label = String(ownerId),
): () => void {
  return registerBeforeHook(state, `观察前${label}`, ownerId, '加标签', async (ctx) => {
    pushOrder(ctx.state, label);
  });
}

async function fireAfter(state: GameState, target = 0): Promise<string[]> {
  state.localVars['__order'] = [];
  await applyAtom(state, {
    type: '伤害结算结束后',
    source: state.currentPlayerIndex,
    target,
    amount: 1,
  });
  return orderLog(state);
}

describe('hook 排序缓存', () => {
  it('注册后排序正确:逆时针顺序、同 owner 注册序稳定、系统级最后', async () => {
    const state = makeState(4, 0);
    recordAfter(state, 2, '2');
    recordAfter(state, 0, '0a');
    recordAfter(state, 3, '3');
    recordAfter(state, 0, '0b');
    recordAfter(state, -1, 'sys');

    expect(await fireAfter(state)).toEqual(['0a', '0b', '2', '3', 'sys']);
  });

  it('新注册与 unloader 卸载立即生效(重复触发仍取最新注册序)', async () => {
    const state = makeState(4, 1);
    const unload0 = recordAfter(state, 0, '0');
    const unload1 = recordAfter(state, 1, '1');

    // cur=1: 1(dist0) → 0(dist3)
    expect(await fireAfter(state)).toEqual(['1', '0']);

    const unload3 = recordAfter(state, 3, '3');
    // cur=1: 1(dist0) → 3(dist2) → 0(dist3)
    expect(await fireAfter(state)).toEqual(['1', '3', '0']);

    unload1();
    // cur=1: 3(dist2) → 0(dist3)
    expect(await fireAfter(state)).toEqual(['3', '0']);

    unload3();
    expect(await fireAfter(state)).toEqual(['0']);

    recordAfter(state, 2, '2');
    // cur=1: 2(dist1) → 0(dist3)
    expect(await fireAfter(state)).toEqual(['2', '0']);

    unload0();
    expect(await fireAfter(state)).toEqual(['2']);
  });

  it('unregisterActionsForInstance 清理 hook 同实例条目后缓存立即失效', async () => {
    const state = makeState(4, 0);
    recordAfter(state, 0, '0', undefined, '批量技能');
    recordAfter(state, 2, '2', undefined, '批量技能');

    expect(await fireAfter(state)).toEqual(['0', '2']);

    unregisterActionsForInstance(state, '批量技能', 0);
    expect(await fireAfter(state)).toEqual(['2']);
  });

  it('切换 currentPlayerIndex 后顺序立即改变', async () => {
    const state = makeState(4, 0);
    recordAfter(state, 0, '0');
    recordAfter(state, 2, '2');
    recordAfter(state, 3, '3');

    state.currentPlayerIndex = 0;
    expect(await fireAfter(state)).toEqual(['0', '2', '3']);

    state.currentPlayerIndex = 2;
    expect(await fireAfter(state)).toEqual(['2', '3', '0']);

    state.currentPlayerIndex = 3;
    expect(await fireAfter(state)).toEqual(['3', '0', '2']);

    state.currentPlayerIndex = 0;
    expect(await fireAfter(state)).toEqual(['0', '2', '3']);
  });

  it('guard 过滤每次按当前 atom 重新评估,不缓存上次过滤结果', async () => {
    const state = makeState(4, 1);
    recordAfter(state, 1, '1-受守卫', { ownerIs: 'target' });
    recordAfter(state, 0, '0-常驻');

    // target=1 命中守卫:cur=1 → [1, 0]
    expect(await fireAfter(state, 1)).toEqual(['1-受守卫', '0-常驻']);
    // target=2 守卫不通过:仅常驻
    expect(await fireAfter(state, 2)).toEqual(['0-常驻']);
    // target=1 再次命中:证明上一次的空过滤结果没有被缓存
    expect(await fireAfter(state, 1)).toEqual(['1-受守卫', '0-常驻']);
  });

  it('before-hook 同样走排序缓存,并在注册/卸载后立即更新', async () => {
    const state = makeState(4, 2);
    const unload0 = recordBefore(state, 0, '0');
    recordBefore(state, 1, '1');

    // cur=2: 0(dist2) → 1(dist3)
    state.localVars['__order'] = [];
    await applyAtom(state, { type: '加标签', player: 0, tag: 'x' });
    expect(orderLog(state)).toEqual(['0', '1']);

    unload0();
    recordBefore(state, 3, '3');
    // cur=2: 3(dist1) → 1(dist3)
    state.localVars['__order'] = [];
    await applyAtom(state, { type: '加标签', player: 0, tag: 'y' });
    expect(orderLog(state)).toEqual(['3', '1']);

    state.currentPlayerIndex = 1;
    // cur=1: 1(dist0) → 3(dist2)
    state.localVars['__order'] = [];
    await applyAtom(state, { type: '加标签', player: 0, tag: 'z' });
    expect(orderLog(state)).toEqual(['1', '3']);
  });
});

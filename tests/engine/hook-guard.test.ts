// tests/engine/hook-guard.test.ts
// 注册级 hook 守卫(HookGuard):派发器在调用 handler 之前判定,不通过则跳过该 hook
// (等价于 handler 首行的同名提前 return)。
//
// 验证:
//   1. ownerIs:'target' —— atom.target !== ownerId 或 atom 无 target 字段时跳过;相等时执行。
//   2. requireAlive —— 注册座次已死亡时跳过;存活时执行。
//   3. before 钩子守卫看到的是「当前折叠后的 atom」:前序 hook 的 modify 改过的 target 参与判定。
//   4. 等价性:声明式守卫 vs handler 首行手写守卫,players[].tags 与 atomHistory 一致。
//   5. ownerIs:'from.player' 按 移动牌 的 from.player 判定。
import { describe, it, expect } from 'vitest';
import '../../src/engine/atoms'; // 注册所有 atom
import { createGameState } from '../../src/engine/types';
import { applyAtom } from '../../src/engine/core/apply';
import { registerAfterHook, registerBeforeHook } from '../../src/engine/core/skill';
import type { AtomName, GameState, HookGuard, PlayerState } from '../../src/engine/types';
import { makeCard, makePlayer } from '../engine-harness';

function makeState(playerCount = 4): GameState {
  const players: PlayerState[] = Array.from({ length: playerCount }, (_, i) =>
    makePlayer({ index: i, name: `P${i}`, character: '测试' }),
  );
  return createGameState({
    players,
    cardMap: {},
    currentPlayerIndex: 0,
    phase: '出牌',
    turn: { round: 1, phase: '出牌', vars: {} },
  });
}

function pushRan(state: GameState, entry: string): void {
  const log = (state.localVars['__ran'] as string[] | undefined) ?? [];
  log.push(entry);
  state.localVars['__ran'] = log;
}

function ranLog(state: GameState): string[] {
  return (state.localVars['__ran'] as string[] | undefined) ?? [];
}

/** 给 ownerId 的指定 atom 类型同时注册 before+after 记录型 hook(同一守卫)。 */
function registerRecorders(
  state: GameState,
  ownerId: number,
  atomType: AtomName,
  guard?: HookGuard,
): void {
  registerBeforeHook(
    state,
    '观察',
    ownerId,
    atomType,
    async (ctx) => {
      pushRan(ctx.state, 'before');
    },
    guard,
  );
  registerAfterHook(
    state,
    '观察',
    ownerId,
    atomType,
    async (ctx) => {
      pushRan(ctx.state, 'after');
    },
    guard,
  );
}

describe("ownerIs: 'target'", () => {
  it('atom.target !== ownerId 跳过;atom 无 target 字段跳过;相等时执行 before+after', async () => {
    const mismatch = makeState();
    registerRecorders(mismatch, 1, '伤害结算结束后', { ownerIs: 'target' });
    await applyAtom(mismatch, { type: '伤害结算结束后', source: 0, target: 2, amount: 1 });
    expect(ranLog(mismatch)).toEqual([]);

    // 无 target 字段:即使 atom.player === ownerId 也不匹配(ownerIs 只读声明的那条路径)
    const missing = makeState();
    registerRecorders(missing, 1, '加标签', { ownerIs: 'target' });
    await applyAtom(missing, { type: '加标签', player: 1, tag: 'x' });
    expect(ranLog(missing)).toEqual([]);
    expect(missing.players[1].tags).toEqual(['x']); // 跳过 hook 不影响 atom 本身

    const match = makeState();
    registerRecorders(match, 1, '伤害结算结束后', { ownerIs: 'target' });
    await applyAtom(match, { type: '伤害结算结束后', source: 0, target: 1, amount: 1 });
    expect(ranLog(match)).toEqual(['before', 'after']);
  });
});

describe('requireAlive', () => {
  it('注册座次死亡时跳过,存活时执行', async () => {
    const alive = makeState();
    registerRecorders(alive, 1, '加标签', { requireAlive: true });
    await applyAtom(alive, { type: '加标签', player: 0, tag: 'x' });
    expect(ranLog(alive)).toEqual(['before', 'after']);

    const dead = makeState();
    registerRecorders(dead, 1, '加标签', { requireAlive: true });
    dead.players[1].alive = false;
    await applyAtom(dead, { type: '加标签', player: 0, tag: 'x' });
    expect(ranLog(dead)).toEqual([]);
    expect(dead.players[0].tags).toEqual(['x']);
  });
});

describe('before 钩子守卫看到当前折叠后的 atom', () => {
  /** hook A(座次 1)把 target 从 0 改写成 2;hook B(observerSeat)以 ownerIs:'target' 判定。 */
  async function runWithTargetGuard(observerSeat: number): Promise<{
    result: Awaited<ReturnType<typeof applyAtom>>;
    log: string[];
  }> {
    const state = makeState();
    registerBeforeHook(state, '改目标', 1, '伤害结算结束后', async (ctx) => ({
      kind: 'modify',
      atom: { ...ctx.atom, target: 2 },
    }));
    registerBeforeHook(
      state,
      '观察',
      observerSeat,
      '伤害结算结束后',
      async (ctx) => {
        pushRan(ctx.state, `target=${ctx.atom.target}`);
      },
      { ownerIs: 'target' },
    );
    const result = await applyAtom(state, { type: '伤害结算结束后', source: 3, target: 0, amount: 1 });
    return { result, log: ranLog(state) };
  }

  it('注册座次 2 的 hook 看到 folded target=2 → 执行', async () => {
    const { result, log } = await runWithTargetGuard(2);
    expect(result).toMatchObject({ type: '伤害结算结束后', target: 2 });
    expect(log).toEqual(['target=2']);
  });

  it('注册座次 1 的 hook 看到 folded target=2 ≠ 1 → 跳过(原始 target=0 也不是本座次)', async () => {
    const { result, log } = await runWithTargetGuard(1);
    expect(result).toMatchObject({ type: '伤害结算结束后', target: 2 });
    expect(log).toEqual([]);
  });
});

describe('等价性:声明式守卫 vs handler 首行手写守卫', () => {
  async function run(declared: boolean): Promise<GameState> {
    const state = makeState();
    const guard: HookGuard = { ownerIs: 'target', requireAlive: true };
    if (declared) {
      registerBeforeHook(
        state,
        '观察',
        0,
        '伤害结算结束后',
        async (ctx) => ({ kind: 'modify', atom: { ...ctx.atom, amount: ctx.atom.amount + 1 } }),
        guard,
      );
      registerAfterHook(
        state,
        '观察',
        0,
        '伤害结算结束后',
        async (ctx) => {
          ctx.state.players[ctx.ownerId].tags.push('触发');
        },
        guard,
      );
      registerAfterHook(
        state,
        '观察',
        0,
        '加标签',
        async (ctx) => {
          ctx.state.players[ctx.ownerId].tags.push('触发');
        },
        guard,
      );
    } else {
      registerBeforeHook(state, '观察', 0, '伤害结算结束后', async (ctx) => {
        if (ctx.state.players[ctx.ownerId]?.alive !== true || ctx.atom.target !== ctx.ownerId) return;
        return { kind: 'modify', atom: { ...ctx.atom, amount: ctx.atom.amount + 1 } };
      });
      registerAfterHook(state, '观察', 0, '伤害结算结束后', async (ctx) => {
        if (ctx.state.players[ctx.ownerId]?.alive !== true || ctx.atom.target !== ctx.ownerId) return;
        ctx.state.players[ctx.ownerId].tags.push('触发');
      });
      registerAfterHook(state, '观察', 0, '加标签', async (ctx) => {
        // 加标签 无 target 字段 = ownerIs 不匹配;手写守卫同样按「字段缺失即不匹配」提前 return
        if (ctx.state.players[ctx.ownerId]?.alive !== true) return;
        if (('target' in ctx.atom ? ctx.atom.target : undefined) !== ctx.ownerId) return;
        ctx.state.players[ctx.ownerId].tags.push('触发');
      });
    }
    await applyAtom(state, { type: '伤害结算结束后', source: 1, target: 0, amount: 1 }); // 命中
    await applyAtom(state, { type: '伤害结算结束后', source: 1, target: 2, amount: 1 }); // target 不匹配
    await applyAtom(state, { type: '加标签', player: 0, tag: 'x' }); // 无 target 字段
    state.players[0].alive = false;
    await applyAtom(state, { type: '伤害结算结束后', source: 1, target: 0, amount: 1 }); // 座次已死亡
    return state;
  }

  const atomsOf = (state: GameState) =>
    state.atomHistory.map((e) => (e.kind === 'atom' ? e.atom : e.kind));

  it('player.tags 与 atomHistory 的 atom 序列完全一致(且确实发生了命中与跳过)', async () => {
    const declared = await run(true);
    const handWritten = await run(false);

    const expectedAtoms = [
      { type: '伤害结算结束后', source: 1, target: 0, amount: 2 }, // 命中:before 把 amount 1→2
      { type: '伤害结算结束后', source: 1, target: 2, amount: 1 }, // 跳过
      { type: '加标签', player: 0, tag: 'x' }, // 跳过
      { type: '伤害结算结束后', source: 1, target: 0, amount: 1 }, // 跳过
    ];
    expect(atomsOf(declared)).toEqual(expectedAtoms);
    expect(atomsOf(handWritten)).toEqual(expectedAtoms);

    const expectedTags = [['触发', 'x'], [], [], []];
    expect(declared.players.map((p) => p.tags)).toEqual(expectedTags);
    expect(handWritten.players.map((p) => p.tags)).toEqual(expectedTags);
  });
});

describe("ownerIs: 'from.player'", () => {
  function stateWithHandCard(): GameState {
    const state = makeState();
    state.cardMap['c1'] = makeCard('c1', '杀');
    state.players[0].hand = ['c1'];
    return state;
  }

  it("按 移动牌 的 from.player 判定:座次 0 执行,座次 1 跳过", async () => {
    const match = stateWithHandCard();
    registerRecorders(match, 0, '移动牌', { ownerIs: 'from.player' });
    await applyAtom(match, {
      type: '移动牌',
      cardId: 'c1',
      from: { zone: '手牌', player: 0 },
      to: { zone: '弃牌堆' },
    });
    expect(ranLog(match)).toEqual(['before', 'after']);
    expect(match.zones.discardPile).toEqual(['c1']);

    const mismatch = stateWithHandCard();
    registerRecorders(mismatch, 1, '移动牌', { ownerIs: 'from.player' });
    await applyAtom(mismatch, {
      type: '移动牌',
      cardId: 'c1',
      from: { zone: '手牌', player: 0 },
      to: { zone: '弃牌堆' },
    });
    expect(ranLog(mismatch)).toEqual([]);
    expect(mismatch.zones.discardPile).toEqual(['c1']);
  });
});

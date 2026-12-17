// tests/engine/life-flow.test.ts
// 体力扣减编排函数 runDecreaseLifeFlow 时机顺序验证。
// 不依赖具体技能——直接调用编排函数,断言 state.atomHistory 的 atom 时序
// 与 state.players[].health 的实质变化。
//
// 验证点:
//   1. runDecreaseLifeFlow:扣减体力(实质) → 扣减体力后,health 下降。
//   2. 扣减可低于 0(体力可为负)。
//   3. source 透传不影响扣减值。
//   4. 设上限:上限为0 → 直接死亡(不经濒死求桃);减上限到 >0 → 不死亡。
import { describe, it, expect, beforeEach } from 'vitest';
import { makePlayer as sharedMakePlayer } from '../engine-harness';
import '../../src/engine/atoms'; // 注册所有 atom
import { createGameState } from '../../src/engine/types';
import type { Atom, GameState, PlayerState } from '../../src/engine/types';
import { runDecreaseLifeFlow } from '../../src/engine/flows/life';
import { registerSkillsFromState } from '../../src/engine/index'
import { applyAtom } from '../../src/engine/core/apply';

function makePlayer(opts: {
  index: number;
  name: string;
  health?: number;
  maxHealth?: number;
}): PlayerState {
  return sharedMakePlayer({ ...opts, character: opts.name });
}

function makeState(): GameState {
  return createGameState({
    players: [
      makePlayer({ index: 0, name: 'P0', health: 4, maxHealth: 4 }),
      makePlayer({ index: 1, name: 'P1', health: 4, maxHealth: 4 }),
    ],
    cardMap: {},
    currentPlayerIndex: 0,
    phase: '出牌',
    turn: { round: 1, phase: '出牌', vars: {} },
  });
}

/** 取 state.atomHistory 中所有 atom 事件(跳过 notify)的 type 序列。 */
function atomTypes(state: GameState): string[] {
  return state.atomHistory
    .filter((e) => e.kind === 'atom')
    .map((e) => (e as { atom: Atom }).atom.type);
}

describe('体力扣减编排函数 runDecreaseLifeFlow', () => {
  let state: GameState;
  beforeEach(() => {
    state = makeState();
  });

  it('扣减体力(实质) → 扣减体力后 依次发出,health 下降', async () => {
    await runDecreaseLifeFlow(state, 0, 2);
    expect(atomTypes(state)).toEqual([
      '扣减体力',
      '扣减体力后',
    ]);
    expect(state.players[0].health).toBe(2);
  });

  it('扣减可低于 0(体力可为负)', async () => {
    await runDecreaseLifeFlow(state, 1, 10);
    // 文档 glossary/value.md:体力可小于 0(过量伤害)。4 - 10 = -6。
    expect(state.players[1].health).toBe(-6);
  });

  it('透传 source 不影响扣减值', async () => {
    await runDecreaseLifeFlow(state, 0, 1, 1);
    expect(state.players[0].health).toBe(3);
    // source 仅语义保留,不写入 atom(扣减体力 atom 无 source 字段)
    expect(atomTypes(state)).toEqual([
      '扣减体力',
      '扣减体力后',
    ]);
  });
});

// ── 上限为0→死亡契约(decreaselifemax.md:"若该角色的体力上限为0,其死亡") ──
// 需 系统规则 的 设上限 after-hook(触发 runDeathFlow),故用 registerSkillsFromState 载入。
describe('设上限:上限为0 → 直接死亡(不经濒死求桃)', () => {
  let state: GameState;

  beforeEach(async () => {
    state = createGameState({
      players: [
        makePlayer({ index: 0, name: 'P0', health: 4, maxHealth: 4 }),
        makePlayer({ index: 1, name: 'P1', health: 4, maxHealth: 4 }),
      ],
      cardMap: {},
      currentPlayerIndex: 0,
      phase: '出牌',
      turn: { round: 1, phase: '出牌', vars: {} },
    });
    // 注册 系统规则 全局 hooks(含 设上限→死亡),与 harness.setup 一致
    await registerSkillsFromState(state);
  });

  it('applyAtom(设上限, amount=0) → 角色死亡,且无濒死求桃窗口', async () => {
    await applyAtom(state, { type: '设上限', player: 0, amount: 0 });
    expect(state.players[0].maxHealth).toBe(0);
    expect(state.players[0].alive).toBe(false);
    // 直接死亡:不应留下濒死求桃 pending 窗口(区别于体力扣减到0)
    expect(state.pendingSlots.size).toBe(0);
  });

  it('减上限到 1(>0)→ 不死亡', async () => {
    await applyAtom(state, { type: '设上限', player: 0, amount: 1 });
    expect(state.players[0].maxHealth).toBe(1);
    expect(state.players[0].alive).toBe(true);
  });
});

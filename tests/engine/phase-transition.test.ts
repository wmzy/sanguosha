// tests/engine/phase-transition.test.ts
// 回合管理 阶段推进验证:阶段结束 → 阶段开始(next),phase 推进/级联行为。
//
// 验证点:
//   1. 阶段结束(出牌) → 阶段开始(弃牌),phase = 弃牌
//   2. 阶段结束(弃牌) → 阶段开始(回合结束),phase = 回合结束
//   3. 从 准备 级联推进:阶段开始(判定) → 阶段开始(摸牌) → 阶段开始(出牌),停在 出牌
//   4. 出牌→弃牌 的 阶段开始 发出
//   5. 弃牌→回合结束 的 阶段开始 发出
import { describe, it, expect } from 'vitest';
import '../../src/engine/atoms';
import { createGameState } from '../../src/engine/types';
import type { Atom, GameState, PlayerState } from '../../src/engine/types';
import { applyAtom } from '../../src/engine/core/apply';
import { SkillTestHarness, makePlayer as sharedMakePlayer } from '../engine-harness';

// ─── 直测辅助:最小 2 人 state ───────────────────────────────

function makePlayer(opts: {
  index: number;
  name: string;
  health?: number;
  maxHealth?: number;
  hand?: string[];
  skills?: string[];
  character?: string;
}): PlayerState {
  return sharedMakePlayer({ ...opts, character: opts.character ?? opts.name });
}

/** 构建初始 state:player0 有 回合管理(驱动阶段推进)。
 *  startPhase 决定初始阶段(默认 准备)。
 *  P0 手牌 5 张 > 体力 4:出牌→弃牌 级联时弃牌阶段产生 discard pending 阻塞
 *  (弃牌完成后才自动推进到回合结束),便于在弃牌阶段断言中间状态。 */
function makeState(startPhase: '准备' | '判定' | '摸牌' | '出牌' | '弃牌' = '准备'): GameState {
  const handCards = ['m1', 'm2', 'm3', 'm4', 'm5'];
  const cardMap: GameState['cardMap'] = {};
  for (const id of handCards) {
    cardMap[id] = { id, name: '杀', suit: '♠', color: '黑', rank: '5', type: '基本牌' };
  }
  return createGameState({
    players: [
      makePlayer({ index: 0, name: 'P0', skills: ['回合管理'], hand: handCards }),
      makePlayer({ index: 1, name: 'P1' }),
    ],
    cardMap,
    currentPlayerIndex: 0,
    phase: startPhase,
    turn: { round: 1, phase: startPhase, vars: {} },
  });
}

/** 取 state.atomHistory 中所有 atom 事件的 type 序列。 */
function atomTypes(state: GameState): string[] {
  return state.atomHistory
    .filter((e) => e.kind === 'atom')
    .map((e) => (e as { atom: Atom }).atom.type);
}

/** 取 state.atomHistory 中所有 atom(含完整数据)。 */
function allAtoms(state: GameState): Atom[] {
  return state.atomHistory
    .filter((e) => e.kind === 'atom')
    .map((e) => (e as { atom: Atom }).atom);
}

/** 取所有 阶段开始 atom 的 phase 序列。 */
function phaseStarts(state: GameState): string[] {
  return allAtoms(state)
    .filter((a): a is Extract<Atom, { type: '阶段开始' }> => a.type === '阶段开始')
    .map((a) => a.phase);
}

// ─── 1. 阶段结束 → 阶段开始(next) ──────────────────────────

describe('回合管理:阶段结束 → 阶段开始(next)', () => {
  it('阶段结束(出牌) → 阶段开始(弃牌),phase = 弃牌', async () => {
    const harness = new SkillTestHarness();
    const state = makeState('出牌');
    await harness.setup(state);

    // 清空已注册事件,只观察本次推进
    state.atomHistory.length = 0;

    void applyAtom(state, { type: '阶段结束', player: 0, phase: '出牌' });
    await harness.waitForStable();
    harness.processAllEvents();

    const types = atomTypes(state);
    const idxEnd = types.indexOf('阶段结束');
    const idxStart = types.indexOf('阶段开始');

    // 阶段结束 先于 阶段开始
    expect(idxEnd).toBeGreaterThan(-1);
    expect(idxEnd).toBeLessThan(idxStart);

    // 推进后 phase = 弃牌
    expect(state.phase).toBe('弃牌');
    expect(phaseStarts(state)).toContain('弃牌');
  });

  it('阶段结束(弃牌) → 阶段开始(回合结束),phase = 回合结束', async () => {
    const harness = new SkillTestHarness();
    const state = makeState('弃牌');
    await harness.setup(state);

    state.atomHistory.length = 0;

    void applyAtom(state, { type: '阶段结束', player: 0, phase: '弃牌' });
    await harness.waitForStable();
    harness.processAllEvents();

    const types = atomTypes(state);
    expect(types.indexOf('阶段结束')).toBeLessThan(types.indexOf('阶段开始'));

    expect(state.phase).toBe('回合结束');
    expect(phaseStarts(state)).toContain('回合结束');
  });
});

// ─── 2. 全链推进:准备→判定→摸牌→出牌→弃牌→回合结束 ──────────

describe('回合管理:阶段推进链', () => {
  it('从 准备 级联触发:阶段开始(判定) → (摸牌) → (出牌)', async () => {
    const harness = new SkillTestHarness();
    const state = makeState('准备');
    await harness.setup(state);

    state.atomHistory.length = 0;

    // 触发准备阶段结束 → 回合管理 after-hook 级联推进到出牌阶段
    void applyAtom(state, { type: '阶段结束', player: 0, phase: '准备' });
    await harness.waitForStable();
    harness.processAllEvents();

    expect(phaseStarts(state)).toEqual(['判定', '摸牌', '出牌']);
    // 级联停在出牌阶段
    expect(state.phase).toBe('出牌');
  });

  it('出牌→弃牌:阶段开始(弃牌) 发出', async () => {
    const harness = new SkillTestHarness();
    const state = makeState('出牌');
    await harness.setup(state);
    state.atomHistory.length = 0;

    void applyAtom(state, { type: '阶段结束', player: 0, phase: '出牌' });
    await harness.waitForStable();
    harness.processAllEvents();

    expect(phaseStarts(state)).toEqual(['弃牌']);
    expect(state.phase).toBe('弃牌');
  });

  it('弃牌→回合结束:阶段开始(回合结束) 发出', async () => {
    const harness = new SkillTestHarness();
    const state = makeState('弃牌');
    await harness.setup(state);
    state.atomHistory.length = 0;

    void applyAtom(state, { type: '阶段结束', player: 0, phase: '弃牌' });
    await harness.waitForStable();
    harness.processAllEvents();

    expect(phaseStarts(state)).toEqual(['回合结束']);
    expect(state.phase).toBe('回合结束');
  });
});

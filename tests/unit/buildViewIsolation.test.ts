// buildView 的 turn 必须是快照：processedView 回放「回合结束」会写 view.turn.vars = {}，
// 若共享 state.turn 引用会清掉权威回合用量镜像，导致重连/增量视图漂移。
import { describe, it, expect } from 'vitest';
import { makePlayer as sharedMakePlayer } from '../engine-harness';
import { buildView } from '../../src/engine/view/buildView';
import { createGameState } from '../../src/engine/types';
import type { PlayerState } from '../../src/engine/types';

function makePlayer(index: number): PlayerState {
  return { ...sharedMakePlayer({ index, name: `P${index}` }), character: '', faction: '群' };
}

describe('buildView — turn 快照隔离', () => {
  it('引擎内部 turn.vars 不投影,且 view.turn 与 state.turn 不共享引用', () => {
    const state = createGameState({
      players: [makePlayer(0), makePlayer(1)],
      cardMap: {},
      phase: '出牌',
      turn: { round: 1, phase: '出牌', vars: { '__view/0/杀/unlimited/测试': 1 } },
    });
    const view = buildView(state, 0);
    // 私有暂存(turn.vars 含 cardId)不得广播给 viewer;公开用量由 players[].turnUsage 投影。
    expect(view.turn.vars).toEqual({});
    expect(view.players[0].turnUsage).toEqual({ '杀/unlimited/测试': 1 });
    expect(view.turn).not.toBe(state.turn);
    view.turn.vars = { hacked: true };
    expect(state.turn.vars).toEqual({ '__view/0/杀/unlimited/测试': 1 });
  });
});

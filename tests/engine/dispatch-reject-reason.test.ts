// tests/engine/dispatch-reject-reason.test.ts
// dispatch 拒绝原因契约:REST/SSE 的 actionRejected 必须能解释「为什么没生效」。
// 协议级原因用固定 code,validate 失败透传其人类可读文案。
import { describe, it, expect } from 'vitest';
import { dispatch, registerSkillsFromState } from '../../src/engine/index';
import { createGameState } from '../../src/engine/types';
import type { GameState } from '../../src/engine/types';
import { makePlayer } from '../engine-harness';
import '../../src/engine/atoms';

const PROTOCOL_CODES = new Set([
  'preparing',
  'staleWindow',
  'staleSeq',
  'unknownAction',
  'skipNotAvailable',
  'precedingRejected',
  'invalid',
  'internal',
]);

async function makeState(): Promise<GameState> {
  const state = createGameState({
    players: [
      makePlayer({ index: 0, name: 'P0', skills: ['杀', '回合管理'] }),
      makePlayer({ index: 1, name: 'P1', skills: ['回合管理'] }),
    ],
    cardMap: {},
    phase: '出牌',
    currentPlayerIndex: 0,
  });
  await registerSkillsFromState(state);
  return state;
}

describe('dispatch 拒绝原因', () => {
  it('未知 skillId/actionType → unknownAction', async () => {
    const state = await makeState();
    const res = await dispatch(state, {
      skillId: '不存在的技能',
      actionType: 'use',
      ownerId: 0,
      params: {},
      baseSeq: state.seq,
    });
    expect(res.accepted).toBe(false);
    expect(res.reason).toBe('unknownAction');
  });

  it('baseSeq 超前(客户端与服务端错位)→ staleSeq', async () => {
    const state = await makeState();
    const res = await dispatch(state, {
      skillId: '系统规则',
      actionType: '选将',
      ownerId: 0,
      params: { character: '刘备' },
      baseSeq: state.seq + 1,
    });
    expect(res.accepted).toBe(false);
    expect(res.reason).toBe('staleSeq');
  });

  it('validate 失败透传人类可读文案(而非空泛 actionRejected)', async () => {
    const state = await makeState();
    // 无选将 pending 时发选将 respond:validate 必失败并给出中文原因
    const res = await dispatch(state, {
      skillId: '系统规则',
      actionType: '选将',
      ownerId: 0,
      params: { character: '刘备' },
      baseSeq: state.seq,
    });
    expect(res.accepted).toBe(false);
    expect(typeof res.reason).toBe('string');
    expect(res.reason!.length).toBeGreaterThan(0);
    expect(PROTOCOL_CODES.has(res.reason!)).toBe(false);
  });
});

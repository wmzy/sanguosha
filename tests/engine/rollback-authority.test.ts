// tests/engine/rollback-authority.test.ts
// 回滚权威契约:状态回滚唯一权威 = dispatch 入口快照(restoreState);
// ActionEntry.rollback 可选,只做快照覆盖不到的非 state 清理。
//   - 主 action execute 抛错(执行链已无法恢复)→ onError + onFatalError;
//   - preceding execute 抛错(已按快照回滚、可恢复)→ 只 onError;
//   - 无 rollback 的 preceding 可被接受执行,主 action 被拒时状态(含数组顺序)完整还原;
//   - 转化技(武圣)被拒后手牌/cardMap 由快照还原(不依赖 transform rollback)。
import { describe, expect, it, vi } from 'vitest';
import { dispatch, registerSkillsFromState } from '../../src/engine/index';
import { applyAtom } from '../../src/engine/core/apply';
import { registerAction } from '../../src/engine/core/skill';
import { createGameState, suitColor } from '../../src/engine/types';
import type { Card, GameState, PlayerState } from '../../src/engine/types';
import '../../src/engine/atoms';

function player(index: number, hand: string[], skills: string[] = []): PlayerState {
  return {
    index,
    name: `P${index}`,
    character: '',
    health: 4,
    maxHealth: 4,
    alive: true,
    hand,
    equipment: {},
    skills,
    vars: {},
    marks: [],
    pendingTricks: [],
    tags: [],
    judgeZone: [],
  };
}

function card(
  id: string,
  name: string,
  suit: '♠' | '♥' | '♣' | '♦' = '♥',
  type: Card['type'] = '基本牌',
): Card {
  return { id, name, suit, color: suitColor(suit), rank: 'A', type };
}

function state(players: PlayerState[], cardMap: Record<string, Card>): GameState {
  return createGameState({
    players,
    cardMap,
    currentPlayerIndex: 0,
    phase: '出牌',
    turn: { round: 1, phase: '出牌', vars: {} },
  });
}

describe('回滚权威:快照还原 state,rollback 仅非 state 清理', () => {
  it('主 action execute 抛错:onError 与 onFatalError 都上报', async () => {
    const s = state([player(0, [])], {});
    const onError = vi.fn();
    const onFatalError = vi.fn();
    s.onError = onError;
    s.onFatalError = onFatalError;
    const boom = new Error('main execute boom');
    registerAction(s, '抛错主动作', 0, 'use', () => null, async () => {
      throw boom;
    });

    const res = await dispatch(s, {
      skillId: '抛错主动作',
      actionType: 'use',
      ownerId: 0,
      params: {},
      baseSeq: s.seq,
    });
    expect(res.accepted).toBe(true);
    const err = await res.settle;

    expect(err).toBe(boom);
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError.mock.calls[0][0]).toBe(boom);
    expect(onFatalError).toHaveBeenCalledTimes(1);
    expect(onFatalError.mock.calls[0][0]).toBe(boom);
  });

  it('preceding execute 抛错:只 onError 不 onFatalError,且快照还原手牌顺序与 cardMap', async () => {
    const s = state([player(0, ['a', 'b', 'c'])], {
      a: card('a', '杀'),
      b: card('b', '桃'),
      c: card('c', '闪', '♣'),
    });
    const onError = vi.fn();
    const onFatalError = vi.fn();
    s.onError = onError;
    s.onFatalError = onFatalError;
    registerAction(s, '半途抛错转化', 0, 'transform', () => null, async (st) => {
      await applyAtom(st, {
        type: '当作',
        player: 0,
        cardIds: ['a'],
        shadowId: 'a#半途',
        outputName: '决斗',
      });
      throw new Error('partial preceding');
    });

    const res = await dispatch(s, {
      skillId: '不存在的主动作',
      actionType: 'use',
      ownerId: 0,
      params: {},
      baseSeq: s.seq,
      preceding: [{ skillId: '半途抛错转化', actionType: 'transform', params: { cardId: 'a' } }],
    });
    expect(res.accepted).toBe(false);
    expect(res.reason).toBe('precedingRejected');
    await res.settle;

    expect(onError).toHaveBeenCalledTimes(1);
    expect(onFatalError).not.toHaveBeenCalled();
    // 当作 会把原牌挪到末尾并加影子;快照还原内容与顺序
    expect(s.players[0].hand).toEqual(['a', 'b', 'c']);
    expect(s.cardMap['a#半途']).toBeUndefined();
    expect(s.cardMap['a']?.name).toBe('杀');
    expect(s.seq).toBe(0);
  });

  it('无 rollback 的 preceding 不再被准入拒绝:合法消息执行 preceding 后主 action 通过', async () => {
    const s = state([player(0, ['a', 'b'])], {
      a: card('a', '杀'),
      b: card('b', '桃'),
    });
    let precedingRuns = 0;
    registerAction(s, '无回滚转化', 0, 'transform', () => null, async (st) => {
      precedingRuns += 1;
      await applyAtom(st, {
        type: '当作',
        player: 0,
        cardIds: ['a'],
        shadowId: 'a#无回滚',
        outputName: '决斗',
      });
    });
    let sawShadow = false;
    registerAction(
      s,
      '校验影子',
      0,
      'use',
      (st, params) => {
        sawShadow = st.cardMap[params.cardId as string]?.name === '决斗';
        return sawShadow ? null : '影子牌不存在';
      },
      async () => {},
    );

    const res = await dispatch(s, {
      skillId: '校验影子',
      actionType: 'use',
      ownerId: 0,
      params: { cardId: 'a#无回滚' },
      baseSeq: s.seq,
      preceding: [{ skillId: '无回滚转化', actionType: 'transform', params: { cardId: 'a' } }],
    });
    expect(res.accepted).toBe(true);
    await res.settle;

    expect(precedingRuns).toBe(1);
    expect(sawShadow).toBe(true);
    expect(s.players[0].hand).toEqual(['b', 'a#无回滚']);
    expect(s.cardMap['a#无回滚']?.name).toBe('决斗');
  });

  it('无 rollback 的 preceding + 主 action 被拒:手牌/装备/cardMap/vars/顺序全部经快照还原', async () => {
    const s = state(
      [
        {
          ...player(0, ['a', 'b', 'c']),
          equipment: { 武器: 'w1' },
          vars: { '测试/原值': true },
          tags: ['测试/原标签'],
        },
      ],
      {
        a: card('a', '杀'),
        b: card('b', '桃'),
        c: card('c', '闪', '♣'),
        w1: card('w1', '诸葛连弩', '♣', '装备牌'),
      },
    );
    s.turn.vars['测试/回合'] = '原值';
    s.localVars['测试/局部'] = '原值';
    const beforeSeq = s.seq;
    const beforeHistory = s.atomHistory.length;
    let precedingRuns = 0;
    registerAction(s, '无回滚前置', 0, 'transform', () => null, async (st) => {
      precedingRuns += 1;
      await applyAtom(st, { type: '当作', player: 0, cardIds: ['a'], shadowId: 'a#前置', outputName: '决斗' });
      st.players[0].vars['测试/原值'] = false;
      st.players[0].tags.push('测试/新增标签');
      st.turn.vars['测试/回合'] = '改';
      st.localVars['测试/局部'] = '改';
    });
    registerAction(s, '主拒绝', 0, 'use', () => '主动作被拒', async () => {});

    const res = await dispatch(s, {
      skillId: '主拒绝',
      actionType: 'use',
      ownerId: 0,
      params: {},
      baseSeq: beforeSeq,
      preceding: [{ skillId: '无回滚前置', actionType: 'transform', params: { cardId: 'a' } }],
    });
    expect(res.accepted).toBe(false);
    expect(res.reason).toBe('主动作被拒');
    await res.settle;

    expect(precedingRuns).toBe(1);
    expect(s.players[0].hand).toEqual(['a', 'b', 'c']);
    expect(s.players[0].equipment).toEqual({ 武器: 'w1' });
    expect(s.players[0].vars).toEqual({ '测试/原值': true });
    expect(s.players[0].tags).toEqual(['测试/原标签']);
    expect(s.turn.vars).toEqual({ '测试/回合': '原值' });
    expect(s.localVars['测试/局部']).toBe('原值');
    expect(s.cardMap['a#前置']).toBeUndefined();
    expect(s.seq).toBe(beforeSeq);
    expect(s.atomHistory.length).toBe(beforeHistory);
    expect(s.viewBuffering).toBe(false);
    expect(s.atomStack).toEqual([]);
  });

  it('武圣转化(工厂不注册 rollback)被拒:手牌顺序与 cardMap 经快照还原', async () => {
    const red = card('c1', '桃园结义', '♥', '锦囊牌');
    const s = createGameState({
      players: [player(0, ['c1'], ['杀', '武圣']), player(1, [])],
      cardMap: { c1: red },
      currentPlayerIndex: 0,
      phase: '出牌',
      turn: { round: 1, phase: '出牌', vars: {} },
    });
    await registerSkillsFromState(s);

    const res = await dispatch(s, {
      skillId: '杀',
      actionType: 'use',
      ownerId: 0,
      // 目标 99 不存在 → 主 action 杀.use validate 拒绝
      params: { cardId: 'c1#武圣', targets: [99] },
      baseSeq: s.seq,
      preceding: [{ skillId: '武圣', actionType: 'transform', params: { cardId: 'c1' } }],
    });
    expect(res.accepted).toBe(false);
    await res.settle;

    expect(s.players[0].hand).toEqual(['c1']);
    expect(s.cardMap['c1#武圣']).toBeUndefined();
    expect(s.cardMap['c1']?.name).toBe('桃园结义');
    expect(s.cardMap['c1']?.suit).toBe('♥');
  });
});

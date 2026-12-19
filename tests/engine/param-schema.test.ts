// tests/engine/param-schema.test.ts
// action params 形状校验(util/paramSchema.ts 组合子 + dispatch 先于 validate 运行)验收测试。
import { describe, expect, it } from 'vitest';
import { dispatch, registerSkillsFromState } from '../../src/engine/index';
import { registerAction } from '../../src/engine/core/skill';
import {
  optional,
  pArray,
  pBoolean,
  pLiteral,
  pNumber,
  pObject,
  pSeat,
  pSeats,
  pString,
  pUnion,
  parseParams,
} from '../../src/engine/util/paramSchema';
import { createGameState } from '../../src/engine/types';
import type { GameState, Json } from '../../src/engine/types';
import { makeCard, makePlayer } from '../engine-harness';
import '../../src/engine/atoms';

const reasonOf = (schema: Parameters<typeof parseParams>[0], params: unknown): string | null => {
  const result = parseParams(schema, params);
  return result.ok ? null : result.reason;
};

describe('paramSchema 组合子', () => {
  it('标量:字符串 / 数字 / 布尔 / 座次,失败原因带字段名', () => {
    const schema = pObject({
      cardId: pString('牌 id'),
      amount: pNumber,
      choice: pBoolean,
      target: pSeat,
      targets: pSeats(),
    });
    const ok = parseParams(schema, {
      cardId: 'c1',
      amount: 1,
      choice: true,
      target: 0,
      targets: [1, 2],
      // 未知字段忽略(客户端的双形状 / 内部字段)
      target2: 'x',
    });
    expect(ok).toEqual({
      ok: true,
      value: { cardId: 'c1', amount: 1, choice: true, target: 0, targets: [1, 2] },
    });

    expect(reasonOf(schema, { amount: 1, choice: false, target: 0, targets: [] })).toBe(
      'cardId 应为牌 id',
    );
    expect(reasonOf(schema, { cardId: '', amount: 1, choice: false, target: 0, targets: [] })).toBe(
      'cardId 应为牌 id',
    );
    expect(reasonOf(schema, { cardId: 'c1', amount: '1', choice: false, target: 0, targets: [] })).toBe(
      'amount 应为数字',
    );
    expect(reasonOf(schema, { cardId: 'c1', amount: 1, choice: 'yes', target: 0, targets: [] })).toBe(
      'choice 应为布尔值',
    );
    expect(reasonOf(schema, { cardId: 'c1', amount: 1, choice: true, target: -1, targets: [] })).toBe(
      'target 应为座次',
    );
    expect(reasonOf(schema, { cardId: 'c1', amount: 1, choice: true, target: 0, targets: 'a' })).toBe(
      'targets 应为数组',
    );
  });

  it('数组元素路径精确到下标;字面量与二选一形状', () => {
    expect(reasonOf(pSeats(), [0, 'x'])).toBe('[1] 应为座次');
    expect(reasonOf(pArray(pString()), ['a', 3])).toBe('[1] 应为非空字符串');
    expect(reasonOf(pObject({ to: pLiteral('杀', '闪') }), { to: '桃' })).toBe('to 应为 杀 / 闪');
    expect(parseParams(pObject({ to: pLiteral('杀', '闪') }), { to: '闪' })).toEqual({
      ok: true,
      value: { to: '闪' },
    });
    const oneOrTwo = pUnion(pObject({ cardId: pString() }), pObject({ cardIds: pArray(pString()) }));
    expect(parseParams(oneOrTwo, { cardId: 'a' })).toEqual({ ok: true, value: { cardId: 'a' } });
    expect(parseParams(oneOrTwo, { cardIds: ['a', 'b'] })).toEqual({
      ok: true,
      value: { cardIds: ['a', 'b'] },
    });
    // 两个形状都不命中:原因取最后一个分支
    expect(reasonOf(oneOrTwo, { cardIds: ['a', 1] })).toBe('cardIds[1] 应为非空字符串');
  });

  it('可选字段:缺失 / null / undefined 都通过且不产出键', () => {
    const schema = pObject({ cardId: optional(pString('牌 id')), choice: optional(pBoolean) });
    expect(parseParams(schema, {})).toEqual({ ok: true, value: {} });
    expect(parseParams(schema, { cardId: null, choice: undefined })).toEqual({ ok: true, value: {} });
    expect(parseParams(schema, { cardId: 'c1' })).toEqual({ ok: true, value: { cardId: 'c1' } });
    expect(reasonOf(schema, { cardId: 7 })).toBe('cardId 应为牌 id');
  });

  it('根值不是对象 → params 应为对象', () => {
    const schema = pObject({ cardId: pString() });
    expect(reasonOf(schema, null)).toBe('params 应为对象');
    expect(reasonOf(schema, ['c1'])).toBe('params 应为对象');
    expect(reasonOf(schema, 'c1')).toBe('params 应为对象');
  });
});

async function makeState(): Promise<GameState> {
  const state = createGameState({
    players: [
      makePlayer({ index: 0, name: 'P0', hand: ['h1'], skills: ['武圣', '克己', '杀', '回合管理'] }),
      makePlayer({ index: 1, name: 'P1', skills: ['回合管理'] }),
    ],
    cardMap: { h1: makeCard('h1', '闪', '♠', '2') },
    phase: '出牌',
    currentPlayerIndex: 0,
  });
  await registerSkillsFromState(state);
  return state;
}

describe('dispatch 先于 validate 运行 paramsSchema', () => {
  it('形状不符 → 拒绝并给出字段级原因,validate 不被调用;形状正确 → 交给 validate', async () => {
    const state = await makeState();
    let validateCalls = 0;
    registerAction(
      state,
      '测试动作',
      0,
      'use',
      () => {
        validateCalls += 1;
        return 'validate 说不行';
      },
      async () => {},
      undefined,
      pObject({ cardId: pString('牌 id'), targets: optional(pSeats()) }),
    );
    const send = (params: Record<string, Json>) =>
      dispatch(state, {
        skillId: '测试动作',
        actionType: 'use',
        ownerId: 0,
        params,
        baseSeq: state.seq,
      });

    const bad = await send({ cardId: 42 });
    expect(bad.accepted).toBe(false);
    expect(bad.reason).toBe('参数不合法:cardId 应为牌 id');
    expect(validateCalls).toBe(0);

    const badTarget = await send({ cardId: 'c1', targets: [0, '1'] });
    expect(badTarget.reason).toBe('参数不合法:targets[1] 应为座次');
    expect(validateCalls).toBe(0);

    const good = await send({ cardId: 'c1', targets: [1] });
    expect(good.accepted).toBe(false);
    expect(good.reason).toBe('validate 说不行');
    expect(validateCalls).toBe(1);
  });

  it('未声明 paramsSchema 的 action 不做形状校验', async () => {
    const state = await makeState();
    let seen: Record<string, Json> | undefined;
    registerAction(
      state,
      '无声明动作',
      0,
      'use',
      (_state, params) => {
        seen = params;
        return null;
      },
      async () => {},
    );
    const res = await dispatch(state, {
      skillId: '无声明动作',
      actionType: 'use',
      ownerId: 0,
      params: { cardId: 42 },
      baseSeq: state.seq,
    });
    expect(res.accepted).toBe(true);
    expect(seen).toEqual({ cardId: 42 });
  });

  it('转化技工厂:单卡 transform 的牌 id 不是字符串 → 字段级原因', async () => {
    const state = await makeState();
    const res = await dispatch(state, {
      skillId: '武圣',
      actionType: 'transform',
      ownerId: 0,
      params: { cardId: 42 },
      baseSeq: state.seq,
    });
    expect(res.accepted).toBe(false);
    expect(res.reason).toBe('参数不合法:cardId 应为牌 id');
  });

  it('confirm 型 respond:choice 不是布尔 → 字段级原因', async () => {
    const state = await makeState();
    const res = await dispatch(state, {
      skillId: '克己',
      actionType: 'respond',
      ownerId: 0,
      params: { choice: 'yes' },
      baseSeq: state.seq,
    });
    expect(res.accepted).toBe(false);
    expect(res.reason).toBe('参数不合法:choice 应为布尔值');
  });

  it('卡牌 use action:targets 不是座次数组 → 字段级原因;形状正确时交给 validate 的业务判据', async () => {
    const state = await makeState();
    const send = (params: Record<string, Json>) =>
      dispatch(state, {
        skillId: '杀',
        actionType: 'use',
        ownerId: 0,
        params,
        baseSeq: state.seq,
      });
    const bad = await send({ cardId: 'h1', targets: ['1'] });
    expect(bad.accepted).toBe(false);
    expect(bad.reason).toBe('参数不合法:targets[0] 应为座次');
    const missing = await send({ targets: [1] });
    expect(missing.reason).toBe('参数不合法:cardId 应为牌 id');
    // 形状正确但牌名不符:仍是 validate 的人类可读文案
    const notSlash = await send({ cardId: 'h1', targets: [1] });
    expect(notSlash.accepted).toBe(false);
    expect(notSlash.reason).toBe('不是杀');
  });

  it('preceding 形状不符 → precedingRejected,且主 action 的 validate 不被调用', async () => {
    const state = await makeState();
    let mainValidateCalls = 0;
    registerAction(state, '测试主动作', 0, 'use', () => {
      mainValidateCalls += 1;
      return null;
    }, async () => {});
    const res = await dispatch(state, {
      skillId: '测试主动作',
      actionType: 'use',
      ownerId: 0,
      params: {},
      baseSeq: state.seq,
      preceding: [{ skillId: '武圣', actionType: 'transform', params: { cardId: 42 } }],
    });
    expect(res.accepted).toBe(false);
    expect(res.reason).toBe('precedingRejected');
    expect(mainValidateCalls).toBe(0);
    // 手牌未被 preceding 改动
    expect(state.players[0].hand).toEqual(['h1']);
  });
});

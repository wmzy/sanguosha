// tests/engine/skill-runtime-helpers.test.ts
// skillRuntime 定义/注册样板 helper 语义:
//   - createSkillFactory 生成的 createSkill 保留 id/ownerId/name/description/isLocked;
//   - registerSkillAction 以 skill.id/ownerId 注册并透传 dispatch;
//   - registerSkillRespond 先做 requireRequestType 校验,再把命中的 check 交给 validate,
//     缺省 execute 为空操作;
//   - askActivationConfirm 缺省 发动/不发动/超时不发动,显式覆盖生效。
import { describe, it, expect } from 'vitest';
import '../../src/engine/atoms';
import { createGameState, type GameState } from '../../src/engine/types';
import {
  askActivationConfirm,
  createSkillFactory,
  registerSkillAction,
  registerSkillRespond,
} from '../../src/engine/util/skillRuntime';
import { findActionEntry } from '../../src/engine/core/skill';
import { dispatch } from '../../src/engine/index';
import { fireTimeout } from '../../src/engine/core';
import { applyAtom } from '../../src/engine/core/apply';
import {
  SkillTestHarness,
  makePlayer,
  waitForStable,
} from '../engine-harness';

function buildState(hand: string[] = []): GameState {
  return createGameState({
    players: [
      makePlayer({ index: 0, name: 'P0', hand }),
      makePlayer({ index: 1, name: 'P1' }),
    ],
    cardMap: {},
    currentPlayerIndex: 0,
    phase: '出牌',
    turn: { round: 1, phase: '出牌', vars: {} },
  });
}

describe('skillRuntime 定义/注册 helper', () => {
  it('createSkillFactory 返回的函数填充 Skill 字段并保留 isLocked', () => {
    const createSkill = createSkillFactory({
      name: '显示名',
      description: '描述',
      isLocked: true,
    });
    expect(createSkill('界测试', 2)).toEqual({
      id: '界测试',
      ownerId: 2,
      name: '显示名',
      description: '描述',
      isLocked: true,
    });

    const createPlain = createSkillFactory({ name: '测试', description: '顺势' });
    expect(createPlain('测试', 0)).not.toHaveProperty('isLocked');
  });

  it('registerSkillAction 以 skill.id/ownerId 注册并透传 validate/execute', async () => {
    const state = buildState(['c1']);
    const skill = createSkillFactory({ name: '测试技', description: '' })('测试技', 0);
    let executed = 0;
    registerSkillAction(
      state,
      skill,
      'use',
      (st, params) => (params.cardId === 'c1' && st.players[0].hand.includes('c1') ? null : '无效'),
      async () => {
        executed += 1;
      },
    );

    const entry = findActionEntry(state, '测试技', 0, 'use');
    expect(entry?.validate(state, { cardId: 'c1' })).toBeNull();
    expect(entry?.validate(state, { cardId: 'c2' })).toBe('无效');

    const res = await dispatch(state, {
      skillId: '测试技',
      actionType: 'use',
      ownerId: 0,
      params: { cardId: 'c1' },
      baseSeq: state.seq,
    });
    expect(res.accepted).toBe(true);
    await res.settle;
    expect(executed).toBe(1);
  });

  it('registerSkillRespond 先校验 requestType 并把命中的 check 交给 validate', async () => {
    const harness = new SkillTestHarness();
    await harness.setup(buildState());
    const seen: string[] = [];
    registerSkillRespond(
      harness.state,
      { id: '测试回应', ownerId: 1 },
      {
        requestTypes: ['测试/确认', '测试/选牌'],
        checkOptions: { mismatchError: '当前不是测试回应' },
        validate: (_st, params, check) => {
          seen.push(check.requestType);
          return params.cardId === 'ok' ? null : '牌不对';
        },
      },
    );

    // 非待回应状态:requestType 校验失败,不进入 validate
    const bad = await dispatch(harness.state, {
      skillId: '测试回应',
      actionType: 'respond',
      ownerId: 1,
      params: {},
      baseSeq: harness.state.seq,
    });
    expect(bad.accepted).toBe(false);
    expect(seen).toEqual([]);

    // 打开待回应槽后:命中 check 传给 validate;execute 缺省为空操作
    const waiting = applyAtom(harness.state, {
      type: '请求回应',
      requestType: '测试/选牌',
      target: 1,
      prompt: { type: 'confirm', title: '选择' },
      timeout: 10,
    });
    await waitForStable(harness.state);
    await harness.player('P1').respond('测试回应', { cardId: 'bad' });
    expect(seen).toEqual(['测试/选牌']);

    await harness.player('P1').respond('测试回应', { cardId: 'ok' });
    const settled = await waiting;
    expect(settled?.result).toEqual({ cardId: 'ok' });
  });

  it('askActivationConfirm 缺省 发动/不发动/超时不发动,且可显式覆盖', async () => {
    const harness = new SkillTestHarness();
    await harness.setup(buildState());
    const waiting = askActivationConfirm(harness.state, '测试/发动', 1, {
      title: '是否发动?',
      timeout: 10,
    });
    await waitForStable(harness.state);
    const atom = harness.state.pendingSlots.get(1)?.atom as
      | { prompt?: { confirmLabel?: string; cancelLabel?: string } }
      | undefined;
    expect(atom?.prompt?.confirmLabel).toBe('发动');
    expect(atom?.prompt?.cancelLabel).toBe('不发动');
    await fireTimeout(harness.state);
    expect(await waiting).toBe(false);
    await harness.waitForStable();

    const overridden = askActivationConfirm(harness.state, '测试/发动2', 1, {
      title: '自定义?',
      timeout: 10,
      confirmLabel: '执行',
      cancelLabel: '放弃',
      defaultChoice: true,
    });
    await waitForStable(harness.state);
    const atom2 = harness.state.pendingSlots.get(1)?.atom as
      | { prompt?: { confirmLabel?: string; cancelLabel?: string } }
      | undefined;
    expect(atom2?.prompt?.confirmLabel).toBe('执行');
    expect(atom2?.prompt?.cancelLabel).toBe('放弃');
    await fireTimeout(harness.state);
    expect(await overridden).toBe(true);
    await harness.waitForStable();
  });
});

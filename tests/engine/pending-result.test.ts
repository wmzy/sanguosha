// tests/engine/pending-result.test.ts
// 等待型 atom 的回应结果经 applyAtom 返回值上的 result 交给等待方(不再走 localVars 中继):
//   - respond/主动动作 execute 成功 → result = 回应 params(非 null);
//   - 超时、跳过、preResolve skip、execute 抛错 → result = null。
// 并覆盖逆时针轮询 helper pollSeats(flows/death.ts 求桃循环与各求援类技能共用的编排)。
import { describe, it, expect, vi } from 'vitest';
import { applyAtom } from '../../src/engine/core/apply';
import { registerAction } from '../../src/engine/core/skill';
import { dispatch } from '../../src/engine/index';
import { pollSeats } from '../../src/engine/util/skillRuntime';
import {
  makeCard,
  makePlayer,
  makeState,
  SkillTestHarness,
  waitForStable,
} from '../engine-harness';
import '../../src/engine/atoms';

/** 建一个最小 harness:座次 1 拥有 '测试回应' respond 动作(execute 为空操作,仅用于验证
 *  dispatch 成功回应后 params 写回 slot.result → atom.result)。 */
async function setupRequestHarness(): Promise<SkillTestHarness> {
  const harness = new SkillTestHarness();
  const state = makeState({
    players: [
      makePlayer({ index: 0, name: 'P1' }),
      makePlayer({ index: 1, name: 'P2' }),
    ],
    phase: '出牌',
    cardMap: { c1: makeCard('c1', '闪') },
    deck: ['d1', 'd2'],
  });
  await harness.setup(state);
  registerAction(state, '测试回应', 1, 'respond', () => null, async () => {});
  return harness;
}

const CONFIRM_AND_TITLE = { type: 'confirm' as const, title: '是否确认' };

describe('等待型 atom 的 result 语义', () => {
  it('respond execute 成功:result 等于回应 params', async () => {
    const harness = await setupRequestHarness();
    const state = harness.state;
    const waiting = applyAtom(state, {
      type: '请求回应',
      requestType: '测试/确认',
      target: 1,
      prompt: CONFIRM_AND_TITLE,
    });
    await waitForStable(state);
    harness.player('P2').expectPending('请求回应');

    await harness.player('P2').respond('测试回应', { cardId: 'c1' });

    const settled = await waiting;
    expect(settled).not.toBeNull();
    expect(settled?.result).toEqual({ cardId: 'c1' });
    expect(state.pendingSlots.size).toBe(0);
  });

  it('超时/放弃(PlayerSession.pass):result 为 null', async () => {
    const harness = await setupRequestHarness();
    const state = harness.state;
    const waiting = applyAtom(state, {
      type: '请求回应',
      requestType: '测试/确认',
      target: 1,
      prompt: CONFIRM_AND_TITLE,
    });
    await waitForStable(state);
    harness.player('P2').expectPending('请求回应');

    await harness.player('P2').pass();

    const settled = await waiting;
    expect(settled).not.toBeNull();
    expect(settled?.result).toBeNull();
    expect(state.pendingSlots.size).toBe(0);
  });

  it('preResolve 判定 skip(目标无手牌):result 为 null 且不建 slot,流程不挂起', async () => {
    const harness = new SkillTestHarness();
    const state = makeState({
      players: [
        makePlayer({ index: 0, name: 'P1' }),
        makePlayer({ index: 1, name: 'P2', hand: [] }),
      ],
      phase: '出牌',
      deck: ['d1'],
    });
    await harness.setup(state);

    const waiting = applyAtom(state, { type: '询问闪', target: 1, source: 0 });
    // skip 分支在首个 await 之前同步判定完毕:不创建任何 pending slot
    expect(state.pendingSlots.size).toBe(0);

    const settled = await waiting;
    expect(settled).not.toBeNull();
    expect(settled?.result).toBeNull();
    expect(state.pendingSlots.size).toBe(0);
  });

  it('respond execute 抛错:result 为 null,state.onError 收到该错误', async () => {
    const state = makeState({
      players: [
        makePlayer({ index: 0, name: 'P1' }),
        makePlayer({ index: 1, name: 'P2' }),
      ],
      phase: '出牌',
      deck: ['d1'],
    });
    const error = new Error('回应 execute 失败');
    const onError = vi.fn();
    state.onError = onError;
    registerAction(state, '抛错回应', 1, 'respond', () => null, async () => {
      throw error;
    });

    const waiting = applyAtom(state, {
      type: '请求回应',
      requestType: '测试/抛错',
      target: 1,
      prompt: CONFIRM_AND_TITLE,
    });
    await waitForStable(state);

    const result = await dispatch(state, {
      skillId: '抛错回应',
      actionType: 'respond',
      ownerId: 1,
      params: { cardId: 'c1' },
      baseSeq: state.seq,
    });
    expect(result.accepted).toBe(true);
    expect(await result.settle).toBe(error);

    const settled = await waiting;
    expect(settled).not.toBeNull();
    expect(settled?.result).toBeNull();
    expect(onError).toHaveBeenCalledWith(error);
  });
});

describe('pollSeats 逆时针轮询', () => {
  function makePollState(alive: boolean[], currentPlayerIndex = 0) {
    return makeState({
      players: alive.map((isAlive, index) =>
        makePlayer({ index, name: `P${index}`, alive: isAlive }),
      ),
      phase: '出牌',
      currentPlayerIndex,
    });
  }

  it('缺省起点为 currentPlayerIndex,按逆时针逐个询问且每座次一轮只问一次', async () => {
    const state = makePollState([true, true, true, true], 1);
    const asked: number[] = [];

    await pollSeats(state, {
      canAsk: () => true,
      ask: async (seat): Promise<'next'> => {
        asked.push(seat);
        return 'next';
      },
    });

    expect(asked).toEqual([1, 0, 3, 2]);
  });

  it('显式 start 覆盖起点;canAsk 过滤不满足条件的座次', async () => {
    const state = makePollState([true, true, false, true], 0);
    const asked: number[] = [];

    await pollSeats(state, {
      start: 2,
      canAsk: (seat) => seat !== 2 && state.players[seat].alive,
      ask: async (seat): Promise<'next'> => {
        asked.push(seat);
        return 'next';
      },
    });

    expect(asked).toEqual([1, 0, 3]);
  });

  it('无满足条件的座次时直接结束', async () => {
    const state = makePollState([true, true], 0);
    const asked: number[] = [];

    await pollSeats(state, {
      canAsk: () => false,
      ask: async (seat): Promise<'next'> => {
        asked.push(seat);
        return 'next';
      },
    });

    expect(asked).toEqual([]);
  });

  it('ask 返回座次号:以该座次为新起点重开一轮,已问集合重置为仅含它', async () => {
    const state = makePollState([true, true, true, true], 0);
    const asked: number[] = [];
    let restarted = false;

    await pollSeats(state, {
      canAsk: () => true,
      ask: async (seat): Promise<'next' | number> => {
        asked.push(seat);
        if (!restarted) {
          restarted = true;
          return 2;
        }
        return 'next';
      },
    });

    // 第一轮问 0 → 返回 2(重开一轮、仅 2 视为已问):新起点 2 跳过自己,再问 1、0、3
    expect(asked).toEqual([0, 1, 0, 3]);
  });

  it("ask 返回 'stop':立即停止,不再询问剩余座次", async () => {
    const state = makePollState([true, true, true, true], 0);
    const asked: number[] = [];

    await pollSeats(state, {
      canAsk: () => true,
      ask: async (seat): Promise<'next' | 'stop'> => {
        asked.push(seat);
        return seat === 3 ? 'stop' : 'next';
      },
    });

    expect(asked).toEqual([0, 3]);
  });
});

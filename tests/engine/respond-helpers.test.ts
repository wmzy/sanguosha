// tests/engine/respond-helpers.test.ts
// skillRuntime/respond 询问 helper 的 result 通道语义:
//   - askConfirm 超时(result=null) → 按 defaultChoice 兜底;
//   - askConfirm 显式取消(choice=false) → false(与超时区分);
//   - askMandatoryCardChoice 超时 → 兜底 hand.slice(0, count)。
import { describe, it, expect } from 'vitest';
import { fireTimeout } from '../../src/engine/core';
import {
  askConfirm,
  askMandatoryCardChoice,
  registerConfirmRespond,
} from '../../src/engine/util/skillRuntime';
import {
  SkillTestHarness,
  makeCard,
  makePlayer,
  makeState,
  waitForStable,
} from '../engine-harness';
import '../../src/engine/atoms';

async function setup(hand: string[] = []): Promise<SkillTestHarness> {
  const harness = new SkillTestHarness();
  const state = makeState({
    players: [
      makePlayer({ index: 0, name: 'P1' }),
      makePlayer({ index: 1, name: 'P2', hand }),
    ],
    phase: '出牌',
  });
  await harness.setup(state);
  return harness;
}

describe('respond 询问 helper 语义', () => {
  it('askConfirm 超时 → 按 defaultChoice 兜底', async () => {
    const harness = await setup();
    const waiting = askConfirm(harness.state, '测试/确认', 1, {
      title: '是否确认',
      defaultChoice: true,
      timeout: 10,
    });
    await waitForStable(harness.state);
    expect(harness.state.pendingSlots.size).toBe(1);

    await fireTimeout(harness.state);
    expect(await waiting).toBe(true);
    await harness.waitForStable();
  });

  it('askConfirm 显式取消 choice=false → false(即使 defaultChoice=true)', async () => {
    const harness = await setup();
    registerConfirmRespond(harness.state, '测试确认', 1, '测试/确认');

    const waiting = askConfirm(harness.state, '测试/确认', 1, {
      title: '是否确认',
      defaultChoice: true,
      timeout: 10,
    });
    await waitForStable(harness.state);
    await harness.player('P2').respond('测试确认', { choice: false });
    expect(await waiting).toBe(false);
    await harness.waitForStable();
  });

  it('askMandatoryCardChoice 超时 → 兜底 hand.slice(0, count)', async () => {
    const cards = [
      makeCard('c1', '杀', '♠', '7'),
      makeCard('c2', '闪', '♥', '2'),
      makeCard('c3', '桃', '♦', '3'),
    ];
    const harness = await setup(cards.map((c) => c.id));
    harness.state.cardMap.c1 = cards[0];
    harness.state.cardMap.c2 = cards[1];
    harness.state.cardMap.c3 = cards[2];

    const waiting = askMandatoryCardChoice(harness.state, '测试/弃牌', 1, {
      count: 2,
      title: '请弃置两张牌',
      timeout: 15,
    });
    await waitForStable(harness.state);
    expect(harness.state.pendingSlots.size).toBe(1);

    await fireTimeout(harness.state);
    expect(await waiting).toEqual(['c1', 'c2']);
    await harness.waitForStable();
  });
});

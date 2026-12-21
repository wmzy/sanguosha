// tests/skill-tests/界断粮.test.ts
// 界断粮(界徐晃·主动技/转化):黑色基本牌或装备牌当【兵粮寸断】使用;
//   本回合未造成过伤害时,使用的兵粮寸断无距离限制。
import { describe, it, expect, beforeEach } from 'vitest';
import {
  SkillTestHarness,
  waitForStable,
  makeCard,
  makePlayer,
  makeState,
} from '../engine-harness';
import '../../src/engine/atoms';
import { buildView, validateClientMessage } from '../../src/engine/index';
import { DUANLIANG_TRICK_TAG_PREFIX, hasDuanliangInJudge } from '../../src/engine/skills/断粮';
import { auditActionEnumeration } from '../../src/server/action-audit';
import { botSkillActions, enumerateBotActions, resetBotActionCache } from '../../src/server/bot';
import type { GameState } from '../../src/engine/types';

describe('界断粮', () => {
  let harness: SkillTestHarness;

  beforeEach(() => {
    harness = new SkillTestHarness();
  });

  it('黑色基本牌当兵粮寸断 → 放置到目标判定区并打目标 tag', async () => {
    const kill = makeCard('c1', '杀', '♠', '7');
    const state: GameState = makeState({
      players: [
        makePlayer({ index: 0, name: '界徐晃', hand: ['c1'], skills: ['界断粮'] }),
        makePlayer({ index: 1, name: '目标', hand: ['d1'], skills: ['回合管理'] }),
      ],
      cardMap: { c1: kill, d1: makeCard('d1', '闪', '♥', '5') },
      currentPlayerIndex: 0,
      phase: '出牌',
    });
    await harness.setup(state);
    const P0 = harness.player('界徐晃');

    await P0.triggerAction('界断粮', 'use', { cardId: 'c1', target: 1 });
    await waitForStable(harness.state);

    expect(harness.state.players[1].pendingTricks[0].name).toBe('兵粮寸断');
    expect(harness.state.players[1].tags).toContain(`${DUANLIANG_TRICK_TAG_PREFIX}c1`);
    expect(harness.state.zones.discardPile).toContain('c1');
    expect(harness.state.players[0].hand).not.toContain('c1');
  });

  it('契约盲区回归:判定区已有兵粮寸断(原生/转化)→ 枚举目标排除它们,审计为空且可直接提交', async () => {
    const kill = makeCard('c1', '杀', '♠', '7');
    const native = makeCard('t1', '兵粮寸断', '♣', 'A', '锦囊牌');
    const transformed = makeCard('t0', '杀', '♣', '5');
    const state: GameState = makeState({
      players: [
        makePlayer({ index: 0, name: '界徐晃', hand: ['c1'], skills: ['界断粮', '回合管理'] }),
        makePlayer({ index: 1, name: '目标1', hand: ['d1'], skills: ['回合管理'] }),
        makePlayer({ index: 2, name: '目标2', hand: ['d2'], skills: ['回合管理'] }),
        makePlayer({
          index: 3,
          name: '目标3',
          hand: ['d3'],
          skills: ['回合管理'],
          tags: [`${DUANLIANG_TRICK_TAG_PREFIX}t0`],
        }),
      ],
      cardMap: {
        c1: kill,
        t0: transformed,
        t1: native,
        d1: makeCard('d1', '闪', '♥', '5'),
        d2: makeCard('d2', '闪', '♥', '6'),
        d3: makeCard('d3', '闪', '♥', '7'),
      },
      currentPlayerIndex: 0,
      phase: '出牌',
    });
    state.players[1].pendingTricks = [{ name: '兵粮寸断', source: 0, card: native }];
    state.players[3].pendingTricks = [{ name: '兵粮寸断', source: 0, card: transformed }];
    await harness.setup(state);

    resetBotActionCache();
    const skillActions = await botSkillActions(harness.state, 0);
    const view = buildView(harness.state, 0);
    expect(view.players[1].pendingTricks).toEqual(['t1']);
    expect(view.players[3].pendingTricks).toEqual(['t0']);
    expect(
      hasDuanliangInJudge([{ id: 't1', name: view.cardMap['t1']?.name }], view.players[1].tags),
    ).toBe(true);
    expect(
      hasDuanliangInJudge([{ id: 't0', name: view.cardMap['t0']?.name }], view.players[3].tags),
    ).toBe(true);

    const actions = enumerateBotActions(view, 0, skillActions);
    const duanliang = actions.filter((a) => a.message.skillId === '界断粮');
    expect(duanliang).toHaveLength(1);
    // 仅 P2 可选(P1 原生兵粮、P3 转化兵粮均被 targetFilter 排除)
    expect(duanliang[0].validTargets).toEqual([2]);
    expect(auditActionEnumeration(harness.state, 0, skillActions)).toEqual([]);

    for (const blockedTarget of [1, 3]) {
      expect(
        validateClientMessage(harness.state, {
          skillId: '界断粮',
          actionType: 'use',
          ownerId: 0,
          params: { cardId: 'c1', target: blockedTarget },
          baseSeq: harness.state.seq,
        })?.reason,
      ).toBe('目标判定区已有兵粮寸断');
    }

    // 枚举出的动作可直接提交并被引擎接受(端到端:放置 + 目标 tag)
    const P0 = harness.player('界徐晃');
    await P0.triggerAction(
      duanliang[0].message.skillId,
      duanliang[0].message.actionType,
      duanliang[0].message.params,
    );
    expect(harness.state.players[2].pendingTricks.map((t) => t.name)).toEqual(['兵粮寸断']);
    expect(harness.state.players[2].tags).toContain(`${DUANLIANG_TRICK_TAG_PREFIX}c1`);
  });

  it('契约盲区回归:全部目标判定区已有兵粮寸断 → 界断粮不枚举动作、审计为空', async () => {
    const kill = makeCard('c1', '杀', '♠', '7');
    const native = makeCard('t1', '兵粮寸断', '♣', 'A', '锦囊牌');
    const transformed = makeCard('t0', '杀', '♣', '5');
    const state: GameState = makeState({
      players: [
        makePlayer({ index: 0, name: '界徐晃', hand: ['c1'], skills: ['界断粮', '回合管理'] }),
        makePlayer({ index: 1, name: '目标1', hand: ['d1'], skills: ['回合管理'] }),
        makePlayer({
          index: 2,
          name: '目标2',
          hand: ['d2'],
          skills: ['回合管理'],
          tags: [`${DUANLIANG_TRICK_TAG_PREFIX}t0`],
        }),
      ],
      cardMap: {
        c1: kill,
        t0: transformed,
        t1: native,
        d1: makeCard('d1', '闪', '♥', '5'),
        d2: makeCard('d2', '闪', '♥', '6'),
      },
      currentPlayerIndex: 0,
      phase: '出牌',
    });
    state.players[1].pendingTricks = [{ name: '兵粮寸断', source: 0, card: native }];
    state.players[2].pendingTricks = [{ name: '兵粮寸断', source: 0, card: transformed }];
    await harness.setup(state);

    resetBotActionCache();
    const skillActions = await botSkillActions(harness.state, 0);
    const view = buildView(harness.state, 0);
    const actions = enumerateBotActions(view, 0, skillActions);
    expect(actions.some((a) => a.message.skillId === '界断粮')).toBe(false);
    expect(auditActionEnumeration(harness.state, 0, skillActions)).toEqual([]);
  });
});

// tests/skill-tests/断粮.test.ts
// 断粮(徐晃·主动技/转化):黑色基本牌或装备牌当【兵粮寸断】使用;
//   目标手牌数≥自己时无距离限制。
//
// 覆盖:
//   1. 黑色基本牌 → 放置兵粮寸断(距离1内)
//   2. 黑色装备牌 → 放置兵粮寸断
//   3. 目标手牌≥自己 → 无距离限制(距离2也合法)
//   4. 目标手牌<自己 且 距离>1 → 拒绝
//   5. 红色牌 → 拒绝(非黑色)
//   6. 锦囊牌 → 拒绝(非基本/装备)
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

describe('断粮', () => {
  let harness: SkillTestHarness;

  beforeEach(() => {
    harness = new SkillTestHarness();
  });

  // ─── 1. 黑色基本牌 → 放置兵粮寸断(距离1内)──────────────────
  it('黑色基本牌当兵粮寸断 → 放置到距离1的目标', async () => {
    const kill = makeCard('c1', '杀', '♠', '7'); // 黑色基本牌
    const state: GameState = makeState({
      players: [
        makePlayer({ index: 0, name: '徐晃', hand: ['c1'], skills: ['断粮'] }),
        makePlayer({ index: 1, name: '目标', hand: ['d1'], skills: ['回合管理'] }),
      ],
      cardMap: { c1: kill, d1: makeCard('d1', '闪', '♥', '5') },
      currentPlayerIndex: 0,
      phase: '出牌',
    });
    await harness.setup(state);
    const P0 = harness.player('徐晃');

    await P0.triggerAction('断粮', 'use', { cardId: 'c1', target: 1 });
    await waitForStable(harness.state);

    expect(harness.state.players[1].pendingTricks.length).toBe(1);
    expect(harness.state.players[1].pendingTricks[0].name).toBe('兵粮寸断');
    expect(harness.state.zones.discardPile).toContain('c1');
    expect(harness.state.players[0].hand).not.toContain('c1');
  });

  // ─── 2. 黑色装备牌 → 放置兵粮寸断 ──────────────────────────
  it('黑色装备牌当兵粮寸断', async () => {
    const equip = makeCard('c1', '寒冰剑', '♠', '2', '装备牌'); // 黑色装备牌
    const state: GameState = makeState({
      players: [
        makePlayer({ index: 0, name: '徐晃', hand: ['c1'], skills: ['断粮'] }),
        makePlayer({ index: 1, name: '目标', hand: ['d1'], skills: ['回合管理'] }),
      ],
      cardMap: { c1: equip, d1: makeCard('d1', '闪', '♥', '5') },
      currentPlayerIndex: 0,
      phase: '出牌',
    });
    await harness.setup(state);
    const P0 = harness.player('徐晃');

    await P0.triggerAction('断粮', 'use', { cardId: 'c1', target: 1 });
    await waitForStable(harness.state);

    expect(harness.state.players[1].pendingTricks[0].name).toBe('兵粮寸断');
  });

  // ─── 3. 目标手牌≥自己 → 无距离限制(4人局,P0→P2 座位距离=2)──────
  //   注:3 人环形座次 P0→P2 实际距离=1,无法验证距离放松;故用 4 人局,
  //   使 P0→P2 座位距离=2>1,此时只有“目标手牌≥自己”才放行。
  it('目标手牌≥自己 → 距离2也合法(无距离限制)', async () => {
    const kill = makeCard('c1', '杀', '♠', '7');
    const state: GameState = makeState({
      players: [
        // 4 人局:徐晃 1 张手牌;P2 有 2 张(≥1);P0→P2 座位距离=2,因目标手牌≥自己而无限制
        makePlayer({ index: 0, name: '徐晃', hand: ['c1'], skills: ['断粮'] }),
        makePlayer({ index: 1, name: '中间A', hand: [], skills: ['回合管理'] }),
        makePlayer({ index: 2, name: '远目标', hand: ['d1', 'd2'], skills: ['回合管理'] }),
        makePlayer({ index: 3, name: '中间B', hand: [], skills: ['回合管理'] }),
      ],
      cardMap: {
        c1: kill,
        d1: makeCard('d1', '闪', '♥', '5'),
        d2: makeCard('d2', '桃', '♦', '3'),
      },
      currentPlayerIndex: 0,
      phase: '出牌',
    });
    await harness.setup(state);
    const P0 = harness.player('徐晃');

    await P0.triggerAction('断粮', 'use', { cardId: 'c1', target: 2 });
    await waitForStable(harness.state);

    expect(harness.state.players[2].pendingTricks.length).toBe(1);
    expect(harness.state.players[2].pendingTricks[0].name).toBe('兵粮寸断');
  });

  // ─── 4. 目标手牌<自己 且 距离>1 → 拒绝 ────────────────────
  it('目标手牌<自己 且 距离>1 → 拒绝', async () => {
    const kill = makeCard('c1', '杀', '♠', '7');
    const state: GameState = makeState({
      players: [
        // 徐晃 2 张;P2 有 0 张(<2)→ 4 人局 0→2 距离=2 > 1 → 拒绝
        makePlayer({ index: 0, name: '徐晃', hand: ['c1', 'c0'], skills: ['断粮'] }),
        makePlayer({ index: 1, name: '中间A', hand: [], skills: ['回合管理'] }),
        makePlayer({ index: 2, name: '远目标', hand: [], skills: ['回合管理'] }),
        makePlayer({ index: 3, name: '中间B', hand: [], skills: ['回合管理'] }),
      ],
      cardMap: {
        c1: kill,
        c0: makeCard('c0', '闪', '♥', '5'),
      },
      currentPlayerIndex: 0,
      phase: '出牌',
    });
    await harness.setup(state);
    const P0 = harness.player('徐晃');

    await P0.expectRejected({
      skillId: '断粮',
      actionType: 'use',
      params: { cardId: 'c1', target: 2 },
    });
  });

  // ─── 5. 红色牌 → 拒绝(非黑色)──────────────────────────────
  it('红色基本牌 → 拒绝', async () => {
    const red = makeCard('c1', '杀', '♥', '7'); // 红色
    const state: GameState = makeState({
      players: [
        makePlayer({ index: 0, name: '徐晃', hand: ['c1'], skills: ['断粮'] }),
        makePlayer({ index: 1, name: '目标', hand: ['d1'], skills: ['回合管理'] }),
      ],
      cardMap: { c1: red, d1: makeCard('d1', '闪', '♠', '5') },
      currentPlayerIndex: 0,
      phase: '出牌',
    });
    await harness.setup(state);
    const P0 = harness.player('徐晃');

    await P0.expectRejected({
      skillId: '断粮',
      actionType: 'use',
      params: { cardId: 'c1', target: 1 },
    });
  });

  // ─── 6. 黑色锦囊牌 → 拒绝(非基本/装备)──────────────────────
  it('黑色锦囊牌 → 拒绝(只接受基本/装备)', async () => {
    const trick = makeCard('c1', '过河拆桥', '♠', '3', '锦囊牌'); // 黑色但锦囊
    const state: GameState = makeState({
      players: [
        makePlayer({ index: 0, name: '徐晃', hand: ['c1'], skills: ['断粮'] }),
        makePlayer({ index: 1, name: '目标', hand: ['d1'], skills: ['回合管理'] }),
      ],
      cardMap: { c1: trick, d1: makeCard('d1', '闪', '♠', '5') },
      currentPlayerIndex: 0,
      phase: '出牌',
    });
    await harness.setup(state);
    const P0 = harness.player('徐晃');

    await P0.expectRejected({
      skillId: '断粮',
      actionType: 'use',
      params: { cardId: 'c1', target: 1 },
    });
  });

  // ─── 7. 对自己 → 拒绝 ───────────────────────────────────
  it('对自己使用 → 拒绝', async () => {
    const kill = makeCard('c1', '杀', '♠', '7');
    const state: GameState = makeState({
      players: [
        makePlayer({ index: 0, name: '徐晃', hand: ['c1'], skills: ['断粮'] }),
        makePlayer({ index: 1, name: '目标', hand: ['d1'], skills: ['回合管理'] }),
      ],
      cardMap: { c1: kill, d1: makeCard('d1', '闪', '♥', '5') },
      currentPlayerIndex: 0,
      phase: '出牌',
    });
    await harness.setup(state);
    const P0 = harness.player('徐晃');

    await P0.expectRejected({
      skillId: '断粮',
      actionType: 'use',
      params: { cardId: 'c1', target: 0 },
    });
  });

  // ─── 8. 目标判定区已有兵粮寸断 → 拒绝 ────────────────────────
  it('目标判定区已有兵粮寸断 → 拒绝', async () => {
    const kill = makeCard('c1', '杀', '♠', '7');
    const state: GameState = makeState({
      players: [
        makePlayer({ index: 0, name: '徐晃', hand: ['c1'], skills: ['断粮'] }),
        makePlayer({ index: 1, name: '目标', hand: ['d1'], skills: ['回合管理'] }),
      ],
      cardMap: { c1: kill, d1: makeCard('d1', '闪', '♥', '5') },
      currentPlayerIndex: 0,
      phase: '出牌',
    });
    // 目标判定区预设一张兵粮寸断(实现:目标判定区已有同名延时锦囊则拒绝)
    state.players[1].pendingTricks = [
      { name: '兵粮寸断', source: 0, card: makeCard('t0', '兵粮寸断', '♣', 'A', '锦囊牌') },
    ];
    await harness.setup(state);
    const P0 = harness.player('徐晃');

    await P0.expectRejected({
      skillId: '断粮',
      actionType: 'use',
      params: { cardId: 'c1', target: 1 },
    });
  });

  // ─── 9. 契约盲区回归:判定区已有转化兵粮寸断 → targetFilter 同源排除 ──
  it('契约盲区回归:目标判定区已有转化兵粮寸断 → 枚举目标排除它、validate 拒绝且审计为空', async () => {
    const kill = makeCard('c1', '杀', '♠', '7');
    const transformed = makeCard('t0', '杀', '♣', '5');
    const state: GameState = makeState({
      players: [
        makePlayer({ index: 0, name: '徐晃', hand: ['c1'], skills: ['断粮', '回合管理'] }),
        makePlayer({
          index: 1,
          name: '目标1',
          hand: ['d1'],
          skills: ['回合管理'],
          tags: [`${DUANLIANG_TRICK_TAG_PREFIX}t0`],
        }),
        makePlayer({ index: 2, name: '目标2', hand: ['d2', 'd3'], skills: ['回合管理'] }),
      ],
      cardMap: {
        c1: kill,
        t0: transformed,
        d1: makeCard('d1', '闪', '♥', '5'),
        d2: makeCard('d2', '闪', '♥', '6'),
        d3: makeCard('d3', '闪', '♥', '7'),
      },
      currentPlayerIndex: 0,
      phase: '出牌',
    });
    // 转化牌 cardMap 牌名仍是原牌「杀」,判定区快照 name='兵粮寸断';view 只投影 card id
    state.players[1].pendingTricks = [{ name: '兵粮寸断', source: 0, card: transformed }];
    await harness.setup(state);

    resetBotActionCache();
    const skillActions = await botSkillActions(harness.state, 0);
    const view = buildView(harness.state, 0);
    expect(view.players[1].pendingTricks).toEqual(['t0']);
    expect(view.cardMap['t0']?.name).toBe('杀');
    expect(
      hasDuanliangInJudge([{ id: 't0', name: view.cardMap['t0']?.name }], view.players[1].tags),
    ).toBe(true);

    const actions = enumerateBotActions(view, 0, skillActions);
    const duanliang = actions.filter((a) => a.message.skillId === '断粮');
    expect(duanliang).toHaveLength(1);
    expect(duanliang[0].validTargets).toEqual([2]);
    expect(auditActionEnumeration(harness.state, 0, skillActions)).toEqual([]);

    expect(
      validateClientMessage(harness.state, {
        skillId: '断粮',
        actionType: 'use',
        ownerId: 0,
        params: { cardId: 'c1', target: 1 },
        baseSeq: harness.state.seq,
      })?.reason,
    ).toBe('目标判定区已有兵粮寸断');

    // 枚举出的动作可直接提交并被引擎接受(端到端:放置 + 目标 tag 投影)
    const P0 = harness.player('徐晃');
    await P0.triggerAction(
      duanliang[0].message.skillId,
      duanliang[0].message.actionType,
      duanliang[0].message.params,
    );
    expect(harness.state.players[2].pendingTricks.map((t) => t.name)).toEqual(['兵粮寸断']);
    expect(harness.state.players[2].tags).toContain(`${DUANLIANG_TRICK_TAG_PREFIX}c1`);
  });

  // ─── 10. 契约盲区回归:全部目标被兵粮占据 → 断粮不枚举动作 ──────────
  it('契约盲区回归:全部目标判定区已有兵粮寸断 → 不枚举断粮动作、审计为空', async () => {
    const kill = makeCard('c1', '杀', '♠', '7');
    const native = makeCard('t1', '兵粮寸断', '♣', 'A', '锦囊牌');
    const transformed = makeCard('t0', '杀', '♣', '5');
    const state: GameState = makeState({
      players: [
        makePlayer({ index: 0, name: '徐晃', hand: ['c1'], skills: ['断粮', '回合管理'] }),
        makePlayer({ index: 1, name: '目标1', hand: ['d1'], skills: ['回合管理'] }),
        makePlayer({
          index: 2,
          name: '目标2',
          hand: ['d2', 'd3'],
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
    state.players[2].pendingTricks = [{ name: '兵粮寸断', source: 0, card: transformed }];
    await harness.setup(state);

    resetBotActionCache();
    const skillActions = await botSkillActions(harness.state, 0);
    const view = buildView(harness.state, 0);
    expect(
      hasDuanliangInJudge([{ id: 't1', name: view.cardMap['t1']?.name }], view.players[1].tags),
    ).toBe(true);
    expect(
      hasDuanliangInJudge([{ id: 't0', name: view.cardMap['t0']?.name }], view.players[2].tags),
    ).toBe(true);
    const actions = enumerateBotActions(view, 0, skillActions);
    expect(actions.some((a) => a.message.skillId === '断粮')).toBe(false);
    expect(auditActionEnumeration(harness.state, 0, skillActions)).toEqual([]);
  });
});

// 结姻(孙尚香·主动技)测试:
//   出牌阶段限一次,你可以弃置两张手牌,令你与一名已受伤的男性角色各回复1点体力。
//
// 验证:
//   1. 正面:发动→弃两张手牌,孙尚香与目标(已受伤男性)各回复1点体力
//   2. 限一次:同回合第二次发动被拒绝
//   3. 目标为女性(已受伤)→ 拒绝
//   4. 目标未受伤(满血男性)→ 拒绝
//   5. 手牌不足两张 → 拒绝
//   6. 非自己回合 → 拒绝
//   7. allocation 格式(distribute/allocate UI 提交)同样生效
//   8. 弃牌张数不等于 2 → 拒绝
//   9. 孙尚香满血时发动 → 自身不额外回血,但目标仍回血
import { describe, it, expect, beforeEach } from 'vitest';
import { SkillTestHarness, makeCard, makePlayer, makeState } from '../engine-harness';
import '../../src/engine/atoms';
import { buildView } from '../../src/engine/index';
import { isJieyinTarget } from '../../src/engine/skills/结姻';
import { auditActionEnumeration } from '../../src/server/action-audit';
import { botSkillActions, enumerateBotActions, resetBotActionCache } from '../../src/server/bot';
import type { Card, GameState, TurnPhase } from '../../src/engine/types';

function buildState(opts: {
  p0Hand?: string[];
  p1Character?: string;
  p1Health?: number;
  p1MaxHealth?: number;
  p2Character?: string;
  p2Health?: number;
  p2MaxHealth?: number;
  extraCards?: Record<string, Card>;
  currentPlayer?: number;
  phase?: TurnPhase;
}): GameState {
  const state = makeState({
    players: [
      makePlayer({
        index: 0,
        name: '孙尚香',
        character: '孙尚香',
        health: 3,
        maxHealth: 3,
        hand: opts.p0Hand ?? ['h1', 'h2', 'h3'],
        skills: ['结姻'],
      }),
      makePlayer({
        index: 1,
        name: 'P1',
        character: opts.p1Character ?? '曹操',
        health: opts.p1Health ?? 3,
        maxHealth: opts.p1MaxHealth ?? 4,
      }),
      makePlayer({
        index: 2,
        name: 'P2',
        character: opts.p2Character ?? '甄姬',
        health: opts.p2Health ?? 2,
        maxHealth: opts.p2MaxHealth ?? 3,
      }),
    ],
    cardMap: {
      h1: makeCard('h1', '闪', '♦', '2'),
      h2: makeCard('h2', '杀', '♠', '3'),
      h3: makeCard('h3', '桃', '♥', '4'),
      ...(opts.extraCards ?? {}),
    },
    currentPlayerIndex: opts.currentPlayer ?? 0,
    phase: opts.phase ?? '出牌',
  });
  return state;
}

describe('结姻', () => {
  let harness: SkillTestHarness;
  beforeEach(() => {
    harness = new SkillTestHarness();
  });

  // ─── 1. 正面:发动 → 弃两张手牌,孙尚香与目标各回复1点体力 ─────
  it('发动(孙尚香受伤):弃 h1,h2 → P0 2→3 与 P1 3→4 各回 1 点,手牌减2', async () => {
    const state = buildState({});
    // buildState 中孙尚香 health=3/maxHealth=3 为满血;改为受伤
    state.players[0].health = 2;
    state.players[0].maxHealth = 3;
    await harness.setup(state);
    const P0 = harness.player('孙尚香');

    await P0.triggerAction('结姻', 'use', { cardIds: ['h1', 'h2'], target: 1 });

    // P0(孙尚香)回复 1 点:2→3
    expect(harness.state.players[0].health).toBe(3);
    // P1 回复 1 点:3→4
    expect(harness.state.players[1].health).toBe(4);
    // 孙尚香弃了两张手牌,剩余 h3
    expect(harness.state.players[0].hand).toEqual(['h3']);
    // 弃牌堆有 h1, h2
    expect(harness.state.zones.discardPile).toContain('h1');
    expect(harness.state.zones.discardPile).toContain('h2');
    // 限一次标记
    expect(harness.state.players[0].vars['结姻/usedThisTurn']).toBe(true);
  });

  // ─── 2. 限一次:同回合第二次被拒绝 ────────────────────────
  it('限一次:已用过 → 第二次被拒绝', async () => {
    const state = buildState({ p0Hand: ['h1', 'h2', 'h3', 'h4', 'h5'] });
    state.cardMap['h4'] = makeCard('h4', '闪', '♦', '5');
    state.cardMap['h5'] = makeCard('h5', '杀', '♠', '6');
    await harness.setup(state);
    const P0 = harness.player('孙尚香');

    await P0.triggerAction('结姻', 'use', { cardIds: ['h1', 'h2'], target: 1 });
    expect(harness.state.players[1].health).toBe(4);

    // 第二次目标为 P2(甄姬·女性,本就非法),但 usedThisTurn 校验在前,先拒绝
    await P0.expectRejected({
      skillId: '结姻',
      actionType: 'use',
      params: { cardIds: ['h3', 'h4'], target: 2 },
    });
  });

  // ─── 3. 目标为女性(已受伤)→ 拒绝 ────────────────────────
  it('目标为女性(甄姬·已受伤)→ 拒绝', async () => {
    const state = buildState({});
    await harness.setup(state);
    const P0 = harness.player('孙尚香');

    await P0.expectRejected({
      skillId: '结姻',
      actionType: 'use',
      params: { cardIds: ['h1', 'h2'], target: 2 },
    });
    // 状态不变
    expect(harness.state.players[2].health).toBe(2);
    expect(harness.state.players[0].hand.length).toBe(3);
  });

  // ─── 4. 目标未受伤(满血男性)→ 拒绝 ──────────────────────
  it('目标未受伤(曹操满血)→ 拒绝', async () => {
    const state = buildState({ p1Health: 4, p1MaxHealth: 4 });
    await harness.setup(state);
    const P0 = harness.player('孙尚香');

    await P0.expectRejected({
      skillId: '结姻',
      actionType: 'use',
      params: { cardIds: ['h1', 'h2'], target: 1 },
    });
  });

  // ─── 5. 手牌不足两张 → 拒绝 ──────────────────────────────
  it('手牌仅1张 → 拒绝', async () => {
    const state = buildState({ p0Hand: ['h1'] });
    await harness.setup(state);
    const P0 = harness.player('孙尚香');

    await P0.expectRejected({
      skillId: '结姻',
      actionType: 'use',
      params: { cardIds: ['h1'], target: 1 },
    });
  });

  // ─── 6. 非自己回合 → 拒绝 ────────────────────────────────
  it('非自己回合 → 拒绝', async () => {
    const state = buildState({ currentPlayer: 1 });
    await harness.setup(state);
    const P0 = harness.player('孙尚香');

    await P0.expectRejected({
      skillId: '结姻',
      actionType: 'use',
      params: { cardIds: ['h1', 'h2'], target: 1 },
    });
  });

  // ─── 7. allocation 格式(distribute/allocate UI)同样生效 ─
  it('allocation 格式提交:同样弃两张+双方各回 1 点', async () => {
    const state = buildState({});
    // 令孙尚香受伤以验证自身回血
    state.players[0].health = 1;
    state.players[0].maxHealth = 3;
    await harness.setup(state);
    const P0 = harness.player('孙尚香');

    await P0.triggerAction('结姻', 'use', {
      allocation: [{ target: 1, cardIds: ['h1', 'h2'] }],
    });

    // 双方各回 1 点
    expect(harness.state.players[0].health).toBe(2);
    expect(harness.state.players[1].health).toBe(4);
    expect(harness.state.players[0].hand).toEqual(['h3']);
  });

  // ─── 8. 弃牌张数不等于2 → 拒绝 ──────────────────────────
  it('弃3张手牌 → 拒绝(必须恰好两张)', async () => {
    const state = buildState({ p0Hand: ['h1', 'h2', 'h3'] });
    await harness.setup(state);
    const P0 = harness.player('孙尚香');

    await P0.expectRejected({
      skillId: '结姻',
      actionType: 'use',
      params: { cardIds: ['h1', 'h2', 'h3'], target: 1 },
    });
  });

  // ─── 9. 孙尚香满血时发动 → 自身不额外回血(不超过上限),目标仍回血
  it('孙尚香满血:发动 → 自身保持满血,P1 仍回 1 点', async () => {
    const state = buildState({});
    // buildState 默认孙尚香 health=3/maxHealth=3,即满血
    await harness.setup(state);
    const P0 = harness.player('孙尚香');

    await P0.triggerAction('结姻', 'use', { cardIds: ['h1', 'h2'], target: 1 });

    // 孙尚香满血不超出上限
    expect(harness.state.players[0].health).toBe(3);
    // P1 仍正常回血
    expect(harness.state.players[1].health).toBe(4);
  });

  // ─── 10. 契约盲区回归:手牌不足两张不枚举 action ──────────

  it('契约盲区回归:手牌不足两张 → activeWhen 关、不枚举结姻、审计为空', async () => {
    const state = buildState({ p0Hand: ['h1'] });
    state.players[0].skills.push('回合管理');
    await harness.setup(state);

    resetBotActionCache();
    const skillActions = await botSkillActions(harness.state, 0);
    const def = skillActions.find((a) => a.skillId === '结姻' && a.actionType === 'use');
    expect(def).toBeDefined();

    const view = buildView(harness.state, 0);
    expect(def?.activeWhen?.({ view, perspectiveIdx: 0 })).toBe(false);
    const actions = enumerateBotActions(view, 0, skillActions);
    expect(actions.some((a) => a.message.skillId === '结姻')).toBe(false);
    expect(auditActionEnumeration(harness.state, 0, skillActions)).toEqual([]);
  });

  // ─── 11. 契约盲区回归:targetFilter 同源过滤非法目标 + 枚举可直接提交 ──

  it('契约盲区回归:目标经同源谓词过滤(仅已受伤男性),枚举动作被引擎接受且审计为空', async () => {
    const state: GameState = makeState({
      players: [
        makePlayer({
          index: 0,
          name: '孙尚香',
          character: '孙尚香',
          health: 2,
          maxHealth: 3,
          hand: ['h1', 'h2'],
          skills: ['结姻', '回合管理'],
        }),
        // P1 曹操:已受伤男性 → 合法
        makePlayer({ index: 1, name: 'P1', character: '曹操', health: 3, maxHealth: 4 }),
        // P2 甄姬:已受伤女性 → 非法
        makePlayer({ index: 2, name: 'P2', character: '甄姬', health: 2, maxHealth: 3 }),
        // P3 刘备:满血男性 → 非法
        makePlayer({ index: 3, name: 'P3', character: '刘备', health: 4, maxHealth: 4 }),
      ],
      cardMap: {
        h1: makeCard('h1', '闪', '♦', '2'),
        h2: makeCard('h2', '杀', '♠', '3'),
      },
      currentPlayerIndex: 0,
      phase: '出牌',
    });
    await harness.setup(state);

    resetBotActionCache();
    const skillActions = await botSkillActions(harness.state, 0);
    const def = skillActions.find((a) => a.skillId === '结姻' && a.actionType === 'use');
    expect(def).toBeDefined();

    const view = buildView(harness.state, 0);
    // 同源纯谓词与 view 投影一致
    expect(view.players.map((p) => isJieyinTarget(p))).toEqual([false, true, false, false]);
    expect(def?.activeWhen?.({ view, perspectiveIdx: 0 })).toBe(true);

    const actions = enumerateBotActions(view, 0, skillActions);
    const jieyin = actions.filter((a) => a.message.skillId === '结姻');
    expect(jieyin).toHaveLength(1);
    // 只枚举出 P1(曹操)作为合法目标
    expect(jieyin[0].validTargets).toEqual([1]);
    expect(jieyin[0].message.params).toEqual({
      allocation: [{ target: 1, cardIds: ['h1', 'h2'] }],
    });
    expect(auditActionEnumeration(harness.state, 0, skillActions)).toEqual([]);

    // 枚举出的动作可直接提交并被引擎接受(端到端)
    const P0 = harness.player('孙尚香');
    await P0.triggerAction(jieyin[0].message.skillId, jieyin[0].message.actionType, jieyin[0].message.params);
    expect(harness.state.players[0].health).toBe(3);
    expect(harness.state.players[1].health).toBe(4);
    expect(harness.state.players[0].hand).toEqual([]);
  });
});

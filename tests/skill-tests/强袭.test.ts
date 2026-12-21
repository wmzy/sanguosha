// 强袭(典韦·主动技)测试
//   出牌阶段限两次:失去1点体力或弃一张武器牌,
//   对一名本回合内未以此法指定过的其他角色造成1点伤害。
import { describe, it, expect, beforeEach } from 'vitest';
import { SkillTestHarness, makeCard, playerMaker, makeState } from '../engine-harness';
import '../../src/engine/atoms';
import { suitColor } from '../../src/engine/types';
import type { Card, GameState } from '../../src/engine/types';
import { enumerateAvailableActions } from '../../src/gameview/availableActions';
import {
  registerSkillActions,
  clearRegistry,
  getActionsForPlayer,
} from '../../src/client/skillActionRegistry';
import { buildView, dispatch } from '../../src/engine/index';
import { auditActionEnumeration } from '../../src/server/action-audit';
import { botSkillActions, enumerateBotActions, resetBotActionCache } from '../../src/server/bot';

function makeWeapon(
  id: string,
  name: string,
  suit: '♠' | '♥' | '♣' | '♦',
  range: number,
  rank = 'A',
): Card {
  return { id, name, suit, color: suitColor(suit), rank, type: '装备牌', subtype: '武器', range };
}

const makePlayer = playerMaker({ character: '典韦' });

function buildCount(state: GameState, ownerId: number): number {
  const v = state.players[ownerId]?.vars['强袭/usedThisTurn'];
  return typeof v === 'number' ? v : 0;
}

function buildTargets(state: GameState, ownerId: number): number[] {
  const v = state.players[ownerId]?.vars['强袭/targets/usedThisTurn'];
  return Array.isArray(v) ? (v as number[]) : [];
}

describe('强袭', () => {
  let harness: SkillTestHarness;

  beforeEach(() => {
    harness = new SkillTestHarness();
  });

  // ─── 自减体力造成伤害 ────────────────────────
  it('cost=hp:自减 1 体力,对目标造成 1 点伤害', async () => {
    const state: GameState = makeState({
      players: [
        makePlayer({ index: 0, name: 'P0', skills: ['强袭'] }),
        makePlayer({ index: 1, name: 'P1', character: '曹操' }),
      ],
      cardMap: {},
      currentPlayerIndex: 0,
      phase: '出牌',
    });
    await harness.setup(state);
    const P0 = harness.player('P0');

    await P0.triggerAction('强袭', 'use', { cost: 'hp', target: 1 });

    expect(harness.state.players[0].health).toBe(3); // 自减 1
    expect(harness.state.players[1].health).toBe(3); // 受 1 伤
    expect(buildCount(harness.state, 0)).toBe(1);
    expect(buildTargets(harness.state, 0)).toEqual([1]);
  });

  // ─── 弃手牌武器造成伤害 ────────────────────────────
  it('cost=discard(手牌武器):弃武器,对目标造成 1 点伤害', async () => {
    const weapon = makeWeapon('w1', '青釭剑', '♠', 2);
    const state: GameState = makeState({
      players: [
        makePlayer({ index: 0, name: 'P0', hand: ['w1'], skills: ['强袭'] }),
        makePlayer({ index: 1, name: 'P1', character: '曹操' }),
      ],
      cardMap: { w1: weapon },
      currentPlayerIndex: 0,
      phase: '出牌',
    });
    await harness.setup(state);
    const P0 = harness.player('P0');

    await P0.triggerAction('强袭', 'use', { cost: 'discard', target: 1, cardId: 'w1' });

    expect(harness.state.players[0].health).toBe(4); // 未减体力
    expect(harness.state.players[1].health).toBe(3); // 受 1 伤
    expect(harness.state.players[0].hand).not.toContain('w1');
    expect(harness.state.zones.discardPile).toContain('w1');
    expect(buildCount(harness.state, 0)).toBe(1);
    expect(buildTargets(harness.state, 0)).toEqual([1]);
  });

  // ─── 弃装备区武器造成伤害 ────────────────────────────
  it('cost=discard(装备区武器):卸下并弃置,造成 1 点伤害', async () => {
    const weapon = makeWeapon('w1', '青釭剑', '♠', 2);
    const state: GameState = makeState({
      players: [
        makePlayer({ index: 0, name: 'P0', equipment: { 武器: 'w1' }, skills: ['强袭'] }),
        makePlayer({ index: 1, name: 'P1', character: '曹操' }),
      ],
      cardMap: { w1: weapon },
      currentPlayerIndex: 0,
      phase: '出牌',
    });
    await harness.setup(state);
    const P0 = harness.player('P0');

    // 装备区武器:卸下并弃置,造成 1 点伤害(官方无距离限制,无须校验攻击范围)
    await P0.triggerAction('强袭', 'use', { cost: 'discard', target: 1, cardId: 'w1' });

    expect(harness.state.players[0].health).toBe(4);
    expect(harness.state.players[1].health).toBe(3);
    expect(harness.state.players[0].equipment['武器']).toBeUndefined();
    expect(harness.state.zones.discardPile).toContain('w1');
  });

  // ─── 限两次:第二次对不同目标可执行,第三次被拒绝 ──────────────
  it('限两次:第二次对不同目标可执行,第三次被拒绝', async () => {
    const state: GameState = makeState({
      players: [
        makePlayer({ index: 0, name: 'P0', skills: ['强袭'] }),
        makePlayer({ index: 1, name: 'P1', character: '曹操' }),
        makePlayer({ index: 2, name: 'P2', character: '刘备' }),
        makePlayer({ index: 3, name: 'P3', character: '孙权' }),
      ],
      cardMap: {},
      currentPlayerIndex: 0,
      phase: '出牌',
    });
    await harness.setup(state);
    const P0 = harness.player('P0');

    // 第一次:P1
    await P0.triggerAction('强袭', 'use', { cost: 'hp', target: 1 });
    expect(harness.state.players[1].health).toBe(3);
    expect(buildCount(harness.state, 0)).toBe(1);
    expect(buildTargets(harness.state, 0)).toEqual([1]);

    // 第二次:P2(不同目标)— 应允许
    await P0.triggerAction('强袭', 'use', { cost: 'hp', target: 2 });
    expect(harness.state.players[2].health).toBe(3);
    expect(buildCount(harness.state, 0)).toBe(2);
    expect(buildTargets(harness.state, 0)).toEqual([1, 2]);

    // 第三次:已达上限 2 → 拒绝(即便有未指定目标 P3)
    await P0.expectRejected({
      skillId: '强袭',
      actionType: 'use',
      params: { cost: 'hp', target: 3 },
    });
    expect(buildCount(harness.state, 0)).toBe(2);
  });

  // ─── 目标去重:同一目标本回合第二次发动被拒绝 ──────────────
  it('目标去重:同一目标本回合第二次发动被拒绝', async () => {
    const state: GameState = makeState({
      players: [
        makePlayer({ index: 0, name: 'P0', skills: ['强袭'] }),
        makePlayer({ index: 1, name: 'P1', character: '曹操' }),
        makePlayer({ index: 2, name: 'P2', character: '刘备' }),
      ],
      cardMap: {},
      currentPlayerIndex: 0,
      phase: '出牌',
    });
    await harness.setup(state);
    const P0 = harness.player('P0');

    // 第一次:P1 — 允许
    await P0.triggerAction('强袭', 'use', { cost: 'hp', target: 1 });
    expect(harness.state.players[1].health).toBe(3);

    // 第二次:再次对 P1 — 应被拒绝(去重)
    await P0.expectRejected({
      skillId: '强袭',
      actionType: 'use',
      params: { cost: 'hp', target: 1 },
    });
    expect(harness.state.players[1].health).toBe(3); // 未再次受伤
    expect(buildCount(harness.state, 0)).toBe(1); // 计数未增加
    expect(buildTargets(harness.state, 0)).toEqual([1]);

    // 第三次:对 P2(不同目标)— 应允许(去重不影响其他目标)
    await P0.triggerAction('强袭', 'use', { cost: 'hp', target: 2 });
    expect(harness.state.players[2].health).toBe(3);
    expect(buildCount(harness.state, 0)).toBe(2);
  });

  // ─── 非出牌阶段/非自己回合 → 拒绝 ────────────────────
  it('非自己回合:拒绝', async () => {
    const state: GameState = makeState({
      players: [
        makePlayer({ index: 0, name: 'P0', skills: ['强袭'] }),
        makePlayer({ index: 1, name: 'P1', character: '曹操' }),
      ],
      cardMap: {},
      currentPlayerIndex: 1,
      // P1 回合
      phase: '出牌',
    });
    await harness.setup(state);
    const P0 = harness.player('P0');

    await P0.expectRejected({
      skillId: '强袭',
      actionType: 'use',
      params: { cost: 'hp', target: 1 },
    });
  });

  // ─── 非出牌阶段(自己回合)→ 拒绝 ────────────────────
  it('非出牌阶段:拒绝(即便自己回合)', async () => {
    const state: GameState = makeState({
      players: [
        makePlayer({ index: 0, name: 'P0', skills: ['强袭'] }),
        makePlayer({ index: 1, name: 'P1', character: '曹操' }),
      ],
      cardMap: {},
      currentPlayerIndex: 0,
      // 自己回合
      phase: '摸牌',
    });
    await harness.setup(state);
    const P0 = harness.player('P0');

    await P0.expectRejected({
      skillId: '强袭',
      actionType: 'use',
      params: { cost: 'hp', target: 1 },
    });
  });

  // ─── 以自己为目标 → 拒绝 ────────────────────
  it('以自己为目标:拒绝', async () => {
    const state: GameState = makeState({
      players: [
        makePlayer({ index: 0, name: 'P0', skills: ['强袭'] }),
        makePlayer({ index: 1, name: 'P1', character: '曹操' }),
      ],
      cardMap: {},
      currentPlayerIndex: 0,
      phase: '出牌',
    });
    await harness.setup(state);
    const P0 = harness.player('P0');

    await P0.expectRejected({
      skillId: '强袭',
      actionType: 'use',
      params: { cost: 'hp', target: 0 }, // 自己
    });
    expect(harness.state.players[0].health).toBe(4); // 未失体力
  });

  // ─── 官方无距离限制:远距离目标仍可指定 ────────────────
  it('官方无距离限制:徒手时目标距离 2 仍可指定', async () => {
    const state: GameState = makeState({
      players: [
        makePlayer({ index: 0, name: 'P0', skills: ['强袭'] }),
        makePlayer({ index: 1, name: 'P1', character: '曹操' }),
        makePlayer({ index: 2, name: 'P2', character: '刘备' }),
        makePlayer({ index: 3, name: 'P3', character: '孙权' }),
      ],
      cardMap: {},
      currentPlayerIndex: 0,
      phase: '出牌',
    });
    await harness.setup(state);
    const P0 = harness.player('P0');

    // 4 人环座:P0 与 P2 距离 2,徒手范围 1,但官方无距离限制 → 允许
    await P0.triggerAction('强袭', 'use', { cost: 'hp', target: 2 });
    expect(harness.state.players[0].health).toBe(3);
    expect(harness.state.players[2].health).toBe(3);
  });

  // ─── cost=discard 但非武器牌 → 拒绝 ────────────────────
  it('cost=discard 但 cardId 非武器:拒绝', async () => {
    const slash = makeCard('s1', '杀', '♠', '7');
    const state: GameState = makeState({
      players: [
        makePlayer({ index: 0, name: 'P0', hand: ['s1'], skills: ['强袭'] }),
        makePlayer({ index: 1, name: 'P1', character: '曹操' }),
      ],
      cardMap: { s1: slash },
      currentPlayerIndex: 0,
      phase: '出牌',
    });
    await harness.setup(state);
    const P0 = harness.player('P0');

    await P0.expectRejected({
      skillId: '强袭',
      actionType: 'use',
      params: { cost: 'discard', target: 1, cardId: 's1' },
    });
  });

  // ─── 失去体力致死:典韦 1 血发动 → 失血濒死(无桃)→ 死亡 → 不造成伤害 ──
  // 官方 FAQ:失去体力致死则不再造成伤害(apply 早退,与奋激/武烈 失血致死一致)
  it('cost=hp 典韦 1 血发动 → 失血濒死(无桃)→ 死亡 → 目标不受伤害', async () => {
    const state: GameState = makeState({
      players: [
        makePlayer({ index: 0, name: 'P0', skills: ['强袭'], health: 1, maxHealth: 4 }),
        makePlayer({ index: 1, name: 'P1', character: '曹操' }),
      ],
      cardMap: {},
      currentPlayerIndex: 0,
      phase: '出牌',
    });
    await harness.setup(state);
    const P0 = harness.player('P0');

    await P0.triggerAction('强袭', 'use', { cost: 'hp', target: 1 });

    // 典韦失 1 体力 → 0 → 濒死 → 求桃;两人都无桃 → pass 掉所有求桃
    while (harness.state.pendingSlots.size > 0) {
      const slot = [...harness.state.pendingSlots.values()][0];
      const target = (slot.atom as { target?: number }).target ?? 0;
      await harness.player(target).pass();
      await harness.waitForStable();
    }

    // 典韦死亡 → 不再造成伤害(目标体力不变)
    expect(harness.state.players[0].alive).toBe(false);
    expect(harness.state.players[1].health).toBe(4);
  });

  // ─── 客户端契约:声明层(paramVariants)与引擎 validate 必须同源 ────
  // 标版 cost 是 'hp'|'discard'(与 强袭.ts 的 paramVariants 对齐):枚举出的每个
  // 代价变体(含弃武器分支自带的 cardId)原样提交都必须被引擎接受,否则该分支
  // 在浏览器/无头客户端整类不可用(界强袭 曾因 paramVariants 与 validate 漂移翻车)。
  describe('客户端声明(paramVariants)必须被引擎接受', () => {
    async function variantActions() {
      clearRegistry();
      const state: GameState = makeState({
        players: [
          makePlayer({ index: 0, name: 'P0', hand: ['w1'], skills: ['强袭'] }),
          makePlayer({ index: 1, name: 'P1', character: '曹操' }),
          makePlayer({ index: 2, name: 'P2', character: '刘备' }),
        ],
        cardMap: { w1: makeWeapon('w1', '青釭剑', '♠', 2) },
        currentPlayerIndex: 0,
        phase: '出牌',
      });
      state.zones = { deck: [], discardPile: [], processing: [] };
      await harness.setup(state);
      clearRegistry();
      await registerSkillActions(0, state.players[0].skills);
      const view = buildView(state, 0);
      return { state, view };
    }

    it('枚举出的每个代价变体原样提交都被接受', async () => {
      const { view } = await variantActions();
      const actions = enumerateAvailableActions(view, 0, getActionsForPlayer(0)).filter(
        (a) => a.message.skillId === '强袭',
      );
      expect(actions.length).toBeGreaterThan(0);
      const costs = actions.map((a) => a.message.params.cost);
      expect(costs).toContain('hp');
      expect(costs).toContain('discard');

      for (const a of actions) {
        // 每个变体在全新 state 上提交(强袭每回合限两次 + 目标去重)
        const { state } = await variantActions();
        const params = { ...a.message.params } as Record<string, unknown>;
        if (params.cost === 'discard')
          expect(typeof params.cardId, '枚举出的弃武器变体必须自带 cardId').toBe('string');
        const target = a.validTargets[0] ?? 1;
        const res = await dispatch(state, {
          ...a.message,
          params: { ...params, target, targets: [target] },
          ownerId: 0,
          baseSeq: state.seq,
        });
        expect(
          res.accepted,
          `客户端声明的变体 ${JSON.stringify(a.message.params)} 必须被引擎接受`,
        ).toBe(true);
      }
    });
  });

  // ─── 枚举契约回归:已死亡座次(残留出牌窗口)不得枚举出强袭 ─────────────────
  //    引擎 validate 首条即 engineCanPlayNowReason 的「你已死亡」;旧 activeWhen 只看
  //    defaultPlayActive(不查存活),死座次残留出牌窗口时枚举出 强袭:use 被拒。
  it('枚举契约(回归):已死亡座次(当前回合残留出牌窗口)不枚举强袭,审计为空', async () => {
    const deadState: GameState = makeState({
      players: [
        makePlayer({
          index: 0,
          name: 'P0',
          skills: ['强袭', '回合管理'],
          health: 0,
          maxHealth: 4,
          alive: false,
        }),
        makePlayer({ index: 1, name: 'P1', character: '曹操' }),
        makePlayer({ index: 2, name: 'P2', character: '刘备' }),
      ],
      cardMap: {},
      currentPlayerIndex: 0,
      phase: '出牌',
    });
    await harness.setup(deadState);
    resetBotActionCache();
    const deadActions = await botSkillActions(harness.state, 0);
    const deadView = buildView(harness.state, 0);
    expect(
      enumerateBotActions(deadView, 0, deadActions).filter((a) => a.message.skillId === '强袭'),
    ).toEqual([]);
    expect(auditActionEnumeration(harness.state, 0, deadActions)).toEqual([]);

    // 正面对照:存活且出牌阶段 → 强袭照常枚举且审计为空
    const liveHarness = new SkillTestHarness();
    const liveState: GameState = makeState({
      players: [
        makePlayer({ index: 0, name: 'P0', skills: ['强袭', '回合管理'] }),
        makePlayer({ index: 1, name: 'P1', character: '曹操' }),
        makePlayer({ index: 2, name: 'P2', character: '刘备' }),
      ],
      cardMap: {},
      currentPlayerIndex: 0,
      phase: '出牌',
    });
    await liveHarness.setup(liveState);
    resetBotActionCache();
    const liveActions = await botSkillActions(liveHarness.state, 0);
    const liveView = buildView(liveHarness.state, 0);
    const listed = enumerateBotActions(liveView, 0, liveActions).filter(
      (a) => a.message.skillId === '强袭',
    );
    expect(listed.length).toBeGreaterThan(0);
    expect(auditActionEnumeration(liveHarness.state, 0, liveActions)).toEqual([]);
  });
});

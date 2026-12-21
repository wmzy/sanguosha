// tests/skill-tests/界国色.test.ts
// 界国色(界大乔·主动技):出牌阶段限一次，你可以选择一项，然后摸一张牌：
//   1.将一张方片牌当【乐不思蜀】使用；2.弃置一张方片牌和场上一张【乐不思蜀】。
//
// 官方来源:三国杀 OL 界限突破 hero/309。
//
// 验证:
//   1. 选项①:方片手牌当乐使用 → 放置乐 + 摸1张
//   2. 选项①:装备区方片牌当乐使用 → 卸下转化 + 放置乐 + 摸1张
//   3. 选项②:弃方片 + 弃场上乐 → 移除乐 + 摸1张
//   4. 限一次:同一回合第二次使用 → use 被拒
//   5. 负面 use:非自己回合 → use 被拒
//   6. 负面 use:无方片牌 → use validate 被拒
//   7. 负面 respond:选项①选非方片牌 → respond 被拒(选牌阶段校验,pending 仍在)
//   8. availableActions:声明 use action
import { describe, it, expect, beforeEach } from 'vitest';
import {
  SkillTestHarness,
  waitForStable,
  makeCard,
  playerMakerStrict,
  makeState,
} from '../engine-harness';
import '../../src/engine/atoms';
import { buildView, validateClientMessage } from '../../src/engine/index';
import { hasLebusiInJudge, LEBUSI_TRICK_TAG_PREFIX } from '../../src/engine/skills/国色';
import { auditActionEnumeration } from '../../src/server/action-audit';
import {
  botSkillActions,
  enumerateBotActions,
  resetBotActionCache,
} from '../../src/server/bot';
import type { Card, GameState } from '../../src/engine/types';

const makePlayer = playerMakerStrict({ character: '界大乔', health: 3, maxHealth: 3 });

describe('界国色', () => {
  let harness: SkillTestHarness;

  beforeEach(() => {
    harness = new SkillTestHarness();
  });

  // ─── 1. 选项①:方片手牌当乐使用 + 摸1张 ───────────────────────
  it('选项①:方片手牌当乐使用 → 放置乐不思蜀 + 摸1张', async () => {
    const diamond = makeCard('c1', '杀', '♦', '7');
    const drawCard = makeCard('d1', '闪', '♥', '5');
    const state: GameState = makeState({
      players: [
        makePlayer({ index: 0, name: '界大乔', hand: ['c1'], skills: ['界国色'] }),
        makePlayer({ index: 1, name: '目标', skills: ['回合管理'] }),
      ],
      cardMap: { c1: diamond, d1: drawCard },
      currentPlayerIndex: 0,
      phase: '出牌',
    });
    state.zones = { deck: ['d1'], discardPile: [], processing: [] };
    await harness.setup(state);
    const P0 = harness.player('界大乔');

    await P0.triggerAction('界国色', 'use');
    await waitForStable(harness.state);

    // 询问选项:确认=①使用
    P0.expectPending('请求回应');
    await P0.respond('界国色', { choice: true });

    // 选方片牌 + 目标
    P0.expectPending('请求回应');
    await P0.respond('界国色', { cardId: 'c1', target: 1 });

    await waitForStable(harness.state);

    // 目标判定区放入乐不思蜀
    expect(harness.state.players[1].pendingTricks.length).toBe(1);
    expect(harness.state.players[1].pendingTricks[0].name).toBe('乐不思蜀');
    expect(harness.state.players[1].pendingTricks[0].source).toBe(0);
    // 原方片牌进弃牌堆
    expect(harness.state.zones.discardPile).toContain('c1');
    expect(harness.state.players[0].hand).not.toContain('c1');
    // 摸1张:d1 入手
    expect(harness.state.players[0].hand).toContain('d1');
  });

  // ─── 2. 选项①:装备区方片牌当乐使用 ───────────────────────────
  it('选项①:装备区方片牌当乐 → 卸下转化 + 放置乐 + 摸1张', async () => {
    const weapon: Card = {
      id: 'e1',
      name: '丈八蛇矛',
      suit: '♦',
      color: '红',
      rank: 'Q',
      type: '装备牌',
      subtype: '武器',
      range: 3,
    };
    const drawCard = makeCard('d1', '闪', '♥', '5');
    const state: GameState = makeState({
      players: [
        makePlayer({
          index: 0,
          name: '界大乔',
          hand: [],
          equipment: { 武器: 'e1' },
          skills: ['界国色'],
        }),
        makePlayer({ index: 1, name: '目标', skills: ['回合管理'] }),
      ],
      cardMap: { e1: weapon, d1: drawCard },
      currentPlayerIndex: 0,
      phase: '出牌',
    });
    state.zones = { deck: ['d1'], discardPile: [], processing: [] };
    await harness.setup(state);
    const P0 = harness.player('界大乔');

    await P0.triggerAction('界国色', 'use');
    await waitForStable(harness.state);

    P0.expectPending('请求回应');
    await P0.respond('界国色', { choice: true }); // 选项①

    P0.expectPending('请求回应');
    await P0.respond('界国色', { cardId: 'e1', target: 1 });

    await waitForStable(harness.state);

    expect(harness.state.players[1].pendingTricks[0].name).toBe('乐不思蜀');
    expect(harness.state.players[0].equipment['武器']).toBeUndefined();
    expect(harness.state.zones.discardPile).toContain('e1');
    // 摸1张
    expect(harness.state.players[0].hand).toContain('d1');
  });

  // ─── 3. 选项②:弃方片 + 弃场上乐 + 摸1张 ──────────────────────
  it('选项②:弃方片手牌 + 弃场上乐 → 移除乐 + 摸1张', async () => {
    const diamond = makeCard('c1', '杀', '♦', '7');
    const drawCard = makeCard('d1', '闪', '♥', '5');
    const leCard = makeCard('le1', '乐不思蜀', '♠', '6', '锦囊牌');
    const state: GameState = makeState({
      players: [
        makePlayer({ index: 0, name: '界大乔', hand: ['c1'], skills: ['界国色'] }),
        makePlayer({
          index: 1,
          name: '目标',
          skills: ['回合管理'],
          pendingTricks: [{ name: '乐不思蜀', source: 0, card: leCard }],
        }),
      ],
      cardMap: { c1: diamond, d1: drawCard, le1: leCard },
      currentPlayerIndex: 0,
      phase: '出牌',
    });
    state.zones = { deck: ['d1'], discardPile: [], processing: [] };
    await harness.setup(state);
    const P0 = harness.player('界大乔');

    await P0.triggerAction('界国色', 'use');
    await waitForStable(harness.state);

    // 询问选项:取消=②移除
    P0.expectPending('请求回应');
    await P0.respond('界国色', { choice: false });

    // 选方片牌弃置
    P0.expectPending('请求回应');
    await P0.respond('界国色', { cardId: 'c1' });

    // 选场上乐所在玩家
    P0.expectPending('请求回应');
    await P0.respond('界国色', { target: 1 });

    await waitForStable(harness.state);

    // 方片牌被弃
    expect(harness.state.zones.discardPile).toContain('c1');
    expect(harness.state.players[0].hand).not.toContain('c1');
    // 乐不思蜀被移除
    expect(harness.state.players[1].pendingTricks.length).toBe(0);
    // 摸1张
    expect(harness.state.players[0].hand).toContain('d1');
  });

  // ─── 4. 限一次:同一回合第二次使用被拒 ─────────────────────────
  it('限一次:使用过一次后,同回合第二次被拒绝', async () => {
    const diamond = makeCard('c1', '杀', '♦', '7');
    const diamond2 = makeCard('c2', '杀', '♦', '8');
    const drawCard = makeCard('d1', '闪', '♥', '5');
    const state: GameState = makeState({
      players: [
        makePlayer({
          index: 0,
          name: '界大乔',
          hand: ['c1', 'c2'],
          skills: ['界国色'],
        }),
        makePlayer({ index: 1, name: '目标', skills: ['回合管理'] }),
      ],
      cardMap: { c1: diamond, c2: diamond2, d1: drawCard },
      currentPlayerIndex: 0,
      phase: '出牌',
    });
    state.zones = { deck: ['d1'], discardPile: [], processing: [] };
    await harness.setup(state);
    const P0 = harness.player('界大乔');

    // 第一次使用
    await P0.triggerAction('界国色', 'use');
    await waitForStable(harness.state);
    P0.expectPending('请求回应');
    await P0.respond('界国色', { choice: true }); // 选项①
    P0.expectPending('请求回应');
    await P0.respond('界国色', { cardId: 'c1', target: 1 });
    await waitForStable(harness.state);

    // 第二次使用 → 被拒绝(限一次)
    await P0.expectRejected({
      skillId: '界国色',
      actionType: 'use',
      params: {},
    });
  });

  // ─── 5. 负面:非自己回合 → 拒绝 ───────────────────────────────
  it('非自己回合 → use 被拒绝', async () => {
    const diamond = makeCard('c1', '杀', '♦', '7');
    const state: GameState = makeState({
      players: [
        makePlayer({ index: 0, name: '界大乔', hand: ['c1'], skills: ['界国色'] }),
        makePlayer({ index: 1, name: '目标', hand: ['d1'], skills: ['回合管理'] }),
      ],
      cardMap: { c1: diamond, d1: makeCard('d1', '闪', '♥', '5') },
      currentPlayerIndex: 1,
      // 目标的回合
      phase: '出牌',
    });
    await harness.setup(state);
    const P0 = harness.player('界大乔');

    await P0.expectRejected({
      skillId: '界国色',
      actionType: 'use',
      params: {},
    });
  });

  // ─── 6. 负面:无方片牌 → use 被拒绝 ───────────────────────────
  it('无方片牌 → use 被拒绝', async () => {
    const heart = makeCard('c1', '杀', '♥', '7');
    const state: GameState = makeState({
      players: [
        makePlayer({ index: 0, name: '界大乔', hand: ['c1'], skills: ['界国色'] }),
        makePlayer({ index: 1, name: '目标', skills: ['回合管理'] }),
      ],
      cardMap: { c1: heart },
      currentPlayerIndex: 0,
      phase: '出牌',
    });
    await harness.setup(state);
    const P0 = harness.player('界大乔');

    await P0.expectRejected({
      skillId: '界国色',
      actionType: 'use',
      params: {},
    });
    expect(harness.state.players[0].hand).toContain('c1');
  });

  // ─── 7. 负面 respond:选项①选非方片牌 → respond 被拒(选牌阶段校验,pending 仍在)
  //    选项①进入 USE_RT 选牌询问后,选非方片牌应被 respond validate 拒绝,
  //    且 pending 不被消耗(与火攻/界天香等 respond 校验惯例一致)。
  it('选项① respond:选非方片牌 → respond 被拒,选牌 pending 仍在', async () => {
    const diamond = makeCard('c1', '杀', '♦', '7');
    const heart = makeCard('c2', '杀', '♥', '3');
    const state: GameState = makeState({
      players: [
        makePlayer({ index: 0, name: '界大乔', hand: ['c1', 'c2'], skills: ['界国色'] }),
        makePlayer({ index: 1, name: '目标', skills: ['回合管理'] }),
      ],
      cardMap: { c1: diamond, c2: heart },
      currentPlayerIndex: 0,
      phase: '出牌',
    });
    await harness.setup(state);
    const P0 = harness.player('界大乔');

    await P0.triggerAction('界国色', 'use');
    await waitForStable(harness.state);
    P0.expectPending('请求回应');
    await P0.respond('界国色', { choice: true }); // 选项①

    // 进入选牌 + 目标询问(USE_RT)
    P0.expectPending('请求回应');

    // 选非方片牌(♥)→ respond validate 拒绝;选牌 pending 不被消耗
    await P0.expectRejected({
      skillId: '界国色',
      actionType: 'respond',
      params: { cardId: 'c2', target: 1 },
    });
    P0.expectPending('请求回应');
  });

  // ─── 8. availableActions:声明 use action ────────────────────
  it('availableActions:声明 use action', async () => {
    const diamond = makeCard('c1', '杀', '♦', '7');
    const heart = makeCard('c2', '杀', '♥', '3');
    const state: GameState = makeState({
      players: [
        makePlayer({ index: 0, name: '界大乔', hand: ['c1', 'c2'], skills: ['界国色'] }),
        makePlayer({ index: 1, name: '目标', skills: ['回合管理'] }),
      ],
      cardMap: { c1: diamond, c2: heart },
      currentPlayerIndex: 0,
      phase: '出牌',
    });
    await harness.setup(state);
    const P0 = harness.player('界大乔');

    const actions = P0.availableActions();
    const guose = actions.find((a) => a.skillId === '界国色' && a.actionType === 'use');
    expect(guose).toBeDefined();
    expect(guose!.label).toBe('界国色');
  });

  // ─── 9. 回归:选项①目标判定区已有乐不思蜀(原生/转化)→ 不枚举、validate 拒绝、
  //     audit 为空;空闲目标可枚举并端到端放置 ───────────────────
  it('选项①:目标判定区已有乐不思蜀(原生/转化)→ 不枚举、validate 拒绝、audit 为空;空闲目标可枚举并端到端放置', async () => {
    const c1 = makeCard('c1', '杀', '♦', '7');
    const le1 = makeCard('le1', '乐不思蜀', '♠', '6', '锦囊牌');
    const t0 = makeCard('t0', '杀', '♥', '9');
    const drawCard = makeCard('d1', '闪', '♥', '5');
    const state: GameState = makeState({
      players: [
        makePlayer({
          index: 0,
          name: '界大乔',
          hand: ['c1'],
          skills: ['界国色', '回合管理'],
        }),
        makePlayer({
          index: 1,
          name: '原生乐',
          skills: ['回合管理'],
          pendingTricks: [{ name: '乐不思蜀', source: 0, card: le1 }],
        }),
        makePlayer({
          index: 2,
          name: '转化乐',
          skills: ['回合管理'],
          pendingTricks: [{ name: '乐不思蜀', source: 0, card: t0 }],
          tags: [`${LEBUSI_TRICK_TAG_PREFIX}t0`],
        }),
        makePlayer({ index: 3, name: '空闲', skills: ['回合管理'] }),
      ],
      cardMap: { c1, le1, t0, d1: drawCard },
      currentPlayerIndex: 0,
      phase: '出牌',
    });
    state.zones = { deck: ['d1'], discardPile: [], processing: [] };
    await harness.setup(state);
    const P0 = harness.player('界大乔');

    await P0.triggerAction('界国色', 'use');
    await waitForStable(harness.state);
    P0.expectPending('请求回应');
    await P0.respond('界国色', { choice: true }); // 选项①
    P0.expectPending('请求回应');

    // 进入选牌+目标询问(USE_RT):审计枚举
    resetBotActionCache();
    const skillActions = await botSkillActions(harness.state, 0);
    const view = buildView(harness.state, 0);
    expect(view.players[1].pendingTricks ?? []).toEqual(['le1']);
    expect(view.players[2].pendingTricks ?? []).toEqual(['t0']);
    expect(view.cardMap['t0']?.name).toBe('杀');
    if (view.pending?.prompt.type === 'useCardAndTarget') {
      // 可序列化投影:过 SSE JSON 后浏览器仍能按 candidates 过滤目标
      expect(view.pending.prompt.targetFilter.candidates).toEqual([3]);
    }
    const actions = enumerateBotActions(view, 0, skillActions);
    const respondActions = actions.filter(
      (a) => a.message.skillId === '界国色' && a.message.actionType === 'respond',
    );
    expect(respondActions.length).toBeGreaterThan(0);
    // 原生乐(P1)与转化乐(P2)都被排除,只枚举空闲 P3
    for (const action of respondActions) {
      expect(action.validTargets).toEqual([3]);
      expect(action.message.params).toEqual({ cardId: 'c1', targets: [3] });
    }
    expect(auditActionEnumeration(harness.state, 0, skillActions)).toEqual([]);

    // validate:原生/转化两种已有乐不思蜀都拒绝(选牌合法仍拒目标)
    for (const target of [1, 2]) {
      const rejected = validateClientMessage(harness.state, {
        skillId: '界国色',
        actionType: 'respond',
        ownerId: 0,
        params: { cardId: 'c1', target },
        baseSeq: harness.state.seq,
      });
      expect(rejected?.reason).toBe('目标判定区已有乐不思蜀');
    }

    // 枚举出的动作直接提交 → 放置到空闲 P3 + 摸1张
    const action = respondActions[0];
    expect(validateClientMessage(harness.state, action.message)).toBeNull();
    await P0.triggerAction(
      action.message.skillId,
      action.message.actionType,
      action.message.params,
    );
    await waitForStable(harness.state);
    expect(harness.state.players[3].pendingTricks.map((t) => t.name)).toEqual(['乐不思蜀']);
    expect(harness.state.players[3].pendingTricks[0].card.id).toBe('c1');
    expect(harness.state.players[3].tags).toContain(`${LEBUSI_TRICK_TAG_PREFIX}c1`);
    expect(harness.state.zones.discardPile).toContain('c1');
    expect(harness.state.players[0].hand).toEqual(['d1']);
    expect(harness.state.pendingSlots.size).toBe(0);
    const viewAfter = buildView(harness.state, 0);
    expect(viewAfter.players[3].pendingTricks ?? []).toEqual(['c1']);
    expect(viewAfter.players[3].tags).toContain(`${LEBUSI_TRICK_TAG_PREFIX}c1`);
    expect(viewAfter.cardMap['c1']?.name).toBe('杀');
    expect(
      hasLebusiInJudge(
        (viewAfter.players[3].pendingTricks ?? []).map((id) => ({
          id,
          name: viewAfter.cardMap[id]?.name,
        })),
        viewAfter.players[3].tags,
      ),
    ).toBe(true);
  });
});

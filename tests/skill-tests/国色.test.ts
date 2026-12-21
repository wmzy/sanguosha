// tests/skill-tests/国色.test.ts
// 国色(大乔·主动技/转化):你可以将一张方块牌当【乐不思蜀】使用。
//
// 实现模型:独立 use action(镜像断粮——延时锦囊转化技标准模型),非奇袭影子卡模型
// (延时锦囊的 trick.card.id 会持久存入 pendingTricks,影子卡入弃牌堆被 delete 后视图无法解析)。
//
// 覆盖:
//   1. 正面:方块手牌 → 放置乐不思蜀到距离1目标,原牌进弃牌堆
//   2. 正面:装备区方块牌 → 卸下后放置,槽位清空,原牌进弃牌堆
//   3. 正面:targets 数组形式提交同样成功(与乐不思蜀前端兼容)
//   4. 负面:非方块牌(♥/♠/♣) → 拒绝
//   5. 负面:非自己回合 → 拒绝
//   6. 正面:目标距离>1 → 仍可使用(乐不思蜀无距离限制)
//   7. 负面:对自己使用 → 拒绝
//   8. 负面:不在手牌也不在装备区 → 拒绝
//   9. availableActions:声明 use action,cardFilter 仅方块牌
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

const makePlayer = playerMakerStrict({ character: '大乔', health: 3, maxHealth: 3 });

describe('国色', () => {
  let harness: SkillTestHarness;

  beforeEach(() => {
    harness = new SkillTestHarness();
  });

  // ─── 1. 方块手牌 → 放置乐不思蜀 ─────────────────────────────

  it('方块手牌当乐不思蜀 → 放置到距离1目标,原牌进弃牌堆', async () => {
    const diamond = makeCard('c1', '杀', '♦', '7'); // 方块红牌
    const state: GameState = makeState({
      players: [
        makePlayer({ index: 0, name: '大乔', hand: ['c1'], skills: ['国色'] }),
        makePlayer({ index: 1, name: '目标', hand: ['d1'], skills: ['回合管理'] }),
      ],
      cardMap: { c1: diamond, d1: makeCard('d1', '闪', '♥', '5') },
      currentPlayerIndex: 0,
      phase: '出牌',
    });
    await harness.setup(state);
    const P0 = harness.player('大乔');

    await P0.triggerAction('国色', 'use', { cardId: 'c1', target: 1 });
    await waitForStable(harness.state);

    // 目标判定区放入乐不思蜀(乐不思蜀 hooks 只认 trick.name)
    expect(harness.state.players[1].pendingTricks.length).toBe(1);
    expect(harness.state.players[1].pendingTricks[0].name).toBe('乐不思蜀');
    expect(harness.state.players[1].pendingTricks[0].source).toBe(0);
    // 原方块牌进弃牌堆(满足"使用后原牌进入弃牌堆")
    expect(harness.state.zones.discardPile).toContain('c1');
    expect(harness.state.players[0].hand).not.toContain('c1');
    // 无残留 pending(无懈询问在目标回合判定阶段才发生)
    expect(harness.state.pendingSlots.size).toBe(0);
  });

  // ─── 2. 装备区方块牌 → 卸下后放置 ──────────────────────────

  it('装备区方块牌当乐不思蜀 → 卸下转化,槽位清空,原牌进弃牌堆', async () => {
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
    const state: GameState = makeState({
      players: [
        // P1 起手无手牌,仅装备区一张方块武器
        makePlayer({
          index: 0,
          name: '大乔',
          hand: [],
          equipment: { 武器: 'e1' },
          skills: ['国色'],
        }),
        makePlayer({ index: 1, name: '目标', hand: ['d1'], skills: ['回合管理'] }),
      ],
      cardMap: { e1: weapon, d1: makeCard('d1', '闪', '♥', '5') },
      currentPlayerIndex: 0,
      phase: '出牌',
    });
    await harness.setup(state);
    const P0 = harness.player('大乔');

    await P0.triggerAction('国色', 'use', { cardId: 'e1', target: 1 });
    await waitForStable(harness.state);

    expect(harness.state.players[1].pendingTricks[0].name).toBe('乐不思蜀');
    // 装备已被卸下(用于转化)
    expect(harness.state.players[0].equipment['武器']).toBeUndefined();
    // 原装备牌进弃牌堆
    expect(harness.state.zones.discardPile).toContain('e1');
  });

  // ─── 3. targets 数组形式提交(前端 useCardAndTarget 兼容)──────

  it('targets 数组形式提交 → 同样成功', async () => {
    const diamond = makeCard('c1', '杀', '♦', '7');
    const state: GameState = makeState({
      players: [
        makePlayer({ index: 0, name: '大乔', hand: ['c1'], skills: ['国色'] }),
        makePlayer({ index: 1, name: '目标', hand: ['d1'], skills: ['回合管理'] }),
      ],
      cardMap: { c1: diamond, d1: makeCard('d1', '闪', '♥', '5') },
      currentPlayerIndex: 0,
      phase: '出牌',
    });
    await harness.setup(state);
    const P0 = harness.player('大乔');

    await P0.triggerAction('国色', 'use', { cardId: 'c1', targets: [1] });
    await waitForStable(harness.state);

    expect(harness.state.players[1].pendingTricks[0].name).toBe('乐不思蜀');
    expect(harness.state.zones.discardPile).toContain('c1');
  });

  // ─── 4. 负面:非方块牌 → 拒绝 ───────────────────────────────

  it.each([
    ['红桃(♥)', '♥'],
    ['黑桃(♠)', '♠'],
    ['梅花(♣)', '♣'],
  ] as const)('transform:%s 牌 → 拒绝(非方块)', async (_label, suit) => {
    const card = makeCard('c1', '杀', suit, '7');
    const state: GameState = makeState({
      players: [
        makePlayer({ index: 0, name: '大乔', hand: ['c1'], skills: ['国色'] }),
        makePlayer({ index: 1, name: '目标', hand: ['d1'], skills: ['回合管理'] }),
      ],
      cardMap: { c1: card, d1: makeCard('d1', '闪', '♥', '5') },
      currentPlayerIndex: 0,
      phase: '出牌',
    });
    await harness.setup(state);
    const P0 = harness.player('大乔');

    await P0.expectRejected({
      skillId: '国色',
      actionType: 'use',
      params: { cardId: 'c1', target: 1 },
    });
    // 未消耗手牌
    expect(harness.state.players[0].hand).toContain('c1');
  });

  // ─── 5. 负面:非自己回合 → 拒绝 ─────────────────────────────

  it('非自己回合 → 拒绝', async () => {
    const diamond = makeCard('c1', '杀', '♦', '7');
    const state: GameState = makeState({
      players: [
        makePlayer({ index: 0, name: '大乔', hand: ['c1'], skills: ['国色'] }),
        makePlayer({ index: 1, name: '目标', hand: ['d1'], skills: ['回合管理'] }),
      ],
      cardMap: { c1: diamond, d1: makeCard('d1', '闪', '♥', '5') },
      currentPlayerIndex: 1,
      // 目标的回合
      phase: '出牌',
    });
    await harness.setup(state);
    const P0 = harness.player('大乔');

    await P0.expectRejected({
      skillId: '国色',
      actionType: 'use',
      params: { cardId: 'c1', target: 1 },
    });
  });

  // ─── 6. 正面:目标距离>1 → 仍可使用(乐不思蜀无距离限制)──────

  it('目标距离>1 → 仍可使用(乐不思蜀无距离限制)', async () => {
    const diamond = makeCard('c1', '杀', '♦', '7');
    const state: GameState = makeState({
      players: [
        makePlayer({ index: 0, name: '大乔', hand: ['c1'], skills: ['国色'] }),
        makePlayer({ index: 1, name: '中间A', hand: [], skills: ['回合管理'] }),
        makePlayer({ index: 2, name: '远端', hand: [], skills: ['回合管理'] }),
        makePlayer({ index: 3, name: '中间B', hand: [], skills: ['回合管理'] }),
      ],
      cardMap: { c1: diamond },
      currentPlayerIndex: 0,
      phase: '出牌',
    });
    await harness.setup(state);
    const P0 = harness.player('大乔');

    // 4人环形座位 P0→P2 距离=2 > 1,但乐不思蜀无距离限制 → 成功
    await P0.triggerAction('国色', 'use', { cardId: 'c1', target: 2 });
    await waitForStable(harness.state);

    expect(harness.state.players[2].pendingTricks[0].name).toBe('乐不思蜀');
    expect(harness.state.zones.discardPile).toContain('c1');
  });

  // ─── 7. 负面:对自己使用 → 拒绝 ─────────────────────────────

  it('对自己使用 → 拒绝', async () => {
    const diamond = makeCard('c1', '杀', '♦', '7');
    const state: GameState = makeState({
      players: [
        makePlayer({ index: 0, name: '大乔', hand: ['c1'], skills: ['国色'] }),
        makePlayer({ index: 1, name: '目标', hand: ['d1'], skills: ['回合管理'] }),
      ],
      cardMap: { c1: diamond, d1: makeCard('d1', '闪', '♥', '5') },
      currentPlayerIndex: 0,
      phase: '出牌',
    });
    await harness.setup(state);
    const P0 = harness.player('大乔');

    await P0.expectRejected({
      skillId: '国色',
      actionType: 'use',
      params: { cardId: 'c1', target: 0 },
    });
  });

  // ─── 8. 负面:不在手牌也不在装备区 → 拒绝 ───────────────────

  it('不在手牌也不在装备区的卡 → 拒绝', async () => {
    const diamond = makeCard('c1', '杀', '♦', '7');
    const state: GameState = makeState({
      players: [
        makePlayer({ index: 0, name: '大乔', hand: [], skills: ['国色'] }),
        makePlayer({ index: 1, name: '目标', hand: ['d1'], skills: ['回合管理'] }),
      ],
      cardMap: { c1: diamond, d1: makeCard('d1', '闪', '♥', '5') },
      currentPlayerIndex: 0,
      phase: '出牌',
    });
    await harness.setup(state);
    const P0 = harness.player('大乔');

    await P0.expectRejected({
      skillId: '国色',
      actionType: 'use',
      params: { cardId: 'c1', target: 1 },
    });
  });

  // ─── 8b. 负面:目标判定区已有乐不思蜀 → 拒绝 ────────────────

  it('目标判定区已有乐不思蜀 → 拒绝', async () => {
    const diamond = makeCard('c1', '杀', '♦', '7');
    const state: GameState = makeState({
      players: [
        makePlayer({ index: 0, name: '大乔', hand: ['c1'], skills: ['国色'] }),
        makePlayer({ index: 1, name: '目标', hand: ['d1'], skills: ['回合管理'] }),
      ],
      cardMap: { c1: diamond, d1: makeCard('d1', '闪', '♥', '5') },
      currentPlayerIndex: 0,
      phase: '出牌',
    });
    // 目标判定区已存在一张乐不思蜀(与乐不思蜀自身规则一致:不可叠加)
    state.players[1].pendingTricks = [{ name: '乐不思蜀', source: 0, card: diamond }];
    await harness.setup(state);
    const P0 = harness.player('大乔');

    await P0.expectRejected({
      skillId: '国色',
      actionType: 'use',
      params: { cardId: 'c1', target: 1 },
    });
    // 未消耗手牌
    expect(harness.state.players[0].hand).toContain('c1');
  });

  // ─── 9. availableActions:声明 use action,cardFilter 仅方块牌 ─

  it('availableActions:声明 use action,cardFilter 仅匹配方块牌', async () => {
    const diamond = makeCard('c1', '杀', '♦', '7');
    const heart = makeCard('c2', '杀', '♥', '3');
    const spade = makeCard('c3', '杀', '♠', '5');
    const club = makeCard('c4', '杀', '♣', '8');
    const state: GameState = makeState({
      players: [
        makePlayer({
          index: 0,
          name: '大乔',
          hand: ['c1', 'c2', 'c3', 'c4'],
          skills: ['国色'],
        }),
        makePlayer({ index: 1, name: '目标', hand: ['d1'], skills: ['回合管理'] }),
      ],
      cardMap: {
        c1: diamond,
        c2: heart,
        c3: spade,
        c4: club,
        d1: makeCard('d1', '闪', '♥', '5'),
      },
      currentPlayerIndex: 0,
      phase: '出牌',
    });
    await harness.setup(state);
    const P0 = harness.player('大乔');

    const actions = P0.availableActions();
    const guose = actions.find((a) => a.skillId === '国色' && a.actionType === 'use');
    expect(guose).toBeDefined();
    expect(guose!.label).toBe('国色');
    expect(guose!.prompt.type).toBe('useCardAndTarget');

    // cardFilter 仅匹配方块牌(c1 ♦),排除 ♥/♠/♣
    const cardFilter =
      guose!.prompt.type === 'useCardAndTarget' ? guose!.prompt.cardFilter.filter : null;
    expect(cardFilter).toBeDefined();
    const allowed: string[] = [];
    for (const cardId of harness.state.players[0].hand) {
      const card = harness.state.cardMap[cardId];
      if (cardFilter!(card)) allowed.push(cardId);
    }
    expect(allowed).toEqual(['c1']);
  });

  // ─── 10. 回归:目标判定区已有乐不思蜀(原生/转化) → 不枚举、validate 拒绝、
  //     audit 为空;空闲目标可枚举并端到端放置 ───────────────────
  it('目标判定区已有乐不思蜀(原生/转化)→ 不枚举、validate 拒绝、audit 为空;空闲目标可枚举并端到端放置', async () => {
    const c1 = makeCard('c1', '杀', '♦', '7');
    const c2 = makeCard('c2', '闪', '♦', '3');
    const le1 = makeCard('le1', '乐不思蜀', '♠', '6', '锦囊牌');
    const t0 = makeCard('t0', '杀', '♥', '9');
    const state: GameState = makeState({
      players: [
        makePlayer({
          index: 0,
          name: '大乔',
          hand: ['c1', 'c2'],
          skills: ['国色', '回合管理'],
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
      cardMap: { c1, c2, le1, t0 },
      currentPlayerIndex: 0,
      phase: '出牌',
    });
    await harness.setup(state);
    const P0 = harness.player('大乔');

    // view 侧:转化牌在 cardMap 里仍是原牌名(杀),只能靠目标 tag 认出是乐不思蜀
    const view = buildView(harness.state, 0);
    expect(view.players[1].pendingTricks ?? []).toEqual(['le1']);
    expect(view.players[2].pendingTricks ?? []).toEqual(['t0']);
    expect(view.cardMap['t0']?.name).toBe('杀');
    const judgeHasLe = (seat: number): boolean =>
      hasLebusiInJudge(
        (view.players[seat].pendingTricks ?? []).map((id) => ({
          id,
          name: view.cardMap[id]?.name,
        })),
        view.players[seat].tags,
      );
    expect(judgeHasLe(1)).toBe(true); // 原生:按 cardMap 牌名
    expect(judgeHasLe(2)).toBe(true); // 转化:按目标 tag
    expect(judgeHasLe(3)).toBe(false);

    resetBotActionCache();
    const skillActions = await botSkillActions(harness.state, 0);
    const actions = enumerateBotActions(view, 0, skillActions);
    const guoseActions = actions.filter(
      (a) => a.message.skillId === '国色' && a.message.actionType === 'use',
    );
    expect(guoseActions.length).toBeGreaterThan(0);
    // 原生乐(P1)与转化乐(P2)都被排除,只枚举空闲 P3
    for (const action of guoseActions) {
      expect(action.validTargets).toEqual([3]);
    }
    expect(auditActionEnumeration(harness.state, 0, skillActions)).toEqual([]);

    // validate:原生/转化两种已有乐不思蜀都拒绝
    for (const target of [1, 2]) {
      const rejected = validateClientMessage(harness.state, {
        skillId: '国色',
        actionType: 'use',
        ownerId: 0,
        params: { cardId: 'c1', target },
        baseSeq: harness.state.seq,
      });
      expect(rejected?.reason).toBe('目标判定区已有乐不思蜀');
    }

    // 用枚举出的动作端到端放置到空闲 P3(c1 杀 → 乐不思蜀 + 目标 tag)
    const forC1 = guoseActions.find((a) => a.message.params['cardId'] === 'c1');
    expect(forC1).toBeDefined();
    expect(forC1!.message.params).toMatchObject({ cardId: 'c1', targets: [3] });
    expect(validateClientMessage(harness.state, forC1!.message)).toBeNull();
    await P0.triggerAction(
      forC1!.message.skillId,
      forC1!.message.actionType,
      forC1!.message.params,
    );
    await waitForStable(harness.state);
    expect(harness.state.players[3].pendingTricks.map((t) => t.name)).toEqual(['乐不思蜀']);
    expect(harness.state.players[3].pendingTricks[0].card.id).toBe('c1');
    expect(harness.state.players[3].tags).toContain(`${LEBUSI_TRICK_TAG_PREFIX}c1`);
    expect(harness.state.zones.discardPile).toContain('c1');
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

    // 放完后全部可指定目标(1/2/3)判定区都有乐不思蜀 → 剩余方块牌不再枚举出国色
    resetBotActionCache();
    const skillActions2 = await botSkillActions(harness.state, 0);
    const actions2 = enumerateBotActions(buildView(harness.state, 0), 0, skillActions2);
    expect(actions2.some((a) => a.message.skillId === '国色')).toBe(false);
    expect(auditActionEnumeration(harness.state, 0, skillActions2)).toEqual([]);
  });
});

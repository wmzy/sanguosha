// tests/skill-tests/卡牌use校验回归.test.ts
// 卡牌 use 校验 / 枚举一致性回归（历史漂移：引擎 accept 但声明未列出，或枚举器列出而引擎必拒）:
//   1. 目标数量：validateCardUse 按 CardTargetSpec 的 min/max 统一核对 targets——
//      单目标牌(火攻/过河拆桥/乐不思蜀/顺手牵羊/兵粮寸断)传 targets:[a,b] 被拒(只能指定 1 个目标),
//      单目标仍通过；铁索连环(1-2)双目标、借刀杀人(preUse 双目标)仍通过，多余目标/缺失目标被拒。
//   2. 纯回应牌(闪/无懈可击)：不再注册主动 use action(枚举器不列；validateClientMessage 报 unknownAction),
//      validateCardUse 也以「【X】不能在出牌阶段主动使用」拒绝。
//   3. 桃：出牌阶段只能对自己(已受伤)使用，对他人使用被拒；省略 targets 默认对自己回血；多目标被拒。
//   4. 禁出牌标签(义绝/往烈)：手牌 use 动作的 activeWhen 读 view.players[].tags，
//      禁出牌期间枚举器不再列出手牌 use 动作(技能按钮如制衡不受影响)，引擎仍拒绝(「你不能使用此牌」),
//      auditActionEnumeration 为空；去掉标签后枚举恢复。
import { describe, it, expect, beforeEach } from 'vitest';
import { SkillTestHarness, makeCard, makePlayer, makeState } from '../engine-harness';
import '../../src/engine/atoms';
import type { Card, ClientMessage, GameState, Json, Suit } from '../../src/engine/types';
import { validateCardUse } from '../../src/engine/skills/cards/validate';
import { applyAtom } from '../../src/engine/core/apply';
import { buildView, validateClientMessage } from '../../src/engine/index';
import { enumerateAvailableActions } from '../../src/gameview/availableActions';
import { auditActionEnumeration } from '../../src/server/action-audit';
import { botSkillActions, resetBotActionCache } from '../../src/server/bot';
import {
  WANGLIE_PLAY_BLOCKED_KEY,
  YIJUE_PLAY_BLOCKED_KEY,
} from '../../src/engine/rules/vars-keys';

function makeUseMessage(
  state: GameState,
  skillId: string,
  params: Record<string, Json>,
  ownerId = 0,
): ClientMessage {
  return { skillId, actionType: 'use', ownerId, params, baseSeq: state.seq };
}

function trickCard(
  id: string,
  name: string,
  suit: Suit = '♠',
  rank = '7',
  trickSubtype?: Card['trickSubtype'],
): Card {
  return {
    ...makeCard(id, name, suit, rank, '锦囊牌'),
    ...(trickSubtype ? { trickSubtype } : {}),
  };
}

function basicCard(id: string, name: string, suit: Suit = '♠', rank = '7'): Card {
  return makeCard(id, name, suit, rank, '基本牌');
}

/** 三座次出牌阶段状态：
 *  P0(回合) 手牌含全部被测牌且已受伤(3/4)，P1(2/4,手牌 闪,装备武器)，P2(4/4,手牌 杀)。 */
function makeBaseState(): { state: GameState; cardIds: Record<string, string> } {
  const cardIds: Record<string, string> = {
    火攻: 'hg1',
    过河拆桥: 'ghq1',
    乐不思蜀: 'lbs1',
    顺手牵羊: 'ssq1',
    兵粮寸断: 'blcd1',
    铁索连环: 'tslj1',
    借刀杀人: 'jd1',
    闪: 'shan1',
    无懈可击: 'wuxie1',
    桃: 'tao1',
  };
  const cards: Record<string, Card> = {
    hg1: trickCard('hg1', '火攻', '♥', '2'),
    ghq1: trickCard('ghq1', '过河拆桥', '♠', '3'),
    lbs1: trickCard('lbs1', '乐不思蜀', '♥', '6', '延时锦囊'),
    ssq1: trickCard('ssq1', '顺手牵羊', '♦', '3'),
    blcd1: trickCard('blcd1', '兵粮寸断', '♣', '10', '延时锦囊'),
    tslj1: trickCard('tslj1', '铁索连环', '♣', 'Q'),
    jd1: trickCard('jd1', '借刀杀人', '♣', 'Q'),
    shan1: basicCard('shan1', '闪', '♥', '4'),
    wuxie1: trickCard('wuxie1', '无懈可击', '♠', 'J', '响应锦囊'),
    tao1: basicCard('tao1', '桃', '♥', '5'),
    p1hand1: basicCard('p1hand1', '闪', '♦', '8'),
    p2hand1: basicCard('p2hand1', '杀', '♠', '9'),
    wpn1: makeCard('wpn1', '青龙偃月刀', '♠', '5', '装备牌', '武器'),
  };
  const state = makeState({
    players: [
      makePlayer({
        index: 0,
        name: 'P0',
        hand: Object.values(cardIds),
        skills: ['制衡', '回合管理'],
        health: 3,
        maxHealth: 4,
      }),
      makePlayer({
        index: 1,
        name: 'P1',
        hand: ['p1hand1'],
        equipment: { 武器: 'wpn1' },
        skills: ['闪'],
        health: 2,
        maxHealth: 4,
      }),
      makePlayer({ index: 2, name: 'P2', hand: ['p2hand1'], skills: [] }),
    ],
    cardMap: cards,
    currentPlayerIndex: 0,
    phase: '出牌',
  });
  return { state, cardIds };
}

describe('卡牌 use 目标数量校验(声明型 CardTargetSpec)', () => {
  let harness: SkillTestHarness;

  beforeEach(() => {
    harness = new SkillTestHarness();
    resetBotActionCache();
  });

  it('单目标牌传双目标 targets:[1,2] → 全部被拒(只能指定 1 个目标)；单目标通过', async () => {
    const { state, cardIds } = makeBaseState();
    await harness.setup(state);
    const singleTargetCards = ['火攻', '过河拆桥', '乐不思蜀', '顺手牵羊', '兵粮寸断'] as const;
    for (const cardName of singleTargetCards) {
      const cardId = cardIds[cardName];
      const params: Record<string, Json> = { cardId, targets: [1, 2] };
      // 修复前：双目标被接受(validateCardUse 不核对数量)
      expect(
        validateCardUse(harness.state, 0, params, cardName),
        `${cardName} 双目标`,
      ).toBe('只能指定 1 个目标');
      expect(validateClientMessage(harness.state, makeUseMessage(harness.state, cardName, params))).toEqual({
        kind: 'rejected',
        reason: '只能指定 1 个目标',
      });
      // 单目标(枚举器产出的形状)仍合法
      expect(
        validateCardUse(harness.state, 0, { cardId, targets: [1] }, cardName),
        `${cardName} 单目标`,
      ).toBeNull();
      expect(
        validateClientMessage(
          harness.state,
          makeUseMessage(harness.state, cardName, { cardId, targets: [1] }),
        ),
      ).toBeNull();
    }
  });

  it('铁索连环:1-2 名目标通过,3 目标被拒(原 canUse 文案)', async () => {
    const { state, cardIds } = makeBaseState();
    await harness.setup(state);
    const cardId = cardIds['铁索连环'];
    expect(validateCardUse(harness.state, 0, { cardId, targets: [1, 2] }, '铁索连环')).toBeNull();
    expect(validateCardUse(harness.state, 0, { cardId, targets: [0, 1] }, '铁索连环')).toBeNull();
    expect(validateCardUse(harness.state, 0, { cardId, targets: [0, 1, 2] }, '铁索连环')).toBe(
      '需选择一至两名角色',
    );
  });

  it('借刀杀人:双目标(数组与 legacy target/killTarget)通过，三目标被拒', async () => {
    const { state, cardIds } = makeBaseState();
    await harness.setup(state);
    const cardId = cardIds['借刀杀人'];
    expect(validateCardUse(harness.state, 0, { cardId, targets: [1, 2] }, '借刀杀人')).toBeNull();
    expect(
      validateCardUse(harness.state, 0, { cardId, target: 1, killTarget: 2 }, '借刀杀人'),
    ).toBeNull();
    expect(
      validateCardUse(harness.state, 0, { cardId, targets: [1, 2, 0] }, '借刀杀人'),
    ).toBe('只能指定 2 个目标');
    expect(validateCardUse(harness.state, 0, { cardId, targets: [1] }, '借刀杀人')).toBe(
      'target required',
    );
  });

  it('出牌枚举器对上述手牌零漂移(auditActionEnumeration 为空)', async () => {
    const { state } = makeBaseState();
    await harness.setup(state);
    const skillActions = await botSkillActions(harness.state, 0);
    expect(auditActionEnumeration(harness.state, 0, skillActions)).toEqual([]);
  });
});

describe('纯回应牌(闪/无懈可击)无主动 use 入口', () => {
  let harness: SkillTestHarness;

  beforeEach(() => {
    harness = new SkillTestHarness();
    resetBotActionCache();
  });

  it('validateCardUse 拒绝主动使用并给出统一文案', async () => {
    const { state, cardIds } = makeBaseState();
    await harness.setup(state);
    expect(validateCardUse(harness.state, 0, { cardId: cardIds['闪'] }, '闪')).toBe(
      '【闪】不能在出牌阶段主动使用',
    );
    expect(
      validateCardUse(harness.state, 0, { cardId: cardIds['无懈可击'] }, '无懈可击'),
    ).toBe('【无懈可击】不能在出牌阶段主动使用');
  });

  it('onInit 不再注册 use action：validateClientMessage=unknownAction，枚举器不列出', async () => {
    const { state, cardIds } = makeBaseState();
    await harness.setup(state);
    for (const cardName of ['闪', '无懈可击'] as const) {
      const cardId = cardIds[cardName];
      expect(
        validateClientMessage(harness.state, makeUseMessage(harness.state, cardName, { cardId })),
      ).toEqual({ kind: 'unknownAction', reason: 'unknownAction' });
    }
    const skillActions = await botSkillActions(harness.state, 0);
    const view = buildView(harness.state, 0);
    const actions = enumerateAvailableActions(view, 0, skillActions);
    expect(
      actions.some(
        (a) =>
          a.message.actionType === 'use' &&
          (a.message.skillId === '闪' || a.message.skillId === '无懈可击'),
      ),
    ).toBe(false);
    expect(auditActionEnumeration(harness.state, 0, skillActions)).toEqual([]);
  });
});

describe('桃:出牌阶段只能对自己使用', () => {
  let harness: SkillTestHarness;

  beforeEach(() => {
    harness = new SkillTestHarness();
    resetBotActionCache();
  });

  it('对受伤的其他角色 use → 拒绝(出牌阶段只能对自己使用桃)', async () => {
    const { state, cardIds } = makeBaseState();
    await harness.setup(state);
    const params: Record<string, Json> = { cardId: cardIds['桃'], targets: [1] };
    expect(validateCardUse(harness.state, 0, params, '桃')).toBe('出牌阶段只能对自己使用桃');
    expect(validateClientMessage(harness.state, makeUseMessage(harness.state, '桃', params))).toEqual({
      kind: 'rejected',
      reason: '出牌阶段只能对自己使用桃',
    });
  });

  it('对自己(已受伤)与省略 targets(默认自己)都合法；多目标被拒', async () => {
    const { state, cardIds } = makeBaseState();
    await harness.setup(state);
    const cardId = cardIds['桃'];
    expect(validateCardUse(harness.state, 0, { cardId, targets: [0] }, '桃')).toBeNull();
    expect(validateCardUse(harness.state, 0, { cardId }, '桃')).toBeNull();
    expect(
      validateClientMessage(harness.state, makeUseMessage(harness.state, '桃', { cardId })),
    ).toBeNull();
    const multi: Record<string, Json> = { cardId, targets: [0, 1] };
    expect(validateCardUse(harness.state, 0, multi, '桃')).toBe('只能指定 1 个目标');
    expect(
      validateClientMessage(harness.state, makeUseMessage(harness.state, '桃', multi)),
    ).toEqual({ kind: 'rejected', reason: '只能指定 1 个目标' });
  });

  it('自己满血时 use → 拒绝(桃只能对受伤角色使用)', async () => {
    const { state, cardIds } = makeBaseState();
    state.players[0].health = 4;
    await harness.setup(state);
    const cardId = cardIds['桃'];
    expect(validateCardUse(harness.state, 0, { cardId, targets: [0] }, '桃')).toBe(
      '桃只能对受伤角色使用',
    );
  });

  it('出牌枚举器对桃/其他手牌零漂移且不再枚举他人为桃目标', async () => {
    const { state } = makeBaseState();
    await harness.setup(state);
    const skillActions = await botSkillActions(harness.state, 0);
    expect(auditActionEnumeration(harness.state, 0, skillActions)).toEqual([]);
    const actions = enumerateAvailableActions(buildView(harness.state, 0), 0, skillActions);
    const peachAction = actions.find(
      (a) => a.message.skillId === '桃' && a.message.actionType === 'use',
    );
    expect(peachAction).toBeDefined();
    // 桃为 selfTarget，目标预填为自己；不会把受伤的 P1 当成合法目标
    expect(peachAction?.message.params.targets).toEqual([0]);
  });
});

describe('禁出牌标签(义绝/往烈)：手牌 use 动作从枚举器消失，技能按钮保留', () => {
  let harness: SkillTestHarness;

  beforeEach(() => {
    harness = new SkillTestHarness();
    resetBotActionCache();
  });

  const cardNames = ['杀', '桃', '无中生有'] as const;

  function makeBanState(): GameState {
    const cards: Record<string, Card> = {
      sha1: basicCard('sha1', '杀', '♠', '7'),
      tao1: basicCard('tao1', '桃', '♥', '5'),
      wz1: trickCard('wz1', '无中生有', '♥', '7'),
      shan1: basicCard('shan1', '闪', '♥', '4'),
    };
    return makeState({
      players: [
        makePlayer({
          index: 0,
          name: 'P0',
          hand: ['sha1', 'tao1', 'wz1'],
          skills: ['制衡', '回合管理'],
          health: 3,
          maxHealth: 4,
        }),
        makePlayer({ index: 1, name: 'P1', hand: ['shan1'], skills: ['闪'] }),
        makePlayer({ index: 2, name: 'P2', skills: [] }),
      ],
      cardMap: cards,
      currentPlayerIndex: 0,
      phase: '出牌',
    });
  }

  function cardUseActions(
    state: GameState,
    skillActions: Awaited<ReturnType<typeof botSkillActions>>,
  ) {
    return enumerateAvailableActions(buildView(state, 0), 0, skillActions).filter(
      (a) =>
        a.message.actionType === 'use' &&
        (cardNames as readonly string[]).includes(a.message.skillId),
    );
  }

  it.each([WANGLIE_PLAY_BLOCKED_KEY, YIJUE_PLAY_BLOCKED_KEY])(
    '贴上 %s 后手牌 use 不再枚举(制衡仍在)、引擎仍拒绝、审计为空；去标签后恢复',
    async (blockTag) => {
      const state = makeBanState();
      await harness.setup(state);
      const skillActions = await botSkillActions(harness.state, 0);

      // 基线：手牌 use 全部枚举且审计为零
      expect(cardUseActions(harness.state, skillActions)).toHaveLength(3);
      expect(auditActionEnumeration(harness.state, 0, skillActions)).toEqual([]);

      await applyAtom(harness.state, { type: '加标签', player: 0, tag: blockTag });
      expect(buildView(harness.state, 0).players[0].tags).toContain(blockTag);

      // 禁出牌期间：手牌 use 动作消失(只有手牌 use 被禁，非技能按钮)
      expect(cardUseActions(harness.state, skillActions)).toEqual([]);
      const allActions = enumerateAvailableActions(buildView(harness.state, 0), 0, skillActions);
      // 技能按钮(制衡)不受影响
      expect(
        allActions.some((a) => a.message.skillId === '制衡' && a.message.actionType === 'use'),
      ).toBe(true);
      // 引擎侧仍拒绝，且枚举器与引擎一致(审计为空)
      expect(
        validateClientMessage(
          harness.state,
          makeUseMessage(harness.state, '杀', { cardId: 'sha1', targets: [1] }),
        ),
      ).toEqual({ kind: 'rejected', reason: '你不能使用此牌' });
      expect(auditActionEnumeration(harness.state, 0, skillActions)).toEqual([]);

      // 去掉标签后恢复
      await applyAtom(harness.state, { type: '去标签', player: 0, tag: blockTag });
      expect(cardUseActions(harness.state, skillActions)).toHaveLength(3);
      expect(auditActionEnumeration(harness.state, 0, skillActions)).toEqual([]);
    },
  );
});

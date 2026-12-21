// tests/headless/availableActions.test.ts
import { describe, it, expect, beforeEach } from 'vitest';
import { enumerateAvailableActions, appendRespondActions } from '../../src/gameview/availableActions';
import type { ActionDetail } from '../../src/gameview/availableActions';
import { HeadlessGameClient } from '../../src/client/headless/HeadlessGameClient';
import { clearRegistry } from '../../src/client/skillActionRegistry';
import { SkillTestHarness, dispatchAndWait, makePlayer as sharedMakePlayer } from '../engine-harness';
import '../../src/engine/atoms';
import { buildView } from '../../src/engine/index';
import { createGameState } from '../../src/engine/types';
import { defaultPlayActive } from '../../src/engine/rules/action-active';
import type { GameView, Card } from '../../src/engine/types';
import type { SkillActionDef } from '../../src/client/skillActionRegistry';
import { getCardEffect } from '../../src/engine/skills/cards';
import { resolveTargetSelection, validateTargetSelection } from '../../src/engine/rules/target-selection';

 describe('共享目标约束', () => {
  it('借刀杀人保留有序槽位并生成可直接提交的完整消息', () => {
    const card: Card = { ...killCard, id: 'borrow', name: '借刀杀人', type: '锦囊牌' };
    const view = makeView3(0, '出牌', [card]);
    view.players[1].equipment['武器'] = 'weapon';
    const effect = getCardEffect('借刀杀人')!;
    const action = enumerateAvailableActions(view, 0, [{
      skillId: '借刀杀人', ownerId: 0, actionType: 'use', label: '借刀杀人', prompt: effect.prompt,
    }]).find((candidate) => candidate.message.skillId === '借刀杀人')!;
    expect(action).toBeDefined();
    expect(action.message.params.targets).toEqual([1, 0]);
    expect(action.targetSelection?.slots?.map((slot) => slot.candidates)).toEqual([[1], [0, 2]]);
    expect(action.targetSelection?.slots?.[1].after).toEqual([1]);
  });

  it('强制目标、牌关联上限和跨 JSON 候选共同约束选择', () => {
    const view = makeView3(0, '出牌', [killCard]);
    const filter = { min: 1, max: 3, required: [2], candidates: [1, 2], maxByCard: { c1: 1 } };
    const selection = resolveTargetSelection(view, 0, filter, killCard);
    expect(selection.targets).toEqual([2]);
    expect(selection.contract.max).toBe(1);
    expect(validateTargetSelection(view, 0, filter, [1], killCard)).toBe(false);
    expect(validateTargetSelection(view, 0, filter, [2, 2], killCard)).toBe(false);
    expect(validateTargetSelection(view, 0, filter, [1, 2], killCard)).toBe(false);
    expect(validateTargetSelection(view, 0, filter, [2], killCard)).toBe(true);
  });
});

function makeView(
  seat: number,
  phase: GameView['phase'],
  hand: Card[],
  currentPlayer = seat,
): GameView {
  return {
    viewer: seat,
    currentPlayerIndex: currentPlayer,
    phase,
    turn: { round: 1, phase, vars: {} },
    players: [
      {
        index: seat,
        name: 'P0',
        character: '刘备',
        health: 4,
        maxHealth: 4,
        alive: true,
        equipment: {},
        skills: ['杀'],
        handCount: hand.length,
        hand,
        marks: [],
      },
      {
        index: 1,
        name: 'P1',
        character: '曹操',
        health: 4,
        maxHealth: 4,
        alive: true,
        equipment: {},
        skills: [],
        handCount: 4,
        marks: [],
      },
    ],
    cardMap: Object.fromEntries(hand.map((c) => [c.id, c])),
    pending: null,
    deadline: null,
    deadlineTotalMs: 0,
    log: [],
    settlementStack: [],
  };
}

/** 端到端用例用的最小玩家对象(字段齐备,供 harness.setup / createGameState)。 */
function makePlayerForEnum(opts: { index: number; name: string; skills?: string[] }) {
  return sharedMakePlayer({ ...opts, character: opts.name });
}

// 3 玩家 view（用于距离过滤测试：玩家1在范围内，玩家2不在）
function makeView3(
  seat: number,
  phase: GameView['phase'],
  hand: Card[],
  currentPlayer = seat,
): GameView {
  return {
    viewer: seat,
    currentPlayerIndex: currentPlayer,
    phase,
    turn: { round: 1, phase, vars: {} },
    players: [
      {
        index: seat,
        name: 'P0',
        character: '刘备',
        health: 4,
        maxHealth: 4,
        alive: true,
        equipment: {},
        skills: ['杀'],
        handCount: hand.length,
        hand,
        marks: [],
      },
      {
        index: 1,
        name: 'P1',
        character: '曹操',
        health: 4,
        maxHealth: 4,
        alive: true,
        equipment: {},
        skills: [],
        handCount: 4,
        marks: [],
      },
      {
        index: 2,
        name: 'P2',
        character: '孙权',
        health: 4,
        maxHealth: 4,
        alive: true,
        equipment: {},
        skills: [],
        handCount: 4,
        marks: [],
      },
    ],
    cardMap: Object.fromEntries(hand.map((c) => [c.id, c])),
    pending: null,
    deadline: null,
    deadlineTotalMs: 0,
    log: [],
    settlementStack: [],
  };
}

const killCard: Card = { id: 'c1', name: '杀', suit: '♠', color: '黑', rank: '5', type: '基本牌' };
const redCard: Card = { id: 'c2', name: '闪', suit: '♥', color: '红', rank: '5', type: '基本牌' };
const redCard2: Card = { id: 'c3', name: '闪', suit: '♦', color: '红', rank: '7', type: '基本牌' };

// 杀的 use action：useCardAndTarget，cardFilter 匹配 name==='杀'，targetFilter 选一个其他玩家
const killUseAction: SkillActionDef = {
  skillId: '杀',
  ownerId: 0,
  actionType: 'use',
  label: '杀',
  prompt: {
    type: 'useCardAndTarget',
    title: '杀',
    cardFilter: { filter: (c: Card) => c.name === '杀', min: 1, max: 1 },
    targetFilter: { min: 1, max: 1 },
  },
};

// 带距离过滤的杀 use action：只允许攻击玩家1（模拟玩家2距离不够）
const killUseActionWithFilter: SkillActionDef = {
  skillId: '杀',
  ownerId: 0,
  actionType: 'use',
  label: '杀',
  prompt: {
    type: 'useCardAndTarget',
    title: '杀',
    cardFilter: { filter: (c: Card) => c.name === '杀', min: 1, max: 1 },
    targetFilter: { min: 1, max: 1, filter: (_view: GameView, target: number) => target === 1 },
  },
};

// 所有目标都距离不够的杀 use action
const killUseActionAllOutOfRange: SkillActionDef = {
  skillId: '杀',
  ownerId: 0,
  actionType: 'use',
  label: '杀',
  prompt: {
    type: 'useCardAndTarget',
    title: '杀',
    cardFilter: { filter: (c: Card) => c.name === '杀', min: 1, max: 1 },
    targetFilter: { min: 1, max: 1, filter: () => false },
  },
};

// 带距离过滤的武圣 transform action：只允许攻击玩家1
const wushengTransformActionWithFilter: SkillActionDef = {
  skillId: '武圣',
  ownerId: 0,
  actionType: 'transform',
  label: '武圣',
  prompt: {
    type: 'useCardAndTarget',
    title: '选择一张红色牌当杀使用',
    cardFilter: { filter: (c: Card) => c.color === '红', min: 1, max: 1 },
    targetFilter: { min: 1, max: 1, filter: (_view: GameView, target: number) => target === 1 },
  },
  transform: (card: Card) => ({ name: '杀', sourceCardId: card.id, fromSkill: '武圣' }),
};

// 所有目标都距离不够的武圣 transform action
const wushengTransformActionAllOutOfRange: SkillActionDef = {
  skillId: '武圣',
  ownerId: 0,
  actionType: 'transform',
  label: '武圣',
  prompt: {
    type: 'useCardAndTarget',
    title: '选择一张红色牌当杀使用',
    cardFilter: { filter: (c: Card) => c.color === '红', min: 1, max: 1 },
    targetFilter: { min: 1, max: 1, filter: () => false },
  },
  transform: (card: Card) => ({ name: '杀', sourceCardId: card.id, fromSkill: '武圣' }),
};

// 武圣的 transform action：cardFilter 匹配红色牌，把红色牌当杀
const wushengTransformAction: SkillActionDef = {
  skillId: '武圣',
  ownerId: 0,
  actionType: 'transform',
  label: '武圣',
  prompt: {
    type: 'useCardAndTarget',
    title: '选择一张红色牌当杀使用',
    cardFilter: { filter: (c: Card) => c.color === '红', min: 1, max: 1 },
    targetFilter: { min: 1, max: 1 },
  },
  transform: (card: Card) => ({ name: '杀', sourceCardId: card.id, fromSkill: '武圣' }),
};

// 丈八蛇矛的 transform action（多卡转化）
const zhangbaTransformAction: SkillActionDef = {
  skillId: '丈八蛇矛',
  ownerId: 0,
  actionType: 'transform',
  label: '丈八蛇矛',
  prompt: {
    type: 'useCardAndTarget',
    title: '选择 2 张手牌当杀使用',
    cardFilter: { filter: () => true, min: 2, max: 2 },
    targetFilter: { min: 1, max: 1 },
  },
  transform: (card: Card) => ({ name: '杀', sourceCardId: card.id, fromSkill: '丈八蛇矛' }),
};

// 乱击/界乱击的 transform action(多卡转化,产出【万箭齐发】,AOE 无目标)
const luanjiTransformAction: SkillActionDef = {
  skillId: '乱击',
  ownerId: 0,
  actionType: 'transform',
  label: '乱击',
  prompt: {
    type: 'useCardAndTarget',
    title: '选择 2 张同花色的手牌当万箭齐发使用',
    cardFilter: {
      filter: () => true,
      min: 2,
      max: 2,
      // 镜像引擎 skills/乱击.ts 的声明:同花色配对约束
      comboFilter: (cards: Card[]) => cards[0]?.suit === cards[1]?.suit,
    },
    targetFilter: { min: 0, max: 0 },
  },
  transform: (card: Card) => ({ name: '万箭齐发', sourceCardId: card.id, fromSkill: '乱击' }),
};

// 梅花牌(连环/界连环转化原料)
const clubCard: Card = { id: 'c4', name: '杀', suit: '♣', color: '黑', rank: '5', type: '基本牌' };

// 桃的 use action:镜像 engine/skills/cards/桃.ts(selfTarget + 满血时 activeWhen 阻止出牌)。
const peachUseAction: SkillActionDef = {
  skillId: '桃',
  ownerId: 0,
  actionType: 'use',
  label: '桃',
  prompt: {
    type: 'useCardAndTarget',
    title: '出桃',
    cardFilter: { filter: (c: Card) => c.name === '桃', min: 1, max: 1 },
    targetFilter: { min: 1, max: 1 },
    selfTarget: true,
  },
  activeWhen: (ctx) => {
    if (!defaultPlayActive(ctx)) return false;
    const p = ctx.view.players[ctx.perspectiveIdx];
    return p ? p.health < p.maxHealth : false;
  },
};

// 测试用多卡转化技:两张手牌当【桃】使用(prompt 形态镜像 丈八蛇矛,产出改为 桃)。
const dualPeachTransformAction: SkillActionDef = {
  skillId: '双桃',
  ownerId: 0,
  actionType: 'transform',
  label: '双桃',
  prompt: {
    type: 'useCardAndTarget',
    title: '选择 2 张手牌当桃使用',
    cardFilter: { filter: () => true, min: 2, max: 2 },
    targetFilter: { min: 1, max: 1 },
  },
  transform: (card: Card) => ({ name: '桃', sourceCardId: card.id, fromSkill: '双桃' }),
};

// 连环的 transform action:梅花牌当铁索连环。镜像 engine/skills/连环.ts onMount。
const lianhuanTransformAction: SkillActionDef = {
  skillId: '连环',
  ownerId: 0,
  actionType: 'transform',
  label: '连环',
  prompt: {
    type: 'useCardAndTarget',
    title: '连环:将一张梅花手牌当铁索连环使用',
    cardFilter: { filter: (c: Card) => c.suit === '♣', min: 1, max: 1 },
    targetFilter: { min: 1, max: 2, allowSelf: true },
  },
  transform: (card: Card) => ({ name: '铁索连环', sourceCardId: card.id, fromSkill: '连环' }),
};

// 铁索连环 use action:多目标(min1/max2,含自己)
const _chainUseAction: SkillActionDef = {
  skillId: '铁索连环',
  ownerId: 0,
  actionType: 'use',
  label: '铁索连环',
  prompt: {
    type: 'useCardAndTarget',
    title: '铁索连环',
    cardFilter: { filter: (c: Card) => c.name === '铁索连环', min: 1, max: 1 },
    targetFilter: { min: 1, max: 2, allowSelf: true },
  },
};

// 制衡的 distribute action（select 模式）
const zhihengDistributeAction: SkillActionDef = {
  skillId: '制衡',
  ownerId: 0,
  actionType: 'use',
  label: '制衡',
  prompt: {
    type: 'distribute',
    mode: 'select',
    title: '制衡：选择要弃置的牌（可多选）',
    source: 'handAndEquip',
    minTotal: 1,
    maxTotal: 99,
  },
};

// 仁德的 distribute action（allocate 模式）
const rendeDistributeAction: SkillActionDef = {
  skillId: '仁德',
  ownerId: 0,
  actionType: 'use',
  label: '仁德',
  prompt: {
    type: 'distribute',
    mode: 'allocate',
    title: '仁德：选择要送出的手牌和目标角色',
    source: 'hand',
    minPerTarget: 1,
    maxPerTarget: 99,
    minTotal: 1,
    maxTotal: 99,
    allowSelf: false,
  },
};

describe('enumerateAvailableActions', () => {
  it('出牌阶段枚举手牌中可出的牌，并算出合法目标', () => {
    const view = makeView(0, '出牌', [killCard]);
    const actions = enumerateAvailableActions(view, 0, [killUseAction]);
    expect(actions.length).toBeGreaterThanOrEqual(1);
    const a = actions.find((x) => x.category === 'play');
    expect(a).toBeDefined();
    expect(a!.message.actionType).toBe('use');
    expect(a!.message.params).toHaveProperty('cardId', 'c1');
    expect(a!.validTargets).toContain(1);
  });

  it('非出牌阶段不枚举主动出牌', () => {
    const view = makeView(0, '摸牌', [killCard]);
    const actions = enumerateAvailableActions(view, 0, [killUseAction]);
    expect(actions.find((x) => x.category === 'play')).toBeUndefined();
  });

  it('空手牌不产出牌操作', () => {
    const view = makeView(0, '出牌', []);
    const actions = enumerateAvailableActions(view, 0, [killUseAction]);
    // 空手牌不出牌,但仍可结束出牌阶段
    expect(actions.filter((a) => a.message.actionType !== 'end')).toHaveLength(0);
    expect(actions.find((a) => a.message.actionType === 'end')).toBeDefined();
  });

  // ─── transform 类（武圣/丈八蛇矛） ───

  it('武圣转化：有红色牌时生成 transform action', () => {
    const view = makeView(0, '出牌', [redCard]);
    const actions = enumerateAvailableActions(view, 0, [killUseAction, wushengTransformAction]);
    const tf = actions.filter((x) => x.category === 'transform');
    expect(tf.length).toBeGreaterThanOrEqual(1);
    const a = tf[0];
    expect(a.message.skillId).toBe('杀'); // 主 action 是杀.use
    expect(a.message.actionType).toBe('use');
    // cardId 是影子 id `${原id}#武圣`
    expect(a.message.params).toHaveProperty('cardId', 'c2#武圣');
    // preceding 包含武圣 transform
    expect(a.message.preceding).toHaveLength(1);
    expect(a.message.preceding![0].skillId).toBe('武圣');
    expect(a.message.preceding![0].actionType).toBe('transform');
    expect(a.message.preceding![0].params).toHaveProperty('cardId', 'c2');
    // 合法目标包含 P1
    expect(a.validTargets).toContain(1);
  });

  it('武圣转化：多张红色牌每张各生成一个 action', () => {
    const view = makeView(0, '出牌', [redCard, redCard2]);
    const actions = enumerateAvailableActions(view, 0, [wushengTransformAction]);
    const tf = actions.filter((x) => x.category === 'transform');
    expect(tf).toHaveLength(2);
    const cardIds = tf.map((a) => a.message.params.cardId);
    expect(cardIds).toContain('c2#武圣');
    expect(cardIds).toContain('c3#武圣');
  });

  it('武圣转化：非出牌阶段不枚举', () => {
    const view = makeView(0, '摸牌', [redCard]);
    const actions = enumerateAvailableActions(view, 0, [wushengTransformAction]);
    expect(actions.find((x) => x.category === 'transform')).toBeUndefined();
  });

  // 回归(yrjQ7X):多卡转化(丈八蛇矛)必须为每对匹配手牌生成具体 action——
  // 主 action params.cardId = 影子 id(`${id1}#${id2}#丈八蛇矛`),
  // preceding transform 携带 cardIds=[id1,id2],validTargets 给出合法目标。
  // 旧实现只生成 params={} + 空 validTargets 的描述性 action,agent 无法构造合法消息。
  it('丈八蛇矛转化（多卡）：为每对匹配手牌生成具体 transform action', () => {
    const view = makeView(0, '出牌', [redCard, redCard2]);
    const actions = enumerateAvailableActions(view, 0, [zhangbaTransformAction]);
    const tf = actions.filter((x) => x.category === 'transform');
    expect(tf).toHaveLength(1);
    const a = tf[0];
    expect(a.message.skillId).toBe('杀');
    expect(a.message.params.cardId).toBe('c2#c3#丈八蛇矛');
    expect(a.message.preceding).toEqual([
      { skillId: '丈八蛇矛', actionType: 'transform', params: { cardIds: ['c2', 'c3'] } },
    ]);
    expect(a.validTargets).toEqual([1]);
    expect(a.description).toContain('丈八蛇矛');
  });

  it('丈八蛇矛多卡转化不受装备原料在手牌中的位置影响（真实 DEFAULT_SKILLS）', async () => {
    const { DEFAULT_SKILLS } = await import('../../src/engine/atoms/选将');
    const { registerSkillActions, getActionsForPlayer } = await import('../../src/client/skillActionRegistry');
    clearRegistry();
    await registerSkillActions(0, [...DEFAULT_SKILLS, '丈八蛇矛']);
    const weapon: Card = {
      id: 'weapon',
      name: '青釭剑',
      suit: '♠',
      color: '黑',
      rank: '6',
      type: '装备牌',
      subtype: '武器',
      range: 2,
    };
    for (const hand of [
      [weapon, redCard],
      [redCard, weapon],
    ]) {
      const view = makeView(0, '出牌', hand);
      view.players[0].equipment = { 武器: 'zhangba' };
      view.cardMap.zhangba = { ...weapon, id: 'zhangba', name: '丈八蛇矛', range: 3 };
      const actions = enumerateAvailableActions(view, 0, getActionsForPlayer(0));
      const transformed = actions.filter((action) => action.category === 'transform');
      expect(transformed).toHaveLength(1);
      expect(transformed[0].message.skillId).toBe('杀');
      expect(transformed[0].message.params.cardId).toBe(`${hand[0].id}#${hand[1].id}#丈八蛇矛`);
      expect(transformed[0].validTargets).toEqual([1]);
      const state = createGameState({
        players: [
          { ...makePlayerForEnum({ index: 0, name: 'P0', skills: [...DEFAULT_SKILLS, '丈八蛇矛'] }),
            hand: hand.map((card) => card.id), equipment: { 武器: 'zhangba' } },
          makePlayerForEnum({ index: 1, name: 'P1', skills: [...DEFAULT_SKILLS] }),
        ],
        cardMap: view.cardMap,
        currentPlayerIndex: 0,
        phase: '出牌',
        turn: { round: 1, phase: '出牌', vars: {} },
        config: { timeoutSec: 0 },
      });
      const { registerSkillsFromState, dispatch } = await import('../../src/engine/index');
      await registerSkillsFromState(state);
      const result = await dispatch(state, {
        ...transformed[0].message,
        params: { ...transformed[0].message.params, targets: [1] },
        baseSeq: state.seq,
      });
      expect(result.accepted).toBe(true);
      expect(await result.settle).toBeUndefined();
      expect(state.players[1].health).toBe(3);
      expect(state.players[0].hand).toEqual([]);
    }
    clearRegistry();
  });

  it('丈八蛇矛转化（多卡）：3 张手牌生成 C(3,2)=3 个 transform action', () => {
    const c4: Card = { id: 'c5', name: '桃', suit: '♥', color: '红', rank: '9', type: '基本牌' };
    const view = makeView(0, '出牌', [redCard, redCard2, c4]);
    const actions = enumerateAvailableActions(view, 0, [zhangbaTransformAction]);
    const tf = actions.filter((x) => x.category === 'transform');
    expect(tf).toHaveLength(3);
    // 每个动作的 cardId 与 preceding.cardIds 自洽(顺序一致)
    for (const a of tf) {
      const cardId = a.message.params.cardId as string;
      const cardIds = (a.message.preceding![0].params as { cardIds: string[] }).cardIds;
      expect(cardId).toBe(`${cardIds[0]}#${cardIds[1]}#丈八蛇矛`);
      expect(new Set(cardIds).size).toBe(2);
    }
  });

  // 回归:多卡转化(乱击/界乱击)的产出牌不是杀,主 action 必须由 transform 回调决定。
  // 旧实现把多卡分支的 wrapperName 硬编码为 '杀' → 主 action 恒为 杀.use,
  // 而引擎创建的影子卡名是【万箭齐发】→ 主 action validate 恒拒(不是杀),
  // 乱击/界乱击在浏览器之外的 AI/无头客户端整类不可用。
  it('乱击转化(多卡):主 action 由 transform 回调决定,产出【万箭齐发】', () => {
    const spade1: Card = {
      id: 's1',
      name: '杀',
      suit: '♠',
      color: '黑',
      rank: '5',
      type: '基本牌',
    };
    const spade2: Card = {
      id: 's2',
      name: '闪',
      suit: '♠',
      color: '黑',
      rank: '7',
      type: '基本牌',
    };
    const view = makeView(0, '出牌', [spade1, spade2]);
    const actions = enumerateAvailableActions(view, 0, [luanjiTransformAction]);
    const tf = actions.filter((x) => x.category === 'transform');
    expect(tf).toHaveLength(1);
    const a = tf[0];
    expect(a.message.skillId).toBe('万箭齐发');
    expect(a.message.params.cardId).toBe('s1#s2#乱击');
    expect(a.message.preceding).toEqual([
      { skillId: '乱击', actionType: 'transform', params: { cardIds: ['s1', 's2'] } },
    ]);
    expect(a.description).toContain('万箭齐发');
  });

  // 回归:组合约束(comboFilter)必须在枚举侧生效——乱击要求两张同花色,
  // 旧实现按 C(n,2) 枚举全部组合 → 大量组合被引擎 validate 拒(「乱击需要两张同花色的手牌」),
  // 而 AI 的 pickBestAction 是确定性的,反复挑中同一非法组合就永久空转。
  it('乱击转化(多卡):只枚举同花色组合(comboFilter 生效)', () => {
    const spade: Card = { id: 's1', name: '杀', suit: '♠', color: '黑', rank: '5', type: '基本牌' };
    const heart: Card = { id: 'h1', name: '闪', suit: '♥', color: '红', rank: '7', type: '基本牌' };
    const spade2: Card = {
      id: 's2',
      name: '桃',
      suit: '♠',
      color: '黑',
      rank: '9',
      type: '基本牌',
    };
    const view = makeView(0, '出牌', [spade, heart, spade2]);
    const tf = enumerateAvailableActions(view, 0, [luanjiTransformAction]).filter(
      (x) => x.category === 'transform',
    );
    // C(3,2)=3 组合中只有 ♠+♠ 一对合法
    expect(tf).toHaveLength(1);
    expect(tf[0].message.params.cardId).toBe('s1#s2#乱击');
  });

  it('丈八蛇矛转化(多卡):无 comboFilter 时任意两张都可(不受同花色限制)', () => {
    const spade: Card = { id: 's1', name: '杀', suit: '♠', color: '黑', rank: '5', type: '基本牌' };
    const heart: Card = { id: 'h1', name: '闪', suit: '♥', color: '红', rank: '7', type: '基本牌' };
    const view = makeView(0, '出牌', [spade, heart]);
    const tf = enumerateAvailableActions(view, 0, [zhangbaTransformAction]).filter(
      (x) => x.category === 'transform',
    );
    expect(tf).toHaveLength(1);
  });

  // 回归:多卡转化的产出牌门(与单卡分支对称)。产出牌的 use action 未激活时
  // (桃 需自己已受伤,满血 activeWhen=false)不枚举必拒动作——旧实现多卡分支
  // 既不查 hasUseEntry/产出牌激活状态,目标语义还沿用 transform 自身的 targetFilter。
  it('多卡转化产出不可用牌(满血时的桃) → 不枚举', () => {
    const view = makeView(0, '出牌', [redCard, redCard2]); // health 4/4 满血
    const actions = enumerateAvailableActions(view, 0, [
      dualPeachTransformAction,
      peachUseAction,
    ]);
    expect(actions.filter((x) => x.category === 'transform')).toHaveLength(0);
  });

  it('多卡转化产出可用牌(受伤时的桃) → 枚举,目标语义取产出牌(selfTarget 预填自己)', () => {
    const view = makeView(0, '出牌', [redCard, redCard2]);
    view.players[0].health = 3; // 已受伤 → 桃的 use action 激活
    const actions = enumerateAvailableActions(view, 0, [
      dualPeachTransformAction,
      peachUseAction,
    ]);
    const tf = actions.filter((x) => x.category === 'transform');
    expect(tf).toHaveLength(1);
    const a = tf[0];
    // 主 action = 桃.use,目标语义来自产出牌(selfTarget),而非 transform 的「其他角色」
    expect(a.message.skillId).toBe('桃');
    expect(a.message.actionType).toBe('use');
    expect(a.message.params.cardId).toBe('c2#c3#双桃');
    expect(a.message.params.targets).toEqual([0]); // selfTarget 预填 targets=[自己]
    expect(a.validTargets).toEqual([0]);
    expect(a.message.preceding).toEqual([
      { skillId: '双桃', actionType: 'transform', params: { cardIds: ['c2', 'c3'] } },
    ]);
  });

  // 回归:连环/界连环转化铁索连环。transform action 缺 transform 字段时,
  // enumerateTransformActions 的 wrapperName 退化为 '杀'(默认),主 action 误成杀.use。
  // 补 transform 字段后:主 action=铁索连环.use + preceding=连环.transform。
  it('连环转化:梅花牌生成 transform action,主 action 为铁索连环.use', () => {
    const view = makeView(0, '出牌', [clubCard]);
    const actions = enumerateAvailableActions(view, 0, [chainUseAction, lianhuanTransformAction]);
    const tf = actions.find((x) => x.category === 'transform');
    expect(tf).toBeDefined();
    expect(tf!.message.skillId).toBe('铁索连环');
    expect(tf!.message.actionType).toBe('use');
    expect(tf!.message.params).toHaveProperty('cardId', 'c4#连环');
    expect(tf!.message.preceding).toHaveLength(1);
    expect(tf!.message.preceding![0].skillId).toBe('连环');
    expect(tf!.message.preceding![0].actionType).toBe('transform');
    // allowSelf:合法目标含自己(P0=0)与 P1
    expect(tf!.validTargets).toContain(0);
    expect(tf!.validTargets).toContain(1);
  });

  // ─── distribute 类（制衡/仁德） ───

  it('制衡分配：出牌阶段生成 distribute action（select 模式）', () => {
    const view = makeView(0, '出牌', [killCard, redCard]);
    const actions = enumerateAvailableActions(view, 0, [killUseAction, zhihengDistributeAction]);
    const dist = actions.find((x) => x.category === 'distribute');
    expect(dist).toBeDefined();
    expect(dist!.message.skillId).toBe('制衡');
    expect(dist!.message.actionType).toBe('use');
    expect(dist!.message.params).toHaveProperty('cardIds');
    // message 契约 = 完整的最小合法消息(可直接提交):预填首张牌,agent 可改
    expect(dist!.message.params.cardIds).toEqual([killCard.id]);
    expect(dist!.validTargets).toHaveLength(0); // select 模式无目标
  });

  it('制衡分配：非出牌阶段不枚举', () => {
    const view = makeView(0, '摸牌', [killCard]);
    const actions = enumerateAvailableActions(view, 0, [zhihengDistributeAction]);
    expect(actions.find((x) => x.category === 'distribute')).toBeUndefined();
  });

  it('仁德分配：出牌阶段生成 distribute action（allocate 模式）', () => {
    const view = makeView(0, '出牌', [killCard, redCard]);
    const actions = enumerateAvailableActions(view, 0, [killUseAction, rendeDistributeAction]);
    const dist = actions.find((x) => x.category === 'distribute');
    expect(dist).toBeDefined();
    expect(dist!.message.skillId).toBe('仁德');
    expect(dist!.message.params).toHaveProperty('allocation');
    // message 契约 = 完整的最小合法消息(可直接提交):预填「首张牌交给首个合法目标」
    expect(dist!.message.params.allocation).toEqual([{ target: 1, cardIds: [killCard.id] }]);
    // allowSelf=false → 目标不含自己，只有 P1
    expect(dist!.validTargets).toContain(1);
    expect(dist!.validTargets).not.toContain(0);
  });

  // 回归(界仁德「每次只能交给一名角色」= DistributePrompt.maxTargets:1):
  // 枚举器默认消息是单目标分配,满足上限;maxTargets ≤ 0 时不可分配 → 不生成必拒动作。
  it('界仁德分配:maxTargets=1 产出单目标 allocation,不超上限', () => {
    const jieRende: SkillActionDef = {
      skillId: '界仁德',
      ownerId: 0,
      actionType: 'use',
      label: '界仁德',
      prompt: {
        type: 'distribute',
        mode: 'allocate',
        title: '界仁德：选择要送出的手牌和目标角色',
        source: 'hand',
        minPerTarget: 1,
        maxPerTarget: 99,
        minTotal: 1,
        maxTotal: 99,
        allowSelf: false,
        maxTargets: 1,
      },
    };
    const view = makeView(0, '出牌', [killCard, redCard]);
    const actions = enumerateAvailableActions(view, 0, [jieRende]);
    const dist = actions.find((x) => x.category === 'distribute');
    expect(dist).toBeDefined();
    const allocation = dist!.message.params.allocation as Array<{
      target: number;
      cardIds: string[];
    }>;
    expect(allocation).toEqual([{ target: 1, cardIds: [killCard.id] }]);
    // 候选目标仍给出全部合法座位(每个都是单目标分配的合法目标)
    expect(dist!.validTargets).toEqual([1]);

    const unusable: SkillActionDef = {
      ...jieRende,
      prompt: {
        type: 'distribute',
        mode: 'allocate',
        title: '界仁德：不可分配',
        source: 'hand',
        minPerTarget: 1,
        maxPerTarget: 99,
        minTotal: 1,
        maxTotal: 99,
        allowSelf: false,
        maxTargets: 0,
      },
    };
    expect(
      enumerateAvailableActions(view, 0, [unusable]).filter((x) => x.category === 'distribute'),
    ).toHaveLength(0);
  });

  it('三种类别同时枚举不冲突', () => {
    const view = makeView(0, '出牌', [killCard, redCard]);
    const actions = enumerateAvailableActions(view, 0, [
      killUseAction,
      wushengTransformAction,
      zhihengDistributeAction,
    ]);
    const cats = new Set(actions.map((a) => a.category));
    expect(cats.has('play')).toBe(true);
    expect(cats.has('transform')).toBe(true);
    expect(cats.has('distribute')).toBe(true);
  });

  // ─── end action（结束出牌阶段）───
  it('出牌阶段+当前玩家+无 pending → 包含 end action', () => {
    const view = makeView(0, '出牌', [killCard]);
    const actions = enumerateAvailableActions(view, 0, [killUseAction]);
    const end = actions.find((a) => a.message.actionType === 'end');
    expect(end).toBeDefined();
    expect(end!.message.skillId).toBe('回合管理');
    expect(end!.message.ownerId).toBe(0);
    expect(end!.validTargets).toEqual([]);
    expect(end!.category).toBe('play');
  });

  it('出牌阶段+当前玩家+阻塞 pending → 不包含 end action', () => {
    const view = makeView(0, '出牌', [killCard]);
    view.pending = {
      type: 'awaits',
      atom: {} as never,
      prompt: {} as never,
      target: 0,
      isBlocking: true,
    };
    const actions = enumerateAvailableActions(view, 0, [killUseAction]);
    expect(actions.find((a) => a.message.actionType === 'end')).toBeUndefined();
  });

  it('出牌阶段+当前玩家+非阻塞 pending → 包含 end action', () => {
    const view = makeView(0, '出牌', [killCard]);
    view.pending = {
      type: 'awaits',
      atom: {} as never,
      prompt: {} as never,
      target: 0,
      isBlocking: false,
    };
    const actions = enumerateAvailableActions(view, 0, [killUseAction]);
    expect(actions.find((a) => a.message.actionType === 'end')).toBeDefined();
  });

  it('非当前玩家 → 不包含 end action', () => {
    const view = makeView(1, '出牌', [killCard], /* currentPlayer */ 0);
    const actions = enumerateAvailableActions(view, 1, [killUseAction]);
    expect(actions.find((a) => a.message.actionType === 'end')).toBeUndefined();
  });

  it('非出牌阶段 → 不包含 end action', () => {
    const view = makeView(0, '摸牌', [killCard]);
    const actions = enumerateAvailableActions(view, 0, [killUseAction]);
    expect(actions.find((a) => a.message.actionType === 'end')).toBeUndefined();
  });

  // ─── targetFilter.filter 距离过滤 ───

  it('杀的 validTargets 只包含距离足够的目标（过滤掉距离不够的玩家）', () => {
    const view = makeView3(0, '出牌', [killCard]);
    const actions = enumerateAvailableActions(view, 0, [killUseActionWithFilter]);
    const play = actions.find((x) => x.category === 'play' && x.message.skillId === '杀');
    expect(play).toBeDefined();
    expect(play!.validTargets).toContain(1);
    expect(play!.validTargets).not.toContain(2);
    expect(play!.validTargets).toHaveLength(1);
  });

  it('所有目标都距离不够时，杀不出现在 availableActions 中', () => {
    const view = makeView3(0, '出牌', [killCard]);
    const actions = enumerateAvailableActions(view, 0, [killUseActionAllOutOfRange]);
    const play = actions.find((x) => x.category === 'play' && x.message.skillId === '杀');
    expect(play).toBeUndefined();
  });

  it('武圣转化的 validTargets 也应用距离过滤', () => {
    const view = makeView3(0, '出牌', [redCard]);
    const actions = enumerateAvailableActions(view, 0, [wushengTransformActionWithFilter]);
    const tf = actions.filter((x) => x.category === 'transform');
    expect(tf).toHaveLength(1);
    expect(tf[0].validTargets).toContain(1);
    expect(tf[0].validTargets).not.toContain(2);
  });

  it('武圣转化所有目标都距离不够时，不出现在 availableActions 中', () => {
    const view = makeView3(0, '出牌', [redCard]);
    const actions = enumerateAvailableActions(view, 0, [wushengTransformActionAllOutOfRange]);
    const tf = actions.find((x) => x.category === 'transform');
    expect(tf).toBeUndefined();
  });

  // ─── 铁索连环：可选自己为目标 + 重铸替代出牌 ───
  // bug:此前 headless 枚举硬编码排除自己、且不枚举 recast 类替代动作。

  const chainCard: Card = {
    id: 'c-chain',
    name: '铁索连环',
    suit: '♣',
    color: '黑',
    rank: '3',
    type: '锦囊牌',
  };
  // 铁索连环 use action：targetFilter.allowSelf=true（一至两名角色含自己）
  const chainUseAction: SkillActionDef = {
    skillId: '铁索连环',
    ownerId: 0,
    actionType: 'use',
    label: '铁索连环',
    prompt: {
      type: 'useCardAndTarget',
      title: '铁索连环',
      cardFilter: { filter: (c: Card) => c.name === '铁索连环', min: 1, max: 1 },
      targetFilter: { min: 1, max: 2, allowSelf: true },
    },
  };
  // 铁索连环·重铸 recast action：useCard 型，无目标
  const chainRecastAction: SkillActionDef = {
    skillId: '铁索连环',
    ownerId: 0,
    actionType: 'recast',
    label: '铁索连环·重铸',
    prompt: {
      type: 'useCard',
      title: '铁索连环:重铸',
      cardFilter: { filter: (c: Card) => c.name === '铁索连环', min: 1, max: 1 },
    },
  };

  it('铁索连环 validTargets 含自己（allowSelf）', () => {
    const view = makeView(0, '出牌', [chainCard]);
    const actions = enumerateAvailableActions(view, 0, [chainUseAction]);
    const play = actions.find((x) => x.category === 'play' && x.message.skillId === '铁索连环');
    expect(play).toBeDefined();
    expect(play!.validTargets).toContain(0); // 自己
    expect(play!.validTargets).toContain(1); // 其他玩家
  });

  it('铁索连环·重铸作为替代动作被枚举（actionType=recast）', () => {
    const view = makeView(0, '出牌', [chainCard]);
    const actions = enumerateAvailableActions(view, 0, [chainUseAction, chainRecastAction]);
    const recast = actions.find((x) => x.category === 'play' && x.message.actionType === 'recast');
    expect(recast).toBeDefined();
    expect(recast!.message.skillId).toBe('铁索连环');
    expect(recast!.message.params.cardId).toBe('c-chain');
    expect(recast!.validTargets).toEqual([]); // 重铸无目标
  });

  it('铁索连环·重铸在非出牌阶段不出现', () => {
    const view = makeView(0, '摸牌', [chainCard]);
    const actions = enumerateAvailableActions(view, 0, [chainUseAction, chainRecastAction]);
    expect(actions.find((x) => x.message.actionType === 'recast')).toBeUndefined();
  });

  // 断粮/界断粮:黑色杀同时匹配"杀"(主 use)和"断粮"(转化 use)。
  // 修复前:NON_ALT_ACTION_TYPES 排除 use,断粮不出现在替代动作 → AI/玩家无法用黑杀发动断粮。
  // 修复后:非主 use action 作为替代动作出现,断粮可被枚举。
  const blackSlash: Card = {
    id: 'c-blackspace',
    name: '杀',
    suit: '♠',
    color: '黑',
    rank: '7',
    type: '基本牌',
  };
  const slashUseAction: SkillActionDef = {
    skillId: '杀',
    ownerId: 0,
    actionType: 'use',
    label: '杀',
    prompt: {
      type: 'useCardAndTarget',
      title: '杀',
      cardFilter: { filter: (c: Card) => c.name === '杀', min: 1, max: 1 },
      targetFilter: { min: 1, max: 1 },
    },
  };
  const duanliangUseAction: SkillActionDef = {
    skillId: '界断粮',
    ownerId: 0,
    actionType: 'use',
    label: '界断粮',
    prompt: {
      type: 'useCardAndTarget',
      title: '界断粮',
      cardFilter: {
        filter: (c: Card) => c.color === '黑' && (c.type === '基本牌' || c.type === '装备牌'),
        min: 1,
        max: 1,
      },
      targetFilter: { min: 1, max: 1 },
    },
  };

  it('黑色杀同时匹配杀(主)和断粮(替代):断粮作为替代动作被枚举', () => {
    const view = makeView(0, '出牌', [blackSlash]);
    const actions = enumerateAvailableActions(view, 0, [slashUseAction, duanliangUseAction]);
    // 主 use(杀)出现在 play 类别
    const playKill = actions.find((x) => x.category === 'play' && x.message.skillId === '杀');
    expect(playKill).toBeDefined();
    // 断粮也出现在 play 类别(作为替代 use action)
    const playDuanliang = actions.find(
      (x) => x.category === 'play' && x.message.skillId === '界断粮',
    );
    expect(playDuanliang).toBeDefined();
    expect(playDuanliang!.message.params.cardId).toBe('c-blackspace');
  });

  // ── maxTarget：杀目标数上限提示（方天画戟/天义/界疠火）
  // AI 从 availableActions 读 maxTarget,据此从 validTargets 选不超过此数。
  const fangtianCard: Card = {
    id: 'fty',
    name: '方天画戟',
    suit: '♣',
    color: '黑',
    rank: '4',
    type: '装备牌',
    slashTargetBonusWhenLastCard: 3,
  };

  it('默认杀 maxTarget=1（无方天画戟）', () => {
    const view = makeView3(0, '出牌', [killCard]);
    const actions = enumerateAvailableActions(view, 0, [killUseAction]);
    const play = actions.find((x) => x.category === 'play' && x.message.skillId === '杀');
    expect(play).toBeDefined();
    expect(play!.maxTarget).toBe(1);
  });

  it('方天画戟+最后一张手牌 → maxTarget=3，description 含目标数提示', () => {
    const view = makeView3(0, '出牌', [killCard]); // 手牌仅此一张杀 = 最后一张手牌
    view.players[0].equipment['武器'] = 'fty';
    view.cardMap['fty'] = fangtianCard;
    const actions = enumerateAvailableActions(view, 0, [killUseAction]);
    const play = actions.find((x) => x.category === 'play' && x.message.skillId === '杀');
    expect(play).toBeDefined();
    expect(play!.maxTarget).toBe(3);
    expect(play!.description).toContain('最多3个');
  });

  it('方天画戟但手牌>1张 → maxTarget=1（非最后一张手牌，条件不满足）', () => {
    const view = makeView3(0, '出牌', [killCard, redCard]);
    view.players[0].equipment['武器'] = 'fty';
    view.cardMap['fty'] = fangtianCard;
    const actions = enumerateAvailableActions(view, 0, [killUseAction]);
    const play = actions.find((x) => x.category === 'play' && x.message.skillId === '杀');
    expect(play).toBeDefined();
    expect(play!.maxTarget).toBe(1);
  });

  it('天义拼点赢 → maxTarget=2', () => {
    const view = makeView3(0, '出牌', [killCard, redCard]);
    view.players[0].turnUsage = { '杀/target/天义': 1 };
    const actions = enumerateAvailableActions(view, 0, [killUseAction]);
    const play = actions.find((x) => x.category === 'play' && x.message.skillId === '杀');
    expect(play).toBeDefined();
    expect(play!.maxTarget).toBe(2);
  });

  it('武圣转化杀：无装备 maxTarget=1', () => {
    const view = makeView3(0, '出牌', [redCard]);
    const actions = enumerateAvailableActions(view, 0, [wushengTransformAction]);
    const tf = actions.find((x) => x.category === 'transform');
    expect(tf).toBeDefined();
    expect(tf!.maxTarget).toBe(1);
  });

  it('武圣转化杀：方天画戟+仅1张红牌 → maxTarget=3', () => {
    const view = makeView3(0, '出牌', [redCard]); // 手牌仅此一张红牌
    view.players[0].equipment['武器'] = 'fty';
    view.cardMap['fty'] = fangtianCard;
    const actions = enumerateAvailableActions(view, 0, [wushengTransformAction]);
    const tf = actions.find((x) => x.category === 'transform');
    expect(tf).toBeDefined();
    expect(tf!.maxTarget).toBe(3);
  });
});

// 回归测试：choosePlayer prompt（突袭/select、激将、节命、奋威 等）
//   修复前：兜底分支生成空 params:{} 和空 validTargets:[]，LLM 不知道合法目标
//   修复后：单选逐候选生成独立 respond action；多选生成描述性 action 待 agent 填 targets。
//   candidates（引擎投影层注入，跨进程序列化安全）优先于 filter（跨进程丢失）。
describe('HeadlessGameClient.getAvailableActions() — choosePlayer pending', () => {
  beforeEach(() => {
    clearRegistry();
  });

  it('choosePlayer + filter 排除自己:每个候选生成独立 respond action', () => {
    const hgc = new HeadlessGameClient('ws://localhost:0');
    (hgc as unknown as { _seatIndex: number })._seatIndex = 0;
    const view = makeView3(0, '出牌', []);
    view.pending = {
      type: 'awaits',
      atom: { type: '请求回应', requestType: '突袭/select', target: 0 } as never,
      prompt: {
        type: 'choosePlayer',
        title: '选择突袭目标',
        min: 1,
        max: 1,
        filter: (_v: GameView, target: number) => target !== 0,
      },
      target: 0,
      isBlocking: true,
    };
    (hgc as unknown as { _view: GameView | null })._view = view;

    const actions = hgc.getAvailableActions();
    const respondActions = actions.filter((a) => a.category === 'respond');
    // 单选(max===1):每个候选生成独立 respond action
    expect(respondActions).toHaveLength(2);
    const targets = respondActions
      .map((a) => a.message.params.target as number)
      .sort((x, y) => x - y);
    expect(targets).toEqual([1, 2]); // filter 排除自己(0)
    for (const a of respondActions) {
      const t = a.message.params.target as number;
      expect(a.message.params.targets).toEqual([t]);
      expect(a.validTargets).toEqual([t]);
      expect(a.description).toBe(`选择突袭目标 → P${t}`);
    }
  });

  it('choosePlayer 无 filter:所有存活玩家为合法目标', () => {
    const hgc = new HeadlessGameClient('ws://localhost:0');
    (hgc as unknown as { _seatIndex: number })._seatIndex = 0;
    const view = makeView3(0, '出牌', []);
    view.pending = {
      type: 'awaits',
      atom: { type: '请求回应', requestType: '激将/select', target: 0 } as never,
      prompt: {
        type: 'choosePlayer',
        title: '激将：选择出杀的角色',
        min: 1,
        max: 1,
      },
      target: 0,
      isBlocking: true,
    };
    (hgc as unknown as { _view: GameView | null })._view = view;

    const actions = hgc.getAvailableActions();
    const respondActions = actions.filter((a) => a.category === 'respond');
    // 单选:每个存活玩家(含自己)一个 respond action
    expect(respondActions).toHaveLength(3);
    const targets = respondActions
      .map((a) => a.message.params.target as number)
      .sort((x, y) => x - y);
    expect(targets).toEqual([0, 1, 2]);
  });

  it('choosePlayer:死亡玩家不在 validTargets 中', () => {
    const hgc = new HeadlessGameClient('ws://localhost:0');
    (hgc as unknown as { _seatIndex: number })._seatIndex = 0;
    const view = makeView3(0, '出牌', []);
    view.players[2].alive = false;
    view.pending = {
      type: 'awaits',
      atom: { type: '请求回应', requestType: '节命/select', target: 0 } as never,
      prompt: {
        type: 'choosePlayer',
        title: '节命：选择目标',
        min: 1,
        max: 1,
      },
      target: 0,
      isBlocking: true,
    };
    (hgc as unknown as { _view: GameView | null })._view = view;

    const actions = hgc.getAvailableActions();
    const respondActions = actions.filter((a) => a.category === 'respond');
    // 死亡玩家(2)不在候选:只有 0,1 两个 action
    expect(respondActions).toHaveLength(2);
    const targets = respondActions
      .map((a) => a.message.params.target as number)
      .sort((x, y) => x - y);
    expect(targets).toEqual([0, 1]);
  });

  it('choosePlayer + candidates(引擎注入):多选优先用 candidates 而非 filter', () => {
    const hgc = new HeadlessGameClient('ws://localhost:0');
    (hgc as unknown as { _seatIndex: number })._seatIndex = 0;
    const view = makeView3(0, '出牌', []);
    view.pending = {
      type: 'awaits',
      atom: { type: '请求回应', requestType: '奋威/choose', target: 0 } as never,
      prompt: {
        type: 'choosePlayer',
        title: '奋威:选择要令其无效的目标(可多选)',
        min: 1,
        max: 2,
        // candidates 由引擎投影层注入(filter 跨进程序列化丢失,真实对局拿不到)
        candidates: [1, 2],
        filter: (_v: GameView, target: number) => target !== 0,
      },
      target: 0,
      isBlocking: true,
    };
    (hgc as unknown as { _view: GameView | null })._view = view;

    const actions = hgc.getAvailableActions();
    const respondActions = actions.filter((a) => a.category === 'respond');
    // 多选(max>1):1 个描述性 action,validTargets=candidates,默认 targets=前 min 个
    // (可直接提交的确定性默认值),agent 仍可改 targets
    expect(respondActions).toHaveLength(1);
    expect(respondActions[0].validTargets).toEqual([1, 2]);
    expect(respondActions[0].message.params).toEqual({ targets: [1] });
  });
});

// 回归测试：pickTargetCard prompt（过河拆桥/顺手牵羊/挑衅 选牌）
//   修复前：appendRespondActions 不认识 pickTargetCard，availableActions 只有 skip
//   修复后：为每张装备/判定牌生成 respond 动作，手牌生成盲选动作
describe('HeadlessGameClient.getAvailableActions() — pickTargetCard pending', () => {
  beforeEach(() => {
    clearRegistry();
  });

  it('pickTargetCard：装备+判定+手牌都生成可选动作', () => {
    const hgc = new HeadlessGameClient('ws://localhost:0');
    (hgc as unknown as { _seatIndex: number })._seatIndex = 0;
    (hgc as unknown as { _debugMode: boolean })._debugMode = true;
    const view = makeView3(0, '出牌', []);
    view.pending = {
      type: 'awaits',
      atom: { type: '请求回应', requestType: '过河拆桥_选牌', target: 0 } as never,
      prompt: {
        type: 'pickTargetCard',
        title: '选择弃置的目标牌',
        target: 1,
        equipment: [
          { slot: 'weapon', cardId: 'equip-1', cardName: '诸葛连弩' },
          { slot: 'armor', cardId: 'equip-2', cardName: '八卦阵' },
        ],
        judge: [{ cardId: 'judge-1', cardName: '乐不思蜀' }],
        handCount: 3,
      },
      target: 0,
      isBlocking: true,
    };
    (hgc as unknown as { _view: GameView | null })._view = view;

    const actions = hgc.getAvailableActions();
    const respondActions = actions.filter((a) => a.category === 'respond');
    // 2 装备 + 1 判定 + 3 手牌盲选(每个 handIndex 一个动作) = 6 个动作
    expect(respondActions).toHaveLength(6);

    // 装备动作：zone=equipment, cardId 正确
    const equipActions = respondActions.filter((a) => a.message.params.zone === 'equipment');
    expect(equipActions).toHaveLength(2);
    expect(equipActions[0].message.params.cardId).toBe('equip-1');
    expect(equipActions[1].message.params.cardId).toBe('equip-2');

    // 判定区动作：zone=judge
    const judgeActions = respondActions.filter((a) => a.message.params.zone === 'judge');
    expect(judgeActions).toHaveLength(1);
    expect(judgeActions[0].message.params.cardId).toBe('judge-1');

    // 手牌盲选动作：zone=hand,枚举全部 handIndex(与浏览器/引擎盲选契约一致)
    const handActions = respondActions.filter((a) => a.message.params.zone === 'hand');
    expect(handActions).toHaveLength(3);
    expect(handActions.map((a) => a.message.params.handIndex)).toEqual([0, 1, 2]);
  });

  it('pickTargetCard：只有手牌时生成手牌盲选动作', () => {
    const hgc = new HeadlessGameClient('ws://localhost:0');
    (hgc as unknown as { _seatIndex: number })._seatIndex = 0;
    (hgc as unknown as { _debugMode: boolean })._debugMode = true;
    const view = makeView3(0, '出牌', []);
    view.pending = {
      type: 'awaits',
      atom: { type: '请求回应', requestType: '顺手牵羊_选牌', target: 0 } as never,
      prompt: {
        type: 'pickTargetCard',
        title: '选择获得的目标牌',
        target: 1,
        equipment: [],
        judge: [],
        handCount: 2,
      },
      target: 0,
      isBlocking: true,
    };
    (hgc as unknown as { _view: GameView | null })._view = view;

    const actions = hgc.getAvailableActions();
    const respondActions = actions.filter((a) => a.category === 'respond');
    expect(respondActions).toHaveLength(2);
    expect(respondActions.map((a) => a.message.params.zone)).toEqual(['hand', 'hand']);
    expect(respondActions.map((a) => a.message.params.handIndex)).toEqual([0, 1]);
  });

  it('pickTargetCard：无牌可选时不生成 respond 动作', () => {
    const hgc = new HeadlessGameClient('ws://localhost:0');
    (hgc as unknown as { _seatIndex: number })._seatIndex = 0;
    (hgc as unknown as { _debugMode: boolean })._debugMode = true;
    const view = makeView3(0, '出牌', []);
    view.pending = {
      type: 'awaits',
      atom: { type: '请求回应', requestType: '过河拆桥_选牌', target: 0 } as never,
      prompt: {
        type: 'pickTargetCard',
        title: '选择弃置的目标牌',
        target: 1,
        equipment: [],
        judge: [],
        handCount: 0,
      },
      target: 0,
      isBlocking: true,
    };
    (hgc as unknown as { _view: GameView | null })._view = view;

    const actions = hgc.getAvailableActions();
    const respondActions = actions.filter((a) => a.category === 'respond');
    expect(respondActions).toHaveLength(0);
  });
});

// 回归测试：useCardAndTarget 类回应（界天香选牌+选目标 / 乱武·挑衅·借刀杀人 逼杀）
//   修复前：落入通用 cardFilter 分支，每张牌只带 {cardId}、validTargets:[]，
//   界天香/choose 永远被 validate 拒（需 target），AI 卡死、无法转移伤害。
//   修复后：按 targetFilter 计算 validTargets，agent 可提交 {cardId, target}。
describe('HeadlessGameClient.getAvailableActions() — useCardAndTarget pending', () => {
  beforeEach(() => {
    clearRegistry();
  });

  it('界天香/choose：每张候选牌生成带 validTargets 的 respond action', () => {
    const hgc = new HeadlessGameClient('ws://localhost:0');
    (hgc as unknown as { _seatIndex: number })._seatIndex = 1;
    (hgc as unknown as { _debugMode: boolean })._debugMode = true;
    // 界小乔(P1)持 ♥火攻 + ♠杀(界红颜视为红桃)；刘备(P0)为目标候选
    const hand1: Card[] = [
      { id: '火攻-♥2-109', name: '火攻', suit: '♥', color: '红', rank: '2', type: '锦囊牌' },
      { id: '杀-♠10-47', name: '杀', suit: '♠', color: '黑', rank: '10', type: '基本牌' },
    ];
    const view: GameView = {
      viewer: 1,
      currentPlayerIndex: 0,
      phase: '出牌',
      turn: { round: 8, phase: '出牌', vars: {} },
      players: [
        {
          index: 0,
          name: '刘备',
          character: '刘备',
          health: 4,
          maxHealth: 4,
          alive: true,
          equipment: {},
          skills: [],
          handCount: 1,
          marks: [],
        },
        {
          index: 1,
          name: '界小乔',
          character: '界小乔',
          health: 3,
          maxHealth: 3,
          alive: true,
          equipment: {},
          skills: [],
          handCount: 2,
          hand: hand1,
          marks: [],
        },
      ],
      cardMap: Object.fromEntries(hand1.map((c) => [c.id, c])),
      pending: {
        type: 'awaits',
        atom: { type: '请求回应', requestType: '界天香/choose', target: 1 } as never,
        prompt: {
          type: 'useCardAndTarget',
          title: '界天香:弃一张红桃牌(手牌或装备区),选择一名其他角色',
          cardFilter: {
            filter: () => true, // 跨进程丢失，真实由 candidates 权威
            candidates: ['火攻-♥2-109', '杀-♠10-47'],
            min: 1,
            max: 1,
          },
          targetFilter: {
            min: 1,
            max: 1,
            filter: (_v: GameView, t: number) => t !== 1,
          },
        },
        target: 1,
        isBlocking: true,
      },
      deadline: null,
      deadlineTotalMs: 0,
      log: [],
      settlementStack: [],
    };
    (hgc as unknown as { _view: GameView | null })._view = view;

    const actions = hgc.getAvailableActions();
    const respondActions = actions.filter((a) => a.category === 'respond');
    // 2 张候选牌 → 2 个 respond action
    expect(respondActions).toHaveLength(2);
    for (const a of respondActions) {
      // 每个 action 带 cardId 且合法目标含刘备(0)、排除自己(1)
      expect(typeof a.message.params.cardId).toBe('string');
      expect(a.validTargets).toEqual([0]);
    }
    const cardIds = respondActions.map((a) => a.message.params.cardId as string).sort();
    expect(cardIds).toEqual(['杀-♠10-47', '火攻-♥2-109']);
    // 提供 skip
    expect(actions.some((a) => a.category === 'skip')).toBe(true);
  });
});

// 回归测试：被动 distribute prompt（贯石斧杀被闪抵消后选 2 张弃置强命）
//   Bug4:appendRespondActions 此前无 distribute 分支,落入 info.cardFilter 兜底
//   (deriveCardFilterFromAtom 对 distribute 误推 c.name==='贯石斧',匹配 0 张手牌)
//   → availableActions 只有 skip → AI 永远不发动贯石斧,杀直接被闪抵消。
//   修复后:select 模式生成 贯石斧:respond {cardIds:[2张候选]} distribute action + skip。
//   证据:data/sanguosha-replay-123.json 事件 86→87,贯石斧请求发出 594ms 后即被跳过
//   (autoSkip act-delayed [500,2000]ms 区间,因 canRespond=false)。
describe('HeadlessGameClient.getAvailableActions() — 被动 distribute pending(贯石斧)', () => {
  beforeEach(() => {
    clearRegistry();
  });

  it('贯石斧/select:生成 弃2张强命 respond action(手牌+装备候选)+ skip', () => {
    const hgc = new HeadlessGameClient('ws://localhost:0');
    (hgc as unknown as { _seatIndex: number })._seatIndex = 0;
    const hand: Card[] = [
      { id: 'x1', name: '桃', suit: '♥', color: '红', rank: '3', type: '基本牌' },
      { id: 'x2', name: '桃', suit: '♥', color: '红', rank: '4', type: '基本牌' },
    ];
    const view = makeView3(0, '出牌', hand);
    // P0 装备贯石斧(强命弃牌候选含装备区)
    view.players[0].equipment = { 武器: 'gs' };
    view.cardMap = {
      ...view.cardMap,
      gs: { id: 'gs', name: '贯石斧', suit: '♦', color: '红', rank: '5', type: '装备牌' },
    };
    view.pending = {
      type: 'awaits',
      atom: {
        type: '请求回应',
        requestType: '贯石斧/select',
        target: 0,
      } as GameView['pending'] extends infer P ? (P extends { atom: infer A } ? A : never) : never,
      prompt: {
        type: 'distribute',
        title: '贯石斧:选择 2 张牌弃置强命(不选则不发动)',
        mode: 'select',
        source: 'handAndEquip',
        minTotal: 2,
        maxTotal: 2,
      },
      target: 0,
      isBlocking: true,
    };
    (hgc as unknown as { _view: GameView | null })._view = view;

    const actions = hgc.getAvailableActions();
    const distActions = actions.filter((a) => a.category === 'distribute');
    // 修复前:0 个 distribute(只有 skip);修复后:1 个 贯石斧:respond
    expect(distActions).toHaveLength(1);
    const da = distActions[0];
    expect(da.message.skillId).toBe('贯石斧');
    expect(da.message.actionType).toBe('respond');
    // params.cardIds 留空由 agent/LLM 补全(与主动 distribute 制衡一致)
    expect(Array.isArray(da.message.params.cardIds)).toBe(true);
    // 可选询问:提供 skip(不发动)
    expect(actions.some((a) => a.category === 'skip')).toBe(true);
  });

  it('贯石斧/select:候选不足 minTotal 时不生成 distribute(只 skip)', () => {
    const hgc = new HeadlessGameClient('ws://localhost:0');
    (hgc as unknown as { _seatIndex: number })._seatIndex = 0;
    const hand: Card[] = [
      { id: 'x1', name: '桃', suit: '♥', color: '红', rank: '3', type: '基本牌' },
    ];
    const view = makeView3(0, '出牌', hand);
    view.pending = {
      type: 'awaits',
      atom: {
        type: '请求回应',
        requestType: '贯石斧/select',
        target: 0,
      } as GameView['pending'] extends infer P ? (P extends { atom: infer A } ? A : never) : never,
      prompt: {
        type: 'distribute',
        title: '贯石斧:选择 2 张牌弃置强命(不选则不发动)',
        mode: 'select',
        source: 'handAndEquip',
        minTotal: 2,
        maxTotal: 2,
      },
      target: 0,
      isBlocking: true,
    };
    (hgc as unknown as { _view: GameView | null })._view = view;

    const actions = hgc.getAvailableActions();
    // 手牌仅 1 张 < minTotal 2 → 无法弃 2 张强命,只提供 skip
    expect(actions.filter((a) => a.category === 'distribute')).toHaveLength(0);
    expect(actions.some((a) => a.category === 'skip')).toBe(true);
  });
});

// ─── 非 useCard 型 prompt 的主动技枚举 ─────────────────────────
// 这些主动技的 use action 不需要选中手牌,而是「点按钮 → 提交 params」:
//   confirm(苦肉/缔盟/据守/奇谋/成略/界国色/界焚城/界甘露/界酒诗/乱武 等)
//   selectTarget(挑衅/强袭/反间/攻心/雄乱/界翦灭/界势斩/界解烦/界献州)
//   choosePlayer(激将/界激将)
//   chooseOption(决堰)
// 此前四类 prompt 无任何枚举路径 → 无头客户端/AI 永远看不到这些技能(整类主动技不可用)。

// 苦肉:confirm 型(黄盖)。镜像 engine/skills/苦肉.ts onMount。
const kurouUseAction: SkillActionDef = {
  skillId: '苦肉',
  ownerId: 0,
  actionType: 'use',
  label: '苦肉',
  prompt: { type: 'confirm', title: '苦肉：失去1点体力，然后摸两张牌' },
};

// 挑衅:selectTarget 型(界挑衅/挑衅)。镜像 engine/skills/挑衅.ts onMount。
const tiaoxinUseAction: SkillActionDef = {
  skillId: '挑衅',
  ownerId: 0,
  actionType: 'use',
  label: '挑衅',
  prompt: {
    type: 'selectTarget',
    title: '挑衅:选择一名其他角色(其对你使用杀或你弃置其一张牌)',
    targetFilter: { min: 1, max: 1, filter: (_view: GameView, t: number) => t !== 0 },
  },
};

// 强袭:selectTarget + paramVariants(代价二选一:失去体力/弃武器)。镜像 engine/skills/强袭.ts。
const qiangxiUseAction: SkillActionDef = {
  skillId: '强袭',
  ownerId: 0,
  actionType: 'use',
  label: '强袭',
  prompt: {
    type: 'selectTarget',
    title: '强袭:选择一名本回合未以此法指定过的角色',
    targetFilter: { min: 1, max: 1, filter: (_view: GameView, t: number) => t !== 0 },
    paramVariants: [
      { label: '失去1点体力', params: { cost: 'hp' } },
      { label: '弃一张武器牌', params: { cost: 'discard' } },
    ],
  },
};

// 激将:choosePlayer 型(主公技)。镜像 engine/skills/激将.ts onMount。
const jijiangUseAction: SkillActionDef = {
  skillId: '激将',
  ownerId: 0,
  actionType: 'use',
  label: '激将',
  prompt: {
    type: 'choosePlayer',
    title: '激将:令一名蜀势力角色代为使用杀',
    min: 1,
    max: 1,
    candidates: [1],
  },
};

// 决堰:chooseOption 型(废除装备栏)。镜像 engine/skills/决堰.ts onMount。
const jueyanUseAction: SkillActionDef = {
  skillId: '决堰',
  ownerId: 0,
  actionType: 'use',
  label: '决堰',
  prompt: {
    type: 'chooseOption',
    title: '决堰:选择要废除的装备栏',
    options: [
      { value: '武器', label: '武器栏 — 使用杀的限制次数+3' },
      { value: '防具', label: '防具栏 — 摸三张牌且手牌上限+3' },
    ],
  },
};

// choosePlayer 多选(min=2,镜像「奋威·选至多两名目标」一类):min>1 时逐候选
// 单目标展开每个只带 1 个目标 → 引擎 validate 必拒「目标数不足」。
const multiChoosePlayerUseAction: SkillActionDef = {
  skillId: '双选',
  ownerId: 0,
  actionType: 'use',
  label: '双选',
  prompt: {
    type: 'choosePlayer',
    title: '双选:选择两名角色',
    min: 2,
    max: 2,
    candidates: [1, 2],
  },
};

// selectTarget min=2 + paramVariants(代价二选一,其一需弃武器牌):组合了多选与
// 变体——描述性多选 action 必须携带 cost/cardId,否则提交缺参被引擎恒拒。
const dualTargetVariantUseAction: SkillActionDef = {
  skillId: '双目标',
  ownerId: 0,
  actionType: 'use',
  label: '双目标',
  prompt: {
    type: 'selectTarget',
    title: '双目标:选择两名其他角色(代价二选一)',
    targetFilter: { min: 2, max: 2, filter: (_view: GameView, t: number) => t !== 0 },
    paramVariants: [
      { label: '失去1点体力', params: { cost: 'hp' } },
      {
        label: '弃一张武器牌',
        params: { cost: 'discard' },
        cardFilter: (c: Card) => c.type === '装备牌',
      },
    ],
  },
};

describe('enumerateAvailableActions:非 useCard 型主动技', () => {
  it('confirm 型(苦肉) → 生成 use action,params 为空(与前端 handleSkillAction 一致)', () => {
    const actions = enumerateAvailableActions(makeView(0, '出牌', []), 0, [kurouUseAction]);
    const kurou = actions.filter((a) => a.message.skillId === '苦肉');
    expect(kurou).toHaveLength(1);
    expect(kurou[0].message.actionType).toBe('use');
    expect(kurou[0].message.params).toEqual({});
    expect(kurou[0].validTargets).toEqual([]);
  });

  it('confirm 型:缺省 activeWhen → 非出牌阶段不枚举', () => {
    const actions = enumerateAvailableActions(makeView(0, '摸牌', []), 0, [kurouUseAction]);
    expect(actions.some((a) => a.message.skillId === '苦肉')).toBe(false);
  });

  it('confirm 型:activeWhen 为假(限一次已用) → 不枚举', () => {
    const limited: SkillActionDef = { ...kurouUseAction, activeWhen: () => false };
    const actions = enumerateAvailableActions(makeView(0, '出牌', []), 0, [limited]);
    expect(actions.some((a) => a.message.skillId === '苦肉')).toBe(false);
  });

  it('selectTarget 型(挑衅) → 每个合法目标一个 action(params.target + targets)', () => {
    const actions = enumerateAvailableActions(makeView3(0, '出牌', []), 0, [tiaoxinUseAction]);
    const picked = actions.filter((a) => a.message.skillId === '挑衅');
    expect(picked.map((a) => a.message.params.target)).toEqual([1, 2]);
    // 反间读 params.targets、激将读 params.target → 两者都带上
    expect(picked[0].message.params.targets).toEqual([1]);
    // 单目标 prompt 型 action 各自带自己的目标(validTargets 与 target 一致)
    expect(picked[0].validTargets).toEqual([1]);
    expect(picked[1].validTargets).toEqual([2]);
  });

  it('selectTarget + paramVariants(强袭代价) → 变体×目标,params 含 cost', () => {
    const actions = enumerateAvailableActions(makeView(0, '出牌', []), 0, [qiangxiUseAction]);
    const picked = actions.filter((a) => a.message.skillId === '强袭');
    // 1 个合法目标 × 2 个代价变体
    expect(picked).toHaveLength(2);
    expect(picked.map((a) => a.message.params.cost).sort()).toEqual(['discard', 'hp']);
    expect(picked.every((a) => a.message.params.target === 1)).toBe(true);
  });

  it('choosePlayer 型(激将) → 每个候选一个 action', () => {
    const actions = enumerateAvailableActions(makeView(0, '出牌', []), 0, [jijiangUseAction]);
    const picked = actions.filter((a) => a.message.skillId === '激将');
    expect(picked).toHaveLength(1);
    expect(picked[0].message.params.target).toBe(1);
  });

  // 回归:choosePlayer 且 prompt.min>1 时镜像 selectTarget 的描述性多选分支——
  // 旧实现无条件逐候选一个单目标 action(params:{target,targets:[t]}),
  // 引擎 validate 按 min>1 判「目标数不足」恒拒。
  it('choosePlayer 型 min>1 → 描述性多选 action(validTargets 全集 + minTarget),不再单目标展开', () => {
    const actions = enumerateAvailableActions(makeView3(0, '出牌', []), 0, [
      multiChoosePlayerUseAction,
    ]);
    const picked = actions.filter((a) => a.message.skillId === '双选');
    expect(picked).toHaveLength(1);
    const a = picked[0];
    expect(a.message.params).toEqual({ targets: [1, 2] }); // concrete minimal legal default
    expect(a.validTargets).toEqual([1, 2]);
    expect(a.minTarget).toBe(2);
    expect(a.maxTarget).toBe(2);
    // 单目标展开(params.target)不再出现
    expect(
      actions.some((x) => x.message.skillId === '双选' && x.message.params.target !== undefined),
    ).toBe(false);
  });

  // 回归:selectTarget min>1 的描述性分支此前提前 return,跳过 paramVariants 展开
  // → 组合了多选与代价变体的技能丢必填 cost/cardId,提交恒被 validate 拒。
  it('selectTarget min>1 + paramVariants → 描述性多选 action 仍携带 cost/cardId', () => {
    const weaponCard: Card = {
      id: 'w1',
      name: '诸葛连弩',
      suit: '♣',
      color: '黑',
      rank: '1',
      type: '装备牌',
    };
    const view = makeView3(0, '出牌', [weaponCard]);
    const actions = enumerateAvailableActions(view, 0, [dualTargetVariantUseAction]);
    const picked = actions.filter((a) => a.message.skillId === '双目标');
    // 2 个变体:失去体力(无代价牌) + 弃武器(手中 1 张装备牌)
    expect(picked).toHaveLength(2);
    const byCost = Object.fromEntries(
      picked.map((a) => [a.message.params.cost as string, a]),
    ) as Record<string, (typeof picked)[number]>;
    expect(byCost.hp.message.params).toEqual({ targets: [1, 2], cost: 'hp' });
    expect(byCost.discard.message.params).toEqual({
      targets: [1, 2],
      cost: 'discard',
      cardId: 'w1',
    });
    for (const a of picked) {
      expect(a.validTargets).toEqual([1, 2]);
      expect(a.minTarget).toBe(2);
      expect(a.maxTarget).toBe(2);
    }
  });

  it('chooseOption 型(决堰) → 每个选项一个 action(params.option)', () => {
    const actions = enumerateAvailableActions(makeView(0, '出牌', []), 0, [jueyanUseAction]);
    const picked = actions.filter((a) => a.message.skillId === '决堰');
    expect(picked.map((a) => a.message.params.option)).toEqual(['武器', '防具']);
  });

  // 回归(决堰已废除武器栏):选项级 activeWhen=false 的选项不枚举,但 variantIndex
  // 仍保留其在 options 中的原始下标——浏览器按钮变体按同一序号查激活键(置灰)。
  it('chooseOption 选项级 activeWhen:跳过不满足的选项并保留原始选项下标', () => {
    const action: SkillActionDef = {
      skillId: '决堰',
      ownerId: 0,
      actionType: 'use',
      label: '决堰',
      prompt: {
        type: 'chooseOption',
        title: '决堰:选择要废除的装备栏',
        options: [
          { value: '武器', label: '武器栏', activeWhen: () => false },
          { value: '防具', label: '防具栏', activeWhen: () => true },
        ],
      },
    };
    const details: Array<ActionDetail | undefined> = [];
    const actions = enumerateAvailableActions(
      makeView(0, '出牌', []),
      0,
      [action],
      (entry, detail) => {
        if (entry.message.skillId === '决堰') details.push(detail);
      },
    );
    const picked = actions.filter((a) => a.message.skillId === '决堰');
    expect(picked.map((a) => a.message.params.option)).toEqual(['防具']);
    expect(details).toHaveLength(1);
    expect(details[0]?.variantIndex).toBe(1);
  });

  it('与出牌/分配枚举并存不冲突', () => {
    const hand: Card[] = [
      { id: 'k1', name: '杀', suit: '♠', color: '黑', rank: '7', type: '基本牌' },
    ];
    const actions = enumerateAvailableActions(makeView(0, '出牌', hand), 0, [
      killUseAction,
      kurouUseAction,
      zhihengDistributeAction,
    ]);
    expect(actions.some((a) => a.message.skillId === '杀')).toBe(true);
    expect(actions.some((a) => a.message.skillId === '苦肉')).toBe(true);
    expect(actions.some((a) => a.message.skillId === '制衡')).toBe(true);
  });
});

// ─── 枚举 → 引擎执行(端到端)────────────────────────────────────
// 单测枚举输出不够:枚举出的 message 必须能直接被引擎 validate/execute 接受。
describe('主动技枚举 → 引擎执行', () => {
  it('苦肉:枚举出的 action 直接 dispatch 被接受并生效(失体力+摸两张)', async () => {
    const harness = new SkillTestHarness();
    const cardMap: Record<string, Card> = {
      d1: { id: 'd1', name: '杀', suit: '♠', color: '黑', rank: '7', type: '基本牌' },
      d2: { id: 'd2', name: '闪', suit: '♥', color: '红', rank: '3', type: '基本牌' },
    };
    const state = createGameState({
      players: [
        makePlayerForEnum({ index: 0, name: '黄盖', skills: ['苦肉'] }),
        makePlayerForEnum({ index: 1, name: 'P1' }),
      ],
      cardMap,
      currentPlayerIndex: 0,
      phase: '出牌',
      turn: { round: 1, phase: '出牌', vars: {} },
    });
    state.zones = { deck: ['d1', 'd2'], discardPile: [], processing: [] };
    await harness.setup(state);

    const view = buildView(state, 0);
    const actions = enumerateAvailableActions(
      view,
      0,
      harness.player(0).availableActions(),
    );
    const kurou = actions.find((a) => a.message.skillId === '苦肉');
    if (!kurou) throw new Error('苦肉 action missing');
    await dispatchAndWait(state, { ...kurou.message, baseSeq: state.seq });
    expect(state.players[0].health).toBe(3); // 失去 1 点体力
    expect(state.players[0].hand).toEqual(expect.arrayContaining(['d1', 'd2'])); // 摸两张
  });
});

// ─── 转化技回应窗口(询问闪/询问杀/广播无懈)────────────────────
// 回归根因:enumerateTransformActions 的回应分支只认「被询问杀」(询问杀 /
// 请求回应 杀/respondKill),且要求转化后牌名 === '杀',还只接受 useCardAndTarget 型 prompt
// → 倾国(黑牌当闪,useCard prompt)/龙胆(杀当闪)/看破(黑牌当无懈)在各自回应窗口里
// 拿不到任何动作,AI 只能 skip(核心防御技整类失效)。
describe('enumerateAvailableActions:转化技回应窗口', () => {
  // 倾国:黑牌当闪(useCard prompt + transform)。镜像 engine/skills/倾国.ts onMount。
  const qingguoTransform: SkillActionDef = {
    skillId: '倾国',
    ownerId: 0,
    actionType: 'transform',
    label: '倾国',
    prompt: {
      type: 'useCard',
      title: '倾国:将一张黑色手牌当闪使用或打出',
      cardFilter: { filter: (c: Card) => c.color === '黑', min: 1, max: 1 },
    },
    transform: (c: Card) => ({ name: '闪', sourceCardId: c.id, fromSkill: '倾国' }),
    activeWhen: (ctx) => {
      const slot = ctx.view.pending;
      if (!slot) return false;
      if ((slot.atom as { type: string }).type !== '询问闪') return false;
      if (slot.target !== ctx.perspectiveIdx) return false;
      const p = ctx.view.players[ctx.perspectiveIdx];
      return p?.hand?.some((c) => c.color === '黑') ?? false;
    },
  };

  // 龙胆:杀当闪(useCardAndTarget prompt + transform)。镜像 engine/skills/龙胆.ts。
  const longdanTransform: SkillActionDef = {
    skillId: '龙胆',
    ownerId: 0,
    actionType: 'transform',
    label: '龙胆',
    prompt: {
      type: 'useCardAndTarget',
      title: '龙胆:将一张杀当闪使用或打出',
      cardFilter: { filter: (c: Card) => c.name === '杀', min: 1, max: 1 },
      targetFilter: { min: 1, max: 1 },
    },
    transform: (c: Card) => ({ name: '闪', sourceCardId: c.id, fromSkill: '龙胆' }),
    activeWhen: (ctx) => {
      const slot = ctx.view.pending;
      if (!slot) return false;
      if ((slot.atom as { type: string }).type !== '询问闪') return false;
      if (slot.target !== ctx.perspectiveIdx) return false;
      const p = ctx.view.players[ctx.perspectiveIdx];
      return p?.hand?.some((c) => c.name === '杀') ?? false;
    },
  };

  /** 被杀指定 → 询问闪 的 view(手牌由调用方给)。 */
  function dodgeView(hand: Card[]): GameView {
    const view = makeView(0, '出牌', hand, 1);
    view.pending = {
      type: 'awaits',
      atom: { type: '询问闪', target: 0, source: 1 } as never,
      prompt: {
        type: 'useCard',
        title: '请打出闪',
        cardFilter: { filter: (c: Card) => c.name === '闪', min: 1, max: 1 },
      },
      target: 0,
      isBlocking: true,
      totalMs: 50000,
    };
    return view;
  }

  it('询问闪 + 倾国(黑牌当闪) → 生成 闪.respond + preceding transform', () => {
    const black: Card = { id: 'k1', name: '杀', suit: '♠', color: '黑', rank: '7', type: '基本牌' };
    const actions = enumerateAvailableActions(dodgeView([black]), 0, [qingguoTransform]);
    const resp = actions.filter((a) => a.message.actionType === 'respond');
    expect(resp).toHaveLength(1);
    expect(resp[0].message.skillId).toBe('闪');
    expect(resp[0].message.params.cardId).toBe('k1#倾国');
    expect(resp[0].message.preceding).toEqual([
      { skillId: '倾国', actionType: 'transform', params: { cardId: 'k1' } },
    ]);
  });

  it('询问闪 + 龙胆(杀当闪) → 同样生成 闪.respond(useCardAndTarget 型转化)', () => {
    const kill: Card = { id: 'k2', name: '杀', suit: '♥', color: '红', rank: '5', type: '基本牌' };
    const actions = enumerateAvailableActions(dodgeView([kill]), 0, [longdanTransform]);
    const resp = actions.filter((a) => a.message.actionType === 'respond');
    expect(resp).toHaveLength(1);
    expect(resp[0].message.skillId).toBe('闪');
    expect(resp[0].message.params.cardId).toBe('k2#龙胆');
  });

  it('询问闪 + 手中无黑牌(倾国 inactive) → 不生成转化回应', () => {
    const red: Card = { id: 'r1', name: '闪', suit: '♥', color: '红', rank: '3', type: '基本牌' };
    const actions = enumerateAvailableActions(dodgeView([red]), 0, [qingguoTransform]);
    expect(actions.filter((a) => a.message.actionType === 'respond')).toHaveLength(0);
  });

  it('回归:询问杀 + 武圣(红牌当杀)仍生成 杀.respond(泛化未破坏原路径)', () => {
    const red: Card = { id: 'c1', name: '闪', suit: '♥', color: '红', rank: 'A', type: '基本牌' };
    const view = makeView(0, '出牌', [red], 1);
    view.pending = {
      type: 'awaits',
      atom: { type: '询问杀', target: 0, source: 1 } as never,
      prompt: {
        type: 'useCard',
        title: '请打出杀',
        cardFilter: { filter: (c: Card) => c.name === '杀', min: 1, max: 1 },
      },
      target: 0,
      isBlocking: true,
      totalMs: 50000,
    };
    const wusheng: SkillActionDef = {
      skillId: '武圣',
      ownerId: 0,
      actionType: 'transform',
      label: '武圣',
      prompt: {
        type: 'useCardAndTarget',
        title: '武圣:将一张红色牌当杀使用或打出',
        cardFilter: { filter: (c: Card) => c.color === '红', min: 1, max: 1 },
        targetFilter: { min: 1, max: 1 },
      },
      transform: (c: Card) => ({ name: '杀', sourceCardId: c.id, fromSkill: '武圣' }),
      activeWhen: (ctx) => {
        const slot = ctx.view.pending;
        if (!slot) return false;
        if ((slot.atom as { type: string }).type !== '询问杀') return false;
        if (slot.target !== ctx.perspectiveIdx) return false;
        const p = ctx.view.players[ctx.perspectiveIdx];
        return p?.hand?.some((c) => c.color === '红') ?? false;
      },
    };
    const actions = enumerateAvailableActions(view, 0, [wusheng]);
    const resp = actions.filter((a) => a.message.actionType === 'respond');
    expect(resp).toHaveLength(1);
    expect(resp[0].message.skillId).toBe('杀');
    expect(resp[0].message.params.cardId).toBe('c1#武圣');
  });

  // 回归:多卡转化技同样要能「当杀打出」——决斗/南蛮入侵 的 询问杀 窗口里,
  // 主 action 必须是 杀.respond(无目标),而非 杀.use。
  // 旧实现多卡分支整段缺少回应路径 → 引擎 validate 拒「不是你的回合」,
  // 丈八蛇矛/界父魂 无法用两张牌代杀回应(浏览器 handleTransformPlay 有 respond 分支,
  // 只有无头/AI 客户端整类不可用)。
  const zhangbaRespondTransform: SkillActionDef = {
    skillId: '丈八蛇矛',
    ownerId: 0,
    actionType: 'transform',
    label: '丈八蛇矛',
    prompt: {
      type: 'useCardAndTarget',
      title: '选择 2 张手牌当杀使用',
      cardFilter: { filter: () => true, min: 2, max: 2 },
      targetFilter: { min: 1, max: 1 },
    },
    transform: (c: Card) => ({ name: '杀', sourceCardId: c.id, fromSkill: '丈八蛇矛' }),
    activeWhen: (ctx) => {
      const slot = ctx.view.pending;
      if (!slot) return false;
      if ((slot.atom as { type: string }).type !== '询问杀') return false;
      if (slot.target !== ctx.perspectiveIdx) return false;
      return (ctx.view.players[ctx.perspectiveIdx]?.hand?.length ?? 0) >= 2;
    },
  };

  /** 被要求打出杀 → 询问杀 的 view(手牌由调用方给)。 */
  function askKillView(hand: Card[]): GameView {
    const view = makeView(0, '出牌', hand, 1);
    view.pending = {
      type: 'awaits',
      atom: { type: '询问杀', target: 0, source: 1 } as never,
      prompt: {
        type: 'useCard',
        title: '请打出一张杀',
        cardFilter: { filter: (c: Card) => c.name === '杀', min: 1, max: 1 },
      },
      target: 0,
      isBlocking: true,
      totalMs: 50000,
    };
    return view;
  }

  it('询问杀 + 丈八蛇矛(2 张手牌当杀) → 生成 杀.respond + preceding cardIds', () => {
    const a: Card = { id: 'a1', name: '闪', suit: '♥', color: '红', rank: '3', type: '基本牌' };
    const b: Card = { id: 'b1', name: '桃', suit: '♦', color: '红', rank: '4', type: '基本牌' };
    const actions = enumerateAvailableActions(askKillView([a, b]), 0, [zhangbaRespondTransform]);
    const tf = actions.filter((x) => x.category === 'transform');
    expect(tf).toHaveLength(1);
    expect(tf[0].message.skillId).toBe('杀');
    expect(tf[0].message.actionType).toBe('respond');
    expect(tf[0].message.params.cardId).toBe('a1#b1#丈八蛇矛');
    expect(tf[0].message.preceding).toEqual([
      { skillId: '丈八蛇矛', actionType: 'transform', params: { cardIds: ['a1', 'b1'] } },
    ]);
    // 回应路径无目标
    expect(tf[0].validTargets).toEqual([]);
  });

  it('询问杀 + 乱击(2 张同花色 → 万箭齐发) → 不生成回应动作(产出牌非请求牌)', () => {
    const s1: Card = { id: 's1', name: '杀', suit: '♠', color: '黑', rank: '5', type: '基本牌' };
    const s2: Card = { id: 's2', name: '闪', suit: '♠', color: '黑', rank: '7', type: '基本牌' };
    const luanjiRespond: SkillActionDef = {
      ...zhangbaRespondTransform,
      skillId: '乱击',
      label: '乱击',
      transform: (c: Card) => ({ name: '万箭齐发', sourceCardId: c.id, fromSkill: '乱击' }),
    };
    const actions = enumerateAvailableActions(askKillView([s1, s2]), 0, [luanjiRespond]);
    expect(actions.filter((x) => x.category === 'transform')).toHaveLength(0);
  });
});

// 求桃无牌型救援(界醇醪 移醇当酒):respondFor='桃/求桃' 且无 cardFilter 的 confirm 型
// respond —— 不选牌、直接提交空 params;是否枚举由 activeWhen(读 view marks 的醇数)判定。
describe('appendRespondActions:求桃无牌型救援(界醇醪)', () => {
  const CHUN_PREFIX = '醇醪/醇:';
  const CHUN_USED_ID = '醇醪/本轮已用';

  function chunView(chunCount: number, usedThisRound = 0): GameView {
    const view = makeView(0, '出牌', []);
    view.turn.round = 1;
    view.players[0].marks = [
      ...Array.from({ length: chunCount }, (_, i) => ({
        id: `${CHUN_PREFIX}sc${i}`,
        scope: 0,
        payload: { cardId: `sc${i}` },
      })),
      ...(usedThisRound > 0
        ? [{ id: CHUN_USED_ID, scope: 0, payload: { round: 1, used: usedThisRound } }]
        : []),
    ];
    view.pending = {
      type: 'awaits',
      atom: { type: '请求回应', requestType: '桃/求桃', target: 0 } as never,
      prompt: {
        type: 'useCard',
        title: 'P1 濒死,使用桃/酒救援',
        cardFilter: {
          filter: (c: Card) => c.name === '桃' || c.name === '酒',
          min: 1,
          max: 1,
        },
      },
      target: 0,
      isBlocking: true,
      totalMs: 50000,
    };
    return view;
  }

  /** 与 界醇醪 onMount 同源:marks 中醇数 ≥ X(=本轮已用+1)时才激活。 */
  const chunRespond: SkillActionDef = {
    skillId: '界醇醪',
    ownerId: 0,
    actionType: 'respond',
    label: '醇醪',
    respondFor: '桃/求桃',
    prompt: {
      type: 'confirm',
      title: '醇醪:移去 X 张"醇"视为一张【酒】救援?',
      confirmLabel: '移醇当酒',
    },
    activeWhen: (ctx) => {
      const p = ctx.view.players[ctx.perspectiveIdx];
      if (!p) return false;
      const chun = p.marks.filter((m) => m.id.startsWith(CHUN_PREFIX)).length;
      const used = p.marks.find((m) => m.id === CHUN_USED_ID)?.payload as
        | { round?: number; used?: number }
        | undefined;
      const usedNow = used?.round === ctx.view.turn.round ? (used.used ?? 0) : 0;
      return chun >= usedNow + 1;
    },
  };

  it('醇数足够 → 枚举出空 params 的 respond;醇数不足 → 不枚举且保留 skip', () => {
    const enoughView = chunView(1);
    const enough = enumerateAvailableActions(enoughView, 0, [chunRespond]);
    appendRespondActions(enoughView, [chunRespond], enough, 0);
    const rescued = enough.filter(
      (a) => a.message.skillId === '界醇醪' && a.message.actionType === 'respond',
    );
    expect(rescued).toHaveLength(1);
    expect(rescued[0].message.params).toEqual({});
    expect(rescued[0].category).toBe('respond');
    // 求桃非强制:可选跳过仍在
    expect(enough.some((a) => a.category === 'skip')).toBe(true);

    // X=2(本轮已用 1 次)但只有 1 枚醇 → 不足
    const shortView = chunView(1, 1);
    const short = enumerateAvailableActions(shortView, 0, [chunRespond]);
    appendRespondActions(shortView, [chunRespond], short, 0);
    expect(short.some((a) => a.message.skillId === '界醇醪')).toBe(false);
    expect(short.some((a) => a.category === 'skip')).toBe(true);
  });
});

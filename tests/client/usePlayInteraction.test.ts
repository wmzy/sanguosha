// @vitest-environment jsdom
// usePlayInteraction hook 行为测试。
// 来源:debug 模式下制衡选牌状态在回合超时切换玩家后未清除的 bug 修复。
// 归并建议:此文件是 client 出牌交互状态机 hook 的测试基座,
//   后续 transformMode/distribute/选牌等相关回归均应追加到此处,勿再为单个 bug 新建孤岛文件。
import { act, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { createElement } from 'react';
import { describe, it, expect, vi } from 'vitest';
import { usePlayInteraction } from '@/hooks/usePlayInteraction';
import type { PlayInteractionParams, PlayInteractionResult } from '@/hooks/usePlayInteraction';
import { EquipColumn } from '@/components/EquipColumn';
import { GameViewProvider, type GameViewCtxValue } from '@/components/GameViewCtx';
import { defaultPlayActive } from '@engine/rules/action-active';
import type { SkillActionDef } from '@/skillActionRegistry';
import type { Card, DistributePrompt, GameView, Json, PendingView } from '@engine/types';
import { makeCard as sharedMakeCard, makePlayer } from '../engine-harness';
import {
  buildView,
  dispatch as engineDispatch,
  registerSkillsFromState,
  validateClientMessage,
} from '../../src/engine/index';
import { createGameState } from '../../src/engine/types';
import { resolvePendingRespond } from '../../src/gameview/pendingRespond';
import { getSkillModule } from '../../src/engine/skills/lifecycle';
import type { FrontendAPI } from '../../src/engine/types';
import '../../src/engine/atoms';

describe('usePlayInteraction · 跨 JSON 目标约束', () => {
  it('强制出杀只提交指定目标并支持牌关联多目标上限', () => {
    const send = vi.fn();
    const view = makePlayView();
    view.players.push({ ...view.players[1], index: 2, name: 'P2' });
    const pending: PendingView = {
      type: 'awaits', target: 0, isBlocking: true,
      atom: { type: '请求回应', requestType: '借刀杀人/出杀', target: 0 } as PendingView['atom'],
      prompt: {
        type: 'useCardAndTarget', title: '借刀杀人',
        cardFilter: { candidates: [KILL_CARD.id], min: 1, max: 1 },
        targetFilter: { min: 1, max: 3, candidates: [1, 2], required: [2], maxByCard: { [KILL_CARD.id]: 1 } },
      },
    };
    const { result } = renderPlay(makePlayParams({
      view, pending, perspectiveHand: [KILL_CARD], isPerspectiveAwaiting: true,
      skillActions: [],
      pendingRespondInfo: { skillId: '借刀杀人', cardFilter: (card) => card.name === '杀' }, send,
    }));
    act(() => result.current.handleCardClick(KILL_CARD));
    act(() => result.current.handleTargetClick('P1'));
    expect(result.current.respondTargetReady).toBe(false);
    act(() => result.current.handlePlayRespond());
    expect(send).not.toHaveBeenCalled();
    act(() => result.current.handleTargetClick('P2'));
    expect(result.current.respondTargetReady).toBe(true);
    act(() => result.current.handlePlayRespond());
    expect(send).toHaveBeenCalledWith('借刀杀人', 'respond', { cardId: KILL_CARD.id, targets: [2] });
  });

  it('完整有序槽位用 targets 数组提交且重新选择前槽清除后槽', () => {
    const send = vi.fn();
    const { result } = renderPlay(makePlayParams({
      view: makePlayView({ p1Weapon: 'weapon' }), skillActions: [borrowSwordAction()],
      perspectiveHand: [BORROW_CARD], send,
    }));
    act(() => result.current.handleCardClick(BORROW_CARD));
    act(() => result.current.handleTargetClick('P1'));
    act(() => result.current.handleTargetClick('P0'));
    act(() => result.current.handlePlayCard());
    expect(send).toHaveBeenCalledWith('借刀杀人', 'use', { cardId: BORROW_CARD.id, targets: [1, 0] });
  });
});

// ─── 测试夹具 ───

/** 制衡 action(与 engine/skills/制衡.ts onMount 声明同源):
 *  activeWhen = 出牌阶段 + 当前视角回合 + 无阻塞 pending + 本回合未用过制衡。 */
function makeZhihengAction(): SkillActionDef {
  return {
    skillId: '制衡',
    ownerId: 0,
    actionType: 'use',
    label: '制衡',
    style: 'primary',
    prompt: {
      type: 'distribute',
      mode: 'select',
      title: '制衡：选择要弃置的牌（可多选）',
      source: 'handAndEquip',
      minTotal: 1,
      maxTotal: 99,
    },
    activeWhen: (ctx) =>
      defaultPlayActive(ctx) &&
      !ctx.view.players[ctx.perspectiveIdx]?.turnUsage?.['制衡/usedThisTurn'],
  };
}

/** 最小合法 GameView。currentPlayerIndex 控制回合归属,phase 控制阶段,
 *  players[0].turnUsage 控制制衡是否已用。 */
function makeView(currentPlayerIndex: number, p0TurnUsage?: Record<string, Json>): GameView {
  return {
    viewer: 0,
    currentPlayerIndex,
    phase: '出牌',
    turn: { round: 1, phase: '出牌', vars: {} },
    players: [
      {
        index: 0,
        name: 'P0',
        character: '孙权',
        health: 4,
        maxHealth: 4,
        alive: true,
        equipment: {},
        skills: ['制衡'],
        handCount: 4,
        hand: [],
        marks: [],
        turnUsage: p0TurnUsage ?? {},
      },
      {
        index: 1,
        name: 'P1',
        character: 'X',
        health: 4,
        maxHealth: 4,
        alive: true,
        equipment: {},
        skills: [],
        handCount: 4,
        marks: [],
      },
    ],
    cardMap: {},
    pending: null,
    deadline: null,
    deadlineTotalMs: 0,
    log: [],
    settlementStack: [],
  };
}

function makeParams(
  view: GameView,
  skillActions: SkillActionDef[],
  perspectiveIdx = 0,
): PlayInteractionParams {
  return {
    view,
    perspectiveIdx,
    perspectiveHand: [] as Card[],
    skillActions,
    pending: null,
    isDiscardPhase: false,
    discardMin: 0,
    discardMax: 0,
    isPerspectiveAwaiting: false,
    pendingRespondInfo: null,
    broadcastKey: '',
    markBroadcastSkipped: () => {},
    pendingTargetIdx: -1,
    send: () => {},
    handListRef: { current: null },
  };
}

const ZHIHENG_PROMPT: DistributePrompt = {
  type: 'distribute',
  mode: 'select',
  title: '制衡：选择要弃置的牌（可多选）',
  source: 'handAndEquip',
  minTotal: 1,
  maxTotal: 99,
};

describe('usePlayInteraction · distribute(主动技)选牌状态自动取消', () => {
  it('回合切换(出牌窗口超时→引擎结束回合)后清除制衡选牌状态', () => {
    const action = makeZhihengAction();
    const { result, rerender } = renderHook(
      ({ view }) => usePlayInteraction(true, true, makeParams(view, [action])),
      { initialProps: { view: makeView(0) } },
    );

    // 玩家点制衡按钮 → 进入选牌状态
    act(() => {
      result.current.setDistributeMode({
        skillId: '制衡',
        actionType: 'use',
        prompt: ZHIHENG_PROMPT,
      });
    });
    expect(result.current.distributeMode).not.toBeNull();
    expect(result.current.isDistributeActive).toBe(true);

    // 出牌窗口超时:引擎结束回合,currentPlayerIndex 切到下一玩家
    rerender({ view: makeView(1) });

    // action 失活 → 自动清除,UI 不再卡在制衡待选牌
    expect(result.current.distributeMode).toBeNull();
    expect(result.current.isDistributeActive).toBe(false);
  });

  it('debug 切换视角到非当前回合玩家后清除制衡选牌状态', () => {
    const action = makeZhihengAction();
    const { result, rerender } = renderHook(
      ({ view, perspectiveIdx }) =>
        usePlayInteraction(true, true, makeParams(view, [action], perspectiveIdx)),
      { initialProps: { view: makeView(0), perspectiveIdx: 0 } },
    );

    act(() => {
      result.current.setDistributeMode({
        skillId: '制衡',
        actionType: 'use',
        prompt: ZHIHENG_PROMPT,
      });
    });
    expect(result.current.isDistributeActive).toBe(true);

    // debug 模式切到 P1 视角:perspectiveIdx=1 不再是 currentPlayerIndex=0
    rerender({ view: makeView(0), perspectiveIdx: 1 });

    expect(result.current.distributeMode).toBeNull();
    expect(result.current.isDistributeActive).toBe(false);
  });

  it('action 仍 active 时不误清除选牌状态(手牌/view 更新)', () => {
    const action = makeZhihengAction();
    const { result, rerender } = renderHook(
      ({ view }) => usePlayInteraction(true, true, makeParams(view, [action])),
      { initialProps: { view: makeView(0) } },
    );

    act(() => {
      result.current.setDistributeMode({
        skillId: '制衡',
        actionType: 'use',
        prompt: ZHIHENG_PROMPT,
      });
    });
    // 仍是 P0 出牌阶段(只是手牌/view 抖动)→ 选牌状态保留
    rerender({ view: makeView(0) });
    expect(result.current.distributeMode).not.toBeNull();
    expect(result.current.isDistributeActive).toBe(true);
  });

  it('技能 action 被卸载(skillActions 不再含该 action)时清除选牌状态', () => {
    const action = makeZhihengAction();
    const { result, rerender } = renderHook(
      ({ view, actions }) => usePlayInteraction(true, true, makeParams(view, actions)),
      { initialProps: { view: makeView(0), actions: [action] } },
    );

    act(() => {
      result.current.setDistributeMode({
        skillId: '制衡',
        actionType: 'use',
        prompt: ZHIHENG_PROMPT,
      });
    });
    expect(result.current.isDistributeActive).toBe(true);

    // 技能被卸载(如换将)→ skillActions 不含制衡 action
    rerender({ view: makeView(0), actions: [] });

    expect(result.current.distributeMode).toBeNull();
    expect(result.current.isDistributeActive).toBe(false);
  });
});

// ─── 出牌模式(派生量 + handlers)测试夹具 ───
// 以下 describe 聚焦 usePlayInteraction 尚未覆盖的分支:playButtonState 派生、
// handleCardClick/handlePlayCard/handleTargetClick/handleRespond/handleSkillAction、
// 转化模式、distribute 选牌/提交、弃牌确认、回合结束。

/** 构造卡牌(默认杀),允许覆盖字段。 */
function makeCard(partial: Partial<Card> & { id: string }): Card {
  return { ...sharedMakeCard(partial.id, '杀', '♠', '7', '基本牌', '杀'), ...partial };
}

const KILL_CARD = makeCard({ id: 'c-kill', name: '杀', subtype: '杀' });
const PEACH_CARD = makeCard({ id: 'c-peach', name: '桃', subtype: '桃' });
const SHAN_CARD = makeCard({ id: 'c-shan', name: '闪', subtype: '闪' });
const TRICK_CARD = makeCard({
  id: 'c-trick',
  name: '无中生有',
  type: '锦囊牌',
  trickSubtype: '普通锦囊',
});
const DELAY_TRICK_CARD = makeCard({
  id: 'c-delay',
  name: '乐不思蜀',
  type: '锦囊牌',
  trickSubtype: '延时锦囊',
});
const BORROW_CARD = makeCard({
  id: 'c-borrow',
  name: '借刀杀人',
  type: '锦囊牌',
  trickSubtype: '普通锦囊',
});
const CHAIN_CARD = makeCard({
  id: 'c-chain',
  name: '铁索连环',
  type: '锦囊牌',
  trickSubtype: '普通锦囊',
});
const RED_CARD_A = makeCard({ id: 'c-red-a', name: '闪', color: '红' });
const RED_CARD_B = makeCard({ id: 'c-red-b', name: '火杀', color: '红', subtype: '杀' });
const CLUB_CARD = makeCard({ id: 'c-club', name: '杀', suit: '♣', color: '黑' });

/** 杀 use action:需选存活目标 */
function killUseAction(ownerId = 0): SkillActionDef {
  return {
    skillId: '杀',
    ownerId,
    actionType: 'use',
    label: '杀',
    prompt: {
      type: 'useCardAndTarget',
      title: '出杀',
      cardFilter: { filter: (c) => c.name === '杀', min: 1, max: 1 },
      targetFilter: { min: 1, max: 1, filter: (v, i) => v.players[i]?.alive === true },
    },
  };
}

/** 桃 use action:自动以自己为目标(selfTarget) */
function peachUseAction(ownerId = 0): SkillActionDef {
  return {
    skillId: '桃',
    ownerId,
    actionType: 'use',
    label: '桃',
    prompt: {
      type: 'useCardAndTarget',
      title: '出桃',
      cardFilter: { filter: (c) => c.name === '桃', min: 1, max: 1 },
      targetFilter: { min: 1, max: 1 },
      selfTarget: true,
    },
  };
}

/** 无目标 use action(无中生有):useCard prompt,无 targetFilter */
function trickNoTargetAction(ownerId = 0): SkillActionDef {
  return {
    skillId: '无中生有',
    ownerId,
    actionType: 'use',
    label: '无中生有',
    prompt: {
      type: 'useCard',
      title: '无中生有',
      cardFilter: { filter: (c) => c.name === '无中生有', min: 1, max: 1 },
    },
  };
}

/** 乐不思蜀(延时锦囊)use action:需目标,出牌参数为单数 target 字段 */
function delayTrickAction(ownerId = 0): SkillActionDef {
  return {
    skillId: '乐不思蜀',
    ownerId,
    actionType: 'use',
    label: '乐不思蜀',
    prompt: {
      type: 'useCardAndTarget',
      title: '乐不思蜀',
      cardFilter: { filter: (c) => c.name === '乐不思蜀', min: 1, max: 1 },
      targetFilter: { min: 1, max: 1, filter: (v, i) => v.players[i]?.alive === true },
    },
  };
}

/** 借刀杀人 use action:多槽位目标(slots[2],A 须持武器 + B 任意) */
function borrowSwordAction(ownerId = 0): SkillActionDef {
  return {
    skillId: '借刀杀人',
    ownerId,
    actionType: 'use',
    label: '借刀杀人',
    prompt: {
      type: 'useCardAndTarget',
      title: '借刀杀人',
      cardFilter: { filter: (c) => c.name === '借刀杀人', min: 1, max: 1 },
      targetFilter: {
        min: 1,
        max: 2,
        slots: [
          { label: 'A', filter: (v, i) => !!v.players[i]?.equipment?.['武器'] },
          { label: 'B', filter: () => true },
        ],
      },
    },
  };
}

/** 铁索连环 use action:多目标(min1/max2,含自己),点击累加为集合 */
function chainUseAction(ownerId = 0): SkillActionDef {
  return {
    skillId: '铁索连环',
    ownerId,
    actionType: 'use',
    label: '铁索连环',
    prompt: {
      type: 'useCardAndTarget',
      title: '铁索连环',
      cardFilter: { filter: (c) => c.name === '铁索连环', min: 1, max: 1 },
      targetFilter: { min: 1, max: 2, allowSelf: true },
    },
  };
}

/** 连环(单卡转化)transform action:梅花牌当铁索连环。镜像引擎 skills/连环.ts onMount。 */
function lianhuanTransformAction(ownerId = 0): SkillActionDef {
  return {
    skillId: '连环',
    ownerId,
    actionType: 'transform',
    label: '连环',
    style: 'primary',
    prompt: {
      type: 'useCardAndTarget',
      title: '连环:将一张梅花手牌当铁索连环使用',
      cardFilter: { filter: (c) => c.suit === '♣', min: 1, max: 1 },
      targetFilter: { min: 1, max: 2, allowSelf: true },
    },
    transform: (card) => ({ name: '铁索连环', sourceCardId: card.id, fromSkill: '连环' }),
  };
}

/** 武圣(单卡转化)use action:红牌当杀 */
function wushengAction(ownerId = 0): SkillActionDef {
  return {
    skillId: '武圣',
    ownerId,
    actionType: 'use',
    label: '武圣',
    style: 'primary',
    prompt: {
      type: 'useCardAndTarget',
      title: '武圣',
      cardFilter: { filter: (c) => c.color === '红', min: 1, max: 1 },
      targetFilter: { min: 1, max: 1, filter: (v, i) => v.players[i]?.alive === true },
    },
    transform: (card) => ({ name: '杀', sourceCardId: card.id, fromSkill: '武圣' }),
  };
}

/** 龙胆(双向转化:杀↔闪)transform action。镜像引擎 skills/龙胆.ts onMount。 */
function longdanAction(ownerId = 0): SkillActionDef {
  return {
    skillId: '龙胆',
    ownerId,
    actionType: 'transform',
    label: '龙胆',
    style: 'passive',
    prompt: {
      type: 'useCardAndTarget',
      title: '龙胆',
      cardFilter: {
        filter: (c: Card) => c.name === '杀' || c.name === '闪',
        min: 1,
        max: 1,
      },
      targetFilter: { min: 1, max: 1, filter: (v, i) => v.players[i]?.alive === true },
    },
    transform: (card) => ({
      name: card.name === '杀' ? '闪' : '杀',
      sourceCardId: card.id,
      fromSkill: '龙胆',
    }),
  };
}

/** 酒 use action:无目标牌(useCard prompt)。镜像引擎 skills/cards/酒.ts。 */
function wineUseAction(ownerId = 0): SkillActionDef {
  return {
    skillId: '酒',
    ownerId,
    actionType: 'use',
    label: '酒',
    style: 'primary',
    prompt: {
      type: 'useCard',
      title: '饮酒',
      cardFilter: { filter: (c: Card) => c.name === '酒', min: 1, max: 1 },
    },
  };
}

/** 界龙胆(四向转化:杀↔闪 / 酒↔桃)transform action。镜像引擎 skills/界龙胆.ts onMount。 */
function jieLongdanAction(ownerId = 0): SkillActionDef {
  const MAP: Record<string, string> = { 杀: '闪', 闪: '杀', 酒: '桃', 桃: '酒' };
  return {
    skillId: '界龙胆',
    ownerId,
    actionType: 'transform',
    label: '界龙胆',
    style: 'passive',
    prompt: {
      type: 'useCardAndTarget',
      title: '界龙胆',
      cardFilter: {
        filter: (c: Card) => ['杀', '闪', '酒', '桃'].includes(c.name),
        min: 1,
        max: 1,
      },
      // 为「出杀」方向声明的目标过滤(其他存活角色)
      targetFilter: { min: 1, max: 3, filter: (v, i) => v.players[i]?.alive === true },
    },
    transform: (card) => ({
      name: MAP[card.name] ?? card.name,
      sourceCardId: card.id,
      fromSkill: '界龙胆',
    }),
  };
}

/** 丈八蛇矛(多卡转化)use action:两牌当杀 */
function zhangbaAction(ownerId = 0): SkillActionDef {
  return {
    skillId: '丈八蛇矛',
    ownerId,
    actionType: 'use',
    label: '丈八蛇矛',
    style: 'primary',
    prompt: {
      type: 'useCardAndTarget',
      title: '丈八蛇矛',
      cardFilter: { filter: () => true, min: 2, max: 2 },
      targetFilter: { min: 1, max: 1, filter: (v, i) => v.players[i]?.alive === true },
    },
    transform: (card) => ({ name: '杀', sourceCardId: card.id, fromSkill: '丈八蛇矛' }),
  };
}

/** 乱击(多卡转化→AOE)transform action:两张同花色当万箭齐发,targetFilter.max=0 无需选目标 */
function luangeAction(ownerId = 0): SkillActionDef {
  return {
    skillId: '乱击',
    ownerId,
    actionType: 'transform',
    label: '乱击',
    style: 'danger',
    prompt: {
      type: 'useCardAndTarget',
      title: '乱击',
      cardFilter: {
        filter: () => true,
        min: 2,
        max: 2,
        // 镜像引擎 skills/乱击.ts 的声明:同花色配对约束
        comboFilter: (cards: Card[]) => cards[0]?.suit === cards[1]?.suit,
      },
      targetFilter: { min: 0, max: 0 },
    },
    transform: (card) => ({ name: '万箭齐发', sourceCardId: card.id, fromSkill: '乱击' }),
  };
}

/** 解围(同款)transform action:装备区牌当无懈可击,原料区域由 zones 声明。
 *  transform 回调按牌 id 区分样本来源(装备区牌 → 无懈可击;手牌里的装备牌不是合法样本),
 *  以便断言进入转化模式时的样本 wrapperName 取自声明区域。 */
function jieweiAction(zones?: Array<'手牌' | '装备'>, ownerId = 0): SkillActionDef {
  return {
    skillId: '解围',
    ownerId,
    actionType: 'transform',
    label: '解围',
    style: 'passive',
    prompt: {
      type: 'useCard',
      title: '选择装备区的一张牌当无懈可击使用',
      cardFilter: {
        filter: (c: Card) => c.type === '装备牌',
        min: 1,
        max: 1,
        ...(zones ? { zones } : {}),
      },
    },
    transform: (card) => ({
      name: card.id === 'c-equip-on' ? '无懈可击' : '假产出',
      sourceCardId: card.id,
      fromSkill: '解围',
    }),
  };
}

/** 万箭齐发 use action:AOE 无目标(useCard),供乱击转化后的 wrapper 查找 */
function wanjianUseAction(ownerId = 0): SkillActionDef {
  return {
    skillId: '万箭齐发',
    ownerId,
    actionType: 'use',
    label: '万箭齐发',
    prompt: {
      type: 'useCard',
      title: '万箭齐发',
      cardFilter: { filter: (c) => c.name === '万箭齐发', min: 1, max: 1 },
    },
  };
}

/** 可配置出牌阶段视图;P1 可装武器/置为死亡。 */
function makePlayView(
  opts: {
    currentPlayerIndex?: number;
    phase?: GameView['phase'];
    p1Alive?: boolean;
    p1Weapon?: string;
  } = {},
): GameView {
  return {
    viewer: 0,
    currentPlayerIndex: opts.currentPlayerIndex ?? 0,
    phase: opts.phase ?? '出牌',
    turn: { round: 1, phase: opts.phase ?? '出牌', vars: {} },
    players: [
      {
        index: 0,
        name: 'P0',
        character: '孙权',
        health: 4,
        maxHealth: 4,
        alive: true,
        equipment: {},
        skills: [],
        handCount: 0,
        hand: [],
        marks: [],
      },
      {
        index: 1,
        name: 'P1',
        character: 'X',
        health: 4,
        maxHealth: 4,
        alive: opts.p1Alive ?? true,
        equipment: opts.p1Weapon ? { 武器: opts.p1Weapon } : {},
        skills: [],
        handCount: 0,
        marks: [],
      },
    ],
    cardMap: {},
    pending: null,
    deadline: null,
    deadlineTotalMs: 0,
    log: [],
    settlementStack: [],
  };
}

/** 可配置 PlayInteractionParams(出牌场景默认值:myTurn + canOperate + 出牌阶段)。 */
function makePlayParams(opts: {
  view: GameView;
  skillActions: SkillActionDef[];
  perspectiveIdx?: number;
  perspectiveHand?: Card[];
  send?: PlayInteractionParams['send'];
  isDiscardPhase?: boolean;
  discardMin?: number;
  discardMax?: number;
  isPerspectiveAwaiting?: boolean;
  pending?: PendingView | null;
  pendingRespondInfo?: { skillId: string; cardFilter?: (c: Card) => boolean } | null;
  broadcastKey?: string;
  markBroadcastSkipped?: (k: string) => void;
  pendingTargetIdx?: number;
}): PlayInteractionParams {
  return {
    view: opts.view,
    perspectiveIdx: opts.perspectiveIdx ?? 0,
    perspectiveHand: opts.perspectiveHand ?? [],
    skillActions: opts.skillActions,
    pending: opts.pending ?? null,
    isDiscardPhase: opts.isDiscardPhase ?? false,
    discardMin: opts.discardMin ?? 0,
    discardMax: opts.discardMax ?? 0,
    isPerspectiveAwaiting: opts.isPerspectiveAwaiting ?? false,
    pendingRespondInfo: opts.pendingRespondInfo ?? null,
    broadcastKey: opts.broadcastKey ?? '',
    markBroadcastSkipped: opts.markBroadcastSkipped ?? (() => {}),
    pendingTargetIdx: opts.pendingTargetIdx ?? -1,
    send: opts.send ?? (() => {}),
    handListRef: { current: null },
  };
}

/**
 * 渲染 hook,params 经 initialProps 保持稳定。
 * 关键:params 必须在 render 函数外构造一次,否则每次渲染新建 pending/view 对象,
 * 触发 hook 内 `useEffect(...,[pending])` 反复 setState → 无限渲染循环(内存溢出)。
 */
function renderPlay(p: PlayInteractionParams, isMyTurn = true, canOperate = true) {
  return renderHook(
    (params: PlayInteractionParams) => usePlayInteraction(isMyTurn, canOperate, params),
    {
      initialProps: p,
    },
  );
}

/** 读 vi.fn() send 的调用参数(去掉 preceding 形参,聚焦 skillId/actionType/params)。 */
function sentCalls(send: ReturnType<typeof vi.fn>) {
  return send.mock.calls.map((call: any[]) => ({
    skillId: call[0] as string,
    actionType: call[1] as string,
    params: call[2] as Record<string, Json>,
  }));
}

describe('usePlayInteraction · playButtonState 派生(出牌按钮可点击性)', () => {
  it('需目标的牌(杀)未选目标时 canPlay=false 并提示选目标', () => {
    const { result } = renderPlay(
      makePlayParams({
        view: makePlayView(),
        skillActions: [killUseAction()],
        perspectiveHand: [KILL_CARD],
      }),
    );
    act(() => result.current.handleCardClick(KILL_CARD));
    expect(result.current.playButtonState).toEqual({ canPlay: false, targetLabel: ' (请选目标)' });
  });

  it('需目标的牌选了目标后 canPlay=true,label 标注目标', () => {
    const { result } = renderPlay(
      makePlayParams({
        view: makePlayView(),
        skillActions: [killUseAction()],
        perspectiveHand: [KILL_CARD],
      }),
    );
    act(() => result.current.handleCardClick(KILL_CARD));
    act(() => result.current.handleTargetClick('P1'));
    expect(result.current.playButtonState).toEqual({ canPlay: true, targetLabel: ' → P1' });
  });

  it('自动以自己为目标的牌(桃)无需选目标,canPlay=true', () => {
    const { result } = renderPlay(
      makePlayParams({
        view: makePlayView(),
        skillActions: [peachUseAction()],
        perspectiveHand: [PEACH_CARD],
      }),
    );
    act(() => result.current.handleCardClick(PEACH_CARD));
    expect(result.current.playButtonState).toEqual({ canPlay: true, targetLabel: '' });
  });

  it('无目标牌(无中生有)无需选目标,canPlay=true', () => {
    const { result } = renderPlay(
      makePlayParams({
        view: makePlayView(),
        skillActions: [trickNoTargetAction()],
        perspectiveHand: [TRICK_CARD],
      }),
    );
    act(() => result.current.handleCardClick(TRICK_CARD));
    expect(result.current.playButtonState).toEqual({ canPlay: true, targetLabel: '' });
  });

  it('多槽位目标(借刀杀人)需选 A+B 两个目标才可出', () => {
    const { result } = renderPlay(
      makePlayParams({
        view: makePlayView({ p1Weapon: 'w1' }),
        skillActions: [borrowSwordAction()],
        perspectiveHand: [BORROW_CARD],
      }),
    );
    act(() => result.current.handleCardClick(BORROW_CARD));
    // 仅选 A
    act(() => result.current.handleTargetClick('P1'));
    expect(result.current.playButtonState).toEqual({
      canPlay: false,
      targetLabel: ' (请选 A/B 两个目标)',
    });
    // 再选 B
    act(() => result.current.handleTargetClick('P0'));
    expect(result.current.playButtonState).toEqual({
      canPlay: true,
      targetLabel: ' → A=P1 B=P0',
    });
  });
});

describe('usePlayInteraction · handlePlayCard(出牌参数构造)', () => {
  it('出无目标牌发送 {cardId}', () => {
    const send = vi.fn();
    const { result } = renderPlay(
      makePlayParams({
        view: makePlayView(),
        skillActions: [trickNoTargetAction()],
        perspectiveHand: [TRICK_CARD],
        send,
      }),
    );
    act(() => result.current.handleCardClick(TRICK_CARD));
    act(() => result.current.handlePlayCard());
    expect(sentCalls(send)).toEqual([
      { skillId: '无中生有', actionType: 'use', params: { cardId: 'c-trick' } },
    ]);
  });

  it('出杀(需目标)发送 {cardId, targets:[目标座次]}', () => {
    const send = vi.fn();
    const { result } = renderPlay(
      makePlayParams({
        view: makePlayView(),
        skillActions: [killUseAction()],
        perspectiveHand: [KILL_CARD],
        send,
      }),
    );
    act(() => result.current.handleCardClick(KILL_CARD));
    act(() => result.current.handleTargetClick('P1'));
    act(() => result.current.handlePlayCard());
    expect(sentCalls(send)).toEqual([
      { skillId: '杀', actionType: 'use', params: { cardId: 'c-kill', targets: [1] } },
    ]);
  });

  it('出桃(自动以自己为目标)发送 targets=[自己座次]', () => {
    const send = vi.fn();
    const { result } = renderPlay(
      makePlayParams({
        view: makePlayView(),
        skillActions: [peachUseAction()],
        perspectiveHand: [PEACH_CARD],
        send,
      }),
    );
    act(() => result.current.handleCardClick(PEACH_CARD));
    act(() => result.current.handlePlayCard());
    expect(sentCalls(send)).toEqual([
      { skillId: '桃', actionType: 'use', params: { cardId: 'c-peach', targets: [0] } },
    ]);
  });

  it('出延时锦囊(需目标)发送单数 target 字段(非 targets 数组)', () => {
    const send = vi.fn();
    const { result } = renderPlay(
      makePlayParams({
        view: makePlayView(),
        skillActions: [delayTrickAction()],
        perspectiveHand: [DELAY_TRICK_CARD],
        send,
      }),
    );
    act(() => result.current.handleCardClick(DELAY_TRICK_CARD));
    act(() => result.current.handleTargetClick('P1'));
    act(() => result.current.handlePlayCard());
    expect(sentCalls(send)).toEqual([
      { skillId: '乐不思蜀', actionType: 'use', params: { cardId: 'c-delay', target: 1 } },
    ]);
  });

  it('借刀杀人(多槽位)选 A+B 后发送 {cardId, targets:[A,B]}', () => {
    const send = vi.fn();
    const { result } = renderPlay(
      makePlayParams({
        view: makePlayView({ p1Weapon: 'w1' }),
        skillActions: [borrowSwordAction()],
        perspectiveHand: [BORROW_CARD],
        send,
      }),
    );
    act(() => result.current.handleCardClick(BORROW_CARD));
    act(() => result.current.handleTargetClick('P1')); // A
    act(() => result.current.handleTargetClick('P0')); // B
    act(() => result.current.handlePlayCard());
    expect(sentCalls(send)).toEqual([
      {
        skillId: '借刀杀人',
        actionType: 'use',
        params: { cardId: 'c-borrow', targets: [1, 0] },
      },
    ]);
  });
});

describe('usePlayInteraction · handleTargetClick(多槽位目标选择)', () => {
  it('isTargetable 对无武器玩家(slot A)返回 false', () => {
    const { result } = renderPlay(
      makePlayParams({
        view: makePlayView({ p1Weapon: 'w1' }),
        skillActions: [borrowSwordAction()],
        perspectiveHand: [BORROW_CARD],
      }),
    );
    act(() => result.current.handleCardClick(BORROW_CARD));
    // slot A:P0 无武器 → 不可选;P1 有武器 → 可选
    expect(result.current.isTargetable(0)).toBe(false);
    expect(result.current.isTargetable(1)).toBe(true);
  });

  it('选了 A 后再点 B 又点 B 取消 killTarget(slot B 可切换)', () => {
    const { result } = renderPlay(
      makePlayParams({
        view: makePlayView({ p1Weapon: 'w1' }),
        skillActions: [borrowSwordAction()],
        perspectiveHand: [BORROW_CARD],
      }),
    );
    act(() => result.current.handleCardClick(BORROW_CARD));
    act(() => result.current.handleTargetClick('P1')); // A
    act(() => result.current.handleTargetClick('P0')); // B
    expect(result.current.selectedKillTarget).toBe('P0');
    act(() => result.current.handleTargetClick('P0')); // 取消 B
    expect(result.current.selectedKillTarget).toBeNull();
  });

  it('普通目标牌点同一目标两次取消选择', () => {
    const { result } = renderPlay(
      makePlayParams({
        view: makePlayView(),
        skillActions: [killUseAction()],
        perspectiveHand: [KILL_CARD],
      }),
    );
    act(() => result.current.handleCardClick(KILL_CARD));
    act(() => result.current.handleTargetClick('P1'));
    expect(result.current.selectedTarget).toBe('P1');
    act(() => result.current.handleTargetClick('P1'));
    expect(result.current.selectedTarget).toBeNull();
  });
});

// ─── Bug: 铁索连环多目标选择(选第二个时第一个丢失)───
// 铁索连环 targetFilter={min:1,max:2,allowSelf:true},无 slots。
// 原实现在非槽位路径用单个 selectedTarget,选第二个会覆盖第一个。
// 修复:非槽位 max>=2 走多目标集合,点击累加/取消。
describe('usePlayInteraction · handleTargetClick(铁索连环多目标)', () => {
  it('选第二个目标时保留第一个(不覆盖)', () => {
    const { result } = renderPlay(
      makePlayParams({
        view: makePlayView(),
        skillActions: [chainUseAction()],
        perspectiveHand: [CHAIN_CARD],
      }),
    );
    act(() => result.current.handleCardClick(CHAIN_CARD));
    expect(result.current.playRules?.multiTarget).toBe(true);
    act(() => result.current.handleTargetClick('P1'));
    expect(result.current.selectedMultiTargets).toEqual(['P1']);
    // 关键回归:选第二个时第一个仍在
    act(() => result.current.handleTargetClick('P0'));
    expect(result.current.selectedMultiTargets).toEqual(['P1', 'P0']);
  });

  it('达 max(2)后点第三个目标被忽略', () => {
    const view: GameView = {
      ...makePlayView(),
      players: [
        makePlayView().players[0],
        makePlayView().players[1],
        {
          index: 2,
          name: 'P2',
          character: 'Y',
          health: 4,
          maxHealth: 4,
          alive: true,
          equipment: {},
          skills: [],
          handCount: 0,
          hand: [],
          marks: [],
        },
      ],
    };
    const { result } = renderPlay(
      makePlayParams({
        view,
        skillActions: [chainUseAction()],
        perspectiveHand: [CHAIN_CARD],
      }),
    );
    act(() => result.current.handleCardClick(CHAIN_CARD));
    act(() => result.current.handleTargetClick('P1'));
    act(() => result.current.handleTargetClick('P2'));
    expect(result.current.selectedMultiTargets).toEqual(['P1', 'P2']);
    // 已达 max=2,P0 不可选
    expect(result.current.isTargetable(0)).toBe(false);
    act(() => result.current.handleTargetClick('P0'));
    expect(result.current.selectedMultiTargets).toEqual(['P1', 'P2']);
  });

  it('点击已选目标将其取消(toggle)', () => {
    const { result } = renderPlay(
      makePlayParams({
        view: makePlayView(),
        skillActions: [chainUseAction()],
        perspectiveHand: [CHAIN_CARD],
      }),
    );
    act(() => result.current.handleCardClick(CHAIN_CARD));
    act(() => result.current.handleTargetClick('P1'));
    act(() => result.current.handleTargetClick('P0'));
    act(() => result.current.handleTargetClick('P1')); // 取消 P1
    expect(result.current.selectedMultiTargets).toEqual(['P0']);
  });

  it('allowSelf: P0(自己) 可作为目标', () => {
    const { result } = renderPlay(
      makePlayParams({
        view: makePlayView(),
        skillActions: [chainUseAction()],
        perspectiveHand: [CHAIN_CARD],
      }),
    );
    act(() => result.current.handleCardClick(CHAIN_CARD));
    expect(result.current.isTargetable(0)).toBe(true); // 含自己
  });

  it('playButtonState: 选 1 个即可出牌;出牌发送 targets 数组', () => {
    const send = vi.fn();
    const { result } = renderPlay(
      makePlayParams({
        view: makePlayView(),
        skillActions: [chainUseAction()],
        perspectiveHand: [CHAIN_CARD],
        send,
      }),
    );
    act(() => result.current.handleCardClick(CHAIN_CARD));
    // 未选目标:不可出牌
    expect(result.current.playButtonState?.canPlay).toBe(false);
    act(() => result.current.handleTargetClick('P1'));
    expect(result.current.playButtonState?.canPlay).toBe(true);
    act(() => result.current.handleTargetClick('P0'));
    expect(result.current.playButtonState?.targetLabel).toBe(' → P1、P0');
    act(() => result.current.handlePlayCard());
    const calls = sentCalls(send);
    expect(calls).toHaveLength(1);
    expect(calls[0].skillId).toBe('铁索连环');
    expect(calls[0].params).toEqual({ cardId: 'c-chain', targets: [1, 0] });
  });

  // ─── Bug 回归:铁索连环重置(对已横置角色使用以解除连环)───
  // 已横置角色(P1 带 chained mark)必须仍可选为铁索连环目标,
  // 且出牌发送的 targets 指向该已横置角色(引擎据此 toggle 重置)。
  it('重置:已横置角色(P1 带 chained mark)仍可选为目标并发送', () => {
    const send = vi.fn();
    // P1 已横置(marks 含 chained)
    const view = makePlayView();
    view.players[1] = {
      ...view.players[1],
      marks: [{ id: 'chained', scope: 1 }],
    };
    const { result } = renderPlay(
      makePlayParams({
        view,
        skillActions: [chainUseAction()],
        perspectiveHand: [CHAIN_CARD],
        send,
      }),
    );
    act(() => result.current.handleCardClick(CHAIN_CARD));
    // 已横置的 P1 仍可作为目标(不因 chained mark 被排除)
    expect(result.current.isTargetable(1)).toBe(true);
    // 点击 P1 选中
    act(() => result.current.handleTargetClick('P1'));
    expect(result.current.selectedMultiTargets).toEqual(['P1']);
    expect(result.current.playButtonState?.canPlay).toBe(true);
    // 出牌:targets 指向已横置的 P1(座次 1),引擎据此重置
    act(() => result.current.handlePlayCard());
    const calls = sentCalls(send);
    expect(calls).toHaveLength(1);
    expect(calls[0].skillId).toBe('铁索连环');
    expect(calls[0].params).toEqual({ cardId: 'c-chain', targets: [1] });
  });
});

describe('usePlayInteraction · handleCardClick 选牌与切换', () => {
  it('出牌模式:点牌选中,再点同一张取消', () => {
    const { result } = renderPlay(
      makePlayParams({
        view: makePlayView(),
        skillActions: [killUseAction()],
        perspectiveHand: [KILL_CARD],
      }),
    );
    act(() => result.current.handleCardClick(KILL_CARD));
    expect(result.current.selectedCardId).toBe('c-kill');
    act(() => result.current.handleCardClick(KILL_CARD));
    expect(result.current.selectedCardId).toBeNull();
  });

  it('阻塞 pending 出现后自动清除选牌(避免取消选择残留)', () => {
    const freeParams = makePlayParams({
      view: makePlayView(),
      skillActions: [killUseAction()],
      perspectiveHand: [KILL_CARD],
      pending: {
        type: 'awaits',
        atom: { type: '出牌窗口', player: 0 },
        target: 0,
        prompt: { type: 'confirm', title: '出牌阶段' },
        isBlocking: false,
      },
    });
    const { result, rerender } = renderHook(
      ({ params, isMyTurn }: { params: PlayInteractionParams; isMyTurn: boolean }) =>
        usePlayInteraction(isMyTurn, true, params),
      { initialProps: { params: freeParams, isMyTurn: true } },
    );
    act(() => result.current.handleCardClick(KILL_CARD));
    expect(result.current.selectedCardId).toBe('c-kill');

    const blocked = makePlayParams({
      view: makePlayView(),
      skillActions: [killUseAction()],
      perspectiveHand: [KILL_CARD],
      pending: {
        type: 'awaits',
        atom: { type: '扣减体力', target: 1, amount: 1 },
        target: 1,
        prompt: {
          type: 'useCard',
          title: '请出闪',
          cardFilter: { filter: () => true, min: 1, max: 1 },
        },
        isBlocking: true,
      },
    });
    rerender({ params: blocked, isMyTurn: true });
    expect(result.current.selectedCardId).toBeNull();
  });

  it('进入弃牌阶段后自动清除选牌', () => {
    const playParams = makePlayParams({
      view: makePlayView({ phase: '出牌' }),
      skillActions: [killUseAction()],
      perspectiveHand: [KILL_CARD],
    });
    const { result, rerender } = renderHook(
      ({ params }: { params: PlayInteractionParams }) => usePlayInteraction(true, true, params),
      { initialProps: { params: playParams } },
    );
    act(() => result.current.handleCardClick(KILL_CARD));
    expect(result.current.selectedCardId).toBe('c-kill');

    rerender({
      params: makePlayParams({
        view: makePlayView({ phase: '弃牌' }),
        skillActions: [killUseAction()],
        perspectiveHand: [KILL_CARD],
      }),
    });
    expect(result.current.selectedCardId).toBeNull();
  });

  // 回归:点「出牌」提交后必须立即清空选中。此前 handlePlayCard 漏了清空
  // (handleSkillAction/handleTransformPlay 都清),导致牌飞走、离开手牌后
  // selectedCardId 仍指向它 → 「取消选择」按钮残留却无牌高亮。
  it('出牌后自动清空选中(handlePlayCard 提交后重置)', () => {
    const send = vi.fn();
    const { result } = renderPlay(
      makePlayParams({
        view: makePlayView(),
        skillActions: [trickNoTargetAction()],
        perspectiveHand: [TRICK_CARD],
        send,
      }),
    );
    act(() => result.current.handleCardClick(TRICK_CARD));
    expect(result.current.selectedCardId).toBe('c-trick');
    act(() => result.current.handlePlayCard());
    expect(sentCalls(send)).toEqual([
      { skillId: '无中生有', actionType: 'use', params: { cardId: 'c-trick' } },
    ]);
    expect(result.current.selectedCardId).toBeNull();
    expect(result.current.selectedTarget).toBeNull();
  });

  // 回归:选中牌离开手牌(被打出/被偷/视图更新移除)时,selection 失效,
  // effect 兜底清空,避免「取消选择」指向已不存在的牌。
  it('选中牌离开手牌时自动清空(视图更新移除该牌)', () => {
    const playParams = makePlayParams({
      view: makePlayView(),
      skillActions: [killUseAction()],
      perspectiveHand: [KILL_CARD],
    });
    const { result, rerender } = renderHook(
      ({ params }: { params: PlayInteractionParams }) => usePlayInteraction(true, true, params),
      { initialProps: { params: playParams } },
    );
    act(() => result.current.handleCardClick(KILL_CARD));
    expect(result.current.selectedCardId).toBe('c-kill');

    rerender({
      params: makePlayParams({
        view: makePlayView(),
        skillActions: [killUseAction()],
        perspectiveHand: [],
      }),
    });
    expect(result.current.selectedCardId).toBeNull();
  });

  it('出牌模式:切换选中另一张牌', () => {
    const { result } = renderPlay(
      makePlayParams({
        view: makePlayView(),
        skillActions: [killUseAction(), peachUseAction()],
        perspectiveHand: [KILL_CARD, PEACH_CARD],
      }),
    );
    act(() => result.current.handleCardClick(KILL_CARD));
    expect(result.current.selectedCardId).toBe('c-kill');
    act(() => result.current.handleCardClick(PEACH_CARD));
    expect(result.current.selectedCardId).toBe('c-peach');
  });

  it('非自己回合时点牌不选中(isMyTurn=false)', () => {
    const { result } = renderPlay(
      makePlayParams({
        view: makePlayView(),
        skillActions: [killUseAction()],
        perspectiveHand: [KILL_CARD],
      }),
      false,
    );
    act(() => result.current.handleCardClick(KILL_CARD));
    expect(result.current.selectedCardId).toBeNull();
  });
});

describe('usePlayInteraction · 弃牌窗口(selectedForDiscard)', () => {
  function discardParams(
    send: ReturnType<typeof vi.fn>,
    hand: Card[],
    min: number,
    max: number,
  ): PlayInteractionParams {
    const pending: PendingView = {
      type: 'awaits',
      atom: {
        type: '请求回应',
        params: { requestType: '__弃牌' },
      } as unknown as PendingView['atom'],
      prompt: { type: 'confirm', title: '弃牌' },
      target: 0,
      isBlocking: true,
    };
    return makePlayParams({
      view: makePlayView(),
      skillActions: [],
      perspectiveHand: hand,
      send: send as PlayInteractionParams['send'],
      isDiscardPhase: true,
      discardMin: min,
      discardMax: max,
      isPerspectiveAwaiting: true,
      pending,
    });
  }

  it('选牌增删:点已选取消,点未选追加(保持插入顺序)', () => {
    const { result } = renderPlay(
      discardParams(vi.fn(), [KILL_CARD, PEACH_CARD, TRICK_CARD], 1, 2),
    );
    act(() => result.current.handleCardClick(KILL_CARD));
    act(() => result.current.handleCardClick(PEACH_CARD));
    expect(result.current.selectedForDiscard).toEqual(['c-kill', 'c-peach']);
    // 再点已选的牌取消
    act(() => result.current.handleCardClick(KILL_CARD));
    expect(result.current.selectedForDiscard).toEqual(['c-peach']);
  });

  it('FIFO 淘汰:选满 discardMax 后再选新牌→自动取消最早选中的那张', () => {
    const { result } = renderPlay(
      discardParams(vi.fn(), [KILL_CARD, PEACH_CARD, TRICK_CARD], 1, 2),
    );
    act(() => result.current.handleCardClick(KILL_CARD)); // [c-kill]
    act(() => result.current.handleCardClick(PEACH_CARD)); // [c-kill, c-peach] 已满 max=2
    // 再选第三张 → 淘汰最早选中的 c-kill,把 c-trick 追加到末尾
    act(() => result.current.handleCardClick(TRICK_CARD));
    expect(result.current.selectedForDiscard).toEqual(['c-peach', 'c-trick']);
    // 数量仍为 max,最早那张(c-kill)已被移出
    expect(result.current.selectedForDiscard).not.toContain('c-kill');
  });

  it('handleDiscardSelectAll 全选截断到 discardMax', () => {
    const { result } = renderPlay(
      discardParams(vi.fn(), [KILL_CARD, PEACH_CARD, TRICK_CARD], 1, 2),
    );
    act(() => result.current.handleDiscardSelectAll());
    // 候选 3 张,截断到 max=2,取前两张
    expect(result.current.selectedForDiscard).toEqual(['c-kill', 'c-peach']);
  });

  it('handleDiscardInvert 反转当前选择,超 max 时按 FIFO 保留较晚选的', () => {
    const { result } = renderPlay(
      discardParams(vi.fn(), [KILL_CARD, PEACH_CARD, TRICK_CARD], 1, 2),
    );
    // 先选第一张,再反选 → 互补集 [c-peach, c-trick],未超 max=2
    act(() => result.current.handleCardClick(KILL_CARD));
    act(() => result.current.handleDiscardInvert());
    expect(result.current.selectedForDiscard).toEqual(['c-peach', 'c-trick']);
  });

  it('选够后 respond 触发 confirmDiscard 发送 cardIds', () => {
    const send = vi.fn();
    const { result } = renderPlay(discardParams(send, [KILL_CARD, PEACH_CARD], 1, 2));
    act(() => result.current.handleCardClick(KILL_CARD));
    act(() => result.current.handleRespond());
    expect(sentCalls(send)).toEqual([
      { skillId: '系统规则', actionType: 'respond', params: { cardIds: ['c-kill'] } },
    ]);
    // 提交后清空
    expect(result.current.selectedForDiscard).toHaveLength(0);
  });

  it('未选够(discardMin)时 respond fallback 取手牌末尾 discardMin 张', () => {
    const send = vi.fn();
    const { result } = renderPlay(discardParams(send, [KILL_CARD, PEACH_CARD, TRICK_CARD], 2, 2));
    // 不选任何牌直接 respond → fallback 取末尾 2 张
    act(() => result.current.handleRespond());
    expect(sentCalls(send)).toEqual([
      { skillId: '系统规则', actionType: 'respond', params: { cardIds: ['c-peach', 'c-trick'] } },
    ]);
  });

  it('clearDiscard 手动清空弃牌选中', () => {
    const { result } = renderPlay(discardParams(vi.fn(), [KILL_CARD, PEACH_CARD], 1, 2));
    act(() => result.current.handleCardClick(KILL_CARD));
    act(() => result.current.handleCardClick(PEACH_CARD));
    expect(result.current.selectedForDiscard).toHaveLength(2);
    act(() => result.current.clearDiscard());
    expect(result.current.selectedForDiscard).toHaveLength(0);
  });
});

describe('usePlayInteraction · handleRespond(回应询问)', () => {
  function respondParams(
    send: ReturnType<typeof vi.fn>,
    opts: {
      cardFilter?: (c: Card) => boolean;
      pendingTargetIdx?: number;
      markSkip?: (k: string) => void;
    } = {},
  ): PlayInteractionParams {
    const pending: PendingView = {
      type: 'awaits',
      atom: { type: '询问闪', params: {} } as unknown as PendingView['atom'],
      prompt: { type: 'confirm', title: '出闪?' },
      target: 0,
      isBlocking: true,
    };
    return makePlayParams({
      view: makePlayView(),
      skillActions: [],
      perspectiveHand: [KILL_CARD, PEACH_CARD],
      send: send as PlayInteractionParams['send'],
      isPerspectiveAwaiting: true,
      pending,
      pendingRespondInfo: { skillId: '闪', cardFilter: opts.cardFilter },
      pendingTargetIdx: opts.pendingTargetIdx ?? 0,
      markBroadcastSkipped: opts.markSkip,
    });
  }

  it('点击符合 cardFilter 的牌只选中(不立即出牌),再点同一张取消选中', () => {
    const send = vi.fn();
    const { result } = renderPlay(respondParams(send, { cardFilter: (c) => c.name === '杀' }));
    // 点杀(符合)→ 仅选中,不发送
    act(() => result.current.handleCardClick(KILL_CARD));
    expect(send).not.toHaveBeenCalled();
    expect(result.current.selectedRespondCardId).toBe('c-kill');
    // 再点同一张 → 取消选中,仍不发送
    act(() => result.current.handleCardClick(KILL_CARD));
    expect(send).not.toHaveBeenCalled();
    expect(result.current.selectedRespondCardId).toBeNull();
  });

  it('选中后点「打出」(handlePlayRespond)才用选中牌 respond,并清空选中', () => {
    const send = vi.fn();
    const { result } = renderPlay(respondParams(send, { cardFilter: (c) => c.name === '杀' }));
    // 未选中时打出 → 不发送
    act(() => result.current.handlePlayRespond());
    expect(send).not.toHaveBeenCalled();
    // 选中杀 → 打出 → 发送 respond {cardId} 并清空选中
    act(() => result.current.handleCardClick(KILL_CARD));
    act(() => result.current.handlePlayRespond());
    expect(sentCalls(send)).toEqual([
      { skillId: '闪', actionType: 'respond', params: { cardId: 'c-kill' } },
    ]);
    expect(result.current.selectedRespondCardId).toBeNull();
  });

  it('点击不符合 cardFilter 的牌不选中也不发送', () => {
    const send = vi.fn();
    const { result } = renderPlay(respondParams(send, { cardFilter: (c) => c.name === '杀' }));
    // 点桃(不符合 filter)→ 不选中、不发送
    act(() => result.current.handleCardClick(PEACH_CARD));
    expect(send).not.toHaveBeenCalled();
    expect(result.current.selectedRespondCardId).toBeNull();
  });

  it('广播型 pending(pendingTargetIdx<0):respond 发送 skip 并调用 markBroadcastSkipped', () => {
    const send = vi.fn();
    const markSkip = vi.fn();
    const { result } = renderPlay(respondParams(send, { pendingTargetIdx: -1, markSkip }));
    act(() => result.current.handleRespond()); // 无 cardId
    // 广播型 pending「不回应」:发 __skip 让服务端累计(全员 skip 提前结束窗口)
    // + 本地 markBroadcastSkipped 标记避免重复弹窗。详见 commit 3c37a003。
    expect(markSkip).toHaveBeenCalledTimes(1);
    expect(sentCalls(send)).toEqual([{ skillId: '__skip', actionType: 'skip', params: {} }]);
  });

  it('非广播、无 cardId 的 respond 发送空 params', () => {
    const send = vi.fn();
    const { result } = renderPlay(respondParams(send, { pendingTargetIdx: 1 }));
    act(() => result.current.handleRespond());
    expect(sentCalls(send)).toEqual([{ skillId: '闪', actionType: 'respond', params: {} }]);
  });
});

describe('usePlayInteraction · 转化模式(transformMode)', () => {
  it('handleSkillAction 对转化型 action 进入 transformMode 并清空选牌', () => {
    const { result } = renderPlay(
      makePlayParams({
        view: makePlayView(),
        skillActions: [wushengAction(), killUseAction()],
        perspectiveHand: [RED_CARD_A, RED_CARD_B],
      }),
    );
    act(() => result.current.handleSkillAction(wushengAction()));
    expect(result.current.transformMode).not.toBeNull();
    expect(result.current.transformMode?.skillId).toBe('武圣');
    expect(result.current.transformMode?.wrapperName).toBe('杀');
    expect(result.current.transformMode?.minCards).toBe(1);
  });

  it('单卡转化:选红牌 + handleTransformPlay 发送 wrapper use + preceding 转化', () => {
    const send = vi.fn();
    const { result } = renderPlay(
      makePlayParams({
        view: makePlayView(),
        skillActions: [wushengAction(), killUseAction()],
        perspectiveHand: [RED_CARD_A],
        send,
      }),
    );
    act(() => result.current.handleSkillAction(wushengAction()));
    act(() => result.current.handleCardClick(RED_CARD_A)); // 选中红牌
    act(() => result.current.handleTransformPlay('P1'));
    // wrapper use(杀) + preceding 武圣转化
    expect(send.mock.calls[0][0]).toBe('杀');
    expect(send.mock.calls[0][1]).toBe('use');
    expect(send.mock.calls[0][2]).toEqual({ cardId: 'c-red-a#武圣', targets: [1] });
    const preceding = send.mock.calls[0][3] as Array<{
      skillId: string;
      actionType: string;
      params: Record<string, Json>;
    }>;
    expect(preceding).toEqual([
      { skillId: '武圣', actionType: 'use', params: { cardId: 'c-red-a' } },
    ]);
    // 提交后退出转化模式
    expect(result.current.transformMode).toBeNull();
  });

  // 回归:庞统/界庞统出牌阶段连环无法发动。连环/界连环的 transform action 缺 transform 字段,
  // 前端 handleSkillAction 不进 transformMode(wrapperName 缺失),无法组合 preceding + 铁索连环.use。
  // 补 transform 字段后:进 transformMode + 发送铁索连环.use + preceding=连环.transform。
  it('连环转化(梅花→铁索连环):进 transformMode + 发送铁索连环.use + preceding', () => {
    const send = vi.fn();
    const { result } = renderPlay(
      makePlayParams({
        view: makePlayView(),
        skillActions: [lianhuanTransformAction(), chainUseAction()],
        perspectiveHand: [CLUB_CARD],
        send,
      }),
    );
    act(() => result.current.handleSkillAction(lianhuanTransformAction()));
    // 关键:wrapperName=铁索连环(来自 transform 字段);缺失时 transformMode 不进入
    expect(result.current.transformMode).not.toBeNull();
    expect(result.current.transformMode?.wrapperName).toBe('铁索连环');
    act(() => result.current.handleCardClick(CLUB_CARD)); // 选中梅花牌
    act(() => result.current.handleTransformPlay('P1'));
    // 主 action=铁索连环.use + preceding=连环.transform
    expect(send.mock.calls[0][0]).toBe('铁索连环');
    expect(send.mock.calls[0][1]).toBe('use');
    expect(send.mock.calls[0][2]).toEqual({ cardId: 'c-club#连环', targets: [1] });
    const preceding = send.mock.calls[0][3] as Array<{
      skillId: string;
      actionType: string;
      params: Record<string, Json>;
    }>;
    expect(preceding).toEqual([
      { skillId: '连环', actionType: 'transform', params: { cardId: 'c-club' } },
    ]);
    expect(result.current.transformMode).toBeNull();
  });

  it('多卡转化(丈八蛇矛):选两张 + 提交发送双牌合成的杀', () => {
    const send = vi.fn();
    const { result } = renderPlay(
      makePlayParams({
        view: makePlayView(),
        skillActions: [zhangbaAction(), killUseAction()],
        perspectiveHand: [RED_CARD_A, RED_CARD_B],
        send,
      }),
    );
    act(() => result.current.handleSkillAction(zhangbaAction()));
    // 选两张(多卡路径)
    act(() => result.current.handleCardClick(RED_CARD_A));
    act(() => result.current.handleCardClick(RED_CARD_B));
    expect(result.current.transformMode?.selectedCardIds).toEqual(['c-red-a', 'c-red-b']);
    // 再点一张取消选择
    act(() => result.current.handleCardClick(RED_CARD_A));
    expect(result.current.transformMode?.selectedCardIds).toEqual(['c-red-b']);
    act(() => result.current.handleCardClick(RED_CARD_A));
    expect(result.current.transformMode?.selectedCardIds).toEqual(['c-red-b', 'c-red-a']);
    // 提交
    act(() => result.current.handleTransformPlay('P1'));
    expect(send.mock.calls[0][0]).toBe('杀');
    expect((send.mock.calls[0][2] as Record<string, Json>).cardId).toBe('c-red-b#c-red-a#丈八蛇矛');
  });

  it('多卡转化选牌不足 minCards 时 handleTransformPlay 不发送', () => {
    const send = vi.fn();
    const { result } = renderPlay(
      makePlayParams({
        view: makePlayView(),
        skillActions: [zhangbaAction(), killUseAction()],
        perspectiveHand: [RED_CARD_A, RED_CARD_B],
        send,
      }),
    );
    act(() => result.current.handleSkillAction(zhangbaAction()));
    act(() => result.current.handleCardClick(RED_CARD_A)); // 只选 1 张
    act(() => result.current.handleTransformPlay('P1'));
    expect(send).not.toHaveBeenCalled();
  });

  // 回归:乱击/界乱击转化万箭齐发是 AOE(prompt.type 须为 useCardAndTarget 才进
  // transformMode,且 targetFilter.max=0 无需选目标)。此前 prompt.type='useCard' 走单卡
  // 分支,乱击无法使用。验证:进 transformMode + targetFilter 传入 + 提交不带 targets。
  it('多卡转化 AOE(乱击→万箭齐发):无需选目标,直接提交不带 targets', () => {
    const send = vi.fn();
    const { result } = renderPlay(
      makePlayParams({
        view: makePlayView(),
        skillActions: [luangeAction(), wanjianUseAction()],
        perspectiveHand: [RED_CARD_A, RED_CARD_B],
        send,
      }),
    );
    act(() => result.current.handleSkillAction(luangeAction()));
    // AOE:targetFilter.max=0,正确传入 transformMode
    expect(result.current.transformMode?.targetFilter).toEqual({ min: 0, max: 0 });
    // 选两张
    act(() => result.current.handleCardClick(RED_CARD_A));
    act(() => result.current.handleCardClick(RED_CARD_B));
    // AOE 无需选目标,空 targetName 直接提交
    act(() => result.current.handleTransformPlay(''));
    expect(send.mock.calls[0][0]).toBe('万箭齐发');
    expect(send.mock.calls[0][1]).toBe('use');
    // 关键:mainParams 不含 targets(AOE 无目标)
    expect(send.mock.calls[0][2]).toEqual({ cardId: 'c-red-a#c-red-b#乱击' });
    const preceding = send.mock.calls[0][3] as Array<{
      skillId: string;
      actionType: string;
      params: Record<string, Json>;
    }>;
    expect(preceding).toEqual([
      { skillId: '乱击', actionType: 'transform', params: { cardIds: ['c-red-a', 'c-red-b'] } },
    ]);
  });

  // 回归:多向转化技(龙胆 杀↔闪)的方向必须跟随**选中的牌**,而非进入转化模式时
  // 手牌里第一张匹配牌的产出名。旧实现 wrapperName 在进入模式时按手牌顺序钉死:
  // 手牌里 杀 在前 → wrapperName='闪' → 闪.use 不存在 → 提交按钮消失,闪当杀不可用。
  it('多向转化(龙胆):方向跟随选中牌——先杀后闪的手牌里选中闪 → 提交 杀.use', () => {
    const send = vi.fn();
    const killCard = makeCard({ id: 'c-kill2', name: '杀', suit: '♠', color: '黑' });
    const dodgeCard = makeCard({ id: 'c-dodge', name: '闪', suit: '♥', color: '红' });
    const { result } = renderPlay(
      makePlayParams({
        view: makePlayView(),
        skillActions: [longdanAction(), killUseAction()],
        perspectiveHand: [killCard, dodgeCard], // 杀 在前 → 进入模式时样本产出名 = 闪
        send,
      }),
    );
    act(() => result.current.handleSkillAction(longdanAction()));
    expect(result.current.transformMode?.wrapperName).toBe('闪'); // 样本方向(手牌顺序)

    // 选中闪 → 方向应为 杀(闪当杀),主 action 存在 → 可提交
    act(() => result.current.handleCardClick(dodgeCard));
    expect(result.current.transformWrapperName).toBe('杀');
    expect(result.current.selectedUseAction?.skillId).toBe('杀');
    expect(result.current.transformSubmit?.needsTarget).toBe(true); // 杀需要选目标
    act(() => result.current.handleTargetClick('P1'));
    expect(result.current.transformSubmit?.canSubmit).toBe(true);
    act(() => result.current.handleTransformPlay('P1'));
    expect(send.mock.calls[0][0]).toBe('杀');
    expect(send.mock.calls[0][2]).toEqual({ cardId: 'c-dodge#龙胆', targets: [1] });
    expect(send.mock.calls[0][3]).toEqual([
      { skillId: '龙胆', actionType: 'transform', params: { cardId: 'c-dodge' } },
    ]);
  });

  // 回归:界龙胆 四向转化 —— 桃当酒/酒当桃 的目标语义必须由**产出牌**决定。
  // 沿用 transform action 自己的 targetFilter(为出杀设计的「其他角色」)会提交
  // targets:[他人] → 引擎拒「只能对自己使用酒」/「桃只能对受伤角色使用」。
  it('界龙胆 桃当酒:产出【酒】无目标;酒当桃:产出【桃】自动以自己为目标', () => {
    const peach = makeCard({ id: 'c-peach2', name: '桃', suit: '♥', color: '红' });
    const send1 = vi.fn();
    const { result: r1 } = renderPlay(
      makePlayParams({
        view: makePlayView(),
        skillActions: [jieLongdanAction(), wineUseAction(), peachUseAction()],
        perspectiveHand: [peach],
        send: send1,
      }),
    );
    act(() => r1.current.handleSkillAction(jieLongdanAction()));
    act(() => r1.current.handleCardClick(peach));
    expect(r1.current.transformWrapperName).toBe('酒');
    expect(r1.current.transformSubmit?.needsTarget).toBe(false);
    act(() => r1.current.handleTransformPlay(''));
    expect(send1.mock.calls[0][0]).toBe('酒');
    expect(send1.mock.calls[0][2]).toEqual({ cardId: 'c-peach2#界龙胆' });

    const wine = makeCard({ id: 'c-wine', name: '酒', suit: '♠', color: '黑' });
    const send2 = vi.fn();
    const { result: r2 } = renderPlay(
      makePlayParams({
        view: makePlayView(),
        skillActions: [jieLongdanAction(), wineUseAction(), peachUseAction()],
        perspectiveHand: [wine],
        send: send2,
      }),
    );
    act(() => r2.current.handleSkillAction(jieLongdanAction()));
    act(() => r2.current.handleCardClick(wine));
    expect(r2.current.transformWrapperName).toBe('桃');
    expect(r2.current.transformSubmit?.needsTarget).toBe(false); // selfTarget 无需手选目标
    act(() => r2.current.handleTransformPlay(''));
    expect(send2.mock.calls[0][0]).toBe('桃');
    expect(send2.mock.calls[0][2]).toEqual({ cardId: 'c-wine#界龙胆', targets: [0] }); // 自己
  });

  // 回归:产出牌门必须折进 transformSubmit.canSubmit —— CenterActionBar「使用」按钮有
  // (selectedActive || isRespondTransformContext) 门,Enter 热键只看 canSubmit;
  // 漏门 = 满血时 界龙胆→桃 方向按钮不亮,但 Enter 仍能把 酒当桃 发出去(引擎必拒)。
  it('界龙胆 酒当桃:满血时产出【桃】use action 不 active → canSubmit=false,Enter 路径不发消息', () => {
    // 带满血限制的桃 use action(与 engine/skills/桃.ts 的 activeWhen 同源)
    const peachWithGate: SkillActionDef = {
      ...peachUseAction(),
      activeWhen: (ctx) => {
        if (!defaultPlayActive(ctx)) return false;
        const p = ctx.view.players[ctx.perspectiveIdx];
        return p ? p.health < p.maxHealth : false;
      },
    };
    const wine = makeCard({ id: 'c-wine-fullhp', name: '酒', suit: '♠', color: '黑' });
    const send = vi.fn();
    const { result } = renderPlay(
      makePlayParams({
        view: makePlayView(), // P0 满血 4/4
        skillActions: [jieLongdanAction(), peachWithGate],
        perspectiveHand: [wine],
        send,
      }),
    );
    act(() => result.current.handleSkillAction(jieLongdanAction()));
    act(() => result.current.handleCardClick(wine));
    expect(result.current.transformWrapperName).toBe('桃');
    expect(result.current.selectedActive).toBe(false); // 满血 → 桃 use action 不 active
    expect(result.current.transformSubmit?.needsTarget).toBe(false); // selfTarget 无需手选目标
    // 产出牌门:按钮本就不亮,Enter(只看 canSubmit)也不得能发
    expect(result.current.transformSubmit?.canSubmit).toBe(false);
    // handleTransformPlay(按钮/Enter 共用提交口)镜像同一守卫:不发消息
    act(() => result.current.handleTransformPlay(''));
    expect(send).not.toHaveBeenCalled();
  });

  // 回归:组合约束(comboFilter)未在提交侧生效 → 玩家能选中不同花色的两张牌提交,
  // 引擎 validate 拒「乱击需要两张同花色的手牌」(点了没反应);AI 侧同源缺口见
  // tests/headless/availableActions.test.ts「comboFilter 生效」。
  it('多卡转化组合约束(乱击两张同花色):混花色选中 → canSubmit=false 且不发送', () => {
    const send = vi.fn();
    const spadeA = makeCard({ id: 'c-spade-a', name: '杀', suit: '♠', color: '黑' });
    const heartB = makeCard({ id: 'c-heart-b', name: '闪', suit: '♥', color: '红' });
    const { result } = renderPlay(
      makePlayParams({
        view: makePlayView(),
        skillActions: [luangeAction(), wanjianUseAction()],
        perspectiveHand: [spadeA, heartB],
        send,
      }),
    );
    act(() => result.current.handleSkillAction(luangeAction()));
    act(() => result.current.handleCardClick(spadeA));
    act(() => result.current.handleCardClick(heartB));
    expect(result.current.transformMode?.selectedCardIds).toEqual(['c-spade-a', 'c-heart-b']);
    // 组合不满足约束 → 提交被拦(按钮禁用同源)
    expect(result.current.transformSubmit?.canSubmit).toBe(false);
    act(() => result.current.handleTransformPlay(''));
    expect(send).not.toHaveBeenCalled();

    // 换成同花色的两张 → 可提交
    const spadeC = makeCard({ id: 'c-spade-c', name: '桃', suit: '♠', color: '黑' });
    const { result: r2 } = renderPlay(
      makePlayParams({
        view: makePlayView(),
        skillActions: [luangeAction(), wanjianUseAction()],
        perspectiveHand: [spadeA, spadeC],
        send: vi.fn(),
      }),
    );
    act(() => r2.current.handleSkillAction(luangeAction()));
    act(() => r2.current.handleCardClick(spadeA));
    act(() => r2.current.handleCardClick(spadeC));
    expect(r2.current.transformSubmit?.canSubmit).toBe(true);
  });

  it('多卡转化 FIFO 淘汰:选满 maxCards 后再选新牌→取消最早选中的', () => {
    const { result } = renderPlay(
      makePlayParams({
        view: makePlayView(),
        skillActions: [zhangbaAction(), killUseAction()],
        // zhangba cardFilter=()=>true,maxCards=2;三张牌均可选
        perspectiveHand: [RED_CARD_A, RED_CARD_B, KILL_CARD],
      }),
    );
    act(() => result.current.handleSkillAction(zhangbaAction()));
    act(() => result.current.handleCardClick(RED_CARD_A)); // [c-red-a]
    act(() => result.current.handleCardClick(RED_CARD_B)); // [c-red-a, c-red-b] 已满
    // 再选第三张 → 淘汰最早选中的 c-red-a,追加 c-kill
    act(() => result.current.handleCardClick(KILL_CARD));
    expect(result.current.transformMode?.selectedCardIds).toEqual(['c-red-b', 'c-kill']);
  });

  it('handleTransformSelectAll 全选截断到 maxCards;handleTransformInvert 反选', () => {
    const { result } = renderPlay(
      makePlayParams({
        view: makePlayView(),
        skillActions: [zhangbaAction(), killUseAction()],
        perspectiveHand: [RED_CARD_A, RED_CARD_B, KILL_CARD],
      }),
    );
    act(() => result.current.handleSkillAction(zhangbaAction()));
    // 全选:候选 3 张,截断到 max=2,取前两张
    act(() => result.current.handleTransformSelectAll());
    expect(result.current.transformMode?.selectedCardIds).toEqual(['c-red-a', 'c-red-b']);
    // 反选:互补集 [c-kill],未超 max
    act(() => result.current.handleTransformInvert());
    expect(result.current.transformMode?.selectedCardIds).toEqual(['c-kill']);
  });

  it('转化条件失活(回合结束)时自动退出转化模式', () => {
    const baseParams = makePlayParams({
      view: makePlayView({ phase: '出牌' }),
      skillActions: [wushengAction(), killUseAction()],
      perspectiveHand: [RED_CARD_A],
    });
    const { result, rerender } = renderHook(
      ({ view }) => usePlayInteraction(true, true, { ...baseParams, view }),
      { initialProps: { view: makePlayView({ phase: '出牌' }) } },
    );
    act(() => result.current.handleSkillAction(wushengAction()));
    expect(result.current.transformMode).not.toBeNull();
    // 出牌阶段结束(超时)→ 默认激活条件 defaultPlayActive 不再满足
    rerender({ view: makePlayView({ phase: '弃牌' }) });
    expect(result.current.transformMode).toBeNull();
  });

  it('cancelTransform 手动退出转化模式并清空选牌', () => {
    const { result } = renderPlay(
      makePlayParams({
        view: makePlayView(),
        skillActions: [wushengAction(), killUseAction()],
        perspectiveHand: [RED_CARD_A],
      }),
    );
    act(() => result.current.handleSkillAction(wushengAction()));
    act(() => result.current.handleCardClick(RED_CARD_A));
    expect(result.current.selectedCardId).toBe('c-red-a');
    act(() => result.current.cancelTransform());
    expect(result.current.transformMode).toBeNull();
    expect(result.current.selectedCardId).toBeNull();
  });

  // 回归:声明型转化技的原料区域(prompt.cardFilter.zones,如解围「装备区的一张牌当
  // 无懈可击」)。浏览器候选/点选/样本方向与无头枚举同一判据(materialPoolCardsFrom /
  // materialZoneAllows):此前手牌里的装备牌也能被解围选中当无懈可击 → 引擎 preceding
  // validate 必拒。
  it('原料区域 zones:["装备"] → 手牌装备牌不可点选,装备区牌可选中且样本取自装备区', () => {
    const handEquip = makeCard({
      id: 'c-hand-equip',
      name: '诸葛连弩',
      suit: '♣',
      type: '装备牌',
    });
    const equipCard = makeCard({ id: 'c-equip-on', name: '青釭剑', suit: '♠', type: '装备牌' });
    const view = makePlayView();
    view.players[0].equipment = { 武器: 'c-equip-on' };
    view.cardMap = { 'c-equip-on': equipCard };
    const action = jieweiAction(['装备']);
    const { result } = renderPlay(
      makePlayParams({
        view,
        skillActions: [action],
        perspectiveHand: [handEquip],
      }),
    );
    act(() => result.current.handleSkillAction(action));
    expect(result.current.transformMode?.zones).toEqual(['装备']);
    // 样本取自装备区牌(手牌装备牌 c-hand-equip 会产出「假产出」,不得成为样本)
    expect(result.current.transformMode?.wrapperName).toBe('无懈可击');
    // 手牌里的装备牌不可作原料:点击不选中
    act(() => result.current.handleCardClick(handEquip));
    expect(result.current.selectedCardId).toBeNull();
    // 装备区牌可点选(装备区点击经 GameView.handleEquipCardClick → handleCardClick)
    act(() => result.current.handleCardClick(equipCard));
    expect(result.current.selectedCardId).toBe('c-equip-on');
    expect(result.current.transformWrapperName).toBe('无懈可击');
  });

  it('原料区域 zones:未声明保持旧行为(手牌装备牌可选中);zones:["手牌"] 反向排除装备区牌', () => {
    const handEquip = makeCard({
      id: 'c-hand-equip',
      name: '诸葛连弩',
      suit: '♣',
      type: '装备牌',
    });
    const equipCard = makeCard({ id: 'c-equip-on', name: '青釭剑', suit: '♠', type: '装备牌' });
    const view = makePlayView();
    view.players[0].equipment = { 武器: 'c-equip-on' };
    view.cardMap = { 'c-equip-on': equipCard };

    // 未声明 zones:旧行为 —— 手牌里的装备牌可点选
    const legacy = jieweiAction();
    const { result: legacyRes } = renderPlay(
      makePlayParams({
        view,
        skillActions: [legacy],
        perspectiveHand: [handEquip],
      }),
    );
    act(() => legacyRes.current.handleSkillAction(legacy));
    act(() => legacyRes.current.handleCardClick(handEquip));
    expect(legacyRes.current.selectedCardId).toBe('c-hand-equip');

    // zones:['手牌']:手牌装备牌可选中,装备区牌被排除
    const handOnly = jieweiAction(['手牌']);
    const { result: handRes } = renderPlay(
      makePlayParams({
        view,
        skillActions: [handOnly],
        perspectiveHand: [handEquip],
      }),
    );
    act(() => handRes.current.handleSkillAction(handOnly));
    act(() => handRes.current.handleCardClick(equipCard));
    expect(handRes.current.selectedCardId).toBeNull();
    act(() => handRes.current.handleCardClick(handEquip));
    expect(handRes.current.selectedCardId).toBe('c-hand-equip');
  });
});

// ─── 回归:双击出牌必须清 pendingSkillAction ───
// 双击手牌出牌后,已 armed 的技能选目标模式(selectTarget 技能未选目标时点击按钮进入)
// 若不清空,下一次点座位会按陈旧 variant 提交技能(强袭·弃武器 → 误弃武器)。
describe('usePlayInteraction · 双击出牌与技能选目标模式互斥', () => {
  /** 强袭式 selectTarget 主动技:需选目标,无目标点击按钮后进入选目标模式 */
  function qiangxiSelectTargetAction(ownerId = 0): SkillActionDef {
    return {
      skillId: '强袭',
      ownerId,
      actionType: 'use',
      label: '强袭',
      style: 'primary',
      prompt: {
        type: 'selectTarget',
        title: '强袭:选择一名角色',
        targetFilter: { min: 1, max: 1, filter: (v, i) => v.players[i]?.alive === true },
      },
    };
  }

  it('进入技能选目标模式后双击无目标手牌出牌 → pendingSkillAction 被清空,再点座位不提交技能', () => {
    const send = vi.fn();
    const { result } = renderPlay(
      makePlayParams({
        view: makePlayView(),
        skillActions: [qiangxiSelectTargetAction(), trickNoTargetAction()],
        perspectiveHand: [TRICK_CARD],
        send,
      }),
    );
    // 点技能按钮(未选目标)→ 进入选目标模式(pendingSkillAction armed)
    act(() => result.current.handleSkillAction(qiangxiSelectTargetAction()));
    expect(result.current.skillTargetMode).toBe(true);
    // 双击无中生有:无目标牌直接出牌
    act(() => result.current.handleCardDoubleClick(TRICK_CARD));
    expect(sentCalls(send)).toEqual([
      { skillId: '无中生有', actionType: 'use', params: { cardId: 'c-trick' } },
    ]);
    // 选目标模式已被双击路径清空(与 handleCardClick 首行同款清理)
    expect(result.current.skillTargetMode).toBe(false);
    // 再点座位:不得用残留的 pendingSkillAction 提交 强袭
    act(() => result.current.handleTargetClick('P1'));
    expect(send.mock.calls.some((c) => c[0] === '强袭')).toBe(false);
  });
});

describe('usePlayInteraction · distribute 选牌与提交', () => {
  // 注:distribute(主动技)需 skillActions 中存在匹配且 active 的制衡 action,
  // 否则 hook 的自动取消 effect 会立即清除 distributeMode。makeZhihengAction 满足该条件。
  it('handleDistToggle 在 select 模式增删选中,且不超过 maxTotal', () => {
    const { result } = renderPlay(
      makePlayParams({ view: makePlayView(), skillActions: [makeZhihengAction()] }),
    );
    // 进入 select distribute 模式(制衡式,maxTotal=2)
    act(() =>
      result.current.setDistributeMode({
        skillId: '制衡',
        actionType: 'use',
        prompt: { ...ZHIHENG_PROMPT, maxTotal: 2 },
      }),
    );
    act(() => result.current.handleDistToggle('x1'));
    act(() => result.current.handleDistToggle('x2'));
    expect([...result.current.distSelected]).toEqual(['x1', 'x2']);
    // 超过 maxTotal=2,第三张不加入
    act(() => result.current.handleDistToggle('x3'));
    expect([...result.current.distSelected]).toEqual(['x1', 'x2']);
    // 再点已选取消
    act(() => result.current.handleDistToggle('x1'));
    expect([...result.current.distSelected]).toEqual(['x2']);
  });

  it('handleDistSubmit(select 模式)达 minTotal 后发送 cardIds 并退出', () => {
    const send = vi.fn();
    const { result } = renderPlay(
      makePlayParams({ view: makePlayView(), skillActions: [makeZhihengAction()], send }),
    );
    act(() =>
      result.current.setDistributeMode({
        skillId: '制衡',
        actionType: 'use',
        prompt: ZHIHENG_PROMPT,
      }),
    );
    act(() => result.current.handleDistToggle('y1'));
    act(() => result.current.handleDistToggle('y2'));
    act(() => result.current.handleDistSubmit());
    expect(sentCalls(send)).toEqual([
      { skillId: '制衡', actionType: 'use', params: { cardIds: ['y1', 'y2'] } },
    ]);
    expect(result.current.distributeMode).toBeNull();
  });

  it('handleDistSubmit(select 模式)不足 minTotal 时不发送', () => {
    const send = vi.fn();
    const { result } = renderPlay(
      makePlayParams({ view: makePlayView(), skillActions: [makeZhihengAction()], send }),
    );
    act(() =>
      result.current.setDistributeMode({
        skillId: '制衡',
        actionType: 'use',
        prompt: { ...ZHIHENG_PROMPT, minTotal: 2 },
      }),
    );
    act(() => result.current.handleDistToggle('z1')); // 只选 1 张,不足 minTotal=2
    act(() => result.current.handleDistSubmit());
    expect(send).not.toHaveBeenCalled();
  });

  it('handleDistClear 清空 distribute 选中与分配', () => {
    const { result } = renderPlay(
      makePlayParams({ view: makePlayView(), skillActions: [makeZhihengAction()] }),
    );
    act(() =>
      result.current.setDistributeMode({
        skillId: '制衡',
        actionType: 'use',
        prompt: ZHIHENG_PROMPT,
      }),
    );
    act(() => result.current.handleDistToggle('q1'));
    act(() => result.current.handleDistToggle('q2'));
    act(() => result.current.handleDistClear());
    expect(result.current.distSelected.size).toBe(0);
    expect(result.current.distAllocations).toEqual([]);
  });

  it('handleDistSelectAll(select 模式)全选所有候选牌', () => {
    const { result } = renderPlay(
      makePlayParams({
        view: makePlayView(),
        skillActions: [makeZhihengAction()],
        perspectiveHand: [KILL_CARD, PEACH_CARD, TRICK_CARD],
      }),
    );
    act(() =>
      result.current.setDistributeMode({
        skillId: '制衡',
        actionType: 'use',
        prompt: ZHIHENG_PROMPT,
      }),
    );
    // 候选 = perspectiveHand(手牌),cardIds 顺序与手牌一致
    expect(result.current.activeDistribute?.cardIds).toEqual([
      KILL_CARD.id,
      PEACH_CARD.id,
      TRICK_CARD.id,
    ]);
    act(() => result.current.handleDistSelectAll());
    expect([...result.current.distSelected]).toEqual([KILL_CARD.id, PEACH_CARD.id, TRICK_CARD.id]);
  });

  it('handleDistSelectAll(select 模式)受 maxTotal 截断,取前 maxTotal 张', () => {
    const { result } = renderPlay(
      makePlayParams({
        view: makePlayView(),
        skillActions: [makeZhihengAction()],
        perspectiveHand: [KILL_CARD, PEACH_CARD, TRICK_CARD],
      }),
    );
    act(() =>
      result.current.setDistributeMode({
        skillId: '制衡',
        actionType: 'use',
        prompt: { ...ZHIHENG_PROMPT, maxTotal: 2 },
      }),
    );
    act(() => result.current.handleDistSelectAll());
    // 候选 3 张,截断到 max=2,取前两张(阅读顺序)
    expect([...result.current.distSelected]).toEqual([KILL_CARD.id, PEACH_CARD.id]);
  });

  it('handleDistInvert(select 模式)反选取候选中未选的', () => {
    const { result } = renderPlay(
      makePlayParams({
        view: makePlayView(),
        skillActions: [makeZhihengAction()],
        perspectiveHand: [KILL_CARD, PEACH_CARD, TRICK_CARD],
      }),
    );
    act(() =>
      result.current.setDistributeMode({
        skillId: '制衡',
        actionType: 'use',
        prompt: ZHIHENG_PROMPT,
      }),
    );
    act(() => result.current.handleDistToggle(KILL_CARD.id));
    act(() => result.current.handleDistInvert());
    // 候选 3 张,选中1张(KILL),反选=未选的另两张
    expect([...result.current.distSelected]).toEqual([PEACH_CARD.id, TRICK_CARD.id]);
  });

  it('handleDistInvert(select 模式)超 maxTotal 取尾部', () => {
    const { result } = renderPlay(
      makePlayParams({
        view: makePlayView(),
        skillActions: [makeZhihengAction()],
        perspectiveHand: [KILL_CARD, PEACH_CARD, TRICK_CARD],
      }),
    );
    act(() =>
      result.current.setDistributeMode({
        skillId: '制衡',
        actionType: 'use',
        prompt: { ...ZHIHENG_PROMPT, maxTotal: 2 },
      }),
    );
    // 选 KILL,反选 → 未选[PEACH,TRICK] 共 2 张,不超 max=2 全保留
    act(() => result.current.handleDistToggle(KILL_CARD.id));
    act(() => result.current.handleDistInvert());
    expect([...result.current.distSelected]).toEqual([PEACH_CARD.id, TRICK_CARD.id]);
    // 现在选了 2 张,再反选 → 未选[KILL] 共 1 张 ≤ max=2,全保留
    act(() => result.current.handleDistInvert());
    expect([...result.current.distSelected]).toEqual([KILL_CARD.id]);
  });
});

// ─── 遗计/仁德(allocate / externalTargetSelection)distribute 路径 ───
// 与制衡(select)对称:遗计为被动 pending(isMyAwaiting && pending.prompt.type==='distribute'),
// 点玩家即分配选中牌;仁德为主动技(prompt 无 mode → externalTargetSelection),点玩家设为目标。

/** 遗计式 distribute prompt(被动 pending,mode=allocate)。 */
function yijiPrompt(overrides: Partial<DistributePrompt> = {}): DistributePrompt {
  return {
    type: 'distribute',
    mode: 'allocate',
    title: '遗计',
    cardIds: ['d1', 'd2'],
    allowSelf: true,
    maxPerTarget: 99,
    minTotal: 1,
    ...overrides,
  };
}

/** 构造被动 distribute(遗计)pending params。 */
function pendingDistributeParams(
  send: ReturnType<typeof vi.fn>,
  prompt: DistributePrompt,
  opts: { pendingRespondInfo?: { skillId: string } | null; hand?: Card[] } = {},
): PlayInteractionParams {
  const pending: PendingView = {
    type: 'awaits',
    atom: { type: '请求回应', params: {} } as unknown as PendingView['atom'],
    prompt,
    target: 0,
    isBlocking: true,
  };
  return makePlayParams({
    view: makePlayView(),
    skillActions: [],
    perspectiveHand: opts.hand ?? [],
    send: send as PlayInteractionParams['send'],
    isPerspectiveAwaiting: true,
    pending,
    pendingRespondInfo:
      opts.pendingRespondInfo !== undefined ? opts.pendingRespondInfo : { skillId: '遗计' },
  });
}

describe('usePlayInteraction · distribute(topBottom 观星族被动 pending)', () => {
  /** 观星 arrange prompt:引擎显式声明 topBottom(三个观星族 skill 共用)。 */
  function arrangePrompt(overrides: Partial<DistributePrompt> = {}): DistributePrompt {
    return {
      type: 'distribute',
      mode: 'select',
      topBottom: true,
      title: '观星：排列牌堆顶牌',
      cardIds: ['d1', 'd2', 'd3'],
      minTotal: 0,
      maxTotal: 3,
      ...overrides,
    };
  }

  it('按点选顺序置顶、未选中的观察牌置底,提交 {top,bottom}', () => {
    const send = vi.fn();
    const { result } = renderPlay(
      pendingDistributeParams(send, arrangePrompt(), { pendingRespondInfo: { skillId: '观星' } }),
    );
    // 点选顺序 = 摸牌顺序(top[0] 最先摸)
    act(() => result.current.handleDistToggle('d2'));
    act(() => result.current.handleDistToggle('d1'));
    act(() => result.current.handleDistSubmit());
    expect(sentCalls(send)).toEqual([
      {
        skillId: '观星',
        actionType: 'respond',
        params: { top: ['d2', 'd1'], bottom: ['d3'] },
      },
    ]);
  });

  it('不选任何牌 = 全部置底(仍是合法划分)', () => {
    const send = vi.fn();
    const { result } = renderPlay(
      pendingDistributeParams(send, arrangePrompt(), { pendingRespondInfo: { skillId: '界观星' } }),
    );
    act(() => result.current.handleDistSubmit());
    expect(sentCalls(send)).toEqual([
      {
        skillId: '界观星',
        actionType: 'respond',
        params: { top: [], bottom: ['d1', 'd2', 'd3'] },
      },
    ]);
  });

  it('未声明 topBottom 的 select 模式仍提交 cardIds', () => {
    const send = vi.fn();
    const { result } = renderPlay(
      pendingDistributeParams(send, arrangePrompt({ topBottom: undefined }), {
        pendingRespondInfo: { skillId: '贯石斧' },
      }),
    );
    act(() => result.current.handleDistToggle('d1'));
    act(() => result.current.handleDistSubmit());
    expect(sentCalls(send)).toEqual([
      { skillId: '贯石斧', actionType: 'respond', params: { cardIds: ['d1'] } },
    ]);
  });
});

describe('usePlayInteraction · distribute(遗计 allocate 被动分配)', () => {
  it('选牌后点玩家分配,提交发送 allocation', () => {
    const send = vi.fn();
    const { result } = renderPlay(pendingDistributeParams(send, yijiPrompt()));
    expect(result.current.isDistributeActive).toBe(true);
    // 选两张牌
    act(() => result.current.handleDistToggle('d1'));
    act(() => result.current.handleDistToggle('d2'));
    expect(result.current.distSelected.size).toBe(2);
    // 点玩家 P1 分配(allocate 内部分配路径)
    act(() => result.current.handleTargetClick('P1'));
    expect(result.current.distSelected.size).toBe(0); // 分配后清空选中
    expect(result.current.distAllocations).toContainEqual({ target: 1, cardIds: ['d1', 'd2'] });
    // 提交
    act(() => result.current.handleDistSubmit());
    expect(sentCalls(send)).toEqual([
      {
        skillId: '遗计',
        actionType: 'respond',
        params: { allocation: [{ target: 1, cardIds: ['d1', 'd2'] }] },
      },
    ]);
  });

  it('isTargetable 在 allocate 模式遵循 allowSelf=false(不能选自己)', () => {
    const { result } = renderPlay(
      pendingDistributeParams(vi.fn(), yijiPrompt({ allowSelf: false })),
    );
    // 自己(P0)不可选,P1(存活)可选
    expect(result.current.isTargetable(0)).toBe(false);
    expect(result.current.isTargetable(1)).toBe(true);
  });

  it('isTargetable 在 select 模式始终返回 false(制衡无目标)', () => {
    const { result } = renderPlay(
      pendingDistributeParams(vi.fn(), { ...yijiPrompt(), mode: 'select' }),
    );
    expect(result.current.isTargetable(0)).toBe(false);
    expect(result.current.isTargetable(1)).toBe(false);
  });

  it('点玩家分配超过 maxPerTarget 时不新增该目标的分配', () => {
    const send = vi.fn();
    // maxPerTarget=1:一次选 2 张分配给同一玩家会被拒
    const { result } = renderPlay(pendingDistributeParams(send, yijiPrompt({ maxPerTarget: 1 })));
    act(() => result.current.handleDistToggle('d1'));
    act(() => result.current.handleDistToggle('d2'));
    act(() => result.current.handleTargetClick('P1'));
    // 2 张 > maxPerTarget(1) → 不分配,但选中仍被清空
    expect(result.current.distAllocations).toEqual([]);
    // 一张一张分配则成功(每张 1,不超限)
    act(() => result.current.handleDistToggle('d1'));
    act(() => result.current.handleTargetClick('P1'));
    expect(result.current.distAllocations).toContainEqual({ target: 1, cardIds: ['d1'] });
  });

  it('handleDistAllocate 达 maxPerTarget 后不再向该目标追加', () => {
    const send = vi.fn();
    const { result } = renderPlay(pendingDistributeParams(send, yijiPrompt({ maxPerTarget: 1 })));
    act(() => result.current.handleDistToggle('d1'));
    act(() => result.current.handleDistAllocate(1));
    expect(result.current.distAllocations).toEqual([{ target: 1, cardIds: ['d1'] }]);
    // 该目标已满 1,再分配一张被拒
    act(() => result.current.handleDistToggle('d2'));
    act(() => result.current.handleDistAllocate(1));
    expect(result.current.distAllocations).toEqual([{ target: 1, cardIds: ['d1'] }]);
  });

  it('pendingRespondInfo 为 null 时 skillId 回退 "系统规则"', () => {
    const send = vi.fn();
    const { result } = renderPlay(
      pendingDistributeParams(send, yijiPrompt(), { pendingRespondInfo: null }),
    );
    act(() => result.current.handleDistToggle('d1'));
    act(() => result.current.handleTargetClick('P1'));
    act(() => result.current.handleDistSubmit());
    expect(sentCalls(send)[0].skillId).toBe('系统规则');
  });

  it('allocate 提交总数不足 minTotal 时不发送', () => {
    const send = vi.fn();
    const { result } = renderPlay(pendingDistributeParams(send, yijiPrompt({ minTotal: 3 })));
    act(() => result.current.handleDistToggle('d1'));
    act(() => result.current.handleTargetClick('P1')); // 只分配 1 张 < minTotal 3
    act(() => result.current.handleDistSubmit());
    expect(send).not.toHaveBeenCalled();
  });
});

describe('usePlayInteraction · distribute(仁德 externalTargetSelection 主动分配)', () => {
  /** 仁德 prompt:无 mode → externalTargetSelection=true,点玩家设为目标。 */
  const RENDE_PROMPT: DistributePrompt = {
    type: 'distribute',
    title: '仁德',
    source: 'hand',
    minTotal: 1,
    maxTotal: 99,
    allowSelf: false,
    maxPerTarget: 99,
  };

  /** 仁德 action:prompt 无 mode → externalTargetSelection=true,点玩家设为目标。 */
  function rendeAction(): SkillActionDef {
    return {
      skillId: '仁德',
      ownerId: 0,
      actionType: 'use',
      label: '仁德',
      prompt: RENDE_PROMPT,
      activeWhen: (ctx) => defaultPlayActive(ctx),
    };
  }

  it('点玩家设为目标(externalTargetSelection),提交发送单目标 allocation', () => {
    const send = vi.fn();
    const { result } = renderPlay(
      makePlayParams({
        view: makePlayView(),
        skillActions: [rendeAction()],
        perspectiveHand: [KILL_CARD, PEACH_CARD],
        send,
      }),
    );
    act(() =>
      result.current.setDistributeMode({
        skillId: '仁德',
        actionType: 'use',
        prompt: RENDE_PROMPT,
      }),
    );
    expect(result.current.activeDistribute?.externalTargetSelection).toBe(true);
    // 选一张手牌
    act(() => result.current.handleDistToggle(KILL_CARD.id));
    // 点 P1 设为目标(externalTargetSelection 分支)
    act(() => result.current.handleTargetClick('P1'));
    expect(result.current.distTargetName).toBe('P1');
    // 再点 P1 取消目标
    act(() => result.current.handleTargetClick('P1'));
    expect(result.current.distTargetName).toBeNull();
    // 重新选目标并提交
    act(() => result.current.handleTargetClick('P1'));
    act(() => result.current.handleDistSubmit());
    expect(sentCalls(send)).toEqual([
      {
        skillId: '仁德',
        actionType: 'use',
        params: { allocation: [{ target: 1, cardIds: [KILL_CARD.id] }] },
      },
    ]);
  });

  it('externalTargetSelection 未选目标时提交不发送', () => {
    const send = vi.fn();
    const { result } = renderPlay(
      makePlayParams({
        view: makePlayView(),
        skillActions: [rendeAction()],
        perspectiveHand: [KILL_CARD],
        send,
      }),
    );
    act(() =>
      result.current.setDistributeMode({
        skillId: '仁德',
        actionType: 'use',
        prompt: RENDE_PROMPT,
      }),
    );
    act(() => result.current.handleDistToggle(KILL_CARD.id));
    // 未点玩家(无 distTargetName)
    act(() => result.current.handleDistSubmit());
    expect(send).not.toHaveBeenCalled();
  });
});

// 回归(界仁德「每次只能交给一名角色」):distribute prompt 的 maxTargets 上限
// 必须同时被座位可选性(isTargetable)与分配写入(handleDistAllocate/handleSeatClick)拦截。
describe('usePlayInteraction · distribute maxTargets(界仁德「仅一名目标」)', () => {
  /** 3 人视图(P2 存活):用于验证选满上限后另一名合法目标不可再选。 */
  function make3pView(): GameView {
    const view = makePlayView();
    view.players.push({
      index: 2,
      name: 'P2',
      character: 'X',
      health: 4,
      maxHealth: 4,
      alive: true,
      equipment: {},
      skills: [],
      handCount: 0,
      marks: [],
    });
    return view;
  }

  it('externalTargetSelection:选满 maxTargets=1 后另一座位不可选,取消后可重选', () => {
    const send = vi.fn();
    const prompt: DistributePrompt = {
      type: 'distribute',
      mode: 'allocate',
      title: '界仁德',
      source: 'hand',
      minTotal: 1,
      maxTotal: 99,
      minPerTarget: 1,
      maxPerTarget: 99,
      allowSelf: false,
      maxTargets: 1,
    };
    const action: SkillActionDef = {
      skillId: '界仁德',
      ownerId: 0,
      actionType: 'use',
      label: '界仁德',
      prompt,
      activeWhen: (ctx) => defaultPlayActive(ctx),
    };
    const { result } = renderPlay(
      makePlayParams({
        view: make3pView(),
        skillActions: [action],
        perspectiveHand: [KILL_CARD],
        send,
      }),
    );
    act(() =>
      result.current.setDistributeMode({ skillId: '界仁德', actionType: 'use', prompt }),
    );
    act(() => result.current.handleDistToggle(KILL_CARD.id));
    // 未选目标前 P1/P2 均可选
    expect(result.current.isTargetable(1)).toBe(true);
    expect(result.current.isTargetable(2)).toBe(true);
    // 点 P1 设为目标 → 选满 1 个:P2 不可选(点它被拦下,目标不变)
    act(() => result.current.handleTargetClick('P1'));
    expect(result.current.distTargetName).toBe('P1');
    expect(result.current.isTargetable(2)).toBe(false);
    act(() => result.current.handleTargetClick('P2'));
    expect(result.current.distTargetName).toBe('P1');
    // 再点 P1 取消目标 → P2 重新可选
    expect(result.current.isTargetable(1)).toBe(true);
    act(() => result.current.handleTargetClick('P1'));
    expect(result.current.distTargetName).toBeNull();
    expect(result.current.isTargetable(2)).toBe(true);
    // 改选 P2 并提交:单目标 allocation
    act(() => result.current.handleTargetClick('P2'));
    act(() => result.current.handleDistSubmit());
    expect(sentCalls(send)).toEqual([
      {
        skillId: '界仁德',
        actionType: 'use',
        params: { allocation: [{ target: 2, cardIds: [KILL_CARD.id] }] },
      },
    ]);
  });

  it('内部 allocate:达 maxTargets 后不能分配给新目标,仍可向已选目标追加', () => {
    const send = vi.fn();
    const view = make3pView();
    const prompt = yijiPrompt({ cardIds: ['d1', 'd2', 'd3'], maxTargets: 1 });
    const pending: PendingView = {
      type: 'awaits',
      atom: { type: '请求回应', params: {} } as unknown as PendingView['atom'],
      prompt,
      target: 0,
      isBlocking: true,
    };
    const { result } = renderPlay(
      makePlayParams({
        view,
        skillActions: [],
        send: send as PlayInteractionParams['send'],
        isPerspectiveAwaiting: true,
        pending,
        pendingRespondInfo: { skillId: '遗计' },
      }),
    );
    // 分配 d1 给 P1
    act(() => result.current.handleDistToggle('d1'));
    act(() => result.current.handleTargetClick('P1'));
    expect(result.current.distAllocations).toEqual([{ target: 1, cardIds: ['d1'] }]);
    // 已选满 1 个目标:P2 不可选,P1 仍可点(追加)
    expect(result.current.isTargetable(2)).toBe(false);
    expect(result.current.isTargetable(1)).toBe(true);
    // 选 d2 点 P2 → 被 isTargetable 拦下,不新增 P2
    act(() => result.current.handleDistToggle('d2'));
    act(() => result.current.handleTargetClick('P2'));
    expect(result.current.distAllocations).toEqual([{ target: 1, cardIds: ['d1'] }]);
    // 点 P1 追加:同一目标不受 maxTargets 限制
    act(() => result.current.handleTargetClick('P1'));
    expect(result.current.distAllocations).toEqual([
      { target: 1, cardIds: ['d1'] },
      { target: 1, cardIds: ['d2'] },
    ]);
    // 直接调 handleDistAllocate(P2) 也被 maxTargets 拦下
    act(() => result.current.handleDistToggle('d3'));
    act(() => result.current.handleDistAllocate(2));
    expect(result.current.distAllocations).toEqual([
      { target: 1, cardIds: ['d1'] },
      { target: 1, cardIds: ['d2'] },
    ]);
  });
});

describe('usePlayInteraction · 回合结束 / 选区清理', () => {
  it('handleEndTurn 在自己回合发送 end', () => {
    const send = vi.fn();
    const { result } = renderPlay(makePlayParams({ view: makePlayView(), skillActions: [], send }));
    act(() => result.current.handleEndTurn());
    expect(sentCalls(send)).toEqual([{ skillId: '回合管理', actionType: 'end', params: {} }]);
  });

  // ─── 结束回合防误触:本回合未出牌且仍有可出动作 → 两步确认 ───

  /** 有可出动作(无中生有,无目标)的出牌阶段参数 */
  function playableParams(send: PlayInteractionParams['send']) {
    return makePlayParams({
      view: makePlayView(),
      skillActions: [trickNoTargetAction()],
      perspectiveHand: [TRICK_CARD],
      send,
    });
  }

  it('本回合未出牌且有可出动作:第一次不发送,只进入待确认;再点一次才结束', () => {
    const send = vi.fn();
    const { result } = renderPlay(playableParams(send));

    act(() => result.current.handleEndTurn());
    expect(send).not.toHaveBeenCalled();
    expect(result.current.endTurnArmed).toBe(true);

    act(() => result.current.handleEndTurn());
    expect(sentCalls(send)).toEqual([{ skillId: '回合管理', actionType: 'end', params: {} }]);
    expect(result.current.endTurnArmed).toBe(false);
  });

  it('待确认态 3 秒后自动解除,解除后再点重新进入待确认', () => {
    vi.useFakeTimers();
    try {
      const send = vi.fn();
      const { result } = renderPlay(playableParams(send));
      act(() => result.current.handleEndTurn());
      expect(result.current.endTurnArmed).toBe(true);

      act(() => {
        vi.advanceTimersByTime(2999);
      });
      expect(result.current.endTurnArmed).toBe(true);
      act(() => {
        vi.advanceTimersByTime(1);
      });
      expect(result.current.endTurnArmed).toBe(false);

      act(() => result.current.handleEndTurn());
      expect(result.current.endTurnArmed).toBe(true);
      expect(send).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('本回合已出过牌:一键结束,不再二次确认', () => {
    const send = vi.fn();
    const { result } = renderPlay(playableParams(send));

    act(() => result.current.handleCardClick(TRICK_CARD));
    act(() => result.current.handlePlayCard());
    expect(sentCalls(send)).toHaveLength(1);

    act(() => result.current.handleEndTurn());
    expect(sentCalls(send)).toHaveLength(2);
    expect(sentCalls(send)[1]).toEqual({ skillId: '回合管理', actionType: 'end', params: {} });
    expect(result.current.endTurnArmed).toBe(false);
  });

  it('待确认态下提交出牌立即解除', () => {
    const send = vi.fn();
    const { result } = renderPlay(playableParams(send));

    act(() => result.current.handleEndTurn());
    expect(result.current.endTurnArmed).toBe(true);

    act(() => result.current.handleCardClick(TRICK_CARD));
    act(() => result.current.handlePlayCard());
    expect(result.current.endTurnArmed).toBe(false);

    act(() => result.current.handleEndTurn());
    expect(sentCalls(send)[1]).toEqual({ skillId: '回合管理', actionType: 'end', params: {} });
  });

  it('回合切换后解除待确认', () => {
    const send = vi.fn();
    const { result, rerender } = renderPlay(playableParams(send));
    act(() => result.current.handleEndTurn());
    expect(result.current.endTurnArmed).toBe(true);

    rerender(
      makePlayParams({
        view: makePlayView({ currentPlayerIndex: 1 }),
        skillActions: [trickNoTargetAction()],
        perspectiveHand: [TRICK_CARD],
        send,
      }),
    );
    expect(result.current.endTurnArmed).toBe(false);
  });

  it('阻塞型询问出现时解除待确认', () => {
    const send = vi.fn();
    const { result, rerender } = renderPlay(playableParams(send));
    act(() => result.current.handleEndTurn());
    expect(result.current.endTurnArmed).toBe(true);

    rerender(
      makePlayParams({
        ...playableParams(send),
        isPerspectiveAwaiting: true,
        pendingTargetIdx: 0,
        pending: {
          type: 'awaits',
          atom: { type: '重洗' },
          prompt: { type: 'confirm', title: '是否发动' },
          target: 0,
          isBlocking: true,
        },
      }),
    );
    expect(result.current.endTurnArmed).toBe(false);
  });

  it('handleEndTurn 非自己回合不发送', () => {
    const send = vi.fn();
    const { result } = renderPlay(
      makePlayParams({ view: makePlayView({ currentPlayerIndex: 1 }), skillActions: [], send }),
      false,
    );
    act(() => result.current.handleEndTurn());
    expect(send).not.toHaveBeenCalled();
  });

  it('cancelSelection 清空选中牌与目标', () => {
    const { result } = renderPlay(
      makePlayParams({
        view: makePlayView(),
        skillActions: [killUseAction()],
        perspectiveHand: [KILL_CARD],
      }),
    );
    act(() => result.current.handleCardClick(KILL_CARD));
    act(() => result.current.handleTargetClick('P1'));
    expect(result.current.selectedCardId).toBe('c-kill');
    expect(result.current.selectedTarget).toBe('P1');
    act(() => result.current.cancelSelection());
    expect(result.current.selectedCardId).toBeNull();
    expect(result.current.selectedTarget).toBeNull();
  });
});

// ─── Bug 3: 铁索连环重铸(替代出牌方式 altActions)───
// 铁索连环有 use(横置/重置)和 recast(重铸)两个 action。
// recast 的 prompt.type='useCard',actionType='recast',不属于 use action,
// 需通过 altActions 渲染为额外按钮。

describe('usePlayInteraction · altActions(替代出牌方式)', () => {
  const CHAIN_CARD = makeCard({
    id: 'c-chain',
    name: '铁索连环',
    type: '锦囊牌',
    trickSubtype: '普通锦囊',
  });

  /** 铁索连环 use action:横置/重置 1-2 名角色(需目标) */
  function chainUseAction(ownerId = 0): SkillActionDef {
    return {
      skillId: '铁索连环',
      ownerId,
      actionType: 'use',
      label: '铁索连环',
      style: 'primary',
      prompt: {
        type: 'useCardAndTarget',
        title: '铁索连环',
        cardFilter: { filter: (c) => c.name === '铁索连环', min: 1, max: 1 },
        targetFilter: { min: 1, max: 2 },
      },
      activeWhen: (ctx) =>
        defaultPlayActive(ctx) &&
        (ctx.view.players[ctx.perspectiveIdx]?.hand?.some((c) => c.name === '铁索连环') ?? false),
    };
  }

  /** 铁索连环 recast action:重铸(弃此牌,摸一张) */
  function chainRecastAction(ownerId = 0): SkillActionDef {
    return {
      skillId: '铁索连环',
      ownerId,
      actionType: 'recast',
      label: '铁索连环·重铸',
      style: 'primary',
      prompt: {
        type: 'useCard',
        title: '铁索连环:重铸(弃此牌,摸一张)',
        cardFilter: { filter: (c) => c.name === '铁索连环', min: 1, max: 1 },
      },
      activeWhen: (ctx) =>
        defaultPlayActive(ctx) &&
        (ctx.view.players[ctx.perspectiveIdx]?.hand?.some((c) => c.name === '铁索连环') ?? false),
    };
  }

  /** activeWhen 检查 view.players[0].hand,需在视图中设置手牌 */
  function makeChainView(opts: { currentPlayerIndex?: number } = {}): GameView {
    const view = makePlayView({ currentPlayerIndex: opts.currentPlayerIndex });
    view.players[0].hand = [CHAIN_CARD];
    return view;
  }

  it('选中铁索连环后 altActions 含 recast(替代出牌按钮可见)', () => {
    const { result } = renderPlay(
      makePlayParams({
        view: makeChainView(),
        skillActions: [chainUseAction(), chainRecastAction()],
        perspectiveHand: [CHAIN_CARD],
      }),
    );
    act(() => result.current.handleCardClick(CHAIN_CARD));
    expect(result.current.altActions).toHaveLength(1);
    expect(result.current.altActions[0].actionType).toBe('recast');
    expect(result.current.altActions[0].label).toBe('铁索连环·重铸');
  });

  it('未选牌时 altActions 为空', () => {
    const { result } = renderPlay(
      makePlayParams({
        view: makePlayView(),
        skillActions: [chainUseAction(), chainRecastAction()],
        perspectiveHand: [CHAIN_CARD],
      }),
    );
    expect(result.current.altActions).toEqual([]);
  });

  it('点击 recast 按钮发送 recast action(useCard 参数)', () => {
    const send = vi.fn();
    const { result } = renderPlay(
      makePlayParams({
        view: makeChainView(),
        skillActions: [chainUseAction(), chainRecastAction()],
        perspectiveHand: [CHAIN_CARD],
        send,
      }),
    );
    act(() => result.current.handleCardClick(CHAIN_CARD));
    // 点击重铸按钮 → handleSkillAction(recastAction)
    const recastAction = result.current.altActions[0];
    expect(recastAction).toBeDefined();
    act(() => result.current.handleSkillAction(recastAction));
    expect(sentCalls(send)).toEqual([
      {
        skillId: '铁索连环',
        actionType: 'recast',
        params: { cardId: 'c-chain', cardIds: ['c-chain'] },
      },
    ]);
  });

  it('非自己回合时 recast 不 active,altActions 为空', () => {
    const { result } = renderPlay(
      makePlayParams({
        view: makeChainView({ currentPlayerIndex: 1 }),
        skillActions: [chainUseAction(), chainRecastAction()],
        perspectiveHand: [CHAIN_CARD],
      }),
      false,
    );
    act(() => result.current.handleCardClick(CHAIN_CARD));
    expect(result.current.altActions).toEqual([]);
  });

  it('非铁索连环牌不产生 altActions', () => {
    const { result } = renderPlay(
      makePlayParams({
        view: makePlayView(),
        skillActions: [killUseAction(), chainRecastAction()],
        perspectiveHand: [KILL_CARD],
      }),
    );
    act(() => result.current.handleCardClick(KILL_CARD));
    expect(result.current.altActions).toEqual([]);
  });

  // Bug:选中桃后多出"出桃"/"火攻"按钮。根因 findAltActionsForCard 未排除 respond 类 action,
  // 将桃.respond(标签"出桃")、火攻.respond(标签"火攻", cardFilter 全匹配)误当替代出牌方式。
  it('选中桃后 altActions 不含 respond 类 action(出桃/火攻按钮不再多出)', () => {
    const peachRespond: SkillActionDef = {
      skillId: '桃',
      ownerId: 0,
      actionType: 'respond',
      label: '出桃',
      prompt: {
        type: 'useCard',
        title: '出桃救援',
        cardFilter: { filter: (c) => c.name === '桃', min: 1, max: 1 },
      },
    };
    const fireRespond: SkillActionDef = {
      skillId: '火攻',
      ownerId: 0,
      actionType: 'respond',
      label: '火攻',
      prompt: {
        type: 'useCard',
        title: '火攻',
        cardFilter: { filter: () => true, min: 1, max: 1 },
      },
    };
    const view = makePlayView();
    view.players[0].hand = [PEACH_CARD];
    const { result } = renderPlay(
      makePlayParams({
        view,
        skillActions: [peachUseAction(), peachRespond, fireRespond],
        perspectiveHand: [PEACH_CARD],
      }),
    );
    act(() => result.current.handleCardClick(PEACH_CARD));
    expect(result.current.altActions).toEqual([]);
  });
});

// ─── Bug 4: 桃满血时不可出 ───
// 桃 use action 添加 activeWhen: 满血时返回 false,阻止出牌按钮渲染。

describe('usePlayInteraction · 桃满血限制(activeWhen)', () => {
  /** 与 engine/skills/桃.ts onMount 声明同源的 activeWhen */
  function peachHealthActiveWhen(ctx: { view: GameView; perspectiveIdx: number }): boolean {
    if (!defaultPlayActive(ctx)) return false;
    const p = ctx.view.players[ctx.perspectiveIdx];
    return p ? p.health < p.maxHealth : false;
  }

  /** 带满血限制的桃 use action */
  function peachUseActionWithHealthCheck(ownerId = 0): SkillActionDef {
    return {
      skillId: '桃',
      ownerId,
      actionType: 'use',
      label: '桃',
      style: 'primary',
      prompt: {
        type: 'useCardAndTarget',
        title: '使用桃',
        cardFilter: { filter: (c) => c.name === '桃', min: 1, max: 1 },
        selfTarget: true,
        targetFilter: { min: 1, max: 1 },
      },
      activeWhen: peachHealthActiveWhen,
    };
  }

  /** 可配置 P0 体力/体力的视图 */
  function makePeachView(opts: { health?: number; maxHealth?: number } = {}): GameView {
    const view = makePlayView();
    view.players[0].health = opts.health ?? 4;
    view.players[0].maxHealth = opts.maxHealth ?? 4;
    return view;
  }

  it('满血时桃 use action 不 active,出牌按钮不渲染', () => {
    const { result } = renderPlay(
      makePlayParams({
        view: makePeachView({ health: 4, maxHealth: 4 }),
        skillActions: [peachUseActionWithHealthCheck()],
        perspectiveHand: [PEACH_CARD],
      }),
    );
    act(() => result.current.handleCardClick(PEACH_CARD));
    // selectedActive=false → 出牌按钮条件不满足(GameView 渲染需 selectedActive && playButtonState)
    expect(result.current.selectedActive).toBe(false);
  });

  it('受伤时桃 use action 正常 active,可出牌', () => {
    const { result } = renderPlay(
      makePlayParams({
        view: makePeachView({ health: 2, maxHealth: 4 }),
        skillActions: [peachUseActionWithHealthCheck()],
        perspectiveHand: [PEACH_CARD],
      }),
    );
    act(() => result.current.handleCardClick(PEACH_CARD));
    expect(result.current.selectedActive).toBe(true);
    expect(result.current.playButtonState).toEqual({ canPlay: true, targetLabel: '' });
  });

  it('满血时出桃后端不被调用(无 send 调用)', () => {
    const send = vi.fn();
    const { result } = renderPlay(
      makePlayParams({
        view: makePeachView({ health: 4, maxHealth: 4 }),
        skillActions: [peachUseActionWithHealthCheck()],
        perspectiveHand: [PEACH_CARD],
        send,
      }),
    );
    act(() => result.current.handleCardClick(PEACH_CARD));
    // 满血时 selectedActive=false → handlePlayCard 早退(use action 不 active)
    act(() => result.current.handlePlayCard());
    expect(send).not.toHaveBeenCalled();
  });

  it('受伤时出桃正常发送 use action', () => {
    const send = vi.fn();
    const { result } = renderPlay(
      makePlayParams({
        view: makePeachView({ health: 2, maxHealth: 4 }),
        skillActions: [peachUseActionWithHealthCheck()],
        perspectiveHand: [PEACH_CARD],
        send,
      }),
    );
    act(() => result.current.handleCardClick(PEACH_CARD));
    act(() => result.current.handlePlayCard());
    expect(sentCalls(send)).toEqual([
      { skillId: '桃', actionType: 'use', params: { cardId: 'c-peach', targets: [0] } },
    ]);
  });
});

// ─── confirm 型主动技(据守/苦肉等):点按钮直接发动 ───
// prompt.type==='confirm' 的 use action 点击后直接 send(无参数),
// 不再弹二次确认框——「不点按钮」即「不发动」,弹窗属于冗余交互,已移除。
// 被动询问(请求回应 pending 的 confirm 面板)不受影响,仍由 AwaitingPrompt 渲染。
describe('usePlayInteraction · confirm 型主动技直发(据守)', () => {
  /** 据守 use action(与 engine/skills/据守.ts onMount 声明同源):prompt.type==='confirm' */
  function jushouAction(ownerId = 0): SkillActionDef {
    return {
      skillId: '据守',
      ownerId,
      actionType: 'use',
      label: '据守',
      style: 'primary',
      prompt: {
        type: 'confirm',
        title: '是否发动据守?(翻面摸四张,然后弃置一张手牌)',
        confirmLabel: '发动',
        cancelLabel: '不发动',
      },
    };
  }

  it('点 confirm 型 action 按钮:直接发送 use action(无二次确认)', () => {
    const send = vi.fn();
    const { result } = renderPlay(
      makePlayParams({
        view: makePlayView(),
        skillActions: [jushouAction()],
        send,
      }),
    );
    act(() => result.current.handleSkillAction(jushouAction()));
    // 直接发送 use action(confirm 型无额外参数),无中间确认状态
    expect(sentCalls(send)).toEqual([{ skillId: '据守', actionType: 'use', params: {} }]);
  });
});

// ─── 声明型主动技(蛊惑/界蛊惑):声明编码进 actionType,浏览器必须原样提交 ───
// 声明(杀/桃/酒)不是客户端能构造的 params,而是 action 身份的一部分:引擎注册
// `use:杀` / `use:桃` / `use:酒`,客户端按同一 actionType 提交(与 界渐营/界矫诏 的
// `transform:<牌名>` 同款约定)。浏览器路径 = 选扣置牌 → 点「蛊惑·X」替代出牌按钮 → 出牌。
describe('usePlayInteraction · 声明型主动技(蛊惑)的 actionType 原样提交', () => {
  /** 扣置用的牌(任意手牌都能扣,声明与牌面无关) */
  const DOWN_CARD = makeCard({ id: 'c-down', name: '闪', suit: '♥', color: '红' });

  /** 蛊惑·杀(镜像 engine/skills/蛊惑.ts onMount 的 `use:杀` 声明) */
  function guhuoKillAction(ownerId = 0): SkillActionDef {
    return {
      skillId: '蛊惑',
      ownerId,
      actionType: 'use:杀',
      label: '蛊惑·杀',
      style: 'danger',
      prompt: {
        type: 'useCardAndTarget',
        title: '蛊惑:扣置一张手牌,声明为【杀】使用',
        cardFilter: { filter: () => true, min: 1, max: 1 },
        targetFilter: { min: 1, max: 1, filter: (v, i) => v.players[i]?.alive === true },
      },
      activeWhen: (ctx) => defaultPlayActive(ctx),
    };
  }

  /** 蛊惑·桃(镜像 `use:桃`:selfTarget 自疗) */
  function guhuoPeachAction(ownerId = 0): SkillActionDef {
    return {
      skillId: '蛊惑',
      ownerId,
      actionType: 'use:桃',
      label: '蛊惑·桃',
      style: 'primary',
      prompt: {
        type: 'useCardAndTarget',
        title: '蛊惑:扣置一张手牌,声明为【桃】使用',
        cardFilter: { filter: () => true, min: 1, max: 1 },
        targetFilter: { min: 0, max: 1 },
        selfTarget: true,
      },
      activeWhen: (ctx) => defaultPlayActive(ctx),
    };
  }

  /** 蛊惑·酒(镜像 `use:酒`:无目标) */
  function guhuoWineAction(ownerId = 0): SkillActionDef {
    return {
      skillId: '蛊惑',
      ownerId,
      actionType: 'use:酒',
      label: '蛊惑·酒',
      style: 'primary',
      prompt: {
        type: 'useCard',
        title: '蛊惑:扣置一张手牌,声明为【酒】使用',
        cardFilter: { filter: () => true, min: 1, max: 1 },
      },
      activeWhen: (ctx) => defaultPlayActive(ctx),
    };
  }

  function makeGuhuoView(): GameView {
    const view = makePlayView();
    view.players[0].hand = [DOWN_CARD];
    return view;
  }

  it('选牌 → 蛊惑·杀 → 选目标 → 出牌:发送 use:杀(而非硬编码 use)', () => {
    const send = vi.fn();
    const { result } = renderPlay(
      makePlayParams({
        view: makeGuhuoView(),
        skillActions: [guhuoKillAction()],
        perspectiveHand: [DOWN_CARD],
        send,
      }),
    );
    act(() => result.current.handleCardClick(DOWN_CARD));
    const declared = result.current.altActions.find((a) => a.actionType === 'use:杀');
    expect(declared, '选中扣置牌后应出现「蛊惑·杀」替代出牌按钮').toBeDefined();

    act(() => result.current.handleSkillAction(declared!));
    expect(result.current.selectedCardId).toBe('c-down');
    act(() => result.current.handleTargetClick('P1'));
    expect(result.current.selectedTarget).toBe('P1');
    act(() => result.current.handlePlayCard());

    expect(sentCalls(send)).toEqual([
      { skillId: '蛊惑', actionType: 'use:杀', params: { cardId: 'c-down', targets: [1] } },
    ]);
  });

  it('选牌 → 蛊惑·桃(自疗)→ 出牌:发送 use:桃 + targets=[自己]', () => {
    const send = vi.fn();
    const { result } = renderPlay(
      makePlayParams({
        view: makeGuhuoView(),
        skillActions: [guhuoPeachAction()],
        perspectiveHand: [DOWN_CARD],
        send,
      }),
    );
    act(() => result.current.handleCardClick(DOWN_CARD));
    const declared = result.current.altActions.find((a) => a.actionType === 'use:桃');
    expect(declared, '选中扣置牌后应出现「蛊惑·桃」替代出牌按钮').toBeDefined();

    act(() => result.current.handleSkillAction(declared!));
    act(() => result.current.handlePlayCard());

    expect(sentCalls(send)).toEqual([
      { skillId: '蛊惑', actionType: 'use:桃', params: { cardId: 'c-down', targets: [0] } },
    ]);
  });

  it('选牌 → 蛊惑·酒(无目标)→ 点按钮即发送 use:酒', () => {
    const send = vi.fn();
    const { result } = renderPlay(
      makePlayParams({
        view: makeGuhuoView(),
        skillActions: [guhuoWineAction()],
        perspectiveHand: [DOWN_CARD],
        send,
      }),
    );
    act(() => result.current.handleCardClick(DOWN_CARD));
    const declared = result.current.altActions.find((a) => a.actionType === 'use:酒');
    expect(declared, '选中扣置牌后应出现「蛊惑·酒」替代出牌按钮').toBeDefined();

    act(() => result.current.handleSkillAction(declared!));

    expect(sentCalls(send)).toEqual([
      { skillId: '蛊惑', actionType: 'use:酒', params: { cardId: 'c-down', cardIds: ['c-down'] } },
    ]);
  });
});

// ─── handler 引用稳定化(memo comparator 命中的前置条件)───
// PlayerCardLarge / EquipColumn / HandCard / PlayerSeatView 的 memo comparator 逐项比较
// handler 引用;这些 handler 的依赖含 view(每条 WS 消息都是新对象)→ 引用每次重建 →
// comparator 恒失配。稳定化用 useEventCallback(恒定引用 + 调用最新闭包)。
// 这两条用例分别守住「恒定」和「不冻结」:只满足恒定而冻结闭包 = 陈旧 handler bug。
describe('usePlayInteraction · 跨模式 handler 引用稳定化', () => {
  /** 模拟一次 WS 全量 view 重建:players/player/equipment/marks/hand 全是新引用
   *  (与视图维护链路的手写深拷贝同形)。 */
  function rebuildView(v: GameView): GameView {
    return {
      ...v,
      players: v.players.map((p) => ({
        ...p,
        equipment: { ...p.equipment },
        marks: [...p.marks],
        skills: [...p.skills],
        hand: p.hand ? p.hand.map((c) => ({ ...c })) : p.hand,
      })),
    };
  }

  it('view 换新对象后 4 个跨模式 handler 引用恒定', () => {
    const skillActions = [killUseAction()];
    const { result, rerender } = renderPlay(
      makePlayParams({ view: makePlayView(), skillActions, perspectiveHand: [KILL_CARD] }),
    );
    const first = {
      handleCardClick: result.current.handleCardClick,
      handleCardDoubleClick: result.current.handleCardDoubleClick,
      handleTargetClick: result.current.handleTargetClick,
      handleSkillAction: result.current.handleSkillAction,
    };

    rerender(
      makePlayParams({
        view: rebuildView(makePlayView()),
        skillActions,
        perspectiveHand: [KILL_CARD],
      }),
    );

    expect(result.current.handleCardClick).toBe(first.handleCardClick);
    expect(result.current.handleCardDoubleClick).toBe(first.handleCardDoubleClick);
    expect(result.current.handleTargetClick).toBe(first.handleTargetClick);
    expect(result.current.handleSkillAction).toBe(first.handleSkillAction);
  });

  it('引用恒定不等于冻结闭包:rerender 后 handler 必须读最新 view/pending', () => {
    const DIST_CARD = makeCard({ id: 'c-dist', name: '杀', subtype: '杀' });
    const pending: PendingView = {
      type: 'awaits',
      target: 0,
      isBlocking: true,
      atom: { type: '请求回应', requestType: '制衡', target: 0 } as PendingView['atom'],
      prompt: {
        type: 'distribute',
        title: '制衡',
        mode: 'select',
        source: 'hand',
        minTotal: 1,
        maxTotal: 2,
      },
    };
    const { result, rerender } = renderPlay(
      makePlayParams({ view: makePlayView(), skillActions: [], perspectiveHand: [DIST_CARD] }),
    );
    // 首次渲染拿到的引用(此时 distribute 未激活)
    const stableClick = result.current.handleCardClick;

    rerender(
      makePlayParams({
        view: makePlayView(),
        skillActions: [],
        perspectiveHand: [DIST_CARD],
        pending,
        isPerspectiveAwaiting: true,
      }),
    );

    // 恒定引用必须指向最新闭包 → 走 distribute 选牌分支(而非落回出牌选中)
    act(() => stableClick(DIST_CARD));
    expect([...result.current.distSelected]).toEqual(['c-dist']);
    expect(result.current.selectedCardId).toBeNull();
  });
});

// ─── Wave 2 前置:回调引用稳定性 ───
// memo impl 会把这些回调当 prop 收下。若引用每条 WS 事件就换一次:
//   · comparator 比较引用 → 恒失配 → memo 零收益;
//   · comparator 不比较引用 → impl 持旧闭包 → 用过期 view/手牌发请求(正确性缺陷)。
// 故这些回调必须「引用恒定 + 调用最新闭包」(useEventCallback 语义)。

/** 会进入 memo impl 的回调清单(引用必须恒定)。 */
const STABLE_CALLBACK_KEYS = [
  'handlePlayCard',
  'handleRespond',
  'handlePlayRespond',
  'handleConfirmDiscard',
  'handleDiscardSelectAll',
  'handleDiscardInvert',
  'handleTransformPlay',
  'handleTransformSelectAll',
  'handleTransformInvert',
  'handleDistSubmit',
  'handleDistSelectAll',
  'handleDistInvert',
] as const;

describe('usePlayInteraction · 回调引用稳定性', () => {
  it('12 个回调在 view/手牌变更后引用保持恒定', () => {
    const send = vi.fn();
    const { result, rerender } = renderPlay(
      makePlayParams({ view: makePlayView(), skillActions: [], perspectiveHand: [KILL_CARD], send }),
    );
    const before = result.current;
    const nextView = makePlayView();
    nextView.players[1].name = 'P1-改名';
    rerender(
      makePlayParams({ view: nextView, skillActions: [], perspectiveHand: [PEACH_CARD], send }),
    );
    const after = result.current;
    for (const key of STABLE_CALLBACK_KEYS) {
      expect(after[key], key).toBe(before[key]);
    }
  });

  it('引用恒定的回调仍执行最新闭包(弃牌全选按最新手牌)', () => {
    const send = vi.fn();
    const { result, rerender } = renderPlay(
      makePlayParams({
        view: makePlayView(),
        skillActions: [],
        perspectiveHand: [KILL_CARD],
        send,
        isDiscardPhase: true,
        discardMin: 1,
        discardMax: 3,
      }),
    );
    const captured = result.current.handleDiscardSelectAll;
    rerender(
      makePlayParams({
        view: makePlayView(),
        skillActions: [],
        perspectiveHand: [PEACH_CARD],
        send,
        isDiscardPhase: true,
        discardMin: 1,
        discardMax: 3,
      }),
    );
    act(() => captured());
    expect(result.current.selectedForDiscard).toEqual([PEACH_CARD.id]);
  });
});

// ─── 浏览器 → 引擎动作契约 ───
// 浏览器构造的 ClientMessage 必须能被真实引擎接受。
// 此前只有无头/AI 侧有「枚举→dispatch」契约测试（tests/headless/*），浏览器动作靠手写
// 镜像；本组用真实 createGameState + registerSkillsFromState + buildView + usePlayInteraction，
// 由 hook 的 send 捕获消息后原样 dispatch，断言 accepted 与引擎后续状态。
// 新增出牌/技能交互路径时优先在此追加，避免浏览器与引擎判据再次漂移。
describe('usePlayInteraction · 浏览器动作契约(真实引擎)', () => {
  /** 收集某座次技能 onMount 声明的浏览器 action。
   *  直接调用真实 onMount（与 app 同源），但不写全局 registry——避免跨测试文件泄漏。 */
  async function collectBrowserActions(
    seat: number,
    skillIds: string[],
  ): Promise<SkillActionDef[]> {
    const out: SkillActionDef[] = [];
    for (const skillId of skillIds) {
      let mod: Awaited<ReturnType<typeof getSkillModule>>;
      try {
        mod = await getSkillModule(skillId);
      } catch {
        continue; // stub 技能（path 为空）与 app 行为一致：静默跳过
      }
      if (!mod.onMount) continue;
      const api: FrontendAPI = {
        viewer: seat,
        onEvent: () => () => {},
        playEffect: () => {},
        defineAction(actionType, opts, override) {
          out.push({
            skillId: override ?? skillId,
            ownerId: seat,
            actionType,
            label: opts.label,
            style: opts.style,
            prompt: opts.prompt,
            transform: opts.transform,
            activeWhen: opts.activeWhen,
            respondFor: opts.respondFor,
          });
        },
      };
      mod.onMount(mod.createSkill(skillId, seat), api);
    }
    return out;
  }

  /** 起一局最小真实引擎:主视角 P0 出牌阶段,手握杀/桃,对面 P1 存活且持闪。 */
  async function bootEngine() {
    const state = createGameState({
      players: [
        makePlayer({
          index: 0,
          name: 'P0',
          character: '测试',
          health: 3,
          maxHealth: 4,
          hand: [KILL_CARD.id, PEACH_CARD.id],
          skills: ['回合管理'],
        }),
        makePlayer({ index: 1, name: 'P1', character: '测试', hand: [SHAN_CARD.id], skills: [] }),
      ],
      cardMap: {
        [KILL_CARD.id]: KILL_CARD,
        [PEACH_CARD.id]: PEACH_CARD,
        [SHAN_CARD.id]: SHAN_CARD,
      },
      phase: '出牌',
      currentPlayerIndex: 0,
      turn: { round: 1, phase: '出牌', vars: {} },
    });
    await registerSkillsFromState(state);
    const actions = await collectBrowserActions(0, state.players[0].skills);
    return { state, view: buildView(state, 0), actions };
  }

  it('出杀:浏览器消息被引擎接受并进入询问闪', async () => {
    const { state, view, actions } = await bootEngine();
    const send = vi.fn();
    const { result } = renderPlay(
      makePlayParams({ view, skillActions: actions, perspectiveHand: [KILL_CARD], send }),
    );

    act(() => result.current.handleCardClick(KILL_CARD));
    act(() => result.current.handleTargetClick('P1'));
    act(() => result.current.handlePlayCard());

    expect(send).toHaveBeenCalledTimes(1);
    const [skillId, actionType, params] = send.mock.calls[0];
    const dispatched = await engineDispatch(state, {
      skillId,
      actionType,
      ownerId: 0,
      params,
      baseSeq: state.seq,
    });
    expect(dispatched.accepted).toBe(true);
    await dispatched.settle;

    // 杀已离手 → 询问闪 slot 落在目标座次
    expect(state.players[0].hand).not.toContain(KILL_CARD.id);
    expect(state.pendingSlots.get(1)?.atom.type).toBe('询问闪');
    // 丢弃未决 pending：清空 Map 后 slot 定时器到点会因引用不匹配直接返回，
    // 不让本用例的 15s 定时器在后续测试文件执行期间继续推进执行链。
    state.pendingSlots.clear();
  });

  it('桃:selfTarget 自动以自己为目标并被引擎接受', async () => {
    const { state, view, actions } = await bootEngine();
    const send = vi.fn();
    const { result } = renderPlay(
      makePlayParams({ view, skillActions: actions, perspectiveHand: [PEACH_CARD], send }),
    );

    act(() => result.current.handleCardClick(PEACH_CARD));
    act(() => result.current.handlePlayCard());

    expect(send).toHaveBeenCalledTimes(1);
    const [skillId, actionType, params] = send.mock.calls[0];
    const dispatched = await engineDispatch(state, {
      skillId,
      actionType,
      ownerId: 0,
      params,
      baseSeq: state.seq,
    });
    expect(dispatched.accepted).toBe(true);
    await dispatched.settle;

    expect(state.players[0].health).toBe(4);
    expect(state.players[0].hand).not.toContain(PEACH_CARD.id);
    state.pendingSlots.clear();
  });

  it('结束回合:浏览器消息被引擎接受并推进到下一玩家', async () => {
    const { state, view, actions } = await bootEngine();
    const send = vi.fn();
    const { result } = renderPlay(
      makePlayParams({ view, skillActions: actions, perspectiveHand: [], send }),
    );

    act(() => result.current.handleEndTurn());

    expect(send).toHaveBeenCalledTimes(1);
    const [skillId, actionType, params] = send.mock.calls[0];
    expect([skillId, actionType]).toEqual(['回合管理', 'end']);
    const dispatched = await engineDispatch(state, {
      skillId,
      actionType,
      ownerId: 0,
      params,
      baseSeq: state.seq,
    });
    expect(dispatched.accepted).toBe(true);
    await dispatched.settle;

    expect(state.currentPlayerIndex).toBe(1);
    state.pendingSlots.clear();
  });

  it('出闪:被询问方的浏览器回应消息被引擎接受并免除伤害', async () => {
    const { state, view, actions } = await bootEngine();
    const send = vi.fn();
    const { result } = renderPlay(
      makePlayParams({ view, skillActions: actions, perspectiveHand: [KILL_CARD], send }),
    );
    act(() => result.current.handleCardClick(KILL_CARD));
    act(() => result.current.handleTargetClick('P1'));
    act(() => result.current.handlePlayCard());
    const [killSkill, killType, killParams] = send.mock.calls[0];
    const kill = await engineDispatch(state, {
      skillId: killSkill,
      actionType: killType,
      ownerId: 0,
      params: killParams,
      baseSeq: state.seq,
    });
    expect(kill.accepted).toBe(true);
    await kill.settle;

    // 被询问方视角:用与浏览器同一套 pending 推导构造回应上下文
    const view1 = buildView(state, 1);
    const actions1 = await collectBrowserActions(1, state.players[1].skills);
    expect(view1.pending).not.toBeNull();
    const info = resolvePendingRespond(view1.pending, actions1);
    const respondSend = vi.fn();
    const { result: respond } = renderPlay(
      makePlayParams({
        view: view1,
        perspectiveIdx: 1,
        skillActions: actions1,
        perspectiveHand: [SHAN_CARD],
        pending: view1.pending,
        isPerspectiveAwaiting: true,
        pendingRespondInfo: info,
        send: respondSend,
      }),
      false,
    );
    act(() => respond.current.handleCardClick(SHAN_CARD));
    act(() => respond.current.handlePlayRespond());
    expect(respondSend).toHaveBeenCalledTimes(1);

    const [shanSkill, shanType, shanParams] = respondSend.mock.calls[0];
    const dodge = await engineDispatch(state, {
      skillId: shanSkill,
      actionType: shanType,
      ownerId: 1,
      params: shanParams,
      baseSeq: state.seq,
    });
    expect(dodge.accepted).toBe(true);
    await dodge.settle;

    expect(state.players[1].health).toBe(4);
    expect(state.players[1].hand).not.toContain(SHAN_CARD.id);
    expect(state.pendingSlots.size).toBe(0);
    state.pendingSlots.clear();
  });

  it('解围(zones:["装备"])转化模式:装备区牌可点选,提交的无懈可击消息被 validateClientMessage 接受', async () => {
    const WZ = makeCard({ id: 'wz', name: '无中生有', suit: '♥', rank: '2', type: '锦囊牌' });
    const GN = makeCard({ id: 'gn', name: '诸葛连弩', suit: '♣', rank: 'A', type: '装备牌' });
    const DL = makeCard({ id: 'dl', name: '的卢', suit: '♣', rank: '5', type: '装备牌' });
    const state = createGameState({
      players: [
        makePlayer({
          index: 0,
          name: 'P0',
          character: '界曹仁',
          hand: [GN.id],
          equipment: { 防御马: DL.id },
          skills: ['解围', '无懈可击'],
        }),
        makePlayer({
          index: 1,
          name: 'P1',
          character: '测试',
          hand: [WZ.id],
          skills: ['无中生有', '无懈可击'],
        }),
      ],
      cardMap: { [WZ.id]: WZ, [GN.id]: GN, [DL.id]: DL },
      phase: '出牌',
      currentPlayerIndex: 1,
      turn: { round: 1, phase: '出牌', vars: {} },
    });
    await registerSkillsFromState(state);
    // P1 使用无中生有 → 广播型询问无懈可击窗口打开(P0 可回应)
    const opened = await engineDispatch(state, {
      skillId: '无中生有',
      actionType: 'use',
      ownerId: 1,
      params: { cardId: WZ.id, targets: [1] },
      baseSeq: state.seq,
    });
    expect(opened.accepted).toBe(true);
    await opened.settle;

    const view = buildView(state, 0);
    expect(view.pending).not.toBeNull();
    const actions = await collectBrowserActions(0, state.players[0].skills);
    const jiewei = actions.find((a) => a.skillId === '解围' && a.actionType === 'transform');
    expect(jiewei).toBeDefined();

    const send = vi.fn();
    const params = makePlayParams({
      view,
      skillActions: actions,
      perspectiveHand: [GN],
      pending: view.pending,
      isPerspectiveAwaiting: true,
      send,
    });
    let latestPlay: PlayInteractionResult | null = null;
    const Harness = () => {
      const play = usePlayInteraction(false, true, params);
      latestPlay = play;
      const ctx: GameViewCtxValue = {
        view,
        perspectiveIdx: 0,
        perspectiveName: 'P0',
        isSpectating: false,
        canOperate: true,
        currentPlayerName: 'P1',
        skillActions: actions,
        send,
      };
      return createElement(GameViewProvider, {
        value: ctx,
        children: createElement(EquipColumn, {
          onSkillAction: play.handleSkillAction,
          activeSkillKeys: play.activeSkillKeys,
          onEquipCardClick: (cardId: string) => {
            const card = view.cardMap[cardId];
            if (card) play.handleCardClick(card);
          },
          transformCandidateEquipIds: play.transformEquipCandidateIds,
          transformSelectedEquipIds: play.transformSelectedEquipIds,
        }),
      });
    };
    const { unmount } = render(createElement(Harness));

    // 非转化模式:装备区牌没有交互入口(不是 role=button)
    expect(screen.getByText('的卢').closest('[role="button"]')).toBeNull();

    // 进入解围转化模式:装备区候选牌(防御马·的卢)变为可点击
    act(() => latestPlay!.handleSkillAction(jiewei!));
    expect(latestPlay!.transformMode?.skillId).toBe('解围');
    expect(latestPlay!.transformEquipCandidateIds).toEqual([DL.id]);
    expect(screen.getByText('的卢').closest('[role="button"]')).not.toBeNull();

    // 点击装备区牌 → 选中为转化原料
    fireEvent.click(screen.getByText('的卢'));
    expect(latestPlay!.selectedCardId).toBe(DL.id);
    expect(latestPlay!.transformSelectedEquipIds).toEqual([DL.id]);

    // 提交(回应无懈可击) → 浏览器消息被引擎 validate 接受
    act(() => latestPlay!.handleTransformPlay(''));
    expect(send).toHaveBeenCalledTimes(1);
    const [skillId, actionType, sentParams, preceding] = send.mock.calls[0] as [
      string,
      string,
      Record<string, Json>,
      Array<{ skillId: string; actionType: string; params: Record<string, Json> }> | undefined,
    ];
    expect(validateClientMessage(state, {
      skillId,
      actionType,
      ownerId: 0,
      params: sentParams,
      baseSeq: 0,
      ...(preceding ? { preceding } : {}),
    })).toBeNull();

    unmount();
    state.pendingSlots.clear();
  });

  it('转化模式 zones:["手牌"] 时装备区牌仍不可点(不在候选区域)', () => {
    const handEquip = makeCard({ id: 'c-hand-equip', name: '诸葛连弩', suit: '♣', type: '装备牌' });
    const equipCard = makeCard({ id: 'c-equip-on', name: '青釭剑', suit: '♠', type: '装备牌' });
    const view = makePlayView();
    view.players[0].equipment = { 武器: equipCard.id };
    view.cardMap = { [equipCard.id]: equipCard };
    const handOnly = jieweiAction(['手牌']);
    const params = makePlayParams({
      view,
      skillActions: [handOnly],
      perspectiveHand: [handEquip],
    });
    let latestPlay: PlayInteractionResult | null = null;
    const Harness = () => {
      const play = usePlayInteraction(true, true, params);
      latestPlay = play;
      const ctx: GameViewCtxValue = {
        view,
        perspectiveIdx: 0,
        perspectiveName: 'P0',
        isSpectating: false,
        canOperate: true,
        currentPlayerName: 'P0',
        skillActions: [handOnly],
        send: params.send,
      };
      return createElement(GameViewProvider, {
        value: ctx,
        children: createElement(EquipColumn, {
          onSkillAction: play.handleSkillAction,
          activeSkillKeys: play.activeSkillKeys,
          onEquipCardClick: (cardId: string) => {
            const card = view.cardMap[cardId];
            if (card) play.handleCardClick(card);
          },
          transformCandidateEquipIds: play.transformEquipCandidateIds,
          transformSelectedEquipIds: play.transformSelectedEquipIds,
        }),
      });
    };
    const { unmount } = render(createElement(Harness));
    act(() => latestPlay!.handleSkillAction(handOnly));
    expect(latestPlay!.transformMode?.skillId).toBe('解围');
    // zones 只含手牌 → 装备区候选为空,装备区牌不可点
    expect(latestPlay!.transformEquipCandidateIds).toEqual([]);
    expect(screen.getByText('青釭剑').closest('[role="button"]')).toBeNull();
    unmount();
  });
});

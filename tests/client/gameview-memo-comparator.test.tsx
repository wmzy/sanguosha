// @vitest-environment jsdom
// memo comparator 的「派生状态」覆盖:handler 稳定化后 comparator 首次真正命中,
// 任何未比较的渲染输入都会表现为陈旧 UI(而不是仅在父组件重渲染时浪费一次 render)。
//
// 两个输入(审计结论):
//   1. PlayerCardLarge:技能按钮禁用文案读 players[perspectiveIdx].turnUsage['<技能>/usedThisTurn'],
//      而共享的 playerVisibleEqual 不比较 turnUsage(座位卡不读该字段,故不能塞进共享函数)。
//   2. PlayerCardLarge / EquipColumn:按钮「可发动」由父组件从动作索引派生的
//      activeSkillKeys(引擎是否接受该动作/变体)决定——枚举器在算索引时跑 activeWhen,
//      activeWhen 可读 ctx.view 任意部分(全仓 143 处 activeWhen 里 49 处读 ctx.view.players),
//      逐字段枚举必然漏 → comparator 必须比较键集合内容(而不是回调引用)。
//
// 断言方式:渲染真实组件 + 换新 view 重渲染(父组件用 buildActionIndex + skillActivationKeysOf
// 重算激活键,模拟 GameView/usePlayInteraction 的派生),只断言玩家可见的 DOM 变化。
// comparator 误判「未变」→ impl 被跳过 → DOM 陈旧 → 下面的断言失败。
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { PlayerCardLarge } from '@/components/PlayerCardLarge';
import { EquipColumn } from '@/components/EquipColumn';
import { GameViewProvider, type GameViewCtxValue } from '@/components/GameViewCtx';
import { EQUIPMENT_SKILL_NAMES } from '@/components/gameViewConstants';
import {
  buildActionIndex,
  skillActivationKeysOf,
} from '@/hooks/usePlayInteraction/actionIndex';
import * as skillDisplay from '@/utils/skillDisplay';
import type { SkillActionDef } from '@/skillActionRegistry';
import type { Card, GameView } from '@engine/types';

const SKILL = '测试技';
/** 装备技必须取自真实注册表:EquipColumn 用 EQUIPMENT_SKILL_NAMES 过滤 skillActions,
 *  且按 card.name 查激活技能(故卡名 = 技能 id = 卡名)。 */
const EQUIP_SKILL = '诸葛连弩';

const noFlashes = new Map<number, number>();
const noopSend = () => {};
const noopSkillAction = () => {};

function makeCard(id: string, name: string, type: Card['type'] = '基本牌'): Card {
  return { id, name, suit: '♠', color: '黑', rank: 'A', type };
}

function makePlayer(
  index: number,
  name: string,
  over: Partial<GameView['players'][number]> = {},
): GameView['players'][number] {
  return {
    index,
    name,
    character: '刘备',
    health: 4,
    maxHealth: 4,
    alive: true,
    equipment: {},
    skills: [],
    handCount: 0,
    hand: [],
    marks: [],
    ...over,
  };
}

function makeView(over: Partial<GameView> = {}): GameView {
  return {
    viewer: 0,
    currentPlayerIndex: 0,
    phase: '出牌',
    turn: { round: 1, phase: '出牌', vars: {} },
    players: [makePlayer(0, 'P0'), makePlayer(1, 'P1')],
    cardMap: {},
    pending: null,
    deadline: null,
    deadlineTotalMs: 0,
    log: [],
    settlementStack: [],
    ...over,
  };
}

function makeCtx(view: GameView, skillActions: SkillActionDef[]): GameViewCtxValue {
  return {
    view,
    perspectiveIdx: 0,
    perspectiveName: 'P0',
    isSpectating: false,
    canOperate: true,
    currentPlayerName: 'P0',
    skillActions,
    send: noopSend,
  };
}

/** 父组件(GameView/usePlayInteraction)对给定 view 重算激活键:真实跑一次动作索引。 */
function activeKeysOf(view: GameView, skillActions: SkillActionDef[]): string[] {
  const index = buildActionIndex({
    view,
    seatIndex: 0,
    hand: view.players[0]?.hand ?? [],
    skillActions,
    pending: view.pending,
    pendingRespondInfo: null,
  });
  return skillActivationKeysOf(index, skillActions);
}

/** confirm 型技能 action(基础可渲染类型),激活态由 activeWhen 决定。 */
function confirmAction(
  skillId: string,
  activeWhen: SkillActionDef['activeWhen'],
): SkillActionDef {
  return {
    skillId,
    ownerId: 0,
    actionType: 'use',
    label: skillId,
    prompt: { type: 'confirm', title: skillId },
    activeWhen,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('PlayerCardLarge memo comparator · 命中率(handler 稳定化后不再恒失配)', () => {
  it('语义等价的 view 重建被 memo 拦截;激活态翻转才重渲染', () => {
    // 父组件每渲染一次都会重算索引(activeWhen 调用计数证明重算确实发生);
    // impl 是否被 memo 跳过用 visibleSkillsOf(impl 每次渲染调一次)计数。
    let activeCalls = 0;
    const actions = [
      confirmAction(SKILL, (ctx) => {
        activeCalls += 1;
        return ctx.view.players.some((p) => !p.alive);
      }),
    ];
    const view1 = makeView({
      players: [makePlayer(0, 'P0', { skills: [SKILL] }), makePlayer(1, 'P1')],
    });
    const ui = (view: GameView) => (
      <GameViewProvider value={makeCtx(view, actions)}>
        <PlayerCardLarge
          viewer={0}
          activeSkillKeys={activeKeysOf(view, actions)}
          damageFlashIndices={noFlashes}
          healFlashIndices={noFlashes}
          isPerspectiveTurn
          onSkillAction={noopSkillAction}
        />
      </GameViewProvider>
    );

    const renderSpy = vi.spyOn(skillDisplay, 'visibleSkillsOf');
    const { rerender } = render(ui(view1));
    expect(renderSpy).toHaveBeenCalledTimes(1);

    // WS 全量重建:view/players/player 全是新引用、内容不变 → 父组件重算索引
    // (activeWhen 被再调),但激活键内容相同 → comparator 判「相等」→ impl 不重渲染。
    const rebuilt: GameView = {
      ...view1,
      players: view1.players.map((p) => ({
        ...p,
        equipment: { ...p.equipment },
        marks: [...p.marks],
      })),
    };
    const beforeActive = activeCalls;
    rerender(ui(rebuilt));
    expect(activeCalls).toBeGreaterThan(beforeActive);
    expect(renderSpy).toHaveBeenCalledTimes(1);

    // 激活态翻转(他方阵亡 → 索引产出条目)才重渲染并更新按钮。
    rerender(
      ui(
        makeView({
          players: [
            makePlayer(0, 'P0', { skills: [SKILL] }),
            makePlayer(1, 'P1', { alive: false }),
          ],
        }),
      ),
    );
    expect(renderSpy).toHaveBeenCalledTimes(2);
    expect(screen.getByRole<HTMLButtonElement>('button', { name: SKILL }).disabled).toBe(false);
  });
});

describe('PlayerCardLarge memo comparator · turnUsage(每回合限一次)', () => {
  it('turnUsage 标记变化后禁用按钮 title 更新(不得陈旧)', () => {
    // 恒 inactive(activeWhen 恒 false)→ 只由 turnUsage 决定禁用原因文案
    const actions = [confirmAction(SKILL, () => false)];
    const view1 = makeView({
      players: [makePlayer(0, 'P0', { skills: [SKILL] }), makePlayer(1, 'P1')],
    });

    const ui = (view: GameView) => (
      <GameViewProvider value={makeCtx(view, actions)}>
        <PlayerCardLarge
          viewer={0}
          activeSkillKeys={activeKeysOf(view, actions)}
          damageFlashIndices={noFlashes}
          healFlashIndices={noFlashes}
          isPerspectiveTurn
          onSkillAction={noopSkillAction}
        />
      </GameViewProvider>
    );

    const { rerender } = render(ui(view1));
    const before = screen.getByRole<HTMLButtonElement>('button', { name: SKILL });
    expect(before.disabled).toBe(true);
    expect(before.title).toBe('当前条件不满足（阶段/体力/目标等限制）');

    const view2 = makeView({
      players: [
        makePlayer(0, 'P0', {
          skills: [SKILL],
          turnUsage: { [`${SKILL}/usedThisTurn`]: true },
        }),
        makePlayer(1, 'P1'),
      ],
    });
    rerender(ui(view2));

    const after = screen.getByRole<HTMLButtonElement>('button', { name: SKILL });
    expect(after.title).toBe('本回合已发动过（每回合限一次）');
  });
});

describe('PlayerCardLarge memo comparator · activeWhen 派生激活态', () => {
  it('他方状态翻转 activeWhen 后按钮由禁用变可点(不得陈旧)', () => {
    // 真实形态:义绝/攻心/审时 等 activeWhen 读 ctx.view.players.some(...)
    const actions = [confirmAction(SKILL, (ctx) => ctx.view.players.some((p) => !p.alive))];
    const view1 = makeView({
      players: [makePlayer(0, 'P0', { skills: [SKILL] }), makePlayer(1, 'P1')],
    });

    const ui = (view: GameView) => (
      <GameViewProvider value={makeCtx(view, actions)}>
        <PlayerCardLarge
          viewer={0}
          activeSkillKeys={activeKeysOf(view, actions)}
          damageFlashIndices={noFlashes}
          healFlashIndices={noFlashes}
          isPerspectiveTurn
          onSkillAction={noopSkillAction}
        />
      </GameViewProvider>
    );

    const { rerender } = render(ui(view1));
    expect((screen.getByRole<HTMLButtonElement>('button', { name: SKILL })).disabled).toBe(true);

    // 仅他方(players[1])阵亡:视角玩家的 playerVisibleEqual 全部字段不变
    const view2 = makeView({
      players: [makePlayer(0, 'P0', { skills: [SKILL] }), makePlayer(1, 'P1', { alive: false })],
    });
    rerender(ui(view2));

    expect((screen.getByRole<HTMLButtonElement>('button', { name: SKILL })).disabled).toBe(false);
  });
});

describe('EquipColumn memo comparator · activeWhen 派生激活态', () => {
  it('装备技激活态随他方状态翻转后 ⚡ 徽章出现(不得陈旧)', () => {
    expect(EQUIPMENT_SKILL_NAMES.has(EQUIP_SKILL)).toBe(true);
    const equipCard = makeCard('w1', EQUIP_SKILL, '装备牌');
    const actions = [
      confirmAction(EQUIP_SKILL, (ctx) => ctx.view.players.some((p) => !p.alive)),
    ];
    const view1 = makeView({
      players: [makePlayer(0, 'P0', { equipment: { 武器: 'w1' } }), makePlayer(1, 'P1')],
      cardMap: { w1: equipCard },
    });

    const ui = (view: GameView) => (
      <GameViewProvider value={makeCtx(view, actions)}>
        <EquipColumn onSkillAction={noopSkillAction} activeSkillKeys={activeKeysOf(view, actions)} />
      </GameViewProvider>
    );

    const { rerender } = render(ui(view1));
    expect(screen.getByText(EQUIP_SKILL)).toBeDefined();
    expect(screen.queryByText('⚡')).toBeNull();

    const view2 = makeView({
      players: [
        makePlayer(0, 'P0', { equipment: { 武器: 'w1' } }),
        makePlayer(1, 'P1', { alive: false }),
      ],
      cardMap: { w1: equipCard },
    });
    rerender(ui(view2));

    expect(screen.getByText('⚡')).toBeDefined();
  });
});

describe('EquipColumn · 转化原料候选(transform 候选/选中 props 穿透 memo)', () => {
  it('候选/选中从 null→[]→["w1"] 变化必须更新 DOM,点击回调带 cardId', () => {
    const equipCard = makeCard('w1', '青釭剑', '装备牌');
    const view = makeView({
      players: [makePlayer(0, 'P0', { equipment: { 武器: 'w1' } }), makePlayer(1, 'P1')],
      cardMap: { w1: equipCard },
    });
    const onEquipCardClick = vi.fn();
    const ui = (candidates: readonly string[] | null, selected: readonly string[]) => (
      <GameViewProvider value={makeCtx(view, [])}>
        <EquipColumn
          onSkillAction={noopSkillAction}
          activeSkillKeys={[]}
          onEquipCardClick={onEquipCardClick}
          transformCandidateEquipIds={candidates}
          transformSelectedEquipIds={selected}
        />
      </GameViewProvider>
    );
    const { rerender } = render(ui(null, []));
    // 非转化模式:装备区牌不可点
    expect(screen.getByText('青釭剑').closest('[role="button"]')).toBeNull();

    // null → []:仍不可点(空候选数组表示转化模式但无装备候选)
    rerender(ui([], []));
    expect(screen.getByText('青釭剑').closest('[role="button"]')).toBeNull();

    // [] → ['w1']:变为可点,点击回调带装备 cardId
    rerender(ui(['w1'], []));
    expect(screen.getByText('青釭剑').closest('[role="button"]')).not.toBeNull();
    fireEvent.click(screen.getByText('青釭剑'));
    expect(onEquipCardClick).toHaveBeenCalledWith('w1');

    // 选中态样式(经 memo 穿透更新)
    const before = screen.getByText('青釭剑').closest('[role="button"]')!.className;
    rerender(ui(['w1'], ['w1']));
    const after = screen.getByText('青釭剑').closest('[role="button"]')!.className;
    expect(after).not.toBe(before);

    // 退出转化模式(null):不可点、样式复原
    rerender(ui(null, []));
    expect(screen.getByText('青釭剑').closest('[role="button"]')).toBeNull();
  });
});

// @vitest-environment jsdom
// 前端组件测试:EquipColumn 装备区在 distribute(制衡)激活时可点击选牌。
//
// 背景:此前装备区渲染为纯展示文本,distribute 激活时虽把装备列入候选集
// (resolveDistributeCardIds source='handAndEquip'),但 UI 无法点击 → 制衡无法选装备。
// 装备区已从 PlayerCardLarge 抽出为独立的纵向 EquipColumn 组件,本测试验证其渲染契约:
//   1. distribute 未激活:装备是普通文本(不可点)
//   2. distribute 激活 + 装备是候选:装备渲染为 button
//   3. 点击候选装备 → 进入选中态(class 变化);再点 → 回退
//   4. 点击候选装备 → 触发 onEquipCardClick 回调
//
// 技能语义(弃装备摸等量、限一次等)由 tests/skill-tests/制衡.test.ts 覆盖,此处不重复。
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { EquipColumn } from '../../src/client/components/EquipColumn';
import { GameViewProvider, type GameViewCtxValue } from '../../src/client/components/GameViewCtx';
import { EQUIP_SLOT_ICON } from '../../src/client/components/gameViewConstants';
import * as styles from '../../src/client/components/gameViewStyles';
import type { GameView } from '../../src/engine/types';

/** 构造 GameViewCtx 值:EquipColumn 消费壳从 ctx 取 view/perspectiveIdx/canOperate/skillActions,
 *  独立渲染时需自建 Provider 包裹(见 GameViewCtx.tsx 的修复指引)。 */
function makeCtx(view: GameView, skillActions: GameViewCtxValue['skillActions']): GameViewCtxValue {
  return {
    view,
    perspectiveIdx: 0,
    perspectiveName: view.players[0]?.name ?? 'P0',
    isSpectating: false,
    canOperate: true,
    currentPlayerName: view.players[view.currentPlayerIndex]?.name ?? '',
    skillActions,
    send: () => {},
  };
}

function makeView(equipment: Record<string, string>): GameView {
  return {
    viewer: 0,
    currentPlayerIndex: 0,
    phase: '出牌',
    turn: { round: 1, phase: '出牌', vars: {} },
    players: [
      {
        index: 0,
        name: 'P1',
        character: '孙权',
        health: 4,
        maxHealth: 4,
        alive: true,
        skills: [],
        equipment,
        handCount: 0,
        marks: [],
      },
      {
        index: 1,
        name: 'P2',
        character: '曹操',
        health: 4,
        maxHealth: 4,
        alive: true,
        skills: [],
        equipment: {},
        handCount: 0,
        marks: [],
      },
    ],
    cardMap: {
      wp1: {
        id: 'wp1',
        name: '诸葛连弩',
        suit: '♠',
        color: '黑',
        rank: 'A',
        type: '装备牌',
        subtype: '武器',
      },
    },
    pending: null,
    deadline: null,
    deadlineTotalMs: 0,
    log: [],
    settlementStack: [],
  };
}

describe('EquipColumn:装备区 distribute 选牌', () => {
  it('distribute 未激活:装备渲染为不可点的文本', () => {
    const view = makeView({ 武器: 'wp1' });
    render(
      <GameViewProvider value={makeCtx(view, [])}>
        <EquipColumn onSkillAction={() => {}} activeSkillKeys={[]} />
      </GameViewProvider>,
    );
    const node = screen.getByText(/诸葛连弩/);
    // 非候选装备渲染为 equipColumnItem 内的文本 span,不可点击
    expect(node.tagName).toBe('SPAN');
    expect(node.closest('[role="button"]')).toBeNull();
  });

  it('distribute 激活 + 装备是候选:装备渲染为 button', () => {
    const view = makeView({ 武器: 'wp1' });
    render(
      <GameViewProvider value={makeCtx(view, [])}>
        <EquipColumn
          onSkillAction={() => {}}
          activeSkillKeys={[]}
          isDistributeActive
          distCandidateEquipIds={new Set(['wp1'])}
          distSelectedEquipIds={new Set()}
          onEquipCardClick={() => {}}
        />
      </GameViewProvider>,
    );
    const btn = screen.getByRole('button', { name: /诸葛连弩/ });
    // 候选态:带 equipDistBtn 样式,不带选中样式
    expect(btn.className).toContain(styles.equipDistCandidate);
    expect(btn.className).not.toContain(styles.equipSelected);
  });

  it('装备被选中:带 equipDistSelected 样式', () => {
    const view = makeView({ 武器: 'wp1' });
    render(
      <GameViewProvider value={makeCtx(view, [])}>
        <EquipColumn
          onSkillAction={() => {}}
          activeSkillKeys={[]}
          isDistributeActive
          distCandidateEquipIds={new Set(['wp1'])}
          distSelectedEquipIds={new Set(['wp1'])}
          onEquipCardClick={() => {}}
        />
      </GameViewProvider>,
    );
    const btn = screen.getByRole('button', { name: /诸葛连弩/ });
    expect(btn.className).toContain(styles.equipSelected);
  });

  it('点击候选装备 → onEquipCardClick 以 cardId 回调', () => {
    const view = makeView({ 武器: 'wp1' });
    const clicked: string[] = [];
    render(
      <GameViewProvider value={makeCtx(view, [])}>
        <EquipColumn
          onSkillAction={() => {}}
          activeSkillKeys={[]}
          isDistributeActive
          distCandidateEquipIds={new Set(['wp1'])}
          distSelectedEquipIds={new Set()}
          onEquipCardClick={(id) => clicked.push(id)}
        />
      </GameViewProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: /诸葛连弩/ }));
    expect(clicked).toEqual(['wp1']);
  });

  it('distribute 激活但装备非候选:仍渲染为文本(不可点)', () => {
    const view = makeView({ 武器: 'wp1' });
    render(
      <GameViewProvider value={makeCtx(view, [])}>
        <EquipColumn
          onSkillAction={() => {}}
          activeSkillKeys={[]}
          isDistributeActive
          distCandidateEquipIds={new Set()} // 候选集为空 → 该装备非候选
          distSelectedEquipIds={new Set()}
          onEquipCardClick={() => {}}
        />
      </GameViewProvider>,
    );
    expect(screen.getByText(/诸葛连弩/).closest('[role="button"]')).toBeNull();
  });

  // ── 固定槽位:空槽显示占位卡框(布局稳定,不因装备数变化而抖动) ──
  it('完全无装备:5 个槽位均渲染为空占位卡框', () => {
    const view = makeView({});
    render(
      <GameViewProvider value={makeCtx(view, [])}>
        <EquipColumn onSkillAction={() => {}} activeSkillKeys={[]} />
      </GameViewProvider>,
    );
    // 马槽并排(equipHorseRow)用短标签「进攻」「防御」,其余用槽位全名。见 EquipColumn EMPTY_SLOT_LABEL。
    for (const slot of ['武器', '防具', '进攻', '防御', '宝物']) {
      const label = screen.getByText(slot);
      expect(label.className).toContain(styles.equipSlotEmptyLabel);
      expect(label.parentElement?.className).toContain(styles.equipSlotEmpty);
    }
  });

  it('部分装备:有装备的槽显示装备名,空槽显示占位', () => {
    const view = makeView({ 武器: 'wp1' });
    render(
      <GameViewProvider value={makeCtx(view, [])}>
        <EquipColumn onSkillAction={() => {}} activeSkillKeys={[]} />
      </GameViewProvider>,
    );
    // 武器槽显示装备名(非占位) → 不显示“武器”占位文本
    expect(screen.queryByText('武器')).toBeNull();
    expect(screen.getByText(/诸葛连弩/).tagName).toBe('SPAN');
    // 其余 4 槽为空占位(马槽并排用短标签「进攻」「防御」)
    for (const slot of ['防具', '进攻', '防御', '宝物']) {
      expect(screen.getByText(slot).className).toContain(styles.equipSlotEmptyLabel);
    }
  });

  // ── 装备槽图标符号契约(防 +/- 被改反)──
  // 进攻马=-1马(赤兔/紫骍/大宛):你与其他角色距离-1,符号应为 '-'
  // 防御马=+1马(的卢/绝影/爪黄飞电):其他角色与你距离+1,符号应为 '+'
  // 历史 bug:EQUIP_SLOT_ICON 曾把 进攻马/防御马 的 +/- 符号写反。
  it('装备槽图标符号正确:进攻马=🐎-(距离-1),防御马=🐎+(距离+1)', () => {
    expect(EQUIP_SLOT_ICON['进攻马']).toContain('-');
    expect(EQUIP_SLOT_ICON['进攻马']).not.toContain('+');
    expect(EQUIP_SLOT_ICON['防御马']).toContain('+');
    expect(EQUIP_SLOT_ICON['防御马']).not.toContain('-');
  });

  // ── 回归:制衡选牌时点击装备牌不应误触发装备技能(寒冰剑 confirm)──
  // 根因:寒冰剑等装备的 respond-confirm action 无 activeWhen → defaultPlayActive
  // 在制衡场景(自己回合+出牌阶段+无阻塞 pending)判为 true → EquipColumn 把它当作
  // "可发动技能",handleClick 优先走 onSkillAction 弹 confirm,而非 distribute 选牌。
  // 修复:distribute 激活时装备只作选牌候选,抑制技能触发。
  it('distribute 激活 + 装备有 active 技能 action:点击触发选牌而非技能(回归寒冰剑)', () => {
    const iceView = makeView({ 武器: 'ice' });
    iceView.cardMap['ice'] = {
      id: 'ice', name: '寒冰剑', suit: '♠', color: '黑', rank: '2', type: '装备牌', subtype: '武器',
    };
    // 寒冰剑 respond-confirm action(无 activeWhen → defaultPlayActive=true)
    const iceAction = {
      skillId: '寒冰剑', ownerId: 0, actionType: 'respond', label: '寒冰剑',
      prompt: { type: 'confirm' as const, title: '寒冰剑:是否改为弃目标2张牌?' },
    };
    const skillSpy = vi.fn();
    const equipSpy = vi.fn();
    render(
      <GameViewProvider value={makeCtx(iceView, [iceAction])}>
        <EquipColumn
          onSkillAction={skillSpy}
          // 模拟动作索引把寒冰剑判为可发动(⚡):验证 distribute 选牌窗口抑制技能点击。
          // 真实索引里 respond 型动作不产激活键(引擎不接受主动发动),此用例保底的是
          // 「⚡ 存在时点击优先走选牌」这一 UI 分支。
          activeSkillKeys={['寒冰剑:respond']}
          isDistributeActive
          distCandidateEquipIds={new Set(['ice'])}
          distSelectedEquipIds={new Set()}
          onEquipCardClick={equipSpy}
        />
      </GameViewProvider>,
    );
    const btn = screen.getByRole('button', { name: /寒冰剑/ });
    fireEvent.click(btn);
    // 应触发 distribute 选牌,而非技能 confirm
    expect(equipSpy).toHaveBeenCalledWith('ice');
    expect(skillSpy).not.toHaveBeenCalled();
  });
});

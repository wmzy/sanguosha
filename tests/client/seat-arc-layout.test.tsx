// @vitest-environment jsdom
// SeatArcLayout(弧形座位区)壳/impl 拆分守门测试。
//
// 座位区渲染 N 个 PlayerSeatView + 每座次的倒计时条,并在底部挂操作坞。
// memo 化的风险:
//   1) 投影漏字段 → 倒计时不显示/距离角标丢失/座位卡内容错误;
//   2) 投影陈旧 → 玩家掉血后座位卡仍显示旧体力;目标可选性变化后角标不更新;
//   3) 壳/impl 拆分改坏 DOM 结构 → 操作坞位置或座位数量不对。
// 因此断言「座位数量(data-player-name)+ 体力数字 + 倒计时条 + 距离角标 title」。
import { render, screen } from '@testing-library/react';
import { afterEach, describe, it, expect } from 'vitest';
import { SeatArcLayout } from '@/components/SeatArcLayout';
import { GameViewProvider, type GameViewCtxValue } from '@/components/GameViewCtx';
import type { Atom, GameView, PendingView } from '@engine/types';

const noop = () => {};

function makePlayer(index: number, name: string, over: Partial<GameView['players'][number]> = {}) {
  return {
    index,
    name,
    character: '',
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

function makePending(target: number, deadline: number | null, totalMs = 15000): PendingView {
  return {
    type: 'awaits',
    atom: { type: '请求回应' } as unknown as Atom,
    prompt: { type: 'confirm', title: 'x' },
    target,
    deadline: deadline ?? undefined,
    totalMs,
  };
}

function makeView(over: Partial<GameView> = {}): GameView {
  return {
    viewer: 0,
    currentPlayerIndex: 0,
    phase: '出牌',
    turn: { round: 1, phase: '出牌', vars: {} },
    players: [makePlayer(0, 'P0'), makePlayer(1, 'P1'), makePlayer(2, 'P2')],
    cardMap: {},
    pending: null,
    deadline: null,
    deadlineTotalMs: 0,
    log: [],
    settlementStack: [],
    ...over,
  };
}

function makeCtx(view: GameView): GameViewCtxValue {
  return {
    view,
    perspectiveIdx: 0,
    perspectiveName: 'P0',
    isSpectating: false,
    canOperate: true,
    currentPlayerName: 'P0',
    skillActions: [],
    send: noop,
  };
}

type ArcProps = Parameters<typeof SeatArcLayout>[0];

function makeProps(over: Partial<ArcProps> = {}): ArcProps {
  return {
    orderedPlayers: [],
    currentPlayerName: 'P0',
    selectedNeedsTarget: false,
    selectedTargetNames: [],
    isTargetable: () => false,
    onTargetClick: noop,
    damageFlashIndices: new Map(),
    healFlashIndices: new Map(),
    hpChangeNumbers: new Map(),
    turnVersion: 0,
    ...over,
  };
}

function renderArc(view: GameView, propsOver: Partial<ArcProps> = {}) {
  const props = makeProps({ orderedPlayers: view.players, ...propsOver });
  return render(
    <GameViewProvider value={makeCtx(view)}>
      <SeatArcLayout {...props} />
    </GameViewProvider>,
  );
}

/** 某个座位卡的文本(按 data-player-name 定位) */
function seatText(container: HTMLElement, name: string): string {
  const el = container.querySelector(`[data-player-name="${name}"]`);
  return el?.textContent ?? '';
}

function seatNames(container: HTMLElement): string[] {
  return Array.from(container.querySelectorAll('[data-player-name]')).map((el) =>
    el.getAttribute('data-player-name'),
  ) as string[];
}

afterEach(() => {
  document.body.innerHTML = '';
});

describe('SeatArcLayout · 座位渲染', () => {
  it('渲染除自己外的所有座位', () => {
    const { container } = renderArc(makeView());
    expect(seatNames(container)).toEqual(['P1', 'P2']);
  });

  it('座位卡显示玩家体力', () => {
    const view = makeView({
      players: [makePlayer(0, 'P0'), makePlayer(1, 'P1', { health: 3 })],
    });
    const { container } = renderArc(view);
    expect(seatText(container, 'P1')).toContain('3');
  });

  it('玩家体力变化后座位卡更新(防投影陈旧)', () => {
    const { container, rerender } = renderArc(makeView());
    expect(seatText(container, 'P1')).toContain('4');

    const next = makeView({
      players: [makePlayer(0, 'P0'), makePlayer(1, 'P1', { health: 1 })],
    });
    rerender(
      <GameViewProvider value={makeCtx(next)}>
        <SeatArcLayout {...makeProps({ orderedPlayers: next.players })} />
      </GameViewProvider>,
    );
    expect(seatText(container, 'P1')).toContain('1');
  });
});

describe('SeatArcLayout · 倒计时条', () => {
  it('pending 精准命中某座次时只有该座次显示倒计时', () => {
    const deadline = Date.now() + 5000;
    const view = makeView({ pending: makePending(1, deadline) });
    const { container } = renderArc(view);
    const bars = container.querySelectorAll('[title^="剩余"]');
    expect(bars.length).toBe(1);
  });

  it('广播型 pending 时所有存活座位显示倒计时', () => {
    const deadline = Date.now() + 5000;
    const view = makeView({
      players: [makePlayer(0, 'P0'), makePlayer(1, 'P1'), makePlayer(2, 'P2', { alive: false })],
      pending: makePending(-1, deadline),
    });
    const { container } = renderArc(view);
    // P2 已阵亡 → 只有 P1 有倒计时
    expect(container.querySelectorAll('[title^="剩余"]').length).toBe(1);
  });

  it('无 pending 时不显示倒计时', () => {
    const { container } = renderArc(makeView());
    expect(container.querySelectorAll('[title^="剩余"]').length).toBe(0);
  });

  it('suppressCountdown 时隐藏倒计时', () => {
    const deadline = Date.now() + 5000;
    const view = makeView({ pending: makePending(1, deadline) });
    const { container } = renderArc(view, { suppressCountdown: true });
    expect(container.querySelectorAll('[title^="剩余"]').length).toBe(0);
  });
});

describe('SeatArcLayout · 选目标阶段距离角标', () => {
  it('needsTarget 时显示距离角标', () => {
    const view = makeView();
    renderArc(view, {
      selectedNeedsTarget: true,
      seatTargetInfo: () => ({ distance: 2, reason: null }),
    });
    // 两个非自己座位都显示距离角标
    expect(screen.getAllByText('距 2').length).toBe(2);
  });

  it('不可选原因变化后角标 title 更新(防投影陈旧)', () => {
    const view = makeView();
    const { container, rerender } = renderArc(view, {
      selectedNeedsTarget: true,
      seatTargetInfo: () => ({ distance: 2, reason: null }),
    });
    expect(container.querySelector('[title^="与你的距离"]')?.getAttribute('title')).toBe(
      '与你的距离: 2',
    );

    rerender(
      <GameViewProvider value={makeCtx(view)}>
        <SeatArcLayout
          {...makeProps({
            orderedPlayers: view.players,
            selectedNeedsTarget: true,
            seatTargetInfo: () => ({ distance: 2, reason: '距离 3，超出攻击范围 1' }),
          })}
        />
      </GameViewProvider>,
    );
    expect(container.querySelector('[title^="与你的距离"]')?.getAttribute('title')).toBe(
      '与你的距离: 2（距离 3，超出攻击范围 1）',
    );
  });

  it('非选目标阶段不显示距离角标', () => {
    const view = makeView();
    renderArc(view, { seatTargetInfo: () => ({ distance: 2, reason: null }) });
    expect(screen.queryByText('距 2')).toBeNull();
  });
});

describe('SeatArcLayout · 底部操作坞', () => {
  it('渲染 bottomSlot 内容', () => {
    const view = makeView();
    renderArc(view, { bottomSlot: <div>底部提示</div> });
    expect(screen.getByText('底部提示')).toBeTruthy();
  });

  it('无 bottomSlot 时不渲染操作坞内容', () => {
    const view = makeView();
    renderArc(view);
    expect(screen.queryByText('底部提示')).toBeNull();
  });
});

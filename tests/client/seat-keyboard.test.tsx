// @vitest-environment jsdom
// 座位键盘可达性守门测试:roving tabindex / Enter·Space 激活 / ←→ 移动焦点 /
// 不可选原因气泡 / aria 语义。
// Tab 停靠点是整圈座位共享的状态(由 SeatArcLayout 壳持有),因此经 SeatArcLayout 渲染,
// 而不是单独渲染 PlayerSeatView。4 人局(自己 P0 + 三个对手)的弧序:DOM 顺序 = P1(右)→ P2(顶)→ P3(左)。
import { act, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SeatArcLayout } from '@/components/SeatArcLayout';
import { GameViewProvider, type GameViewCtxValue } from '@/components/GameViewCtx';
import { SEAT_REASON_BUBBLE_MS } from '@/components/PlayerSeatView';
import type { GameView } from '@engine/types';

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

function makeView(over: Partial<GameView> = {}): GameView {
  return {
    viewer: 0,
    currentPlayerIndex: 0,
    phase: '出牌',
    turn: { round: 1, phase: '出牌', vars: {} },
    players: [makePlayer(0, 'P0'), makePlayer(1, 'P1'), makePlayer(2, 'P2'), makePlayer(3, 'P3')],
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

interface Harness {
  /** 弧上座位根节点(DOM 顺序 = 弧序,不含自己) */
  seats: () => HTMLElement[];
  /** 以合并后的 props 重渲染,返回重渲染后的座位根节点 */
  rerender: (over: Partial<ArcProps>) => HTMLElement[];
}

function renderArc(view: GameView, propsOver: Partial<ArcProps> = {}): Harness {
  const ctx = makeCtx(view);
  const props: ArcProps = {
    orderedPlayers: view.players,
    currentPlayerName: 'P0',
    selectedNeedsTarget: false,
    selectedTargetNames: [],
    isTargetable: () => false,
    onTargetClick: noop,
    damageFlashIndices: new Map(),
    healFlashIndices: new Map(),
    hpChangeNumbers: new Map(),
    turnVersion: 0,
    ...propsOver,
  };
  const utils = render(
    <GameViewProvider value={ctx}>
      <SeatArcLayout {...props} />
    </GameViewProvider>,
  );
  const seats = () => Array.from(utils.container.querySelectorAll<HTMLElement>('[data-player-name]'));
  return {
    seats,
    rerender: (over) => {
      utils.rerender(
        <GameViewProvider value={ctx}>
          <SeatArcLayout {...props} {...over} />
        </GameViewProvider>,
      );
      return seats();
    },
  };
}

/** 座位的 tabIndex 序列(DOM 顺序) */
function tabIndexes(seats: HTMLElement[]): number[] {
  return seats.map((el) => el.tabIndex);
}

afterEach(() => {
  document.body.innerHTML = '';
  vi.useRealTimers();
});

describe('座位 · roving tabindex', () => {
  it('每个座位都是 role=button,整圈只有一个 tabIndex=0', () => {
    const h = renderArc(makeView());
    expect(h.seats().map((el) => el.getAttribute('role'))).toEqual(['button', 'button', 'button']);
    expect(tabIndexes(h.seats())).toEqual([0, -1, -1]);
  });

  it('选目标模式:Tab 停靠点落在第一个可选目标', () => {
    const h = renderArc(makeView(), { selectedNeedsTarget: true, isTargetable: (i) => i !== 1 });
    expect(tabIndexes(h.seats())).toEqual([-1, 0, -1]);
  });

  it('座位获得焦点后停靠点随之移动(仍只有一个 0)', () => {
    const h = renderArc(makeView());
    act(() => {
      h.seats()[2].focus();
    });
    expect(document.activeElement).toBe(h.seats()[2]);
    expect(tabIndexes(h.seats())).toEqual([-1, -1, 0]);
  });

  it('进出选目标模式后停靠点按新模式重新取默认值', () => {
    const h = renderArc(makeView(), { selectedNeedsTarget: true, isTargetable: (i) => i !== 1 });
    expect(tabIndexes(h.seats())).toEqual([-1, 0, -1]);
    // 停靠点在 P2 上进入非选目标模式 → 回到首个座位
    const seats = h.rerender({ selectedNeedsTarget: false });
    expect(tabIndexes(seats)).toEqual([0, -1, -1]);
  });
});

describe('座位 · 键盘激活', () => {
  it('Enter 等同单击:触发 onTargetClick', () => {
    const onTargetClick = vi.fn();
    const h = renderArc(makeView(), { selectedNeedsTarget: true, isTargetable: () => true, onTargetClick });
    fireEvent.keyDown(h.seats()[0], { key: 'Enter', code: 'Enter' });
    expect(onTargetClick).toHaveBeenCalledTimes(1);
    expect(onTargetClick).toHaveBeenCalledWith('P1');
  });

  it('Space 等同单击:触发 onTargetClick', () => {
    const onTargetClick = vi.fn();
    const h = renderArc(makeView(), { selectedNeedsTarget: true, isTargetable: () => true, onTargetClick });
    fireEvent.keyDown(h.seats()[0], { key: ' ', code: 'Space' });
    expect(onTargetClick).toHaveBeenCalledWith('P1');
  });

  it('选目标模式下被座位处理的按键不再冒泡到 window(不重复触发全局 Enter / Space)', () => {
    const onWindowKey = vi.fn();
    window.addEventListener('keydown', onWindowKey);
    try {
      const h = renderArc(makeView(), { selectedNeedsTarget: true, isTargetable: () => true });
      fireEvent.keyDown(h.seats()[0], { key: 'Enter' });
      expect(onWindowKey).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener('keydown', onWindowKey);
    }
  });

  it('非选目标模式座位不处理 Enter:交给全局快捷键', () => {
    const onWindowKey = vi.fn();
    window.addEventListener('keydown', onWindowKey);
    try {
      const h = renderArc(makeView());
      fireEvent.keyDown(h.seats()[0], { key: 'Enter' });
      expect(onWindowKey).toHaveBeenCalledTimes(1);
    } finally {
      window.removeEventListener('keydown', onWindowKey);
    }
  });

  it('Shift+Enter 等价双击:触发 onSeatDoubleClick,不选目标', () => {
    const onTargetClick = vi.fn();
    const onSeatDoubleClick = vi.fn();
    const h = renderArc(makeView(), {
      selectedNeedsTarget: true,
      isTargetable: () => true,
      onTargetClick,
      onSeatDoubleClick,
    });
    fireEvent.keyDown(h.seats()[0], { key: 'Enter', shiftKey: true });
    expect(onSeatDoubleClick).toHaveBeenCalledWith(1);
    expect(onTargetClick).not.toHaveBeenCalled();
  });
});

describe('座位 · 方向键移动焦点(选目标模式)', () => {
  it('ArrowLeft 移到弧序下一个座位,ArrowRight 移回上一个', () => {
    const h = renderArc(makeView(), { selectedNeedsTarget: true, isTargetable: () => true });
    const [p1, p2] = h.seats();
    act(() => {
      p1.focus();
    });
    fireEvent.keyDown(p1, { key: 'ArrowLeft' });
    expect(document.activeElement).toBe(p2);
    expect(tabIndexes(h.seats())).toEqual([-1, 0, -1]);
    fireEvent.keyDown(p2, { key: 'ArrowRight' });
    expect(document.activeElement).toBe(p1);
    expect(tabIndexes(h.seats())).toEqual([0, -1, -1]);
  });

  it('首尾环绕', () => {
    const h = renderArc(makeView(), { selectedNeedsTarget: true, isTargetable: () => true });
    const [p1, , p3] = h.seats();
    act(() => {
      p3.focus();
    });
    fireEvent.keyDown(p3, { key: 'ArrowLeft' });
    expect(document.activeElement).toBe(p1);
    fireEvent.keyDown(p1, { key: 'ArrowRight' });
    expect(document.activeElement).toBe(p3);
  });

  it('非选目标模式下方向键不移动焦点', () => {
    const h = renderArc(makeView());
    const [p1] = h.seats();
    act(() => {
      p1.focus();
    });
    fireEvent.keyDown(p1, { key: 'ArrowLeft' });
    expect(document.activeElement).toBe(p1);
    expect(tabIndexes(h.seats())).toEqual([0, -1, -1]);
  });
});

describe('座位 · 不可选原因', () => {
  const reason = '距离 3，超出攻击范围 1';

  function renderBlocked(onTargetClick = vi.fn()) {
    const h = renderArc(makeView(), {
      selectedNeedsTarget: true,
      isTargetable: (i) => i !== 1,
      seatTargetInfo: (i) => ({ distance: i === 1 ? 3 : 1, reason: i === 1 ? reason : null }),
      onTargetClick,
    });
    return { ...h, onTargetClick };
  }

  /** 座位 aria-describedby 指向的原因元素 */
  function reasonEl(seat: HTMLElement): HTMLElement | null {
    const id = seat.getAttribute('aria-describedby');
    return id ? document.getElementById(id) : null;
  }

  it('aria-describedby 指向含原因文本的元素(读屏可读,不依赖原生 title)', () => {
    const h = renderBlocked();
    const el = reasonEl(h.seats()[0]);
    expect(el).not.toBeNull();
    expect(el!.textContent).toContain(reason);
    // 可选座位没有原因描述
    expect(reasonEl(h.seats()[1])).toBeNull();
  });

  it('点按不可选座位:显示原因气泡且不触发 onTargetClick;再次点按消失', () => {
    const h = renderBlocked();
    const seat = h.seats()[0];
    expect(reasonEl(seat)).toHaveAttribute('hidden');
    fireEvent.click(seat);
    expect(reasonEl(seat)).not.toHaveAttribute('hidden');
    expect(h.onTargetClick).not.toHaveBeenCalled();
    fireEvent.click(seat);
    expect(reasonEl(seat)).toHaveAttribute('hidden');
  });

  it('数秒后自动消失', () => {
    vi.useFakeTimers();
    try {
      const h = renderBlocked();
      const seat = h.seats()[0];
      fireEvent.click(seat);
      expect(reasonEl(seat)).not.toHaveAttribute('hidden');
      act(() => {
        vi.advanceTimersByTime(SEAT_REASON_BUBBLE_MS);
      });
      expect(reasonEl(seat)).toHaveAttribute('hidden');
    } finally {
      vi.useRealTimers();
    }
  });

  it('退出选目标模式后不再有原因气泡', () => {
    const h = renderBlocked();
    fireEvent.click(h.seats()[0]);
    const seats = h.rerender({ selectedNeedsTarget: false });
    expect(reasonEl(seats[0])).toBeNull();
  });
});

describe('座位 · aria 语义', () => {
  it('aria-label 含名字 / 体力/上限 / 手牌数 / 与本视角的距离', () => {
    const view = makeView({
      players: [
        makePlayer(0, 'P0'),
        makePlayer(1, 'P1', { health: 3, maxHealth: 4, handCount: 2 }),
        makePlayer(2, 'P2'),
        makePlayer(3, 'P3'),
      ],
    });
    const h = renderArc(view, {
      selectedNeedsTarget: true,
      isTargetable: () => true,
      seatTargetInfo: () => ({ distance: 1, reason: null }),
    });
    const label = h.seats()[0].getAttribute('aria-label') ?? '';
    expect(label).toContain('P1');
    expect(label).toContain('3/4');
    expect(label).toContain('手牌: 2');
    expect(label).toContain('与你的距离: 1');
  });

  it('非选目标模式的 aria-label 不带距离', () => {
    const h = renderArc(makeView(), { seatTargetInfo: () => ({ distance: 2, reason: null }) });
    expect(h.seats()[0].getAttribute('aria-label')).not.toContain('距离');
  });

  it('aria-pressed:已选目标为 true,未选为 false,非选目标模式无该属性', () => {
    const h = renderArc(makeView(), { selectedNeedsTarget: true, isTargetable: () => true, selectedTargetNames: ['P1'] });
    expect(h.seats()[0].getAttribute('aria-pressed')).toBe('true');
    expect(h.seats()[1].getAttribute('aria-pressed')).toBe('false');
    const seats = h.rerender({ selectedNeedsTarget: false });
    expect(seats[0].hasAttribute('aria-pressed')).toBe(false);
  });

  it('不可选座位带 aria-disabled', () => {
    const h = renderArc(makeView(), { selectedNeedsTarget: true, isTargetable: (i) => i !== 1 });
    expect(h.seats()[0].getAttribute('aria-disabled')).toBe('true');
    expect(h.seats()[1].hasAttribute('aria-disabled')).toBe(false);
  });
});

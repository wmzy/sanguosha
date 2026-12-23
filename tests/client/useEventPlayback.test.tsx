// @vitest-environment jsdom
// useEventPlayback 队列调度契约:
//   - dropBacklog:阻塞型询问出现时清待播积压、不打断正在播放的 current;
//   - skipAll / reset 既有语义回归(dropBacklog 不得改变二者);
//   - getAnimSpeed:未显式选档位时遵循系统「减少动态效果」偏好,显式选择优先;
//   - 「本视角阻塞型询问」判定(与 GameView 渲染 AwaitingPrompt 的条件同源)。
// 最易引入的消费者可见缺陷:
//   1. dropBacklog 把被丢弃事件的 seq 回写基线 → 后续更大的 seq 被误判过时而永不播放;
//   2. dropBacklog 顺手清掉 current → 翻牌被打断(询问应最多只等正在播的一条);
//   3. 视图与事件批次的回调顺序不固定:只在一处判「询问出现即清积压」会漏掉另一种顺序;
//   4. 系统偏好覆盖了玩家显式选择的档位。
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { act, render, renderHook, screen } from '@testing-library/react';
import {
  getAnimSpeed,
  hasBlockingPromptForPerspective,
  shouldDropEventBacklog,
  useEventPlayback,
} from '@/hooks/useEventPlayback';
import { useHgcPlayback } from '@/hooks/useHgcPlayback';
import { GameViewComponent } from '@/components/GameView';
import { clearRegistry } from '@/skillActionRegistry';
import type { GameView, PendingView, ViewEvent } from '@engine/types';

/** 判定翻牌事件:effect.duration 1800ms(normal 档整段 1800ms,fast 档 900ms)。 */
function flipEvent(seq: number): { seq: number; event: ViewEvent } {
  return {
    seq,
    event: {
      type: '判定',
      player: 0,
      judgeType: '八卦阵',
      card: { name: '杀', suit: '♠', color: '黑', rank: '7' },
      effect: { animation: 'flip', duration: 1800 },
    },
  };
}

const seqs = (items: { seq: number }[]) => items.map((e) => e.seq);

describe('useEventPlayback · dropBacklog', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('播放中 dropBacklog:pendingCount 归 0、current 不变,定时到点后不再续播', () => {
    const { result } = renderHook(() => useEventPlayback());
    act(() => result.current.enqueue([flipEvent(1), flipEvent(2), flipEvent(3)]));
    expect(result.current.current?.seq).toBe(1);
    expect(result.current.pendingCount).toBe(2);
    const playing = result.current.current;

    act(() => result.current.dropBacklog());
    expect(result.current.pendingCount).toBe(0);
    expect(result.current.current).toBe(playing);

    act(() => { vi.advanceTimersByTime(1800); });
    expect(result.current.current).toBeNull();
    act(() => { vi.advanceTimersByTime(10000); });
    expect(result.current.current).toBeNull();
  });

  it('dropBacklog 之后 enqueue 更大 seq 的事件照常播放', () => {
    const { result } = renderHook(() => useEventPlayback());
    act(() => result.current.enqueue([flipEvent(1), flipEvent(2)]));
    act(() => result.current.dropBacklog());
    act(() => result.current.enqueue([flipEvent(5)]));
    // 正在播的 1 不打断,5 排在其后
    expect(result.current.current?.seq).toBe(1);
    expect(result.current.pendingCount).toBe(1);
    act(() => { vi.advanceTimersByTime(1800); });
    expect(result.current.current?.seq).toBe(5);
  });

  it('被丢弃事件的 seq 不回写基线:≤ 已摄入最大值的事件仍去重,更大的照常入队', () => {
    const { result } = renderHook(() => useEventPlayback());
    act(() => result.current.enqueue([flipEvent(1), flipEvent(2), flipEvent(3)]));
    act(() => result.current.dropBacklog());
    act(() => { vi.advanceTimersByTime(1800); });
    expect(result.current.current).toBeNull();

    // 已摄入过的 2/3 不重播
    act(() => result.current.enqueue([flipEvent(2), flipEvent(3)]));
    expect(result.current.current).toBeNull();
    expect(result.current.pendingCount).toBe(0);
    act(() => result.current.enqueue([flipEvent(4)]));
    expect(result.current.current?.seq).toBe(4);
  });

  it('dropBacklog 不动 ingested 即时批次(音效/历史条仍按已入批次消费)', () => {
    const { result } = renderHook(() => useEventPlayback());
    act(() => result.current.enqueue([flipEvent(1), flipEvent(2), flipEvent(3)]));
    act(() => result.current.dropBacklog());
    expect(seqs(result.current.ingested)).toEqual([1, 2, 3]);
  });

  it('空闲时 dropBacklog 无副作用', () => {
    const { result } = renderHook(() => useEventPlayback());
    act(() => result.current.dropBacklog());
    expect(result.current.current).toBeNull();
    expect(result.current.pendingCount).toBe(0);
  });

  it('skipAll 语义不变:清 current + 积压、清 ingested,并按最新 seq 对齐', () => {
    const { result } = renderHook(() => useEventPlayback());
    act(() => result.current.enqueue([flipEvent(1), flipEvent(2), flipEvent(3)]));
    act(() => result.current.skipAll());
    expect(result.current.current).toBeNull();
    expect(result.current.pendingCount).toBe(0);
    expect(result.current.ingested).toEqual([]);
    act(() => result.current.enqueue([flipEvent(3)]));
    expect(result.current.current).toBeNull();
    act(() => result.current.enqueue([flipEvent(4)]));
    expect(result.current.current?.seq).toBe(4);
  });

  it('reset(baselineSeq) 语义不变', () => {
    const { result } = renderHook(() => useEventPlayback());
    act(() => result.current.enqueue([flipEvent(1), flipEvent(2)]));
    act(() => result.current.reset(5));
    expect(result.current.current).toBeNull();
    expect(result.current.pendingCount).toBe(0);
    act(() => result.current.enqueue([flipEvent(5)]));
    expect(result.current.current).toBeNull();
    act(() => result.current.enqueue([flipEvent(6)]));
    expect(result.current.current?.seq).toBe(6);
  });
});

describe('useHgcPlayback · skipEvents 范围', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('skipEvents({ backlogOnly }) 只清积压、不打断 current;无参调用清积压并打断 current', () => {
    const { result } = renderHook(() => useHgcPlayback());
    act(() => result.current.enqueueEvent(1, flipEvent(1).event));
    act(() => result.current.enqueueEvent(2, flipEvent(2).event));
    act(() => result.current.enqueueEvent(3, flipEvent(3).event));
    expect(result.current.currentEvent?.seq).toBe(1);
    expect(result.current.pendingCount).toBe(2);

    act(() => result.current.skipEvents({ backlogOnly: true }));
    expect(result.current.currentEvent?.seq).toBe(1);
    expect(result.current.pendingCount).toBe(0);

    act(() => result.current.enqueueEvent(4, flipEvent(4).event));
    expect(result.current.pendingCount).toBe(1);
    act(() => result.current.skipEvents());
    expect(result.current.currentEvent).toBeNull();
    expect(result.current.pendingCount).toBe(0);
  });
});

// ─── 系统「减少动态效果」偏好 ───
// Node 26 + jsdom 29 的 opaque origin 下全局 localStorage 不可用(可能为 undefined),
// 需要持久化语义的用例显式 stub 一个内存 Storage。

function makeStorage(initial: Record<string, string> = {}): Storage {
  const map = new Map(Object.entries(initial));
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (k: string) => map.get(k) ?? null,
    key: (i: number) => [...map.keys()][i] ?? null,
    removeItem: (k: string) => {
      map.delete(k);
    },
    setItem: (k: string, v: string) => {
      map.set(k, String(v));
    },
  };
}

function stubReducedMotion(matches: boolean): void {
  vi.stubGlobal(
    'matchMedia',
    vi.fn((query: string) => ({
      matches,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
    })),
  );
}

describe('getAnimSpeed · prefers-reduced-motion', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('未显式选档位(localStorage 无 sgs_anim_speed)+ 系统要求减少动态效果 → fast', () => {
    vi.stubGlobal('localStorage', makeStorage());
    stubReducedMotion(true);
    expect(getAnimSpeed()).toBe('fast');
  });

  it('显式选择 normal + 系统要求减少动态效果 → normal(显式选择优先)', () => {
    vi.stubGlobal('localStorage', makeStorage({ sgs_anim_speed: 'normal' }));
    stubReducedMotion(true);
    expect(getAnimSpeed()).toBe('normal');
  });

  it('显式选择 fast + 系统无偏好 → fast', () => {
    vi.stubGlobal('localStorage', makeStorage({ sgs_anim_speed: 'fast' }));
    stubReducedMotion(false);
    expect(getAnimSpeed()).toBe('fast');
  });

  it('未显式选档位 + 系统无偏好 → normal', () => {
    vi.stubGlobal('localStorage', makeStorage());
    stubReducedMotion(false);
    expect(getAnimSpeed()).toBe('normal');
  });

  it('存了无效值视为未显式选择:reduce 下仍 → fast', () => {
    vi.stubGlobal('localStorage', makeStorage({ sgs_anim_speed: 'slow' }));
    stubReducedMotion(true);
    expect(getAnimSpeed()).toBe('fast');
  });

  it('matchMedia 不存在时安全回退 normal,不抛', () => {
    vi.stubGlobal('localStorage', makeStorage());
    vi.stubGlobal('matchMedia', undefined);
    expect(() => getAnimSpeed()).not.toThrow();
    expect(getAnimSpeed()).toBe('normal');
  });

  it('localStorage 不可用(隐私模式)时也按系统偏好生效', () => {
    vi.stubGlobal('localStorage', undefined);
    stubReducedMotion(true);
    expect(getAnimSpeed()).toBe('fast');
  });

  it('matchMedia 抛异常时回退 normal,不抛', () => {
    vi.stubGlobal(
      'matchMedia',
      vi.fn(() => {
        throw new Error('blocked');
      }),
    );
    expect(() => getAnimSpeed()).not.toThrow();
    expect(getAnimSpeed()).toBe('normal');
  });

  it('系统偏好作用于播放节奏:未选档位时翻牌只等 900ms(= 1800 × 0.5)', () => {
    stubReducedMotion(true);
    vi.useFakeTimers();
    try {
      const { result } = renderHook(() => useEventPlayback());
      act(() => result.current.enqueue([flipEvent(1), flipEvent(2)]));
      act(() => { vi.advanceTimersByTime(899); });
      expect(result.current.current?.seq).toBe(1);
      act(() => { vi.advanceTimersByTime(1); });
      expect(result.current.current?.seq).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });
});

// ─── 「本视角阻塞型询问」判定(与 GameView 渲染 AwaitingPrompt 的条件同源) ───

/** 阻塞型询问 pending(询问闪 atom applyView 写入的结构)。 */
function pendingOf(atomType: string, promptType: string): PendingView {
  return {
    type: 'awaits',
    atom: { type: atomType, target: 0, source: 1 },
    prompt: {
      type: promptType,
      title: '是否出闪',
      cardFilter: { filter: () => true, min: 1, max: 1 },
    },
    target: 0,
    isBlocking: true,
  } as unknown as PendingView;
}

/** 本视角出牌窗口:非阻塞 pending(isBlocking=false,出牌窗口 atom) → 不算阻塞型询问。 */
function playWindowPending(): PendingView {
  return {
    type: 'awaits',
    atom: { type: '出牌窗口', target: 0, source: 0 },
    prompt: {
      type: 'useCard',
      title: '出牌阶段',
      cardFilter: { filter: () => true, min: 1, max: 99 },
    },
    target: 0,
    isBlocking: false,
  } as unknown as PendingView;
}

describe('hasBlockingPromptForPerspective / shouldDropEventBacklog', () => {
  const awaiting = {
    isPerspectiveAwaiting: true,
    pending: pendingOf('询问闪', 'useCard'),
    isDiscardPhase: false,
  };

  it('本视角阻塞型询问 → true', () => {
    expect(hasBlockingPromptForPerspective(awaiting)).toBe(true);
  });

  it('非本视角等待 / 无 pending → false', () => {
    expect(hasBlockingPromptForPerspective({ ...awaiting, isPerspectiveAwaiting: false })).toBe(
      false,
    );
    expect(hasBlockingPromptForPerspective({ ...awaiting, pending: null })).toBe(false);
  });

  it('本视角出牌窗口(非阻塞 pending,usePendingState 已不计入 isPerspectiveAwaiting)→ false', () => {
    // 出牌窗口自己产生的事件是正常展示,不能当成被询问挡住而清积压
    expect(
      hasBlockingPromptForPerspective({
        isPerspectiveAwaiting: false,
        pending: playWindowPending(),
        isDiscardPhase: false,
      }),
    ).toBe(false);
    expect(
      shouldDropEventBacklog(
        hasBlockingPromptForPerspective({
          isPerspectiveAwaiting: false,
          pending: playWindowPending(),
          isDiscardPhase: false,
        }),
        3,
      ),
    ).toBe(false);
  });

  it('弃牌窗口 → false(走多牌选择 UI,不受翻牌门控)', () => {
    expect(hasBlockingPromptForPerspective({ ...awaiting, isDiscardPhase: true })).toBe(false);
  });

  it('选将询问 / distribute → false(各自的专用 UI)', () => {
    expect(
      hasBlockingPromptForPerspective({ ...awaiting, pending: pendingOf('选将询问', 'useCard') }),
    ).toBe(false);
    expect(
      hasBlockingPromptForPerspective({ ...awaiting, pending: pendingOf('分发', 'distribute') }),
    ).toBe(false);
  });

  it('询问在场且队列有积压 → 丢弃积压;无积压 / 回放不传 pendingCount → 不丢弃', () => {
    expect(shouldDropEventBacklog(true, 2)).toBe(true);
    expect(shouldDropEventBacklog(true, 1)).toBe(true);
    expect(shouldDropEventBacklog(true, 0)).toBe(false);
    expect(shouldDropEventBacklog(true, undefined)).toBe(false);
    expect(shouldDropEventBacklog(false, 3)).toBe(false);
  });
});

// ─── GameView:本视角阻塞型询问出现即清积压(视图与事件的到达顺序不固定) ───

const noop = () => {};

function makeView(pending: PendingView | null): GameView {
  return {
    viewer: 0,
    currentPlayerIndex: 1,
    phase: '出牌',
    turn: { round: 1, phase: '出牌', vars: {} },
    players: [0, 1].map((index) => ({
      index,
      name: `P${index}`,
      character: '测试',
      health: 4,
      maxHealth: 4,
      alive: true,
      equipment: {},
      skills: [],
      handCount: 0,
      hand: [],
      marks: [],
      pendingTricks: [],
    })),
    cardMap: {},
    pending,
    deadline: null,
    deadlineTotalMs: 0,
    log: [],
    settlementStack: [],
  } as unknown as GameView;
}

/** 判定翻牌事件(atom 静态 effect.animation='flip',GameView 据此门控 AwaitingPrompt)。 */
const judgeFlip = {
  seq: 10,
  event: {
    type: '判定',
    player: 1,
    judgeType: '八卦阵',
    cardId: 'j1',
    card: { name: '桃', suit: '♥', color: '红', rank: '5' },
  },
};

function renderGame(view: GameView, pendingCount: number, onSkipEvents: (o?: object) => void) {
  return render(
    <GameViewComponent
      view={view}
      onAction={noop}
      currentEvent={judgeFlip}
      pendingCount={pendingCount}
      onSkipEvents={onSkipEvents}
    />,
  );
}

describe('GameView · 本视角阻塞型询问出现即清积压', () => {
  beforeEach(() => {
    clearRegistry();
  });

  it('事件先到、视图后到:询问随视图到达时只清积压(backlogOnly)', () => {
    const onSkipEvents = vi.fn();
    const { rerender } = renderGame(makeView(null), 3, onSkipEvents);
    expect(onSkipEvents).not.toHaveBeenCalled();

    rerender(
      <GameViewComponent
        view={makeView(pendingOf('询问闪', 'useCard'))}
        onAction={noop}
        currentEvent={judgeFlip}
        pendingCount={3}
        onSkipEvents={onSkipEvents}
      />,
    );
    expect(onSkipEvents).toHaveBeenCalledTimes(1);
    expect(onSkipEvents).toHaveBeenCalledWith({ backlogOnly: true });
  });

  it('视图先到、事件后到:询问已在而积压随后入队时同样清积压', () => {
    const onSkipEvents = vi.fn();
    const view = makeView(pendingOf('询问闪', 'useCard'));
    const { rerender } = renderGame(view, 0, onSkipEvents);
    expect(onSkipEvents).not.toHaveBeenCalled();

    rerender(
      <GameViewComponent
        view={view}
        onAction={noop}
        currentEvent={judgeFlip}
        pendingCount={2}
        onSkipEvents={onSkipEvents}
      />,
    );
    expect(onSkipEvents).toHaveBeenCalledTimes(1);
    expect(onSkipEvents).toHaveBeenCalledWith({ backlogOnly: true });
  });

  it('询问被翻牌动画挡住期间 EventBanner 显示「跳过」入口', () => {
    renderGame(makeView(pendingOf('询问闪', 'useCard')), 0, noop);
    expect(screen.getByRole('button', { name: '跳过当前动画' })).toBeTruthy();
  });

  it('非本视角的询问 / 弃牌窗口不触发清积压', () => {
    const onSkipEvents = vi.fn();
    const otherTarget = {
      ...pendingOf('询问闪', 'useCard'),
      target: 1,
    };
    const { unmount } = renderGame(makeView(otherTarget), 3, onSkipEvents);
    expect(onSkipEvents).not.toHaveBeenCalled();
    unmount();

    const discard = {
      type: 'awaits',
      atom: { type: '__弃牌', target: 0, source: 1, requestType: '__弃牌' },
      prompt: {
        type: 'useCard',
        title: '请弃牌',
        cardFilter: { filter: () => true, min: 0, max: 2 },
      },
      target: 0,
      isBlocking: true,
    } as unknown as PendingView;
    renderGame(makeView(discard), 3, onSkipEvents);
    expect(onSkipEvents).not.toHaveBeenCalled();
  });

  it('本视角出牌窗口(非阻塞 pending) + 积压 → 不触发清积压', () => {
    const onSkipEvents = vi.fn();
    renderGame(makeView(playWindowPending()), 3, onSkipEvents);
    expect(onSkipEvents).not.toHaveBeenCalled();
  });

  it('未接 onSkipEvents(回放等)时行为不变:不抛、询问仍按翻牌门控延迟、无跳过入口', () => {
    render(
      <GameViewComponent
        view={makeView(pendingOf('询问闪', 'useCard'))}
        onAction={noop}
        currentEvent={judgeFlip}
      />,
    );
    // 翻牌播放中:询问面板不出现,也没有跳过入口(无 onSkip)
    expect(screen.queryByText(/需要回应/)).toBeNull();
    expect(screen.queryByRole('button', { name: '跳过当前动画' })).toBeNull();
  });
});

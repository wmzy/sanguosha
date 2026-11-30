// @vitest-environment jsdom
// EventBanner(中央定时横幅 / 粘性展示卡 / 积压角标)壳/impl 拆分守门测试。
//
// 拆分只把「读 context 取展示者名」搬到壳层,不改 DOM;这些断言拆分前后都必须成立。
// 最易引入的消费者可见缺陷:
//   1. 投影用 `find(p => p.index === ...)` 代替下标访问 → 展示者名错位(规则 10:保留下标语义);
//   2. 漏投影 → 展示卡标签陈旧或退化为「展示」;
//   3. memo impl 内直接 useContext → memo 拦截失效(壳重渲染必然带动 impl 重渲染)。
import { render, screen } from '@testing-library/react';
import { describe, it, expect } from 'vitest';
import { EventBanner } from '@/components/EventBanner';
import { GameViewProvider, type GameViewCtxValue } from '@/components/GameViewCtx';
import type { GameView, ViewEvent } from '@engine/types';
import type { QueuedEvent } from '@/hooks/useEventPlayback';

const noopSend = () => {};

function makePlayer(index: number, name: string): GameView['players'][number] {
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
  };
}

function makeView(playerNames: string[] = ['P0', 'P1']): GameView {
  return {
    viewer: 0,
    currentPlayerIndex: 0,
    phase: '出牌',
    turn: { round: 1, phase: '出牌', vars: {} },
    players: playerNames.map((name, i) => makePlayer(i, name)),
    cardMap: {},
    pending: null,
    deadline: null,
    deadlineTotalMs: 0,
    log: [],
    settlementStack: [],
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
    send: noopSend,
  };
}

/** 粘性展示卡事件(火攻等「展示手牌」)。 */
function revealEvent(player: number): ViewEvent {
  return {
    type: '展示',
    player,
    card: { name: '桃', suit: '♥', color: '红', rank: '5' },
    effect: { animation: 'flip', duration: 700 },
  };
}

/** 判定翻牌事件(中央定时横幅)。 */
function judgeFlipEvent(): QueuedEvent {
  return {
    seq: 10,
    event: {
      type: '判定',
      player: 0,
      judgeType: '八卦阵',
      card: { name: '杀', suit: '♠', color: '黑', rank: '7' },
      effect: { animation: 'flip', duration: 1800 },
    },
  };
}

function renderBanner(
  view: GameView,
  props: {
    current?: QueuedEvent | null;
    reveal?: ViewEvent | null;
    pendingCount?: number;
    onSkip?: () => void;
  } = {},
) {
  return render(
    <GameViewProvider value={makeCtx(view)}>
      <EventBanner
        current={props.current ?? null}
        reveal={props.reveal ?? null}
        pendingCount={props.pendingCount ?? 0}
        onSkip={props.onSkip}
      />
    </GameViewProvider>,
  );
}

describe('EventBanner · 粘性展示卡(展示者名下标投影)', () => {
  it('展示者名按 reveal.player 下标取自 view.players', () => {
    renderBanner(makeView(['P0', 'P1', 'P2']), { reveal: revealEvent(2) });
    expect(screen.getByText('P2 展示')).toBeTruthy();
    expect(screen.getByText('桃')).toBeTruthy();
  });

  it('reveal.player 越界时标签退化为「展示」', () => {
    renderBanner(makeView(['P0']), { reveal: revealEvent(5) });
    expect(screen.getByText('展示')).toBeTruthy();
  });

  it('玩家改名后展示卡标签更新(不得陈旧)', () => {
    const { rerender } = renderBanner(makeView(['P0', 'P1']), { reveal: revealEvent(1) });
    expect(screen.getByText('P1 展示')).toBeTruthy();
    rerender(
      <GameViewProvider value={makeCtx(makeView(['P0', 'P1-改名']))}>
        <EventBanner current={null} reveal={revealEvent(1)} pendingCount={0} />
      </GameViewProvider>,
    );
    expect(screen.getByText('P1-改名 展示')).toBeTruthy();
    expect(screen.queryByText('P1 展示')).toBeNull();
  });

  it('reveal 无 card 字段时不渲染展示卡', () => {
    renderBanner(makeView(['P0']), {
      reveal: { type: '展示', player: 0 },
    });
    expect(screen.queryByText('P0 展示')).toBeNull();
    expect(screen.queryByText('展示')).toBeNull();
  });
});

describe('EventBanner · 判定翻牌横幅', () => {
  it('渲染判定类型标签与结果卡面', () => {
    renderBanner(makeView(), { current: judgeFlipEvent() });
    expect(screen.getByText('八卦阵')).toBeTruthy();
    expect(screen.getByText('杀')).toBeTruthy();
  });

  it('current 为 null 时不渲染横幅', () => {
    renderBanner(makeView(), { current: null });
    expect(screen.queryByText('八卦阵')).toBeNull();
  });
});

describe('EventBanner · 积压角标', () => {
  it('待播 >1 且有 onSkip 时显示角标', () => {
    renderBanner(makeView(), { pendingCount: 3, onSkip: () => {} });
    expect(screen.getByText('+3 排队中')).toBeTruthy();
  });

  it('待播 ≤1 或无 onSkip 时不显示角标', () => {
    const { rerender } = renderBanner(makeView(), { pendingCount: 1, onSkip: () => {} });
    expect(screen.queryByText('+1 排队中')).toBeNull();
    rerender(
      <GameViewProvider value={makeCtx(makeView())}>
        <EventBanner current={null} reveal={null} pendingCount={3} />
      </GameViewProvider>,
    );
    expect(screen.queryByText('+3 排队中')).toBeNull();
  });
});

// @vitest-environment jsdom
// HandArea(底栏手牌区)壳/impl 拆分守门测试。
//
// 手牌区把整副手牌铺成一排 HandCard,并叠加四组高亮(选中/弃选/回应选/转化/distribute)。
// memo 化的风险:
//   1) 投影漏字段 → 某张牌该高亮不高亮 / 该置灰不置灰(玩家点不动);
//   2) 投影陈旧 → 高亮/计数停在旧值(选了牌但界面没反应);
//   3) 排序漏比 → 拖拽重排后顺序不更新。
// 因此断言「可观察的文本 + data-card-id 列表」,并用 rerender 验证变化必须落到 DOM。
import { render, screen } from '@testing-library/react';
import { afterEach, describe, it, expect } from 'vitest';
import type { ComponentProps } from 'react';
import { HandArea } from '@/components/HandArea';
import { GameViewProvider, type GameViewCtxValue } from '@/components/GameViewCtx';
import type { Card, GameView } from '@engine/types';
import type { PlayInteractionResult } from '@/hooks/usePlayInteraction';
import { makePlay } from './playFixture';

const noop = () => {};

function makeCard(id: string, name: string, rank = '7'): Card {
  return { id, name, suit: '♠', color: '黑', rank, type: '基本牌' };
}

function makePlayer(index: number, name: string): GameView['players'][number] {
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
  };
}

function makeView(): GameView {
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
  };
}

function makeCtx(canOperate = true): GameViewCtxValue {
  return {
    view: makeView(),
    perspectiveIdx: 0,
    perspectiveName: 'P0',
    isSpectating: false,
    canOperate,
    currentPlayerName: 'P0',
    skillActions: [],
    send: noop,
  };
}

type AreaProps = ComponentProps<typeof HandArea>;

function makeProps(
  playOver: Partial<PlayInteractionResult> = {},
  propsOver: Partial<AreaProps> = {},
): AreaProps {
  const hand = [makeCard('c-1', '杀'), makeCard('c-2', '闪')];
  return {
    play: makePlay(playOver),
    phase: '出牌',
    isSpectating: false,
    perspectiveHand: hand,
    spectatorHandCount: 0,
    handListRef: { current: null },
    orderedHand: hand,
    handleDragStart: noop,
    handleDrop: noop,
    canPlayHandCard: () => true,
    isRespondableCard: () => false,
    canDiscardClick: false,
    disabledReason: () => null,
    isMyAwaiting: false,
    isMyTurn: false,
    ...propsOver,
  };
}

function renderArea(props: AreaProps, canOperate = true) {
  return render(
    <GameViewProvider value={makeCtx(canOperate)}>
      <HandArea {...props} />
    </GameViewProvider>,
  );
}

function cardIds(container: HTMLElement): string[] {
  return Array.from(container.querySelectorAll('[data-card-id]')).map((el) =>
    el.getAttribute('data-card-id'),
  ) as string[];
}

afterEach(() => {
  document.body.innerHTML = '';
});

describe('HandArea · 标题与空态', () => {
  it('标题显示手牌张数', () => {
    renderArea(makeProps());
    expect(screen.getByText('手牌 (2)')).toBeTruthy();
  });

  it('旁观视角显示隐藏提示与手牌张数', () => {
    renderArea(
      makeProps({}, { isSpectating: true, spectatorHandCount: 3, perspectiveHand: [] }),
    );
    expect(screen.getByText(/旁观 · P0 手牌 3 张/)).toBeTruthy();
    expect(screen.getByText(/手牌已隐藏/)).toBeTruthy();
  });

  it('无手牌时显示空态', () => {
    renderArea(makeProps({}, { perspectiveHand: [], orderedHand: [] }));
    expect(screen.getByText('无手牌')).toBeTruthy();
  });
});

describe('HandArea · 手牌列表', () => {
  it('按 orderedHand 渲染每张牌', () => {
    const { container } = renderArea(makeProps());
    expect(cardIds(container)).toEqual(['c-1', 'c-2']);
  });

  it('手牌是 handList 的直接子元素并带 --hand-n(重叠步距的前提)', () => {
    // 负外边距重叠与按容器宽度求值的百分比外边距,都以「牌是 handList 的直接 flex 子项」为前提;
    // 中间多包一层 div 会让每张牌都成为各自包裹层的 :first-of-type,重叠整体失效
    const { container } = renderArea(makeProps());
    const cards = container.querySelectorAll<HTMLElement>('[data-hand-index]');
    const list = cards[0].parentElement;
    expect(list?.style.getPropertyValue('--hand-n')).toBe('2');
    expect([cards[0].parentElement, cards[1].parentElement]).toEqual([list, list]);
  });

  it('orderedHand 变化后牌列表更新', () => {
    const { container, rerender } = renderArea(makeProps());
    expect(cardIds(container)).toEqual(['c-1', 'c-2']);

    const next = makeProps();
    next.orderedHand = [makeCard('c-3', '桃')];
    rerender(
      <GameViewProvider value={makeCtx()}>
        <HandArea {...next} />
      </GameViewProvider>,
    );
    expect(cardIds(container)).toEqual(['c-3']);
  });
});

describe('HandArea · distribute 提示与外部候选', () => {
  const active = {
    skillId: '制衡',
    actionType: 'discard',
    prompt: {
      type: 'distribute' as const,
      title: '制衡',
      mode: 'select' as const,
      minTotal: 1,
      maxTotal: 3,
    },
    cardIds: ['c-1', 'c-2'],
    externalTargetSelection: false,
  };

  it('标题条显示 distribute 提示与已选数', () => {
    renderArea(
      makeProps({
        isDistributeActive: true,
        activeDistribute: active,
        distSelected: new Set(['c-1']),
      }),
    );
    expect(screen.getByText(/制衡 · 已选 1/)).toBeTruthy();
  });

  it('外部候选区渲染候选牌', () => {
    const { container } = renderArea(
      makeProps({
        isDistributeActive: true,
        activeDistribute: active,
        distSelected: new Set(['c-1']),
        distExternalCandidates: [makeCard('c-9', '无中生有')],
      }),
    );
    expect(cardIds(container)).toContain('c-9');
  });

  it('distSelected 变化后已选计数更新(防陈旧)', () => {
    const { rerender } = renderArea(
      makeProps({
        isDistributeActive: true,
        activeDistribute: active,
        distSelected: new Set(['c-1']),
      }),
    );
    expect(screen.getByText(/已选 1/)).toBeTruthy();

    const next = makeProps({
      isDistributeActive: true,
      activeDistribute: active,
      distSelected: new Set(['c-1', 'c-2']),
    });
    rerender(
      <GameViewProvider value={makeCtx()}>
        <HandArea {...next} />
      </GameViewProvider>,
    );
    expect(screen.getByText(/已选 2/)).toBeTruthy();
  });
});

describe('HandArea · perspectiveHand 与视角', () => {
  it('perspectiveHand 变化后标题张数更新', () => {
    const { rerender } = renderArea(makeProps());
    expect(screen.getByText('手牌 (2)')).toBeTruthy();

    const next = makeProps();
    next.perspectiveHand = [makeCard('c-1', '杀')];
    rerender(
      <GameViewProvider value={makeCtx()}>
        <HandArea {...next} />
      </GameViewProvider>,
    );
    expect(screen.getByText('手牌 (1)')).toBeTruthy();
  });

  it('canOperate=false 时仍渲染手牌(只影响可玩判定)', () => {
    const { container } = renderArea(makeProps(), false);
    expect(cardIds(container)).toEqual(['c-1', 'c-2']);
  });
});

// @vitest-environment jsdom
// ZoneCornerCounts(战场左下角 HUD:牌堆/弃牌计数)的壳/impl 拆分守门测试。
//
// 拆分只移动「context 读取点」,不改 DOM;这些断言在拆分前后都必须成立。
// 投影漏字段(如忘了 discardPileCount、或把 `??` 写成 `||`)会在这里表现为 HUD 数字陈旧/错误 ——
// 这正是 memo impl 拆分最可能引入的消费者可见缺陷。
import { render, screen } from '@testing-library/react';
import { describe, it, expect } from 'vitest';
import { ZoneCornerCounts } from '@/components/ZoneInfoBar';
import { GameViewProvider, type GameViewCtxValue } from '@/components/GameViewCtx';
import type { Card, GameView } from '@engine/types';

const noopSend = () => {};

function makeCard(id: string): Card {
  return { id, name: '杀', suit: '♠', color: '黑', rank: 'A', type: '基本牌' };
}

function makeView(over: Partial<GameView> = {}): GameView {
  return {
    viewer: 0,
    currentPlayerIndex: 0,
    phase: '出牌',
    turn: { round: 1, phase: '出牌', vars: {} },
    players: [],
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
    send: noopSend,
  };
}

/** 渲染壳(和 GameView 一致:Provider 包一层)。 */
function renderCounts(view: GameView) {
  return render(
    <GameViewProvider value={makeCtx(view)}>
      <ZoneCornerCounts />
    </GameViewProvider>,
  );
}

/** 读 HUD 两个数字(顺序:牌堆、弃牌):每个锚点内最后一个 span 是计数值。 */
function readCounts(): [string, string] {
  const countOf = (name: 'deck' | 'discard') => {
    const spans = document.querySelector(`[data-zone-anchor="${name}"]`)?.querySelectorAll('span');
    return spans?.[spans.length - 1]?.textContent ?? '';
  };
  return [countOf('deck'), countOf('discard')];
}

describe('ZoneCornerCounts · 牌堆/弃牌计数投影', () => {
  it('渲染 zones.deckCount 与 zones.discardPileCount', () => {
    renderCounts(
      makeView({
        zones: { deckCount: 42, discardPileCount: 7, processing: [] },
        cardMap: { a: makeCard('a') },
      }),
    );
    expect(readCounts()).toEqual(['42', '7']);
  });

  it('zones 缺失时回退:牌堆数 = cardMap 牌数、弃牌数 = 0', () => {
    renderCounts(
      makeView({ cardMap: { a: makeCard('a'), b: makeCard('b'), c: makeCard('c') } }),
    );
    expect(readCounts()).toEqual(['3', '0']);
  });

  it('计数为 0 不得回退(?? 而非 ||)', () => {
    renderCounts(
      makeView({
        zones: { deckCount: 0, discardPileCount: 0, processing: [] },
        cardMap: { a: makeCard('a'), b: makeCard('b') },
      }),
    );
    expect(readCounts()).toEqual(['0', '0']);
  });

  it('未投影的字段变更(手牌/玩家)后重渲染,计数不得陈旧', () => {
    const { rerender } = renderCounts(
      makeView({
        zones: { deckCount: 42, discardPileCount: 7, processing: [] },
        players: [
          {
            index: 0,
            name: 'P0',
            character: '刘备',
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
      }),
    );
    expect(readCounts()).toEqual(['42', '7']);

    // 一次 WS 事件:牌堆少 1、弃牌多 1,同时无关字段也换新引用
    rerender(
      <GameViewProvider
        value={makeCtx(
          makeView({
            zones: { deckCount: 41, discardPileCount: 8, processing: [] },
            players: [],
            log: [{ time: 1, player: 0, text: '摸牌' }],
          }),
        )}
      >
        <ZoneCornerCounts />
      </GameViewProvider>,
    );
    expect(readCounts()).toEqual(['41', '8']);
  });

  it('保留动画定位锚点属性(卡牌飞行动画依赖)', () => {
    renderCounts(makeView({ zones: { deckCount: 1, discardPileCount: 0, processing: [] } }));
    expect(document.querySelector('[data-zone-anchor="deck"]')).not.toBeNull();
    expect(document.querySelector('[data-zone-anchor="discard"]')).not.toBeNull();
    expect(screen.getByText('牌堆')).toBeTruthy();
    expect(screen.getByText('弃牌')).toBeTruthy();
  });
});

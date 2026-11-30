// @vitest-environment jsdom
// ActionOverlay(座位间箭头浮层)壳/impl 拆分守门测试。
//
// 该组件的特殊之处:view 只在 **effect** 里用(群锦囊目标取 pending.target、箭头坐标查座位 DOM),
// 渲染输出完全由 current 派生。因此 memo 化的风险不是「投影漏字段」,而是
// **effect 读到陈旧 view**:impl 被 memo 跳过时若 viewRef 不更新,下一条事件会按旧玩家名
// 查座位 → 箭头指向错误座位或干脆不画。
//
// 断言方式:造好带 getBoundingClientRect 的座位 DOM,精确断言 svg line 的四个端点。
import { render } from '@testing-library/react';
import { afterEach, describe, it, expect } from 'vitest';
import { ActionOverlay } from '@/components/ActionOverlay';
import { GameViewProvider, type GameViewCtxValue } from '@/components/GameViewCtx';
import type { GameView, PendingView } from '@engine/types';
import type { QueuedEvent } from '@/hooks/useEventPlayback';

const noopSend = () => {};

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

/** 造一个带确定 rect 的座位 DOM(ActionOverlay 按 data-player-name 查询)。 */
function addSeat(name: string, left: number, top: number, size = 40): void {
  const el = document.createElement('div');
  el.setAttribute('data-player-name', name);
  const rect = {
    left,
    top,
    x: left,
    y: top,
    width: size,
    height: size,
    right: left + size,
    bottom: top + size,
    toJSON: () => ({}),
  };
  el.getBoundingClientRect = () => rect;
  document.body.appendChild(el);
}

function removeSeat(name: string): void {
  document.querySelector(`[data-player-name="${name}"]`)?.remove();
}

function event(seq: number, ev: Record<string, unknown>): QueuedEvent {
  return { seq, event: ev as QueuedEvent['event'] };
}

/** 指定目标事件:source=0 → target=1。 */
function targetEvent(seq = 1): QueuedEvent {
  return event(seq, { type: '成为目标', source: 0, target: 1, cardName: '杀' });
}

function renderOverlay(view: GameView, current: QueuedEvent | null) {
  return render(
    <GameViewProvider value={makeCtx(view)}>
      <ActionOverlay current={current} />
    </GameViewProvider>,
  );
}

function arrow(): SVGLineElement | null {
  return document.querySelector('svg line');
}

afterEach(() => {
  document.body.innerHTML = '';
});

describe('ActionOverlay · 箭头端点按座位中心绘制', () => {
  it('source/target 双方座位都命中时按中心坐标连线', () => {
    addSeat('P0', 100, 100); // 中心 (120,120)
    addSeat('P1', 300, 200); // 中心 (320,220)
    renderOverlay(makeView(), targetEvent());
    const line = arrow();
    expect(line).not.toBeNull();
    expect(line!.getAttribute('x1')).toBe('120');
    expect(line!.getAttribute('y1')).toBe('120');
    expect(line!.getAttribute('x2')).toBe('320');
    expect(line!.getAttribute('y2')).toBe('220');
  });

  it('目标座位缺失时不画箭头', () => {
    addSeat('P0', 100, 100);
    renderOverlay(makeView(), targetEvent());
    expect(arrow()).toBeNull();
  });

  it('无目标事件(打出牌时非群锦囊)不画箭头', () => {
    addSeat('P0', 100, 100);
    addSeat('P1', 300, 200);
    renderOverlay(makeView(), event(1, { type: '打出牌时', player: 0, cardName: '杀' }));
    expect(arrow()).toBeNull();
  });
});

describe('ActionOverlay · 群锦囊目标取 view.pending.target', () => {
  it('pending 命中座次时箭头指向该座次', () => {
    addSeat('P0', 0, 0); // 中心 (20,20)
    addSeat('P1', 200, 0); // 中心 (220,20)
    const pending = { target: 1, atom: { type: '询问闪' } } as unknown as PendingView;
    renderOverlay(
      makeView({ pending }),
      event(1, { type: '打出牌时', player: 0, cardName: '南蛮入侵' }),
    );
    const line = arrow();
    expect(line).not.toBeNull();
    expect(line!.getAttribute('x2')).toBe('220');
  });

  it('pending 为空时不画箭头', () => {
    addSeat('P0', 0, 0);
    addSeat('P1', 200, 0);
    renderOverlay(makeView(), event(1, { type: '打出牌时', player: 0, cardName: '南蛮入侵' }));
    expect(arrow()).toBeNull();
  });
});

describe('ActionOverlay · memo 后 effect 不得读到陈旧 view', () => {
  it('改名事件后再来新动作,按最新玩家名查座位', () => {
    addSeat('P0', 100, 100);
    addSeat('P1', 300, 200);
    const { rerender } = renderOverlay(makeView(), targetEvent(1));
    expect(arrow()!.getAttribute('x2')).toBe('320');

    // 一次与自己无关的 WS 事件:玩家改名(座位 DOM 换到新坐标,旧节点移除)
    removeSeat('P1');
    addSeat('P1-新', 500, 400); // 中心 (520,420)
    const renamed = makeView({
      players: [makePlayer(0, 'P0'), makePlayer(1, 'P1-新')],
    });
    rerender(
      <GameViewProvider value={makeCtx(renamed)}>
        <ActionOverlay current={targetEvent(1)} />
      </GameViewProvider>,
    );

    // 新的动作事件:必须按最新名字查到新座位(陈旧 viewRef 会查旧名字 → 画不出箭头)
    rerender(
      <GameViewProvider value={makeCtx(renamed)}>
        <ActionOverlay current={targetEvent(2)} />
      </GameViewProvider>,
    );
    const line = arrow();
    expect(line).not.toBeNull();
    expect(line!.getAttribute('x2')).toBe('520');
    expect(line!.getAttribute('y2')).toBe('420');
  });
});

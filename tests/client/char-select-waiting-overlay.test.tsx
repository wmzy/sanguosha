// @vitest-environment jsdom
// CharSelectWaitingOverlay(选将等待遮罩)壳/impl 拆分守门测试。
//
// 拆分后组件改为 **context 消费壳**(不再接收 `view`/`perspectiveIdx` props):
// 它必须自己从 GameViewCtx 取 view,再把「已选武将/未选玩家/倒计时」投影给 memo impl。
// 这些断言覆盖拆分最容易引入的消费者可见缺陷:
//   1. 壳仍要求 view prop → 调用点(OverlaysLayer)不传 → 运行时崩溃;
//   2. 投影漏字段 → 已选武将卡/未选玩家列表/倒计时陈旧;
//   3. 把「已选玩家」按 index 查找代替下标访问 → 展示错人(规则 10)。
import { render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { describe, it, expect } from 'vitest';
import { CharSelectWaitingOverlay } from '@/components/CharSelectWaitingOverlay';
import { GameViewProvider, type GameViewCtxValue } from '@/components/GameViewCtx';
import * as styles from '@/components/gameViewStyles';
import type { GameView, PendingView } from '@engine/types';

const noopSend = () => {};

function makePlayer(
  index: number,
  name: string,
  over: Partial<GameView['players'][number]> = {},
): GameView['players'][number] {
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

function makeCtx(view: GameView, perspectiveIdx = 0): GameViewCtxValue {
  return {
    view,
    perspectiveIdx,
    perspectiveName: view.players[perspectiveIdx]?.name ?? 'P0',
    isSpectating: false,
    canOperate: true,
    currentPlayerName: 'P0',
    skillActions: [],
    send: noopSend,
  };
}

/** 当前视角连接的选将询问 pending(驱动倒计时)。 */
function charSelectPending(): PendingView {
  return {
    type: 'awaits',
    atom: { type: '选将询问', target: 0, candidates: [] },
    prompt: { type: 'confirm', title: '选将' },
    target: 0,
    deadline: Date.now() + 60_000,
    totalMs: 60_000,
  };
}

function renderWaiting(view: GameView, overlaySlot?: ReactNode, perspectiveIdx = 0) {
  return render(
    <GameViewProvider value={makeCtx(view, perspectiveIdx)}>
      <CharSelectWaitingOverlay overlaySlot={overlaySlot} />
    </GameViewProvider>,
  );
}

/** 场景 A 的视图:自己已选孙权,另一人未选。 */
function selectedView(): GameView {
  return makeView({
    players: [
      makePlayer(0, 'P0', { character: '孙权', skills: ['制衡', '救援'] }),
      makePlayer(1, 'P1'),
    ],
    pending: charSelectPending(),
  });
}

describe('CharSelectWaitingOverlay · 场景 A(自己已选,等别人)', () => {
  it('展示已选武将卡:名字、势力、体力点、技能与等待文案', () => {
    const { container } = renderWaiting(selectedView());
    expect(screen.getByText('你的选择')).toBeTruthy();
    expect(screen.getByText('孙权')).toBeTruthy();
    expect(screen.getByText('吴')).toBeTruthy();
    expect(screen.getByText('✅ 已选择武将,等待其他玩家选将...')).toBeTruthy();
    // 体力点数量 = 武将最大体力(孙权 4)
    const dots = [...container.querySelectorAll('span')].filter(
      (el) => el.className === styles.selectedCharHpDot,
    );
    expect(dots).toHaveLength(4);
    // 武将自身技能(默认技能已过滤)
    expect(screen.getByText('制衡')).toBeTruthy();
  });

  it('列出尚未选将的玩家名', () => {
    renderWaiting(selectedView());
    expect(screen.getByText('P1 正在选将')).toBeTruthy();
  });

  it('当前视角连接有选将 pending 时渲染倒计时', () => {
    renderWaiting(selectedView());
    expect(document.querySelector('[title^="剩余 "]')).not.toBeNull();
  });

  it('overlaySlot 渲染在遮罩内', () => {
    renderWaiting(selectedView(), <button type="button">切换视角</button>);
    expect(screen.getByRole('button', { name: '切换视角' })).toBeTruthy();
  });
});

describe('CharSelectWaitingOverlay · 场景 B(还没轮到自己)', () => {
  it('无已选武将:只显示等待提示与未选玩家名,不渲染倒计时', () => {
    renderWaiting(
      makeView({
        players: [makePlayer(0, 'P0'), makePlayer(1, 'P1', { character: '刘备' })],
        pending: null,
      }),
    );
    expect(screen.getByText('⏳ 等待其他玩家选将...')).toBeTruthy();
    expect(screen.queryByText('你的选择')).toBeNull();
    expect(screen.getByText('P0 正在选将')).toBeTruthy();
    expect(document.querySelector('[title^="剩余 "]')).toBeNull();
  });
});

describe('CharSelectWaitingOverlay · 投影不得陈旧', () => {
  it('换将/改名后重渲染,武将卡与玩家列表更新', () => {
    const { rerender } = renderWaiting(selectedView());
    expect(screen.getByText('孙权')).toBeTruthy();

    rerender(
      <GameViewProvider
        value={makeCtx(
          makeView({
            players: [
              makePlayer(0, 'P0', { character: '刘备', skills: ['仁德'] }),
              makePlayer(1, 'P1-改名'),
            ],
            pending: charSelectPending(),
          }),
        )}
      >
        <CharSelectWaitingOverlay />
      </GameViewProvider>,
    );
    expect(screen.getByText('刘备')).toBeTruthy();
    expect(screen.queryByText('孙权')).toBeNull();
    expect(screen.getByText('P1-改名 正在选将')).toBeTruthy();
    expect(screen.getByText('仁德')).toBeTruthy();
  });
});

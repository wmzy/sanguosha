// @vitest-environment jsdom
// OverlaysLayer(选将/身份遮罩层)壳/impl 拆分守门测试。
//
// 该层把三类遮罩拼在一起,每类的「开/关」都来自 context 投影:
//   · 身份揭示:view.players[view.viewer].identity
//   · 选将遮罩:isCharSelectPending + charSelect(target/candidates/pending)
//     + view.players[charSelect.target].identity === '主公'(isLord)
//   · 选将等待:charSelectInProgress
// 投影漏字段的后果是遮罩不出现/标题错(玩家卡在开局),因此逐条断言。
import { render, screen } from '@testing-library/react';
import { afterEach, describe, it, expect } from 'vitest';
import { OverlaysLayer, type OverlaysLayerProps } from '@/components/OverlaysLayer';
import { GameViewProvider, type GameViewCtxValue } from '@/components/GameViewCtx';
import type { GameView, PendingView } from '@engine/types';

const noop = () => {};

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
    phase: '准备',
    turn: { round: 1, phase: '准备', vars: {} },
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

function makeCtx(view: GameView, perspectiveIdx = 0): GameViewCtxValue {
  return {
    view,
    perspectiveIdx,
    perspectiveName: view.players[perspectiveIdx]?.name ?? 'P0',
    isSpectating: false,
    canOperate: true,
    currentPlayerName: 'P0',
    skillActions: [],
    send: noop,
  };
}

function charSelectPending(): PendingView {
  return {
    type: 'awaits',
    atom: { type: '选将询问', target: 1, candidates: [{ name: '孙权', skills: ['制衡'] }] },
    prompt: { type: 'confirm', title: '选将' },
    target: 1,
    deadline: Date.now() + 60_000,
    totalMs: 60_000,
  };
}

function baseProps(over: Partial<OverlaysLayerProps> = {}): OverlaysLayerProps {
  return {
    isCharSelectPending: false,
    charSelect: null,
    charSelectInProgress: false,
    showIdentityReveal: false,
    onIdentityConfirm: noop,
    onAction: noop,
    ...over,
  };
}

function renderLayer(view: GameView, props: OverlaysLayerProps, perspectiveIdx = 0) {
  return render(
    <GameViewProvider value={makeCtx(view, perspectiveIdx)}>
      <OverlaysLayer {...props} />
    </GameViewProvider>,
  );
}

afterEach(() => {
  document.body.innerHTML = '';
});

describe('OverlaysLayer · 身份揭示遮罩', () => {
  it('按 view.players[view.viewer].identity 渲染身份牌', () => {
    renderLayer(
      makeView({
        viewer: 0,
        players: [makePlayer(0, 'P0', { identity: '主公' }), makePlayer(1, 'P1')],
      }),
      baseProps({ showIdentityReveal: true }),
    );
    expect(screen.getByText('你的身份')).toBeTruthy();
    expect(screen.getByText('主公')).toBeTruthy();
  });

  it('viewer 没有身份时不渲染身份牌', () => {
    renderLayer(makeView(), baseProps({ showIdentityReveal: true }));
    expect(screen.queryByText('你的身份')).toBeNull();
  });
});

describe('OverlaysLayer · 选将遮罩', () => {
  it('目标座次是主公时标题为主公选将', () => {
    renderLayer(
      makeView({ players: [makePlayer(0, 'P0'), makePlayer(1, 'P1', { identity: '主公' })] }),
      baseProps({ isCharSelectPending: true, charSelect: { candidates: [{ name: '孙权', skills: ['制衡'] }], target: 1, pending: charSelectPending() } }),
      /* perspectiveIdx */ 1,
    );
    expect(screen.getByText('主公选将')).toBeTruthy();
    expect(screen.getByText('主公已亮明身份')).toBeTruthy();
  });

  it('目标座次非主公时标题为座次文案(投影 isLord 变化必须重渲染)', () => {
    const { rerender } = renderLayer(
      makeView({ players: [makePlayer(0, 'P0'), makePlayer(1, 'P1', { identity: '主公' })] }),
      baseProps({ isCharSelectPending: true, charSelect: { candidates: [{ name: '孙权', skills: ['制衡'] }], target: 1, pending: charSelectPending() } }),
    );
    expect(screen.getByText('主公选将')).toBeTruthy();

    rerender(
      <GameViewProvider
        value={makeCtx(
          makeView({ players: [makePlayer(0, 'P0'), makePlayer(1, 'P1', { identity: '忠臣' })] }),
        )}
      >
        <OverlaysLayer
          {...baseProps({
            isCharSelectPending: true,
            charSelect: { candidates: [{ name: '孙权', skills: ['制衡'] }], target: 1, pending: charSelectPending() },
          })}
        />
      </GameViewProvider>,
    );
    expect(screen.getByText('P1 选将中')).toBeTruthy();
    expect(screen.queryByText('主公选将')).toBeNull();
  });
});

describe('OverlaysLayer · 选将等待遮罩', () => {
  it('charSelectInProgress 且无自身 pending 时渲染等待遮罩', () => {
    renderLayer(makeView(), baseProps({ charSelectInProgress: true }));
    expect(screen.getByText('⏳ 等待其他玩家选将...')).toBeTruthy();
  });

  it('无选将进行时不渲染任何遮罩', () => {
    renderLayer(makeView(), baseProps());
    expect(screen.queryByText('⏳ 等待其他玩家选将...')).toBeNull();
    expect(screen.queryByText('你的身份')).toBeNull();
  });
});

describe('OverlaysLayer · readOnly(回放)', () => {
  it('readOnly 时不渲染任何阻塞遮罩', () => {
    const { container } = renderLayer(
      makeView({ players: [makePlayer(0, 'P0', { identity: '主公' }), makePlayer(1, 'P1')] }),
      baseProps({ showIdentityReveal: true, charSelectInProgress: true, readOnly: true }),
    );
    expect(container.innerHTML).toBe('');
  });
});

// @vitest-environment jsdom
// CenterActionBar(底部中央动作条)壳/impl 拆分守门测试。
//
// 该组件把 40 个 play 字段 + 10 个 props 摊平成一组按钮,渲染分支极多
// (回应 / 转化 / 出牌 / 替代动作 / 弃牌 / distribute / 目标提示)。
// memo 化的风险有两类:
//   1) 投影漏字段 → 按钮该出现时不出现 / 该消失时还在(玩家点不动或点错);
//   2) 投影陈旧 → 按钮状态(如「打出」是否可用)停留在旧值。
// 因此逐分支断言 DOM,并用 rerender 验证「状态变化必须反映到 DOM」。
import { render, screen } from '@testing-library/react';
import { afterEach, describe, it, expect } from 'vitest';
import type { ComponentProps } from 'react';
import { CenterActionBar } from '@/components/CenterActionBar';
import { GameViewProvider, type GameViewCtxValue } from '@/components/GameViewCtx';
import type { GameView, PendingView } from '@engine/types';
import type { PlayInteractionResult } from '@/hooks/usePlayInteraction';
import type { SkillActionDef } from '@/skillActionRegistry';

const noop = () => {};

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

function makeCtx(canOperate: boolean): GameViewCtxValue {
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

function makePlay(over: Partial<PlayInteractionResult> = {}): PlayInteractionResult {
  const base: PlayInteractionResult = {
    selectedCardId: null,
    selectedTarget: null,
    selectedKillTarget: null,
    selectedMultiTargets: [],
    selectedForDiscard: [],
    transformMode: null,
    transformWrapperName: null,
    distributeMode: null,
    activeDistribute: null,
    isDistributeActive: false,
    distSelected: new Set<string>(),
    distAllocations: [],
    distTargetName: null,
    distExternalCandidates: [],
    selectedCard: null,
    selectedUseAction: undefined,
    selectedTargetFilter: null,
    playRules: null,
    selectedActive: false,
    playButtonState: null,
    isRespondTransformContext: false,
    selectedRespondCardId: null,
    respondTargetName: null,
    respondTargets: [],
    respondCandidates: [],
    respondCard: undefined,
    respondNeedsTarget: false,
    respondTargetReady: false,
    altActions: [],
    handleCardClick: noop,
    handlePlayCard: noop,
    handleTargetClick: noop,
    handleSkillAction: noop,
    handleTransformPlay: noop,
    handleRespond: noop,
    handlePlayRespond: noop,
    handleEndTurn: noop,
    handleConfirmDiscard: noop,
    handleDiscardSelectAll: noop,
    handleDiscardInvert: noop,
    handleTransformSelectAll: noop,
    handleTransformInvert: noop,
    isTargetable: () => false,
    skillTargetMode: false,
    clearRespondSelection: noop,
    handleCardDoubleClick: noop,
    transformSubmit: null,
    distSubmit: null,
    handleDistToggle: noop,
    handleDistSelectAll: noop,
    handleDistInvert: noop,
    handleDistAllocate: noop,
    handleDistSubmit: noop,
    handleDistClear: noop,
    cancelTransform: noop,
    cancelSelection: noop,
    clearDiscard: noop,
    setDistributeMode: noop,
  };
  return { ...base, ...over };
}

type BarProps = ComponentProps<typeof CenterActionBar>;

function makeProps(
  playOver: Partial<PlayInteractionResult> = {},
  propsOver: Partial<BarProps> = {},
): BarProps {
  return {
    play: makePlay(playOver),
    pending: null,
    isRespondPending: false,
    respondCandidateCount: null,
    showCancelSelection: false,
    showEndTurn: false,
    isMyTurn: false,
    isDiscardPhase: false,
    isPerspectiveAwaiting: false,
    discardMin: 0,
    discardMax: 0,
    ...propsOver,
  };
}

function renderBar(props: BarProps, canOperate = true) {
  return render(
    <GameViewProvider value={makeCtx(canOperate)}>
      <CenterActionBar {...props} />
    </GameViewProvider>,
  );
}

function useCardAndTargetPending(): PendingView {
  return {
    type: 'awaits',
    atom: { type: '重洗' },
    prompt: {
      type: 'useCardAndTarget',
      title: '交出武器',
      cardFilter: { min: 1, max: 1 },
      targetFilter: { min: 1, max: 1 },
    },
    target: 0,
  };
}

function altAction(label: string): SkillActionDef {
  return {
    skillId: '铁索连环',
    ownerId: 0,
    actionType: '重铸',
    label,
    prompt: { type: 'confirm', title: label },
  };
}

afterEach(() => {
  document.body.innerHTML = '';
});

describe('CenterActionBar · 回应窗口', () => {
  it('渲染「不回应」与「打出」,未选牌时「打出」置灰', () => {
    renderBar(makeProps({}, { isRespondPending: true }));
    expect(screen.getByRole('button', { name: /不回应/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /打出/ }).hasAttribute('disabled')).toBe(true);
  });

  it('pending 为 useCardAndTarget 时「不回应」变为「交出武器」', () => {
    renderBar(makeProps({}, { isRespondPending: true, pending: useCardAndTargetPending() }));
    expect(screen.getByRole('button', { name: /交出武器/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /不回应/ })).toBeNull();
  });

  it('无可回应牌时只留一键跳过按钮', () => {
    renderBar(makeProps({}, { isRespondPending: true, respondCandidateCount: 0 }));
    expect(screen.getByRole('button', { name: /无牌可出/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^打出/ })).toBeNull();
  });

  it('useCardAndTarget 且无牌可出时文案为「没有武器可交 · 跳过」', () => {
    renderBar(
      makeProps(
        {},
        { isRespondPending: true, respondCandidateCount: 0, pending: useCardAndTargetPending() },
      ),
    );
    expect(screen.getByRole('button', { name: /没有武器可交/ })).toBeTruthy();
  });
});

describe('CenterActionBar · 出牌与替代动作', () => {
  it('选中牌且 playButtonState 不可打时「出牌」置灰', () => {
    renderBar(
      makePlayOver({
        selectedCardId: 'c-kill',
        selectedActive: true,
        playButtonState: { canPlay: false, targetLabel: '' },
      }),
    );
    expect(screen.getByRole('button', { name: /出牌/ }).hasAttribute('disabled')).toBe(true);
  });

  it('playButtonState 可打时「出牌」可点', () => {
    renderBar(
      makePlayOver({
        selectedCardId: 'c-kill',
        selectedActive: true,
        playButtonState: { canPlay: true, targetLabel: '' },
      }),
    );
    expect(screen.getByRole('button', { name: /出牌/ }).hasAttribute('disabled')).toBe(false);
  });

  it('altActions 渲染替代动作按钮', () => {
    renderBar(makePlayOver({ selectedCardId: 'c-kill', altActions: [altAction('重铸')] }));
    expect(screen.getByRole('button', { name: '重铸' })).toBeTruthy();
  });

  it('canOperate=false 时不渲染出牌按钮', () => {
    renderBar(
      makePlayOver({
        selectedCardId: 'c-kill',
        selectedActive: true,
        playButtonState: { canPlay: true, targetLabel: '' },
      }),
      false,
    );
    expect(screen.queryByRole('button', { name: /出牌/ })).toBeNull();
  });
});

describe('CenterActionBar · 弃牌/结束回合/distribute/转化', () => {
  it('弃牌窗口渲染「确认弃牌 (n/min)」', () => {
    renderBar(
      makeProps(
        { selectedForDiscard: ['c-1'] },
        { isDiscardPhase: true, isPerspectiveAwaiting: true, discardMin: 1, discardMax: 2 },
      ),
    );
    expect(screen.getByRole('button', { name: /确认弃牌 \(1\/1\)/ })).toBeTruthy();
  });

  it('showEndTurn 渲染「结束回合」', () => {
    renderBar(makeProps({}, { showEndTurn: true }));
    expect(screen.getByRole('button', { name: /结束回合/ })).toBeTruthy();
  });

  it('distribute select 模式渲染全选/反选/清空与确认', () => {
    renderBar(
      makePlayOver({
        isDistributeActive: true,
        activeDistribute: {
          skillId: '制衡',
          actionType: 'discard',
          prompt: { type: 'distribute', title: '制衡', mode: 'select', minTotal: 1, maxTotal: 3 },
          cardIds: ['c-1', 'c-2'],
          externalTargetSelection: false,
        },
        distSelected: new Set(['c-1']),
      }),
    );
    expect(screen.getByRole('button', { name: '全选' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '反选' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '清空' })).toBeTruthy();
    expect(screen.getByRole('button', { name: /确认\(1\)/ })).toBeTruthy();
  });

  it('多卡转化模式渲染全选/反选', () => {
    renderBar(
      makePlayOver({
        transformMode: {
          skillId: '乱击',
          actionType: 'transform',
          cardFilter: () => true,
          wrapperName: '万箭齐发',
          minCards: 2,
          maxCards: 2,
          selectedCardIds: ['c-1'],
        },
      }),
    );
    expect(screen.getByRole('button', { name: '全选' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '反选' })).toBeTruthy();
  });

  it('已选目标时渲染目标提示行', () => {
    renderBar(
      makeProps(
        {
          selectedCardId: 'c-kill',
          selectedTarget: 'P1',
          playRules: {
            needsTarget: true,
            hasSlots: false,
            slotCount: 0,
            selfTarget: false,
            multiTarget: false,
            targetFilter: null,
          },
        },
        { isMyTurn: true },
      ),
    );
    expect(screen.getByText(/已选择目标: P1/)).toBeTruthy();
  });
});

describe('CenterActionBar · 状态变化必须反映到 DOM(防陈旧)', () => {
  it('playButtonState.canPlay 变化后按钮可用性更新', () => {
    const { rerender } = renderBar(
      makePlayOver({
        selectedCardId: 'c-kill',
        selectedActive: true,
        playButtonState: { canPlay: false, targetLabel: '' },
      }),
    );
    expect(screen.getByRole('button', { name: /出牌/ }).hasAttribute('disabled')).toBe(true);

    rerender(
      <GameViewProvider value={makeCtx(true)}>
        <CenterActionBar
          {...makePlayOver({
            selectedCardId: 'c-kill',
            selectedActive: true,
            playButtonState: { canPlay: true, targetLabel: '' },
          })}
        />
      </GameViewProvider>,
    );
    expect(screen.getByRole('button', { name: /出牌/ }).hasAttribute('disabled')).toBe(false);
  });

  it('distSelected 变化后确认按钮计数更新', () => {
    const active = {
      skillId: '制衡',
      actionType: 'discard',
      prompt: { type: 'distribute' as const, title: '制衡', mode: 'select' as const, minTotal: 1, maxTotal: 3 },
      cardIds: ['c-1', 'c-2'],
      externalTargetSelection: false,
    };
    const { rerender } = renderBar(
      makePlayOver({ isDistributeActive: true, activeDistribute: active, distSelected: new Set(['c-1']) }),
    );
    expect(screen.getByRole('button', { name: /确认\(1\)/ })).toBeTruthy();

    rerender(
      <GameViewProvider value={makeCtx(true)}>
        <CenterActionBar
          {...makePlayOver({
            isDistributeActive: true,
            activeDistribute: active,
            distSelected: new Set(['c-1', 'c-2']),
          })}
        />
      </GameViewProvider>,
    );
    expect(screen.getByRole('button', { name: /确认\(2\)/ })).toBeTruthy();
  });

  it('canOperate 从 true 变 false 后出牌按钮消失', () => {
    const play = makePlayOver({
      selectedCardId: 'c-kill',
      selectedActive: true,
      playButtonState: { canPlay: true, targetLabel: '' },
    });
    const { rerender } = renderBar(play, true);
    expect(screen.getByRole('button', { name: /出牌/ })).toBeTruthy();

    rerender(
      <GameViewProvider value={makeCtx(false)}>
        <CenterActionBar {...play} />
      </GameViewProvider>,
    );
    expect(screen.queryByRole('button', { name: /出牌/ })).toBeNull();
  });
});

/** 便捷:只覆盖 play 字段的 props。 */
function makePlayOver(playOver: Partial<PlayInteractionResult>): BarProps {
  return makeProps(playOver);
}

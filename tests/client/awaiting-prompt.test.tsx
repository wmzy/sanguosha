// @vitest-environment jsdom
// AwaitingPrompt(等待回应区)壳/impl 拆分守门测试。
//
// 该组件覆盖 6 类 pending 分支(confirm/chooseOption/chooseSuit/choosePlayer/
// pickTargetCard/pickProcessingCard)+ useCard 类文案 + 无懈可击上下文提示。
// memo 化的风险:
//   1) 投影漏字段 → 某个分支按钮消失/文案错(玩家无法回应);
//   2) 投影陈旧 → 提示停在旧值(无懈可击提示指向旧目标);
//   3) 候选/座位名投影陈旧 → 候选按钮指向死座位。
// 因此断言「可观察的文本 + 按钮点击后的 send 参数」。
import { render, screen, fireEvent } from '@testing-library/react';
import { afterEach, describe, it, expect, vi, type Mock } from 'vitest';
import { AwaitingPrompt } from '@/components/AwaitingPrompt';
import { GameViewProvider, type GameViewCtxValue } from '@/components/GameViewCtx';
import type { ActionPrompt } from '@engine/types/prompt';
import type { Atom, Card, GameState, GameView, PendingView, FrontendAPI } from '@engine/types';
import { buildView, registerSkillsFromState, validateClientMessage } from '../../src/engine/index';
import { getSkillModule } from '../../src/engine/skills/lifecycle';
import { resolvePendingRespond } from '../../src/gameview/pendingRespond';
import type { SkillActionDef } from '@/skillActionRegistry';
import { makePlayer as makeEnginePlayer, makeState } from '../engine-harness';
import '../../src/engine/atoms';

const noop = () => {};

/** send mock:显式标注参数类型,避免 vi.fn() 默认泛型与 ctx 字段签名不匹配。 */
type SendMock = Mock<(...args: unknown[]) => void>;
const makeSend = (): SendMock => vi.fn<(...args: unknown[]) => void>();

function makeCard(id: string, name: string): Card {
  return { id, name, suit: '♠', color: '黑', rank: '7', type: '基本牌' };
}

function makePlayer(index: number, name: string, alive = true): GameView['players'][number] {
  return {
    index,
    name,
    character: '',
    health: 4,
    maxHealth: 4,
    alive,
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
    cardMap: { 'c-9': makeCard('c-9', '借刀杀人') },
    pending: null,
    deadline: null,
    deadlineTotalMs: 0,
    log: [],
    settlementStack: [],
    zones: { deckCount: 10, discardPileCount: 3, processing: [] },
    ...over,
  };
}

function makeCtx(
  send: GameViewCtxValue['send'],
  canOperate = true,
  view = makeView(),
): GameViewCtxValue {
  return {
    view,
    perspectiveIdx: 0,
    perspectiveName: 'P0',
    isSpectating: false,
    canOperate,
    currentPlayerName: 'P0',
    skillActions: [],
    send,
  };
}

function makePending(prompt: ActionPrompt, atom: Record<string, unknown> = { type: '请求回应' }) {
  return {
    type: 'awaits',
    atom: atom as unknown as Atom,
    prompt,
    target: 0,
  } as PendingView;
}

type PromptProps = Parameters<typeof AwaitingPrompt>[0];

function renderPrompt(
  pending: PendingView,
  opts: {
    send?: SendMock;
    canOperate?: boolean;
    view?: GameView;
    over?: Partial<PromptProps>;
  } = {},
) {
  const send: SendMock = opts.send ?? makeSend();
  const ctx = makeCtx(send, opts.canOperate ?? true, opts.view ?? makeView());
  const props: PromptProps = {
    pending,
    broadcastSkipped: false,
    respondCandidateCount: null,
    pendingRespondInfo: null,
    processingPicks: null,
    autoSkipPrefs: undefined,
    onToggleAutoSkip: undefined,
    ...opts.over,
  };
  const utils = render(
    <GameViewProvider value={ctx}>
      <AwaitingPrompt {...props} />
    </GameViewProvider>,
  );
  return { ...utils, send };
}

afterEach(() => {
  document.body.innerHTML = '';
});

describe('AwaitingPrompt · 通用框架', () => {
  it('显示标题与 prompt 标题', () => {
    renderPrompt(makePending({ type: 'confirm', title: '是否发动八卦阵？' }));
    expect(screen.getByText(/需要回应 — P0/)).toBeTruthy();
    expect(screen.getByText(/是否发动八卦阵？/)).toBeTruthy();
  });

  it('broadcastSkipped 时显示已跳过提示', () => {
    renderPrompt(
      makePending({ type: 'confirm', title: 'x' }),
      { over: { broadcastSkipped: true } },
    );
    expect(screen.getByText('已跳过，等待其他玩家回应...')).toBeTruthy();
  });

  it('canOperate=false 时显示等待提示', () => {
    renderPrompt(makePending({ type: 'confirm', title: 'x' }), { canOperate: false });
    expect(screen.getByText('等待 P0 回应...')).toBeTruthy();
  });
});

describe('AwaitingPrompt · confirm 分支', () => {
  it('渲染发动/不发动按钮并回传 choice', () => {
    const { send } = renderPrompt(
      makePending({ type: 'confirm', title: 'x', confirmLabel: '发动', cancelLabel: '不发动' }),
      { over: { pendingRespondInfo: { skillId: '八卦阵' } } },
    );
    fireEvent.click(screen.getByText('发动'));
    expect(send).toHaveBeenCalledWith('八卦阵', 'respond', { choice: true });
    fireEvent.click(screen.getByText('不发动'));
    expect(send).toHaveBeenCalledWith('八卦阵', 'respond', { choice: false });
  });

  it('confirmDisabled 时发动按钮禁用', () => {
    renderPrompt(makePending({ type: 'confirm', title: 'x', confirmDisabled: true }));
    const btn = screen.getByText('确认').closest('button');
    expect(btn?.disabled).toBe(true);
  });
});

describe('AwaitingPrompt · chooseSuit 分支(反间)', () => {
  it('渲染四种花色按钮并回传 suit', () => {
    const { send } = renderPrompt(makePending({ type: 'chooseSuit', title: '猜一种花色' }));
    for (const suit of ['♠', '♥', '♣', '♦']) {
      expect(screen.getByText(suit)).toBeTruthy();
    }
    fireEvent.click(screen.getByText('♥'));
    expect(send).toHaveBeenCalledWith('系统规则', 'respond', { suit: '♥' });
  });
});

describe('AwaitingPrompt · choosePlayer 分支', () => {
  it('渲染存活候选座位名并回传 target/targets', () => {
    const { send } = renderPrompt(
      makePending({ type: 'choosePlayer', title: '选择一个目标', min: 1, max: 1 }),
      { over: { pendingRespondInfo: { skillId: '流离' } } },
    );
    expect(screen.getByText('P0')).toBeTruthy();
    expect(screen.getByText('P1')).toBeTruthy();
    fireEvent.click(screen.getByText('P1'));
    expect(send).toHaveBeenCalledWith('流离', 'respond', { target: 1, targets: [1] });
  });

  it('多选时确认按钮显示计数并在满足下限后可用', () => {
    const { send } = renderPrompt(
      makePending({ type: 'choosePlayer', title: '选择目标', min: 2, max: 2 }),
    );
    const confirmBtn = screen.getByText('确认(0/2)').closest('button');
    expect(confirmBtn?.disabled).toBe(true);

    fireEvent.click(screen.getByText('P0'));
    expect(screen.getByText('确认(1/2)').closest('button')?.disabled).toBe(true);

    fireEvent.click(screen.getByText('P1'));
    fireEvent.click(screen.getByText('确认(2/2)'));
    expect(send).toHaveBeenCalledWith('系统规则', 'respond', { targets: [0, 1] });
  });

  it('min=0 时提供「不选择」按钮', () => {
    const { send } = renderPrompt(
      makePending({ type: 'choosePlayer', title: 'x', min: 0, max: 1 }),
    );
    fireEvent.click(screen.getByText('不选择'));
    expect(send).toHaveBeenCalledWith('系统规则', 'respond', { targets: [] });
  });
});

describe('AwaitingPrompt · pickTargetCard 分支(过河拆桥盲选)', () => {
  const prompt: ActionPrompt = {
    type: 'pickTargetCard',
    title: '选择一张牌',
    target: 1,
    mode: 'discard',
    equipment: [{ slot: '武器', cardId: 'c-5', cardName: '青龙偃月刀' }],
    judge: [],
    handCount: 2,
  };

  it('渲染装备区明牌与手牌盲选位次', () => {
    renderPrompt(makePending(prompt));
    expect(screen.getByText('装备区:')).toBeTruthy();
    expect(screen.getByText('武器:青龙偃月刀')).toBeTruthy();
    expect(screen.getByText('手牌（凭位置盲选）:')).toBeTruthy();
    expect(screen.getByText('1')).toBeTruthy();
    expect(screen.getByText('2')).toBeTruthy();
  });

  it('点击装备区按钮回传 zone/cardId', () => {
    const { send } = renderPrompt(makePending(prompt));
    fireEvent.click(screen.getByText('武器:青龙偃月刀'));
    expect(send).toHaveBeenCalledWith('系统规则', 'respond', {
      zone: 'equipment',
      cardId: 'c-5',
    });
  });
});

describe('AwaitingPrompt · pickProcessingCard 分支(五谷丰登)', () => {
  const prompt: ActionPrompt = {
    type: 'pickProcessingCard',
    title: '选择一张牌',
    cards: [{ cardId: 'c-1', cardName: '杀', suit: '♠', rank: '7' }],
  };

  it('渲染候选牌并回传 cardId', () => {
    const { send } = renderPrompt(makePending(prompt));
    fireEvent.click(screen.getByText(/杀 ♠7/));
    expect(send).toHaveBeenCalledWith('系统规则', 'respond', { cardId: 'c-1' });
  });

  it('已被选走的牌置灰并标注选牌者', () => {
    renderPrompt(makePending(prompt), {
      over: {
        processingPicks: {
          allCards: [{ cardId: 'c-1', cardName: '杀', suit: '♠', rank: '7' }],
          pickedBy: new Map([['c-1', 'P1']]),
        },
      },
    });
    expect(screen.getByText(/已被P1选走/)).toBeTruthy();
    expect(screen.getByText(/杀 ♠7/).closest('button')?.disabled).toBe(true);
  });
});

describe('AwaitingPrompt · chooseOption 分支(化身)', () => {
  it('渲染选项并回传 option', () => {
    const { send } = renderPrompt(
      makePending({
        type: 'chooseOption',
        title: '选择技能',
        options: [{ value: 'a', label: '选项A' }],
      }),
    );
    fireEvent.click(screen.getByText('选项A'));
    expect(send).toHaveBeenCalledWith('系统规则', 'respond', { option: 'a' });
  });

  it('带 characterCards 时渲染武将牌技能列表', () => {
    renderPrompt(
      makePending({
        type: 'chooseOption',
        title: '选择武将',
        options: [{ value: '孙权', label: '孙权' }],
        characterCards: { 孙权: { faction: '吴', skills: ['制衡', '救援'] } },
      }),
    );
    expect(screen.getByText('孙权')).toBeTruthy();
    expect(screen.getByText(/制衡 · 救援/)).toBeTruthy();
  });
});

describe('AwaitingPrompt · useCard 类文案', () => {
  it('普通回应显示可选张数与「不回应」提示', () => {
    renderPrompt(
      makePending({ type: 'useCard', title: 'x', cardFilter: { min: 1, max: 1 } }),
      { over: { respondCandidateCount: 2 } },
    );
    expect(screen.getByText(/选择高亮的牌（共 2 张可选），再点「打出」确认，或点「不回应」跳过/)).toBeTruthy();
  });

  it('需要目标的回应提示先选目标', () => {
    renderPrompt(
      makePending({
        type: 'useCardAndTarget',
        title: 'x',
        cardFilter: { min: 1, max: 1 },
        targetFilter: { min: 1, max: 1 },
      }),
      { over: { respondCandidateCount: 1 } },
    );
    expect(screen.getByText(/再选目标，点「打出」确认/)).toBeTruthy();
  });

  it('无可出牌时提示走「不回应」', () => {
    renderPrompt(
      makePending({ type: 'useCard', title: 'x', cardFilter: { min: 1, max: 1 } }),
      { over: { respondCandidateCount: 0 } },
    );
    expect(screen.getByText('当前没有可出的牌回应，点「不回应」跳过')).toBeTruthy();
  });
});

describe('AwaitingPrompt · 无懈可击上下文提示', () => {
  it('显示「抵消 对 P1 的 借刀杀人」', () => {
    const view = makeView({
      zones: { deckCount: 10, discardPileCount: 3, processing: ['c-9'] },
    });
    renderPrompt(
      makePending(
        { type: 'confirm', title: '是否打出无懈可击？' },
        { type: '请求回应', requestType: '无懈可击', cancelTarget: 1 },
      ),
      { view },
    );
    expect(screen.getByText(/抵消 对 P1 的 借刀杀人/)).toBeTruthy();
  });

  it('目标改名后提示随之更新(防投影陈旧)', () => {
    const view = makeView({
      zones: { deckCount: 10, discardPileCount: 3, processing: ['c-9'] },
    });
    const { rerender } = renderPrompt(
      makePending(
        { type: 'confirm', title: '是否打出无懈可击？' },
        { type: '请求回应', requestType: '无懈可击', cancelTarget: 1 },
      ),
      { view },
    );
    expect(screen.getByText(/抵消 对 P1 的 借刀杀人/)).toBeTruthy();

    const renamed = makeView({
      zones: { deckCount: 10, discardPileCount: 3, processing: ['c-9'] },
    });
    renamed.players[1] = makePlayer(1, '一号机');
    rerender(
      <GameViewProvider value={makeCtx(makeSend(), true, renamed)}>
        <AwaitingPrompt
          pending={makePending(
            { type: 'confirm', title: '是否打出无懈可击？' },
            { type: '请求回应', requestType: '无懈可击', cancelTarget: 1 },
          )}
          broadcastSkipped={false}
          respondCandidateCount={null}
          pendingRespondInfo={null}
        />
      </GameViewProvider>,
    );
    expect(screen.getByText(/抵消 对 一号机 的 借刀杀人/)).toBeTruthy();
  });
});

describe('AwaitingPrompt · 自动跳过开关', () => {
  it('已开启的 requestType 显示为勾选', () => {
    const { container } = renderPrompt(
      makePending(
        { type: 'confirm', title: 'x' },
        { type: '请求回应', requestType: '无懈可击' },
      ),
      {
        over: {
          autoSkipPrefs: { optInSkip: { 无懈可击: true } },
          onToggleAutoSkip: noop,
        },
      },
    );
    const checkbox = container.querySelector('input[type="checkbox"]') as HTMLInputElement;
    expect(checkbox.checked).toBe(true);
  });

  it('点击开关回调带上 requestType', () => {
    const onToggle = vi.fn();
    renderPrompt(
      makePending(
        { type: 'confirm', title: 'x' },
        { type: '请求回应', requestType: '无懈可击' },
      ),
      { over: { onToggleAutoSkip: onToggle } },
    );
    fireEvent.click(screen.getByText('以后自动跳过此类询问'));
    expect(onToggle).toHaveBeenCalledWith('无懈可击');
  });
});

// 求桃无牌型救援(界醇醪 移醇当酒):
//   界醇醪 的 respond 动作 respondFor='桃/求桃' 但无 cardFilter(不选牌,发空 params),
//   此前等待回应区只渲染「选牌回应」提示 → 持有醇的玩家在浏览器里无法救援。
//   现在:壳按 activeWhen(读 view 的 marks 判醇数是否够 X)投影出按钮,点击发
//   send('界醇醪','respond',{}),且该消息必须被真实引擎 validateClientMessage 接受。
describe('AwaitingPrompt · 求桃无牌型救援(界醇醪 移醇当酒)', () => {
  /** 收集 界醇醪 真实 onMount 声明的浏览器 action(与 app 同源,不写全局 registry)。 */
  async function collectChunActions(seat: number): Promise<SkillActionDef[]> {
    const out: SkillActionDef[] = [];
    const mod = await getSkillModule('界醇醪');
    if (!mod?.onMount) return out;
    const api: FrontendAPI = {
      viewer: seat,
      onEvent: () => () => {},
      playEffect: () => {},
      defineAction(actionType, opts, override) {
        out.push({
          skillId: override ?? '界醇醪',
          ownerId: seat,
          actionType,
          label: opts.label,
          style: opts.style,
          prompt: opts.prompt,
          transform: opts.transform,
          activeWhen: opts.activeWhen,
          respondFor: opts.respondFor,
        });
      },
    };
    mod.onMount(mod.createSkill('界醇醪', seat), api);
    return out;
  }

  /** 濒死求桃场景:座次 0 持界醇醪与 chunCount 枚"醇",座次 1 濒死。
   *  注入与 flows/death.ts 同形的求桃 pending 后构建该座次视图 + resolvePendingRespond。 */
  async function buildRescuePending(chunCount: number) {
    const state: GameState = makeState({
      players: [
        makeEnginePlayer({ index: 0, name: 'P0', hand: [], skills: ['界醇醪'] }),
        makeEnginePlayer({ index: 1, name: 'P1', hand: [], skills: [], health: 0 }),
      ],
      currentPlayerIndex: 0,
      phase: '出牌',
    });
    state.players[0].marks = Array.from({ length: chunCount }, (_, i) => ({
      id: `醇醪/醇:sc${i}`,
      scope: 0,
      payload: { cardId: `sc${i}` },
    }));
    await registerSkillsFromState(state);
    const prompt = {
      type: 'useCard' as const,
      title: 'P1 濒死,使用桃/酒救援',
      cardFilter: {
        filter: (c: Card) => c.name === '桃' || c.name === '酒',
        min: 1,
        max: 1,
      },
    };
    // 注入等待型 请求回应 pending(带 resolvedTimeoutMs,buildView 不读 definition)
    state.pendingSlots.set(0, {
      atom: { type: '请求回应', requestType: '桃/求桃', target: 0, prompt } as never,
      definition: undefined as never,
      startTime: 0,
      deadline: 60_000,
      resolvedTimeoutMs: 60_000,
      createdSeq: 0,
      resolve: () => {},
      isBlocking: true,
      isTimeout: false,
      isPaused: false,
      pause: () => {},
    });
    const view = buildView(state, 0);
    const skillActions = await collectChunActions(0);
    const info = resolvePendingRespond(view.pending, skillActions);
    return { state, view, info };
  }

  it('醇数足够:显示「醇醪」救援按钮,点击发出的 respond 消息被引擎 validate 接受', async () => {
    const { state, view, info } = await buildRescuePending(1);
    expect(info?.cardlessRescueActions?.map((a) => a.skillId)).toEqual(['界醇醪']);

    const send = makeSend();
    renderPrompt(view.pending!, {
      view,
      send,
      over: { pendingRespondInfo: info, respondCandidateCount: 0 },
    });
    const button = screen.getByRole('button', { name: '醇醪' });
    fireEvent.click(button);
    expect(send).toHaveBeenCalledTimes(1);
    const [skillId, actionType, params] = send.mock.calls[0] as [
      string,
      string,
      Record<string, unknown>,
    ];
    expect([skillId, actionType]).toEqual(['界醇醪', 'respond']);
    expect(params).toEqual({});
    // 浏览器构造的消息原样过引擎 validate(动作契约)
    expect(
      validateClientMessage(state, {
        skillId,
        actionType,
        ownerId: 0,
        params: params as never,
        baseSeq: state.seq,
      }),
    ).toBeNull();
  });

  it('醇数不足:不显示救援按钮(activeWhen 与 validate 同源)', async () => {
    const { state, view, info } = await buildRescuePending(0);
    // 动作仍在列表里(respondFor 匹配),但是否显示由 activeWhen 决定
    expect(info?.cardlessRescueActions?.map((a) => a.skillId)).toEqual(['界醇醪']);

    renderPrompt(view.pending!, {
      view,
      over: { pendingRespondInfo: info, respondCandidateCount: 0 },
    });
    expect(screen.queryByRole('button', { name: '醇醪' })).toBeNull();
    expect(screen.getByText('当前没有可出的牌回应，点「不回应」跳过')).toBeTruthy();
    // 同一状态下引擎也拒绝该消息(未放宽 validate)
    expect(
      validateClientMessage(state, {
        skillId: '界醇醪',
        actionType: 'respond',
        ownerId: 0,
        params: {},
        baseSeq: state.seq,
      })?.reason,
    ).toBe('醇数不足');
  });
});

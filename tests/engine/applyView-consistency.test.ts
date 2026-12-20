// tests/engine/applyView-consistency.test.ts
// 验证 apply 与 applyView 的一致性：apply 修改 GameState，applyView 修改 GameView。
// 如果两者不一致，前端（走事件流 applyView）看到的与引擎 state（测试断言的）不同。
// 这些 bug 之前测不出来，因为绝大多数测试断言 harness.state（绝对真实）而非 processedView。
import { describe, it, expect } from 'vitest';
import '../../src/engine/atoms';
import { viewReducer } from '../../src/engine/view/reducer';
import { getAtomDef } from '../../src/engine/core/atom';
import { projectVisiblePending } from '../../src/engine/view/pending';
import { applyAtom } from '../../src/engine/core/apply';
import { waitForStable } from '../engine-harness';
import { buildView } from '../../src/engine/view/buildView';
import { diffViewConsistency } from '../../src/engine/view/consistency';
import { eventsForViewer } from '../../src/engine/view/events-for-viewer';
import { create } from '../../src/engine/core/create';
import { createGameState, PRE_SELECT_HEALTH } from '../../src/engine/types';
import type { GameView, ViewEvent, Card, GameState, PlayerState } from '../../src/engine/types';

/** 构造一个最小化 mock GameView 用于直接调用 applyView */
function mockView(overrides: Partial<GameView> = {}): GameView {
  return {
    viewer: 0,
    currentPlayerIndex: 0,
    phase: '出牌',
    turn: { round: 1, phase: '出牌', vars: {} },
    players: [
      {
        index: 0,
        name: 'P1',
        character: '',
        health: 4,
        maxHealth: 4,
        alive: true,
        equipment: {},
        skills: [],
        handCount: 0,
        marks: [],
      },
      {
        index: 1,
        name: 'P2',
        character: '',
        health: 4,
        maxHealth: 4,
        alive: true,
        equipment: {},
        skills: [],
        handCount: 0,
        marks: [],
      },
    ],
    cardMap: {},
    pending: null,
    deadline: null,
    deadlineTotalMs: 0,
    log: [],
    zones: { deckCount: 10, discardPileCount: 0, processing: [] },
    settlementStack: [],
    ...overrides,
  };
}

describe('applyView 一致性 bug', () => {
  describe('弃置 atom: equipment 未清除', () => {
    it('apply 清 equipment, applyView 也清 equipment + handCount 按 zone 精确扣减', () => {
      const def = getAtomDef('弃置');
      const view = mockView({
        players: [
          {
            index: 0,
            name: 'P1',
            character: '',
            health: 4,
            maxHealth: 4,
            alive: true,
            equipment: { 武器: 'w1' },
            skills: [],
            handCount: 1,
            hand: [{ id: 'h1', name: '杀', suit: '♠', color: '黑', rank: '1', type: '基本牌' }],
            marks: [],
          },
          {
            index: 1,
            name: 'P2',
            character: '',
            health: 4,
            maxHealth: 4,
            alive: true,
            equipment: {},
            skills: [],
            handCount: 0,
            marks: [],
          },
        ],
      });

      // 弃置 w1 (装备) 和 h1 (手牌)。zones 字段由 toViewEvents 生成(apply 前 state 快照),
      // 标记每张牌所在区域,applyView 据此精确扣减(判定区牌不计 handCount)。
      def.applyView!(view, {
        type: '弃置',
        player: 0,
        cardIds: ['w1', 'h1'],
        zones: { w1: 'equipment', h1: 'hand' },
      });

      expect(view.players[0].handCount).toBe(0);
      expect(view.players[0].hand).toEqual([]);
      expect(view.players[0].equipment['武器']).toBeUndefined();
    });
  });

  describe('获得 atom: from 玩家视图不同步', () => {
    it('apply 从 from 移除手牌/装备, applyView 不处理 from 的 handCount/equipment', () => {
      const def = getAtomDef('获得');
      const view = mockView({
        players: [
          {
            index: 0,
            name: 'P1',
            character: '',
            health: 4,
            maxHealth: 4,
            alive: true,
            equipment: {},
            skills: [],
            handCount: 0,
            marks: [],
          },
          {
            index: 1,
            name: 'P2',
            character: '',
            health: 4,
            maxHealth: 4,
            alive: true,
            equipment: {},
            skills: [],
            handCount: 1,
            hand: [{ id: 'c2', name: '杀', suit: '♥', color: '红', rank: '3', type: '基本牌' }],
            marks: [],
          },
        ],
        cardMap: {
          c2: { id: 'c2', name: '杀', suit: '♥', color: '红', rank: '3', type: '基本牌' },
        },
      });

      // P0 从 P1 获得 c2
      def.applyView!(view, { type: '获得', player: 0, cardId: 'c2', from: 1 });

      expect(view.players[0].handCount).toBe(1); // ✅ 获得者 +1
      expect(view.players[1].handCount).toBe(0); // ❌ BUG: from 玩家仍为 1,未 -1
    });
  });

  describe('判定 atom: 判定牌去向由后续 atom 投影', () => {
    it('apply 从 deck 末尾(=牌堆顶)pop 到 processing, applyView 减 deckCount', () => {
      const def = getAtomDef('判定');
      const view = mockView();

      const before = view.zones!.deckCount;
      def.applyView!(view, {} as any);

      // 牌从 deck 末尾(=顶)翻出到处理区 → deckCount -1。
      // 判定牌的最终去向(入弃牌堆/被技能收走)由后续 atom(移动牌/收取判定牌)投影,
      // applyView 不预支。
      expect(view.zones!.deckCount).toBe(before - 1);
    });

    it('applyView 与 apply 对称: deckCount-1 + 判定牌进处理区,不预支 discardPileCount', () => {
      const def = getAtomDef('判定');
      const view = mockView();

      def.applyView!(view, {
        type: '判定',
        player: 0,
        judgeType: '乐不思蜀',
        cardId: 'j1',
        card: { name: '杀', suit: '♠', color: '黑', rank: '7' },
      });

      // 判定牌此刻在处理区(尚未决定去向):牌堆 -1、处理区 +1、弃牌堆不动。
      // 预支 discardPileCount+1 会在判定牌被 天妒/屯田/双雄/落英 收走时虚高 1。
      expect(view.zones!.deckCount).toBe(9);
      expect(view.zones!.processing).toEqual(['j1']);
      expect(view.zones!.discardPileCount).toBe(0);
    });

    it('牌堆为空(apply 早退未翻牌): 只减 deckCount,不产生处理区牌', () => {
      const def = getAtomDef('判定');
      const view = mockView({ zones: { deckCount: 0, discardPileCount: 0, processing: [] } });

      def.applyView!(view, { type: '判定', player: 0, judgeType: '乐不思蜀' });

      expect(view.zones!.deckCount).toBe(0);
      expect(view.zones!.processing).toEqual([]);
    });
  });

  describe('收取判定牌 atom: 与 apply 对称地移出处理区', () => {
    it('apply 把判定牌移出帧牌区, applyView 同步移除 processing/帧', () => {
      const def = getAtomDef('收取判定牌');
      const view = mockView({
        zones: { deckCount: 100, discardPileCount: 0, processing: ['j1'] },
        settlementStack: [{ skillId: '屯田', from: 0, params: {}, cards: ['j1'], cancelled: false }],
      });

      def.applyView!(view, { type: '收取判定牌', player: 0, cardId: 'j1' });

      // 收走后:处理区(processing + 帧牌区)都不再有这张牌,弃牌堆不变(牌被移出游戏)
      expect(view.zones!.processing).toEqual([]);
      expect(view.settlementStack[0].cards).toEqual([]);
      expect(view.zones!.discardPileCount).toBe(0);
    });
  });

  describe('加标记 atom: applyView 已定义', () => {
    it('apply 加 mark, applyView 同步更新前端 marks', () => {
      const def = getAtomDef('加标记');
      expect(def.applyView).toBeDefined();
    });
  });

  describe('去标记 atom: applyView 已定义', () => {
    it('apply 移除 mark, applyView 同步更新前端 marks', () => {
      const def = getAtomDef('去标记');
      expect(def.applyView).toBeDefined();
    });
  });

  describe('清过期标记 atom: applyView 已定义', () => {
    it('apply 清 duration===turn marks, applyView 同步更新前端 marks', () => {
      const def = getAtomDef('清过期标记');
      expect(def.applyView).toBeDefined();
    });
  });

  describe('系统处理牌 atom: discardPileCount 一致性', () => {
    it('apply 把手牌+装备进弃牌堆, applyView 同步增加 discardPileCount', () => {
      const def = getAtomDef('系统处理牌');
      const view = mockView({
        players: [
          {
            index: 0,
            name: 'P1',
            character: '',
            health: 0,
            maxHealth: 4,
            alive: true,
            equipment: { 武器: 'e1' },
            skills: [],
            handCount: 2,
            hand: [
              { id: 'h1', name: '杀', suit: '♠', color: '黑', rank: '1', type: '基本牌' },
              { id: 'h2', name: '闪', suit: '♥', color: '红', rank: '2', type: '基本牌' },
            ],
            marks: [],
          },
          {
            index: 1,
            name: 'P2',
            character: '',
            health: 4,
            maxHealth: 4,
            alive: true,
            equipment: {},
            skills: [],
            handCount: 0,
            marks: [],
          },
        ],
      });

      const before = view.zones!.discardPileCount;
      def.applyView!(view, { type: '系统处理牌', player: 0 });

      // apply: 2 手牌 + 1 装备 = 3 张进弃牌堆
      expect(view.zones!.discardPileCount).toBe(before + 3);
    });

    it('阵亡身份对所有视角揭示(亮身份牌 toViewEvents 携带 identity, applyView 揭示)', () => {
      const def = getAtomDef('亮身份牌');
      // mock state: P1 是反贼(真实身份)
      const mockState = {
        players: [{ identity: '主公' }, { identity: '反贼' }],
      } as any;
      // mock view: P1 对 viewer=0 隐藏身份
      const view = mockView({
        viewer: 0,
        players: [
          {
            index: 0,
            name: 'P0',
            character: '',
            health: 4,
            maxHealth: 4,
            alive: true,
            equipment: {},
            skills: [],
            handCount: 0,
            marks: [],
            identity: '主公',
            identityHidden: false,
          },
          {
            index: 1,
            name: 'P1',
            character: '',
            health: 0,
            maxHealth: 4,
            alive: true,
            equipment: {},
            skills: [],
            handCount: 0,
            marks: [],
            identity: undefined,
            identityHidden: true,
          },
        ],
      });

      // toViewEvents 应携带阵亡者身份(死亡即公开)
      const split = def.toViewEvents(mockState, { type: '亮身份牌', player: 1 });
      expect((split.othersView as any).identity).toBe('反贼');

      // applyView 揭示身份:前端走事件流时能看到阵亡者的真实身份
      def.applyView!(view, split.othersView!);
      expect(view.players[1].identity).toBe('反贼');
      expect(view.players[1].identityHidden).toBe(false);
    });
  });

  describe('获得/给予 atom: 信息分级泄露', () => {
    it('获得 toViewEvents 手牌→手牌: othersView 不携带 cardId（第三方不知道顺手牵羊拿了哪张手牌）', () => {
      const def = getAtomDef('获得');
      const split = def.toViewEvents(
        {
          players: [
            {
              index: 0,
              name: 'P0',
              character: '',
              health: 4,
              maxHealth: 4,
              alive: true,
              hand: [],
              equipment: {},
              skills: [],
              vars: {},
              marks: [],
              pendingTricks: [],
              tags: [],
              judgeZone: [],
            },
            {
              index: 1,
              name: 'P1',
              character: '',
              health: 4,
              maxHealth: 4,
              alive: true,
              hand: ['c2'],
              equipment: {},
              skills: [],
              vars: {},
              marks: [],
              pendingTricks: [],
              tags: [],
              judgeZone: [],
            },
          ],
          cardMap: {
            c2: { id: 'c2', name: '杀', suit: '♥', color: '红', rank: '3', type: '基本牌' },
          },
          zones: { deck: [], discardPile: [], processing: [] },
        } as any,
        { type: '获得', player: 0, cardId: 'c2', from: 1 },
      );
      // othersView 不应携带 cardId（第三方不应知道获得了哪张手牌）
      expect((split?.othersView as any)?.cardId).toBeUndefined();
    });

    it('获得 toViewEvents 装备→手牌: othersView 携带 cardId（装备为公开信息，需 cardId 才能同步第三方视角装备槽清空）', () => {
      const def = getAtomDef('获得');
      const split = def.toViewEvents(
        {
          players: [
            {
              index: 0,
              name: 'P0',
              character: '',
              health: 4,
              maxHealth: 4,
              alive: true,
              hand: [],
              equipment: {},
              skills: [],
              vars: {},
              marks: [],
              pendingTricks: [],
              tags: [],
              judgeZone: [],
            },
            {
              index: 1,
              name: 'P1',
              character: '',
              health: 4,
              maxHealth: 4,
              alive: true,
              hand: [],
              equipment: { 防具: 'c2' },
              skills: [],
              vars: {},
              marks: [],
              pendingTricks: [],
              tags: [],
              judgeZone: [],
            },
          ],
          cardMap: {
            c2: { id: 'c2', name: '仁王盾', suit: '♣', color: '黑', rank: '2', type: '装备牌', subtype: '防具' },
          },
          zones: { deck: [], discardPile: [], processing: [] },
        } as any,
        { type: '获得', player: 0, cardId: 'c2', from: 1 },
      );
      // 装备牌为公开信息：othersView 须带 cardId 以便第三方 applyView 能正确清空装备槽
      // 否则第三方视角装备槽残留，与权威 buildView 不一致（界利驭紫 ben 测试发现）
      expect((split?.othersView as any)?.cardId).toBe('c2');
      expect((split?.othersView as any)?.fromZone).toBe('equipment');
    });
  });

  // ── 重复牌打出/弃牌导致 hand.length 与 handCount 脱节 ──
  // 标准牌堆中同名同花色同点数的牌有多张(如 杀♠7 有 4 张)。
  // 移动牌.applyView 的「打出」「弃牌」分支按 name+suit+rank 过滤移除手牌,
  // 会一次性移除所有重复牌,但 handCount 只 -1 → 前端手牌区(hand.length)
  // 与武将卡片手牌数(handCount)不一致。这就是「玩一会后手牌数对不上」的根因。
  describe('移动牌 atom: 重复牌打出导致 hand 与 handCount 脱节', () => {
    // 两张完全相同的杀(id 不同,但 name/suit/rank 相同)
    const dupCards: Card[] = [
      { id: 's1', name: '杀', suit: '♠', color: '黑', rank: '7', type: '基本牌' },
      { id: 's2', name: '杀', suit: '♠', color: '黑', rank: '7', type: '基本牌' },
    ];

    it('打出分支: 打出 1 张重复杀, hand 应只移除 1 张, handCount 只 -1', () => {
      const def = getAtomDef('移动牌');
      const view = mockView({
        players: [
          {
            index: 0,
            name: 'P1',
            character: '',
            health: 4,
            maxHealth: 4,
            alive: true,
            equipment: {},
            skills: [],
            handCount: 2,
            hand: [...dupCards],
            marks: [],
          },
          {
            index: 1,
            name: 'P2',
            character: '',
            health: 4,
            maxHealth: 4,
            alive: true,
            equipment: {},
            skills: [],
            handCount: 0,
            marks: [],
          },
        ],
        cardMap: { s1: dupCards[0], s2: dupCards[1] },
      });

      // 打出 s1: 手牌→处理区。toViewEvents 生成 { type: '打出', player: 0, card: {name,suit, color: suitColor(suit),rank}, cardId: 's1' }
      def.applyView!(view, {
        type: '打出',
        player: 0,
        cardId: 's1',
        card: { name: '杀', suit: '♠', color: '黑', rank: '7' },
      });

      // ❌ BUG: filter 按 name/suit/rank 匹配,s2 也会被移除 → hand 变空但 handCount=1
      expect(view.players[0].handCount).toBe(1); // handCount 只 -1 ✓
      expect(view.players[0].hand?.length).toBe(1); // hand 应剩 1 张(s2)
      // 残留的牌必须是 s2(没被打出的那张),不能是 s1
      expect(view.players[0].hand?.[0]?.id).toBe('s2');
    });

    it('弃牌分支: 弃 1 张重复杀, hand 应只移除 1 张, handCount 只 -1', () => {
      const def = getAtomDef('移动牌');
      const view = mockView({
        players: [
          {
            index: 0,
            name: 'P1',
            character: '',
            health: 4,
            maxHealth: 4,
            alive: true,
            equipment: {},
            skills: [],
            handCount: 2,
            hand: [...dupCards],
            marks: [],
          },
          {
            index: 1,
            name: 'P2',
            character: '',
            health: 4,
            maxHealth: 4,
            alive: true,
            equipment: {},
            skills: [],
            handCount: 0,
            marks: [],
          },
        ],
        cardMap: { s1: dupCards[0], s2: dupCards[1] },
      });

      // 弃牌: 手牌→弃牌堆。toViewEvents 生成 { type: '弃牌', player: 0, card: {...}, cardId: 's1' }
      def.applyView!(view, {
        type: '弃牌',
        player: 0,
        cardId: 's1',
        card: { name: '杀', suit: '♠', color: '黑', rank: '7' },
      });

      expect(view.players[0].handCount).toBe(1);
      expect(view.players[0].hand?.length).toBe(1);
      expect(view.players[0].hand?.[0]?.id).toBe('s2');
    });
  });
});

// 源: tests/integration/view-reducer-fallback.test.ts — 归并于 2026-06-23
describe('展示型 ViewEvent 注册', () => {
  function makeView(): GameView {
    return {
      viewer: 0,
      currentPlayerIndex: 0,
      phase: '准备',
      turn: { round: 1, phase: '准备', vars: {} },
      players: [
        {
          index: 0,
          name: 'P1',
          character: '',
          faction: '群',
          health: 4,
          maxHealth: 4,
          alive: true,
          handCount: 0,
          equipment: {},
          skills: [],
          marks: [],
          identity: '主公',
        },
      ],
      zones: { deckCount: 0, discardCount: 0, processingCount: 0 },
      log: [],
      pending: null,
      deadline: null,
      deadlineTotalMs: 0,
    } as unknown as GameView;
  }

  it('等待选将 已注册,viewReducer 不抛错', () => {
    expect(() => getAtomDef('等待选将')).not.toThrow();
    const view = makeView();
    const event = {
      type: '等待选将',
      waitingFor: 0,
      effect: { duration: 200 },
    } as unknown as ViewEvent;
    expect(() => viewReducer(view, event)).not.toThrow();
    // view 不应被改变
    expect(view.phase).toBe('准备');
  });

  it('打出 已注册,viewReducer 不抛错', () => {
    expect(() => getAtomDef('打出')).not.toThrow();
    const view = makeView();
    const event = { type: '打出', player: 0, effect: { duration: 800 } } as unknown as ViewEvent;
    expect(() => viewReducer(view, event)).not.toThrow();
  });

  it('注册的实体 atom(分配武将) 正常 applyView', () => {
    const view = makeView();
    const event = {
      type: '分配武将',
      target: 0,
      character: '刘备',
      skills: ['仁德'],
      effect: { duration: 200 },
    } as unknown as ViewEvent;
    const next = viewReducer(view, event);
    expect(next.players[0].character).toBe('刘备');
    // 原 view 不被原地修改(COW 契约)
    expect(view.players[0].character).not.toBe('刘备');
  });
});

// ── pending 投影:deadline/totalMs 与后端真实超时口径一致,观察者不泄露 prompt ──
// pending 不再由 applyView 增量构造(那会让增量视图与 buildView 各写一套),
// 统一由 view/pending.ts 的 projectVisiblePending 从 pendingSlots 权威投影,
// 经 events(ServerMessage.pending) 下发。以下直接验证该投影与 slot 的真实超时口径。
/** 最小可用 GameState(两张手牌,无技能)。pending 投影只依赖 pendingSlots/players/config。 */
function makeState(): GameState {
  return createGameState({
    players: [0, 1].map((index) => ({
      index, name: `P${index + 1}`, character: '', health: 4, maxHealth: 4, alive: true,
      hand: [], equipment: {}, pendingTricks: [], skills: [], vars: {}, marks: [], tags: [],
    })),
    cardMap: {},
  });
}

describe('pending 投影: deadline/totalMs 口径一致性', () => {
  const TIMEOUT_MS = 10_000; // 无懈可击 atom.timeout=10(秒) → timeoutMs=10000

  async function project(
    state: GameState,
    atom: Record<string, unknown>,
    viewer: number,
  ): Promise<GameView['pending']> {
    const waiting = applyAtom(state, atom as unknown as Parameters<typeof applyAtom>[1]);
    await waitForStable(state);
    try {
      return projectVisiblePending(state, viewer);
    } finally {
      for (const slot of state.pendingSlots.values()) slot.resolve();
      state.pendingSlots.clear();
      await waiting;
    }
  }

  it('广播型(无懈可击): totalMs = atom 超时,deadline ≈ 现在 + totalMs', async () => {
    const state = makeState();
    const pending = await project(state, {
      type: '请求回应', requestType: '无懈可击', target: -2, timeout: 10,
      prompt: { type: 'useCard', title: '是否打出无懈可击?', cardFilter: { min: 1, max: 1 } },
    }, 0);
    expect(pending).not.toBeNull();
    expect(pending!.totalMs).toBe(TIMEOUT_MS);
    expect(pending!.deadline).toBeGreaterThan(Date.now() + TIMEOUT_MS - 200);
    expect(pending!.deadline).toBeLessThan(Date.now() + TIMEOUT_MS + 200);
  });

  it('target viewer: totalMs 取 slot 实际生效值(含房间 timeoutSec)', async () => {
    const state = makeState();
    state.config = { timeoutSec: 15 };
    const pending = await project(state, {
      type: '请求回应', requestType: '询问杀', target: 1,
      prompt: { type: 'useCard', title: '请出杀', cardFilter: { min: 1, max: 1 } },
    }, 1);
    expect(pending).not.toBeNull();
    expect(pending!.totalMs).toBe(15_000);
  });

  it('未传 timeout 时 fallback 到 pending.timeout(30s)', async () => {
    const state = makeState();
    const pending = await project(state, {
      type: '请求回应', requestType: '询问杀', target: -2,
      prompt: { type: 'useCard', title: '请出杀', cardFilter: { min: 1, max: 1 } },
    }, 0);
    expect(pending).not.toBeNull();
    expect(pending!.totalMs).toBe(30_000);
  });

  it('非 target viewer: 观察型 pending(prompt 为「等待回应」,不含候选)', async () => {
    const state = makeState();
    const pending = await project(state, {
      type: '请求回应', requestType: '询问杀', target: 0, timeout: 30,
      prompt: { type: 'useCard', title: '请出杀', cardFilter: { min: 1, max: 1 } },
    }, 1);
    expect(pending).not.toBeNull();
    const prompt = pending!.prompt as { title: string };
    expect(prompt.title).toBe('等待回应');
    expect(JSON.stringify(pending)).not.toContain('请出杀');
  });

  it('无 prompt 字段: target viewer 拿到 atom 定义的默认 prompt', async () => {
    const state = makeState();
    const pending = await project(state, {
      type: '请求回应', requestType: '询问杀', target: 0, timeout: 30,
    }, 0);
    expect(pending).not.toBeNull();
    expect((pending!.prompt as { title: string }).title).toBe('请回应');
  });
});

// ── 分配武将 atom: faction 字段运行时赋值 ──
// PlayerState.faction 已声明但历史上从不赋值——分配武将 atom 只设
// character/name/skills,导致激将/护驾/黄天/救援/暴虐/颂威/制霸等读 player.faction
// 的技能始终拿到 undefined。现有技能测试之所以没暴露,是因为它们在 makePlayer 里
// 手动注入了 faction,绕过了 atom。这里直接走 分配武将 atom 验证 faction 真正被赋值,
// 并贯穿到 view(toViewEvents 携带 + applyView 写入 + buildView 投影)。
function makeBarePlayer(index: number): PlayerState {
  return {
    index,
    name: `P${index}`,
    character: '',
    health: 4,
    maxHealth: 4,
    alive: true,
    hand: [],
    equipment: {},
    skills: [],
    vars: {},
    marks: [],
    pendingTricks: [],
    tags: [],
    judgeZone: [],
    // 故意不设 faction/identity —— 应由 atom 赋值
  };
}

function makeBareState(): GameState {
  return createGameState({
    players: [makeBarePlayer(0), makeBarePlayer(1)],
    cardMap: {},
  });
}

describe('分配武将 atom: faction 从角色配置赋值并投影到 view', () => {
  it.each([
    ['刘备', '蜀'],
    ['关羽', '蜀'],
    ['曹操', '魏'],
    ['司马懿', '魏'],
    ['孙权', '吴'],
    ['周瑜', '吴'],
    ['吕布', '群'],
    ['貂蝉', '群'],
  ])('apply 后 %s.faction === %s', async (character, faction) => {
    const state = makeBareState();
    await applyAtom(state, {
      type: '分配武将',
      target: 0,
      character,
      skills: [],
    });
    expect(state.players[0].character).toBe(character);
    expect(state.players[0].faction).toBe(faction);
  });

  it('toViewEvents 携带 faction(公开信息,所有视角可见)', () => {
    const def = getAtomDef('分配武将');
    const split = def.toViewEvents(makeBareState(), {
      type: '分配武将',
      target: 0,
      character: '刘备',
      skills: [],
    });
    expect(split).toBeDefined();
    // othersView 携带 faction(ownerViews 为空 = owner 也看 othersView)
    expect(split.ownerViews.size).toBe(0);
    expect(split.othersView?.faction).toBe('蜀');
  });

  it('applyView 写入 view.players[].faction', () => {
    const def = getAtomDef('分配武将');
    const view = mockView();
    def.applyView!(view, {
      type: '分配武将',
      target: 0,
      character: '曹操',
      skills: [],
      faction: '魏',
    });
    expect(view.players[0].character).toBe('曹操');
    expect(view.players[0].faction).toBe('魏');
  });

  it('端到端:applyAtom 后 buildView 投影 faction 到所有视角', async () => {
    const state = makeBareState();
    await applyAtom(state, {
      type: '分配武将',
      target: 1,
      character: '孙权',
      skills: [],
    });
    // 任意 viewer 都能看到目标玩家的公开势力
    const v0 = buildView(state, 0);
    const v1 = buildView(state, 1);
    expect(v0.players[1].faction).toBe('吴');
    expect(v1.players[1].faction).toBe('吴');
  });

  it('分配前 faction 为 undefined,分配后才被赋值', async () => {
    const state = makeBareState();
    expect(state.players[0].faction).toBeUndefined();
    await applyAtom(state, {
      type: '分配武将',
      target: 0,
      character: '张飞',
      skills: [],
    });
    expect(state.players[0].faction).toBe('蜀');
  });
});

describe('初始化洗牌 atom: deckCount 未同步到增量视图', () => {
  // Bug: 初始化洗牌缺少 toViewEvents/applyView,选将完成后 bootstrap 重发 initialView
  // 之前,前端增量视图的 deckCount 一直停留在 initialView 时的 0(牌堆还没洗)。
  // 来源:用户报告"前端牌堆显示 0 张"。
  it('toViewEvents 携带 deckCount,applyView 从 0 更新为标准牌堆总数', async () => {
    const state = makeBareState();
    expect(state.zones.deck.length).toBe(0);

    await applyAtom(state, { type: '初始化洗牌', seed: 42 });
    const realDeckCount = state.zones.deck.length;
    expect(realDeckCount).toBeGreaterThan(0);

    // buildView(权威全量)反映正确 deckCount
    const built = buildView(state, 0);
    expect(built.zones!.deckCount).toBe(realDeckCount);

    // 模拟前端增量路径:从 initialView(deckCount=0) 收到初始化洗牌 event
    const view = mockView({
      zones: { deckCount: 0, discardPileCount: 0, processing: [] },
    });
    const def = getAtomDef('初始化洗牌');
    expect(def.toViewEvents).toBeDefined();
    expect(def.applyView).toBeDefined();

    const split = def.toViewEvents(state, { type: '初始化洗牌', seed: 42 });
    expect(split.othersView).toBeDefined();
    def.applyView!(view, split.othersView!);
    expect(view.zones!.deckCount).toBe(realDeckCount);
  });
});

// ── 亮将 atom: name 未同步到增量视图 ──
// Bug: 选将保密改造后,分配武将的红化事件对非本人视角不写 name(早退),
// 而 state 侧 apply 已把 p.name 覆写为武将名(昵称留存于 nickname)。
// 亮将 applyView 恢复了 character/faction/skills/体力 却漏了 name——
// 增量流客户端的他人名牌(ActionOverlay/SeatArcLayout/日志解析均读 name)
// 停留在选将前昵称,与 buildView 全量投影(重连 baseline,显示武将名)分叉。
describe('亮将 atom: name 同步到所有视角(与 buildView 口径一致)', () => {
  it('applyView 写 name=武将名', () => {
    const def = getAtomDef('亮将');
    const view = mockView();
    def.applyView!(view, {
      type: '亮将',
      assignments: [
        { target: 0, character: '刘备', faction: '蜀', maxHealth: 4, health: 4, skills: ['仁德'] },
      ],
    });
    expect(view.players[0].name).toBe('刘备');
    expect(view.players[0].character).toBe('刘备');
  });

  it('端到端:分配武将+亮将后,增量视图与 buildView 投影的 name 一致', async () => {
    const state = makeBareState();
    await applyAtom(state, { type: '分配武将', target: 1, character: '孙权', skills: [] });
    expect(state.players[1].name).toBe('孙权'); // state 口径:name=武将名

    // 模拟非本人视角的增量路径:红化事件(无 character)不改 name,
    // 随后亮将事件统一公开
    const view = mockView({ viewer: 0 });
    const redactDef = getAtomDef('分配武将');
    const redactSplit = redactDef.toViewEvents(state, {
      type: '分配武将',
      target: 1,
      character: '孙权',
      skills: [],
    });
    // charSelecting=false 时广播完整事件;此处直接验证亮将兜底同步
    void redactSplit;
    const def = getAtomDef('亮将');
    def.applyView!(view, {
      type: '亮将',
      assignments: [
        { target: 1, character: '孙权', faction: '吴', maxHealth: 4, health: 4, skills: [] },
      ],
    });

    // 权威全量投影
    const built = buildView(state, 0);
    expect(built.players[1].name).toBe('孙权');
    // 增量视图必须与权威投影一致
    expect(view.players.find((q) => q.index === 1)!.name).toBe('孙权');
  });
});

// ── buildView 选将期名牌:未分配玩家的 nickname 尚未写入,回退 p.name ──
// Bug: 选将保密窗口内(charSelecting=true)非本人视角投影 p.nickname ?? '',
// 而 nickname 只在 分配武将.apply 时写入(该玩家选将 respond 之前 undefined)——
// 分配前的窗口里他人/旁观视角名牌为空串,CharSelectWaitingOverlay 拼出
// 「、、、、正在选将」。修复:回退链 p.nickname ?? p.name。
// 安全性:分配前 p.name 仍是原昵称(分配武将 apply 才覆写为武将名并留存 nickname),
// 回退不构成武将名泄漏通道;分配后 nickname 已留存,优先取昵称。
describe('buildView 选将期名牌:未分配武将的玩家投影原昵称(非空串)', () => {
  it('charSelecting=true 且目标玩家 nickname undefined 时,他人视角 name === 原 name', () => {
    const state = makeBareState();
    state.charSelecting = true;
    // makeBarePlayer 未设 nickname——模拟 分配武将.apply 之前的窗口
    expect(state.players[1].nickname).toBeUndefined();
    const v0 = buildView(state, 0);
    expect(v0.players[1].name).toBe('P1'); // 原 name,不再是空串
    // 本人视角不受选将保密影响
    expect(v0.players[0].name).toBe('P0');
    // 旁观视角(viewer=-1)同样拿到原昵称
    const vs = buildView(state, -1);
    expect(vs.players[1].name).toBe('P1');
  });

  it('charSelecting=true 且玩家已分配武将(nickname 已留存)时,他人视角投影昵称而非武将名(不泄漏)', async () => {
    const state = makeBareState();
    state.charSelecting = true;
    await applyAtom(state, { type: '分配武将', target: 1, character: '孙权', skills: [] });
    // 分配后:name=武将名,nickname 留存原昵称
    expect(state.players[1].name).toBe('孙权');
    expect(state.players[1].nickname).toBe('P1');
    const v0 = buildView(state, 0);
    // 他人视角:名牌是昵称,武将名不泄漏;character/skills 仍红化
    expect(v0.players[1].name).toBe('P1');
    expect(v0.players[1].character).toBe('');
    expect(v0.players[1].skills).toEqual([]);
    // 本人视角不受红化
    expect(v0.players[0].name).toBe('P0');
  });

  it('charSelecting 结束后(亮将口径):所有视角 name = 武将名(回退链不误伤)', async () => {
    const state = makeBareState();
    await applyAtom(state, { type: '分配武将', target: 1, character: '孙权', skills: [] });
    state.charSelecting = false;
    const v0 = buildView(state, 0);
    expect(v0.players[1].name).toBe('孙权');
    const vs = buildView(state, -1);
    expect(vs.players[1].name).toBe('孙权');
  });
});

// ── buildView 选将期体力保密:非本人视角投影选前占位值 ──
// Bug: projectPlayer 的 hideChar 隐藏了名牌/角色/势力/技能,却仍投影 p.health/maxHealth——
// 分配武将.apply 已写入所选武将的真实体力上限,选将期 buildView(重连/旁观基线)泄漏隐藏
// 武将的体力,且与增量视图(红化 分配武将 事件不改体力,停留在选前占位值)分叉。
// 选前占位值与 create() 初始化玩家共用常量 PRE_SELECT_HEALTH。
describe('buildView 选将期体力保密:非本人视角投影 PRE_SELECT_HEALTH', () => {
  it('charSelecting=true 且玩家已分配 3 体力武将:非本人/旁观视角为占位值,本人视角为真实值', async () => {
    const state = makeBareState();
    state.charSelecting = true;
    await applyAtom(state, { type: '分配武将', target: 1, character: '貂蝉', skills: [] });
    expect(state.players[1].maxHealth).toBe(3);
    // 他人视角:体力/上限都是占位值,不泄漏隐藏武将的体力
    const v0 = buildView(state, 0);
    expect(v0.players[1].health).toBe(PRE_SELECT_HEALTH);
    expect(v0.players[1].maxHealth).toBe(PRE_SELECT_HEALTH);
    expect(v0.players[1].character).toBe('');
    // 旁观视角(viewer=-1)同理
    const vs = buildView(state, -1);
    expect(vs.players[1].health).toBe(PRE_SELECT_HEALTH);
    expect(vs.players[1].maxHealth).toBe(PRE_SELECT_HEALTH);
    // 本人视角:真实体力
    const v1 = buildView(state, 1);
    expect(v1.players[1].health).toBe(3);
    expect(v1.players[1].maxHealth).toBe(3);
    // 选将结束(亮将口径):所有视角恢复真实体力
    state.charSelecting = false;
    const v0After = buildView(state, 0);
    expect(v0After.players[1].health).toBe(3);
    expect(v0After.players[1].maxHealth).toBe(3);
  });
});

// ── 发牌 atom: 主公额外 1 张的 ownerView 缺 bonusSeat ──
// Bug: 发牌.toViewEvents 的 ownerViews 只带 bonusCount 不带 bonusSeat,而 applyView 读
// event.bonusSeat 计算每个玩家的发牌数 → 主公本人视角把主公当普通 4 张(handCount -1、
// deckCount +1),与 buildView 分叉(非主公视角走 othersView,带有 bonusSeat,不受影响)。
describe('发牌 atom: 主公额外 1 张的 ownerView 携带 bonusSeat(与 buildView 一致)', () => {
  it('主公视角与其他玩家视角:applyView 后 handCount/deckCount 与 buildView 一致', async () => {
    const state = create({ characters: [], playerCount: 2, seed: 42, gameId: 'deal-test' });
    await applyAtom(state, { type: '初始化洗牌', seed: 42 });
    const before = [buildView(state, 0), buildView(state, 1)];
    const beforeSeq = state.seq;
    const atom = { type: '发牌' as const, handSize: 4, bonusSeat: 0, bonusCount: 1 };
    await applyAtom(state, atom);
    for (const viewer of [0, 1]) {
      // 应用该 atom 起针对 viewer 的完整事件流:发牌 ownerView/othersView + 随后的
      // cardMapSync(按视角过滤的 cardMap:发进他人手牌的牌从本视角的 cardMap 移除)
      let view = before[viewer];
      for (const env of eventsForViewer(state, viewer, beforeSeq)) {
        if (env.view) view = viewReducer(view, env.view, env.timestamp);
      }
      const built = buildView(state, viewer);
      // 主公 4+1 张,另一人 4 张
      expect(view.players[0].handCount).toBe(5);
      expect(view.players[1].handCount).toBe(4);
      expect(view.players[0].handCount).toBe(built.players[0].handCount);
      expect(view.players[1].handCount).toBe(built.players[1].handCount);
      expect(view.zones!.deckCount).toBe(built.zones!.deckCount);
      expect(diffViewConsistency(view, state, viewer)).toEqual([]);
    }
  });
});

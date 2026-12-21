// tests/ai-mcp/playHandler.test.ts
import { describe, it, expect, afterEach, vi } from 'vitest';
import { runPlay, type PlayState } from '../../src/ai-mcp/playHandler';
import type { HeadlessGameClient } from '../../src/client/headless/HeadlessGameClient';
import {
  clearRegistry,
  getActionsForPlayer,
  registerSkillActions,
} from '../../src/client/skillActionRegistry';
import type { ClientMessage as EngineClientMessage } from '../../src/engine/types';

afterEach(() => {
  clearRegistry();
});

// 最小 fake：只暴露 runPlay 需要的方法
function makeFake(overrides: Partial<HeadlessGameClient> = {}): HeadlessGameClient {
  return {
    phase: 'playing',
    needsAction: () => true,
    lastSeq: 0,
    gameOverWinner: null,
    view: null,
    getAvailableActions: () => [],
    drainNewEvents: () => [],
    sendAction: vi.fn(),
    consumeActionRejected: () => false,
    consumeActionRejectReason: () => undefined,
    loadSkillActions: vi.fn().mockResolvedValue(undefined),
    isSpectator: false,
    seatIndex: 0,
    playerId: 'p1',
    roomId: 'ROOM1',
    roomState: { hostId: 'p1', readyPlayers: ['p1'], playerIds: ['p1'], maxPlayers: 2, config: { name: 'r', timeoutSec: 30, charPool: 'all', handSize: 4, chat: { enabled: true, whitelistOnly: false, whitelist: [], maxPerGame: 0, maxPerMinute: 5, maxChars: 30 } }, spectatorIds: [], viewGrants: {}, pendingViewRequests: {} },
    ...overrides,
  } as unknown as HeadlessGameClient;
}

describe('runPlay', () => {
  it('needsAction 立即为 true 时直接返回当前状态', async () => {
    const fake = makeFake();
    const res = await runPlay(fake, { waitTimeoutMs: 100 });
    expect(res.needsAction).toBe(true);
    expect(res.phase).toBe('playing');
    expect(res.lastActionResult).toBe('not-applicable');
    // view 为 null → recommendedAction 为 null（字段已透传）
    expect(res.recommendedAction).toBeNull();
    // 增量结构：lobby 阶段无 view → null
    expect(res.stateDiff).toBeNull();
    expect(res.myHand).toBeNull();
    expect(res.newLog).toEqual([]);
    // 身份派生：hostId === playerId → host
    expect(res.isHost).toBe(true);
    expect(res.joinedAs).toBe('host');
  });

  it('游戏结束时立即返回', async () => {
    const fake = makeFake({ phase: 'ended', gameOverWinner: '主公' });
    const res = await runPlay(fake, { waitTimeoutMs: 100 });
    expect(res.gameOver).toEqual({ winner: '主公' });
  });

  it('执行传入的 action 并等待服务端处理(seq 推进)后再返回', async () => {
    // 模拟服务端异步处理 action:sendAction 后 5ms 推进 seq（视图更新）
    let seq = 0;
    const fake = makeFake({
      sendAction: vi.fn(() => {
        setTimeout(() => {
          seq = 1;
        }, 5);
      }),
    });
    Object.defineProperty(fake, 'lastSeq', { get: () => seq, configurable: true });
    const action: EngineClientMessage = {
      skillId: '杀',
      actionType: 'use',
      ownerId: 0,
      params: { cardId: 'c1', targets: [1] },
      baseSeq: 0,
    };
    const start = Date.now();
    const res = await runPlay(fake, { action: { message: action }, waitTimeoutMs: 500 });
    expect(fake.sendAction).toHaveBeenCalledWith(action);
    // 守门:必须等到 seq 推进后才返回,不能在 0ms 用 pre-action 旧视图立即返回
    expect(Date.now() - start).toBeGreaterThanOrEqual(4);
    expect(res.lastActionResult).toBe('accepted');
  });

  it('action 提交后服务端未处理(seq 未推进)时不立即返回 pre-action 旧视图', async () => {
    // 回归:sendAction 是 fire-and-forget 的 HTTP POST。旧实现首个同步 tick 看到的仍是
    // pre-action 视图(needsAction 仍为提交前的 true)→ 立即返回 accepted + 旧手牌,
    // LLM 误判"未生效"并重复提交同一张牌。修复后须等待 seq 推进 / 被拒 / 游戏结束。
    const fake = makeFake({
      needsAction: () => true, // 提交前即为 true（出牌窗口）
      lastSeq: 0, // 服务端始终未推进
      sendAction: vi.fn(),
    });
    const action: EngineClientMessage = {
      skillId: '杀',
      actionType: 'use',
      ownerId: 0,
      params: { cardId: 'c1', targets: [1] },
      baseSeq: 0,
    };
    const start = Date.now();
    const res = await runPlay(fake, { action: { message: action }, waitTimeoutMs: 60 });
    const elapsed = Date.now() - start;
    // 未等到 seq 推进 → 持续等到 deadline,而非 0ms 立即返回 pre-action 旧视图
    expect(elapsed).toBeGreaterThanOrEqual(50);
    expect(res.lastActionResult).toBe('timeout');
  });

  it('未轮到自己且超时后返回 needsAction=false', async () => {
    const fake = makeFake({ needsAction: () => false });
    const res = await runPlay(fake, { waitTimeoutMs: 80 });
    expect(res.needsAction).toBe(false);
    expect(res.stateDiff).toBeNull();
  });

  it('action 被服务端拒后报告 rejected 与服务端原因', async () => {
    const fake = makeFake({
      consumeActionRejected: () => true,
      consumeActionRejectReason: () => '目标无可获取的牌',
    });
    const action: EngineClientMessage = {
      skillId: '杀',
      actionType: 'use',
      ownerId: 0,
      params: { cardId: 'c1' },
      baseSeq: 0,
    };
    const res = await runPlay(fake, { action: { message: action }, waitTimeoutMs: 80 });
    expect(res.lastActionResult).toBe('rejected');
    expect(res.rejectReason).toBe('目标无可获取的牌');
    expect(res.stateDiff).toBeNull();
  }, 10_000);

  it('joinedAs 为 guest 当 hostId 不等于 playerId', async () => {
    const fake = makeFake({
      playerId: 'p2',
      roomState: { ...makeFake().roomState!, hostId: 'someone-else' },
    });
    const res = await runPlay(fake, { waitTimeoutMs: 50 });
    expect(res.joinedAs).toBe('guest');
    expect(res.isHost).toBe(false);
  });

  it('joinedAs 为 spectator 当 hgc.isSpectator', async () => {
    const fake = makeFake({ isSpectator: true, phase: 'playing' });
    const res = await runPlay(fake, { waitTimeoutMs: 50 });
    expect(res.joinedAs).toBe('spectator');
    expect(res.isHost).toBe(false);
  });

  it('joinedAs 为 null 当 playerId 未就绪', async () => {
    const fake = makeFake({ playerId: null, roomState: null });
    const res = await runPlay(fake, { waitTimeoutMs: 50 });
    expect(res.joinedAs).toBeNull();
    expect(res.isHost).toBe(false);
  });
});

describe('runPlay 增量 diff', () => {
  function makeViewStub(overrides: Partial<unknown> = {}) {
    return {
      viewer: 0,
      currentPlayerIndex: 0,
      phase: 'play',
      turn: { round: 1 },
      players: [
        { index: 0, name: 'P0', character: '刘备', health: 4, maxHealth: 4, alive: true, handCount: 4, hand: [], equipment: {}, skills: ['仁德'], identity: '主公' },
        { index: 1, name: 'P1', character: '张飞', health: 4, maxHealth: 4, alive: true, handCount: 4, equipment: {}, skills: ['咆哮'], identity: '反贼' },
      ],
      pending: null,
      zones: { deckCount: 120, discardPileCount: 0 },
      log: [],
      ...overrides,
    } as unknown as Parameters<typeof import('../../src/ai/viewProjector').projectView>[0];
  }

  it('首次调用 stateDiff 为全量（所有玩家全字段）', async () => {
    const view = makeViewStub();
    const fake = makeFake({ view });
    const state: PlayState = { lastView: null };
    const res = await runPlay(fake, { waitTimeoutMs: 100, state });
    expect(res.stateDiff).not.toBeNull();
    expect(res.stateDiff!.players).toHaveLength(2);
    // 首次 diff 每个玩家带全字段
    expect(res.stateDiff!.players[0]).toHaveProperty('character');
    expect(res.stateDiff!.players[0]).toHaveProperty('health');
    expect(res.stateDiff!.zones).toEqual({ deckCount: 120, discardPileCount: 0 });
    // state 被更新
    expect(state.lastView).not.toBeNull();
  });

  it('第二次调用 stateDiff 只含变化字段', async () => {
    const view1 = makeViewStub();
    const fake = makeFake({ view: view1 });
    const state: PlayState = { lastView: null };
    await runPlay(fake, { waitTimeoutMs: 100, state });

    // P1 掉了 1 血, P0 摸了 1 牌
    const view2 = makeViewStub({
      players: [
        { index: 0, name: 'P0', character: '刘备', health: 4, maxHealth: 4, alive: true, handCount: 5, hand: [], equipment: {}, skills: ['仁德'], identity: '主公' },
        { index: 1, name: 'P1', character: '张飞', health: 3, maxHealth: 4, alive: true, handCount: 4, equipment: {}, skills: ['咆哮'], identity: '反贼' },
      ],
      zones: { deckCount: 119, discardPileCount: 0 },
    });
    const fake2 = makeFake({ view: view2 });
    const res = await runPlay(fake2, { waitTimeoutMs: 100, state });

    // 只有 P0(handCount) 和 P1(health) 的变化字段
    expect(res.stateDiff!.players).toHaveLength(2);
    const p0Diff = res.stateDiff!.players.find((p) => p.index === 0)!;
    expect(p0Diff).toMatchObject({ index: 0, handCount: 5 });
    expect(p0Diff).not.toHaveProperty('character');
    expect(p0Diff).not.toHaveProperty('health');

    const p1Diff = res.stateDiff!.players.find((p) => p.index === 1)!;
    expect(p1Diff).toMatchObject({ index: 1, health: 3 });
    expect(p1Diff).not.toHaveProperty('handCount');

    // deckCount 变了, discardPileCount 没变 → zones 仍包含全量（两个值都给）
    expect(res.stateDiff!.zones).toEqual({ deckCount: 119, discardPileCount: 0 });
  });

  it('无变化时 stateDiff.players 为空数组', async () => {
    const view = makeViewStub();
    const fake = makeFake({ view });
    const state: PlayState = { lastView: null };
    await runPlay(fake, { waitTimeoutMs: 100, state });

    // 同样的 view 再来一次
    const fake2 = makeFake({ view });
    const res = await runPlay(fake2, { waitTimeoutMs: 100, state });
    expect(res.stateDiff!.players).toHaveLength(0);
    expect(res.stateDiff!.zones).toBeUndefined();
  });

  it('myHand 始终返回全量', async () => {
    const view = makeViewStub({
      players: [
        { index: 0, name: 'P0', character: '刘备', health: 4, maxHealth: 4, alive: true, handCount: 2, hand: [{ id: 'c1', name: '杀', suit: 'spade', rank: 5 } as never], equipment: {}, skills: ['仁德'], identity: '主公' },
        { index: 1, name: 'P1', character: '张飞', health: 4, maxHealth: 4, alive: true, handCount: 4, equipment: {}, skills: ['咆哮'], identity: '反贼' },
      ],
    });
    const fake = makeFake({ view });
    const res = await runPlay(fake, { waitTimeoutMs: 100, state: { lastView: null } });
    expect(res.myHand).toHaveLength(1);
    expect(res.myHand![0]).toMatchObject({ name: '杀' });
  });

  it('技能集合变化时清空并重注册技能目录:被移除技能的声明不再残留', async () => {
    clearRegistry();
    const view1 = makeViewStub({
      players: [
        { index: 0, name: 'P0', character: '刘备', health: 4, maxHealth: 4, alive: true, handCount: 4, hand: [], equipment: {}, skills: ['激将'], identity: '主公' },
      ],
    });
    const fake = makeFake({
      view: view1,
      loadSkillActions: vi.fn(async (skillIds: string[], seatIndex?: number) => {
        await registerSkillActions(seatIndex ?? 0, skillIds);
      }),
    });
    await runPlay(fake, { waitTimeoutMs: 1 });
    expect(getActionsForPlayer(0).map((a) => `${a.skillId}:${a.actionType}`)).toContain(
      '激将:use',
    );

    // 模拟 破势 觉醒移除 决堰 / 失去技能:签名变化 → clearRegistry + 全量重注册
    const view2 = makeViewStub({
      players: [
        { index: 0, name: 'P0', character: '刘备', health: 4, maxHealth: 4, alive: true, handCount: 4, hand: [], equipment: {}, skills: ['仁德'], identity: '主公' },
      ],
    });
    (fake as unknown as { view: unknown }).view = view2;
    await runPlay(fake, { waitTimeoutMs: 1 });
    const keys = getActionsForPlayer(0).map((a) => `${a.skillId}:${a.actionType}`);
    expect(keys).toContain('仁德:use');
    expect(keys).not.toContain('激将:use');
  });

  it('技能签名不变时不重复注册', async () => {
    const loadSkillActions = vi.fn(async (skillIds: string[], seatIndex?: number) => {
      await registerSkillActions(seatIndex ?? 0, skillIds);
    });
    const fake = makeFake({
      view: makeViewStub({
        players: [
          { index: 0, name: 'P0', character: '刘备', health: 4, maxHealth: 4, alive: true, handCount: 4, hand: [], equipment: {}, skills: ['激将'], identity: '主公' },
        ],
      }),
      loadSkillActions,
    });
    await runPlay(fake, { waitTimeoutMs: 1 });
    await runPlay(fake, { waitTimeoutMs: 1 });
    expect(loadSkillActions).toHaveBeenCalledTimes(1);
    expect(getActionsForPlayer(0).map((a) => `${a.skillId}:${a.actionType}`)).toContain(
      '激将:use',
    );
  });
});

// tests/server/server-resilience.test.ts
// 服务端健壮性:
//   1. 引擎致命错误:runDetached 先 onError 后 onFatalError;会话统一收口(幂等日志 + 停
//      bot/挂机定时器 + pause 全部 pendingSlots 取消超时 + 广播中断终局),resetToLobby/destroy
//      清理旧 state 回调;onFatalError 不参与状态摘要。
//   2. 影子视图隔离:resetShadow / advanceShadow 深拷贝,影子 Card 不与 state.cardMap 共享引用;
//      原地改牌不走 cardMapSync 时审计能报出视图漂移,正常增量路径不误报。
import { afterEach, describe, expect, it, vi } from 'vitest';
import '../../src/engine/atoms';
import { GameSession } from '../../src/server/session';
import { deletePersistedRoom } from '../../src/server/persistence';
import { deleteRoomHistory } from '../../src/server/gameHistory';
import type { Room } from '../../src/server/room';
import type { ServerMessage } from '../../src/server/protocol';
import type { ConnectionSink } from '../../src/server/connection';
import { createGameState } from '../../src/engine/types';
import type { GameState, GameView } from '../../src/engine/types';
import { runDetached, whenIdle, isIdle } from '../../src/engine/core/run-tracker';
import { digestState, projectState } from '../../src/engine/core/state-digest';
import { mutateCard } from '../../src/engine/core/card-map';
import { publishCardMapChanges } from '../../src/engine/view/cardMapSync';
import { makePlayer } from '../engine-harness';

const trackedRoomIds: string[] = [];
const trackedSessions: GameSession[] = [];
afterEach(async () => {
  for (const session of trackedSessions.splice(0)) await session.destroy().catch(() => {});
  await Promise.all(
    trackedRoomIds.splice(0).map(async (id) => {
      await deletePersistedRoom(id).catch(() => {});
      await deleteRoomHistory(id).catch(() => {});
    }),
  );
});

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

class FakeSink implements ConnectionSink {
  messages: ServerMessage[] = [];
  send(message: ServerMessage): void {
    this.messages.push(message);
  }

  close(): void {
    /* noop */
  }

  get isAlive(): boolean {
    return true;
  }
}

function makeRoom(players: Record<string, FakeSink>): Room {
  const room: Room = {
    id: `test-resilience-${Math.random().toString(36).slice(2, 8)}`,
    name: '测试',
    maxPlayers: 4,
    players: new Map(Object.entries(players)),
    isDebug: true,
    createdAt: Date.now(),
    status: '进行中',
    readyPlayers: new Set<string>(),
    config: { name: '测试', timeoutSec: 30, charPool: 'all', handSize: 4 },
    spectators: new Map(),
    viewGrants: new Map(),
    pendingViewRequests: new Map(),
    seats: [null, null, null, null],
    playerNames: new Map(),
    passwordHash: null,
    roomType: 'quick',
    chatUsage: new Map(),
    chatHistory: [],
    pendingSeatSwaps: new Map(),
  } as unknown as Room;
  trackedRoomIds.push(room.id);
  return room;
}

interface LoggerSpy {
  debug: ReturnType<typeof vi.fn>;
  info: ReturnType<typeof vi.fn>;
  warn: ReturnType<typeof vi.fn>;
  error: ReturnType<typeof vi.fn>;
  err: ReturnType<typeof vi.fn>;
}

function spyLogger(session: GameSession): LoggerSpy {
  const logger: LoggerSpy = {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    err: vi.fn(),
  };
  (session as unknown as { logger: LoggerSpy }).logger = logger;
  return logger;
}

function getState(session: GameSession): GameState {
  return (session as unknown as { state: GameState }).state;
}

function shadowOf(session: GameSession): Map<number, GameView> {
  return (session as unknown as { shadowViews: Map<number, GameView> }).shadowViews;
}

function pendingCandidates(state: GameState, seat: number): string[] {
  const slot = state.pendingSlots.get(seat);
  const atom = slot?.atom as { candidates?: Array<{ name: string }> } | undefined;
  return (atom?.candidates ?? []).map((c) => c.name);
}

async function startDebugSession(): Promise<{
  session: GameSession;
  state: GameState;
  sink: FakeSink;
  logger: LoggerSpy;
}> {
  const sink = new FakeSink();
  const session = new GameSession(makeRoom({ p0: sink }), true, 42);
  trackedSessions.push(session);
  const logger = spyLogger(session);
  expect(await session.startGame(4)).toBe(true);
  const state = getState(session);
  for (let i = 0; i < 300 && state.pendingSlots.size === 0; i++) await sleep(10);
  await sleep(20);
  return { session, state, sink, logger };
}

/** 驱动完整交互式选将,进入首发回合稳定点(所有角色已定、手牌已发)。 */
async function driveCharSelect(session: GameSession, state: GameState): Promise<void> {
  const lordSlot = [...state.pendingSlots.values()][0];
  const lordAtom = lordSlot.atom as { target: number; candidates: Array<{ name: string }> };
  const lordResult = await session.handleAction('p0', {
    skillId: '系统规则',
    actionType: '选将',
    ownerId: lordAtom.target,
    params: { character: lordAtom.candidates[0].name },
    baseSeq: state.seq,
  });
  expect(lordResult.accepted).toBe(true);
  for (let i = 0; i < 300 && state.pendingSlots.size < 3; i++) await sleep(10);
  for (const seat of [...state.pendingSlots.keys()]) {
    const choice = pendingCandidates(state, seat)[0];
    const result = await session.handleAction('p0', {
      skillId: '系统规则',
      actionType: '选将',
      ownerId: seat,
      params: { character: choice },
      baseSeq: state.seq,
    });
    expect(result.accepted).toBe(true);
  }
  for (let i = 0; i < 300 && !state.players.every((p) => p.character !== ''); i++) {
    await sleep(10);
  }
  for (let i = 0; i < 300 && !isIdle(state); i++) await sleep(10);
  await sleep(20);
  expect(state.players.every((p) => p.character !== '')).toBe(true);
  expect(isIdle(state)).toBe(true);
}

async function startShadowSession(): Promise<{
  session: GameSession;
  state: GameState;
  logger: LoggerSpy;
}> {
  const { session, state, logger } = await startDebugSession();
  await driveCharSelect(session, state);
  logger.error.mockClear();
  return { session, state, logger };
}

function makeDigestState(): GameState {
  const 杀 = {
    id: 'kill-1',
    name: '杀',
    suit: '♠',
    color: '黑',
    rank: '7',
    type: '基本牌',
    subtype: '杀',
  } as const;
  return createGameState({
    players: [
      makePlayer({ index: 0, name: 'P0', hand: [杀.id], skills: [] }),
      makePlayer({ index: 1, name: 'P1', hand: [], skills: [] }),
    ],
    cardMap: { [杀.id]: 杀 },
    phase: '出牌',
    currentPlayerIndex: 0,
    turn: { round: 1, phase: '出牌', vars: {} },
  });
}

describe('引擎致命错误回调与状态摘要', () => {
  it('runDetached 抛错:先 onError 再 onFatalError,错误归一为 Error', async () => {
    const state = makeDigestState();
    const order: string[] = [];
    state.onError = (error) => order.push(`error:${error.message}`);
    state.onFatalError = (error) => order.push(`fatal:${error.message}`);

    runDetached(state, async () => {
      throw new Error('detached-boom');
    });
    await whenIdle(state);
    expect(order).toEqual(['error:detached-boom', 'fatal:detached-boom']);

    order.length = 0;
    let fatalError: unknown;
    state.onFatalError = (error) => {
      fatalError = error;
      order.push('fatal');
    };
    state.onError = () => order.push('error');
    runDetached(state, async () => {
      // 非 Error 抛出也归一为 Error 上报
      throw 'plain-string';
    });
    await whenIdle(state);
    expect(order).toEqual(['error', 'fatal']);
    expect(fatalError).toBeInstanceOf(Error);
    expect((fatalError as Error).message).toBe('plain-string');
  });

  it('onFatalError 是运行时回调:不参与状态摘要', () => {
    const state = makeDigestState();
    const baseline = digestState(state);
    state.onFatalError = () => {};
    expect(() => digestState(state)).not.toThrow();
    expect(digestState(state)).toBe(baseline);
    expect(projectState(state, [])).not.toHaveProperty('onFatalError');
  });
});

describe('session:引擎致命错误统一收口', () => {
  it('记录致命日志、停定时器、pause pendingSlots、广播中断终局且幂等', async () => {
    const { session, state, sink, logger } = await startDebugSession();
    logger.error.mockClear();

    const internal = session as unknown as {
      afkTimer: unknown;
      botTimer: unknown;
    };
    expect(internal.afkTimer).not.toBeNull();
    const fakeBotTimer = setTimeout(() => {}, 60000);
    fakeBotTimer.unref?.();
    internal.botTimer = fakeBotTimer;

    const slot = [...state.pendingSlots.values()][0];
    expect(slot).toBeDefined();
    const pauseSpy = vi.spyOn(slot, 'pause');

    runDetached(state, async () => {
      throw new Error('fatal-boom');
    });
    await vi.waitFor(
      () =>
        expect(
          logger.error.mock.calls.some(
            ([message]) => typeof message === 'string' && message.includes('引擎致命错误'),
          ),
        ).toBe(true),
      { timeout: 3000 },
    );

    // onError 先上报普通错误,onFatalError 再记录致命日志(含堆栈)
    expect(logger.error.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(String(logger.error.mock.calls[0][0])).toContain('引擎 execute 抛错');
    const fatalCall = logger.error.mock.calls.find(
      ([message]) => typeof message === 'string' && message.includes('引擎致命错误'),
    ) as [string, { error: string }];
    expect(fatalCall).toBeDefined();
    expect(fatalCall[1].error).toContain('fatal-boom');

    expect(pauseSpy).toHaveBeenCalled();
    expect(slot.isPaused).toBe(true);
    expect(internal.afkTimer).toBeNull();
    expect(internal.botTimer).toBeNull();

    const gameOvers = sink.messages.filter(
      (message): message is Extract<ServerMessage, { type: 'gameOver' }> =>
        message.type === 'gameOver',
    );
    expect(gameOvers).toHaveLength(1);
    expect(gameOvers[0].winner).toBe('无人');

    const afterGameOver = await session.handleAction('p0', {
      skillId: '系统规则',
      actionType: '选将',
      ownerId: 0,
      params: { character: '刘备' },
      baseSeq: state.seq,
    });
    expect(afterGameOver).toEqual({ accepted: false, reason: 'notActive' });

    // 幂等:再次触发致命回调不重复记日志/广播 gameOver
    const fatalCountBefore = logger.error.mock.calls.filter(
      ([message]) => typeof message === 'string' && message.includes('引擎致命错误'),
    ).length;
    state.onFatalError?.(new Error('second-fatal'));
    const fatalCountAfter = logger.error.mock.calls.filter(
      ([message]) => typeof message === 'string' && message.includes('引擎致命错误'),
    ).length;
    expect(fatalCountAfter).toBe(fatalCountBefore);
    expect(sink.messages.filter((message) => message.type === 'gameOver')).toHaveLength(1);

    // resetToLobby 清理旧 state 回调,防止残留回调终止下一局
    session.resetToLobby();
    expect(state.onFatalError).toBeUndefined();
    expect(state.onStateChange).toBeUndefined();
  }, 15000);

  it('destroy 清理旧 state 的致命回调', async () => {
    const { session, state } = await startDebugSession();
    expect(state.onFatalError).toBeDefined();
    await session.destroy();
    expect(state.onFatalError).toBeUndefined();
    expect(state.onStateChange).toBeUndefined();
  }, 15000);
});

describe('session:影子视图深拷贝隔离与漂移发现', () => {
  it('resetShadow 与增量事件均隔离 Card 引用,正常路径不误报', async () => {
    const { session, state, logger } = await startShadowSession();
    const viewer = session.getSeatOf('p0') ?? 0;
    const cardId = state.players[viewer].hand[0];
    expect(cardId).toBeDefined();
    const authoritativeCard = state.cardMap[cardId];
    expect(authoritativeCard).toBeDefined();

    const shadowBefore = shadowOf(session).get(viewer);
    expect(shadowBefore).toBeDefined();
    expect(shadowBefore!.cardMap[cardId]).toBeDefined();
    expect(shadowBefore!.cardMap[cardId]).not.toBe(authoritativeCard);

    // 合法原地改牌 + 发布 cardMapSync 增量:影子接收事件后仍与权威 Card 不共享引用
    const newSuit = authoritativeCard.suit === '♠' ? '♥' : '♠';
    const newColor = newSuit === '♥' ? '红' : '黑';
    mutateCard(state, cardId, (card) => {
      card.suit = newSuit;
      card.color = newColor;
    });
    expect(publishCardMapChanges(state)).toBe(true);
    (session as unknown as { checkViewShadow: (v: number, s: GameState) => void }).checkViewShadow(
      viewer,
      state,
    );

    const shadowAfter = shadowOf(session).get(viewer)!;
    expect(shadowAfter.cardMap[cardId]).toBeDefined();
    expect(shadowAfter.cardMap[cardId]).not.toBe(state.cardMap[cardId]);
    expect(shadowAfter.cardMap[cardId].suit).toBe(newSuit);
    expect(logger.error).not.toHaveBeenCalled();
  }, 20000);

  it('原地改牌绕过 cardMapSync:影子保留旧牌面,审计报出视图漂移', async () => {
    const { session, state, logger } = await startShadowSession();
    const viewer = session.getSeatOf('p0') ?? 0;
    const cardId = state.players[viewer].hand[0];
    expect(cardId).toBeDefined();
    const checkViewShadow = (
      session as unknown as { checkViewShadow: (v: number, s: GameState) => void }
    ).checkViewShadow.bind(session);

    // 正常路径:影子已到最新 seq,对账无漂移
    checkViewShadow(viewer, state);
    checkViewShadow(viewer, state);
    expect(logger.error).not.toHaveBeenCalled();

    const shadowCard = shadowOf(session).get(viewer)!.cardMap[cardId];
    expect(shadowCard).toBeDefined();
    const originalSuit = shadowCard.suit;

    // 绕过 cardMapSync / notifyStateChange 直接改权威牌:影子因深拷贝保持旧值
    mutateCard(state, cardId, (card) => {
      card.suit = card.suit === '♠' ? '♥' : '♠';
      card.color = card.color === '黑' ? '红' : '黑';
    });
    checkViewShadow(viewer, state);

    expect(logger.error).toHaveBeenCalledTimes(1);
    const [message, payload] = logger.error.mock.calls[0] as [string, { error: string }];
    expect(message).toContain('视图一致性漂移');
    expect(payload.error).toContain('cardMap');
    expect(payload.error).toContain(cardId);
    expect(shadowOf(session).get(viewer)!.cardMap[cardId]).toBe(shadowCard);
    expect(shadowCard.suit).toBe(originalSuit);
  }, 20000);
});

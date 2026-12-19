// tests/server/view-drift-heal.test.ts
// 验证 GameSession 的生产档稳定点视图审计(与 debug 档逐 atom 对账并列的第二档):
//   1. 一致对局:大量事件广播后不再给连接重发 initialView(审计不误报),影子确实在推进;
//   2. 注入影子漂移:稳定点审计发现 → 记 error 日志(带完整 diff)→ 给该 viewer 的连接
//      重发 initialView 基线并重置影子(自愈),此后不再复发;
//   3. diffDistanceParity:引擎侧(rules/distance.ts)与 view 侧(rules/viewDistance.ts)
//      距离判据的运行时对账——只报 view 比引擎严的方向(引擎放行但客户端目标置灰);
//      按牌豁免的宽松放行是 viewDistance.ts 的设计内差异,不报。
import { afterEach, describe, expect, it, vi } from 'vitest';
import '../../src/engine/atoms';
import { GameSession } from '../../src/server/session';
import { deletePersistedRoom } from '../../src/server/persistence';
import { buildView, isIdle } from '../../src/engine/index';
import { diffDistanceParity } from '../../src/engine/view/consistency';
import { inAttackRange, registerAttackRangeExemptor } from '../../src/engine/rules/distance';
import { viewCanAttack } from '../../src/engine/rules/viewDistance';
import {
  DISTANCE_ATTACK_RANGE_KEY,
  DISTANCE_DEFENSE_MOD_KEY,
} from '../../src/engine/rules/vars-keys';
import { createGameState } from '../../src/engine/types';
import type { GameState, GameView, PlayerState } from '../../src/engine/types';
import type { Room } from '../../src/server/room';
import type { ServerMessage } from '../../src/server/protocol';
import type { ConnectionSink } from '../../src/server/connection';

// 跟踪本文件创建的房间 id 与 session,afterEach 销毁并清理持久化文件,避免 data/rooms/ 残留。
const trackedRoomIds: string[] = [];
const trackedSessions: GameSession[] = [];
afterEach(async () => {
  for (const session of trackedSessions.splice(0)) await session.destroy().catch(() => {});
  await Promise.all(
    trackedRoomIds.splice(0).map((id) => deletePersistedRoom(id).catch(() => {})),
  );
});

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** 伪 sink,收集所有发给该连接的消息 */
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
    id: `test-view-audit-${Math.random().toString(36).slice(2, 8)}`,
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

function getState(session: GameSession): GameState {
  return (session as unknown as { state: GameState }).state;
}

function shadowOf(session: GameSession): Map<number, GameView> {
  return (session as unknown as { shadowViews: Map<number, GameView> }).shadowViews;
}

function shadowSeqOf(session: GameSession): Map<number, number> {
  return (session as unknown as { shadowSeq: Map<number, number> }).shadowSeq;
}

interface LoggerSpy {
  debug: ReturnType<typeof vi.fn>;
  info: ReturnType<typeof vi.fn>;
  warn: ReturnType<typeof vi.fn>;
  error: ReturnType<typeof vi.fn>;
  err: ReturnType<typeof vi.fn>;
}

/** 替换 session 的 logger(私有字段),捕获视图审计的漂移日志。 */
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

/** 关掉 debug 档逐 atom 对账(它只记日志不重发基线),只留本文件要验证的生产档稳定点审计。 */
function disableDebugTier(session: GameSession): void {
  (session as unknown as { viewCheckEnabled: boolean }).viewCheckEnabled = false;
}

function initialViews(sink: FakeSink): Array<Extract<ServerMessage, { type: 'initialView' }>> {
  return sink.messages.filter(
    (m): m is Extract<ServerMessage, { type: 'initialView' }> => m.type === 'initialView',
  );
}

function pendingCandidates(state: GameState, seat: number): string[] {
  const slot = state.pendingSlots.get(seat);
  const atom = slot?.atom as { candidates?: Array<{ name: string }> } | undefined;
  return (atom?.candidates ?? []).map((c) => c.name);
}

/** 开一局 debug 4 人局并等到首个选将 slot 落定(bootstrap 的强制基线刷新也已落定)。 */
async function startSession(): Promise<{
  session: GameSession;
  state: GameState;
  sink: FakeSink;
  logger: LoggerSpy;
}> {
  const sink = new FakeSink();
  const session = new GameSession(makeRoom({ p0: sink }), true, 42);
  trackedSessions.push(session);
  disableDebugTier(session);
  const logger = spyLogger(session);
  await session.startGame(4);
  const state = getState(session);
  for (let i = 0; i < 300 && state.pendingSlots.size === 0; i++) await sleep(10);
  // bootstrap resolve 后还有一次 `.then`:清 baselineSent 强制重发 initialView
  await sleep(20);
  return { session, state, sink, logger };
}

/** 驱动完整交互式选将(模拟正常开局):每一步都是一个广播事件并到达稳定点的 atom。 */
async function driveCharSelect(session: GameSession, state: GameState): Promise<void> {
  // 主公选将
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
  // 等并行选将 slot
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
  // 选将完成后开局链继续推进(亮将/发牌/首回合)→ 挂在首个出牌窗口/技能询问上回到稳定点
  for (let i = 0; i < 300 && !state.players.every((p) => p.character !== ''); i++) {
    await sleep(10);
  }
  for (let i = 0; i < 300 && !isIdle(state); i++) await sleep(10);
  await sleep(20);
  expect(state.players.every((p) => p.character !== '')).toBe(true);
  expect(isIdle(state)).toBe(true);
}

describe('session:生产档稳定点视图审计', () => {
  it('一致对局:事件广播后不再重发 initialView,影子沿事件流推进', async () => {
    const { session, state, sink, logger } = await startSession();
    const baselineCount = initialViews(sink).length;
    expect(baselineCount).toBeGreaterThan(0);
    const seqAtBaseline = state.seq;

    await driveCharSelect(session, state);
    expect(state.seq).toBeGreaterThan(seqAtBaseline);

    // 没有漂移:不再重发基线,也没有 error 日志(含引擎 execute 抛错)
    expect(initialViews(sink).length).toBe(baselineCount);
    expect(logger.error).not.toHaveBeenCalled();
    // 生产档审计确实跑了并推进了影子(否则下面的注入漂移无从谈起)
    expect(shadowSeqOf(session).get(0)).toBe(state.seq);
  }, 15000);

  it('注入影子漂移:稳定点记 error 并给该 viewer 重发基线自愈', async () => {
    const { session, state, sink, logger } = await startSession();
    await driveCharSelect(session, state);
    expect(logger.error).not.toHaveBeenCalled();
    const countBefore = initialViews(sink).length;
    const shadow = shadowOf(session).get(0);
    expect(shadow).toBeDefined();
    expect(shadowSeqOf(session).get(0)).toBe(state.seq);
    const realHandCount = state.players[0].hand.length;

    // 注入漂移:把影子的手牌数改坏(引擎侧正处于稳定点)
    shadow!.players[0].handCount = 99;
    (session as unknown as { scheduleViewAudit: () => void }).scheduleViewAudit();

    // 自愈:该连接收到新基线,lastSeq = 当前 state.seq,内容为权威 buildView
    const views = initialViews(sink);
    expect(views.length).toBe(countBefore + 1);
    const latest = views[views.length - 1];
    expect(latest.lastSeq).toBe(state.seq);
    expect(latest.state.players[0].handCount).toBe(realHandCount);
    // 记了带完整 diff 的 error 日志
    expect(logger.error).toHaveBeenCalledTimes(1);
    const [message, payload] = logger.error.mock.calls[0] as [
      string,
      { viewer: number; seq: number; diffs: string[] },
    ];
    expect(message).toContain('视图漂移');
    expect(payload.viewer).toBe(0);
    expect(payload.seq).toBe(state.seq);
    expect(payload.diffs.join('\n')).toContain('players[0].handCount');
    // 影子已重置为权威视图:再审一次不再漂移、不再重发
    expect(shadowOf(session).get(0)!.players[0].handCount).toBe(realHandCount);
    expect(shadowSeqOf(session).get(0)).toBe(state.seq);
    (session as unknown as { scheduleViewAudit: () => void }).scheduleViewAudit();
    expect(initialViews(sink).length).toBe(countBefore + 1);
    expect(logger.error).toHaveBeenCalledTimes(1);
  }, 15000);
});

// ─── diffDistanceParity 纯函数单测 ─────────────────────────────

function mkPlayer(index: number, overrides: Partial<PlayerState> = {}): PlayerState {
  return {
    index,
    name: `P${index}`,
    character: `P${index}`,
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
    ...overrides,
  };
}

function mkState(players: PlayerState[]): GameState {
  return createGameState({
    players,
    cardMap: {},
    currentPlayerIndex: 0,
    phase: '出牌',
    turn: { round: 1, phase: '出牌', vars: {} },
  });
}

describe('diffDistanceParity:引擎侧与 view 侧距离判据对账', () => {
  it('未修改的 buildView 对账一致(空数组)', () => {
    const state = mkState([
      mkPlayer(0, { vars: { [DISTANCE_ATTACK_RANGE_KEY]: 2 } }),
      mkPlayer(1, { vars: { [DISTANCE_DEFENSE_MOD_KEY]: 1 } }),
      mkPlayer(2),
      mkPlayer(3, { alive: false }),
    ]);
    expect(diffDistanceParity(state, buildView(state, 0))).toEqual([]);
  });

  it('view 比引擎宽(按牌豁免的宽松放行)是设计内差异,不报漂移', () => {
    const state = mkState([
      mkPlayer(0, { skills: ['界武圣'] }),
      mkPlayer(1),
      mkPlayer(2),
      mkPlayer(3),
    ]);
    const view = buildView(state, 1);
    // 前提:引擎侧(无 cardId)不放行,view 侧 skillHeld 宽松放行(前端感知不到选中牌花色)
    expect(inAttackRange(state, 0, 2)).toBe(false);
    expect(viewCanAttack(view.players, 0, 2)).toBe(true);
    expect(diffDistanceParity(state, view)).toEqual([]);
  });

  it('view 比引擎严(攻击范围漏投影)→ 每个受影响的有序座次对一行', () => {
    const state = mkState([
      mkPlayer(0, { vars: { [DISTANCE_ATTACK_RANGE_KEY]: 3 } }),
      mkPlayer(1),
      mkPlayer(2),
      mkPlayer(3),
    ]);
    const view = buildView(state, 0);
    // 模拟 view 侧漏投影武器攻击范围(引擎范围 3,view 只剩徒手 1)
    view.players[0].distanceVars = { ...view.players[0].distanceVars, attackRange: 1 };
    expect(diffDistanceParity(state, view)).toEqual([
      '距离判据漂移 0→2: engine attack=true dist=2, view attack=false dist=2',
    ]);
  });

  it('view 比引擎严(距离修正漏投影)→ 报距离漂移', () => {
    const state = mkState([mkPlayer(0), mkPlayer(1)]);
    const view = buildView(state, 0);
    // 模拟 view 侧多出防御马修正(引擎 dist=1,view dist=2):引擎可及、view 不可及
    view.players[1].distanceVars = { ...view.players[1].distanceVars, defenseMod: 1 };
    expect(diffDistanceParity(state, view)).toEqual([
      '距离判据漂移 0→1: engine attack=true dist=1, view attack=false dist=2',
    ]);
  });

  it('引擎侧豁免器未投影到 view → 报攻击范围漂移', () => {
    const state = mkState([mkPlayer(0), mkPlayer(1), mkPlayer(2), mkPlayer(3)]);
    registerAttackRangeExemptor(state, 0, () => true);
    const view = buildView(state, 0);
    expect(diffDistanceParity(state, view)).toEqual([
      '距离判据漂移 0→2: engine attack=true dist=2, view attack=false dist=2',
    ]);
  });
});

// tests/server/action-audit.test.ts
// 动作枚举审计(auditActionEnumeration + GameSession 稳定点接入):
//   1. 纯函数:正常出牌状态零漂移且观测上只读(视图/状态/对象标识/键序不变);注入的枚举器
//      漂移(未注册动作 / validate 拒绝 / paramsSchema 不合法 / validate 抛错 / preceding
//      未注册或 validate 拒绝)各归到对应 kind;真实转化技(武圣)含 preceding 的消息不误报,且校验不改动 state。
//      含 preceding 的消息主 action 只查形状(preceding 自身完整校验)。
//   2. 会话:稳定点的审计自动触发,漂移只记一条 error 日志(同 skillId:actionType:reason
//      每局限流);SGS_ACTION_AUDIT=0 时完全不调度审计。
import { afterEach, describe, expect, it, vi } from 'vitest';
import '../../src/engine/atoms';
import { createGameState } from '../../src/engine/types';
import type { GameState } from '../../src/engine/types';
import type { SkillActionDef } from '../../src/gameview/types';
import type { Room } from '../../src/server/room';
import type { ServerMessage } from '../../src/server/protocol';
import type { ConnectionSink } from '../../src/server/connection';
import { makePlayer } from '../engine-harness';
import { registerSkillsFromState } from '../../src/engine/modes/bootstrap';
import { registerAction, unregisterActionEntry } from '../../src/engine/core/skill';
import { validateClientMessage } from '../../src/engine/core/dispatch';
import { buildView } from '../../src/engine/view/buildView';
import { pObject, pString } from '../../src/engine/util/paramSchema';
import { enumerateBotActions, botSkillActions, resetBotActionCache } from '../../src/server/bot';
import { auditActionEnumeration } from '../../src/server/action-audit';
import { GameSession, ACTION_AUDIT_SAMPLE_EVERY } from '../../src/server/session';
import { deletePersistedRoom } from '../../src/server/persistence';

const trackedRoomIds: string[] = [];
const trackedSessions: GameSession[] = [];
afterEach(async () => {
  for (const session of trackedSessions.splice(0)) await session.destroy().catch(() => {});
  await Promise.all(
    trackedRoomIds.splice(0).map((id) => deletePersistedRoom(id).catch(() => {})),
  );
});

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

// ─── 纯函数:auditActionEnumeration ─────────────────────────────

async function makePlayState(): Promise<GameState> {
  const 杀 = { id: 'kill-1', name: '杀', suit: '♠', color: '黑', rank: '7', type: '基本牌', subtype: '杀' } as const;
  const 闪 = { id: 'shan-1', name: '闪', suit: '♥', color: '红', rank: '2', type: '基本牌', subtype: '闪' } as const;
  const state = createGameState({
    players: [
      makePlayer({ index: 0, name: 'P0', hand: [杀.id], skills: ['回合管理'] }),
      makePlayer({ index: 1, name: 'P1', hand: [闪.id] }),
    ],
    cardMap: { [杀.id]: 杀, [闪.id]: 闪 },
    phase: '出牌',
    currentPlayerIndex: 0,
    turn: { round: 1, phase: '出牌', vars: {} },
  });
  await registerSkillsFromState(state);
  return state;
}

function confirmDef(skillId: string): SkillActionDef {
  return {
    skillId,
    ownerId: 0,
    actionType: 'use',
    label: skillId,
    prompt: { type: 'confirm', title: `${skillId}确认` },
  };
}

describe('auditActionEnumeration(纯函数)', () => {
  it('正常出牌状态零漂移,且审计不改动 state/view 与对象标识', async () => {
    resetBotActionCache();
    const state = await makePlayState();
    const skillActions = await botSkillActions(state, 0);
    const viewBefore = JSON.stringify(buildView(state, 0));
    const hand = state.players[0].hand;
    const handContent = [...hand];
    const equipment = state.players[0].equipment;
    const vars = state.players[0].vars;
    const cardMap = state.cardMap;
    const cardKeys = Object.keys(cardMap);
    const seq = state.seq;

    expect(auditActionEnumeration(state, 0, skillActions)).toEqual([]);

    expect(JSON.stringify(buildView(state, 0))).toBe(viewBefore);
    expect(state.players[0].hand).toBe(hand);
    expect(state.players[0].hand).toEqual(handContent);
    expect(state.players[0].equipment).toBe(equipment);
    expect(state.players[0].vars).toBe(vars);
    expect(state.cardMap).toBe(cardMap);
    expect(Object.keys(state.cardMap)).toEqual(cardKeys);
    expect(state.seq).toBe(seq);
  });

  it('未注册的 skillId → unknownAction', async () => {
    resetBotActionCache();
    const state = await makePlayState();
    const skillActions = await botSkillActions(state, 0);
    const drifts = auditActionEnumeration(state, 0, [...skillActions, confirmDef('未注册技能')]);
    expect(drifts).toEqual([
      {
        seat: 0,
        skillId: '未注册技能',
        actionType: 'use',
        action: '未注册技能:use',
        description: '发动【未注册技能】(未注册技能确认)',
        params: {},
        reason: 'unknownAction',
        kind: 'unknownAction',
      },
    ]);
  });

  it('注册了但 validate 拒绝 / 形状不合法 / validate 抛错 → rejected', async () => {
    resetBotActionCache();
    const state = await makePlayState();
    const skillActions = await botSkillActions(state, 0);
    registerAction(state, '注入拒绝', 0, 'use', () => '注入:引擎必拒', async () => {});
    registerAction(
      state,
      '注入形状',
      0,
      'use',
      () => null,
      async () => {},
      undefined,
      pObject({ foo: pString('foo') }),
    );
    registerAction(
      state,
      '注入抛错',
      0,
      'use',
      () => {
        throw new Error('boom');
      },
      async () => {},
    );

    const drifts = auditActionEnumeration(state, 0, [
      ...skillActions,
      confirmDef('注入拒绝'),
      confirmDef('注入形状'),
      confirmDef('注入抛错'),
    ]);
    const bySkill = new Map(drifts.map((d) => [d.skillId, d]));
    expect(drifts).toHaveLength(3);
    expect(bySkill.get('注入拒绝')).toMatchObject({
      seat: 0,
      action: '注入拒绝:use',
      kind: 'rejected',
      reason: '注入:引擎必拒',
      params: {},
    });
    expect(bySkill.get('注入形状')?.kind).toBe('rejected');
    expect(bySkill.get('注入形状')?.reason).toMatch(/^参数不合法:/);
    expect(bySkill.get('注入抛错')).toMatchObject({ kind: 'rejected', reason: 'invalid' });
  });

  it('preceding 未注册或 validate 拒绝 → precedingRejected;已注册无 rollback 仍放行', async () => {
    resetBotActionCache();
    const state = await makePlayState();
    const skillActions = await botSkillActions(state, 0);
    const transformDef: SkillActionDef = {
      skillId: '注入转化',
      ownerId: 0,
      actionType: 'transform',
      label: '注入转化',
      prompt: {
        type: 'useCardAndTarget',
        title: '视为使用杀',
        cardFilter: { filter: () => true, min: 1, max: 1 },
        targetFilter: { min: 1, max: 1, filter: () => true },
      },
      transform: (card) => ({ name: '杀', sourceCardId: card.id, fromSkill: '注入转化' }),
    };

    // 未注册:preceding 查不到 entry
    const unknownPreceding = auditActionEnumeration(state, 0, [...skillActions, transformDef]);
    expect(unknownPreceding).toHaveLength(1);
    expect(unknownPreceding[0]).toMatchObject({
      skillId: '杀',
      actionType: 'use',
      action: '杀:use',
      kind: 'precedingRejected',
      reason: 'precedingRejected',
    });

    // 注册后不再要求 rollback(状态快照是回滚唯一权威);preceding 按 validate 判定
    registerAction(state, '注入转化', 0, 'transform', () => null, async () => {});
    expect(auditActionEnumeration(state, 0, [...skillActions, transformDef])).toEqual([]);

    // preceding 自身的 validate 仍生效:拒绝 = precedingRejected
    unregisterActionEntry(state, '注入转化', 0, 'transform');
    registerAction(state, '注入转化', 0, 'transform', () => '注入:preceding 拒绝', async () => {});
    const rejected = auditActionEnumeration(state, 0, [...skillActions, transformDef]);
    expect(rejected).toHaveLength(1);
    expect(rejected[0]).toMatchObject({ kind: 'precedingRejected', reason: 'precedingRejected' });
  });

  it('真实转化技(武圣):含 preceding 的消息不误报,且不改动 state', async () => {
    resetBotActionCache();
    const 红闪 = { id: 'red-shan', name: '闪', suit: '♥', color: '红', rank: '5', type: '基本牌', subtype: '闪' } as const;
    const 黑杀 = { id: 'black-kill', name: '杀', suit: '♠', color: '黑', rank: '3', type: '基本牌', subtype: '杀' } as const;
    const state = createGameState({
      players: [
        makePlayer({ index: 0, name: 'P0', hand: [红闪.id, 黑杀.id], skills: ['武圣', '回合管理'] }),
        makePlayer({ index: 1, name: 'P1', hand: [] }),
      ],
      cardMap: { [红闪.id]: 红闪, [黑杀.id]: 黑杀 },
      phase: '出牌',
      currentPlayerIndex: 0,
      turn: { round: 1, phase: '出牌', vars: {} },
    });
    await registerSkillsFromState(state);
    const skillActions = await botSkillActions(state, 0);

    const actions = enumerateBotActions(buildView(state, 0), 0, skillActions);
    const transforms = actions.filter((a) => (a.message.preceding?.length ?? 0) > 0);
    expect(transforms.length).toBeGreaterThan(0);
    expect(transforms[0].message.params.cardId).toBe('red-shan#武圣');

    const viewBefore = JSON.stringify(buildView(state, 0));
    const hand = state.players[0].hand;
    const cardKeys = Object.keys(state.cardMap);
    const seq = state.seq;

    // preceding(武圣.transform)完整校验通过,主 action(杀.use)只查形状:不因影子牌尚未进手牌而误报
    expect(auditActionEnumeration(state, 0, skillActions)).toEqual([]);
    for (const action of transforms) expect(validateClientMessage(state, action.message)).toBeNull();
    // preceding 自身的业务校验仍生效:原料换成黑杀(非红牌)→ 拒绝
    const source = transforms[0].message;
    const firstPreceding = source.preceding?.[0];
    if (!firstPreceding) throw new Error('武圣转化动作未枚举出');
    const bad = {
      ...source,
      preceding: [{ ...firstPreceding, params: { cardId: 黑杀.id } }],
      params: { ...source.params, cardId: `${黑杀.id}#武圣` },
    };
    expect(validateClientMessage(state, bad)).toEqual({ kind: 'precedingRejected', reason: 'precedingRejected' });

    // 校验不执行任何 action:影子卡不留痕,手牌引用与内容、cardMap、视图、seq 全部不变
    expect(state.cardMap['red-shan#武圣']).toBeUndefined();
    expect(Object.keys(state.cardMap)).toEqual(cardKeys);
    expect(state.players[0].hand).toBe(hand);
    expect(state.players[0].hand).toEqual([红闪.id, 黑杀.id]);
    expect(JSON.stringify(buildView(state, 0))).toBe(viewBefore);
    expect(state.seq).toBe(seq);
  });
});

// ─── 会话:稳定点接入 + 限流 + 开关 ─────────────────────────────

class FakeSink implements ConnectionSink {
  messages: ServerMessage[] = [];
  send(message: ServerMessage): void {
    this.messages.push(message);
  }

  close(): void {}
  get isAlive(): boolean {
    return true;
  }
}

function makeRoom(players: Record<string, FakeSink>): Room {
  const room: Room = {
    id: `test-action-audit-${Math.random().toString(36).slice(2, 8)}`,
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

function makeNormalRoom(players: Record<string, FakeSink>): Room {
  const room = makeRoom(players);
  room.isDebug = false;
  room.maxPlayers = 2;
  room.seats = Object.keys(players);
  room.playerNames = new Map(Object.keys(players).map((id) => [id, id]));
  room.config = { ...room.config, gameMode: '1v1' };
  return room;
}

function getState(session: GameSession): GameState {
  return (session as unknown as { state: GameState }).state;
}

function auditIdleSlot(session: GameSession): Promise<void> | null {
  return (session as unknown as { actionAuditOnIdle: Promise<void> | null }).actionAuditOnIdle;
}

async function settleAudit(session: GameSession): Promise<void> {
  for (let i = 0; i < 200 && auditIdleSlot(session) !== null; i++) await sleep(5);
  await sleep(10);
}

async function startSession(): Promise<{
  session: GameSession;
  state: GameState;
  logger: LoggerSpy;
}> {
  const sink = new FakeSink();
  const session = new GameSession(makeRoom({ p0: sink }), true, 42);
  trackedSessions.push(session);
  (session as unknown as { viewCheckEnabled: boolean }).viewCheckEnabled = false;
  const logger = spyLogger(session);
  await session.startGame(4);
  const state = getState(session);
  for (let i = 0; i < 300 && state.pendingSlots.size === 0; i++) await sleep(10);
  await settleAudit(session);
  return { session, state, logger };
}

/** 普通房(非 debug):验证默认采样与 SGS_ACTION_AUDIT 环境变量语义。 */
async function startNormalSession(): Promise<{
  session: GameSession;
  state: GameState;
  logger: LoggerSpy;
}> {
  const session = new GameSession(
    makeNormalRoom({ h0: new FakeSink(), h1: new FakeSink() }),
    false,
    42,
  );
  trackedSessions.push(session);
  const logger = spyLogger(session);
  expect(await session.startGame()).toBe(true);
  const state = getState(session);
  for (let i = 0; i < 300 && state.pendingSlots.size === 0; i++) await sleep(10);
  await settleAudit(session);
  return { session, state, logger };
}

async function tickActionAudit(session: GameSession): Promise<void> {
  (session as unknown as { scheduleActionAudit: () => void }).scheduleActionAudit();
  for (let i = 0; i < 100 && auditIdleSlot(session) !== null; i++) await Promise.resolve();
}

async function withActionAuditEnv<T>(
  value: string | undefined,
  fn: () => Promise<T>,
): Promise<T> {
  const prev = process.env.SGS_ACTION_AUDIT;
  if (value === undefined) delete process.env.SGS_ACTION_AUDIT;
  else process.env.SGS_ACTION_AUDIT = value;
  try {
    return await fn();
  } finally {
    if (prev === undefined) delete process.env.SGS_ACTION_AUDIT;
    else process.env.SGS_ACTION_AUDIT = prev;
  }
}

async function lordPickFirstCandidate(session: GameSession, state: GameState): Promise<void> {
  const lordSlot = [...state.pendingSlots.values()][0];
  const lordAtom = lordSlot.atom as { target: number; candidates: Array<{ name: string }> };
  const result = await session.handleAction('p0', {
    skillId: '系统规则',
    actionType: '选将',
    ownerId: lordAtom.target,
    params: { character: lordAtom.candidates[0].name },
    baseSeq: state.seq,
  });
  expect(result.accepted).toBe(true);
  for (let i = 0; i < 300 && state.pendingSlots.size < 3; i++) await sleep(10);
}

describe('session:动作枚举审计', () => {
  it('稳定点自动审计:枚举漂移记 error 一次,同 key 限流', async () => {
    const { session, state, logger } = await startSession();
    expect(logger.error).not.toHaveBeenCalled();

    // 注入漂移:非主公座次的 选将 action 未注册,但枚举器仍按 candidates 枚举出选将动作
    for (const seat of [1, 2, 3]) unregisterActionEntry(state, '系统规则', seat, '选将');

    await lordPickFirstCandidate(session, state);
    await vi.waitFor(() => expect(logger.error).toHaveBeenCalled(), { timeout: 3000 });
    await sleep(60);
    expect(logger.error).toHaveBeenCalledTimes(1);
    const [message, payload] = logger.error.mock.calls[0] as [string, Record<string, unknown>];
    expect(message).toContain('动作枚举漂移');
    expect(payload.action).toBe('系统规则:选将');
    expect(payload.kind).toBe('unknownAction');
    expect(payload.reason).toBe('unknownAction');
    expect([1, 2, 3]).toContain(payload.seat);
    expect(typeof payload.description).toBe('string');
    expect(payload.params).toEqual({ character: expect.any(String) });
    expect(typeof payload.seq).toBe('number');

    // 限流:再调一次稳定点审计,同一 skillId:actionType:reason 不再重复记
    (session as unknown as { scheduleActionAudit: () => void }).scheduleActionAudit();
    await sleep(60);
    expect(logger.error).toHaveBeenCalledTimes(1);
  }, 15000);

  it('SGS_ACTION_AUDIT=0:不调度审计,不记漂移', async () => {
    const prev = process.env.SGS_ACTION_AUDIT;
    process.env.SGS_ACTION_AUDIT = '0';
    let session: GameSession;
    let state: GameState;
    let logger: LoggerSpy;
    try {
      ({ session, state, logger } = await startSession());
      for (const seat of [1, 2, 3]) unregisterActionEntry(state, '系统规则', seat, '选将');
      await lordPickFirstCandidate(session, state);
      await sleep(100);
      expect(logger.error).not.toHaveBeenCalled();
      expect(auditIdleSlot(session)).toBeNull();
    } finally {
      if (prev === undefined) delete process.env.SGS_ACTION_AUDIT;
      else process.env.SGS_ACTION_AUDIT = prev;
    }
    expect(state.players.every((p) => p.character !== '' || p.index !== 0)).toBe(true);
  }, 15000);

  it('普通房默认采样:每 ACTION_AUDIT_SAMPLE_EVERY 个稳定点审计一次,resetActionAudit 重置计数', async () => {
    await withActionAuditEnv(undefined, async () => {
      const { session } = await startNormalSession();
      const audit = vi.fn(async () => {});
      const internal = session as unknown as {
        auditStablePoint: (state: GameState) => Promise<void>;
        resetActionAudit: () => void;
      };
      internal.auditStablePoint = audit;
      internal.resetActionAudit();

      for (let i = 0; i < ACTION_AUDIT_SAMPLE_EVERY - 1; i++) await tickActionAudit(session);
      expect(audit).not.toHaveBeenCalled();

      await tickActionAudit(session);
      expect(audit).toHaveBeenCalledTimes(1);

      for (let i = 0; i < ACTION_AUDIT_SAMPLE_EVERY - 1; i++) await tickActionAudit(session);
      expect(audit).toHaveBeenCalledTimes(1);
      await tickActionAudit(session);
      expect(audit).toHaveBeenCalledTimes(2);

      // 非整轮中途重置:计数与游标一并归零(再数满一轮才触发)
      for (let i = 0; i < 5; i++) await tickActionAudit(session);
      internal.resetActionAudit();
      for (let i = 0; i < ACTION_AUDIT_SAMPLE_EVERY - 1; i++) await tickActionAudit(session);
      expect(audit).toHaveBeenCalledTimes(2);
      await tickActionAudit(session);
      expect(audit).toHaveBeenCalledTimes(3);
    });
  }, 15000);

  it('SGS_ACTION_AUDIT=1 普通房每个稳定点全量审计;在途审计单槽合并', async () => {
    await withActionAuditEnv('1', async () => {
      const { session } = await startNormalSession();
      let release!: () => void;
      const pending = new Promise<void>((r) => {
        release = r;
      });
      const audit = vi.fn(() => pending);
      const internal = session as unknown as {
        auditStablePoint: (state: GameState) => Promise<void>;
        resetActionAudit: () => void;
      };
      internal.auditStablePoint = audit;
      internal.resetActionAudit();

      const schedule = (): void =>
        (session as unknown as { scheduleActionAudit: () => void }).scheduleActionAudit();
      schedule();
      expect(audit).toHaveBeenCalledTimes(1);
      // 在途审计未结束:后续稳定点只合并到同一槽,不另起
      schedule();
      schedule();
      expect(audit).toHaveBeenCalledTimes(1);
      release();
      for (let i = 0; i < 100 && auditIdleSlot(session) !== null; i++) await Promise.resolve();
      expect(auditIdleSlot(session)).toBeNull();

      // 槽释放后每个稳定点都审计
      await tickActionAudit(session);
      expect(audit).toHaveBeenCalledTimes(2);
      await tickActionAudit(session);
      expect(audit).toHaveBeenCalledTimes(3);
    });
  }, 15000);

  it('debug 房默认每个稳定点全量审计;SGS_ACTION_AUDIT=0 优先完全关闭', async () => {
    await withActionAuditEnv(undefined, async () => {
      const { session } = await startSession();
      const audit = vi.fn(async () => {});
      const internal = session as unknown as {
        auditStablePoint: (state: GameState) => Promise<void>;
        resetActionAudit: () => void;
      };
      internal.auditStablePoint = audit;
      internal.resetActionAudit();
      for (let i = 0; i < 3; i++) await tickActionAudit(session);
      expect(audit).toHaveBeenCalledTimes(3);

      process.env.SGS_ACTION_AUDIT = '0';
      internal.resetActionAudit();
      for (let i = 0; i < 3; i++) await tickActionAudit(session);
      expect(audit).toHaveBeenCalledTimes(3);
      expect(auditIdleSlot(session)).toBeNull();
    });
  }, 15000);
});

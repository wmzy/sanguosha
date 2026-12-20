// tests/server/broadcast-coalescing.test.ts
// session.onStateChange 合批(src/server/session.ts attachStateListener / queueFlush /
// flushStateChanges):一次 dispatch 的 execute 链连续跑几十个 atom,期间每个 atom 的通知只
// 置脏标记,在引擎稳定点(active run 归零:挂起在 PendingSlot 上或整条链结束)排一次微任务
// flush,统一广播/持久化/审计/胜负检查。
//   (a) 一次「出杀 → 对方超时不出闪 → 伤害结算 → 出牌窗口重建」过程中 onStateChange 触发
//       N(>10) 次,而 broadcastNewState / checkGameOver 只按批执行个位数次。
//   (b) await handleAction() 返回时 FakeSink 已收到本次动作产生的全部 event(含 pending),
//       之后无迟到广播。
//   (c) pending 创建后只让出一个微任务(无宏任务延迟)FakeSink 已收到 pending 快照。
//   (d) destroy() / resetToLobby() 后排队的 flush 被丢弃(不发消息、不抛错、不调 checkGameOver)。
//   (e) preceding 被拒回滚时不产生半成品广播;dispatch preceding 缓冲期撞上已排队的 flush
//       时挂起而不广播中间态,缓冲结束后补排一次广播。
//   (f) debug 档(viewCheckEnabled)逐 atom 影子对账保留在通知点:每次通知逐 viewer 对账、
//       能定位漂移,不随合并降到每批一次。
import { afterEach, describe, expect, it, vi } from 'vitest';
import '../../src/engine/atoms';
import { fireTimeout } from '../../src/engine/index';
import * as engineIndex from '../../src/engine/index';
import { notifyStateChange } from '../../src/engine/core/notify';
import { registerAction } from '../../src/engine/core/skill';
import { pObject, pString } from '../../src/engine/util/paramSchema';
import { diffViewConsistency } from '../../src/engine/view/consistency';
import { applyServerMessage } from '../../src/client/headless/viewMaintainer';
import { GameSession } from '../../src/server/session';
import { deletePersistedRoom } from '../../src/server/persistence';
import type { Room } from '../../src/server/room';
import type { Card, ClientMessage, GameState, GameView } from '../../src/engine/types';
import type { ServerMessage } from '../../src/server/protocol';
import type { ConnectionSink } from '../../src/server/connection';

const trackedRoomIds: string[] = [];
const trackedSessions: GameSession[] = [];
afterEach(async () => {
  for (const session of trackedSessions.splice(0)) {
    const state = internals(session).state;
    if (state) for (const slot of state.pendingSlots.values()) slot.pause();
    await session.destroy().catch(() => {});
  }
  await Promise.all(
    trackedRoomIds.splice(0).map((id) => deletePersistedRoom(id).catch(() => {})),
  );
  vi.restoreAllMocks();
});

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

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
    id: `test-coalesce-${Math.random().toString(36).slice(2, 8)}`,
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

const PLAYERS = ['p0', 'p1', 'p2', 'p3'] as const;
type PlayerId = (typeof PLAYERS)[number];

interface Fixture {
  session: GameSession;
  state: GameState;
  sinks: Record<PlayerId, FakeSink>;
}

interface SessionInternals {
  state: GameState | null;
  viewCheckEnabled: boolean;
  baselineSent: Set<string>;
  lastBroadcastSeq: number;
  flushQueued: boolean;
  flushDeferred: boolean;
  resetViewShadows: () => void;
  broadcastNewState: () => void;
  runAction: (playerId: string, action: ClientMessage) => Promise<{ accepted: boolean; reason?: string }>;
  logger: {
    debug: ReturnType<typeof vi.fn>;
    info: ReturnType<typeof vi.fn>;
    warn: ReturnType<typeof vi.fn>;
    error: ReturnType<typeof vi.fn>;
    err: ReturnType<typeof vi.fn>;
  };
}

const internals = (session: GameSession): SessionInternals =>
  session as unknown as SessionInternals;

async function waitFor(cond: () => boolean, label: string): Promise<void> {
  for (let i = 0; i < 500 && !cond(); i++) await sleep(5);
  if (!cond()) throw new Error(`等待超时: ${label}`);
}

const playWindowSlot = (state: GameState) =>
  [...state.pendingSlots.values()].find((s) => (s.atom as { type?: string }).type === '出牌窗口');

async function pickCharacter(session: GameSession, state: GameState, seat: number): Promise<void> {
  const slot = state.pendingSlots.get(seat);
  if (!slot) throw new Error(`seat ${seat} 无选将 slot`);
  const candidate = (slot.atom as { candidates: Array<{ name: string }> }).candidates[0].name;
  const result = await session.handleAction('p0', {
    skillId: '系统规则',
    actionType: '选将',
    ownerId: seat,
    params: { character: candidate },
    baseSeq: state.seq,
  });
  expect(result.accepted).toBe(true);
}

async function setupGame(opts: { viewCheck?: boolean } = {}): Promise<Fixture> {
  const sinks = Object.fromEntries(PLAYERS.map((p) => [p, new FakeSink()])) as Record<
    PlayerId,
    FakeSink
  >;
  const room = makeRoom(sinks);
  const session = new GameSession(room, true, 42);
  trackedSessions.push(session);
  internals(session).viewCheckEnabled = opts.viewCheck ?? false;
  await session.startGame(4);
  const state = internals(session).state!;
  await waitFor(() => state.pendingSlots.size > 0, '主公选将 pending');
  const lordAtom = [...state.pendingSlots.values()][0].atom as { target: number };
  await pickCharacter(session, state, lordAtom.target);
  await waitFor(() => state.pendingSlots.size >= PLAYERS.length - 1, '并行选将 pending');
  for (const seat of [...state.pendingSlots.keys()]) await pickCharacter(session, state, seat);
  // 推进到出牌窗口:开局 execute 续体途中若有技能触发询问,超时 = 不发动,逐轮清掉。
  for (let i = 0; i < 60 && !playWindowSlot(state); i++) {
    await fireTimeout(state);
    await sleep(5);
  }
  expect(playWindowSlot(state)).toBeTruthy();
  await sleep(10); // 等到达窗口那一批通知的 flush 完成
  return { session, state, sinks };
}

/** 从牌堆取一张指定牌名的牌入手牌(只改手牌归属,不造新卡,牌唯一归属不变量保持)。 */
function takeFromDeckToHand(state: GameState, name: string, seat: number): string {
  const idx = state.zones.deck.findIndex((id) => state.cardMap[id]?.name === name);
  if (idx < 0) throw new Error(`牌堆中找不到 ${name}`);
  const [cardId] = state.zones.deck.splice(idx, 1);
  state.players[seat].hand.push(cardId);
  return cardId;
}

/** 绕过事件流改状态后重建基线:清 sink 消息、重置影子与已发水位、给全部玩家重发 initialView。 */
function rebaseline(fx: Fixture): void {
  const s = internals(fx.session);
  for (const sink of Object.values(fx.sinks)) sink.messages.length = 0;
  s.baselineSent.clear();
  s.lastBroadcastSeq = fx.state.seq;
  s.resetViewShadows();
  s.broadcastNewState();
}

/** 按客户端 applyServerMessage 同一实现折叠 sink 收到的全部消息。 */
function foldClientView(sink: FakeSink): GameView {
  let view: GameView | null = null;
  let seq = 0;
  for (const msg of sink.messages) {
    const res = applyServerMessage(view, seq, msg);
    view = res.view;
    seq = res.lastSeq;
  }
  if (!view) throw new Error('sink 未收到 initialView');
  return view;
}

function expectClientViewsConsistent(fx: Fixture): void {
  PLAYERS.forEach((playerId, viewer) => {
    const folded = foldClientView(fx.sinks[playerId]);
    expect(
      diffViewConsistency(folded, fx.state, viewer),
      `${playerId} 折叠视图与 buildView(state, ${viewer}) 不一致`,
    ).toEqual([]);
  });
}

const messageCounts = (fx: Fixture): Record<PlayerId, number> =>
  Object.fromEntries(PLAYERS.map((p) => [p, fx.sinks[p].messages.length])) as Record<PlayerId, number>;

function killMessage(attacker: number, target: number, cardId: string, baseSeq: number): ClientMessage {
  return {
    skillId: '杀',
    actionType: 'use',
    ownerId: attacker,
    params: { cardId, targets: [target] },
    baseSeq,
  };
}

describe('session.onStateChange 微任务合并', () => {
  it('(a)(b) 出杀→超时不出闪→伤害→出牌窗口重建:通知 N>10 合并为个位数批次;handleAction 返回时广播已完成', async () => {
    const fx = await setupGame();
    const { session, state, sinks } = fx;
    const attacker = (playWindowSlot(state)!.atom as { player: number }).player;
    const target = (attacker + 1) % 4;
    const killId = takeFromDeckToHand(state, '杀', attacker);
    takeFromDeckToHand(state, '闪', target);
    rebaseline(fx);
    const healthBefore = state.players[target].health;

    let notifies = 0;
    const origOnChange = state.onStateChange!;
    state.onStateChange = () => {
      notifies += 1;
      origOnChange();
    };
    const broadcastSpy = vi.spyOn(internals(session), 'broadcastNewState');
    const gameOverSpy = vi.spyOn(engineIndex, 'checkGameOver');

    const before = messageCounts(fx);
    const result = await session.handleAction('p0', killMessage(attacker, target, killId, state.seq));
    expect(result.accepted).toBe(true);

    // 等待型 slot 已创建:对 target 的请求闪
    const dodgeSlot = state.pendingSlots.get(target);
    expect(dodgeSlot?.atom.type).toBe('询问闪');

    // (b) handleAction 返回时 target sink 已收到含该 pending 的 event;其余 sink 已收到本次动作 event
    const newTargetMsgs = sinks[`p${target}` as PlayerId].messages.slice(before[`p${target}` as PlayerId]);
    const pendingEnv = newTargetMsgs.find(
      (m) =>
        m.type === 'event' &&
        m.pending !== undefined &&
        m.pending !== null &&
        m.pending.atom?.type === '询问闪' &&
        m.pending.target === target,
    );
    expect(pendingEnv).toBeTruthy();
    for (const playerId of PLAYERS) {
      const fresh = sinks[playerId].messages.slice(before[playerId]);
      expect(fresh.some((m) => m.type === 'event'), `${playerId} 未收到本次动作的 event`).toBe(true);
    }
    // 返回后没有迟到的广播
    const atReturn = messageCounts(fx);
    await sleep(20);
    expect(messageCounts(fx)).toEqual(atReturn);
    // 客户端折叠视图与权威 buildView 逐 viewer 一致(含 pending 投影)
    expectClientViewsConsistent(fx);
    const afterHandleAction = {
      notifies,
      broadcasts: broadcastSpy.mock.calls.length,
      gameOvers: gameOverSpy.mock.calls.length,
    };
    expect(afterHandleAction.notifies).toBeGreaterThan(5);
    expect(afterHandleAction.broadcasts).toBe(afterHandleAction.gameOvers);
    expect(afterHandleAction.broadcasts).toBeLessThan(afterHandleAction.notifies / 2);

    // 对方超时不出闪 → 伤害结算 → 出牌窗口重建
    await fireTimeout(state);
    await waitFor(() => playWindowSlot(state) !== undefined, '出牌窗口重建');
    await sleep(20);

    expect(state.players[target].health).toBe(healthBefore - 1);
    expect(playWindowSlot(state)).toBeTruthy();
    const totalBroadcasts = broadcastSpy.mock.calls.length;
    const totalGameOvers = gameOverSpy.mock.calls.length;
    expect(notifies).toBeGreaterThan(10);
    expect(totalBroadcasts).toBe(totalGameOvers);
    // 合并后按批:广播次数是通知数的零头且个位数
    expect(totalBroadcasts).toBeLessThan(notifies / 2);
    expect(totalBroadcasts).toBeLessThan(10);
    // 整段结束后客户端视图仍与权威一致
    expectClientViewsConsistent(fx);
  }, 30000);

  it('(c) pending 创建后只让出一个微任务(无宏任务)客户端已收到 pending 快照', async () => {
    const fx = await setupGame();
    const { session, state, sinks } = fx;
    const attacker = (playWindowSlot(state)!.atom as { player: number }).player;
    const target = (attacker + 1) % 4;
    const killId = takeFromDeckToHand(state, '杀', attacker);
    takeFromDeckToHand(state, '闪', target);
    rebaseline(fx);

    const pendingPromise = session.handleAction('p0', killMessage(attacker, target, killId, state.seq));
    // 只用微任务推进到 pending 创建(不引入任何宏任务)
    let microtasks = 0;
    while (!state.pendingSlots.has(target) && microtasks < 100) {
      await Promise.resolve();
      microtasks += 1;
    }
    expect(state.pendingSlots.has(target)).toBe(true);
    expect(microtasks).toBeLessThan(100);
    // pending 创建后再让一个微任务(微任务队列 FIFO:flush 微任务在这一拍内执行)
    await Promise.resolve();
    const hasPending = sinks[`p${target}` as PlayerId].messages.some(
      (m) =>
        m.type === 'event' &&
        m.pending !== undefined &&
        m.pending !== null &&
        m.pending.atom?.type === '询问闪' &&
        m.pending.target === target,
    );
    expect(hasPending).toBe(true);
    const result = await pendingPromise;
    expect(result.accepted).toBe(true);
  }, 20000);

  it('(d) destroy() 后排队的 flush 被丢弃:不发消息、不抛错、不调 checkGameOver', async () => {
    const fx = await setupGame();
    const { session, state } = fx;
    const broadcastSpy = vi.spyOn(internals(session), 'broadcastNewState');
    const gameOverSpy = vi.spyOn(engineIndex, 'checkGameOver');
    const countsBefore = messageCounts(fx);

    // 同步通知(引擎 notifyStateChange)→ 排队 flush 微任务
    notifyStateChange(state);
    expect(internals(session).flushQueued).toBe(true);
    // 同 tick 内销毁
    await session.destroy();
    const afterDestroy = messageCounts(fx);
    await sleep(20);
    expect(messageCounts(fx)).toEqual(afterDestroy);
    expect(afterDestroy).toEqual(countsBefore);
    expect(broadcastSpy).not.toHaveBeenCalled();
    expect(gameOverSpy).not.toHaveBeenCalled();
  }, 20000);

  it('(d) resetToLobby() 后排队的 flush 被丢弃:不广播旧局、不调 checkGameOver', async () => {
    const fx = await setupGame();
    const { session, state, sinks } = fx;
    const broadcastSpy = vi.spyOn(internals(session), 'broadcastNewState');
    const gameOverSpy = vi.spyOn(engineIndex, 'checkGameOver');

    notifyStateChange(state);
    expect(internals(session).flushQueued).toBe(true);
    session.resetToLobby();
    expect(internals(session).state).toBeNull();
    // resetToLobby 自身发一条 game_reset(不经 broadcastNewState)
    const countsAfterReset = messageCounts(fx);
    for (const playerId of PLAYERS) {
      const resetMsgs = sinks[playerId].messages.filter((m) => m.type === 'game_reset');
      expect(resetMsgs.length).toBe(1);
    }
    await sleep(20);
    expect(messageCounts(fx)).toEqual(countsAfterReset);
    for (const playerId of PLAYERS) {
      // 旧局排队 flush 被丢弃:没有新增 event/initialView
      const nonReset = sinks[playerId].messages.filter(
        (m) => m.type === 'event' || m.type === 'initialView',
      );
      const leaked = nonReset.some((m) => m.type === 'event' && m.seq > state.seq);
      expect(leaked).toBe(false);
    }
    expect(broadcastSpy).not.toHaveBeenCalled();
    expect(gameOverSpy).not.toHaveBeenCalled();
  }, 20000);

  it('(e) preceding 被拒回滚:不产生半成品广播;缓冲期撞上已排队 flush 时挂起并在回滚后只广播一次终态', async () => {
    const fx = await setupGame();
    const { session, state, sinks } = fx;
    const attacker = (playWindowSlot(state)!.atom as { player: number }).player;
    const sourceId = takeFromDeckToHand(state, '杀', attacker);
    rebaseline(fx);
    // 预热:把「牌从牌堆挪入手牌」的 cardMapSync 发布在取快照前结清,避免测试自己那次
    // notifyStateChange 顺带把 seq 推进。
    notifyStateChange(state);
    await Promise.resolve();
    await sleep(5);

    // 注入带 rollback 的转化类 preceding:execute 直接 mutate(加影子牌入手牌+cardMap),
    // 主 action(杀,目标为自己 → 引擎必拒)失败后由 rollback 撤销。
    const shadowId = `${sourceId}#注入转化`;
    registerAction(
      state,
      '注入转化',
      attacker,
      'transform',
      () => null,
      async (st, params) => {
        const source = String(params.cardId);
        const card = { ...st.cardMap[source], id: `${source}#注入转化`, shadowOf: source } as Card;
        st.cardMap[card.id] = card;
        st.players[attacker].hand.push(card.id);
      },
      async (st) => {
        st.players[attacker].hand = st.players[attacker].hand.filter((id) => id !== shadowId);
        delete st.cardMap[shadowId];
      },
      pObject({ cardId: pString('cardId') }),
    );
    const rejectedMsg: ClientMessage = {
      skillId: '杀',
      actionType: 'use',
      ownerId: attacker,
      params: { cardId: shadowId, targets: [attacker] },
      baseSeq: state.seq,
      preceding: [{ skillId: '注入转化', actionType: 'transform', params: { cardId: sourceId } }],
    };
    const handBefore = [...state.players[attacker].hand];
    const seqBefore = state.seq;

    // 制造竞态:先同步通知排队一个 flush 微任务,再在同一 tick 内同步进入 dispatch:
    // dispatch 同步置 state.viewBuffering = true 并在 preceding 的 await 处让出 → 该 flush
    // 微任务在缓冲期内运行。若不做守卫,会把「影子牌已入手牌」的中间态广播出去。
    const originalBroadcast = internals(session).broadcastNewState;
    const broadcastedHasShadow: boolean[] = [];
    const broadcastSpy = vi
      .spyOn(internals(session), 'broadcastNewState')
      .mockImplementation(() => {
        broadcastedHasShadow.push(
          Object.prototype.hasOwnProperty.call(state.cardMap, shadowId) ||
            state.players[attacker].hand.includes(shadowId),
        );
        originalBroadcast.call(session);
      });
    broadcastSpy.mockClear();
    broadcastedHasShadow.length = 0;

    notifyStateChange(state); // 排队 flush 微任务
    expect(internals(session).flushQueued).toBe(true);
    const pendingAction = internals(session).runAction('p0', rejectedMsg);
    // 此时 dispatch 已同步进入 preceding 缓冲期,状态含影子牌(半成品)
    expect(state.viewBuffering).toBe(true);
    expect(state.players[attacker].hand).toContain(shadowId);
    // 让排队的 flush 微任务在缓冲期内运行:必须挂起而不是广播
    await Promise.resolve();
    expect(internals(session).flushDeferred).toBe(true);
    expect(broadcastSpy).not.toHaveBeenCalled();

    const result = await pendingAction;
    expect(result.accepted).toBe(false);
    expect(result.reason).not.toBe('unknownAction');
    expect(result.reason).not.toBe('precedingRejected');
    await sleep(20);

    // 回滚完成:状态恢复原样,只补排一次广播,且广播时已无影子牌
    expect(state.players[attacker].hand).toEqual(handBefore);
    expect(state.cardMap[shadowId]).toBeUndefined();
    expect(state.seq).toBe(seqBefore);
    expect(state.viewBuffering).toBe(false);
    expect(broadcastSpy).toHaveBeenCalledTimes(1);
    expect(broadcastedHasShadow).toEqual([false]);
    // 客户端从未收到影子牌相关消息
    for (const playerId of PLAYERS) {
      const leaked = sinks[playerId].messages.some((m) => JSON.stringify(m).includes(shadowId));
      expect(leaked, `${playerId} 收到被回滚的半成品消息`).toBe(false);
    }
    // 攻击者收到拒绝;客户端折叠视图与权威 buildView 一致
    expect(sinks.p0.messages.some((m) => m.type === 'actionRejected')).toBe(true);
    expectClientViewsConsistent(fx);
  }, 20000);

  it('(f) debug 档(viewCheckEnabled)影子对账仍逐通知(逐 atom)执行,能定位漂移', async () => {
    const fx = await setupGame({ viewCheck: true });
    const { session, state } = fx;
    const loggerSpy = {
      debug: vi.fn(),
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
      err: vi.fn(),
    };
    internals(session).logger = loggerSpy;
    const attacker = (playWindowSlot(state)!.atom as { player: number }).player;
    const target = (attacker + 1) % 4;
    const killId = takeFromDeckToHand(state, '杀', attacker);
    takeFromDeckToHand(state, '闪', target);
    rebaseline(fx);
    // 让影子在 rebaseline 之后被一次通知建立起来(首次通知只 resetShadow 不对账)
    notifyStateChange(state);
    await Promise.resolve();
    loggerSpy.error.mockClear();

    let notifies = 0;
    const origOnChange = state.onStateChange!;
    state.onStateChange = () => {
      notifies += 1;
      origOnChange();
    };
    const checkSpy = vi.spyOn(internals(session) as unknown as { checkViewShadow: (v: number, s: GameState) => void }, 'checkViewShadow');
    checkSpy.mockClear();
    await session.handleAction('p0', killMessage(attacker, target, killId, state.seq));
    // 每次通知都逐 viewer 对账(4 个座次),不是每批一次
    expect(notifies).toBeGreaterThan(5);
    expect(checkSpy.mock.calls.length).toBe(notifies * PLAYERS.length);
    expect(loggerSpy.error).not.toHaveBeenCalled();

    // 逐 atom 定位:静默改状态(绕过事件流)后下一次通知即报漂移,且对每个 viewer 立即对账
    state.players[attacker].hand.push(
      (() => {
        const idx = state.zones.deck.findIndex((id) => state.cardMap[id]?.name === '闪');
        const [id] = state.zones.deck.splice(idx, 1);
        return id;
      })(),
    );
    const errorsBefore = loggerSpy.error.mock.calls.length;
    notifyStateChange(state);
    await Promise.resolve();
    expect(loggerSpy.error.mock.calls.length - errorsBefore).toBeGreaterThanOrEqual(PLAYERS.length);
    const messages = loggerSpy.error.mock.calls.map((c) => String(c[0]));
    expect(messages.some((m) => m.includes('视图一致性漂移'))).toBe(true);
  }, 20000);
});

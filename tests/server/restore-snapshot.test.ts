// tests/server/restore-snapshot.test.ts
// 服务端快照恢复的验收:
//   1) timeoutSec=2:恢复后出牌窗口按剩余时间超时、回合推进;新日志时间戳为相对毫秒;
//   2) timeoutSec=0:恢复后立即 checkAfkSeats,座次不被误转 AI(relative now 未跳成 epoch);
//   3) 快照时刻开着的选将询问恢复后仍开着,且是可正常回应的活询问;
//   4) 执行链中途 onStateChange 不落盘;稳定点合并落盘,快照可经 until 重放且摘要一致。
// 每条都走「落盘(immediate)→ loadRoom → restoreFromLog → restoreState(快照元信息)」,
// 与 app.ts 启动恢复同一路径。
import { describe, it, expect, afterEach } from 'vitest';
import '../../src/engine/atoms';
import { GameSession } from '../../src/server/session';
import { normalizeRoomConfig } from '../../src/server/protocol';
import { createRoomShell, deleteRoom, type Room } from '../../src/server/room';
import {
  _pendingWriteCount,
  deletePersistedRoom,
  flushPendingWrites,
  loadRoom,
  restoreFromLog,
  saveRoom,
  type PersistedRoom,
} from '../../src/server/persistence';
import { diffRestoredState, whenIdle } from '../../src/engine/index';
import { beginRun } from '../../src/engine/core/run-tracker';
import type { GameState } from '../../src/engine/types';
import type { ConnectionSink } from '../../src/server/connection';

class FakeSink implements ConnectionSink {
  readonly isAlive = true;
  send(): void {}
  close(): void {}
}

const trackedRooms: string[] = [];
const trackedSessions: GameSession[] = [];

afterEach(async () => {
  for (const session of trackedSessions.splice(0)) {
    await session.destroy().catch(() => {});
  }
  for (const id of trackedRooms.splice(0)) {
    deleteRoom(id);
    await deletePersistedRoom(id).catch(() => {});
  }
  await flushPendingWrites().catch(() => {});
});

/** 2 人桌(timeoutSec 指定):房主 h0 / 玩家 h1 都在线。 */
function makeRoom(timeoutSec: number): Room {
  const room = createRoomShell(
    {
      name: '快照恢复测试',
      maxPlayers: 2,
      hostId: 'h0',
      roomType: 'quick',
      config: normalizeRoomConfig({ timeoutSec }),
      players: new Map<string, ConnectionSink>([
        ['h0', new FakeSink()],
        ['h1', new FakeSink()],
      ]),
      playerNames: new Map([
        ['h0', '房主'],
        ['h1', '玩家2'],
      ]),
    },
    { seats: ['h0', 'h1'] },
  );
  trackedRooms.push(room.id);
  return room;
}

function track(session: GameSession): GameSession {
  trackedSessions.push(session);
  return session;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitFor(pred: () => boolean, ms: number): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (pred()) return true;
    await sleep(10);
  }
  return pred();
}

function seatPlayerId(session: GameSession, seat: number): string {
  for (const pid of ['h0', 'h1']) {
    if (session.getSeatOf(pid) === seat) return pid;
  }
  throw new Error(`座次 ${seat} 没有对应玩家`);
}

function pendingEntries(state: GameState, type: string): Array<[number, GameState['pendingSlots'] extends Map<number, infer S> ? S : never]> {
  return [...state.pendingSlots.entries()].filter(
    ([, s]) => (s.atom as { type?: string }).type === type,
  );
}

/** 通过 session 驱动交互式选将(座次→playerId 走真实映射,与线上路径一致)。 */
async function driveCharSelect(session: GameSession): Promise<void> {
  const state = session.getState()!;
  for (let guard = 0; guard < 200; guard++) {
    const entry = pendingEntries(state, '选将询问')[0];
    if (!entry) {
      if (state.players.every((p) => p.character)) return;
      await sleep(10);
      continue;
    }
    const [seat, slot] = entry;
    const atom = slot.atom as { candidates: Array<{ name: string }> };
    const pid = seatPlayerId(session, seat);
    const res = await session.handleAction(pid, {
      skillId: '系统规则',
      actionType: '选将',
      ownerId: seat,
      params: { character: atom.candidates[0].name },
      baseSeq: state.seq,
    });
    expect(res.accepted).toBe(true);
  }
  throw new Error('选将未完成');
}

/** 落盘快照(immediate)后读回,模拟一次「进程重启前」的权威快照。 */
async function snapshot(room: Room, session: GameSession): Promise<PersistedRoom> {
  const state = session.getState()!;
  await saveRoom(
    room.id,
    {
      roomName: room.name,
      maxPlayers: room.maxPlayers,
      hostId: room.hostId,
      // 与 session.persistAsync 同形:debug 取 session 自身的 debug 标志(本测试为非调试房)
      debug: false,
      seats: room.seats,
      botSeats: [],
    },
    state,
    session.getGameLog()!,
    /* immediate */ true,
  );
  const persisted = await loadRoom(room.id);
  expect(persisted).not.toBeNull();
  return persisted!;
}

/** 与 app.ts 启动恢复同路径:restoreFromLog → restoreState(带快照元信息)。 */
async function resume(room: Room, persisted: PersistedRoom): Promise<GameSession> {
  const session = track(new GameSession(room, false, 99));
  await session.restoreState(
    restoreFromLog(persisted),
    persisted.actionLog,
    persisted.botSeats,
    persisted.snapshotAtMs !== undefined
      ? { atMs: persisted.snapshotAtMs, pending: persisted.pending ?? [] }
      : undefined,
  );
  return session;
}

function botSeatsOf(session: GameSession): Set<number> {
  return (session as unknown as { botSeats: Set<number> }).botSeats;
}

describe('服务端快照恢复:时间线 / 挂机判定', () => {
  it('timeoutSec=2:恢复后残留的出牌窗口定时器重挂并超时,回合推进;新日志时间戳为相对毫秒', async () => {
    const room = makeRoom(2);
    const session1 = track(new GameSession(room, false, 99));
    expect(await session1.startGame()).toBe(true);
    const state1 = session1.getState()!;
    await driveCharSelect(session1);
    expect(await waitFor(() => pendingEntries(state1, '出牌窗口').length > 0, 5000)).toBe(true);
    const persisted = await snapshot(room, session1);
    const windowTarget = persisted.pending!.find((p) => p.atom.type === '出牌窗口')!.target;
    const lastLogTs = persisted.actionLog[persisted.actionLog.length - 1].timestamp;
    await session1.destroy();

    const session2 = await resume(room, persisted);
    const state2 = session2.getState()!;
    // 快照时刻开着的出牌窗口仍在(旧实现会在末尾退出前把它按超时处理掉)
    expect(pendingEntries(state2, '出牌窗口').map(([t]) => t)).toEqual([windowTarget]);
    // 重放结果与快照摘要一致(含 pending 计时投影)
    expect(
      diffRestoredState(
        { state: persisted.state, pending: persisted.pending!, actionLog: persisted.actionLog },
        state2,
      ),
    ).toBeNull();
    // startedAt 重定基为 epoch 量纲,而相对时间连续(未跳成 epoch)
    expect(state2.startedAt).toBeGreaterThan(1_000_000_000_000);
    const relativeAtResume = state2.clock.now() - state2.startedAt;
    expect(relativeAtResume).toBeGreaterThanOrEqual(lastLogTs);
    expect(relativeAtResume).toBeLessThan(lastLogTs + 60_000);

    // 真实定时器已重挂:窗口按快照剩余时长(约 2s)后超时 → 阶段结束/弃牌询问/回合推进
    // 的超时链条依次展开(每步各 2s),最终 currentPlayerIndex 换人。旧实现换时钟后
    // 无重挂,窗口停在这里永不超时。
    const started = Date.now();
    expect(
      await waitFor(() => state2.currentPlayerIndex !== windowTarget, 12_000),
    ).toBe(true);
    const elapsed = Date.now() - started;
    expect(elapsed).toBeGreaterThanOrEqual(1000);

    // 新日志条目时间戳 = 相对毫秒(不是 epoch 量纲)且不早于重放前最后一条
    const nextSeat = state2.currentPlayerIndex;
    const endRes = await session2.handleAction(seatPlayerId(session2, nextSeat), {
      skillId: '回合管理',
      actionType: 'end',
      ownerId: nextSeat,
      params: {},
      baseSeq: state2.seq,
    });
    expect(endRes.accepted).toBe(true);
    const newLogTs = state2.actionLog[state2.actionLog.length - 1].timestamp;
    expect(newLogTs).toBeGreaterThanOrEqual(lastLogTs);
    expect(newLogTs).toBeLessThan(60_000);
  }, 30_000);

  it('timeoutSec=0:恢复后立即挂机扫描,座次不被误转 AI', async () => {
    const room = makeRoom(0);
    const session1 = track(new GameSession(room, false, 99));
    expect(await session1.startGame()).toBe(true);
    const state1 = session1.getState()!;
    await driveCharSelect(session1);
    // timeoutSec=0:回合内询问(如 裸衣/弃牌)会一直等玩家 —— 快照时它仍开着
    expect(await waitFor(() => state1.pendingSlots.size > 0, 5000)).toBe(true);
    const persisted = await snapshot(room, session1);
    await session1.destroy();

    const session2 = await resume(room, persisted);
    const state2 = session2.getState()!;
    const bots = botSeatsOf(session2);
    expect([...bots]).toEqual([]);
    const relativeNow = state2.clock.now() - state2.startedAt;
    expect(relativeNow).toBeLessThan(60_000);
    // slot 计时也是同一相对时间基准(旧实现 startedAt 停在 0,now 是 epoch 量级)
    for (const slot of state2.pendingSlots.values()) {
      expect(slot.startTime).toBeLessThan(60_000);
      expect(relativeNow - slot.startTime).toBeLessThan(180_000);
    }
    // 立即执行一次挂机扫描(私有不变量):无操作时长按相对时间算 < 3 分钟 → 不转 AI
    (session2 as unknown as { checkAfkSeats(): void }).checkAfkSeats();
    expect([...bots]).toEqual([]);
  }, 30_000);
});

describe('服务端快照恢复:询问保真 / 稳定点落盘', () => {
  it('timeoutSec=0:快照时刻开着的选将询问恢复后仍开着且可回应', async () => {
    const room = makeRoom(0);
    const session1 = track(new GameSession(room, false, 99));
    expect(await session1.startGame()).toBe(true);
    const state1 = session1.getState()!;
    // 主公还没选将:选将询问(阻塞型)正处于打开状态
    expect(await waitFor(() => pendingEntries(state1, '选将询问').length > 0, 5000)).toBe(true);
    const persisted = await snapshot(room, session1);
    expect(persisted.pending!.some((p) => p.atom.type === '选将询问')).toBe(true);
    await session1.destroy();

    const session2 = await resume(room, persisted);
    const state2 = session2.getState()!;
    // 旧实现的末尾强制超时会把它按超时处理掉(自动选将、推进开局)
    const slot = pendingEntries(state2, '选将询问')[0];
    expect(slot).toBeDefined();
    expect(state2.players.every((p) => !p.character)).toBe(true);
    expect(
      diffRestoredState(
        { state: persisted.state, pending: persisted.pending!, actionLog: persisted.actionLog },
        state2,
      ),
    ).toBeNull();

    // 恢复出的询问是活的:原样回应即可完成选将
    const [seat, liveSlot] = slot;
    const candidates = (liveSlot.atom as { candidates: Array<{ name: string }> }).candidates;
    const res = await session2.handleAction(seatPlayerId(session2, seat), {
      skillId: '系统规则',
      actionType: '选将',
      ownerId: seat,
      params: { character: candidates[0].name },
      baseSeq: state2.seq,
    });
    expect(res.accepted).toBe(true);
    expect(state2.players[seat].character).toBe(candidates[0].name);
  }, 30_000);

  it('执行链中途 onStateChange 不落盘;稳定点合并落盘后快照经 until 重放摘要一致', async () => {
    const room = makeRoom(30);
    const session = track(new GameSession(room, false, 99));
    expect(await session.startGame()).toBe(true);
    const state = session.getState()!;
    await driveCharSelect(session);
    await flushPendingWrites();
    expect(_pendingWriteCount()).toBe(0);

    // 执行链中途(有 active run):onStateChange 只记脏标记,不构造快照
    const endRun = beginRun(state);
    state.onStateChange!();
    expect(_pendingWriteCount()).toBe(0);
    // 稳定点:合并的那一次补落盘由 whenIdle 后的补写完成
    endRun();
    await whenIdle(state);
    expect(await waitFor(() => _pendingWriteCount() > 0, 2000)).toBe(true);
    await flushPendingWrites();

    const persisted = (await loadRoom(room.id))!;
    expect(persisted.snapshotAtMs).toBeGreaterThanOrEqual(0);
    expect(persisted.pending).toBeDefined();

    const session2 = await resume(room, persisted);
    const state2 = session2.getState()!;
    expect(
      diffRestoredState(
        { state: persisted.state, pending: persisted.pending!, actionLog: persisted.actionLog },
        state2,
      ),
    ).toBeNull();
  }, 30_000);
});

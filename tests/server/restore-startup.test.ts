// tests/server/restore-startup.test.ts
// 启动恢复主循环(restorePersistedRooms)的失败隔离:
//   · 有效记录:重放成功 → 注册 session;
//   · 日志末尾含必拒条目:恢复抛错 → 不注册 session、不删持久化文件(保留分歧现场),
//     且不中断同批其余房间的恢复;
//   · 旧格式记录(无 snapshotAtMs/pending):照常恢复(快照校验是新增的,不能成为硬门槛)。
// listPersistedRooms 被 mock 限定为测试房间,避免主循环扫到 data/rooms 下的真实对局文件。
import { describe, it, expect, afterEach, vi } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import '../../src/engine/atoms';
import { GameSession } from '../../src/server/session';
import { normalizeRoomConfig } from '../../src/server/protocol';
import { createRoomShell, deleteRoom } from '../../src/server/room';
import { gameSessions } from '../../src/server/registry';
import type { ConnectionSink } from '../../src/server/connection';
import type { ActionLogEntry } from '../../src/engine/types';

const { mockedRoomIds } = vi.hoisted(() => ({ mockedRoomIds: [] as string[] }));

vi.mock('../../src/server/persistence', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/server/persistence')>();
  return { ...actual, listPersistedRooms: async () => [...mockedRoomIds] };
});

// 必须在 vi.mock 之后(提升后仍在模块顶层):app 拿到的是被 mock 的 persistence 模块。
import { deletePersistedRoom, flushPendingWrites, loadRoom, saveRoom } from '../../src/server/persistence';
import { restorePersistedRooms } from '../../src/server/app';

const trackedRooms: string[] = [];

afterEach(async () => {
  for (const id of [...mockedRoomIds]) {
    const session = gameSessions.get(id);
    if (session) await session.destroy().catch(() => {});
    gameSessions.delete(id);
  }
  mockedRoomIds.length = 0;
  for (const id of trackedRooms.splice(0)) {
    deleteRoom(id);
    await deletePersistedRoom(id).catch(() => {});
  }
  await flushPendingWrites().catch(() => {});
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** 造一份可持久化的快照:独立调试房的 state/actionLog(选将阶段,含一个打开的询问)。 */
async function makeSnapshotSource(): Promise<{ state: import('../../src/engine/types').GameState; log: ActionLogEntry[] }> {
  const room = createRoomShell(
    {
      name: '快照来源',
      maxPlayers: 2,
      hostId: null,
      roomType: 'quick',
      isDebug: true,
      config: normalizeRoomConfig({ timeoutSec: 2 }),
      players: new Map<string, ConnectionSink>(),
    },
    { seats: [null, null] },
  );
  const session = new GameSession(room, true, 99);
  expect(await session.startGame(2)).toBe(true);
  const state = session.getState()!;
  for (let i = 0; i < 200 && state.pendingSlots.size === 0; i++) await sleep(10);
  expect(state.pendingSlots.size).toBeGreaterThan(0);
  const log = [...session.getGameLog()!];
  // 来源房间只是夹具:停掉 slot 定时器后销毁(销毁会删它自己的持久化文件,不回写快照)
  for (const slot of state.pendingSlots.values()) slot.pause();
  await session.destroy();
  deleteRoom(room.id);
  return { state, log };
}

async function writeRoom(roomId: string, state: import('../../src/engine/types').GameState, log: ActionLogEntry[]): Promise<void> {
  await saveRoom(
    roomId,
    {
      roomName: `恢复测试 ${roomId}`,
      maxPlayers: 2,
      hostId: null,
      debug: false,
      seats: [null, null],
      botSeats: [],
    },
    state,
    log,
    /* immediate */ true,
  );
}

function newRoomId(suffix: string): string {
  // 与真实 roomId 同形(6 位大写字母数字);后缀保证同批房间互不相同
  const id = `RST${suffix}`;
  trackedRooms.push(id);
  mockedRoomIds.push(id);
  return id;
}

describe('启动恢复主循环:失败隔离', () => {
  it('必拒日志条目的房间恢复失败(保留文件),同批其余有效房间照常恢复', async () => {
    const { state, log } = await makeSnapshotSource();
    const validId = newRoomId('A1');
    const brokenId = newRoomId('B2');
    const legacyId = newRoomId('C3');
    await writeRoom(validId, state, log);
    // 末尾追加一条必拒条目(旧实现 restore 静默丢弃 → 恢复成错位对局)
    const badEntry: ActionLogEntry = {
      id: String(log.length),
      timestamp: 0,
      message: { skillId: '不存在的技能', actionType: 'use', ownerId: 0, params: {}, baseSeq: 0 },
      baseSeq: 0,
    };
    await writeRoom(brokenId, state, [...log, badEntry]);
    await writeRoom(legacyId, state, log);
    // 旧格式:去掉新增的快照元信息字段
    const legacyPath = join(process.cwd(), 'data', 'rooms', `${legacyId}.json`);
    const legacyRaw = JSON.parse(readFileSync(legacyPath, 'utf8')) as Record<string, unknown>;
    delete legacyRaw['snapshotAtMs'];
    delete legacyRaw['pending'];
    writeFileSync(legacyPath, JSON.stringify(legacyRaw));

    await restorePersistedRooms();

    // 有效房间:session 恢复,重放到快照时刻(选将询问仍开着,不被迫超时)
    const valid = gameSessions.get(validId);
    expect(valid).toBeDefined();
    const validState = valid!.getState()!;
    expect(validState.players.every((p) => !p.character)).toBe(true);
    expect(
      [...validState.pendingSlots.values()].some(
        (s) => (s.atom as { type?: string }).type === '选将询问',
      ),
    ).toBe(true);
    // 失败房间:没有 session,但持久化文件保留(待排查)
    expect(gameSessions.get(brokenId)).toBeUndefined();
    expect(await loadRoom(brokenId)).not.toBeNull();
    // 旧格式房间:无快照元信息也照常恢复
    expect(gameSessions.get(legacyId)).toBeDefined();
  }, 60_000);
});

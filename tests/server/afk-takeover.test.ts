// tests/server/afk-takeover.test.ts
// 连续超时 → AI 托管;玩家手动操作 → 交回真人。
import { describe, it, expect, afterEach } from 'vitest';
import '../../src/engine/atoms';
import { GameSession, AFK_TIMEOUT_THRESHOLD } from '../../src/server/session';
import { normalizeRoomConfig } from '../../src/server/protocol';
import { createRoomShell, deleteRoom } from '../../src/server/room';
import type { Room } from '../../src/server/room';
import type { ConnectionSink } from '../../src/server/connection';

class FakeSink implements ConnectionSink {
  readonly isAlive = true;
  send(): void {}
  close(): void {}
}

const tracked: string[] = [];
afterEach(() => {
  for (const id of tracked.splice(0)) deleteRoom(id);
});

function makeRoom(): Room {
  const room: Room = createRoomShell(
    {
      name: 'afk 测试',
      maxPlayers: 2,
      hostId: 'h0',
      roomType: 'quick',
      config: normalizeRoomConfig({ gameMode: '1v1', timeoutSec: 30 }),
      players: new Map([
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
  tracked.push(room.id);
  return room;
}

function botSeatsOf(session: GameSession): Set<number> {
  return (session as unknown as { botSeats: Set<number> }).botSeats;
}

describe('挂机托管', () => {
  it('连续超时达到阈值 → 该座次 AI 托管;玩家手动操作 → 交回', async () => {
    const session = new GameSession(makeRoom(), false, 99);
    try {
      expect(await session.startGame()).toBe(true);
      const state = session.getState()!;
      const seat = session.getSeatOf('h0');
      expect(seat).toBeDefined();
      const bots = botSeatsOf(session);
      expect(bots.has(seat!)).toBe(false);

      state.onPendingTimeout?.(seat!);
      expect(bots.has(seat!)).toBe(false); // 仅 1 次:未达阈值

      for (let i = 1; i < AFK_TIMEOUT_THRESHOLD; i++) state.onPendingTimeout?.(seat!);
      expect(bots.has(seat!)).toBe(true);

      // 真人手动操作(即使该动作因当前窗口不合法被拒)即交回
      const res = await session.handleAction('h0', {
        skillId: '系统规则',
        actionType: '选将',
        ownerId: seat!,
        params: { character: '刘备' },
        baseSeq: state.seq,
      });
      expect(typeof res.accepted).toBe('boolean');
      expect(bots.has(seat!)).toBe(false);
    } finally {
      await session.destroy();
    }
  }, 20_000);
});

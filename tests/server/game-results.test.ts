// tests/server/game-results.test.ts
// 玩家级战绩:胜负阵营推导(纯函数) + DB 写入/聚合/历史。
import { describe, it, expect, afterAll } from 'vitest';
import { eq } from 'drizzle-orm';
import { createGameState } from '../../src/engine/types';
import { makePlayer } from '../engine-harness';
import { buildGameResultRows, getUserGameHistory, getUserGameStats, recordGameResults } from '../../src/server/gameResults';
import { getSharedDb, initSharedDb, closeSharedDb } from '../../src/server/dbStore';
import { gameResults, users } from '../../src/db/schema';

describe('buildGameResultRows', () => {
  it('按胜者阵营判胜负,bot 座位不入库', () => {
    const state = createGameState({
      players: [
        makePlayer({ index: 0, name: '主公', identity: '主公', character: '刘备' }),
        makePlayer({ index: 1, name: '忠臣', identity: '忠臣', character: '关羽' }),
        makePlayer({ index: 2, name: '反贼', identity: '反贼', character: '张飞' }),
        makePlayer({ index: 3, name: '内奸', identity: '内奸', character: '貂蝉' }),
        makePlayer({ index: 4, name: 'AI·5', character: '曹操' }), // bot:不在 playerSeatIndex
      ],
      cardMap: {},
      phase: '出牌',
      currentPlayerIndex: 0,
    });
    const rows = buildGameResultRows({
      state,
      winnerSeat: 0,
      roomId: 'r1',
      roomName: '测试房',
      gameStartedAt: 1700000000000,
      playerSeatIndex: new Map([
        ['u0', 0],
        ['u1', 1],
        ['u2', 2],
        ['u3', 3],
      ]),
      now: 1800000000000,
    });
    expect(rows).toHaveLength(4);
    expect(rows.map((r) => r.winner)).toEqual([true, true, false, false]);
    expect(rows[0].id).toBe('r1:1700000000000:0');
    expect(rows.find((r) => r.userId === 'u4')).toBeUndefined();
    // 对局上下文:总座次 5、其中 1 个 bot 座次(不在 playerSeatIndex)
    expect(rows[0].playerCount).toBe(5);
    expect(rows[0].botCount).toBe(1);
    expect(rows[0].gameMode).toBe('身份局');
  });

  it('无身份(异常局面)不产生战绩', () => {
    const state = createGameState({
      players: [makePlayer({ index: 0, name: 'P0' }), makePlayer({ index: 1, name: 'P1' })],
      cardMap: {},
      phase: '出牌',
      currentPlayerIndex: 0,
    });
    const rows = buildGameResultRows({
      state,
      winnerSeat: 0,
      roomId: 'r1',
      roomName: '测试房',
      gameStartedAt: 1,
      playerSeatIndex: new Map([['u0', 0]]),
      now: 2,
    });
    expect(rows).toEqual([]);
  });
});

describe('战绩 DB 聚合', () => {
  const userId = `stats-test-${process.pid}`;
  let ownDb = false;

  afterAll(async () => {
    const db = getSharedDb();
    if (db) {
      await db.db.delete(gameResults).where(eq(gameResults.userId, userId));
      await db.db.delete(users).where(eq(users.id, userId));
    }
    if (ownDb) await closeSharedDb();
  });

  it('写入后统计胜率并按时间倒序返回历史', async () => {
    if (!getSharedDb()) {
      await initSharedDb(':memory:');
      ownDb = true;
    }
    const db = getSharedDb()!;
    await db.db.insert(users).values({
      id: userId,
      username: userId,
      passwordHash: null,
      displayName: 'Stats Test',
      avatarUrl: null,
      provider: 'local',
      githubId: null,
      createdAt: 1,
      updatedAt: 1,
    });
    await recordGameResults([
      {
        id: `${userId}:a`,
        userId,
        roomId: 'r1',
        roomName: '旧局',
        seat: 0,
        identity: '主公',
        character: '刘备',
        winner: true,
        playedAt: 1000,
      },
      {
        id: `${userId}:b`,
        userId,
        roomId: 'r2',
        roomName: '新局',
        seat: 1,
        identity: '反贼',
        character: '张飞',
        winner: false,
        playedAt: 2000,
      },
      {
        id: `${userId}:c`,
        userId,
        roomId: 'r3',
        roomName: '人机局',
        seat: 0,
        identity: '主公',
        character: '孙权',
        winner: true,
        gameMode: '1v1',
        playerCount: 2,
        botCount: 1,
        playedAt: 3000,
      },
    ]);
    // 幂等:重复写入同一 id 不产生重复行
    await recordGameResults([
      {
        id: `${userId}:a`,
        userId,
        roomId: 'r1',
        roomName: '旧局',
        seat: 0,
        identity: '主公',
        character: '刘备',
        winner: true,
        playedAt: 1000,
      },
    ]);

    const stats = await getUserGameStats(userId);
    expect(stats).toEqual({
      games: 3,
      wins: 2,
      losses: 1,
      winRate: 66.7,
      pvp: { games: 2, wins: 1, losses: 1, winRate: 50 },
      vsBot: { games: 1, wins: 1, losses: 0, winRate: 100 },
    });
    const history = await getUserGameHistory(userId, 10);
    expect(history.map((h) => h.roomName)).toEqual(['人机局', '新局', '旧局']);
    expect(history[0]).toMatchObject({ winner: true, gameMode: '1v1', playerCount: 2, botCount: 1 });
    expect(history[1].winner).toBe(false);
  });

  it('游客行(playerId 无 users 记录)被过滤,真人行仍入库(quick 房外键安全)', async () => {
    if (!getSharedDb()) {
      await initSharedDb(':memory:');
      ownDb = true;
    }
    const db = getSharedDb()!;
    await db.db.insert(users).values({
      id: userId,
      username: userId,
      passwordHash: null,
      displayName: 'Stats Test',
      avatarUrl: null,
      provider: 'local',
      githubId: null,
      createdAt: 1,
      updatedAt: 1,
    }).onConflictDoNothing();
    await recordGameResults([
      {
        id: `${userId}:guest`,
        userId: 'guest-player-without-account',
        roomId: 'r-guest',
        roomName: '游客局',
        seat: 0,
        identity: '主公',
        character: '刘备',
        winner: true,
        playedAt: 4000,
      },
      {
        id: `${userId}:real-after-guest`,
        userId,
        roomId: 'r-real',
        roomName: '真人局',
        seat: 0,
        identity: '主公',
        character: '刘备',
        winner: true,
        playedAt: 5000,
      },
    ]);
    const history = await getUserGameHistory(userId, 10);
    expect(history.some((h) => h.roomName === '游客局')).toBe(false);
    expect(history.some((h) => h.roomName === '真人局')).toBe(true);
  });
});

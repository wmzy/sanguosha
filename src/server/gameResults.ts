// src/server/gameResults.ts — 玩家级对局战绩(写入 + 查询)。
//
// 仅记录普通房间(normal)的正常终局;quick/debug 房与中断终局不入库。
// bot 座位不在 playerSeatIndex 中,天然跳过。
import { desc, eq } from 'drizzle-orm';
import { getSharedDb } from './dbStore';
import { gameResults, type GameResultInsert } from '../db/schema';
import type { GameState, Identity } from '../engine/types';

export interface GameResultStats {
  games: number;
  wins: number;
  losses: number;
  /** 胜率百分比(0-100,保留一位小数) */
  winRate: number;
}

export interface GameResultItem {
  roomId: string;
  roomName: string;
  seat: number;
  identity: string | null;
  character: string;
  winner: boolean;
  playedAt: number;
}

type Camp = 'lord' | 'rebel' | 'renegade';

/** 身份 → 胜负阵营。无身份(非身份局/异常)返回 undefined。 */
function campOf(identity: Identity | undefined): Camp | undefined {
  switch (identity) {
    case '主公':
    case '忠臣':
      return 'lord';
    case '反贼':
      return 'rebel';
    case '内奸':
      return 'renegade';
    default:
      return undefined;
  }
}

/**
 * 构造一局的战绩行(纯函数)。
 * @param playerSeatIndex playerId → 游戏座次;bot 座位不在其中(自动跳过)。
 */
export function buildGameResultRows(opts: {
  state: GameState;
  winnerSeat: number;
  roomId: string;
  roomName: string;
  gameStartedAt: number;
  playerSeatIndex: Map<string, number>;
  now: number;
}): GameResultInsert[] {
  const { state, winnerSeat, roomId, roomName, gameStartedAt, playerSeatIndex, now } = opts;
  const winningCamp = campOf(state.players[winnerSeat]?.identity);
  if (!winningCamp) return [];
  const rows: GameResultInsert[] = [];
  for (const [playerId, seat] of playerSeatIndex) {
    const p = state.players[seat];
    if (!p) continue;
    rows.push({
      // 幂等键:同一局同一座次重复写入(重试/恢复)不产生重复战绩
      id: `${roomId}:${gameStartedAt}:${seat}`,
      userId: playerId,
      roomId,
      roomName,
      seat,
      identity: p.identity ?? null,
      character: p.character,
      winner: campOf(p.identity) === winningCamp,
      playedAt: now,
    });
  }
  return rows;
}

/** 写入战绩(幂等;DB 未初始化时静默跳过)。 */
export async function recordGameResults(rows: GameResultInsert[]): Promise<void> {
  if (rows.length === 0) return;
  const db = getSharedDb();
  if (!db) return;
  await db.db.insert(gameResults).values(rows).onConflictDoNothing();
}

/** 玩家总战绩。 */
export async function getUserGameStats(userId: string): Promise<GameResultStats> {
  const db = getSharedDb();
  if (!db) return { games: 0, wins: 0, losses: 0, winRate: 0 };
  const rows = await db.db
    .select({ winner: gameResults.winner })
    .from(gameResults)
    .where(eq(gameResults.userId, userId));
  const games = rows.length;
  const wins = rows.reduce((n, r) => n + (r.winner ? 1 : 0), 0);
  return {
    games,
    wins,
    losses: games - wins,
    winRate: games > 0 ? Math.round((wins / games) * 1000) / 10 : 0,
  };
}

/** 最近对局(新→旧)。 */
export async function getUserGameHistory(userId: string, limit = 20): Promise<GameResultItem[]> {
  const db = getSharedDb();
  if (!db) return [];
  return db.db
    .select({
      roomId: gameResults.roomId,
      roomName: gameResults.roomName,
      seat: gameResults.seat,
      identity: gameResults.identity,
      character: gameResults.character,
      winner: gameResults.winner,
      playedAt: gameResults.playedAt,
    })
    .from(gameResults)
    .where(eq(gameResults.userId, userId))
    .orderBy(desc(gameResults.playedAt))
    .limit(Math.max(1, Math.min(limit, 100)));
}

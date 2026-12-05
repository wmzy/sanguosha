// src/server/gameResults.ts — 玩家级对局战绩(写入 + 查询)。
//
// 仅记录普通房间(normal)的正常终局;quick/debug 房与中断终局不入库。
// bot 座位不在 playerSeatIndex 中,天然跳过。
import { desc, eq, inArray } from 'drizzle-orm';
import { getSharedDb } from './dbStore';
import { gameResults, users, type GameResultInsert } from '../db/schema';
import type { GameState, Identity } from '../engine/types';

export interface GameResultBreakdown {
  games: number;
  wins: number;
  losses: number;
  /** 胜率百分比(0-100,保留一位小数) */
  winRate: number;
}

export interface GameResultStats extends GameResultBreakdown {
  /** 纯真人局(本局无 bot 座次) */
  pvp: GameResultBreakdown;
  /** 含 AI 补位/托管的对局 */
  vsBot: GameResultBreakdown;
}

export interface GameResultItem {
  roomId: string;
  roomName: string;
  seat: number;
  identity: string | null;
  character: string;
  winner: boolean;
  gameMode: string;
  playerCount: number;
  botCount: number;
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
  const playerCount = state.players.length;
  const botCount = Math.max(0, playerCount - playerSeatIndex.size);
  const gameMode = state.config?.mode ?? '身份局';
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
      gameMode,
      playerCount,
      botCount,
      playedAt: now,
    });
  }
  return rows;
}

/** 写入战绩(幂等;DB 未初始化时静默跳过)。
 *  仅写入真实账号:quick 房允许游客(playerId 无 users 行),直接插入会触发
 *  game_results.user_id → users.id 外键,整批失败(连真人玩家的战绩一起丢)。 */
export async function recordGameResults(rows: GameResultInsert[]): Promise<void> {
  if (rows.length === 0) return;
  const db = getSharedDb();
  if (!db) return;
  const ids = [...new Set(rows.map((r) => r.userId))];
  const known = await db.db.select({ id: users.id }).from(users).where(inArray(users.id, ids));
  const knownSet = new Set(known.map((r) => r.id));
  const filtered = rows.filter((r) => knownSet.has(r.userId));
  if (filtered.length === 0) return;
  await db.db.insert(gameResults).values(filtered).onConflictDoNothing();
}

/** 一组对局的胜率聚合。 */
function summarize(rows: ReadonlyArray<{ winner: boolean }>): GameResultBreakdown {
  const games = rows.length;
  const wins = rows.reduce((n, r) => n + (r.winner ? 1 : 0), 0);
  return {
    games,
    wins,
    losses: games - wins,
    winRate: games > 0 ? Math.round((wins / games) * 1000) / 10 : 0,
  };
}

/** 玩家总战绩 + 纯真人/含 AI 分项。 */
export async function getUserGameStats(userId: string): Promise<GameResultStats> {
  const db = getSharedDb();
  if (!db) {
    return {
      ...summarize([]),
      pvp: summarize([]),
      vsBot: summarize([]),
    };
  }
  const rows = await db.db
    .select({ winner: gameResults.winner, botCount: gameResults.botCount })
    .from(gameResults)
    .where(eq(gameResults.userId, userId));
  return {
    ...summarize(rows),
    pvp: summarize(rows.filter((r) => r.botCount === 0)),
    vsBot: summarize(rows.filter((r) => r.botCount > 0)),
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
      gameMode: gameResults.gameMode,
      playerCount: gameResults.playerCount,
      botCount: gameResults.botCount,
      playedAt: gameResults.playedAt,
    })
    .from(gameResults)
    .where(eq(gameResults.userId, userId))
    .orderBy(desc(gameResults.playedAt))
    .limit(Math.max(1, Math.min(limit, 100)));
}

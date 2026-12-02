// src/db/index.ts — DB 包:Drizzle schema + PGLite 客户端 + 迁移。

export type { DB } from './client';
export { createDB } from './client';
export { migrateDB } from './migrate';
export { rooms, gameResults } from './schema';
export type { GameResultInsert, GameResultRow, RoomInsert, RoomRow } from './schema';
export type { DBConfig, DBDriver } from './types';

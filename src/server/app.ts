// server/app.ts — 组合根。
// 共享状态→registry、REST 路由→rest、实时下行→sse(客户端上行全部走 REST,无 WS)。
// 本文件保留:Hono 实例 + 全局中间件 + 生命周期(闲置清理/启动恢复)。

import { Hono, type MiddlewareHandler } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { cors, requestLogger, errorHandler, rateLimit } from './middleware';
import { gameSessions } from './registry';
import { applyRestRoutes } from './rest';
import { applyAuthRoutes } from './auth/routes';
import { pruneExpiredSessions } from './auth/store';
import { GameSession } from './session';
import { createLogger } from './logger';
import { listPersistedRooms, loadRoom, deletePersistedRoom, restoreFromLog, isPersistedBuildCompatible, type PersistedRoom } from './persistence';
import { BUILD_ID } from './version';
import { normalizeRoomConfig } from './protocol';
import { getRoom, getAllRooms, createRoomShell, type Room } from './room';
import { cleanupIdleRooms, cleanupDisconnectedRooms } from './cleanup';
import { initRoomStore, loadAllRoomsFromDb } from './roomStore';
import { resetRoomToLobby } from './teardown';
import { sweepOrphanHistory } from './gameHistory';
import { pruneSnapshots } from './snapshot';
import { debugApiEnabled } from './debugApi';

const log = createLogger('app');

/** 请求体硬上限:此前无任何限制(任意 JSON 可吃满内存/磁盘,快照端点可无限落盘)。 */
const MAX_REQUEST_BODY_BYTES = 2 * 1024 * 1024;

const app = new Hono();
app.use('*', cors);
app.use('*', requestLogger);
app.use('*', rateLimit);
app.use(
  '/api/*',
  bodyLimit({
    maxSize: MAX_REQUEST_BODY_BYTES,
    onError: (c) => c.json({ error: '请求体过大' }, 413),
  }),
);
app.onError(errorHandler);

// 调试面(调试房/快照)环境开关:中间件必须先于路由注册。
// 生产默认关闭;SGS_DEBUG_API=1 显式开启。测试/开发(NODE_ENV != production)默认开启。
const debugGate: MiddlewareHandler = async (c, next) => {
  if (!debugApiEnabled()) return c.json({ error: '调试接口未启用' }, 404);
  await next();
};
for (const path of ['/api/debug-room', '/api/debug-room/*', '/api/snapshot', '/api/snapshot/*']) {
  app.use(path, debugGate);
}

// REST 路由注册到主 app 实例(中间件照常生效)
applyAuthRoutes(app);
applyRestRoutes(app);

const CLEANUP_INTERVAL_MS = 5 * 60 * 1000;
/** 无连接快速/debug 房间扫描间隔。
 *  与 TTL(60s)配合,实际回收延迟在 [TTL, TTL+间隔] 内。 */
const DISCONNECTED_ROOM_SCAN_MS = 30 * 1000;

/** 启动服务器生命周期副作用:闲置清理定时器 + 持久化房间恢复。
 *  必须由运行时入口(index.ts 独立运行 / vite-plugin configureServer dev 模式)显式调用。
 *  不能放在模块级: vite build 时加载 vite.config → import app 也会触发副作用,
 *  导致 build 进程意外启动游戏 session 并反复写持久化文件。 */
export async function startServerLifecycle(): Promise<void> {
  setInterval(() => {
    cleanupIdleRooms();
    // 过期会话清理:此前 pruneExpiredSessions 无任何调用方,而 MCP 每次启动自动注册
    // 新账号,sessions/users 只增不减。失败只记日志。
    void pruneExpiredSessions().catch((err) => log.err('pruneExpiredSessions failed', err));
  }, CLEANUP_INTERVAL_MS).unref();
  // 无连接快速/debug 房间回收(30s 扫描):unref 保证不阻止进程退出,
  // ssrLoadModule 环境下随 vite dev server 生命周期存续,无需显式 teardown。
  setInterval(() => {
    cleanupDisconnectedRooms();
  }, DISCONNECTED_ROOM_SCAN_MS).unref();
  await initRoomStore();
  await restoreNormalRoomsFromDb();
  await restorePersistedRooms().catch((err) => log.err('restorePersistedRooms failed', err));
  // 普通房间元数据存在但无可恢复对局时退回等待大厅。
  await downgradeStaleNormalRooms();
  cleanupIdleRooms();
  cleanupDisconnectedRooms();
  void sweepOrphanHistory(getAllRooms().map((r) => r.id)).catch((err) =>
    log.err('sweepOrphanHistory failed', err),
  );
  // 调试快照是旁路产物:过期目录随同一清理节奏回收(不阻塞启动)。
  void pruneSnapshots().catch((err) => log.err('pruneSnapshots failed', err));
}

/** 从 DB 恢复普通房间元数据。快闪房间不入库,无需恢复。
 *  普通房间(normal)的契约是「不自动销毁」:无论多旧都应恢复,仅在房主显式删除时移除。 */
async function restoreNormalRoomsFromDb(): Promise<void> {
  const rows = await loadAllRoomsFromDb();
  log.info(`启动恢复：发现 ${rows.length} 个普通房间记录`);
  for (const row of rows) {
    // 恢复路径字段与 DB 行逐字段对应:id/name/maxPlayers/status/hostId/isDebug/
    // config/passwordHash/playerNames 来自 DB;seats 全 null(DB schema 不存座次);
    // recentlyLeft 纯内存不持久化(重启恢复路径由 playerNames 覆盖)。
    createRoomShell(
      {
        name: row.name,
        maxPlayers: row.maxPlayers,
        hostId: row.hostId,
        roomType: 'normal',
        isDebug: row.isDebug,
        config: normalizeRoomConfig(row.config),
        passwordHash: row.passwordHash ?? null,
        playerNames: new Map(Object.entries(row.playerNames ?? {})),
      },
      {
        id: row.id,
        maxPlayers: row.maxPlayers,
        seats: Array(row.maxPlayers).fill(null),
        status: row.status as Room['status'],
      },
    );
    log.info(`恢复普通房间 ${row.id}（${row.name}，状态: ${row.status}）`);
  }
}

/** 将无活跃 session 的普通房间降级为"等待中"。
 *  导出供单元测试调用。
 *  涵盖「进行中」和「已结束」两种状态:房间在游戏中进程被 kill,或游戏结束后
 *  玩家未点击「再来一局」即重启 → DB 记录状态仍是进行中/已结束,但 data/rooms 下
 *  无对应 .json(或 .json 已被过期清理)→ restorePersistedRooms 不会创建 GameSession。
 *  不降级的话 getRoomList 的 hasSession 过滤会让它从房间列表消失,房主无法看到房间。 */
export async function downgradeStaleNormalRooms(): Promise<void> {
  const { getAllRooms } = await import('./room');
  // 用 getAllRooms(不过滤)而非 getRoomList:getRoomList 会过滤"非等待中且无 session"的房间,
  // 但本函数正是要降级这些房间。用 getRoomList 会跳过它们,导致死锁。
  const normalRooms = getAllRooms().filter((r) => r.roomType === 'normal');
  for (const room of normalRooms) {
    const roomId = room.id;
    if (gameSessions.has(roomId)) continue;
    if (room.status === '等待中') continue;
    const oldStatus = room.status;
    resetRoomToLobby(roomId);
    log.info(`降级普通房间 ${roomId}（无活跃 session,${oldStatus}→等待中）`);
  }
}

export async function restorePersistedRooms(): Promise<void> {
  const roomIds = await listPersistedRooms();
  log.info(`启动恢复：发现 ${roomIds.length} 个持久化房间`);
  // skill 注册表是 state-bound(WeakMap 外挂),每个房间的 state 自带独立注册表,
  // 无需启动时清理全局表。bootstrap 会为每个 state 注册各自的技能实例。
  // 清理超过 1 小时的游戏状态 .json(快速房间整体回收;普通房间仅删局内状态,
  // 房间元数据由 restoreNormalRoomsFromDb 从 DB 恢复,不受此影响)
  const now = Date.now();
  for (const roomId of roomIds) {
    try {
      const persisted = await loadRoom(roomId);
      if (!persisted) {
        // 文件损坏/格式不兼容:删除避免每次启动重复尝试
        log.info(`房间 ${roomId} 持久化文件无法解析,删除`);
        await deletePersistedRoom(roomId);
        continue;
      }
      await restoreOnePersistedRoom(roomId, persisted, now);
    } catch (err) {
      // 单房间恢复失败(重放被拒条目/摘要严格模式抛错等)不中断其余房间的恢复;
      // 保留持久化文件供排查(不再删除)——恢复失败说明重放与记录不一致,
      // 是待定位的分歧现场,下一次启动会再次报同一错误。
      log.err(`房间 ${roomId} 恢复失败，保留持久化文件供排查`, err);
    }
  }
}

/** 恢复单个持久化房间:过期判定 → 格式兼容 → config 重构 → existingRoom 复用/
 *  新建 Room → seats 覆盖 → GameSession 创建。各「跳过」分支删除持久化文件后
 *  return;抛错由 restorePersistedRooms 主循环兜底删除。now 由主循环统一传入,
 *  同批房间共用同一过期判定基准。 */
async function restoreOnePersistedRoom(
  roomId: string,
  persisted: PersistedRoom,
  now: number,
): Promise<void> {
  // 恢复 = 用当前代码重放 actionLog。构建标识不一致时引擎语义可能已变,
  // 重放会发散或抛错 → 放弃恢复并删除快照(普通房间由 DB 元数据降级回大厅)。
  if (!isPersistedBuildCompatible(persisted.engineBuildId, BUILD_ID)) {
    log.info(
      `跳过引擎构建不匹配的房间 ${roomId}（保存于 ${persisted.engineBuildId}，当前 ${BUILD_ID}）`,
    );
    await deletePersistedRoom(roomId);
    return;
  }
  const ONE_HOUR = 60 * 60 * 1000;
  // 用 startedAt(游戏开始时间)判定过期,不用文件 mtime:
  // restoreState 后 pending slot 定时器会反复触发 saveRoom 刷新 mtime,
  // 导致 mtime 永远是最近的,过期检查失效。
  // 旧数据/未开局测试房间 startedAt 可能为 0(默认值),回退用 savedAt
  // 判过期——否则这类房间永不过期,每次启动都被恢复成僵尸 session。
  const startedAt = persisted.state?.startedAt ?? 0;
  const refTime = startedAt || persisted.savedAt;
  if (refTime && now - refTime > ONE_HOUR) {
    const when = new Date(refTime).toISOString();
    log.info(`跳过过期房间 ${roomId}（${startedAt ? '游戏开始' : '保存'}: ${when}）`);
    await deletePersistedRoom(roomId);
    return;
  }
  const state = restoreFromLog(persisted);
  // 兼容新旧 GameState 格式
  if (!state.players || !Array.isArray(state.players)) {
    log.info(`房间 ${roomId} 数据格式不兼容,跳过`);
    await deletePersistedRoom(roomId);
    return;
  }
  // 从持久化 state.config 恢复房间配置;旧数据无 config 时用默认值
  const restoredConfig =
    state.config && typeof state.config.timeoutSec === 'number'
      ? {
          ...normalizeRoomConfig(undefined),
          timeoutSec: state.config.timeoutSec,
          name: persisted.roomName || `恢复-${roomId}`,
        }
      : { ...normalizeRoomConfig(undefined), name: persisted.roomName || `恢复-${roomId}` };
  // 如果房间已从 DB 恢复(normal 房间), 复用已存在的 Room 对象;
  // 否则新建 Room(quick 房间重启后丢失, 仅 JSON 游戏状态能恢复)
  // 从持久化数据恢复座次映射(playerId → seat index)。
  // 旧数据无 seats 字段时退回全 null(玩家无法重连,依赖安全网清理)。
  const restoredSeats = persisted.seats ?? Array(persisted.maxPlayers || state.players.length).fill(null);
  const existingRoom = getRoom(roomId);
  // 恢复路径字段与持久化 wrapper 逐字段对应:name/config/seats/maxPlayers/
  // hostId/isDebug 来自 .json;players/readyPlayers 等连接态重置为空;
  // passwordHash/playerNames 不持久化在 wrapper(quick 房),恢复为空值。
  // existingRoom(normal 房从 DB 恢复)时复用已存在的 Room 对象。
  const room: Room =
    existingRoom ??
    createRoomShell(
      {
        name: persisted.roomName || `恢复-${roomId}`,
        maxPlayers: persisted.maxPlayers || state.players.length,
        hostId: persisted.hostId,
        roomType: 'quick',
        isDebug: persisted.debug,
        config: restoredConfig,
      },
      {
        id: roomId,
        maxPlayers: persisted.maxPlayers || state.players.length,
        seats: restoredSeats,
        status: '进行中',
      },
    );
  // 复用 existingRoom(normal 房间从 DB 恢复)时,DB schema 不存 seats,
  // existingRoom.seats 是恢复时初始化的全 null 数组。必须用 .json 的 seats 覆盖,
  // 否则 GameSession 构造时从 room.seats 填充 playerNames 会得到空映射,
  // 玩家无法重连(session 存在但认不出任何 playerId)。
  if (existingRoom) {
    existingRoom.seats = restoredSeats;
    if (persisted.hostId !== undefined) existingRoom.hostId = persisted.hostId;
  }
  // 新建分支已由 createRoomShell 注册进 roomList(等价于原 addRoom)。
  const session = new GameSession(room, persisted.debug);
  // 新格式记录带快照元信息(快照时刻 + 当时 pending 投影):重放推进到快照时刻并做摘要校验;
  // 旧记录无 snapshotAtMs → 不比对、保持旧恢复行为。
  await session.restoreState(
    state,
    persisted.actionLog,
    persisted.botSeats,
    persisted.snapshotAtMs !== undefined
      ? { atMs: persisted.snapshotAtMs, pending: persisted.pending ?? [] }
      : undefined,
  );
  gameSessions.set(roomId, session);
  log.info(
    `恢复房间 ${roomId}（${state.players.length} 名玩家，${persisted.actionLog.length} 步操作）`,
  );
}

export { app };

// src/server/persistence.ts
import { mkdir, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { ROOMS_DATA_DIR } from './paths';
import { readJsonIfExists, unlinkIfExists } from './fsQuiet';
import { writeFileAtomic } from './fsAtomic';
import type { ActionLogEntry, GameState } from '../engine/types';
import { RealClock } from '../engine/core/clock';
import { projectPendingSlots, type PendingSlotProjection } from '../engine/core/state-digest';
import { register as registerLifecycle } from './resourceRegistry';
import { createRoomSerialChain } from './serialChain';
import { isSafeRoomId } from './safeId';
import { createLogger, normalizeError } from './logger';
import { BUILD_ID } from './version';
// 函数级循环依赖(persistence→eventJournal→snapshot→persistence):所有交叉引用均在
// 函数体内调用,模块求值期无访问,ESM 下安全。详见 eventJournal.ts 头部注释。
import { removeEventJournal } from './eventJournal';

const log = createLogger('persistence');

const DEBOUNCE_MS = 1000;
const pendingTimers = new Map<string, ReturnType<typeof setTimeout>>();
/** debounce 中各房间待写的快照:已是稳定点序列化好的 JSON(见 saveRoom),定时器只负责写盘。 */
const pendingWrappers = new Map<string, string>();

/** 每房间所有快照写入、flush 与删除共享一条串行链(错误抛给调用方)。 */
const { chains: roomChains, enqueue: enqueueRoom } = createRoomSerialChain('roomChains');
/** 墓碑:正在删除的 roomId。阻止 debounce 回调和 saveRoom 在删除后重新写盘。 */
const deletedRoomIds = new Set<string>();

registerLifecycle('roomChains', roomChains, () => {
  roomChains.clear();
});
registerLifecycle('pendingTimers', pendingTimers, () => {
  for (const timer of pendingTimers.values()) {
    clearTimeout(timer);
  }
  pendingTimers.clear();
});

registerLifecycle('pendingWrappers', pendingWrappers, () => {
  pendingWrappers.clear();
});

export interface PlayerConfig {
  name: string;
  characterId: string;
  role: string;
}

interface PersistedWrapper {
  roomName: string;
  maxPlayers: number;
  hostId: string | null;
  debug: boolean;
  /** 座次→playerId 映射,用于重启后恢复玩家重连。旧数据无此字段时为 undefined。 */
  seats?: (string | null)[];
  players: PlayerConfig[];
  seed: number;
  actionLog: ActionLogEntry[];
  state: GameState;
  savedAt: number;
  /** 写入该快照的引擎构建标识(见 version.ts BUILD_ID)。旧数据无此字段。 */
  engineBuildId?: string;
  /** botFill 补位的游戏座次(重启恢复后继续由服务端 AI 接管)。旧数据无此字段。 */
  botSeats?: number[];
  /** 快照时刻(相对 startedAt 的毫秒)。恢复时把重放推进到该时刻(restore 的 until)。 */
  snapshotAtMs?: number;
  /** 快照时刻仍开着的 pending slot 纯数据投影(pendingSlots 实体含函数,不可持久化)。 */
  pending?: PendingSlotProjection[];
}

async function ensureDir(): Promise<void> {
  await mkdir(ROOMS_DATA_DIR, { recursive: true });
}

function filePath(roomId: string): string {
  // 与 eventJournal/gameHistory 同一白名单(单一来源 safeId):拒绝路径穿越/特殊字符。
  // 非法 roomId 直接抛错 → 落盘/删除被拒,不允许越界文件名触盘。
  if (!isSafeRoomId(roomId)) {
    throw new Error(`拒绝为非法 roomId 生成持久化路径: ${roomId}`);
  }
  return join(ROOMS_DATA_DIR, `${roomId}.json`);
}

async function writeNow(roomId: string, json: string): Promise<void> {
  const path = filePath(roomId);
  try {
    await writeFileAtomic(path, json);
  } catch (err) {
    log.err(`save failed for room ${roomId}`, err);
    throw normalizeError(err);
  }
}

/** 「墓碑复查(可选) + 建目录 + 写盘」的单点封装(排入房间串行链执行)。
 *  debounce 回调与 flushPendingWrites 开启链内墓碑复查:墓碑命中(删除进行中/
 *  已删除)时静默跳过,不得复活持久化文件。
 *  immediate 路径不复查:其墓碑检查在 saveRoom 入口已完成,且同房间串行链保证
 *  删除任务必排在本次写入之后(写入不越删除);复查反而会把「写入先入队、删除
 *  后发起」的合法竞态误判为已删除而丢写(门控竞态用例依赖写入必达 fs.writeFile)。 */
function writeWrapperGuarded(
  roomId: string,
  json: string,
  recheckTombstone = true,
): Promise<void> {
  return enqueueRoom(roomId, async () => {
    if (recheckTombstone && deletedRoomIds.has(roomId)) return;
    await ensureDir();
    await writeNow(roomId, json);
  });
}

async function readWrapperFromDisk(roomId: string): Promise<PersistedWrapper | null> {
  const path = filePath(roomId);
  try {
    // ENOENT 由 readJsonIfExists 静默吸收为 null → 走下方形状校验返回 null。
    const parsed = await readJsonIfExists<unknown>(path);
    if (!isPersistedWrapper(parsed)) return null;
    return parsed;
  } catch (err) {
    log.err(`read failed for room ${roomId}`, err);
    throw normalizeError(err);
  }
}

async function deleteFile(roomId: string): Promise<void> {
  const path = filePath(roomId);
  try {
    // ENOENT(文件本就不存在)由 unlinkIfExists 静默吸收为 false。
    await unlinkIfExists(path);
  } catch (err) {
    log.err(`delete failed for room ${roomId}`, err);
    throw normalizeError(err);
  }
}

function isPersistedWrapper(value: unknown): value is PersistedWrapper {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  if (typeof v['roomName'] !== 'string') return false;
  if (typeof v['maxPlayers'] !== 'number') return false;
  // hostId 是后加字段,旧数据可能缺失(undefined)→视为 null
  if (v['hostId'] !== undefined && v['hostId'] !== null && typeof v['hostId'] !== 'string') return false;
  if (typeof v['debug'] !== 'boolean') return false;
  if (!Array.isArray(v['players'])) return false;
  if (typeof v['seed'] !== 'number') return false;
  if (!Array.isArray(v['actionLog'])) return false;
  if (typeof v['state'] !== 'object' || v['state'] === null) return false;
  if (typeof v['savedAt'] !== 'number') return false;
  // engineBuildId 是后加字段:旧数据缺失合法;存在时必须是字符串
  if (v['engineBuildId'] !== undefined && typeof v['engineBuildId'] !== 'string') return false;
  // botSeats 同为新加可选字段:存在时必须是 number[]
  if (
    v['botSeats'] !== undefined &&
    !(Array.isArray(v['botSeats']) && v['botSeats'].every((s) => typeof s === 'number'))
  ) {
    return false;
  }
  // snapshotAtMs / pending 同为新加可选字段:旧数据缺失合法
  if (v['snapshotAtMs'] !== undefined && typeof v['snapshotAtMs'] !== 'number') return false;
  if (v['pending'] !== undefined && !Array.isArray(v['pending'])) return false;
  return true;
}

export interface PersistedRoom {
  roomId: string;
  roomName: string;
  maxPlayers: number;
  hostId: string | null;
  debug: boolean;
  /** 座次→playerId 映射,用于重启后恢复玩家重连。旧数据无此字段时为 undefined。 */
  seats?: (string | null)[];
  players: PlayerConfig[];
  seed: number;
  actionLog: ActionLogEntry[];
  state: GameState;
  savedAt: number;
  lastActivityAt: number;
  /** 保存该快照的引擎构建标识;旧数据缺失。 */
  engineBuildId?: string;
  /** botFill 补位座次;旧数据缺失。 */
  botSeats?: number[];
  /** 快照时刻(相对 startedAt 的毫秒);旧数据缺失。 */
  snapshotAtMs?: number;
  /** 快照时刻仍开着的 pending slot 纯数据投影(实体含函数不可持久化);旧数据缺失。 */
  pending?: PendingSlotProjection[];
}

/**
 * 持久化房间是否可用当前构建恢复。
 *
 * 恢复会以当前代码重放 actionLog,引擎语义必须与保存时一致。旧数据(无标识)保持
 * 兼容继续恢复;有标识则必须完全相同。返回 false 时调用方应删除快照并放弃恢复
 * (普通房间由 DB 元数据降级回等待大厅,quick 房直接丢弃)。
 */
export function isPersistedBuildCompatible(
  savedBuildId: string | undefined,
  currentBuildId: string,
): boolean {
  return savedBuildId === undefined || savedBuildId === currentBuildId;
}

/** 清理 GameState 中的循环引用(函数、定时器等,不可 JSON 序列化) */
export function sanitizeState(state: GameState): GameState {
  return {
    ...state,
    // pendingSlots 含 resolve/pause/定时器等函数引用,持久化时清空。
    // restore 路径走 bootstrap 重放 actionLog,会重建 pending。
    pendingSlots: new Map(),
    // atomHistory 不持久化:恢复路径(restoreFromLog → restoreState → create+bootstrap+restore)
    // 从不读取快照里的 atomHistory,重放后由 fresh state 重建——持久化它是死重
    // (每局数百条含 viewEvents 分叉,体积可观)。完整事件流由服务端 eventJournal
    // 落盘(data/rooms/<roomId>.events.jsonl),内存只保留活跃窗口(session 裁剪)。
    atomHistory: [],
    atomStack: [],
    // clock 是执行环境(含 setTimeout/虚拟事件队列),非游戏状态,不持久化。
    // 恢复时由 create(config) 重新注入 RealClock。
    clock: new RealClock(),
    settlementStack: state.settlementStack.map((f) => {
      // SettlementFrame 运行时挂有 _executor 函数引用(不可序列化),持久化时剩离。
      // 经 unknown 中转:SettlementFrame 与 Record 结构重叠不足,TS 要求显式两步转换。
      const { _executor, ...rest } = f as unknown as Record<string, unknown>;
      return rest as unknown as typeof f;
    }),
  };
}

export async function saveRoom(
  roomId: string,
  meta: {
    roomName: string;
    maxPlayers: number;
    hostId: string | null;
    debug: boolean;
    /** 座次→playerId 映射,用于重启后恢复玩家重连 */
    seats?: (string | null)[];
    /** botFill 补位座次(重启后继续由 AI 接管) */
    botSeats?: number[];
  },
  state: GameState,
  actionLog: ActionLogEntry[],
  immediate = false,
): Promise<void> {
  // 墓碑检查必须在构造快照前完成;目录创建也放入串行操作,避免删除期间 mkdir/写盘。
  if (deletedRoomIds.has(roomId)) return;
  // 快照在稳定点同步序列化,debounce/immediate 推迟的只有「写文件」这一步:sanitizeState
  // 是浅展开,wrapper.state 仍持有 players/cardMap/zones/turn 等的活引用;若等到定时器
  // 触发才 stringify,引擎在 DEBOUNCE_MS 内恢复结算时落盘的就是半结算状态,而同一份
  // wrapper 里的 seed/actionLog/snapshotAtMs/pending 仍描述早先的稳定点 —— restoreState
  // 按它重放并 diffRestoredState 比对时产生假不一致(SGS_RESTORE_STRICT=1 下直接抛错)。
  // saveRoom 在引擎 onStateChange 调用栈内同步执行:序列化失败绝不能抛进引擎,与 writeNow
  // 写盘失败同样只记日志、放弃本次写入。
  const wrapper: PersistedWrapper = {
    roomName: meta.roomName,
    maxPlayers: meta.maxPlayers,
    hostId: meta.hostId,
    debug: meta.debug,
    seats: meta.seats,
    botSeats: meta.botSeats,
    players: state.players.map((p) => ({
      name: p.name,
      characterId: p.character,
      role: '主公',
    })),
    seed: state.rngSeed,
    actionLog: [...actionLog],
    state: sanitizeState(state),
    // 快照时刻与当时的 pending 投影:恢复时按它把重放推进到同一时刻(restore 的 until)
    // 并校验重放结果摘要(session.restoreState)。saveRoom 由 session.persistAsync 只在
    // 稳定点调用(isIdle 门控),故这里的相对时间与 pending 集合是同一个稳定点。
    snapshotAtMs: state.clock.now() - state.startedAt,
    pending: projectPendingSlots(state),
    savedAt: Date.now(),
    engineBuildId: BUILD_ID,
  };
  let json: string;
  try {
    json = JSON.stringify(wrapper);
  } catch (err) {
    log.err(`serialize failed for room ${roomId}`, err);
    return;
  }

  if (immediate) {
    const existing = pendingTimers.get(roomId);
    if (existing) {
      clearTimeout(existing);
      pendingTimers.delete(roomId);
    }
    pendingWrappers.delete(roomId);
    return writeWrapperGuarded(roomId, json, false);
  }

  // 只保留最新 debounce 快照。timer 身份检查可防止已清除的旧回调回写。
  pendingWrappers.set(roomId, json);
  const existing = pendingTimers.get(roomId);
  if (existing) clearTimeout(existing);
  const timer = setTimeout(() => {
    if (pendingTimers.get(roomId) !== timer) return;
    pendingTimers.delete(roomId);
    if (pendingWrappers.get(roomId) !== json) return;
    pendingWrappers.delete(roomId);
    if (deletedRoomIds.has(roomId)) return;
    void writeWrapperGuarded(roomId, json).catch(() => {
      // writeNow 已记录错误;定时写失败不得产生未处理 rejection,也不得毒化后续队列。
    });
  }, DEBOUNCE_MS);
  pendingTimers.set(roomId, timer);
}

export async function loadRoom(roomId: string): Promise<PersistedRoom | null> {
  const path = filePath(roomId);
  const wrapper = await readWrapperFromDisk(roomId);
  if (!wrapper) return null;
  let lastActivityAt: number;
  try {
    lastActivityAt = (await stat(path)).mtimeMs;
  } catch {
    return null;
  }
  return {
    roomId,
    roomName: wrapper.roomName,
    maxPlayers: wrapper.maxPlayers,
    hostId: wrapper.hostId ?? null,
    debug: wrapper.debug,
    seats: wrapper.seats,
    players: wrapper.players,
    seed: wrapper.seed,
    actionLog: wrapper.actionLog,
    state: wrapper.state,
    savedAt: wrapper.savedAt,
    lastActivityAt,
    engineBuildId: wrapper.engineBuildId,
    botSeats: wrapper.botSeats,
    snapshotAtMs: wrapper.snapshotAtMs,
    pending: wrapper.pending,
  };
}

export async function deletePersistedRoom(roomId: string): Promise<void> {
  // 墓碑覆盖整个删除队列生命周期;队列完成后才允许同 roomId 新局保存。
  if (deletedRoomIds.has(roomId)) {
    const existing = roomChains.get(roomId);
    if (existing) await existing;
    return;
  }
  deletedRoomIds.add(roomId);
  const pending = pendingTimers.get(roomId);
  if (pending) {
    clearTimeout(pending);
    pendingTimers.delete(roomId);
  }
  pendingWrappers.delete(roomId);
  const deletion = enqueueRoom(roomId, async () => {
    await deleteFile(roomId);
    await removeEventJournal(roomId);
  });
  try {
    await deletion;
  } finally {
    // 即使 unlink/journal 删除失败,也不能永久阻断该 roomId 后续生命周期。
    deletedRoomIds.delete(roomId);
  }
}

export async function listPersistedRooms(): Promise<string[]> {
  await ensureDir();
  const entries = await readdir(ROOMS_DATA_DIR);
  return entries.filter((f) => f.endsWith('.json')).map((f) => f.replace(/\.json$/, ''));
}

export async function flushPendingWrites(): Promise<void> {
  const pending: Promise<unknown>[] = [];
  for (const [roomId, json] of pendingWrappers) {
    const timer = pendingTimers.get(roomId);
    if (timer) clearTimeout(timer);
    pendingTimers.delete(roomId);
    pendingWrappers.delete(roomId);
    if (deletedRoomIds.has(roomId)) continue;
    pending.push(writeWrapperGuarded(roomId, json));
  }
  // 快照本身可能在 flush 扫描后才进入房间链;等待当前链尾即可确保本次 flush 的所有排队 IO 完成。
  for (const chain of roomChains.values()) pending.push(chain);
  const results = await Promise.allSettled(pending);
  const failure = results.find((result) => result.status === 'rejected');
  if (failure?.status === 'rejected') throw failure.reason;
}

export function _pendingWriteCount(): number {
  return pendingTimers.size;
}

/** 从持久化日志恢复 state:返回最新一份 state 快照(可序列化部分)。
 * 持久化文件里 actionLog 与 state 都被保存 —— state 是 actionLog replay 出来的最终结果。
 * 这里只返回 JSON 快照(含 rngSeed/players/actionLog 等),供 session.restoreState 读取
 * seed/config。运行时内存状态(skill 实例/hooks/respond actions/pending slot 函数)无法
 * 从快照恢复,必须由 session.restoreState 走 create + bootstrap + restore 重建
 * (见 ADR 0027 决策 7 修订)。 */
export function restoreFromLog(persisted: PersistedRoom): GameState {
  const state = persisted.state;
  // JSON 反序列化后 pendingSlots 可能是普通对象,转回 Map
  if (!(state.pendingSlots instanceof Map)) {
    const entries = state.pendingSlots as unknown as
      | Array<[number, unknown]>
      | Record<string, unknown>;
    const map = new Map<number, unknown>();
    if (Array.isArray(entries)) {
      for (const [k, v] of entries) map.set(Number(k), v);
    } else if (entries && typeof entries === 'object') {
      for (const [k, v] of Object.entries(entries)) map.set(Number(k), v);
    }
    state.pendingSlots = map as GameState['pendingSlots'];
  }
  return state;
}

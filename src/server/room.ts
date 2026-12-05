// server/room.ts
import type { ConnectionSink } from './connection';
import { broadcastToRoom } from './connection';
import type { RoomInfo, RoomConfig, ServerMessage } from './protocol';
import { DEFAULT_ROOM_CONFIG, normalizeRoomConfig } from './protocol';
import { randomInt } from 'node:crypto';
import { register } from './resourceRegistry';
import { verifyPassword } from './auth/password';
import { bindPlayerRoom, playerRoomMap, setRoomMetaResolver, unbindPlayerRoom } from './playerIndex';
import { randomSuffix } from './utils';

// 玩家→房间映射写入口与聊天操作函数已分别下沉 playerIndex.ts / chat.ts,
// 消费方直接从对应模块导入(此处不再 re-export)。

export interface Room {
  id: string;
  name: string;
  players: Map<string, ConnectionSink>;
  maxPlayers: number;
  status: '等待中' | '进行中' | '已结束';
  /** 房主;调试房间无房主(null) */
  hostId: string | null;
  readyPlayers: Set<string>;
  /** 房间类型: normal=持久化,不自动销毁不自动换主; quick=纯内存 */
  roomType: 'normal' | 'quick';
  isDebug?: boolean;
  /** 房间级游戏配置 */
  config: RoomConfig;
  /** 旁观者连接（不占 maxPlayers 名额）。spectatorId → sink */
  spectators: Map<string, ConnectionSink>;
  /** 视图授权：spectatorId → 被授权查看的玩家座次下标 */
  viewGrants: Map<string, number>;
  /** 待处理申请：spectatorId → 申请查看的座次下标 */
  pendingViewRequests: Map<string, number>;
  /** 聊天用量跟踪：playerId → { total: number; timestamps: number[] }
   *  (操作函数见 chat.ts) */
  chatUsage: Map<string, { total: number; timestamps: number[] }>;
  /** 聊天历史（最近 50 条，供重连获取;操作函数见 chat.ts） */
  chatHistory: Array<{ playerId: string; seatIndex: number; text: string; timestamp: number }>;
  /** 进房密码哈希(scrypt `salt:hash`);null=无密码。永不存明文、永不下发客户端。 */
  passwordHash: string | null;
  /** 座位表：seats[i] = 座次 i 的 playerId，null=空座。长度始终 = maxPlayers */
  seats: (string | null)[];
  /** 成员显示名:playerId → 用户昵称(登录用户 displayName;调试房间不维护)。
   *  playerId 是稳定 userId,展示层一律经此映射取名。 */
  playerNames: Map<string, string>;
  /** 待处理座位交换请求：requesterId → { targetSeat, expiresAt, timer } */
  pendingSeatSwaps: Map<string, { targetSeat: number; expiresAt: number; timer: ReturnType<typeof setTimeout> }>;
  /** 近期离开成员表：playerId → { at: 离开时刻 ms, role: 离开时身份 }。
   *  等待中/已结束阶段 SSE 断线会立即走 leaveRoom/removeSpectator 清空三名单
   *  (seats/playerNames/spectators)，而浏览器 EventSource 约 3s 自动重连只打
   *  stream 端点、不重走 POST /join——若无此表，重连会被 SSE 成员门禁 403 拒绝，
   *  且 EventSource 对非 2xx 永久失败，用户只能手动重进。此表为「刚被清理但
   *  马上回来」的合法成员保留短窗口成员资格(见 RECENT_LEAVE_GRACE_MS)。
   *  仅断线路径写入(主动退出/被踢不记录)；进行中状态不查此表(座位宽限期已
   *  覆盖，不放宽越权语义)；过期条目由读写两侧懒清理；纯内存不持久化
   *  (服务器重启路径由 DB 持久化的 playerNames 覆盖)。 */
  recentlyLeft: Map<string, { at: number; role: 'player' | 'spectator' }>;
}

const roomList = new Map<string, Room>();

// 绑定守卫用:playerIndex 不 import 本模块(避免模块环),由本模块注入查询函数。
setRoomMetaResolver((roomId) => roomList.get(roomId));

register('roomList', roomList, () => {
  roomList.clear();
});

function generateRoomId(): string {
  // 6 位大写字母+数字房间码。曾用 createRng(Date.now()) 播种的 Mulberry32——
  // 知道大致建房时间即可穷举房间号(可枚举进房/撞密码)。改用 CSPRNG。
  return randomSuffix(
    6,
    'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789',
    (max) => randomInt(0, max),
  );
}

/** 房间人数合法区间(创建房间 maxPlayers / 调试房 playerCount / updateConfig
 *  收缩共用;clampPlayers 与路由侧 400 校验的同源上下限)。 */
export const PLAYER_RANGE = { min: 2, max: 8 } as const;

/** 人数越界时的统一 400 文案(路由侧校验共用,数值随 PLAYER_RANGE 派生)。 */
export const PLAYER_COUNT_ERROR = `玩家人数须在${PLAYER_RANGE.min}-${PLAYER_RANGE.max}之间`;

/** 人数是否在合法区间内(与路由侧原 `n < 2 || n > 8` 判据逐字等价:NaN 两侧
 *  比较均为 false → 判合法,与原行为一致;非整数/NaN 的最终兜底在 clampPlayers)。 */
export function isValidPlayerCount(count: number): boolean {
  return !(count < PLAYER_RANGE.min || count > PLAYER_RANGE.max);
}

/** 人数 clamp 单点(创建路径与 updateConfig 收缩共用)。 */
function clampPlayers(n: number): number {
  return Math.min(Math.max(n, PLAYER_RANGE.min), PLAYER_RANGE.max);
}

/** 座位交换请求超时(ms) */
const SEAT_SWAP_TIMEOUT_MS = 15_000;

/** 构造 room_state ServerMessage（集中一处，避免 rest.ts/sse.ts 重复构造）。 */
export function buildRoomState(room: Room): ServerMessage {
  return {
    type: 'room_state',
    readyPlayers: [...room.readyPlayers],
    playerIds: room.seats.filter((s): s is string => s !== null),
    hostId: room.hostId,
    maxPlayers: room.maxPlayers,
    config: room.config,
    spectatorIds: [...room.spectators.keys()],
    viewGrants: Object.fromEntries(room.viewGrants),
    pendingViewRequests: Object.fromEntries(room.pendingViewRequests),
    roomType: room.roomType,
    seats: [...room.seats],
    playerNames: Object.fromEntries(room.playerNames),
    pendingSeatSwaps: Object.fromEntries(
      [...room.pendingSeatSwaps.entries()].map(([id, v]) => [
        id,
        { targetSeat: v.targetSeat, expiresAt: v.expiresAt },
      ]),
    ),
    hasPassword: room.passwordHash !== null,
  };
}

/** 广播 room_state 给房间内所有连接(单点:REST 路由与本模块内部广播
 *  (applyDisplayName/expireSeatSwap)均走此入口)。 */
export function broadcastRoomState(room: Room): void {
  broadcastMessage(room, buildRoomState(room));
}

/** 校验进房密码。无密码房间恒过;有密码房间需明文匹配(scrypt,timingSafeEqual)。 */
export async function checkRoomPassword(
  room: Room,
  password: string | undefined,
): Promise<boolean> {
  if (!room.passwordHash) return true;
  if (!password) return false;
  return verifyPassword(password, room.passwordHash);
}

/** 房间构造参数(普通房/调试房/恢复路径共用工厂)。 */
export interface RoomInit {
  name: string;
  maxPlayers: number;
  hostId: string | null;
  players?: Map<string, ConnectionSink>;
  config?: RoomConfig;
  roomType: 'normal' | 'quick';
  isDebug?: boolean;
  passwordHash?: string | null;
  playerNames?: Map<string, string>;
}

/** 恢复路径(DB/JSON 重启恢复)对外注入的覆盖字段;缺省时走新建语义。 */
export interface RoomShellOverrides {
  /** 已有房间 id;缺省生成新 id */
  id?: string;
  /** 最终 maxPlayers,以传入值为准、不再 clamp(恢复路径信任持久化数据) */
  maxPlayers?: number;
  /** 已保存的座次表(不再放置房主);缺省按 maxPlayers 全 null 且房主占 0 号座 */
  seats?: (string | null)[];
  /** 恢复的状态;缺省 '等待中' */
  status?: Room['status'];
}

/** 房间外壳工厂:初始化全部成员结构并注册进 roomList(不触发持久化通知,
 *  由调用方按需调用 roomChangeHandler)。新建路径只传 init(生成 id、clamp
 *  maxPlayers、房主占 0 号座、状态等待中);恢复路径经 overrides 注入
 *  id/seats/status/maxPlayers(app.ts DB/JSON 恢复),消灭 Room 16 字段多写。 */
export function createRoomShell(init: RoomInit, overrides: RoomShellOverrides = {}): Room {
  const id = overrides.id ?? generateRoomId();
  const maxPlayers = overrides.maxPlayers ?? clampPlayers(init.maxPlayers);
  let seats: (string | null)[];
  if (overrides.seats) {
    seats = overrides.seats;
  } else {
    seats = Array(maxPlayers).fill(null);
    if (init.hostId !== null) seats[0] = init.hostId;
  }
  const room: Room = {
    id,
    name: init.name,
    players: init.players ?? new Map(),
    maxPlayers,
    status: overrides.status ?? '等待中',
    hostId: init.hostId,
    readyPlayers: new Set(),
    roomType: init.roomType,
    ...(init.isDebug !== undefined ? { isDebug: init.isDebug } : {}),
    config: init.config ?? { ...DEFAULT_ROOM_CONFIG, name: init.name },
    spectators: new Map(),
    viewGrants: new Map(),
    pendingViewRequests: new Map(),
    chatUsage: new Map(),
    chatHistory: [],
    seats,
    pendingSeatSwaps: new Map(),
    recentlyLeft: new Map(),
    passwordHash: init.passwordHash ?? null,
    playerNames: init.playerNames ?? new Map(),
  };
  roomList.set(id, room);
  return room;
}

/** 创建普通房间:需要 host 玩家立刻加入。
 *  roomType: 'normal'=持久化到 DB, 不自动销毁不自动换主; 'quick'=纯内存(默认)。 */
export function createRoom(
  name: string,
  maxPlayers: number,
  hostId: string,
  sink: ConnectionSink,
  config?: RoomConfig,
  roomType: 'normal' | 'quick' = 'quick',
  passwordHash: string | null = null,
  hostName?: string | null,
): Room {
  const room = createRoomShell({
    name,
    maxPlayers,
    hostId,
    players: new Map([[hostId, sink]]),
    config,
    roomType,
    passwordHash,
    playerNames: hostName ? new Map([[hostId, hostName]]) : new Map(),
  });
  roomChangeHandler?.(room, 'create');
  bindPlayerRoom(hostId, room.id, 'player');
  return room;
}

/** 创建调试房间:无人加入、无 host。后续由玩家调用 joinDebugRoom 进入。
 *  不立即开局——进入「配置+准备」阶段,所有座次就绪后由 start_game 触发。 */
export function createDebugRoom(name: string, maxPlayers: number, config?: RoomConfig): Room {
  return createRoomShell({ name, maxPlayers, hostId: null, config, roomType: 'quick', isDebug: true });
}

/** 是否本房成员(占座玩家或旁观者);log/chat/history 等读取守卫共用。 */
export function isRoomMember(room: Room, playerId: string): boolean {
  return room.players.has(playerId) || room.spectators.has(playerId);
}

/** 已占用的座位数（权威的"当前玩家数"，与客户端 playerCount 一致）。
 *  用 seats 而非 players.size：seats 是"座位"概念，maxPlayers 本质是座位数；
 *  players.size 含连接 sink，可能含幽灵连接/断线残留，不适合做容量判断。 */
function occupiedSeatCount(room: Room): number {
  let n = 0;
  for (const s of room.seats) if (s !== null) n++;
  return n;
}

/** 房间是否已满（权威容量判定：已占座位数 ≥ maxPlayers，见 occupiedSeatCount）。
 *  REST /join 预检与 joinRoom/switchRole 的容量判断共用此判据。 */
export function isRoomFull(room: Room): boolean {
  return occupiedSeatCount(room) >= room.maxPlayers;
}

// ── 玩家→房间映射（写入口在 playerIndex.ts,查询 findRoomByPlayerId 在下方）──

/** 清理该 playerId 的旁观者身份（spectators/viewGrants/pendingViewRequests）。
 *  身份互斥保证：加入玩家前先清旁观，避免同一 playerId 同时存在于 players 和 spectators。 */
function clearSpectatorMembership(room: Room, playerId: string): void {
  room.spectators.delete(playerId);
  room.viewGrants.delete(playerId);
  room.pendingViewRequests.delete(playerId);
}

/** 成员登记四连(joinRoom/joinDebugRoom/joinAsSpectator/switchRole 共用):
 *  名单写入 + 身份互斥清理 + recentlyLeft 撤销 + bindPlayerRoom。
 *  「先写名单后清对方」与「先清对方后写名单」语义等价(两组操作触碰的集合
 *  不相交,中间无异常/定时器路径),故按 role 归一为固定顺序:player 分支清
 *  旁观残留(spectators/viewGrants/pendingViewRequests),spectator 分支清玩家
 *  残留(players/seats/ready/交换请求——释放座位,调用方无需先手工移除)。 */
function registerMembership(
  room: Room,
  playerId: string,
  role: 'player' | 'spectator',
  sink: ConnectionSink,
): void {
  if (role === 'player') {
    room.players.set(playerId, sink);
    clearSpectatorMembership(room, playerId);
  } else {
    removePlayerMembership(room, playerId);
    room.spectators.set(playerId, sink);
  }
  // 重新入会成为正式成员，撤销可能残留的断线宽限条目
  room.recentlyLeft.delete(playerId);
  bindPlayerRoom(playerId, room.id, role);
}

/** 座位分配：优先占用 preferSeat（调用方已校验有效且为空），否则首个空座；
 *  seats 已满但容量未满（异常状态，如 seats 数组比 maxPlayers 短）时追加座位兜底，
 *  保证 players 中的成员始终有座（与 joinRoom/joinDebugRoom 原实现一致）。
 *  返回分配的座位下标。 */
function assignSeat(room: Room, playerId: string, preferSeat?: number): number {
  const seat = preferSeat ?? room.seats.indexOf(null);
  if (seat >= 0) {
    room.seats[seat] = playerId;
    return seat;
  }
  room.seats.push(playerId);
  return room.seats.length - 1;
}

/** 座位表→游戏座次映射（占座序号遍历）：遍历权威座位表 seats、跳过空洞（null），
 *  第 ordinal 个非空座位映射到游戏座次 (ordinal + offset) % count。
 *  必须遍历 seats 而非 players 连接序：换座（moveSeat/seat-swap）只改 seats 不改
 *  Map 插入序，按连接序映射会让玩家拿到他人座次的私有视图，ownerId 校验随之错位。
 *  占座序号 ordinal 而非物理下标：座位表可能有空洞（等待中玩家离开只清空座位
 *  不压缩 seats），空洞后最高占座下标 ≥ count 时物理下标对 count 同余 → 两座位
 *  映射同一座次互相覆盖、另一座次无人控制（reconnect.test.ts 空洞碰撞回归）。
 *  ordinal ≥ count 的条目（防御性场景：占座数多于引擎玩家数）由调用方决定取舍。 */
export function occupiedSeatEntries(
  room: Room,
  count: number,
  offset: number,
): Array<{ playerId: string; ordinal: number; seat: number }> {
  const entries: Array<{ playerId: string; ordinal: number; seat: number }> = [];
  let ordinal = 0; // 占座序号：第 ordinal 个非空座位（空洞不计入）
  for (let i = 0; i < room.seats.length; i++) {
    const pid = room.seats[i];
    if (pid === null) continue;
    entries.push({ playerId: pid, ordinal, seat: (ordinal + offset) % count });
    ordinal++;
  }
  return entries;
}

export function joinRoom(
  roomId: string,
  playerId: string,
  sink: ConnectionSink,
  displayName?: string | null,
): Room | null {
  const room = roomList.get(roomId);
  if (!room) return null;
  // 显示名在所有路径(复用座位/新入座)统一刷新——重连时若用户已改名则以最新为准
  if (displayName) room.playerNames.set(playerId, displayName);
  // 「已结束」(上一局打完,等房主再来一局)同样允许加入空座——否则退出房间的玩家
  // 无法重新加入,只能旁观(游戏结束后 status 停留在 已结束,直到房主重置)。
  if (room.status !== '等待中' && room.status !== '已结束') return null;
  if (room.players.has(playerId)) return null;

  // 如果玩家已在 seats 中（SSE 断开重连时 seats 残留），复用已有座位
  const existingSeat = room.seats.indexOf(playerId);
  // 新玩家加入：检查人数上限（用已占座位数，与客户端 playerCount 一致；
  // 复用座位者原本就占座，不受容量约束）
  if (existingSeat < 0 && isRoomFull(room)) return null;

  // 复用座位与新入座共用的成员登记（两条路径仅座位来源不同）
  registerMembership(room, playerId, 'player', sink);
  // 新入座：分配首个空座位
  if (existingSeat < 0) assignSeat(room, playerId);
  return room;
}

/** 从房间成员结构中移除一名玩家（players/seats/ready/交换请求）。
 *  不处理房主转移、房间销毁或 DB 同步——由调用方决定。
 *  leaveRoom 与 kickPlayer 共用此逻辑。 */
function removePlayerMembership(room: Room, playerId: string): void {
  room.players.delete(playerId);
  room.readyPlayers.delete(playerId);
  const seatIdx = room.seats.indexOf(playerId);
  if (seatIdx >= 0) room.seats[seatIdx] = null;
  cancelSeatSwapInternal(room, playerId);
  // 取消指向该玩家（现已空）座位的交换请求
  for (const [reqId, swap] of room.pendingSeatSwaps) {
    if (room.seats[swap.targetSeat] === null) {
      clearTimeout(swap.timer);
      room.pendingSeatSwaps.delete(reqId);
    }
  }
}

/** 调试玩家加入调试房间。 */
export interface JoinDebugResult {
  room: Room;
  /** 被替换下线的旧 playerId（刷新重连时复用座次） */
  replacedPlayerId?: string;
}

/** 调试玩家加入调试房间。
 *  Debug 模式为“一人多连接”:一个浏览器开 N 个 WS 连接,每个代表一个座次。
 *  刷新页面时旧 WS 的 TCP close 有延迟,新连接到达时房间可能已满。
 *  此时踢掉最早占座的连接(座位表下标序,正常流程下即加入序),让新连接复用
 *  其座次 —— 符合“刷新后重新接管所有座次”的语义。判满与被替者都以权威
 *  座位表为准,与 players 连接序解耦(幽灵连接不干扰 FIFO 顶替)。 */
export function joinDebugRoom(
  roomId: string,
  playerId: string,
  sink: ConnectionSink,
): JoinDebugResult | null {
  const room = roomList.get(roomId);
  if (!room?.isDebug) return null;
  if (room.players.has(playerId)) return null;

  let replacedPlayerId: string | undefined;
  if (isRoomFull(room)) {
    // 踢掉最早占座的连接,复用其座次
    replacedPlayerId = room.seats.find((s): s is string => s !== null);
    if (replacedPlayerId === undefined) return null;
    const oldSink = room.players.get(replacedPlayerId);
    room.players.delete(replacedPlayerId);
    // 清理被踢玩家的座位与房间映射
    const replacedSeat = room.seats.indexOf(replacedPlayerId);
    if (replacedSeat >= 0) room.seats[replacedSeat] = null;
    unbindPlayerRoom(replacedPlayerId, room.id);
    try {
      oldSink?.close();
    } catch {
      /* */
    }
  }

  registerMembership(room, playerId, 'player', sink);
  // 复用已有座位或分配首个空座位（防止重复入座）
  const existingDebugSeat = room.seats.indexOf(playerId);
  if (existingDebugSeat >= 0) {
    return { room, replacedPlayerId };
  }
  // 分配首个空座位
  assignSeat(room, playerId);
  return { room, replacedPlayerId };
}

export function leaveRoom(
  roomId: string,
  playerId: string,
  /** 'disconnect'=SSE 断线触发(记入近期离开宽限表)；'explicit'=主动退出/换房/清理
   *  (不记录——客户端已显式关闭连接或被踢，不存在自动重连诉求，被踢者不得借窗口回房)。 */
  reason: 'disconnect' | 'explicit' = 'explicit',
): Room | null {
  const room = roomList.get(roomId);
  // 解除房间映射与房间存在性/成员身份无关(此前所有调用方都在 leaveRoom 后
  // 无条件 delete;跨房误调/房间已自动销毁同样解除映射)。按 roomId 收窄:
  // 过期连接的清理不得误删该玩家在新房间的映射。
  unbindPlayerRoom(playerId, roomId);
  if (!room) return null;

  removePlayerMembership(room, playerId);
  // 仍在旁观(如玩家身份被顶替后转旁观)则保留显示名;彻底离开才清除
  if (!room.spectators.has(playerId)) {
    room.playerNames.delete(playerId);
    // 断线路径记入宽限表：EventSource 自动重连只打 stream 端点、不重走 POST /join，
    // 若无此记录会被 SSE 成员门禁 403 拒绝且永久失败(见 Room.recentlyLeft 注释)。
    if (reason === 'disconnect') recordRecentLeave(room, playerId, 'player');
  }

  // 房主离开:任何房间类型都把房主移交给下一位成员。
  // 普通房此前「不自动换主」→ 房主离开后无人能开局/改配置/删除,房间与 DB 行
  // 永久搁浅(还占用每用户 5 房上限);空普通房由 cleanupDisconnectedRooms 的
  // 24h 空房 TTL 兜底回收。
  if (room.hostId === playerId) {
    const newHost = room.players.keys().next().value;
    room.hostId = newHost ?? null;
  }

  // 普通房间: 不自动销毁。同步 DB(含新房主)。
  if (room.roomType === 'normal') {
    roomChangeHandler?.(room, 'update');
    return room;
  }

  // 快速房间: 无进行中游戏且全员离开 → 自动销毁(统一走 deleteRoom)
  if (room.players.size === 0 && room.status !== '进行中') {
    deleteRoom(roomId);
    return null;
  }

  return room;
}

/** 踢人失败原因(REST 层据此映射具体 400 文案)。 */
export type KickFailureReason =
  | 'roomNotFound'
  | 'notWaiting'
  | 'notHost'
  | 'selfKick'
  | 'targetNotInRoom';

/** kickPlayer 结果:成功携带房间与被踢成员 sink;失败携带语义化原因。 */
export type KickPlayerResult =
  | { ok: true; room: Room; kickedSink: ConnectionSink | null }
  | { ok: false; reason: KickFailureReason };

/** 房主踢出指定成员（占座玩家或旁观者）。仅等待中允许。
 *  返回被踢成员的连接 sink（供调用方发送 player_kicked 后关闭）。
 *  失败返回 { ok:false, reason }:房间不存在 / 非等待中 / 调用者非房主 /
 *  目标不在房间 / 踢自己。
 *  踢出后不转移房主、不销毁房间（房主仍在）。 */
export function kickPlayer(
  roomId: string,
  hostId: string,
  targetPlayerId: string,
): KickPlayerResult {
  const room = roomList.get(roomId);
  if (!room) return { ok: false, reason: 'roomNotFound' };
  if (room.status !== '等待中') return { ok: false, reason: 'notWaiting' };
  // 仅房主可踢人（调试房间无房主，不允许踢人）
  if (room.hostId === null || room.hostId !== hostId) return { ok: false, reason: 'notHost' };
  // 不能踢自己
  if (targetPlayerId === hostId) return { ok: false, reason: 'selfKick' };

  const isPlayer = room.players.has(targetPlayerId);
  const isSpectator = room.spectators.has(targetPlayerId);
  if (!isPlayer && !isSpectator) return { ok: false, reason: 'targetNotInRoom' };

  const kickedSink = isPlayer
    ? (room.players.get(targetPlayerId) ?? null)
    : (room.spectators.get(targetPlayerId) ?? null);

  if (isPlayer) {
    removePlayerMembership(room, targetPlayerId);
  } else {
    clearSpectatorMembership(room, targetPlayerId);
  }
  room.playerNames.delete(targetPlayerId);
  unbindPlayerRoom(targetPlayerId, room.id);

  roomChangeHandler?.(room, 'update');
  return { ok: true, room, kickedSink };
}

/** 更新房间配置。仅房主可调用(调试房间无房主时任意座次可调用)。
 *  可选 maxPlayers: 修改房间最大人数(须 >= 当前在线人数, 2-8)。
 *  配置变更后重置所有玩家的准备状态。返回更新后的配置。 */
export function updateConfig(roomId: string, config: unknown, playerId: string, maxPlayers?: number): RoomConfig | null {
  const room = roomList.get(roomId);
  if (!room) return null;
  if (room.status !== '等待中') return null;
  // 房主校验:调试房间无房主时允许任意玩家;否则仅房主
  if (room.hostId !== null && room.hostId !== playerId) return null;
  const normalized = normalizeRoomConfig(config);
  room.config = normalized;
  room.name = normalized.name;
  // 更新最大人数:不得少于当前占座人数(占座数是权威口径;
  // players.size 含幽灵连接,会把合法收缩误判为非法)
  if (maxPlayers !== undefined) {
    const clamped = clampPlayers(maxPlayers);
    if (clamped < occupiedSeatCount(room)) return null;
    // 调整 seats 数组大小
    if (clamped > room.seats.length) {
      // 扩展:追加空座位
      room.seats.push(...Array(clamped - room.seats.length).fill(null));
    } else if (clamped < room.seats.length) {
      // 收缩:尾部空座位可安全移除(被占用则拒绝)
      for (let i = clamped; i < room.seats.length; i++) {
        if (room.seats[i] !== null) return null;
      }
      room.seats.length = clamped;
    }
    room.maxPlayers = clamped;
  }
  // 配置变更 → 重置准备状态
  room.readyPlayers.clear();
  roomChangeHandler?.(room, 'update');
  return normalized;
}

/** 等待中房间守卫(ready/换座族共用):房间存在、状态「等待中」,且操作者持有
 *  membership 口径的成员身份;任一不满足返回 null(调用方按各自失败形状映射
 *  false/null)。两套判据是有意并存,不得互相「统一」:
 *  - 'seat' 严判据(seats.includes,ready 族):准备状态直接决定 allReady 开局,
 *    必须占座才可写 readyPlayers(见 setReady 注释);
 *  - 'connection' 宽判据(players.has,moveSeat/requestSeatSwap 族):移座只搬
 *    seats 不动 players,「有连接无座」的成员(重启恢复/SSE 先于 joinRoom 的
 *    幽灵连接)也需能选空座归位,严判据会把他们锁死在无座状态。
 *  membership 省略时仅校验房间与状态(respondSeatSwap:合法性由 pending 条目
 *  与座位归属校验保证,无需成员预检)。 */
function requireWaitingRoom(roomId: string): Room | null;
function requireWaitingRoom(
  roomId: string,
  playerId: string,
  membership: 'connection' | 'seat',
): Room | null;
function requireWaitingRoom(
  roomId: string,
  playerId?: string,
  membership?: 'connection' | 'seat',
): Room | null {
  const room = roomList.get(roomId);
  if (!room) return null;
  if (room.status !== '等待中') return null;
  if (membership === 'connection' && !room.players.has(playerId!)) return null;
  if (membership === 'seat' && !room.seats.includes(playerId!)) return null;
  return room;
}

export function setReady(roomId: string, playerId: string): boolean {
  // 'seat' 严判据(seats 是权威座位表;players 是连接层,建房后 SSE 连接前为空):
  // 无此守卫时,任意字符串会被塞进 readyPlayers,使 allReady 的 size 相等判断
  // 永假 → 房间永久无法开局。为何 ready 必须有座而 moveSeat 允许有连接无座,
  // 见 requireWaitingRoom 的判据说明。
  const room = requireWaitingRoom(roomId, playerId, 'seat');
  if (!room) return false;

  room.readyPlayers.add(playerId);
  return true;
}

export function unsetReady(roomId: string, playerId: string): boolean {
  // 同 setReady:非本房玩家的取消请求直接拒绝
  const room = requireWaitingRoom(roomId, playerId, 'seat');
  if (!room) return false;

  return room.readyPlayers.delete(playerId);
}

export function allReady(roomId: string): boolean {
  const room = roomList.get(roomId);
  if (!room) return false;
  // 以权威座位表为口径:占座数 ≥ 2 且 readyPlayers 与占座集完全一致
  // (每个占座玩家都已准备,且无多余条目)。此前按 players.size 比较,
  // 幽灵连接(有连接无座次/断线残留)会卡死开局。
  const occupied = room.seats.filter((s): s is string => s !== null);
  // botFill 房允许 1 名真人开局:剩余座位由服务端 AI 补满(见 session.setupBotSeats)。
  const minPlayers = room.config.botFill === true ? 1 : 2;
  if (occupied.length < minPlayers) return false;
  return (
    room.readyPlayers.size === occupied.length &&
    occupied.every((pid) => room.readyPlayers.has(pid))
  );
}

export function setRoomStatus(roomId: string, status: Room['status']): void {
  const room = roomList.get(roomId);
  if (room) {
    room.status = status;
    roomChangeHandler?.(room, 'update');
  }
}

export function getRoom(roomId: string): Room | null {
  return roomList.get(roomId) ?? null;
}

export function deleteRoom(roomId: string): boolean {
  const room = roomList.get(roomId);
  if (!room) return false;
  roomList.delete(roomId);
  roomChangeHandler?.(room, 'delete');
  return true;
}

/** 返回所有房间原始对象(不过滤)。
 *  供启动恢复/清理逻辑使用:getRoomList 会过滤掉"进行中无 session"的房间,
 *  但 downgradeStaleNormalRooms 正需要降级这些被过滤的房间。 */
export function getAllRooms(): Room[] {
  return [...roomList.values()];
}

/** 房间对外信息投影(RoomInfo 单一来源):getRoomList 与
 *  GET /api/rooms/:id 均由此派生,保证 playerCount 等口径一致。
 *  playerCount = 已占座位数(权威口径,与客户端一致,见 occupiedSeatCount);
 *  players.size 含幽灵连接/断线残留,不得用于对外计数。 */
export function buildRoomInfo(room: Room): RoomInfo {
  return {
    id: room.id,
    name: room.name,
    playerCount: occupiedSeatCount(room),
    maxPlayers: room.maxPlayers,
    status: room.status,
    hostId: room.hostId,
    hostName: room.hostId ? (room.playerNames.get(room.hostId) ?? null) : null,
    isDebug: room.isDebug === true,
    roomType: room.roomType,
    config: room.config,
    spectatorCount: room.spectators.size,
    // seats 在 SSE 断线后仍保留(仅 leaveRoom 清理),用于判断"玩家是否在房间中"
    playerIds: room.seats.filter((s): s is string => s !== null),
    hasPassword: room.passwordHash !== null,
    playerNames: Object.fromEntries(room.playerNames),
  };
}

/** 公开(未登录/非成员)房间视图:抹掉 userId 级字段。
 *  playerIds/playerNames/hostId 都是 userId(或以其为键),未登录可达的房间列表
 *  会把全体玩家的稳定 id 交给任何人——这正是调试房 playerId 劫持的取数入口。
 *  仅保留昵称级 hostName 供大厅展示房主名。 */
export function redactRoomInfo(info: RoomInfo): RoomInfo {
  const { playerIds: _ids, playerNames: _names, hostId: _host, ...rest } = info;
  return { ...rest, hostId: null };
}

export function getRoomList(
  type?: 'debug' | 'multiplayer',
  viewerId?: string | null,
): RoomInfo[] {
  const result: RoomInfo[] = [];
  for (const room of roomList.values()) {
    if (type === 'debug' && !room.isDebug) continue;
    if (type === 'multiplayer' && room.isDebug) continue;
    // 进行中/已结束的房间必须有活跃 session 才可见;
    // 等待中的房间(新建未开局)无需 session 即可被发现和加入。
    if (room.status !== '等待中' && !hasSession(room.id)) continue;
    // 死房间(仅快速房间): 进行中/已结束但座次全空且无在线玩家(重启后 seats 丢失的恢复房间)。
    // 无人可重连,不展示在列表中,避免用户看到无法进入的房间。
    // 普通房间不自动清理,必须保持可见以便房主管理。
    if (room.roomType !== 'normal' && room.status !== '等待中' && room.players.size === 0 && room.seats.every((s) => s === null)) continue;
    result.push(
      viewerId && isRoomMember(room, viewerId) ? buildRoomInfo(room) : redactRoomInfo(buildRoomInfo(room)),
    );
  }
  return result;
}

/** 按玩家查所在房间:查 playerRoomMap 后校验成员身份(房间仍存在且仍在
 *  players/spectators 名单)。指向已销毁房间或身份已被清理的残留条目顺手
 *  懒清理,保证 map 与房间名单不漂移(消灭线性扫描 + map 的双机制)。 */
export function findRoomByPlayerId(playerId: string): Room | null {
  const entry = playerRoomMap.get(playerId);
  if (!entry) return null;
  const room = roomList.get(entry.roomId);
  if (!room || !(room.players.has(playerId) || room.spectators.has(playerId))) {
    playerRoomMap.delete(playerId);
    return null;
  }
  return room;
}

/** SSE 重连补座次：等待中 + 非调试 + 玩家不在 seats + 有空座 → 补到首个空座。
 *  返回是否补了座(用于触发 room_state 广播)。
 *  修复服务器重启后 players 满 / seats 空的幽灵连接:正常流程先 joinRoom(分配座次)
 *  再连 SSE,但重启后 DB 不恢复 seats,客户端重连只走 SSE 时 players.set 却不分配座次,
 *  导致 joinRoom/switchRole 按占座数判满时错判房间状态。 */
export function ensureSeatOnReconnect(room: Room, playerId: string): boolean {
  if (room.status !== '等待中' || room.isDebug) return false;
  if (room.seats.indexOf(playerId) >= 0) return false;
  const emptySeat = room.seats.indexOf(null);
  if (emptySeat < 0) return false;
  room.seats[emptySeat] = playerId;
  return true;
}

/** 近期离开宽限窗口时长(ms)：等待中/已结束阶段断线的成员，其 EventSource 自动
 *  重连(不重走 POST /join)在此窗口内仍视作成员。须显著大于心跳间隔(10s)+
 *  EventSource 重试间隔(约 3s)，覆盖网络抖动/休眠唤醒后的首次自动重连。 */
export const RECENT_LEAVE_GRACE_MS = 60_000;

/** 记录断线离开成员(带离开时身份，供重连后归位玩家/旁观分支)。
 *  写入前懒清理过期项，防止表随断线次数无限增长(房间生命周期内条目数 ≤ 成员数)。 */
function recordRecentLeave(room: Room, playerId: string, role: 'player' | 'spectator'): void {
  const now = Date.now();
  for (const [pid, entry] of room.recentlyLeft) {
    if (now - entry.at >= RECENT_LEAVE_GRACE_MS) room.recentlyLeft.delete(pid);
  }
  room.recentlyLeft.set(playerId, { at: now, role });
}

/** 查询 playerId 的近期离开宽限条目；已过期则顺手懒清理并返回 null。 */
export function getRecentLeaveGrace(
  room: Room,
  playerId: string,
): { role: 'player' | 'spectator' } | null {
  const entry = room.recentlyLeft.get(playerId);
  if (!entry) return null;
  if (Date.now() - entry.at >= RECENT_LEAVE_GRACE_MS) {
    room.recentlyLeft.delete(playerId);
    return null;
  }
  return entry;
}

export function broadcastMessage(room: Room, message: ServerMessage, excludeId?: string): void {
  // 旁观者也接收广播消息（room_state/game_started/gameOver 等）
  broadcastToRoom(
    room,
    message,
    (id, role) => `ws.send failed for ${role === 'player' ? 'player' : 'spectator'} ${id}`,
    excludeId,
  );
}

// session 活跃检查器:由 registry.ts 注册(避免 room.ts 直接依赖 app.ts 的
// gameSessions)。playerRoomMap 下沉 playerIndex.ts 后 room↔registry 模块环
// 已消除,普通模块级 let 即可,不再需要函数对象属性绕模块求值 TDZ。
type SessionChecker = (roomId: string) => boolean;
let sessionChecker: SessionChecker | null = null;
export function setSessionChecker(fn: SessionChecker | null): void {
  sessionChecker = fn;
}
function hasSession(roomId: string): boolean {
  return sessionChecker ? sessionChecker(roomId) : true;
}

// 房间变更通知器:由 roomStore 注册,持久化普通房间元数据。
let roomChangeHandler: ((room: Room, action: 'create' | 'update' | 'delete') => void) | null = null;
export function setRoomChangeHandler(
  fn: ((room: Room, action: 'create' | 'update' | 'delete') => void) | null,
): void {
  roomChangeHandler = fn;
}

/** 设置/清除房间进房密码(哈希由调用方生成,room.passwordHash 永不存明文),
 *  并触发持久化变更通知。房主/等待中校验由 REST 层完成。 */
export function setRoomPassword(room: Room, passwordHash: string | null): void {
  room.passwordHash = passwordHash;
  roomChangeHandler?.(room, 'update');
}

/** 用户改名后同步所有房间内的显示名并广播 room_state(个人页改名 → 房间内实时生效)。 */
export function applyDisplayName(userId: string, displayName: string): void {
  for (const room of roomList.values()) {
    if (!room.playerNames.has(userId)) continue;
    room.playerNames.set(userId, displayName);
    broadcastRoomState(room);
    if (room.roomType === 'normal') roomChangeHandler?.(room, 'update');
  }
}

// ── 座位管理 ──

/** 清理玩家的待处理交换请求（内部）。 */
function cancelSeatSwapInternal(room: Room, requesterId: string): void {
  const pending = room.pendingSeatSwaps.get(requesterId);
  if (pending) {
    clearTimeout(pending.timer);
    room.pendingSeatSwaps.delete(requesterId);
  }
}

/** 移动到空座位。仅等待中允许。 */
export function moveSeat(roomId: string, playerId: string, targetSeat: number): Room | null {
  // 'connection' 宽判据(有连接无座的幽灵连接也可借此归位),见 requireWaitingRoom
  const room = requireWaitingRoom(roomId, playerId, 'connection');
  if (!room) return null;
  if (targetSeat < 0 || targetSeat >= room.seats.length) return null;
  if (room.seats[targetSeat] !== null) return null; // 目标座位已有人

  const currentSeat = room.seats.indexOf(playerId);
  if (currentSeat === targetSeat) return room; // no-op
  if (currentSeat >= 0) room.seats[currentSeat] = null;
  room.seats[targetSeat] = playerId;
  // 移座后取消自己的交换请求
  cancelSeatSwapInternal(room, playerId);
  return room;
}

/** 请求座位交换。仅等待中、目标座位有人时允许。
 *  返回 { room, targetPlayerId } 供调用方广播 seat_swap_request。 */
export function requestSeatSwap(
  roomId: string,
  requesterId: string,
  targetSeat: number,
): { room: Room; targetPlayerId: string; requesterSeat: number; expiresAt: number } | null {
  // 'connection' 宽判据,同 moveSeat(见 requireWaitingRoom)
  const room = requireWaitingRoom(roomId, requesterId, 'connection');
  if (!room) return null;
  if (targetSeat < 0 || targetSeat >= room.seats.length) return null;

  const targetPlayerId = room.seats[targetSeat];
  if (!targetPlayerId || targetPlayerId === requesterId) return null;

  const requesterSeat = room.seats.indexOf(requesterId);
  if (requesterSeat < 0) return null;

  // 清理已有请求（同一玩家只能有一个待处理交换）
  cancelSeatSwapInternal(room, requesterId);

  const expiresAt = Date.now() + SEAT_SWAP_TIMEOUT_MS;
  const timer = setTimeout(() => {
    expireSeatSwap(roomId, requesterId);
  }, SEAT_SWAP_TIMEOUT_MS);

  room.pendingSeatSwaps.set(requesterId, { targetSeat, expiresAt, timer });
  return { room, targetPlayerId, requesterSeat, expiresAt };
}

/** 响应座位交换请求。responderId 是被请求方（目标座位当前玩家）。
 *  accept=true 时执行交换，返回 { room, swapped: true }。
 *  accept=false 时仅清理请求，返回 { room, swapped: false }。 */
export function respondSeatSwap(
  roomId: string,
  responderId: string,
  requesterId: string,
  accept: boolean,
): { room: Room; swapped: boolean } | null {
  // 仅等待中可换座(与 moveSeat/requestSeatSwap 同族守卫,见 requireWaitingRoom)。
  // 缺此检查时,开局瞬间点「接受」会在对局进行中改写 seats,
  // 破坏断线重连的 ensureSeatOnReconnect 归位与座次显示。
  const room = requireWaitingRoom(roomId);
  if (!room) return null;

  const pending = room.pendingSeatSwaps.get(requesterId);
  if (!pending) return null;

  // 验证 responder 是目标座位的当前玩家
  if (room.seats[pending.targetSeat] !== responderId) return null;

  clearTimeout(pending.timer);
  room.pendingSeatSwaps.delete(requesterId);

  if (accept) {
    const requesterSeat = room.seats.indexOf(requesterId);
    if (requesterSeat < 0) return null;
    // 交换座位
    room.seats[requesterSeat] = responderId;
    room.seats[pending.targetSeat] = requesterId;
    return { room, swapped: true };
  }

  return { room, swapped: false };
}

/** 超时自动拒绝交换请求（由 setTimeout 触发）。 */
function expireSeatSwap(roomId: string, requesterId: string): void {
  const room = roomList.get(roomId);
  if (!room) return;
  const pending = room.pendingSeatSwaps.get(requesterId);
  if (!pending) return;
  room.pendingSeatSwaps.delete(requesterId);
  const responderId = room.seats[pending.targetSeat] ?? '';
  broadcastMessage(room, { type: 'seat_swap_result', success: false, requesterId, responderId });
  broadcastRoomState(room);
}

// ── 旁观者管理 ──

/** 以旁观者身份加入房间。不占 maxPlayers 名额。
 *  身份互斥：若该 playerId 当前是玩家（占座），先释放座位转为旁观，避免同一个人
 *  同时存在于 players 和 spectators（刷新/autoJoin 降级旁观场景常见）。 */
export function joinAsSpectator(
  roomId: string,
  spectatorId: string,
  sink: ConnectionSink,
  displayName?: string | null,
): Room | null {
  const room = roomList.get(roomId);
  if (!room) return null;
  if (displayName) room.playerNames.set(spectatorId, displayName);
  registerMembership(room, spectatorId, 'spectator', sink);
  return room;
}

/** 旁观者离开/断线：清理连接、授权和待处理申请。
 *  reason 语义同 leaveRoom('disconnect' 记入近期离开宽限表,见 Room.recentlyLeft)。 */
export function removeSpectator(
  roomId: string,
  spectatorId: string,
  reason: 'disconnect' | 'explicit' = 'explicit',
): Room | null {
  const room = roomList.get(roomId);
  // 同 leaveRoom:解除映射与房间存在性无关;按 roomId 收窄避免误删新房间映射
  unbindPlayerRoom(spectatorId, roomId);
  if (!room) return null;
  clearSpectatorMembership(room, spectatorId);
  // 仍在座位上(身份互斥的另一半不存在,防御性判断)则保留;否则彻底清除
  if (!room.seats.includes(spectatorId)) {
    room.playerNames.delete(spectatorId);
    if (reason === 'disconnect') recordRecentLeave(room, spectatorId, 'spectator');
  }
  return room;
}

/** 切换玩家身份。player↔spectator。「等待中」与「已结束」(上一局打完等重置)均允许——
 *  结束后旁观者点击空座位可直接入座,无需等房主点「再来一局」。
 *  身份互斥：切换后确保 playerId 只在一方（players 或 spectators），不留残留。 */
export function switchRole(
  roomId: string,
  playerId: string,
  newRole: 'player' | 'spectator',
  seat?: number,
): { room: Room | null; success: boolean } {
  const room = roomList.get(roomId);
  if (!room) return { room: null, success: false };
  if (room.status !== '等待中' && room.status !== '已结束') return { room, success: false };

  if (newRole === 'spectator') {
    // player → spectator
    const sink = room.players.get(playerId);
    if (!sink) return { room, success: false };
    registerMembership(room, playerId, 'spectator', sink);
    // 房主切旁观仍保留 hostId（管理权限不变）
    return { room, success: true };
  } else {
    // spectator → player
    const sink = room.spectators.get(playerId);
    if (!sink) return { room, success: false };
    // 容量判断用已占座位数（与客户端 playerCount 一致）。
    // 用 players.size 会因幽灵连接/断线残留误判满员。
    if (isRoomFull(room)) return { room, success: false };
    // 指定座位时校验：必须有效且为空
    if (seat !== undefined) {
      if (seat < 0 || seat >= room.seats.length || room.seats[seat] !== null) {
        return { room, success: false };
      }
    }
    registerMembership(room, playerId, 'player', sink);
    // 占据指定座位（或首个空座位）
    assignSeat(room, playerId, seat);
    return { room, success: true };
  }
}

/** 旁观者申请查看指定座次的视图。 */
export function requestView(roomId: string, spectatorId: string, targetSeat: number): Room | null {
  const room = roomList.get(roomId);
  if (!room) return null;
  if (!room.spectators.has(spectatorId)) return null;
  room.pendingViewRequests.set(spectatorId, targetSeat);
  return room;
}

/** 审批者是否为该座次的主人。调试房走游客模型(approverId=''),无稳定 userId 可校验。 */
function isSeatOwner(room: Room, approverId: string, seat: number): boolean {
  if (approverId === '') return true;
  return room.seats[seat] === approverId;
}

/** 玩家审批通过：设置 viewGrant。
 *  approverId 必须是目标座次的主人,且必须存在该旁观者针对该座次的申请——
 *  服务端不能依赖「客户端只给座主显示同意按钮」,否则任意本房玩家都能把
 *  旁观者授权到别人的座次(隐私泄漏)。调试房 approverId='' 保持游客模型。 */
export function approveView(
  roomId: string,
  approverId: string,
  spectatorId: string,
  targetSeat: number,
): Room | null {
  const room = roomList.get(roomId);
  if (!room) return null;
  if (!Number.isInteger(targetSeat) || targetSeat < 0 || targetSeat >= room.seats.length) return null;
  if (!isSeatOwner(room, approverId, targetSeat)) return null;
  if (room.pendingViewRequests.get(spectatorId) !== targetSeat) return null;
  room.viewGrants.set(spectatorId, targetSeat);
  room.pendingViewRequests.delete(spectatorId);
  return room;
}

/** 玩家拒绝申请:只能拒绝发往自己座次的申请。 */
export function rejectView(roomId: string, approverId: string, spectatorId: string): Room | null {
  const room = roomList.get(roomId);
  if (!room) return null;
  const seat = room.pendingViewRequests.get(spectatorId);
  if (seat === undefined) return null;
  if (!isSeatOwner(room, approverId, seat)) return null;
  room.pendingViewRequests.delete(spectatorId);
  return room;
}

/** 玩家撤销已授权:只能撤销发往自己座次的授权。 */
export function revokeView(roomId: string, approverId: string, spectatorId: string): Room | null {
  const room = roomList.get(roomId);
  if (!room) return null;
  const seat = room.viewGrants.get(spectatorId);
  if (seat === undefined) return null;
  if (!isSeatOwner(room, approverId, seat)) return null;
  room.viewGrants.delete(spectatorId);
  return room;
}

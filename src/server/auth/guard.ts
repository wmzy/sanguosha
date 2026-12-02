// src/server/auth/guard.ts — 会话身份守卫。
// 从请求解析登录用户:Cookie(浏览器)/ Authorization: Bearer(程序化客户端)/
// ?sgs_token=(SSE EventSource 无法带自定义头时的查询参数通道)。
// 供 routes/*/sse.ts 对非调试房间强制登录使用;调试房间保持开放(开发工具)。
import type { Context } from 'hono';
import { getCookie } from 'hono/cookie';
import { getUserById, getUserByToken, type PublicUser } from './store';
import { redeemStreamTicket } from './streamTickets';
import { getRoom, isRoomMember } from '../room';
import type { Room } from '../room';

/** 会话 Cookie 名(与 routes.ts 写入侧一致,收敛在此避免循环依赖)。 */
export const SESSION_COOKIE = 'sgs_session';

/** 从请求提取会话 token(Cookie → Bearer → 查询参数)。 */
export function extractSessionToken(c: Context): string | null {
  const bearer = c.req.header('Authorization');
  if (bearer && /^Bearer\s+/i.test(bearer)) {
    const token = bearer.replace(/^Bearer\s+/i, '').trim();
    if (token) return token;
  }
  const cookie = getCookie(c, SESSION_COOKIE);
  if (cookie) return cookie;
  const q = c.req.query('sgs_token');
  return q ?? null;
}

/** 解析当前登录用户;未登录/会话过期返回 null。 */
export async function getSessionUser(c: Context): Promise<PublicUser | null> {
  const token = extractSessionToken(c);
  if (!token) return null;
  return getUserByToken(token);
}

/** 会话身份解析结果:区分「无凭据」与「凭据无效/过期」,
 *  供需要细分 401 文案的调用方(rest 统一文案 / sse 过期专用文案)各自映射响应。 */
export type SessionIdentity =
  | { user: PublicUser }
  | { reason: 'no_token' }
  | { reason: 'invalid_token' };

/** 解析请求的登录身份:无凭据时不走 DB 查询直接短路标记。 */
export async function resolveSessionIdentity(c: Context): Promise<SessionIdentity> {
  if (!extractSessionToken(c)) return { reason: 'no_token' };
  const user = await getSessionUser(c);
  return user ? { user } : { reason: 'invalid_token' };
}

/** SSE 专用身份解析:优先一次性 sgs_ticket(可用后即焚),再回退 Cookie/Bearer/?sgs_token。
 *  票据无效直接判 invalid_token,不回退到旧 token 通道(避免票据错误时静默降级)。 */
export async function resolveStreamIdentity(c: Context): Promise<SessionIdentity> {
  const ticket = c.req.query('sgs_ticket');
  if (ticket) {
    const userId = redeemStreamTicket(ticket);
    if (!userId) return { reason: 'invalid_token' };
    const user = await getUserById(userId);
    return user ? { user } : { reason: 'invalid_token' };
  }
  return resolveSessionIdentity(c);
}

/** 非调试房间会话身份守卫:解析登录用户,未登录(无凭据或会话无效)返回 null(调用方回 401)。
 *  调试房间与房间列表/详情保持开放(浏览大厅无需登录)。 */
export async function requireUser(c: Context): Promise<PublicUser | null> {
  const identity = await resolveSessionIdentity(c);
  return 'user' in identity ? identity.user : null;
}

/** REST 操作者身份解析结果:error 区分「需登录」与「回退身份缺失」,
 *  由调用方(或 routes/helpers 的适配器)按各自路由家族映射 401/400 响应。 */
export type RoomActorResolution =
  | { playerId: string; error?: undefined }
  | { playerId?: undefined; error: 'unauthenticated' | 'missing_player_id' };

/** REST 操作者身份解析(原 resolveRoomActorId/resolveRestPlayerId 合并)。
 *  requireAuth: 非调试房语义(requireRoom 族路由经 routes/helpers 的
 *  resolveRoomRequestActor 统一推导 `!room || !room.isDebug`,房间不存在时
 *  fail-closed 要求登录)——强制取会话 userId,
 *  未登录返回 unauthenticated;否则回退 bodyPlayerId(调试房游客模型)。
 *  rejectMissingBodyId: 回退身份为空串时立即返回 missing_player_id
 *  (ready/config/换座族——否则任何人可伪造他人准备,或塞入垃圾 id 使 allReady
 *  的 size 相等判断永假 → 房间永远无法开局);缺省时原样返回空串,
 *  由调用方按各自 400 文案兜底(start/action/leave 族)。 */
export async function resolveRoomActor(
  c: Context,
  options: { requireAuth: boolean; rejectMissingBodyId?: boolean },
  bodyPlayerId: string,
): Promise<RoomActorResolution> {
  if (options.requireAuth) {
    const user = await requireUser(c);
    return user ? { playerId: user.id } : { error: 'unauthenticated' };
  }
  if (!bodyPlayerId && options.rejectMissingBodyId) return { error: 'missing_player_id' };
  return { playerId: bodyPlayerId };
}

/** 非调试房间的会话身份+角色校验核心(requireRoomMember/requireSessionHost/
 *  resolveApprover 三守卫共用):调试房间或房间不存在时放行('open',游客模型,
 *  user 为 null),未登录 'unauthenticated',登录但角色不符 'forbidden',
 *  通过 'ok' 并携带 user。check 口径:
 *  - 'member': 本房成员(players ∪ spectators,log/chat/history 读取族)
 *  - 'player': 本房玩家(players,旁观查看审批族)
 *  - 'host':   房主(hostId 匹配;调试房无房主,由 'open' 分支先行放行)
 *  失败响应形状(REST Response / SSE {error,status})由各调用方映射,
 *  本函数不构造响应。 */
export type RoomAccess =
  | { kind: 'open'; user: null }
  | { kind: 'unauthenticated'; user: null }
  | { kind: 'forbidden'; user: PublicUser }
  | { kind: 'ok'; user: PublicUser };

export async function checkRoomAccess(
  c: Context,
  room: Room | null,
  check: 'member' | 'player' | 'host',
): Promise<RoomAccess> {
  if (!room || room.isDebug) return { kind: 'open', user: null };
  const user = await requireUser(c);
  if (!user) return { kind: 'unauthenticated', user: null };
  const allowed =
    check === 'member'
      ? isRoomMember(room, user.id)
      : check === 'player'
        ? room.players.has(user.id)
        : room.hostId === user.id;
  return allowed ? { kind: 'ok', user } : { kind: 'forbidden', user };
}

/** 审批者(批准/拒绝/撤销旁观者查看申请)必须是本房玩家。
 *  非调试房间按会话 userId 校验 players 成员资格;调试房保持游客模型。 */
export async function resolveApprover(
  c: Context,
  roomId: string,
): Promise<{ playerId: string } | { error: string; status: 401 | 403 }> {
  const access = await checkRoomAccess(c, getRoom(roomId), 'player');
  if (access.kind === 'ok') return { playerId: access.user.id };
  if (access.kind === 'open') return { playerId: '' };
  if (access.kind === 'unauthenticated') return { error: '请先登录', status: 401 };
  return { error: '仅房间内玩家可操作', status: 403 };
}

/** 解析房主身份(对局历史删除族路由共用):非调试房优先会话(登录用户 id),
 *  否则 ?playerId= 查询参数或 body。 */
export async function resolvePlayerIdFromBodyOrQuery(
  c: Context,
  room: Room | null,
): Promise<string | null> {
  if (room && !room.isDebug) {
    const user = await requireUser(c);
    return user ? user.id : null;
  }
  const q = c.req.query('playerId');
  if (q) return q;
  try {
    const raw = await c.req.json<Record<string, unknown>>();
    if (raw && typeof raw.playerId === 'string') return raw.playerId;
  } catch {
    /* DELETE 无 body 是合法情况 */
  }
  return null;
}

// src/server/auth/streamTickets.ts — SSE 短时效一次性票据。
//
// EventSource 无法设置 Authorization 头,程序化客户端此前把 30 天会话 token 放进
// URL 查询参数(Cookie→Bearer→?sgs_token 的最后一级),会进入代理访问日志与浏览器历史。
// 本模块签发短时效(60s)、一次性(SET 后即删)的流票据,客户端连接 SSE 时用
// ?sgs_ticket=,泄漏面从「30 天会话」缩小到「一次连接」。
import { randomBytes } from 'node:crypto';

const TICKET_TTL_MS = 60_000;

interface StreamTicket {
  userId: string;
  expiresAt: number;
}

const tickets = new Map<string, StreamTicket>();

/** 签发流票据。顺带清理过期条目,避免长期运行的内存增长。 */
export function issueStreamTicket(
  userId: string,
  now = Date.now(),
): { ticket: string; expiresAt: number } {
  for (const [key, value] of tickets) {
    if (value.expiresAt <= now) tickets.delete(key);
  }
  const ticket = randomBytes(32).toString('hex');
  const expiresAt = now + TICKET_TTL_MS;
  tickets.set(ticket, { userId, expiresAt });
  return { ticket, expiresAt };
}

/** 兑换流票据:一次性(成功即删除);未知/过期返回 null。 */
export function redeemStreamTicket(ticket: string, now = Date.now()): string | null {
  const entry = tickets.get(ticket);
  if (!entry) return null;
  tickets.delete(ticket);
  if (entry.expiresAt <= now) return null;
  return entry.userId;
}

/** 测试用:清空未兑换票据(避免跨用例干扰)。 */
export function _resetStreamTicketsForTests(): void {
  tickets.clear();
}

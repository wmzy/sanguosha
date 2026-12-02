// server/middleware/cors.ts — CORS 中间件
import type { MiddlewareHandler } from 'hono';

/** 允许的来源:
 *  - 无 Origin(同源/非浏览器客户端)→ `*`(不带凭据,安全);
 *  - 设置 SGS_ALLOWED_ORIGINS(逗号分隔)→ 仅放行列出的 Origin;
 *  - 未设置 → 回显请求 Origin(兼容本地/局域网开发;生产建议显式配置白名单)。
 *  不返回 Access-Control-Allow-Credentials,跨源脚本读不到 Cookie 鉴权响应。 */
function resolveAllowedOrigin(origin: string | undefined): string | null {
  if (!origin) return '*';
  const allowlist = (process.env.SGS_ALLOWED_ORIGINS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (allowlist.length === 0) return origin;
  return allowlist.includes(origin) ? origin : null;
}

export const cors: MiddlewareHandler = async (c, next) => {
  const allowed = resolveAllowedOrigin(c.req.header('Origin'));

  if (c.req.method === 'OPTIONS') {
    if (allowed !== null) c.header('Access-Control-Allow-Origin', allowed);
    c.header('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
    c.header('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Requested-With');
    c.header('Access-Control-Max-Age', '86400');
    return c.body(null, 204);
  }

  await next();

  if (allowed !== null) c.header('Access-Control-Allow-Origin', allowed);
};

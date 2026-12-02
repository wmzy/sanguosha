// src/server/routes/profile-routes.ts — 个人战绩 API。
// GET /api/me/stats   → { games, wins, losses, winRate }
// GET /api/me/history → 最近对局(默认 20,上限 100)
import type { Hono } from 'hono';
import { requireUser } from '../auth/guard';
import { authRequired } from './helpers';
import { getUserGameHistory, getUserGameStats } from '../gameResults';

export function applyProfileRoutes(app: Hono): void {
  app.get('/api/me/stats', async (c) => {
    const user = await requireUser(c);
    if (!user) return authRequired(c);
    return c.json(await getUserGameStats(user.id));
  });

  app.get('/api/me/history', async (c) => {
    const user = await requireUser(c);
    if (!user) return authRequired(c);
    const raw = Number(c.req.query('limit') ?? 20);
    const limit = Number.isFinite(raw) ? Math.floor(raw) : 20;
    return c.json(await getUserGameHistory(user.id, limit));
  });
}

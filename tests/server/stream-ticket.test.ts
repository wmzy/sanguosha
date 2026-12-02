// tests/server/stream-ticket.test.ts
// SSE 短时效票据:一次性/过期语义 + 签发端点鉴权。
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Hono } from 'hono';
import {
  issueStreamTicket,
  redeemStreamTicket,
  _resetStreamTicketsForTests,
} from '../../src/server/auth/streamTickets';
import { applyAuthRoutes } from '../../src/server/auth/routes';
import { initRoomStore, closeRoomStore } from '../../src/server/roomStore';

describe('stream ticket', () => {
  it('一次性兑换,过期失效', () => {
    _resetStreamTicketsForTests();
    const { ticket, expiresAt } = issueStreamTicket('user-1', 1000);
    expect(expiresAt).toBe(61_000);
    expect(redeemStreamTicket(ticket, 2000)).toBe('user-1');
    expect(redeemStreamTicket(ticket, 2000)).toBeNull(); // 已用
    const expired = issueStreamTicket('user-2', 1000);
    expect(redeemStreamTicket(expired.ticket, 70_000)).toBeNull();
    expect(redeemStreamTicket('unknown', 1000)).toBeNull();
  });
});

describe('POST /api/auth/stream-ticket', () => {
  const app = new Hono();
  beforeAll(async () => {
    await initRoomStore(':memory:');
    applyAuthRoutes(app);
  });
  afterAll(async () => {
    await closeRoomStore();
  });

  it('登录后可签发;无凭据 401', async () => {
    const username = `ticket${process.pid}`;
    const reg = await app.fetch(
      new Request('http://localhost/api/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password: 'pass123' }),
      }),
    );
    expect(reg.status).toBe(200);
    const cookie = reg.headers.get('set-cookie')!.split(';')[0];

    const issued = await app.fetch(
      new Request('http://localhost/api/auth/stream-ticket', {
        method: 'POST',
        headers: { Cookie: cookie },
      }),
    );
    expect(issued.status).toBe(200);
    const body = (await issued.json()) as { ticket: string; expiresAt: number };
    expect(body.ticket).toMatch(/^[0-9a-f]{64}$/);
    expect(redeemStreamTicket(body.ticket)).toBeTruthy();

    const anonymous = await app.fetch(
      new Request('http://localhost/api/auth/stream-ticket', { method: 'POST' }),
    );
    expect(anonymous.status).toBe(401);
  });
});

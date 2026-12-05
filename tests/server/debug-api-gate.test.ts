// tests/server/debug-api-gate.test.ts
// 调试面(调试房创建/加入、快照落盘)默认只对非 production 开启;
// 生产进程未显式 SGS_DEBUG_API=1 时必须 404(免鉴权端点不得暴露在公网)。
import { describe, it, expect, afterEach } from 'vitest';
import { app } from '../../src/server/app';

const prevDebug = process.env.SGS_DEBUG_API;
const prevNodeEnv = process.env.NODE_ENV;

afterEach(() => {
  if (prevDebug === undefined) delete process.env.SGS_DEBUG_API;
  else process.env.SGS_DEBUG_API = prevDebug;
  if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
  else process.env.NODE_ENV = prevNodeEnv;
});

const postJson = (path: string, body: unknown) =>
  app.request(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

describe('调试接口环境开关', () => {
  it('SGS_DEBUG_API=0:调试房与快照端点 404', async () => {
    process.env.SGS_DEBUG_API = '0';
    expect((await postJson('/api/debug-room', { playerCount: 2 })).status).toBe(404);
    expect((await postJson('/api/debug-room/x/join', { playerId: 'p' })).status).toBe(404);
    expect(
      (
        await postJson('/api/snapshot', {
          roomId: 'x',
          perspective: 0,
          frontendSeqs: {},
          frontendViews: {},
        })
      ).status,
    ).toBe(404);
  });

  it('SGS_DEBUG_API=1:放行到路由(参数校验而非 404)', async () => {
    process.env.SGS_DEBUG_API = '1';
    const res = await postJson('/api/debug-room', {});
    expect(res.status).not.toBe(404);
  });

  it('未设置时:production 关闭,非 production 开启', async () => {
    delete process.env.SGS_DEBUG_API;
    process.env.NODE_ENV = 'production';
    expect((await postJson('/api/debug-room', { playerCount: 2 })).status).toBe(404);
    process.env.NODE_ENV = 'test';
    expect((await postJson('/api/debug-room', {})).status).not.toBe(404);
  });
});

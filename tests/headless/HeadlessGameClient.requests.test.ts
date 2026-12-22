// tests/headless/HeadlessGameClient.requests.test.ts
// HGC 受保护 REST 请求回归：Bearer 透传、HTTP 错误可观察且只报告一次；
// 拒绝通道(SSE actionRejected)与错误通道(HTTP 失败)互斥；在途 action 重复提交去重。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HeadlessGameClient } from '../../src/client/headless/HeadlessGameClient';

class MockEventSource {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 2;
  static last: MockEventSource | null = null;
  readyState = MockEventSource.CONNECTING;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(_url: string) {
    MockEventSource.last = this;
  }

  close() {
    this.readyState = MockEventSource.CLOSED;
  }
}

/** 同一条回应动作(每次新建对象,字段顺序一致 → 在途去重键一致) */
const action = () => ({ skillId: '闪', actionType: 'respond', ownerId: 0, params: {}, baseSeq: 0 });

/** fetch 桩:join 返回房间身份,其余返回 {};actionHandler 可替换 /action 的响应。
 *  返回 /action 请求体列表(断言实际发出的 POST 次数)。 */
function stubFetch(actionHandler?: () => Promise<Response>): string[] {
  const actionBodies: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, opts?: RequestInit) => {
      if (url.endsWith('/join')) {
        return new Response(JSON.stringify({ roomId: 'ROOM', playerId: 'P1' }), { status: 200 });
      }
      if (url.endsWith('/action')) {
        actionBodies.push(opts?.body as string);
        return actionHandler ? actionHandler() : new Response('{}', { status: 200 });
      }
      return new Response('{}', { status: 200 });
    }),
  );
  return actionBodies;
}

describe('HeadlessGameClient 受保护 REST 请求', () => {
  beforeEach(() => {
    MockEventSource.last = null;
    vi.stubGlobal('EventSource', MockEventSource);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('action HTTP 401 只走错误通道一次(拒绝标记仍置位供 runPlay 轮询)', async () => {
    const errors: Error[] = [];
    const rejected: (string | undefined)[] = [];
    stubFetch();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url.endsWith('/join')) {
          return new Response(JSON.stringify({ roomId: 'ROOM', playerId: 'P1' }), { status: 200 });
        }
        if (url.endsWith('/action')) {
          return new Response(JSON.stringify({ error: '请先登录' }), { status: 401 });
        }
        return new Response('{}', { status: 200 });
      }),
    );

    const hgc = new HeadlessGameClient(
      'http://test',
      {
        onError: (error) => errors.push(error),
        onActionRejected: (reason) => rejected.push(reason),
      },
      { token: 'expired-token' },
    );
    await hgc.joinRoom('ROOM', 'P1');
    hgc.sendAction({ skillId: '杀', actionType: 'use', ownerId: 0, params: {}, baseSeq: 0 });
    await vi.waitFor(() => expect(errors).toHaveLength(1));

    expect(hgc.consumeActionRejected()).toBe(true);
    expect(hgc.consumeActionRejected()).toBe(false);
    // HTTP 失败只进错误通道:拒绝通道专属 SSE actionRejected,UI 对两条通道都提示也不重复
    expect(rejected).toHaveLength(0);
    expect(errors).toHaveLength(1);
    expect(errors[0].message).toContain('请先登录');
    expect((errors[0] as Error & { status?: number }).status).toBe(401);
    hgc.disconnect();
  });

  it('SSE actionRejected(引擎 validate 文案)只走拒绝通道', async () => {
    const errors: Error[] = [];
    const rejected: (string | undefined)[] = [];
    stubFetch();
    const hgc = new HeadlessGameClient('http://test', {
      onError: (error) => errors.push(error),
      onActionRejected: (reason) => rejected.push(reason),
    });
    await hgc.joinRoom('ROOM', 'P1');
    await vi.waitFor(() => expect(MockEventSource.last).not.toBeNull());

    MockEventSource.last!.onmessage?.({
      data: JSON.stringify({ type: 'actionRejected', reason: '目标不在攻击范围内' }),
    });

    expect(rejected).toEqual(['目标不在攻击范围内']);
    expect(hgc.consumeActionRejected()).toBe(true);
    expect(hgc.consumeActionRejectReason()).toBe('目标不在攻击范围内');
    expect(errors).toHaveLength(0);
    hgc.disconnect();
  });

  it('在途 action 重复提交只发一次 POST;返回后同一动作可再次发送', async () => {
    let resolveAction: (resp: Response) => void = () => {};
    const bodies = stubFetch(
      () =>
        new Promise<Response>((resolve) => {
          resolveAction = resolve;
        }),
    );
    const hgc = new HeadlessGameClient('http://test');
    await hgc.joinRoom('ROOM', 'P1');

    hgc.sendAction(action());
    hgc.sendAction(action());
    hgc.sendAction(action());
    expect(bodies).toHaveLength(1);

    resolveAction(new Response('{}', { status: 200 }));
    // POST 结束后去重解除:同一动作可再次发出
    await vi.waitFor(() => {
      hgc.sendAction(action());
      expect(bodies).toHaveLength(2);
    });
    hgc.disconnect();
  });

  it('POST 悬挂超过去重时效后,同一动作不再被丢弃', async () => {
    let resolveAction: (resp: Response) => void = () => {};
    const bodies = stubFetch(
      () =>
        new Promise<Response>((resolve) => {
          resolveAction = resolve;
        }),
    );
    const hgc = new HeadlessGameClient('http://test');
    await hgc.joinRoom('ROOM', 'P1');

    hgc.sendAction(action());
    hgc.sendAction(action());
    expect(bodies).toHaveLength(1);

    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 60_000);
    hgc.sendAction(action());
    expect(bodies).toHaveLength(2);

    resolveAction(new Response('{}', { status: 200 }));
    hgc.disconnect();
  });
});

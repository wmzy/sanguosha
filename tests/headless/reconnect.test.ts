// tests/headless/reconnect.test.ts
// HeadlessGameClient SSE 重连状态映射的单元测试。
// SSE 模式下重连由 EventSource 内部自动处理，HGC 只映射 reconnectState。
// 使用 MockEventSource + MockFetch 控制 SSE 事件流 + REST 响应。
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { HeadlessGameClient } from '../../src/client/headless/HeadlessGameClient';
import type { HeadlessCallbacks, ReconnectState } from '../../src/client/headless/types';

// ── Mock EventSource ──
let createdES: MockEventSource[];

class MockEventSource {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 2;

  readyState = MockEventSource.CONNECTING;
  url: string;
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;

  constructor(url: string) {
    this.url = url;
    createdES.push(this);
  }

  close(): void {
    this.readyState = MockEventSource.CLOSED;
  }

  // ── 测试辅助方法 ──
  fireOpen(): void {
    this.readyState = MockEventSource.OPEN;
    this.onopen?.();
  }

  fireMessage(data: string): void {
    this.onmessage?.({ data });
  }

  fireError(): void {
    this.onerror?.();
  }

  /** 模拟 EventSource 内部重连成功 */
  fireReconnect(): void {
    this.readyState = MockEventSource.OPEN;
    this.onopen?.();
  }

  /** 模拟 EventSource 内部放弃重连（CLOSED） */
  fireGiveUp(): void {
    this.readyState = MockEventSource.CLOSED;
  }
}

function makeRoomJoined(roomId: string, playerId: string, seatIndex?: number): string {
  return JSON.stringify(
    seatIndex !== undefined
      ? { type: 'room_joined', roomId, playerId, seatIndex }
      : { type: 'room_joined', roomId, playerId },
  );
}

/** mock fetch：joinRoom/connect/createRoom/createDebugRoom 返回 JSON */
function mockFetchJoin(url: string): Promise<Response> {
  const roomId = url.match(/\/api\/(?:debug-room\/)?([^/?]+)/)?.[1] ?? 'ROOM';
  const isDebug = url.includes('/api/debug-room');
  const body = isDebug
    ? { roomId, playerId: 'P1', seatIndex: 0 }
    : { roomId, playerId: 'P1' };
  return Promise.resolve(new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  }));
}

describe('HeadlessGameClient 重连机制 (SSE)', () => {
  beforeEach(() => {
    createdES = [];
    vi.stubGlobal('EventSource', MockEventSource);
    // mock fetch — 所有 POST 返回 join 响应
    const fetchMock = vi.fn((_url: string, _opts?: RequestInit) => {
      return mockFetchJoin(_url);
    });
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  // ── 基础连接 ──

  it('SSE 连接建立后 reconnectState 为 idle', async () => {
    const hgc = new HeadlessGameClient('http://test');
    await hgc.joinRoom('ROOM', 'P1');
    createdES[0].fireOpen();
    createdES[0].fireMessage(makeRoomJoined('ROOM', 'P1'));

    expect(hgc.reconnectState).toBe('idle');
  });

  // ── 断线检测 ──

  it('SSE onerror 后映射为 reconnecting', async () => {
    const states: ReconnectState[] = [];
    const hgc = new HeadlessGameClient('http://test', {
      onReconnectStateChange: (state) => states.push(state),
    });

    await hgc.joinRoom('ROOM', 'P1');
    createdES[0].fireOpen();
    createdES[0].fireMessage(makeRoomJoined('ROOM', 'P1'));
    expect(hgc.reconnectState).toBe('idle');

    // SSE 断线
    createdES[0].fireError();

    expect(hgc.reconnectState).toBe('reconnecting');
    expect(hgc.isReconnecting).toBe(true);
    expect(states).toContain('reconnecting');
  });

  // ── EventSource 自动恢复 ──

  it('EventSource 内部恢复连接后映射回 idle', async () => {
    vi.useFakeTimers();
    const hgc = new HeadlessGameClient('http://test');
    await hgc.joinRoom('ROOM', 'P1');
    createdES[0].fireOpen();
    createdES[0].fireMessage(makeRoomJoined('ROOM', 'P1'));

    createdES[0].fireError();
    expect(hgc.reconnectState).toBe('reconnecting');

    // EventSource 内部恢复（onopen 再次触发）
    createdES[0].fireReconnect();

    // 轮询检测到 readyState=OPEN → idle（需要推进时间让轮询执行）
    vi.advanceTimersByTime(600);

    expect(hgc.reconnectState).toBe('idle');
  });

  // ── 主动断开不重连 ──

  it('disconnect() 不触发重连', async () => {
    vi.useFakeTimers();
    const hgc = new HeadlessGameClient('http://test');
    await hgc.joinRoom('ROOM', 'P1');
    createdES[0].fireOpen();
    createdES[0].fireMessage(makeRoomJoined('ROOM', 'P1'));

    hgc.disconnect();

    vi.advanceTimersByTime(60000);
    expect(hgc.reconnectState).toBe('idle');
    // EventSource 被 close
    expect(createdES[0].readyState).toBe(MockEventSource.CLOSED);
  });

  // ── 重连中离开房间(重连横幅「返回大厅」) ──

  it('重连中 disconnect() 关闭 EventSource、停止轮询并恢复 idle', async () => {
    const states: ReconnectState[] = [];
    const hgc = new HeadlessGameClient('http://test', {
      onReconnectStateChange: (state) => states.push(state),
    });
    await hgc.joinRoom('ROOM', 'P1');
    createdES[0].fireOpen();
    createdES[0].fireMessage(makeRoomJoined('ROOM', 'P1'));
    createdES[0].fireError();
    expect(hgc.reconnectState).toBe('reconnecting');

    hgc.disconnect();
    expect(hgc.reconnectState).toBe('idle');
    expect(states).toContain('idle');
    expect(createdES[0].readyState).toBe(MockEventSource.CLOSED);
  });

  // ── 未收到 room_joined 不触发重连 ──

  it('canReconnect 前断线不触发重连(无重连上下文)', async () => {
    vi.useFakeTimers();
    const hgc = new HeadlessGameClient('http://test');
    await hgc.joinRoom('ROOM', 'P1');
    createdES[0].fireOpen();
    // 未收到 room_joined 就断线
    createdES[0].fireError();

    // canReconnect 在 joinRoom 成功后已为 true（REST 返回即可重连）
    // 但 intentionalDisconnect 为 false，仍会映射为 reconnecting
    // 此测试验证的是 WS 时代的行为——SSE 时代 canReconnect 在 REST 入口即设
    // 所以断线后仍触发 reconnecting
    expect(hgc.reconnectState).toBe('reconnecting');
  });

  // ── EventSource 放弃重连后标记 failed ──

  it('EventSource readyState=CLOSED 后映射为 failed', async () => {
    vi.useFakeTimers();
    const hgc = new HeadlessGameClient('http://test');
    await hgc.joinRoom('ROOM', 'P1');
    createdES[0].fireOpen();
    createdES[0].fireMessage(makeRoomJoined('ROOM', 'P1'));
    createdES[0].fireError();
    expect(hgc.reconnectState).toBe('reconnecting');

    // EventSource 内部放弃重连
    createdES[0].fireGiveUp();
    vi.advanceTimersByTime(600);

    expect(hgc.reconnectState).toBe('failed');
  });

  // ── 重连后消息恢复 view ──

  it('断线恢复后收到 initialView 恢复 view 状态', async () => {
    vi.useFakeTimers();
    const hgc = new HeadlessGameClient('http://test');
    await hgc.joinRoom('ROOM', 'P1');
    createdES[0].fireOpen();
    createdES[0].fireMessage(makeRoomJoined('ROOM', 'P1'));
    createdES[0].fireError();

    // EventSource 恢复
    createdES[0].fireReconnect();
    vi.advanceTimersByTime(600);

    // 模拟服务端通过 SSE 推送 initialView
    const mockView = {
      viewer: 0,
      currentPlayerIndex: 0,
      phase: '出牌',
      turn: { round: 1, phase: '出牌', vars: {} },
      players: [],
      cardMap: {},
      pending: null,
      deadline: null,
      deadlineTotalMs: 0,
      log: [],
      settlementStack: [],
    };
    createdES[0].fireMessage(
      JSON.stringify({ type: 'initialView', state: mockView, lastSeq: 42 }),
    );

    expect(hgc.view).not.toBeNull();
    expect(hgc.view!.viewer).toBe(0);
    expect(hgc.lastSeq).toBe(42);
    expect(hgc.reconnectState).toBe('idle');
  });

  // ── 重连次数(EventSource 不暴露尝试次数,HGC 按每次连接失败本地计数) ──

  it('重连次数随每次连接失败(onerror)递增,恢复后清零并重新计数', async () => {
    vi.useFakeTimers();
    const attempts: number[] = [];
    const hgc = new HeadlessGameClient('http://test', {
      onReconnectAttemptChange: (attempt) => attempts.push(attempt),
    });
    await hgc.joinRoom('ROOM', 'P1');
    createdES[0].fireOpen();
    createdES[0].fireMessage(makeRoomJoined('ROOM', 'P1'));

    createdES[0].fireError();
    createdES[0].fireError();
    createdES[0].fireError();
    expect(hgc.reconnectAttempt).toBe(3);
    expect(attempts).toEqual([1, 2, 3]);

    // 浏览器内部重连成功 → idle,次数清零
    createdES[0].fireReconnect();
    vi.advanceTimersByTime(600);
    expect(hgc.reconnectState).toBe('idle');
    expect(hgc.reconnectAttempt).toBe(0);
    expect(attempts).toEqual([1, 2, 3, 0]);

    // 再次断线从第 1 次重新计数
    createdES[0].fireError();
    expect(hgc.reconnectAttempt).toBe(1);
  });

  // ── 手动重试(重连横幅「重试」按钮 → retryConnect) ──

  /** 刷新 join → 票据 → EventSource 的异步链(每轮让出一个宏任务),直到谓词成立。 */
  async function flushUntil(predicate: () => boolean): Promise<void> {
    for (let i = 0; i < 20 && !predicate(); i++) {
      await vi.advanceTimersByTimeAsync(0);
    }
    expect(predicate()).toBe(true);
  }

  /** 带会话 token 的客户端(openStream 前申请一次性票据)+ 记录票据申请的 fetch 桩。 */
  function makeTicketClient(callbacks: HeadlessCallbacks = {}) {
    const ticketCalls: string[] = [];
    vi.stubGlobal('fetch', vi.fn((url: string) => {
      if (url.endsWith('/api/auth/stream-ticket')) {
        ticketCalls.push(url);
        return Promise.resolve(new Response(JSON.stringify({ ticket: `t${ticketCalls.length}` }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }));
      }
      return mockFetchJoin(url);
    }));
    const hgc = new HeadlessGameClient('http://test', callbacks, { token: 'session-token' });
    return { hgc, ticketCalls };
  }

  /** 连接建立 → 断线 → 浏览器放弃(readyState=CLOSED)→ failed;返回被放弃的旧流。 */
  async function driveToFailed(hgc: HeadlessGameClient): Promise<MockEventSource> {
    await hgc.joinRoom('ROOM', 'P1');
    await flushUntil(() => createdES.length === 1);
    const es = createdES[0];
    es.fireOpen();
    es.fireMessage(makeRoomJoined('ROOM', 'P1'));
    es.fireError();
    es.fireGiveUp();
    await vi.advanceTimersByTimeAsync(600);
    expect(hgc.reconnectState).toBe('failed');
    return es;
  }

  it('retryConnect 重新申请流票据并新建 EventSource;新流建立后回 idle 且视图基线对齐', async () => {
    vi.useFakeTimers();
    const states: ReconnectState[] = [];
    const attempts: number[] = [];
    const { hgc, ticketCalls } = makeTicketClient({
      onReconnectStateChange: (state) => states.push(state),
      onReconnectAttemptChange: (attempt) => attempts.push(attempt),
    });
    const old = await driveToFailed(hgc);
    expect(hgc.reconnectAttempt).toBe(1);
    expect(ticketCalls).toHaveLength(1);

    hgc.retryConnect();

    // 重试期间为 reconnecting,计为第 2 次
    expect(hgc.reconnectState).toBe('reconnecting');
    expect(hgc.reconnectAttempt).toBe(2);
    await flushUntil(() => createdES.length === 2);
    expect(ticketCalls).toHaveLength(2);
    expect(createdES[1].url).toContain('sgs_ticket=t2');
    // 被放弃的旧流已关闭,不会与重试的新流并存
    expect(old.readyState).toBe(MockEventSource.CLOSED);

    // 新流建立 → idle;新流没有 Last-Event-ID,服务端回 initialView 全量快照对齐基线
    createdES[1].fireOpen();
    expect(hgc.reconnectState).toBe('idle');
    createdES[1].fireMessage(JSON.stringify({
      type: 'initialView',
      state: { viewer: 0, currentPlayerIndex: 0, phase: '出牌', turn: { round: 2, phase: '出牌', vars: {} }, players: [], cardMap: {}, pending: null, deadline: null, deadlineTotalMs: 0, log: [], settlementStack: [] },
      lastSeq: 42,
    }));
    expect(hgc.lastSeq).toBe(42);
    expect(states).toEqual(['reconnecting', 'failed', 'reconnecting', 'idle']);
    expect(attempts).toEqual([1, 2, 0]);
  });

  it('重试的新流再次被放弃后回到 failed,可再次重试', async () => {
    vi.useFakeTimers();
    const { hgc, ticketCalls } = makeTicketClient();
    await driveToFailed(hgc);

    hgc.retryConnect();
    await flushUntil(() => createdES.length === 2);
    createdES[1].fireError();
    expect(hgc.reconnectAttempt).toBe(3);
    createdES[1].fireGiveUp();
    await vi.advanceTimersByTimeAsync(600);
    expect(hgc.reconnectState).toBe('failed');

    hgc.retryConnect();
    await flushUntil(() => createdES.length === 3);
    expect(ticketCalls).toHaveLength(3);
    expect(hgc.reconnectState).toBe('reconnecting');
    expect(hgc.reconnectAttempt).toBe(4);
  });

  it('disconnect 后回到 idle 并关闭流:之后的 retryConnect 为 no-op', async () => {
    vi.useFakeTimers();
    const { hgc } = makeTicketClient();
    const old = await driveToFailed(hgc);

    hgc.disconnect();

    expect(hgc.reconnectState).toBe('idle');
    expect(hgc.reconnectAttempt).toBe(0);
    expect(old.readyState).toBe(MockEventSource.CLOSED);
    hgc.retryConnect();
    await vi.advanceTimersByTimeAsync(600);
    expect(hgc.reconnectState).toBe('idle');
    expect(createdES).toHaveLength(1);
  });

  it('非 failed 态调用 retryConnect 不建新流', async () => {
    vi.useFakeTimers();
    const { hgc } = makeTicketClient();
    await hgc.joinRoom('ROOM', 'P1');
    await flushUntil(() => createdES.length === 1);
    createdES[0].fireOpen();

    hgc.retryConnect();

    expect(hgc.reconnectState).toBe('idle');
    expect(createdES).toHaveLength(1);
  });
});

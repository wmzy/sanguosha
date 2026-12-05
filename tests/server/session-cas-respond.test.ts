// tests/server/session-cas-respond.test.ts
// 验证 session.handleAction 的行为:
// respond 路径(该 ownerId 有 pending slot)始终被接受(并行选将不卡死)。
//
// 核心场景:并行选将时多个玩家同时 respond,state.seq 连续 +1,
// 后发的 respond 基于旧 lastSeq 仍能被引擎 validate 接受。
//
// 测试通过 reflection 访问 session.state(私有),用真实 dispatch 路径验证。
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import '../../src/engine/atoms';
import { GameSession } from '../../src/server/session';
import { deletePersistedRoom } from '../../src/server/persistence';
import type { Room } from '../../src/server/room';
import type { GameState } from '../../src/engine/types';

// 跟踪本文件创建的房间 id,afterEach 清理持久化文件,避免 data/rooms/ 残留
// 被下次 dev server 启动恢复成僵尸 session。
const trackedRoomIds: string[] = [];
afterEach(async () => {
  await Promise.all(
    trackedRoomIds.splice(0).map((id) => deletePersistedRoom(id).catch(() => {})),
  );
});

function makeRoom(): Room {
  const room: Room = {
    id: `test-room-${Math.random().toString(36).slice(2, 8)}`,
    name: '测试',
    maxPlayers: 4,
    players: new Map(),
    isDebug: true,
    createdAt: Date.now(),
    status: '进行中',
    config: { name: '测试', timeoutSec: 30, charPool: 'all', handSize: 4 },
    spectators: new Map(),
    viewGrants: new Map(),
    pendingViewRequests: new Map(),
    seats: [null, null, null, null],
    playerNames: new Map(),
    passwordHash: null,
    roomType: 'quick',
    chatUsage: new Map(),
    chatHistory: [],
    pendingSeatSwaps: new Map(),
  } as unknown as Room;
  trackedRoomIds.push(room.id);
  return room;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** 通过 reflection 取 session.state(私有字段) */
function getState(session: GameSession): GameState {
  return (session as unknown as { state: GameState }).state;
}

describe('session.handleAction:CAS 删除后 respond 被接受', () => {
  let session: GameSession;

  beforeEach(() => {
    session = new GameSession(makeRoom(), true, 42);
  });

  it('baseSeq 超前被拒并带原因;同槽位并发只接受一条', async () => {
    await session.startGame(4);
    const state = getState(session);
    for (let i = 0; i < 100 && state.pendingSlots.size === 0; i++) await sleep(10);
    const lordSlot = [...state.pendingSlots.values()][0];
    const atom = lordSlot.atom as { target: number; candidates: Array<{ name: string }> };
    const lordTarget = atom.target;
    const choice = atom.candidates[0].name;

    // 1) 超前 baseSeq:必须被拒且带协议原因(旧实现静默 accepted、状态不动)
    const ahead = await session.handleAction('p0', {
      skillId: '系统规则',
      actionType: '选将',
      ownerId: lordTarget,
      params: { character: choice },
      baseSeq: state.seq + 1,
    });
    expect(ahead.accepted).toBe(false);
    expect(ahead.reason).toBe('staleSeq');
    expect(state.players[lordTarget].character).toBe('');

    // 2) 同一槽位并发提交:逐 session 队列保证按到达顺序处理,只有第一条生效
    const [first, second] = await Promise.all([
      session.handleAction('p0', {
        skillId: '系统规则',
        actionType: '选将',
        ownerId: lordTarget,
        params: { character: choice },
        baseSeq: state.seq,
      }),
      session.handleAction('p0', {
        skillId: '系统规则',
        actionType: '选将',
        ownerId: lordTarget,
        params: { character: atom.candidates[1]?.name ?? choice },
        baseSeq: state.seq,
      }),
    ]);
    expect(first.accepted).toBe(true);
    expect(second.accepted).toBe(false);
    expect(typeof second.reason).toBe('string');
    expect(state.players[lordTarget].character).toBe(choice);
  }, 15000);

  it('并行选将中,基于陈旧 baseSeq 的 respond 仍被接受(不卡到超时)', async () => {
    // 启动游戏(走完整 debug 流程)
    await session.startGame(4);
    const state = getState(session);
    expect(state).toBeDefined();

    // 等主公选将 slot 出现
    for (let i = 0; i < 100 && state.pendingSlots.size === 0; i++) await sleep(10);
    expect(state.pendingSlots.size).toBe(1);
    const lordSlotAtom = [...state.pendingSlots.values()][0].atom as {
      target: number;
      candidates: Array<{ name: string }>;
    };
    const lordTarget = lordSlotAtom.target;
    const lordCandidates = lordSlotAtom.candidates;

    // 主公 respond(baseSeq 是当前 seq,正常通过 CAS)
    await session.handleAction('p0', {
      skillId: '系统规则',
      actionType: '选将',
      ownerId: lordTarget,
      params: { character: lordCandidates[0].name },
      baseSeq: state.seq,
    });
    for (let i = 0; i < 100 && state.pendingSlots.size !== 3; i++) await sleep(10);
    expect(state.pendingSlots.size).toBe(3);
    expect(state.players[lordTarget].character).toBe(lordCandidates[0].name);

    // 关键:所有非主公用【同一个陈旧 baseSeq】并发 respond
    // 模拟真实场景——客户端 lastSeq 更新有延迟,多个玩家可能基于同一个旧 seq 发 action
    const staleBaseSeq = state.seq - 1; // 故意用一个肯定陈旧的值
    const others = [...state.pendingSlots.keys()];
    expect(others.length).toBe(3);

    // 并发调 handleAction
    await Promise.all(
      others.map(async (t) => {
        const slot = state.pendingSlots.get(t);
        if (!slot) return;
        const cand = (slot.atom as { candidates: Array<{ name: string }> }).candidates[0];
        await session.handleAction(`p${t}`, {
          skillId: '系统规则',
          actionType: '选将',
          ownerId: t,
          params: { character: cand.name },
          baseSeq: staleBaseSeq,
        });
      }),
    );

    // 等所有玩家选完(命令队列会在最后一条 respond 后继续推进开局,
    // 此时 pendingSlots 可能已是首回合的出牌窗口——只断言选将 slot 清空)
    for (let i = 0; i < 200 && others.some((t) => !state.players[t].character); i++) await sleep(10);

    const charSlots = [...state.pendingSlots.values()].filter(
      (s) => s.atom.type === '选将询问',
    );
    expect(charSlots).toHaveLength(0);
    for (const t of others) {
      expect(state.players[t].character).toBeTruthy();
    }
  }, 15000);
});

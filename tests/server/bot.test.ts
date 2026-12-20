// tests/server/bot.test.ts
// 服务端 AI 座位:决策可被真实引擎接受 + botFill 补位座次/命名。
import { describe, it, expect, afterEach, vi } from 'vitest';
import '../../src/engine/atoms';
import { createGameState } from '../../src/engine/types';
import type { GameState } from '../../src/engine/types';
import { makePlayer } from '../engine-harness';
import { registerSkillsFromState } from '../../src/engine/modes/bootstrap';
import { dispatch } from '../../src/engine/core/dispatch';
import { buildView } from '../../src/engine/view/buildView';
import { botSkillActions, chooseBotAction, resetBotActionCache } from '../../src/server/bot';
import { GameSession } from '../../src/server/session';
import { normalizeRoomConfig } from '../../src/server/protocol';
import { createRoomShell, deleteRoom } from '../../src/server/room';
import type { Room } from '../../src/server/room';
import type { ConnectionSink } from '../../src/server/connection';

class FakeSink implements ConnectionSink {
  readonly isAlive = true;
  send(): void {}
  close(): void {}
}

const trackedRoomIds: string[] = [];
afterEach(() => {
  for (const id of trackedRoomIds.splice(0)) deleteRoom(id);
});

async function makePlayState(): Promise<GameState> {
  const 杀 = { id: 'bot-kill', name: '杀', suit: '♠', color: '黑', rank: '7', type: '基本牌', subtype: '杀' } as const;
  const 闪 = { id: 'bot-shan', name: '闪', suit: '♥', color: '红', rank: '2', type: '基本牌', subtype: '闪' } as const;
  const state = createGameState({
    players: [
      makePlayer({ index: 0, name: 'P0', hand: [杀.id], skills: ['回合管理'] }),
      makePlayer({ index: 1, name: 'P1', hand: [闪.id] }),
    ],
    cardMap: { [杀.id]: 杀, [闪.id]: 闪 },
    phase: '出牌',
    currentPlayerIndex: 0,
    turn: { round: 1, phase: '出牌', vars: {} },
  });
  await registerSkillsFromState(state);
  return state;
}

describe('服务端 bot 决策', () => {
  it('出牌阶段的 bot 动作可被真实引擎接受', async () => {
    resetBotActionCache();
    const state = await makePlayState();
    const actions = await botSkillActions(state, 0);
    const msg = chooseBotAction(buildView(state, 0), 0, actions);
    expect(msg).not.toBeNull();
    // 手里只有杀,启发式应优先出杀而不是直接结束回合
    expect(msg?.skillId).toBe('杀');
    const result = await dispatch(state, { ...msg!, ownerId: 0, baseSeq: state.seq });
    expect(result.accepted).toBe(true);
    await result.settle;
    expect(state.pendingSlots.get(1)?.atom.type).toBe('询问闪');
    state.pendingSlots.clear(); // 丢弃未决 slot,避免 15s 定时器跨测试推进
  });

  it('非自己回合且无 pending 时不产生动作', async () => {
    resetBotActionCache();
    const state = await makePlayState();
    const actions = await botSkillActions(state, 1);
    expect(chooseBotAction(buildView(state, 1), 1, actions)).toBeNull();
    state.pendingSlots.clear();
  });
});

describe('botFill 补位', () => {
  it('单人房按人数上限补足,补位座次命名为 AI·N', async () => {
    const config = normalizeRoomConfig({ botFill: true, gameMode: '1v1' });
    const room: Room = createRoomShell(
      {
        name: 'bot 补位测试',
        maxPlayers: 2,
        hostId: 'human',
        roomType: 'quick',
        config,
        players: new Map([['human', new FakeSink()]]),
        playerNames: new Map([['human', '房主']]),
      },
      { seats: ['human', null] },
    );
    trackedRoomIds.push(room.id);
    const session = new GameSession(room, false, 12345);
    try {
      expect(await session.startGame()).toBe(true);
      const state = session.getState();
      expect(state?.players.length).toBe(2);
      expect(state?.assertInvariants).toBe(true);
      expect(state?.players.map((p) => p.name).filter((n) => n.startsWith('AI·'))).toHaveLength(1);
      const bots = (session as unknown as { botSeats: Set<number> }).botSeats;
      expect(bots.size).toBe(1);
      const humanSeat = session.getSeatOf('human');
      expect(humanSeat).toBeDefined();
      expect(bots.has(humanSeat!)).toBe(false);
      // 驱动链冒烟:选将阶段 bot 应自动完成自己的武将选择(真人仍停在选将)
      const botSeat = [...bots][0];
      await vi.waitFor(
        () => expect(session.getState()?.players[botSeat].character).not.toBe(''),
        { timeout: 3000 },
      );
    } finally {
      await session.destroy();
    }
  });
});

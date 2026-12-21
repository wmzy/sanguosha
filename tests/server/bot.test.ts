// tests/server/bot.test.ts
// 服务端 AI 座位:决策可被真实引擎接受 + botFill 补位座次/命名。
import { describe, it, expect, afterEach, vi } from 'vitest';
import '../../src/engine/atoms';
import { createGameState } from '../../src/engine/types';
import type { GameState } from '../../src/engine/types';
import { makePlayer } from '../engine-harness';
import { registerSkillsFromState } from '../../src/engine/modes/bootstrap';
import { applyAtom } from '../../src/engine/core/apply';
import { dispatch } from '../../src/engine/core/dispatch';
import { runDetached } from '../../src/engine/core/run-tracker';
import { whenIdle } from '../../src/engine/index';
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

describe('bot 循环保护', () => {
  /** 刘备(主公位)回合出牌阶段 + 蜀势力张飞在场:激将唯一目标有手牌但无【杀】(无人能出杀)。
   *  目标手牌 4 张 → 启发式先觉得值得一试(手牌越多越可能有杀,分 > 结束回合 50);
   *  反复无人应答后由循环保护改选结束出牌阶段。 */
  async function makeJijiangLoopState(): Promise<GameState> {
    const state = createGameState({
      players: [
        makePlayer({
          index: 0,
          name: 'P0',
          character: '刘备',
          faction: '蜀',
          identity: '主公',
          health: 4,
          maxHealth: 4,
          skills: ['回合管理', '激将'],
        }),
        makePlayer({
          index: 1,
          name: 'P1',
          character: '张飞',
          faction: '蜀',
          identity: '反贼',
          health: 4,
          maxHealth: 4,
          hand: ['c1', 'c2', 'c3', 'c4'],
          skills: [],
        }),
      ],
      cardMap: Object.fromEntries(
        ['c1', 'c2', 'c3', 'c4'].map((id) => [
          id,
          { id, name: '闪', suit: '♥', color: '红', rank: '2', type: '基本牌' } as const,
        ]),
      ),
      phase: '准备',
      currentPlayerIndex: 0,
    });
    await registerSkillsFromState(state);
    runDetached(state, async (s) => {
      await applyAtom(s, { type: '回合开始', player: 0 });
      await applyAtom(s, { type: '阶段开始', player: 0, phase: '准备' });
      await applyAtom(s, { type: '阶段结束', player: 0, phase: '准备' });
    });
    await whenIdle(state);
    return state;
  }

  it('同一局面反复重选 激将:use(无人应答)→ 有限 tick 内改选结束出牌阶段', async () => {
    resetBotActionCache();
    const room = createRoomShell(
      {
        name: 'bot 循环保护测试',
        maxPlayers: 2,
        hostId: 'human',
        roomType: 'quick',
        config: normalizeRoomConfig({ timeoutSec: 30 }),
        players: new Map([['human', new FakeSink()]]),
        playerNames: new Map([['human', '房主']]),
      },
      { seats: ['human', null] },
    );
    trackedRoomIds.push(room.id);
    const session = new GameSession(room, false, 42);
    const state = await makeJijiangLoopState();
    (session as unknown as { state: GameState }).state = state;
    (session as unknown as { botSeats: Set<number> }).botSeats = new Set([0, 1]);
    const tick = (): Promise<void> =>
      (session as unknown as { runBotTick: () => Promise<void> }).runBotTick();
    try {
      const dispatched: string[] = [];
      for (let i = 0; i < 20 && state.currentPlayerIndex === 0; i++) {
        const before = state.actionLog.length;
        await tick();
        await whenIdle(state);
        for (const entry of state.actionLog.slice(before)) {
          dispatched.push(`${entry.message.skillId}:${entry.message.actionType}`);
        }
      }
      // 先确认确实进入了「激将→无人出杀 skip」循环局面
      expect(dispatched).toContain('激将:use');
      expect(dispatched).toContain('__skip:skip');
      // 循环保护生效:改选 回合管理:end,回合推进到下一个座次
      expect(dispatched).toContain('回合管理:end');
      expect(state.currentPlayerIndex).toBe(1);
      expect(dispatched.filter((a) => a === '激将:use').length).toBeLessThanOrEqual(2);
      expect(state.pendingSlots.size).toBe(0);
    } finally {
      for (const slot of state.pendingSlots.values()) slot.pause();
      state.pendingSlots.clear();
      state.localVars = {};
      resetBotActionCache();
      await session.destroy();
    }
  });

  it('真人座次不启用循环保护(仅 bot席 走 runBotTick)', async () => {
    // 等价校验:loopGuard 过滤只作用于传入 bannedKeys 的调用;不传时 pickBestAction 原样选择。
    const state = await makeJijiangLoopState();
    try {
      const actions = await botSkillActions(state, 0);
      const msg = chooseBotAction(buildView(state, 0), 0, actions);
      const firstKey = msg ? `${msg.skillId}:${msg.actionType}` : null;
      // 无 bannedKeys 时保持贪心原选(激将优先于结束)
      expect(firstKey).toBe('激将:use');
    } finally {
      for (const slot of state.pendingSlots.values()) slot.pause();
      state.pendingSlots.clear();
      resetBotActionCache();
    }
  });
});

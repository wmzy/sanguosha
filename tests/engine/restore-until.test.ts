// tests/engine/restore-until.test.ts
// 验证 restore 的快照时刻重放语义(until / pending 投影)与「被拒条目响亮失败」:
//   1) 快照时刻仍开着的询问(选将)恢复后继续等玩家——不再被末尾的强制超时误杀;
//   2) 快照时刻之前已到期的询问按原时间线触发:超时编排发生在它真实的到期时刻,
//      恢复后的 pending(含 deadline)与快照一致;
//   3) 日志末尾的必拒条目不静默跳过:抛错含原始下标 + 动作标识 + 拒绝原因。
import { describe, it, expect } from 'vitest';
import '../../src/engine/atoms';
import { bootstrap, create, restore, type GameConfig } from '../../src/engine/index';
import { VirtualClock, type Clock } from '../../src/engine/core/clock';
import { projectPendingSlots, diffRestoredState } from '../../src/engine/core/state-digest';
import { whenIdle } from '../../src/engine/core/run-tracker';
import { allCharacters } from '../../src/engine/data/characters';
import type { ActionLogEntry, GameState } from '../../src/engine/types';

const CHARACTERS = allCharacters.map((c) => ({ name: c.name, skills: [...c.skills] }));

function makeConfig(timeoutSec: number): GameConfig {
  return {
    characters: CHARACTERS,
    playerCount: 3,
    seed: 42,
    gameId: 'restore-until',
    handSize: 4,
    timeoutSec,
  };
}

/** 建一局并推进到交互式选将的挂起点(与 session.restoreState 的重放入口同构)。 */
async function startGame(config: GameConfig): Promise<GameState> {
  const state = create(config);
  state.clock = new VirtualClock();
  state.startedAt = state.clock.now();
  await bootstrap(state, config);
  for (let i = 0; i < 200 && state.pendingSlots.size === 0; i++) {
    await new Promise((r) => setTimeout(r, 5));
  }
  expect(state.pendingSlots.size).toBeGreaterThan(0);
  return state;
}

/** 按真实时钟的触发方式推进虚拟时钟:每个定时器在它自己的到期时刻触发
 *  (而不是一步跳到目标时刻把链式超时压到同一瞬间)。 */
async function advanceStepping(state: GameState, relativeTarget: number): Promise<void> {
  const clock = state.clock as VirtualClock;
  const target = state.startedAt + relativeTarget;
  for (let guard = 0; guard < 1000; guard++) {
    await whenIdle(state);
    const next = clock.peekNextAt();
    if (next === null || next > target) break;
    await clock.advanceTo(next);
  }
  await clock.advanceTo(target);
  await whenIdle(state);
}

function charSelectSlots(state: GameState): number[] {
  return [...state.pendingSlots.entries()]
    .filter(([, s]) => (s.atom as { type?: string }).type === '选将询问')
    .map(([target]) => target);
}

describe('restore:until 快照时刻重放', () => {
  it('快照时刻仍开着的选将询问恢复后继续等玩家(不强制超时)', async () => {
    const config = makeConfig(2);
    const reference = await startGame(config);
    expect(charSelectSlots(reference).length).toBeGreaterThan(0);
    // 快照时刻取在选将超时(deadline=2000ms)之前:询问仍开着
    await advanceStepping(reference, 1000);
    const atMs = reference.clock.now() - reference.startedAt;
    expect(atMs).toBe(1000);
    const pending = projectPendingSlots(reference);
    const actionLog = [...reference.actionLog];
    expect(charSelectSlots(reference).length).toBeGreaterThan(0);

    const fresh = await startGame(config);
    await restore(fresh, config, actionLog, { until: atMs, pending });

    // 询问仍在:恢复没有把它们按超时处理掉(旧实现会在末尾强制超时所有阻塞型 pending)
    expect(charSelectSlots(fresh).sort()).toEqual(charSelectSlots(reference).sort());
    expect(diffRestoredState({ state: reference, pending, actionLog }, fresh)).toBeNull();
  }, 20_000);

  it('快照时刻之前已到期的超时按原时间线触发,恢复后与快照摘要一致', async () => {
    const config = makeConfig(1);
    const reference = await startGame(config);
    // 1s 后三个选将 slot 全部超时(自动选将)→ 开局 execute 推进到首个出牌窗口
    await advanceStepping(reference, 2500);
    const atMs = reference.clock.now() - reference.startedAt;
    expect(atMs).toBe(2500);
    expect(charSelectSlots(reference)).toHaveLength(0);
    expect(reference.players.every((p) => p.character)).toBe(true);
    const pending = projectPendingSlots(reference);
    // 选将超时后应有新询问(出牌窗口),且它是快照时刻仍开着的那一个
    expect(pending.length).toBeGreaterThan(0);
    const actionLog = [...reference.actionLog];

    const fresh = await startGame(config);
    await restore(fresh, config, actionLog, { until: atMs, pending });

    // 已超时的选将不复活;出牌窗口的计时取快照投影(deadline 与原局一致)
    expect(charSelectSlots(fresh)).toHaveLength(0);
    expect(fresh.players.every((p) => p.character)).toBe(true);
    expect(diffRestoredState({ state: reference, pending, actionLog }, fresh)).toBeNull();
  }, 20_000);

  it('无 until(旧记录)时保留旧行为:末尾强制超时阻塞型 pending', async () => {
    const config = makeConfig(2);
    const reference = await startGame(config);
    const actionLog = [...reference.actionLog];
    const fresh = await startGame(config);
    await restore(fresh, config, actionLog);
    // 旧路径把残留阻塞型 pending(选将)按超时处理 → 自动选将、推进到出牌窗口
    expect(charSelectSlots(fresh)).toHaveLength(0);
    expect(fresh.players.every((p) => p.character)).toBe(true);
  }, 20_000);

  it('日志末尾的必拒条目:restore 抛错,消息含原始下标与动作标识', async () => {
    const config = makeConfig(2);
    const reference = await startGame(config);
    const startEntry = reference.actionLog[0];
    expect(startEntry).toBeDefined();
    const bad: ActionLogEntry = {
      id: '1',
      timestamp: 0,
      message: { skillId: '不存在的技能', actionType: 'use', ownerId: 0, params: {}, baseSeq: 0 },
      baseSeq: 0,
    };
    const fresh = await startGame(config);
    const error = await restore(fresh, config, [startEntry, bad]).then(
      () => null,
      (err: unknown) => err as Error,
    );
    expect(error).not.toBeNull();
    expect(error!.message).toContain('actionLog[1]');
    expect(error!.message).toContain('skillId=不存在的技能');
    expect(error!.message).toContain('actionType=use');
    expect(error!.message).toContain('ownerId=0');
    expect(error!.message).toContain('原因: ');
  }, 20_000);

  it('动态 import 边界不影响虚拟时钟步进(advanceStepping 与 peekNextAt 契约)', async () => {
    // 直接验证 VirtualClock.peekNextAt:最近未取消事件;取消后跳过
    const clock: Clock = new VirtualClock();
    const virtual = clock as VirtualClock;
    expect(virtual.peekNextAt()).toBeNull();
    const cancelLater = virtual.schedule(500, () => {});
    virtual.schedule(100, () => {});
    expect(virtual.peekNextAt()).toBe(100);
    cancelLater();
    await virtual.advanceTo(100);
    expect(virtual.peekNextAt()).toBeNull();
  });
});

// 重放校验的状态摘要:规范化投影 / 稳定哈希 / 首个差异路径 / actionLog 比对。
import { describe, expect, it } from 'vitest';
import {
  diffRestoredState,
  digestActionLog,
  digestState,
  firstActionLogDiff,
  firstStateDiff,
  projectPendingSlots,
  projectState,
} from '../../src/engine/core/state-digest';
import { createGameState } from '../../src/engine/types';
import type { ActionLogEntry, GameState, PendingSlot, PlayerState } from '../../src/engine/types';

function player(index: number, hand: string[]): PlayerState {
  return {
    index,
    name: `P${index + 1}`,
    character: '刘备',
    health: 4,
    maxHealth: 4,
    alive: true,
    hand,
    equipment: {},
    skills: [],
    vars: {},
    marks: [],
    pendingTricks: [],
    tags: [],
  };
}

function fakeSlot(target: number, deadline: number): PendingSlot {
  return {
    atom: { type: '请求回应', target, requestType: '摘要/询问', prompt: { type: 'confirm', title: 'x' } },
    definition: {} as PendingSlot['definition'],
    startTime: 0,
    deadline,
    resolvedTimeoutMs: deadline,
    createdSeq: 1,
    isBlocking: true,
    resolve: () => {},
    get isTimeout() {
      return false;
    },
    get isPaused() {
      return false;
    },
    pause: () => {},
    claim: () => false,
    releaseClaim: () => {},
    get isClaimed() {
      return false;
    },
    _fireTimeoutNow: undefined,
  };
}

function logEntry(index: number, skillId: string): ActionLogEntry {
  return {
    id: String(index),
    timestamp: index * 100,
    message: {
      skillId,
      actionType: 'use',
      ownerId: 0,
      params: { cardIds: ['c1'] },
      baseSeq: index,
    },
    baseSeq: index,
  };
}

function makeState(): GameState {
  const state = createGameState({
    players: [player(0, ['c1', 'c2']), player(1, ['c3'])],
    cardMap: {
      c1: { id: 'c1', name: '杀', suit: '♠', color: '黑', rank: 'A', type: '基本牌' },
      c2: { id: 'c2', name: '闪', suit: '♥', color: '红', rank: '2', type: '基本牌' },
      c3: { id: 'c3', name: '桃', suit: '♦', color: '红', rank: '3', type: '基本牌' },
    },
    turn: { round: 1, phase: '出牌', vars: { '杀/usedThisTurn': 1 } },
    seq: 4,
    actionLog: [logEntry(0, 'start'), logEntry(1, '杀'), logEntry(2, '闪')],
  });
  state.pendingSlots.set(1, fakeSlot(1, 30_000));
  return state;
}

function snapshotOf(state: GameState) {
  return {
    state,
    pending: projectPendingSlots(state),
    actionLog: state.actionLog,
  };
}

describe('状态摘要 — 单字段改动可检出并定位', () => {
  it('同一状态摘要一致;改一张手牌 → 哈希不同且差异函数报出 players[1].hand[0]', () => {
    const a = makeState();
    const b = makeState();
    expect(digestState(b)).toBe(digestState(a));
    expect(diffRestoredState(snapshotOf(a), b)).toBeNull();

    b.players[1].hand[0] = 'c2';
    expect(digestState(b)).not.toBe(digestState(a));
    expect(diffRestoredState(snapshotOf(a), b)).toBe('players[1].hand[0]');
  });

  it('牌区顺序敏感(牌堆顶/手牌序是状态)', () => {
    const a = makeState();
    const b = makeState();
    a.zones.deck = ['c1', 'c2'];
    b.zones.deck = ['c2', 'c1'];
    expect(diffRestoredState(snapshotOf(a), b)).toBe('zones.deck[0]');
  });

  it('pending 投影参与比对:deadline 改动报出 pending[0].deadline', () => {
    const a = makeState();
    const snap = snapshotOf(a);
    const pending = snap.pending.map((p) => ({ ...p, deadline: p.deadline + 1 }));
    expect(diffRestoredState({ ...snap, pending }, a)).toBe('pending[0].deadline');
  });

  it('player 因超时/弃牌导致手牌少一张时报出长度差异', () => {
    const a = makeState();
    const b = makeState();
    b.players[0].hand.pop();
    expect(diffRestoredState(snapshotOf(a), b)).toBe('players[0].hand.length');
  });

  it('actionLog 单独比对 message + timestamp:下标按原始 actionLog 报出', () => {
    const a = makeState();
    const snap = snapshotOf(a);
    const log = a.actionLog.map((e) => ({ ...e }));
    log[1] = { ...log[1], timestamp: 101 };
    expect(firstActionLogDiff(log, a.actionLog)).toBe('actionLog[1].timestamp');
    expect(digestActionLog(log)).not.toBe(digestActionLog(a.actionLog));
    // 状态一致但日志不同 → diffRestoredState 仍报出差异
    expect(diffRestoredState({ ...snap, actionLog: log }, a)).toBe('actionLog[1].timestamp');
  });

  it('actionLog message 改动报出 actionLog[N].message.skillId', () => {
    const a = makeState();
    const log = a.actionLog.map((e) => ({ ...e }));
    log[2] = { ...log[2], message: { ...log[2].message, skillId: '桃' } };
    expect(firstActionLogDiff(log, a.actionLog)).toBe('actionLog[2].message.skillId');
  });

  it('actionLog 条数不同报出 actionLog.length', () => {
    const a = makeState();
    expect(firstActionLogDiff(a.actionLog.slice(0, 2), a.actionLog)).toBe('actionLog.length');
  });
});

describe('状态摘要 — 规范化与排除项', () => {
  it('对象键插入序不影响摘要(持久化 wrapper 重建键序不同)', () => {
    const a = makeState();
    const b = makeState();
    // 逆序重建顶层键与玩家对象键:内容相同,插入序相反
    const reorder = <T extends object>(obj: T): T =>
      Object.fromEntries(Object.entries(obj).reverse()) as T;
    const reordered = reorder({
      ...b,
      players: b.players.map((p) => reorder(p)),
      meta: reorder(b.meta),
    });
    expect(digestState(reordered)).toBe(digestState(a));
    expect(diffRestoredState(snapshotOf(a), reordered)).toBeNull();
  });

  it('排除项不影响摘要:startedAt / clock / on* 回调 / assertInvariants / atomHistory', () => {
    const a = makeState();
    const b = makeState();
    b.startedAt = 123_456;
    b.assertInvariants = true;
    b.onStateChange = () => {};
    b.onPendingTimeout = () => {};
    b.onError = () => {};
    b.atomHistory.push({
      kind: 'atom',
      seq: 1,
      timestamp: 5,
      atom: { type: '摸牌', player: 0, count: 1 },
      viewEvents: { ownerViews: new Map(), othersView: null },
    });
    expect(diffRestoredState(snapshotOf(a), b)).toBeNull();
    expect(digestState(b)).toBe(digestState(a));
  });

  it('settlementStack 忽略 _executor 回调,但其余帧字段参与比对', () => {
    const a = makeState();
    const b = makeState();
    const frame = {
      atom: { type: '摸牌', player: 0, count: 1 },
      _executor: () => {},
    };
    a.settlementStack = [frame as unknown as GameState['settlementStack'][number]];
    b.settlementStack = [{ ...frame, _executor: () => {} } as unknown as GameState['settlementStack'][number]];
    expect(diffRestoredState(snapshotOf(a), b)).toBeNull();

    b.settlementStack = [
      { ...frame, atom: { type: '摸牌', player: 0, count: 2 } } as unknown as GameState['settlementStack'][number],
    ];
    expect(diffRestoredState(snapshotOf(a), b)).toBe('settlementStack[0].atom.count');
  });

  it('未排除字段含函数/Map 时抛错(不得静默折叠)', () => {
    const withFn = makeState();
    (withFn.localVars as Record<string, unknown>).probe = () => 1;
    expect(() => digestState(withFn)).toThrow(/不可摘要的 function/);

    const withMap = makeState();
    (withMap.localVars as Record<string, unknown>).probe = new Map();
    expect(() => digestState(withMap)).toThrow(/不可摘要的 Map/);
  });

  it('旧持久化快照残留的 cardWrappers 键(字段已删除)不参与比对', () => {
    const fresh = makeState();
    // 旧版本落盘的 state 副本带 cardWrappers: {};重放得到的 fresh state 已无此键
    const stale = Object.assign({}, fresh, { cardWrappers: {} });
    expect(diffRestoredState({ ...snapshotOf(fresh), state: stale }, fresh)).toBeNull();
    expect(digestState(stale)).toBe(digestState(fresh));
  });

  it('projectState 包含 pending 投影但不含 pendingSlots 实体 / actionLog', () => {
    const state = makeState();
    const projected = projectState(state, projectPendingSlots(state));
    expect(projected.pending).toHaveLength(1);
    expect(projected.pendingSlots).toBeUndefined();
    expect(projected.actionLog).toBeUndefined();
    expect(projected.clock).toBeUndefined();
    expect(projected.startedAt).toBeUndefined();
  });

  it('projectPendingSlots 投影广播型 skippedPlayers 为升序数组', () => {
    const state = makeState();
    state.pendingSlots.clear();
    const broadcast = fakeSlot(-2, 10_000);
    broadcast.skippedPlayers = new Set([3, 0, 2]);
    state.pendingSlots.set(-2, broadcast);
    const projected = projectPendingSlots(state);
    expect(projected).toEqual([
      {
        target: -2,
        atom: broadcast.atom,
        isBlocking: true,
        resolvedTimeoutMs: 10_000,
        startTime: 0,
        deadline: 10_000,
        skippedPlayers: [0, 2, 3],
      },
    ]);
    // 投影不修改 slot 自身的集合
    expect([...(broadcast.skippedPlayers ?? [])]).toEqual([3, 0, 2]);
  });

  it('firstStateDiff 报出缺失键路径', () => {
    expect(firstStateDiff({ a: 1 }, { a: 1, b: 2 })).toBe('b');
  });
});

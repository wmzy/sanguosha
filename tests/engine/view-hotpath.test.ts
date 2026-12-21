// tests/engine/view-hotpath.test.ts
// publishPendingChanges 热路径优化(空 pending 快路径 / 观察者投影缓存 / 单次 visibleSlot 遍历 /
// signature 复用)与 buildView 最近 50 条日志反向扫描的语义守门测试。
import { describe, expect, it } from 'vitest';
import { getAtomDef } from '../../src/engine/core/atom';
import { formatLogEntry, buildView } from '../../src/engine/view/buildView';
import { publishPendingChanges } from '../../src/engine/view/pending';
import type {
  ActionLogEntry,
  AppliedAtomEntry,
  Atom,
  GameState,
  PendingSlot,
} from '../../src/engine/types';
import { createGameState } from '../../src/engine/types';
import { makeCard, makePlayer } from '../engine-harness';

const json = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

type PendingChangedEntry = AppliedAtomEntry & {
  kind: 'notify';
  eventType: 'pendingChanged';
};

function pendingChangedEntries(state: GameState): PendingChangedEntry[] {
  return state.atomHistory.filter(
    (entry): entry is PendingChangedEntry =>
      entry.kind === 'notify' && entry.eventType === 'pendingChanged',
  );
}

function pendingViewsOf(entry: PendingChangedEntry | undefined) {
  const views = entry?.pendingViews;
  if (!views) throw new Error('expected pendingChanged entry with pendingViews');
  return views;
}

function makeState(): GameState {
  return createGameState({
    players: [
      makePlayer({ index: 0, name: 'P0', hand: ['red'] }),
      makePlayer({ index: 1, name: 'P1', hand: ['dodge'] }),
      makePlayer({ index: 2, name: 'P2', hand: ['red'] }),
      makePlayer({ index: 3, name: 'P3', hand: ['dodge'] }),
    ],
    cardMap: {
      red: makeCard('red', '杀', '♥', '5'),
      dodge: makeCard('dodge', '闪', '♦', '7'),
      black: makeCard('black', '杀', '♠', '6'),
    },
  });
}

function makeSlot(state: GameState, atom: Atom, isBlocking: boolean): PendingSlot {
  const definition = getAtomDef(atom.type);
  const deadline = 20_000;
  return {
    atom,
    definition,
    startTime: 0,
    deadline,
    resolvedTimeoutMs: 20_000,
    isBlocking,
    createdSeq: state.seq,
    resolve() {},
    isTimeout: false,
    isPaused: false,
    pause() {},
  };
}

function makeLogEntry(index: number, skillId: string, actionType: string): ActionLogEntry {
  return {
    id: `e${index}`,
    timestamp: index,
    baseSeq: 0,
    message: {
      skillId,
      actionType,
      ownerId: index % 4,
      params: {},
      baseSeq: 0,
    },
  };
}

describe('publishPendingChanges 热路径语义', () => {
  it('空 pending 无事件,之后首个 pending 仍按首次基线正确发布', () => {
    const state = makeState();
    const emptySeq = state.seq;

    publishPendingChanges(state);
    expect(state.seq).toBe(emptySeq);
    expect(state.atomHistory).toHaveLength(0);
    publishPendingChanges(state);
    expect(state.seq).toBe(emptySeq);
    expect(state.atomHistory).toHaveLength(0);

    state.pendingSlots.set(0, makeSlot(state, { type: '出牌窗口', player: 0, timeout: 20 }, false));
    publishPendingChanges(state);
    const first = pendingChangedEntries(state);
    expect(first).toHaveLength(1);
    const firstEntry = first[0];
    expect(firstEntry?.seq).toBe(emptySeq + 1);
    expect(state.seq).toBe(emptySeq + 1);
    const views = pendingViewsOf(firstEntry);
    expect(Object.keys(views).sort()).toEqual(['-1', '0', '1', '2', '3']);
    expect(views['0']).toMatchObject({
      target: 0,
      isBlocking: false,
      atom: { type: '出牌窗口', player: 0 },
      prompt: { type: 'confirm', title: '出牌阶段' },
    });
    expect(views['1']?.prompt).toEqual({ type: 'confirm', title: '等待回应', cancelLabel: '' });
    expect(views['-1']?.prompt).toEqual({ type: 'confirm', title: '等待回应', cancelLabel: '' });
    expect(buildView(state, 0).pending).toEqual(views['0']);
    expect(buildView(state, 1).pending).toEqual(views['1']);

    // 无变化重发不产生事件、不动 seq。
    const seqAfterFirst = state.seq;
    const historyAfterFirst = state.atomHistory.length;
    publishPendingChanges(state);
    expect(state.seq).toBe(seqAfterFirst);
    expect(state.atomHistory).toHaveLength(historyAfterFirst);

    // 清空 pending 时所有视角的旧 pending 都显式发布为 null。
    state.pendingSlots.clear();
    publishPendingChanges(state);
    expect(state.seq).toBe(seqAfterFirst + 1);
    expect(pendingViewsOf(pendingChangedEntries(state).at(-1))).toEqual({
      '-1': null,
      '0': null,
      '1': null,
      '2': null,
      '3': null,
    });

    // 已发布状态全为 null/false 的空 pending 再次命中快路径。
    const seqAfterClear = state.seq;
    const historyAfterClear = state.atomHistory.length;
    publishPendingChanges(state);
    expect(state.seq).toBe(seqAfterClear);
    expect(state.atomHistory).toHaveLength(historyAfterClear);

    // 快路径之后首个新 pending 仍正确进入首次/变更发布分支。
    state.pendingSlots.set(
      0,
      makeSlot(
        state,
        {
          type: '请求回应',
          requestType: '测试',
          target: 0,
          timeout: 10,
          prompt: { type: 'confirm', title: '请回应' },
        },
        true,
      ),
    );
    publishPendingChanges(state);
    expect(state.seq).toBe(seqAfterClear + 1);
    const laterViews = pendingViewsOf(pendingChangedEntries(state).at(-1));
    expect(laterViews['0']?.prompt).toEqual({ type: 'confirm', title: '请回应' });
    expect(laterViews['1']?.prompt).toEqual({ type: 'confirm', title: '等待回应', cancelLabel: '' });
  });

  it('观察者投影复用后 target 仍看到完整 prompt/candidates,observer 只看到等待文案', () => {
    const state = makeState();
    state.pendingSlots.set(
      0,
      makeSlot(
        state,
        {
          type: '请求回应',
          requestType: '测试/弃置',
          target: 0,
          mandatory: true,
          timeout: 20,
          prompt: {
            type: 'useCard',
            title: '弃置红牌',
            cardFilter: { min: 1, max: 1, filter: (card) => card.color === '红' },
          },
        },
        true,
      ),
    );
    publishPendingChanges(state);
    const views = pendingViewsOf(pendingChangedEntries(state).at(-1));
    const targetView = views['0'];
    expect(targetView?.prompt).toMatchObject({
      title: '弃置红牌',
      cardFilter: { candidates: ['red'], min: 1, max: 1 },
    });
    expect(targetView?.atom).toHaveProperty('prompt');

    for (const key of ['1', '2', '3', '-1']) {
      const observed = views[key];
      expect(observed, `viewer=${key}`).toBeDefined();
      expect(observed?.prompt).toEqual({ type: 'confirm', title: '等待回应', cancelLabel: '' });
      expect(observed?.atom).not.toHaveProperty('prompt');
      expect(observed?.responseMode).toBeUndefined();
      expect(JSON.stringify(observed)).not.toContain('red');
      expect(observed).toMatchObject({ target: 0, isBlocking: true, mandatory: true });
    }

    expect(json(buildView(state, 0).pending)).toEqual(targetView);
    expect(buildView(state, 1).pending).toEqual(views['1']);
    expect(buildView(state, 2).pending).toEqual(views['2']);
    expect(buildView(state, 3).pending).toEqual(views['3']);
    expect(buildView(state, -1).pending).toEqual(views['-1']);
  });

  it('可操作的广播参与者仍各自计算 candidates,不共用观察者缓存', () => {
    const state = makeState();
    state.pendingSlots.set(
      -2,
      makeSlot(
        state,
        {
          type: '请求回应',
          requestType: '无懈可击',
          target: -2,
          timeout: 10,
          prompt: {
            type: 'useCard',
            title: '回应',
            cardFilter: { min: 1, max: 1, filter: (card) => card.color === '红' },
          },
        },
        true,
      ),
    );
    publishPendingChanges(state);
    const views = pendingViewsOf(pendingChangedEntries(state).at(-1));
    expect(views['0']?.prompt).toMatchObject({ cardFilter: { candidates: ['red'] } });
    expect(views['1']?.prompt).toMatchObject({ cardFilter: { candidates: ['dodge'] } });
    expect(views['2']?.prompt).toMatchObject({ cardFilter: { candidates: ['red'] } });
    expect(views['3']?.prompt).toMatchObject({ cardFilter: { candidates: ['dodge'] } });
    expect(views['-1']).toBeUndefined();
    for (const viewer of [0, 1, 2, 3]) {
      expect(json(buildView(state, viewer).pending)).toEqual(views[String(viewer)]);
    }
    expect(buildView(state, -1).pending).toBeNull();
  });

  it('有变化时 pendingChanged 的 seq / pendingViews 与旧语义一致', () => {
    const state = makeState();
    const slot = makeSlot(state, { type: '出牌窗口', player: 0, timeout: 20 }, false);
    state.pendingSlots.set(0, slot);
    publishPendingChanges(state);
    const baseSeq = state.seq;
    const baseHistory = state.atomHistory.length;

    publishPendingChanges(state);
    expect(state.seq).toBe(baseSeq);
    expect(state.atomHistory).toHaveLength(baseHistory);

    slot.isPaused = true;
    publishPendingChanges(state);
    expect(state.seq).toBe(baseSeq + 1);
    expect(state.atomHistory).toHaveLength(baseHistory + 1);
    const entry = pendingChangedEntries(state).at(-1);
    expect(entry?.seq).toBe(baseSeq + 1);
    expect(entry?.eventType).toBe('pendingChanged');
    expect(pendingViewsOf(entry)).toEqual({
      '-1': null,
      '0': null,
      '1': null,
      '2': null,
      '3': null,
    });
    expect(state.atomHistory.at(-1)).toMatchObject({
      kind: 'notify',
      eventType: 'pendingChanged',
      seq: baseSeq + 1,
    });
    expect(buildView(state, 0).pending).toBeNull();
    expect(buildView(state, 1).pending).toBeNull();

    publishPendingChanges(state);
    expect(state.seq).toBe(baseSeq + 1);
    expect(state.atomHistory).toHaveLength(baseHistory + 1);
  });

  it('visibleSlot 保持广播优先于可观察其他目标,并同步 otherBlocking 翻转', () => {
    const state = makeState();
    state.pendingSlots.set(0, makeSlot(state, { type: '出牌窗口', player: 0, timeout: 20 }, false));
    // 先插入可观察的其他目标(出牌窗口 target=0),再插入广播阻塞询问:
    // 存活观察者必须仍看到广播询问(广播优先于 observable)。
    state.pendingSlots.set(
      -2,
      makeSlot(
        state,
        {
          type: '请求回应',
          requestType: '无懈可击',
          target: -2,
          timeout: 10,
          prompt: { type: 'confirm', title: '请回应' },
        },
        true,
      ),
    );
    publishPendingChanges(state);
    const views = pendingViewsOf(pendingChangedEntries(state).at(-1));
    expect(views['0']).toMatchObject({ target: 0, isBlocking: false });
    expect(views['1']).toMatchObject({ target: -2, isBlocking: true });
    expect(views['-1']).toMatchObject({
      target: 0,
      isBlocking: false,
      prompt: { type: 'confirm', title: '等待回应', cancelLabel: '' },
    });

    const firstSync = state.atomHistory.filter((entry) => entry.kind === 'viewSync').at(-1);
    if (firstSync?.kind !== 'viewSync') throw new Error('expected viewSync entry');
    expect(firstSync.viewEvents.ownerViews.get(0)).toEqual({
      type: 'cardMapSync',
      hasOtherBlockingPending: true,
    });
    expect(firstSync.viewEvents.ownerViews.get(-1)).toEqual({
      type: 'cardMapSync',
      hasOtherBlockingPending: true,
    });
    expect(firstSync.viewEvents.ownerViews.get(1)).toBeNull();

    // 广播阻塞询问消失:viewer 0 / -1 的 otherBlocking 翻回 false;
    // viewer 1 改为看到 observable 的出牌窗口等待文案(无复用错误)。
    state.pendingSlots.delete(-2);
    publishPendingChanges(state);
    const changed = pendingViewsOf(pendingChangedEntries(state).at(-1));
    expect(changed['0']).toBeUndefined();
    expect(changed['-1']).toBeUndefined();
    expect(changed['1']?.prompt).toEqual({ type: 'confirm', title: '等待回应', cancelLabel: '' });
    expect(changed['1']).toMatchObject({ target: 0 });
    const lastSync = state.atomHistory.filter((entry) => entry.kind === 'viewSync').at(-1);
    if (lastSync?.kind !== 'viewSync') throw new Error('expected viewSync entry');
    expect(lastSync.viewEvents.ownerViews.get(0)).toEqual({
      type: 'cardMapSync',
      hasOtherBlockingPending: false,
    });
    expect(lastSync.viewEvents.ownerViews.get(-1)).toEqual({
      type: 'cardMapSync',
      hasOtherBlockingPending: false,
    });
    expect(lastSync.viewEvents.ownerViews.get(1)).toBeNull();
  });
});

describe('buildView 最近日志热路径', () => {
  it('保留最近 50 条非 __skip 日志且按时间正序,排除尾部与中间的 __skip', () => {
    const state = makeState();
    const entries: ActionLogEntry[] = [];
    for (let i = 0; i < 140; i++) {
      entries.push(
        i % 4 === 0 ? makeLogEntry(i, '__skip', 'skip') : makeLogEntry(i, '回合管理', 'end'),
      );
    }
    for (let i = 140; i < 148; i++) entries.push(makeLogEntry(i, '__skip', 'skip'));
    state.actionLog = entries;

    const resolveName = (idx: number): string | undefined => state.players[idx]?.name;
    const expected = state.actionLog
      .filter((entry) => entry.message.skillId !== '__skip')
      .slice(-50)
      .map((entry) => ({
        time: entry.timestamp,
        player: entry.message.ownerId,
        text: formatLogEntry(entry.message, { cardMap: state.cardMap, resolveName }),
      }));
    const log = buildView(state, 0).log;
    expect(log).toHaveLength(50);
    expect(log).toEqual(expected);
    expect(log[0]?.time).toBeLessThan(log[49]?.time ?? -1);
    expect(log.every((entry) => entry.text !== '跳过')).toBe(true);
  });
});

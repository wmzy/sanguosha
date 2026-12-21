// tests/engine/other-blocking-pending.test.ts
// view.hasOtherBlockingPending 投影与判据验收。
//
// 自己的非阻塞 pending(出牌窗口,isBlocking=false)在 visibleSlot 里优先于广播/他人阻塞询问,
// 只看 view.pending.isBlocking 会把「引擎正被阻塞」误判成「可自由出牌」——枚举出必被引擎拒绝的
// 动作(强袭/苦肉/回合管理:end)。hasOtherBlockingPending 是引擎 hasBlockingPending(state) 中
// 未被本视角 pending 表达的那部分:buildView 投影初值,cardMapSync 复用增量事件同步翻转。
// 验收:与引擎判据同源、defaultPlayActive / 结束回合枚举跟随、增量视图 == buildView。
import { beforeEach, describe, expect, it } from 'vitest';
import '../../src/engine/atoms';
import { applyAtom } from '../../src/engine/core/apply';
import { hasBlockingPending as engineHasBlockingPending } from '../../src/engine/core/skill';
import { removePendingSlot } from '../../src/engine/core/notify';
import { registerSkillsFromState } from '../../src/engine/modes/bootstrap';
import { defaultPlayActive } from '../../src/engine/rules/action-active';
import { buildView } from '../../src/engine/view/buildView';
import { eventsForViewer } from '../../src/engine/view/events-for-viewer';
import { viewReducer } from '../../src/engine/view/reducer';
import { createGameState } from '../../src/engine/types';
import type { GameState, GameView, ViewEvent } from '../../src/engine/types';
import { enumerateAvailableActions } from '../../src/gameview/availableActions';
import {
  hasBlockingPending as viewHasBlockingPending,
  isFreePlayWindow,
} from '../../src/gameview/gameViewHelpers';
import { botSkillActions, resetBotActionCache } from '../../src/server/bot';
import { assertViewConsistency, makeCard, makePlayer, waitForStable } from '../engine-harness';

/** 广播型阻塞询问(无懈可击,target=-2,isBlocking 默认 true)。 */
const BROADCAST_BLOCKING = {
  type: '请求回应' as const,
  requestType: '无懈可击',
  target: -2,
  timeout: 10,
  prompt: { type: 'useCard' as const, title: '是否打出无懈可击?', cardFilter: { min: 1, max: 1 } },
};

async function setupPlayState(): Promise<GameState> {
  const state = createGameState({
    players: [
      makePlayer({ index: 0, name: 'P0', hand: ['red'], skills: ['回合管理', '武圣', '苦肉'] }),
      makePlayer({ index: 1, name: 'P1', hand: ['shan'] }),
      makePlayer({ index: 2, name: 'P2' }),
    ],
    cardMap: {
      red: makeCard('red', '闪', '♥', '5'),
      shan: makeCard('shan', '闪', '♠', '6'),
    },
    phase: '出牌',
    currentPlayerIndex: 0,
    turn: { round: 1, phase: '出牌', vars: {} },
  });
  await registerSkillsFromState(state);
  return state;
}

/** 模拟 wire 客户端:initialView 经 JSON 往返,此后只靠 eventsForViewer → viewReducer 增量维护
 *  (pending 快照与浏览器 applyServerMessage 同样走覆盖层)。 */
function createWireClient(state: GameState, viewer: number) {
  let view = JSON.parse(JSON.stringify(buildView(state, viewer))) as GameView;
  let cursor = state.seq;
  return {
    get view(): GameView {
      return view;
    },
    drain() {
      const envelopes = eventsForViewer(state, viewer, cursor);
      cursor = state.seq;
      for (const envelope of envelopes) {
        if (envelope.pending !== undefined) {
          view = {
            ...view,
            pending: envelope.pending,
            deadline: envelope.pending?.deadline ?? null,
            deadlineTotalMs: envelope.pending?.totalMs ?? 0,
          };
        }
        if (!envelope.view) continue;
        const event = JSON.parse(JSON.stringify(envelope.view)) as ViewEvent;
        view = viewReducer(view, event, envelope.timestamp);
      }
      return envelopes;
    },
  };
}

function resolveAndRemoveSlot(state: GameState, key: number, waiting: Promise<unknown>): Promise<unknown> {
  const slot = state.pendingSlots.get(key);
  if (slot) {
    removePendingSlot(state, slot, key);
    slot.resolve();
  }
  return waiting;
}

beforeEach(() => {
  resetBotActionCache();
});

describe('hasOtherBlockingPending 投影与引擎同源', () => {
  it('自己的非阻塞出牌窗口遮住广播阻塞询问时,各视角阻塞判据 === 引擎 hasBlockingPending', async () => {
    const state = await setupPlayState();
    const ownWaiting = applyAtom(state, { type: '出牌窗口', player: 0, timeout: 60 });
    await waitForStable(state);
    try {
      // 仅有自己的非阻塞出牌窗口:引擎不阻塞,view 也不阻塞。
      expect(engineHasBlockingPending(state)).toBe(false);
      for (const viewer of [-1, 0, 1, 2]) {
        const v = buildView(state, viewer);
        expect(v.hasOtherBlockingPending, `viewer=${viewer}`).toBe(false);
        expect(
          viewHasBlockingPending(v.pending, v.hasOtherBlockingPending),
          `viewer=${viewer}`,
        ).toBe(false);
      }

      const blockingWaiting = applyAtom(state, BROADCAST_BLOCKING);
      await waitForStable(state);
      try {
        expect(engineHasBlockingPending(state)).toBe(true);
        // 本视角自己的出牌窗口仍是非阻塞 pending;阻塞来自他人/广播询问。
        const v0 = buildView(state, 0);
        expect(v0.pending?.isBlocking).toBe(false);
        expect(v0.hasOtherBlockingPending).toBe(true);
        // 看到广播询问的存活视角:阻塞由自己可见 pending 表达,不重复计入 other。
        const v1 = buildView(state, 1);
        expect(v1.pending?.isBlocking).toBe(true);
        expect(v1.hasOtherBlockingPending).toBe(false);
        // 旁观者看不到广播询问(不可操作),由 other 标志兜底。
        const spectator = buildView(state, -1);
        expect(spectator.pending?.isBlocking).toBe(false);
        expect(spectator.hasOtherBlockingPending).toBe(true);
        // 引擎等价:任意视角「view 阻塞判据」=== 引擎 hasBlockingPending(state)
        for (const viewer of [-1, 0, 1, 2]) {
          const v = buildView(state, viewer);
          expect(
            viewHasBlockingPending(v.pending, v.hasOtherBlockingPending),
            `viewer=${viewer}`,
          ).toBe(true);
        }
      } finally {
        await resolveAndRemoveSlot(state, -2, blockingWaiting);
      }
      await waitForStable(state);
      expect(engineHasBlockingPending(state)).toBe(false);
      const after = buildView(state, 0);
      expect(after.pending?.isBlocking).toBe(false);
      expect(after.hasOtherBlockingPending).toBe(false);
    } finally {
      await resolveAndRemoveSlot(state, 0, ownWaiting);
    }
  });

  it('指定他人的阻塞询问同样计入 hasOtherBlockingPending', async () => {
    const state = await setupPlayState();
    const ownWaiting = applyAtom(state, { type: '出牌窗口', player: 0, timeout: 60 });
    await waitForStable(state);
    try {
      const targeted = applyAtom(state, {
        type: '请求回应',
        requestType: '询问杀',
        target: 1,
        timeout: 10,
        prompt: { type: 'useCard', title: '请出杀', cardFilter: { min: 1, max: 1 } },
      });
      await waitForStable(state);
      try {
        const v0 = buildView(state, 0);
        expect(v0.pending?.isBlocking).toBe(false);
        expect(v0.hasOtherBlockingPending).toBe(true);
        expect(viewHasBlockingPending(v0.pending, v0.hasOtherBlockingPending)).toBe(
          engineHasBlockingPending(state),
        );
        // 被询问者:阻塞由自己的等待回应 pending 表达。
        const v1 = buildView(state, 1);
        expect(v1.pending?.isBlocking).toBe(true);
        expect(v1.hasOtherBlockingPending).toBe(false);
      } finally {
        await resolveAndRemoveSlot(state, 1, targeted);
      }
    } finally {
      await resolveAndRemoveSlot(state, 0, ownWaiting);
    }
  });
});

describe('defaultPlayActive 与结束回合判据跟随 hasOtherBlockingPending', () => {
  it('他人阻塞 pending 下不枚举结束回合/主动技;解除后恢复', async () => {
    const state = await setupPlayState();
    const skillActions = await botSkillActions(state, 0);
    const ownWaiting = applyAtom(state, { type: '出牌窗口', player: 0, timeout: 60 });
    await waitForStable(state);
    let blockingWaiting: Promise<unknown> | null = null;
    try {
      const before = buildView(state, 0);
      expect(defaultPlayActive({ view: before, perspectiveIdx: 0 })).toBe(true);
      const beforeActions = enumerateAvailableActions(before, 0, skillActions);
      const hasEnd = (acts: typeof beforeActions) =>
        acts.some((a) => a.message.skillId === '回合管理' && a.message.actionType === 'end');
      const hasSkill = (acts: typeof beforeActions, skillId: string) =>
        acts.some((a) => a.message.skillId === skillId);
      // 武圣转化走产出牌(杀)的 use 入口,主 action skillId='杀'、影子 id 后缀=#武圣
      const hasWusheng = (acts: typeof beforeActions) =>
        acts.some(
          (a) =>
            a.message.skillId === '杀' &&
            typeof a.message.params.cardId === 'string' &&
            a.message.params.cardId.endsWith('#武圣'),
        );
      expect(hasEnd(beforeActions)).toBe(true);
      expect(hasSkill(beforeActions, '苦肉')).toBe(true);
      expect(hasWusheng(beforeActions)).toBe(true);

      blockingWaiting = applyAtom(state, BROADCAST_BLOCKING);
      await waitForStable(state);
      const blockedView = buildView(state, 0);
      expect(blockedView.pending?.isBlocking).toBe(false);
      expect(blockedView.hasOtherBlockingPending).toBe(true);
      expect(defaultPlayActive({ view: blockedView, perspectiveIdx: 0 })).toBe(false);
      const blockedActions = enumerateAvailableActions(blockedView, 0, skillActions);
      expect(hasEnd(blockedActions)).toBe(false);
      expect(hasSkill(blockedActions, '苦肉')).toBe(false);
      expect(hasWusheng(blockedActions)).toBe(false);

      await resolveAndRemoveSlot(state, -2, blockingWaiting);
      blockingWaiting = null;
      await waitForStable(state);
      const after = buildView(state, 0);
      expect(after.hasOtherBlockingPending).toBe(false);
      expect(defaultPlayActive({ view: after, perspectiveIdx: 0 })).toBe(true);
      const afterActions = enumerateAvailableActions(after, 0, skillActions);
      expect(hasEnd(afterActions)).toBe(true);
      expect(hasSkill(afterActions, '苦肉')).toBe(true);
      expect(hasWusheng(afterActions)).toBe(true);
    } finally {
      if (blockingWaiting) {
        await resolveAndRemoveSlot(state, -2, blockingWaiting);
      }
      await resolveAndRemoveSlot(state, 0, ownWaiting);
    }
  });

  it('isFreePlayWindow / hasBlockingPending 把 hasOtherBlockingPending 与 pending.isBlocking 并列', () => {
    expect(
      isFreePlayWindow({
        isMyTurn: true,
        phase: '出牌',
        pending: { isBlocking: false },
        hasOtherBlockingPending: true,
      }),
    ).toBe(false);
    expect(isFreePlayWindow({ isMyTurn: true, phase: '出牌', pending: { isBlocking: false } })).toBe(
      true,
    );
    expect(
      isFreePlayWindow({ isMyTurn: true, phase: '出牌', pending: null, hasOtherBlockingPending: true }),
    ).toBe(false);
    expect(viewHasBlockingPending({ isBlocking: false }, true)).toBe(true);
    expect(viewHasBlockingPending({ isBlocking: false }, false)).toBe(false);
    expect(viewHasBlockingPending(null, false)).toBe(false);
  });
});

describe('hasOtherBlockingPending 增量同步(增量 == buildView)', () => {
  it('翻转经 cardMapSync 事件按视角下发,wire 视图与 buildView 收敛', async () => {
    const state = await setupPlayState();
    const ownWaiting = applyAtom(state, { type: '出牌窗口', player: 0, timeout: 60 });
    await waitForStable(state);
    const wire0 = createWireClient(state, 0);
    const wire1 = createWireClient(state, 1);
    try {
      expect(wire0.view.hasOtherBlockingPending).toBe(false);
      expect(wire1.view.hasOtherBlockingPending).toBe(false);

      const blockingWaiting = applyAtom(state, BROADCAST_BLOCKING);
      await waitForStable(state);
      try {
        // viewer 0:自己的出牌窗口遮住广播询问 → 标志翻转,收到 cardMapSync 增量。
        const env0 = wire0.drain();
        expect(
          env0.some(
            (e) =>
              e.view?.type === 'cardMapSync' &&
              (e.view as { hasOtherBlockingPending?: boolean }).hasOtherBlockingPending === true,
          ),
        ).toBe(true);
        expect(wire0.view.hasOtherBlockingPending).toBe(true);
        assertViewConsistency(wire0.view, state, 0);

        // viewer 1:看到广播询问(pending.isBlocking=true),标志未翻转 → 不下发 cardMapSync。
        const env1 = wire1.drain();
        expect(env1.some((e) => e.view?.type === 'cardMapSync')).toBe(false);
        expect(wire1.view.hasOtherBlockingPending).toBe(false);
        expect(wire1.view.pending?.isBlocking).toBe(true);
        assertViewConsistency(wire1.view, state, 1);
      } finally {
        await resolveAndRemoveSlot(state, -2, blockingWaiting);
      }
      await waitForStable(state);
      // 阻塞询问解除:viewer 0 标志翻回 false,同样经 cardMapSync 下发并收敛。
      const env0After = wire0.drain();
      expect(
        env0After.some(
          (e) =>
            e.view?.type === 'cardMapSync' &&
            (e.view as { hasOtherBlockingPending?: boolean }).hasOtherBlockingPending === false,
        ),
      ).toBe(true);
      expect(wire0.view.hasOtherBlockingPending).toBe(false);
      assertViewConsistency(wire0.view, state, 0);
      wire1.drain();
      expect(wire1.view.hasOtherBlockingPending).toBe(false);
      assertViewConsistency(wire1.view, state, 1);
    } finally {
      await resolveAndRemoveSlot(state, 0, ownWaiting);
    }
  });
});

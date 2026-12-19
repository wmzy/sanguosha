// tests/engine/cardmap-sync.test.ts
// cardMap 增量同步(viewSync 历史条目 → cardMapSync 事件)验收测试。
//
// buildView 的 cardMap 直接别名 state.cardMap(进程内视图恒与权威一致),但 wire 客户端
// 持有自己的 cardMap 副本:影子卡(当作)弃置后的删除、技能原地改牌都必须经事件同步,
// 否则副本永久陈旧。
import { describe, expect, it } from 'vitest';
import '../../src/engine/atoms';
import { applyAtom } from '../../src/engine/core/apply';
import { notifyStateChange } from '../../src/engine/core/notify';
import { runDetached, whenIdle } from '../../src/engine/core/run-tracker';
import { buildView } from '../../src/engine/index';
import type { GameState, GameView, ViewEvent } from '../../src/engine/types';
import { eventsForViewer } from '../../src/engine/view/events-for-viewer';
import { viewReducer } from '../../src/engine/view/reducer';
import {
  SkillTestHarness,
  assertViewConsistency,
  makeCard,
  makePlayer,
  makeState as makeHarnessState,
} from '../engine-harness';

function makeState(): GameState {
  return makeHarnessState({
    players: [
      makePlayer({ index: 0, name: 'P1', hand: ['c1'] }),
      makePlayer({ index: 1, name: 'P2' }),
    ],
    cardMap: { c1: makeCard('c1', '桃', '♥', 'A'), d1: makeCard('d1', '闪', '♠', '2') },
    deck: ['d1'],
    phase: '出牌',
  });
}

/** 模拟 wire 客户端:initialView 经 JSON 往返(与权威 state 零共享引用),此后只靠
 *  eventsForViewer → viewReducer 的增量事件维护,与浏览器/无头/回放同一条消费管线。 */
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
        if (!envelope.view) continue;
        // 经 wire 序列化,确保事件里的卡牌对象与视图无共享引用
        const event = JSON.parse(JSON.stringify(envelope.view)) as ViewEvent;
        view = viewReducer(view, event, envelope.timestamp);
      }
      return envelopes;
    },
  };
}

describe('cardMap 增量同步', () => {
  it('影子卡建立后存在,弃置后从 wire 视图的 cardMap 删除', async () => {
    const state = makeState();
    const wire = createWireClient(state, 0);

    await applyAtom(state, {
      type: '当作',
      player: 0,
      cardIds: ['c1'],
      shadowId: 'c1#武圣',
      outputName: '杀',
    });
    wire.drain();
    expect(wire.view.cardMap['c1#武圣']?.name).toBe('杀');

    await applyAtom(state, {
      type: '移动牌',
      cardId: 'c1#武圣',
      from: { zone: '手牌', player: 0 },
      to: { zone: '弃牌堆' },
    });
    const envelopes = wire.drain();
    expect(envelopes.at(-1)?.view).toMatchObject({ type: 'cardMapSync', removed: ['c1#武圣'] });
    expect('c1#武圣' in wire.view.cardMap).toBe(false);
    expect(state.cardMap['c1#武圣']).toBeUndefined();
    assertViewConsistency(wire.view, state, 0);
  });

  it('技能原地改牌经 viewSync 的 upsert 同步到 wire 视图', async () => {
    const state = makeState();
    const wire = createWireClient(state, 0);
    // 首个 atom 触发的首次发布只建基线,不发同步
    await applyAtom(state, { type: '加标签', player: 0, tag: '测试/基线' });
    expect(wire.drain().some((e) => e.view?.type === 'cardMapSync')).toBe(false);

    // 模拟红颜/朱雀羽扇式的原地改牌(不产生任何 atom 事件)
    state.cardMap.d1.suit = '♥';
    state.cardMap.d1.color = '红';
    notifyStateChange(state);

    const entry = state.atomHistory.at(-1);
    expect(entry?.kind).toBe('viewSync');
    expect(entry?.kind === 'viewSync' ? entry.viewEvents.othersView : null).toMatchObject({
      type: 'cardMapSync',
      upsert: [{ id: 'd1', suit: '♥', color: '红' }],
    });
    wire.drain();
    expect(wire.view.cardMap.d1.suit).toBe('♥');
    assertViewConsistency(wire.view, state, 0);
  });

  it('没有其它可见事件时 cardMap 变化仍单独下发', async () => {
    const state = makeState();
    await applyAtom(state, { type: '加标签', player: 0, tag: '测试/基线' });
    const since = state.seq;
    state.cardMap.c2 = makeCard('c2', '闪', '♠', '2');
    notifyStateChange(state);

    const all = eventsForViewer(state, 0, 0);
    expect(all.some((e) => e.view?.type === 'cardMapSync')).toBe(true);
    const fresh = eventsForViewer(state, 0, since);
    expect(fresh).toHaveLength(1);
    expect(fresh[0].view).toMatchObject({ type: 'cardMapSync', upsert: [{ id: 'c2' }] });
  });

  it('run 归零时补发最后一次 notify 之后的 cardMap 收尾变更,并触发 onStateChange', async () => {
    const state = makeState();
    await applyAtom(state, { type: '加标签', player: 0, tag: '测试/基线' });
    const wire = createWireClient(state, 0);
    let changes = 0;
    state.onStateChange = () => {
      changes += 1;
    };
    // 受 run 追踪的链(runVirtualSlash 同构):建牌 → 应用 atom(逐 notify 已发布 upsert)
    // → 收尾删除,其后没有任何 atom notify 可搭。
    runDetached(state, async (s) => {
      s.cardMap.v1 = makeCard('v1', '杀', '♠', 'A');
      await applyAtom(s, { type: '加标签', player: 0, tag: '测试/虚拟' });
      delete s.cardMap.v1;
    });
    await whenIdle(state);

    const entry = state.atomHistory.at(-1);
    expect(entry?.kind).toBe('viewSync');
    expect(entry?.kind === 'viewSync' ? entry.viewEvents.othersView : null).toMatchObject({
      type: 'cardMapSync',
      removed: ['v1'],
    });
    expect(changes).toBe(2); // 链内 atom 一次 + 稳定点补发一次(补发无差异时不触发)
    wire.drain();
    expect(wire.view.cardMap.v1).toBeUndefined();
    assertViewConsistency(wire.view, state, 0);
  });

  it('cardMap 未变化时连续通知不产生 viewSync 条目', async () => {
    const state = makeState();
    await applyAtom(state, { type: '加标签', player: 0, tag: '测试/基线' });
    const seq = state.seq;
    const length = state.atomHistory.length;
    notifyStateChange(state);
    notifyStateChange(state);
    expect(state.atomHistory).toHaveLength(length);
    expect(state.atomHistory.some((e) => e.kind === 'viewSync')).toBe(false);
    expect(state.seq).toBe(seq);
  });

  it('测试 harness 的 processedView 不再别名 state.cardMap,影子卡同步到达所有 viewer', async () => {
    const harness = new SkillTestHarness();
    await harness.setup(makeState());
    const state = harness.state;
    const P1 = harness.player(0);
    const P2 = harness.player(1);
    expect(P1.processedView.cardMap).not.toBe(state.cardMap);
    expect(P1.processedView.cardMap).toEqual(state.cardMap);

    await applyAtom(state, {
      type: '当作',
      player: 0,
      cardIds: ['c1'],
      shadowId: 'c1#武圣',
      outputName: '杀',
    });
    // 当作 的 owner 视图只给玩家 0;非持有者的影子卡只能靠 cardMapSync 进入 processedView
    expect(P2.processedView.cardMap['c1#武圣']).toBeUndefined();
    harness.processAllEvents(); // 内含所有 viewer 的 buildView vs processedView 一致性对比
    expect(P2.processedView.cardMap['c1#武圣']?.name).toBe('杀');

    await applyAtom(state, {
      type: '移动牌',
      cardId: 'c1#武圣',
      from: { zone: '手牌', player: 0 },
      to: { zone: '弃牌堆' },
    });
    harness.processAllEvents();
    expect(P2.processedView.cardMap['c1#武圣']).toBeUndefined();
  });
});

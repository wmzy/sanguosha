// tests/engine/cardmap-sync.test.ts
// cardMap 增量同步(viewSync 历史条目 → cardMapSync 事件)验收测试。
//
// buildView 的 cardMap 是按视角过滤的新对象(剔除他人手牌条目,见 view/card-visibility.ts),
// wire 客户端持有自己的 cardMap 副本:影子卡(当作)弃置后的删除、技能原地改牌、以及牌进出
// 手牌带来的可见性变化(upsert / removed)都必须经 per-viewer 事件同步,否则副本永久陈旧。
import { describe, expect, it } from 'vitest';
import '../../src/engine/atoms';
import { applyAtom } from '../../src/engine/core/apply';
import { notifyStateChange } from '../../src/engine/core/notify';
import { runDetached, whenIdle } from '../../src/engine/core/run-tracker';
import { buildView } from '../../src/engine/index';
import { mutateCard, removeCard, replaceCardMap, upsertCard } from '../../src/engine/core/card-map';
import type { GameState, GameView, ViewEvent } from '../../src/engine/types';
import { eventsForViewer } from '../../src/engine/view/events-for-viewer';
import { publishCardMapChanges } from '../../src/engine/view/cardMapSync';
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

    // 模拟红颜/朱雀羽扇式的原地改牌(不产生任何 atom 事件;经写入口记账)
    mutateCard(state, 'd1', (card) => {
      card.suit = '♥';
      card.color = '红';
    });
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
    upsertCard(state, makeCard('c2', '闪', '♠', '2'));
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
      upsertCard(s, makeCard('v1', '杀', '♠', 'A'));
      await applyAtom(s, { type: '加标签', player: 0, tag: '测试/虚拟' });
      removeCard(s, 'v1');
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

  it('测试 harness 的 processedView 的 cardMap 按视角过滤,影子卡只同步给持有者', async () => {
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
    harness.processAllEvents(); // 内含所有 viewer 的 buildView vs processedView 一致性对比
    // 影子卡在玩家 0 手牌里 → 只对持有者可见;他人视角按可见性规则隐藏
    expect(P1.processedView.cardMap['c1#武圣']?.name).toBe('杀');
    expect(P2.processedView.cardMap['c1#武圣']).toBeUndefined();
    // 原牌 c1 离开手牌成为 orphan → 按可见性规则对所有人可见(不再需要 cardMapSync 同步)
    expect(P2.processedView.cardMap['c1']?.name).toBe('桃');

    await applyAtom(state, {
      type: '移动牌',
      cardId: 'c1#武圣',
      from: { zone: '手牌', player: 0 },
      to: { zone: '弃牌堆' },
    });
    harness.processAllEvents();
    expect(P1.processedView.cardMap['c1#武圣']).toBeUndefined();
    expect(P2.processedView.cardMap['c1#武圣']).toBeUndefined();
  });

  it('整表替换(replaceCardMap)按已发布基线全表 diff 发布 removed 与 upsert', async () => {
    const state = makeState();
    await applyAtom(state, { type: '加标签', player: 0, tag: '测试/基线' });
    const wire = createWireClient(state, 0);

    // d1 删除、c1 改牌面、c3 新增(整体差异由全量脏走一次全表 diff)
    replaceCardMap(state, {
      c1: makeCard('c1', '桃', '♦', 'A'),
      c3: makeCard('c3', '杀', '♣', '3'),
    });
    notifyStateChange(state);

    const entry = state.atomHistory.at(-1);
    expect(entry?.kind).toBe('viewSync');
    expect(entry?.kind === 'viewSync' ? entry.viewEvents.othersView : null).toMatchObject({
      type: 'cardMapSync',
      removed: ['d1'],
      upsert: [{ id: 'c1', suit: '♦' }, { id: 'c3' }],
    });
    wire.drain();
    expect(Object.keys(wire.view.cardMap).sort()).toEqual(['c1', 'c3']);
    expect(wire.view.cardMap.c1?.suit).toBe('♦');
    assertViewConsistency(wire.view, state, 0);
  });

  it('dispatch preceding 被拒回滚后稳定点补发不产生幽灵条目', async () => {
    const harness = new SkillTestHarness();
    const state = makeHarnessState({
      players: [
        makePlayer({ index: 0, name: 'P0', hand: ['r1', 'b1'], skills: ['武圣', '杀', '回合管理'] }),
        makePlayer({ index: 1, name: 'P1' }),
        makePlayer({ index: 2, name: 'P2' }),
      ],
      cardMap: {
        r1: makeCard('r1', '闪', '♥', '5'),
        b1: makeCard('b1', '闪', '♠', '6'),
        x1: makeCard('x1', '桃', '♦', '7'),
      },
      deck: ['x1'],
      phase: '出牌',
    });
    await harness.setup(state);
    // 先落一个 atom:回滚后 atomHistory 非空,稳定点发布真正走脏集合 diff(而非「历史为空」早退)
    await applyAtom(state, { type: '加标签', player: 0, tag: '测试/基线' });
    const P0 = harness.player('P0');
    const wire = createWireClient(state, 0);

    // preceding=[武圣 transform] 建影子卡 → 主 action=杀.use(目标为自己 → 非法)被拒
    const accepted = await P0.tryDispatch({
      skillId: '杀',
      actionType: 'use',
      params: { cardId: 'r1#武圣', targets: [0] },
      preceding: [{ skillId: '武圣', actionType: 'transform', params: { cardId: 'r1' } }],
    });
    expect(accepted, '杀不能指定自己为目标,应被拒绝').toBe(false);
    expect(state.cardMap['r1#武圣']).toBeUndefined();
    const seq = state.seq;
    const historyLength = state.atomHistory.length;

    // 被撤销的影子卡从未发布过(基线里没有它):稳定点补发不得发 removed 幽灵条目
    expect(publishCardMapChanges(state)).toBe(false);
    expect(state.seq).toBe(seq);
    expect(state.atomHistory).toHaveLength(historyLength);
    expect(state.atomHistory.some((e) => e.kind === 'viewSync')).toBe(false);
    wire.drain();
    expect('r1#武圣' in wire.view.cardMap).toBe(false);
    harness.processAllEvents(); // 内含全部 viewer 的 processedView vs buildView 一致性对比
    assertViewConsistency(wire.view, state, 0);
  });

  it('dispatch preceding 被拒回滚不吞掉入口前尚未发布的真实 cardMap 增量', async () => {
    const harness = new SkillTestHarness();
    const state = makeHarnessState({
      players: [
        makePlayer({ index: 0, name: 'P0', hand: ['r1', 'b1'], skills: ['武圣', '杀', '回合管理'] }),
        makePlayer({ index: 1, name: 'P1' }),
        makePlayer({ index: 2, name: 'P2' }),
      ],
      cardMap: {
        r1: makeCard('r1', '闪', '♥', '5'),
        b1: makeCard('b1', '闪', '♠', '6'),
        x1: makeCard('x1', '桃', '♦', '7'),
      },
      deck: ['x1'],
      phase: '出牌',
    });
    await harness.setup(state);
    // 先落一个 atom:回滚后 atomHistory 非空,入口前未发布的 v1 才走得到发布比较
    await applyAtom(state, { type: '加标签', player: 0, tag: '测试/基线' });
    const P0 = harness.player('P0');
    const wire = createWireClient(state, 0);

    // 动作入口前:经写入口新增一张牌,尚未发布(没有 notify)
    upsertCard(state, makeCard('v1', '杀', '♠', 'A'));

    const accepted = await P0.tryDispatch({
      skillId: '杀',
      actionType: 'use',
      params: { cardId: 'r1#武圣', targets: [0] },
      preceding: [{ skillId: '武圣', actionType: 'transform', params: { cardId: 'r1' } }],
    });
    expect(accepted).toBe(false);

    // 回滚只撤销 preceding 的影子卡:入口前的真实新增 v1 必须照常发出,且没有幽灵 removed
    expect(publishCardMapChanges(state)).toBe(true);
    const entry = state.atomHistory.at(-1);
    expect(entry?.kind).toBe('viewSync');
    const othersView = entry?.kind === 'viewSync' ? entry.viewEvents.othersView : null;
    expect(othersView).toMatchObject({ type: 'cardMapSync', upsert: [{ id: 'v1' }] });
    expect(othersView && 'removed' in othersView).toBe(false);
    wire.drain();
    expect(wire.view.cardMap.v1?.name).toBe('杀');
    expect('r1#武圣' in wire.view.cardMap).toBe(false);
    harness.processAllEvents();
    assertViewConsistency(wire.view, state, 0);
  });
});

// tests/engine/cardmap-visibility.test.ts — per-viewer cardMap 可见性过滤验收。
//
// 规则(保守):一张牌对 viewer 不可见 ⟺ 它在**其他玩家**的手牌里。其余区域(自己手牌、
// 装备/判定区、处理区、牌堆、弃牌堆、orphan/暂存/虚拟条目)都可见;viewer=-1 隐藏所有手牌;
// buildView(state, viewer, debug=true) 返回全量副本。
//
// 覆盖:
//   1. buildView / visibleCardMap / isCardVisibleTo 的可见性矩阵(含不别名、debug 全量)。
//   2. cardMapSync 的 per-viewer 增量:摸牌/移动牌(手牌→手牌)/给予/当作/弃置影子/原地改牌,
//      每一步 wire 副本与 buildView 收敛(diffViewConsistency 为空)且可见性符合规则。
//   3. 录像 v2:baseline.cardMap = 各座次交集,SeatDelta.cardMap = 座次私有条目;
//      旧格式(无 delta.cardMap)仍可回放;旁观合成视角剥离私有 cardMap。
//   4. 泄漏不变量:他人当前手牌 id 不出现在该 viewer 视图(含 cardMap 键/牌面)与事件流里。
import { describe, expect, it } from 'vitest';
import '../../src/engine/atoms';
import { applyAtom } from '../../src/engine/core/apply';
import { mutateCard } from '../../src/engine/core/card-map';
import { notifyStateChange } from '../../src/engine/core/notify';
import type { GameState, GameView, ViewEvent } from '../../src/engine/types';
import { buildView } from '../../src/engine/view/buildView';
import { isCardVisibleTo, visibleCardMap } from '../../src/engine/view/card-visibility';
import { ensureCardMapSyncBaseline } from '../../src/engine/view/cardMapSync';
import { diffViewConsistency } from '../../src/engine/view/consistency';
import { eventsForViewer } from '../../src/engine/view/events-for-viewer';
import { viewReducer } from '../../src/engine/view/reducer';
import { ReplayRecorder } from '../../src/server/replayRecorder';
import { filterReplayForViewer } from '../../src/server/gameHistory';
import { getViewAt } from '../../src/client/replay/replayEngine';
import type { ReplayFile, SeatDelta } from '../../src/shared/replay';
import { makeCard, makePlayer, makeState } from '../engine-harness';

/** 三座次矩阵状态:P0/P1/P2 各一张手牌,P1 有装备,处理区/牌堆/弃牌堆/orphan 各若干牌。 */
function matrixState(): GameState {
  return makeState({
    players: [
      makePlayer({ index: 0, name: 'P0', hand: ['h0'] }),
      makePlayer({ index: 1, name: 'P1', hand: ['h1'], equipment: { 武器: 'e1' } }),
      makePlayer({ index: 2, name: 'P2', hand: ['h2'] }),
    ],
    cardMap: {
      h0: makeCard('h0', '杀', '♠', '7'),
      h1: makeCard('h1', '闪', '♥', '3'),
      h2: makeCard('h2', '桃', '♦', '5'),
      e1: makeCard('e1', '青釭剑', '♠', '6', '装备牌'),
      p1: makeCard('p1', '无懈可击', '♣', 'Q', '锦囊牌'),
      d1: makeCard('d1', '杀', '♣', '8'),
      k1: makeCard('k1', '杀', '♠', '9'),
      k2: makeCard('k2', '闪', '♦', 'J'),
      o1: makeCard('o1', '酒', '♠', '3'),
      v1: { ...makeCard('v1', '杀', '♥', '10'), ephemeral: true },
    },
    deck: ['k1', 'k2'],
    discardPile: ['d1'],
    processing: ['p1'],
    phase: '出牌',
  });
}

const PUBLIC_KEYS = ['e1', 'p1', 'd1', 'k1', 'k2', 'o1', 'v1'];

function keysOf(map: Record<string, unknown>): string[] {
  return Object.keys(map).sort();
}

/** 模拟 wire 客户端:initialView 经 JSON 往返(与权威 state 零共享引用),此后只靠
 *  eventsForViewer → viewReducer 的增量事件维护。 */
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
        const event = JSON.parse(JSON.stringify(envelope.view)) as ViewEvent;
        view = viewReducer(view, event, envelope.timestamp);
      }
      return envelopes;
    },
  };
}

describe('buildView cardMap 按视角过滤', () => {
  it('只隐藏他人手牌里的条目;自己手牌/装备/判定/处理区/牌堆/弃牌/orphan/虚拟条目可见', () => {
    const state = matrixState();
    const v0 = buildView(state, 0);
    const v1 = buildView(state, 1);
    const v2 = buildView(state, 2);
    const vs = buildView(state, -1);

    expect(keysOf(v0.cardMap)).toEqual(['h0', ...PUBLIC_KEYS].sort());
    expect(keysOf(v1.cardMap)).toEqual(['h1', ...PUBLIC_KEYS].sort());
    expect(keysOf(v2.cardMap)).toEqual(['h2', ...PUBLIC_KEYS].sort());
    expect(keysOf(vs.cardMap)).toEqual([...PUBLIC_KEYS].sort());

    // isCardVisibleTo 与 visibleCardMap 同一规则
    expect(isCardVisibleTo(state, 'h0', 0)).toBe(true);
    expect(isCardVisibleTo(state, 'h0', 1)).toBe(false);
    expect(isCardVisibleTo(state, 'h1', -1)).toBe(false);
    expect(isCardVisibleTo(state, 'h2', 2)).toBe(true);
    expect(isCardVisibleTo(state, 'e1', 0)).toBe(true);
    expect(isCardVisibleTo(state, 'o1', -1)).toBe(true);
    // 非标准座次与旁观同口径:所有手牌都隐藏
    expect(keysOf(visibleCardMap(state, 99))).toEqual([...PUBLIC_KEYS].sort());
  });

  it('返回新对象(不别名 state.cardMap),改副本不影响权威或其他视角', () => {
    const state = matrixState();
    const v0 = buildView(state, 0);
    const v1 = buildView(state, 1);
    expect(v0.cardMap).not.toBe(state.cardMap);
    expect(v0.cardMap).not.toBe(v1.cardMap);

    const cm = visibleCardMap(state, 0);
    expect(cm).not.toBe(state.cardMap);
    delete cm.h0;
    delete cm.o1;
    expect(state.cardMap.h0).toBeDefined();
    expect(state.cardMap.o1).toBeDefined();
    expect(buildView(state, 0).cardMap.h0).toBeDefined();
  });

  it('debug=true 返回全量副本(含所有手牌),仍不别名 state.cardMap', () => {
    const state = matrixState();
    const dispatched = buildView(state, 0, true);
    expect(keysOf(dispatched.cardMap)).toEqual(Object.keys(state.cardMap).sort());
    expect(dispatched.cardMap).not.toBe(state.cardMap);

    const full = visibleCardMap(state, -1, true);
    expect(full).not.toBe(state.cardMap);
    expect(keysOf(full)).toEqual(Object.keys(state.cardMap).sort());
    // 手牌隐藏规则在 debug 下不生效
    expect(isCardVisibleTo(state, 'h1', 0, true)).toBe(true);
    delete full.h1;
    expect(state.cardMap.h1).toBeDefined();
  });
});

describe('cardMapSync per-viewer 增量与 buildView 收敛', () => {
  it('摸牌→手牌转移→给予→当作→弃置影子→原地改牌:每步 wire 视图与 buildView 一致', async () => {
    const state = makeState({
      players: [
        makePlayer({ index: 0, name: 'P0', hand: ['c0'] }),
        makePlayer({ index: 1, name: 'P1', hand: ['c1'] }),
        makePlayer({ index: 2, name: 'P2', hand: ['c2'] }),
      ],
      cardMap: {
        c0: makeCard('c0', '杀', '♠', '7'),
        c1: makeCard('c1', '闪', '♥', '3'),
        c2: makeCard('c2', '桃', '♦', '5'),
        d1: makeCard('d1', '杀', '♣', '8'),
        d2: makeCard('d2', '闪', '♠', '9'),
        d3: makeCard('d3', '杀', '♦', 'K'),
      },
      deck: ['d1', 'd2', 'd3'],
      phase: '出牌',
    });
    const viewers = [-1, 0, 1, 2];
    const clients = new Map(viewers.map((v) => [v, createWireClient(state, v)]));
    ensureCardMapSyncBaseline(state);

    const check = (step: string) => {
      for (const v of viewers) {
        const client = clients.get(v)!;
        client.drain();
        const diffs = diffViewConsistency(client.view, state, v);
        expect(diffs, `${step}: viewer=${v} 漂移:\n${diffs.join('\n')}`).toEqual([]);
        expect(keysOf(client.view.cardMap), `${step}: viewer=${v} cardMap 键`).toEqual(
          keysOf(buildView(state, v).cardMap),
        );
      }
    };

    // 初始:public 牌 d1/d2/d3 + 各自手牌
    expect(keysOf(clients.get(0)!.view.cardMap)).toEqual(['c0', 'd1', 'd2', 'd3']);
    expect(keysOf(clients.get(1)!.view.cardMap)).toEqual(['c1', 'd1', 'd2', 'd3']);
    expect(keysOf(clients.get(2)!.view.cardMap)).toEqual(['c2', 'd1', 'd2', 'd3']);
    expect(keysOf(clients.get(-1)!.view.cardMap)).toEqual(['d1', 'd2', 'd3']);

    // 1) 摸牌:牌堆顶 d3 进 P1 手牌 → 对其他视角从可见变隐藏(removed),P1 无变化
    await applyAtom(state, { type: '摸牌', player: 1, count: 1 });
    check('摸牌');
    expect(clients.get(1)!.view.cardMap.d3).toBeDefined();
    expect(clients.get(0)!.view.cardMap.d3).toBeUndefined();
    expect(clients.get(2)!.view.cardMap.d3).toBeUndefined();
    expect(clients.get(-1)!.view.cardMap.d3).toBeUndefined();

    // 2) 移动牌 手牌→手牌:P1 把 c1 给 P0 → c1 对 P0 变可见(upsert),对 P1 变隐藏(removed)
    await applyAtom(state, {
      type: '移动牌',
      cardId: 'c1',
      from: { zone: '手牌', player: 1 },
      to: { zone: '手牌', player: 0 },
    });
    check('移动牌手牌→手牌');
    expect(clients.get(0)!.view.cardMap.c1).toBeDefined();
    expect(clients.get(0)!.view.players[0].hand?.map((c) => c.id)).toEqual(['c0', 'c1']);
    expect(clients.get(1)!.view.cardMap.c1).toBeUndefined();
    expect(clients.get(1)!.view.players[1].hand?.map((c) => c.id)).toEqual(['d3']);
    expect(clients.get(2)!.view.cardMap.c1).toBeUndefined();
    expect(clients.get(-1)!.view.cardMap.c1).toBeUndefined();

    // 3) 给予:P0 把 c0 给 P2 → 对 P2 变可见,对 P0/P1/旁观变隐藏
    await applyAtom(state, { type: '给予', cardId: 'c0', from: 0, to: 2 });
    check('给予');
    expect(clients.get(2)!.view.cardMap.c0).toBeDefined();
    expect(clients.get(2)!.view.players[2].hand?.map((c) => c.id)).toEqual(['c2', 'c0']);
    expect(clients.get(0)!.view.cardMap.c0).toBeUndefined();
    expect(clients.get(1)!.view.cardMap.c0).toBeUndefined();
    expect(clients.get(-1)!.view.cardMap.c0).toBeUndefined();

    // 4) 当作:P2 把 c2 当杀 → 原牌 c2 成为 orphan(对所有人可见),影子卡只对 P2 可见
    await applyAtom(state, {
      type: '当作',
      player: 2,
      cardIds: ['c2'],
      shadowId: 'c2#武圣',
      outputName: '杀',
    });
    check('当作');
    for (const v of [-1, 0, 1]) {
      expect(clients.get(v)!.view.cardMap.c2, `viewer=${v} 应看到 orphan 原牌 c2`).toBeDefined();
      expect(clients.get(v)!.view.cardMap['c2#武圣']).toBeUndefined();
    }
    expect(clients.get(2)!.view.cardMap.c2).toBeDefined();
    expect(clients.get(2)!.view.cardMap['c2#武圣']?.name).toBe('杀');

    // 5) 弃置影子卡:影子条目删除(仅持有者收到 removed);原牌 c2 进弃牌堆(公共)
    await applyAtom(state, {
      type: '移动牌',
      cardId: 'c2#武圣',
      from: { zone: '手牌', player: 2 },
      to: { zone: '弃牌堆' },
    });
    check('弃置影子');
    for (const v of viewers) {
      expect(clients.get(v)!.view.cardMap['c2#武圣'], `viewer=${v}`).toBeUndefined();
    }
    expect(clients.get(2)!.view.players[2].hand?.map((c) => c.id)).toEqual(['c0']);

    // 6) 原地改牌:P1 手牌 d3 花色变化(红颜类效果)→ 只有 P1 收到 upsert
    mutateCard(state, 'd3', (card) => {
      card.suit = '♥';
      card.color = '红';
    });
    notifyStateChange(state);
    check('原地改牌');
    expect(clients.get(1)!.view.cardMap.d3.suit).toBe('♥');
    expect(clients.get(0)!.view.cardMap.d3).toBeUndefined();
    const stateAfter = buildView(state, 1);
    expect(stateAfter.cardMap.d3.suit).toBe('♥');
  });

  it('亮出的牌(帧 params.revealedIds):被选入手牌后帧存活期间对所有人可见,帧弹出后对他人隐藏', async () => {
    const state = makeState({
      players: [
        makePlayer({ index: 0, name: 'P0', hand: ['c0'] }),
        makePlayer({ index: 1, name: 'P1', hand: ['c1'] }),
        makePlayer({ index: 2, name: 'P2', hand: [] }),
      ],
      cardMap: {
        c0: makeCard('c0', '杀', '♠', '7'),
        c1: makeCard('c1', '闪', '♥', '3'),
        w1: makeCard('w1', '桃', '♦', '5'),
        w2: makeCard('w2', '闪', '♣', '9'),
      },
      discardPile: ['w1', 'w2'],
      phase: '出牌',
    });
    const viewers = [-1, 0, 1, 2];
    const clients = new Map(viewers.map((v) => [v, createWireClient(state, v)]));
    ensureCardMapSyncBaseline(state);
    const check = (step: string) => {
      for (const v of viewers) {
        const client = clients.get(v)!;
        client.drain();
        const diffs = diffViewConsistency(client.view, state, v);
        expect(diffs, `${step}: viewer=${v} 漂移:\n${diffs.join('\n')}`).toEqual([]);
      }
    };

    // 五谷丰登结算帧入栈,亮出的候选写进帧 params.revealedIds
    await applyAtom(state, {
      type: '结算帧入栈',
      skillId: '五谷丰登',
      from: 0,
      params: { cardId: 'wg', targets: [1], resolvedTargets: [1], skippedTargets: [], revealedIds: ['w1', 'w2'] },
    });
    check('帧入栈');
    for (const v of viewers) expect(isCardVisibleTo(state, 'w1', v), `viewer=${v}`).toBe(true);

    // P1 选走 w1:w1 进入 P1 手牌,但仍在亮出的牌集合里 → 所有视角都保持可见(无 removed)
    await applyAtom(state, {
      type: '移动牌',
      cardId: 'w1',
      from: { zone: '弃牌堆' },
      to: { zone: '手牌', player: 1 },
    });
    check('选走亮出的牌');
    for (const v of viewers) {
      expect(isCardVisibleTo(state, 'w1', v), `viewer=${v}`).toBe(true);
      expect(clients.get(v)!.view.cardMap.w1?.name, `viewer=${v}`).toBe('桃');
    }

    // 结算结束帧弹出:w1 回到「在他人手牌里」的普通规则 → P0/P2/旁观收到 removed,P1 保持
    await applyAtom(state, { type: '结算帧出栈' });
    check('帧弹出');
    expect(isCardVisibleTo(state, 'w1', 0)).toBe(false);
    expect(isCardVisibleTo(state, 'w1', 1)).toBe(true);
    expect(clients.get(1)!.view.cardMap.w1?.name).toBe('桃');
    for (const v of [-1, 0, 2]) expect(clients.get(v)!.view.cardMap.w1, `viewer=${v}`).toBeUndefined();
  });
});

describe('录像 v2:cardMap 公共交集 + 座次私有条目', () => {
  function setup(): { state: GameState; file: ReplayFile; initial: GameView[] } {
    const state = makeState({
      players: [
        makePlayer({ index: 0, name: 'P0', hand: ['c0'], character: '刘备' }),
        makePlayer({ index: 1, name: 'P1', hand: ['c1'], character: '曹操' }),
      ],
      cardMap: {
        c0: makeCard('c0', '杀', '♠', '7'),
        c1: makeCard('c1', '闪', '♥', '3'),
        d1: makeCard('d1', '杀', '♣', '8'),
        d2: makeCard('d2', '闪', '♦', '9'),
      },
      deck: ['d1', 'd2'],
      phase: '出牌',
    });
    const recorder = new ReplayRecorder();
    const initial = [0, 1].map((v) => buildView(state, v));
    for (const v of [0, 1]) {
      recorder.record(v, JSON.parse(JSON.stringify(initial[v])) as GameView, []);
    }
    const file = recorder.finalize({
      createdAt: 1000,
      playerCount: 2,
      characters: ['刘备', '曹操'],
    });
    return { state, file, initial };
  }

  it('baseline.cardMap 是各座次交集(不含任何手牌),delta.cardMap 是座次私有条目,回放合并还原', () => {
    const { state, file, initial } = setup();
    expect(keysOf(file.baseline.cardMap)).toEqual(['d1', 'd2']);
    expect(file.seats[0].cardMap).toBeDefined();
    expect(keysOf(file.seats[0].cardMap!)).toEqual(['c0']);
    expect(keysOf(file.seats[1].cardMap!)).toEqual(['c1']);

    for (const v of [0, 1]) {
      const view = getViewAt(file, v, 0);
      expect(view).not.toBeNull();
      expect(view!.cardMap).toEqual(initial[v].cardMap);
      expect(JSON.parse(JSON.stringify(view!.cardMap))).toEqual(
        JSON.parse(JSON.stringify(initial[v].cardMap)),
      );
      expect(view!.players[v].hand).toEqual(
        JSON.parse(JSON.stringify(initial[v].players[v].hand)),
      );
      // cardMap 合并结果是新对象,不别名录像文件
      expect(view!.cardMap).not.toBe(file.baseline.cardMap);
      expect(view!.cardMap).not.toBe(file.seats[v].cardMap);
      expect(state.cardMap).toHaveProperty('c0');
    }
  });

  it('旧格式录像(无 SeatDelta.cardMap)仍可回放:直接用 baseline.cardMap 全量表', () => {
    const { state, file } = setup();
    const legacyBaseline = { ...file.baseline, cardMap: { ...state.cardMap } };
    const legacySeats: Record<number, SeatDelta> = {};
    for (const [key, seat] of Object.entries(file.seats)) {
      const { cardMap: _privateCardMap, ...rest } = seat;
      legacySeats[Number(key)] = rest;
    }
    const legacyFile: ReplayFile = { ...file, baseline: legacyBaseline, seats: legacySeats };

    const view0 = getViewAt(legacyFile, 0, 0);
    expect(view0).not.toBeNull();
    expect(view0!.cardMap).toEqual(legacyBaseline.cardMap);
    expect(view0!.players[0].hand?.map((c) => c.id)).toEqual(['c0']);
  });

  it('旁观合成视角剥离座次私有 cardMap,只看公共交集', () => {
    const { file } = setup();
    const spectatorFile = filterReplayForViewer(file, null);
    const spectator = spectatorFile.seats[-1];
    expect(spectator).toBeDefined();
    expect(spectator.cardMap).toBeUndefined();
    const view = getViewAt(spectatorFile, -1, 0);
    expect(view).not.toBeNull();
    expect(keysOf(view!.cardMap)).toEqual(['d1', 'd2']);
  });
});

describe('隐藏手牌 id 泄漏不变量', () => {
  it('他人当前手牌 id 不出现在任何视角的 cardMap/视图 JSON;事件流不暴露从未公开的手牌 id', async () => {
    const state = makeState({
      players: [
        makePlayer({ index: 0, name: 'P0', hand: ['hb-alpha'] }),
        makePlayer({ index: 1, name: 'P1', hand: ['hb-beta'] }),
        makePlayer({ index: 2, name: 'P2', hand: ['hb-gamma'] }),
      ],
      cardMap: {
        'hb-alpha': makeCard('hb-alpha', '杀', '♠', '7'),
        'hb-beta': makeCard('hb-beta', '闪', '♥', '3'),
        'hb-gamma': makeCard('hb-gamma', '桃', '♦', '5'),
        'pub-deck-1': makeCard('pub-deck-1', '杀', '♣', '8'),
        'pub-deck-2': makeCard('pub-deck-2', '闪', '♠', '9'),
      },
      deck: ['pub-deck-1', 'pub-deck-2'],
      phase: '出牌',
    });
    const seq0 = state.seq;

    /** 该 viewer 的视图 JSON 不得出现任何其他玩家当前手牌 id。 */
    const expectNoOtherHandIds = (v: number, label: string) => {
      const viewJson = JSON.stringify(buildView(state, v));
      for (const p of state.players) {
        if (p.index === v) continue;
        for (const id of p.hand) {
          expect(viewJson, `${label}: viewer=${v} 视图泄漏他人手牌 ${id}`).not.toContain(id);
        }
      }
    };

    // 初始视图:每个 viewer 的 JSON(含 cardMap 键/牌面)不含其他玩家的手牌 id;旁观不含任何手牌 id
    for (const v of [0, 1, 2]) {
      const view = buildView(state, v);
      const json = JSON.stringify(view);
      for (const id of ['hb-alpha', 'hb-beta', 'hb-gamma']) {
        if (state.players[v].hand.includes(id)) {
          expect(json).toContain(id);
        } else {
          expect(json, `viewer=${v} 初始视图含他人手牌 ${id}`).not.toContain(id);
        }
      }
    }
    const spectatorJson = JSON.stringify(buildView(state, -1));
    for (const id of ['hb-alpha', 'hb-beta', 'hb-gamma']) {
      expect(spectatorJson).not.toContain(id);
    }

    // 摸牌:牌堆顶 pub-deck-2 进 P1 手牌。viewer 0/2/旁观收到 removed(牌 id 此前在牌堆
    // 公开),但三张初始手牌 id(从无事件提及)不得出现在任何事件流里;摸牌后 pub-deck-2
    // 在 P1 手牌里 → 对其他视角的视图也不可见。
    await applyAtom(state, { type: '摸牌', player: 1, count: 1 });
    for (const v of [0, 1, 2, -1]) {
      const eventsJson = JSON.stringify(eventsForViewer(state, v, seq0));
      for (const id of ['hb-alpha', 'hb-beta', 'hb-gamma']) {
        expect(eventsJson, `viewer=${v} 摸牌事件泄漏 ${id}`).not.toContain(id);
      }
      expectNoOtherHandIds(v, '摸牌');
    }
    // P1 自己的 view 有刚摸的牌;其他视角没有
    expect(JSON.stringify(buildView(state, 1))).toContain('pub-deck-2');
    expect(JSON.stringify(buildView(state, 0))).not.toContain('pub-deck-2');
    expect(JSON.stringify(buildView(state, -1))).not.toContain('pub-deck-2');

    // 手牌转移:P1 把 hb-beta 给 P0。此后 hb-beta 在 P0 手牌里 → 对 P2/旁观仍完全不可见,
    // 它们收到的事件流(移动牌 othersView 不带 cardId;viewSync 无变化)也不含 hb-beta。
    const seqBeforeMove = state.seq;
    await applyAtom(state, {
      type: '移动牌',
      cardId: 'hb-beta',
      from: { zone: '手牌', player: 1 },
      to: { zone: '手牌', player: 0 },
    });
    for (const v of [0, 1, 2, -1]) {
      expectNoOtherHandIds(v, '移动牌后');
      const eventsJson = JSON.stringify(eventsForViewer(state, v, seqBeforeMove));
      if (v === 0) {
        // 接收方:新拿到 hb-beta,视图与事件(ownerView 带卡)合法可见
        expect(JSON.stringify(buildView(state, 0))).toContain('hb-beta');
        expect(eventsJson).toContain('hb-beta');
      } else if (v === 1) {
        // 给予方:牌已离手且进入他人手牌 → 视图不再含它;事件(ownerView)合法携带
        expect(JSON.stringify(buildView(state, 1))).not.toContain('hb-beta');
        expect(eventsJson).toContain('hb-beta');
      } else {
        // 非持有者/非给予者:视图与事件流均不得出现 hb-beta
        expect(JSON.stringify(buildView(state, v)), `viewer=${v}`).not.toContain('hb-beta');
        expect(eventsJson, `viewer=${v} 移动牌事件泄漏 hb-beta`).not.toContain('hb-beta');
      }
    }
    // hb-alpha 一直在 P0 手牌里:对 P1/P2/旁观从不可见
    for (const v of [1, 2, -1]) {
      expect(JSON.stringify(buildView(state, v))).not.toContain('hb-alpha');
    }
  });
});

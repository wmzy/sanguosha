// tests/engine/cardmap-visibility.test.ts — per-viewer cardMap 可见性过滤验收。
//
// 规则(保守):一张牌对 viewer 不可见 ⟺ 它在**其他玩家**的手牌里,或处于**暗置**状态
// (core/face-down.ts 的生效记录:扣牌 / 拼点扣置 / 移出至暂存区)且 viewer 不在登记的
// 可见座次里。其余区域(自己手牌、装备/判定区、未暗置的处理区/牌堆/弃牌堆、orphan/暂存/
// 虚拟条目)都可见;viewer=-1 隐藏所有手牌与未登记旁观的暗置牌;
// buildView(state, viewer, debug=true) 返回全量副本。处理区投影(zones.processing 与
// 结算帧 cards)按同一暗置规则过滤 cardId。
//
// 覆盖:
//   1. buildView / visibleCardMap / isCardVisibleTo 的可见性矩阵(含不别名、debug 全量)。
//   2. cardMapSync 的 per-viewer 增量:摸牌/移动牌(手牌→手牌)/给予/当作/弃置影子/原地改牌,
//      每一步 wire 副本与 buildView 收敛(diffViewConsistency 为空)且可见性符合规则。
//   3. 录像 v2:baseline.cardMap = 各座次交集,SeatDelta.cardMap = 座次私有条目;
//      旧格式(无 delta.cardMap)仍可回放;旁观合成视角剥离私有 cardMap。
//   4. 泄漏不变量:他人当前手牌 id 不出现在该 viewer 视图(含 cardMap 键/牌面)与事件流里。
//   5. 暗置牌:扣牌(质疑窗口→展示亮出)、拼点扣置(→拼点亮出)、移出至暂存区(→归还暂存牌)
//      的可见性、增量收敛、事件流隐藏、旧记录失效与录像按视角重建。
import { describe, expect, it } from 'vitest';
import '../../src/engine/atoms';
import { applyAtom } from '../../src/engine/core/apply';
import { mutateCard } from '../../src/engine/core/card-map';
import { setFaceDown } from '../../src/engine/core/face-down';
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
import { SkillTestHarness, makeCard, makePlayer, makeState } from '../engine-harness';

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

describe('暗置牌(面朝下):扣牌 / 拼点扣置 / 移出至暂存区', () => {
  /** 模拟 wire 客户端(initialView JSON 往返 + eventsForViewer → viewReducer 增量),
   *  每步断言增量视图与 buildView 收敛(含 cardMap 键集)。 */
  function setupClients(state: GameState, viewers: number[]) {
    const clients = new Map(viewers.map((v) => [v, createWireClient(state, v)] as const));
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
    return { clients, check };
  }

  /** 该 viewer 的视图 JSON(含 cardMap 键/牌面、处理区、帧牌区、帧参数、pending)不得出现 id。 */
  function expectNoId(state: GameState, viewer: number, id: string, label: string): void {
    expect(
      JSON.stringify(buildView(state, viewer)),
      `${label}: viewer=${viewer} 视图 JSON 泄漏暗置牌 ${id}`,
    ).not.toContain(id);
  }

  it('扣牌:扣置期间只有扣牌者可见;展示亮出后全员可见;每步增量视图与 buildView 收敛', async () => {
    const state = makeState({
      players: [
        makePlayer({ index: 0, name: '于吉', hand: ['g1'] }),
        makePlayer({ index: 1, name: 'P1', hand: ['h1'] }),
        makePlayer({ index: 2, name: 'P2', hand: ['h2'] }),
      ],
      cardMap: {
        g1: makeCard('g1', '杀', '♣', '6'),
        h1: makeCard('h1', '闪', '♥', '3'),
        h2: makeCard('h2', '桃', '♦', '5'),
        d1: makeCard('d1', '杀', '♠', '9'),
      },
      deck: ['d1'],
      phase: '出牌',
    });
    const viewers = [-1, 0, 1, 2];
    const { check } = setupClients(state, viewers);

    // 扣牌:手牌 → 弃牌堆(面朝下)。cardId 编码牌面 → 对扣牌者以外任何视角都不得出现。
    await applyAtom(state, { type: '扣牌', player: 0, cardId: 'g1', declaredName: '杀' });
    check('扣牌');
    expect(keysOf(buildView(state, 0).cardMap)).toContain('g1');
    expect(JSON.stringify(buildView(state, 0))).toContain('g1');
    for (const v of [1, 2, -1]) {
      expect(buildView(state, v).cardMap.g1, `viewer=${v}`).toBeUndefined();
      expectNoId(state, v, 'g1', '扣牌后(质疑窗口)');
    }
    expect(isCardVisibleTo(state, 'g1', 0)).toBe(true);
    expect(isCardVisibleTo(state, 'g1', 1)).toBe(false);
    expect(isCardVisibleTo(state, 'g1', -1)).toBe(false);
    expect(isCardVisibleTo(state, 'g1', 99)).toBe(false);
    // debug 全量
    expect(buildView(state, 1, true).cardMap.g1).toBeDefined();

    // 展示(有人质疑翻开)→ 亮出即公开:记录清除 → 全员 cardMap 可见
    await applyAtom(state, { type: '展示', player: 0, cardId: 'g1' });
    check('展示');
    for (const v of viewers) {
      expect(buildView(state, v).cardMap.g1, `viewer=${v}`).toBeDefined();
      expect(isCardVisibleTo(state, 'g1', v)).toBe(true);
    }
    expect(JSON.stringify(eventsForViewer(state, 1, 0))).toContain('g1');
  });

  it('暗置记录在牌离开弃牌堆后失效;重入弃牌堆(弃置)不复活旧暗置', async () => {
    const state = makeState({
      players: [
        makePlayer({ index: 0, name: '于吉', hand: ['g1'] }),
        makePlayer({ index: 1, name: 'P1', hand: [] }),
        makePlayer({ index: 2, name: 'P2', hand: ['h2'] }),
      ],
      cardMap: {
        g1: makeCard('g1', '杀', '♣', '6'),
        h2: makeCard('h2', '桃', '♦', '5'),
      },
      phase: '出牌',
    });
    const viewers = [-1, 0, 1, 2];
    const { check } = setupClients(state, viewers);

    await applyAtom(state, { type: '扣牌', player: 0, cardId: 'g1', declaredName: '杀' });
    check('扣牌');
    expectNoId(state, 2, 'g1', '扣牌后');

    // 牌进入非扣牌者手牌:记录失效(获得此牌的玩家必然看到牌面,按手牌规则)
    // 移动牌 对接收方下发 ownerView(cardId+牌面),增量视图与 buildView 收敛。
    await applyAtom(state, {
      type: '移动牌',
      cardId: 'g1',
      from: { zone: '弃牌堆' },
      to: { zone: '手牌', player: 1 },
    });
    check('入 P1 手牌');
    expect(isCardVisibleTo(state, 'g1', 1)).toBe(true);
    expect(isCardVisibleTo(state, 'g1', 0)).toBe(false);
    expect(isCardVisibleTo(state, 'g1', 2)).toBe(false);
    expect(buildView(state, 1).cardMap.g1).toBeDefined();
    expectNoId(state, 2, 'g1', '入 P1 手牌后');
    expectNoId(state, 0, 'g1', '入 P1 手牌后');

    // P1 弃置该牌(手牌→弃牌堆):面朝上入堆,即使同一张牌曾在弃牌堆扣置过也不复活旧暗置
    await applyAtom(state, {
      type: '移动牌',
      cardId: 'g1',
      from: { zone: '手牌', player: 1 },
      to: { zone: '弃牌堆' },
    });
    check('弃牌堆重入');
    for (const v of viewers) {
      expect(buildView(state, v).cardMap.g1, `viewer=${v}`).toBeDefined();
      expect(isCardVisibleTo(state, 'g1', v)).toBe(true);
    }
  });

  it('暗置牌被 当作 成影子卡后,底牌 orphan 期间仍对其他人隐藏;影子入弃牌堆还原为底牌后面朝上公开', async () => {
    const state = makeState({
      players: [
        makePlayer({ index: 0, name: '于吉', hand: ['g1'] }),
        makePlayer({ index: 1, name: 'P1', hand: ['h1'] }),
        makePlayer({ index: 2, name: 'P2', hand: ['h2'] }),
      ],
      cardMap: {
        g1: makeCard('g1', '杀', '♣', '6'),
        h1: makeCard('h1', '闪', '♥', '3'),
        h2: makeCard('h2', '桃', '♦', '5'),
      },
      phase: '出牌',
    });
    const viewers = [-1, 0, 1, 2];
    const { check } = setupClients(state, viewers);

    await applyAtom(state, { type: '扣牌', player: 0, cardId: 'g1', declaredName: '闪' });
    check('扣牌');
    // 扣牌回手(扣牌者可见)→ 当作 为影子卡(如 蛊惑 dodge 的 闪):底牌 g1 变成 orphan
    await applyAtom(state, {
      type: '移动牌',
      cardId: 'g1',
      from: { zone: '弃牌堆' },
      to: { zone: '手牌', player: 0 },
    });
    check('扣牌回手');
    await applyAtom(state, {
      type: '当作',
      player: 0,
      cardIds: ['g1'],
      shadowId: 'sh1',
      outputName: '闪',
    });
    check('当作影子');
    // 底牌 g1 不在任何牌区(orphan),但暗置记录仍生效:除扣牌者外任何视角都没有它
    for (const v of [1, 2, -1]) {
      expect(buildView(state, v).cardMap.g1, `viewer=${v}`).toBeUndefined();
      expectNoId(state, v, 'g1', '当作影子后');
      expect(isCardVisibleTo(state, 'g1', v)).toBe(false);
    }
    expect(buildView(state, 0).cardMap.g1).toBeDefined();
    expect(isCardVisibleTo(state, 'g1', 0)).toBe(true);

    // 影子打出进处理区(牌面公开的声明牌):底牌仍隐藏
    await applyAtom(state, {
      type: '移动牌',
      cardId: 'sh1',
      from: { zone: '手牌', player: 0 },
      to: { zone: '处理区' },
    });
    check('影子入处理区');
    for (const v of [1, 2, -1]) {
      expect(buildView(state, v).cardMap.g1, `viewer=${v}`).toBeUndefined();
      expectNoId(state, v, 'g1', '影子入处理区后');
    }
    expect(buildView(state, 1).zones!.processing).toEqual(['sh1']);
    // 影子卡本身公开,但其 shadowOf 引用暗置底牌:对看得见底牌的扣牌者保留,
    // 对其他视角下发时剥掉(否则底牌 cardId 经影子卡泄漏)。
    expect(buildView(state, 0).cardMap.sh1.shadowOf).toBe('g1');
    for (const v of [1, 2, -1]) {
      expect(buildView(state, v).cardMap.sh1, `viewer=${v}`).toBeDefined();
      expect(buildView(state, v).cardMap.sh1.shadowOf, `viewer=${v}`).toBeUndefined();
    }

    // 亮出底牌(展示):底牌对所有视角公开,影子卡的投影随之把 shadowOf 补回(候选依赖展开)
    await applyAtom(state, { type: '展示', player: 0, cardId: 'g1' });
    check('展示底牌');
    for (const v of viewers) {
      expect(buildView(state, v).cardMap.g1, `viewer=${v}: 展示后 g1 公开`).toBeDefined();
      expect(buildView(state, v).cardMap.sh1.shadowOf, `viewer=${v}: 影子 shadowOf 恢复`).toBe(
        'g1',
      );
      expect(JSON.stringify(buildView(state, v))).toContain('g1');
    }

    // 影子入弃牌堆:resolveDiscardEntry 还原为底牌 g1 并用 pushToDiscardPile 清除暗置 → 公开
    await applyAtom(state, {
      type: '移动牌',
      cardId: 'sh1',
      from: { zone: '处理区' },
      to: { zone: '弃牌堆' },
    });
    check('影子入弃牌堆');
    for (const v of viewers) {
      expect(buildView(state, v).cardMap.g1, `viewer=${v}`).toBeDefined();
      expect(isCardVisibleTo(state, 'g1', v)).toBe(true);
    }
    expect(state.zones.discardPile).toEqual(['g1']);
  });

  it('公开影子(底牌暗置):处理区 cardId 全员同步但未知情者属性脱敏;移出处理区全员收敛;未展示入弃牌堆后底牌公开', async () => {
    const state = makeState({
      players: [
        makePlayer({ index: 0, name: '于吉', hand: ['gu-secret-base'] }),
        makePlayer({ index: 1, name: 'P1', hand: ['h1'] }),
        makePlayer({ index: 2, name: 'P2', hand: ['h2'] }),
      ],
      cardMap: {
        'gu-secret-base': makeCard('gu-secret-base', '杀', '♣', '6'),
        h1: makeCard('h1', '桃', '♥', '3'),
        h2: makeCard('h2', '闪', '♦', '5'),
      },
      phase: '出牌',
    });
    const viewers = [-1, 0, 1, 2];
    const { check } = setupClients(state, viewers);

    await applyAtom(state, {
      type: '扣牌',
      player: 0,
      cardId: 'gu-secret-base',
      declaredName: '闪',
    });
    check('扣牌');
    await applyAtom(state, {
      type: '移动牌',
      cardId: 'gu-secret-base',
      from: { zone: '弃牌堆' },
      to: { zone: '手牌', player: 0 },
    });
    check('扣牌回手');
    await applyAtom(state, {
      type: '当作',
      player: 0,
      cardIds: ['gu-secret-base'],
      shadowId: 'gu-shadow-1',
      outputName: '闪',
    });
    check('当作影子');

    const seqBeforePlay = state.seq;
    await applyAtom(state, {
      type: '移动牌',
      cardId: 'gu-shadow-1',
      from: { zone: '手牌', player: 0 },
      to: { zone: '处理区' },
    });
    check('公开影子入处理区');

    // 知情者(扣牌者):影子保留继承的花色/点数与 shadowOf 引用
    const ownerShadow = buildView(state, 0).cardMap['gu-shadow-1'];
    expect(ownerShadow.name).toBe('闪');
    expect(ownerShadow.suit).toBe('♣');
    expect(ownerShadow.rank).toBe('6');
    expect(ownerShadow.shadowOf).toBe('gu-secret-base');
    expect(buildView(state, 0).zones!.processing).toEqual(['gu-shadow-1']);

    // 未知情视角:拿到同一个公开影子 id(处理区同步所需),但属性脱敏、无 shadowOf、
    // 任意位置都不出现底牌 cardId。
    for (const v of [-1, 1, 2]) {
      const view = buildView(state, v);
      expect(view.zones!.processing, `viewer=${v} 处理区`).toEqual(['gu-shadow-1']);
      const shadow = view.cardMap['gu-shadow-1'];
      expect(shadow, `viewer=${v} 影子可见`).toBeDefined();
      expect(shadow.name, `viewer=${v}`).toBe('闪');
      expect(shadow.suit, `viewer=${v}`).toBe('');
      expect(shadow.color, `viewer=${v}`).toBe('无色');
      expect(shadow.rank, `viewer=${v}`).toBe('');
      expect(shadow.shadowOf, `viewer=${v}`).toBeUndefined();
      expectNoId(state, v, 'gu-secret-base', '公开影子入处理区');
    }
    // 事件流:未知情视角收到同一影子 cardId 与脱敏牌面,不含底牌 id
    for (const v of [-1, 1, 2]) {
      const raw = JSON.stringify(eventsForViewer(state, v, seqBeforePlay));
      expect(raw, `viewer=${v} 事件泄漏底牌 id`).not.toContain('gu-secret-base');
      expect(raw, `viewer=${v} 事件应含公开影子 id`).toContain('gu-shadow-1');
    }

    // 未展示直接入弃牌堆:影子还原为底牌 g1 并入 pushToDiscardPile 清除暗置记录 →
    // 处理区对全员移除(增量收敛)、底牌公开。
    await applyAtom(state, {
      type: '移动牌',
      cardId: 'gu-shadow-1',
      from: { zone: '处理区' },
      to: { zone: '弃牌堆' },
    });
    check('影子入弃牌堆(未展示)');
    for (const v of viewers) {
      const view = buildView(state, v);
      expect(view.zones!.processing, `viewer=${v}`).toEqual([]);
      expect(view.cardMap['gu-shadow-1'], `viewer=${v}`).toBeUndefined();
      expect(view.cardMap['gu-secret-base'], `viewer=${v}`).toBeDefined();
      expect(isCardVisibleTo(state, 'gu-secret-base', v)).toBe(true);
    }
    expect(state.zones.discardPile).toEqual(['gu-secret-base']);
  });

  it('拼点扣置→拼点亮出:扣置期间仅扣置者看到自己的牌(cardMap/处理区/帧牌区/事件均不泄漏对方);亮出后全员可见并收敛', async () => {
    const state = makeState({
      players: [
        makePlayer({ index: 0, name: 'P0', hand: ['c1'] }),
        makePlayer({ index: 1, name: 'P1', hand: ['c2'] }),
        makePlayer({ index: 2, name: 'P2', hand: ['x1'] }),
      ],
      cardMap: {
        c1: makeCard('c1', '杀', '♠', 'K'),
        c2: makeCard('c2', '闪', '♥', '2'),
        x1: makeCard('x1', '桃', '♦', '5'),
      },
      phase: '出牌',
    });
    const viewers = [-1, 0, 1, 2];
    const { check } = setupClients(state, viewers);

    // 真实拼点在技能帧内进行(帧牌区 cards 同样受暗置规则约束)
    await applyAtom(state, { type: '结算帧入栈', skillId: '拼点测试', from: 0, params: {} });
    check('帧入栈');

    // 决策窗口:拼点扣置 与 拼点亮出 之间可插入 after-hook 询问(界伤逝 confirm)。
    // 扣置期间:发起方只见 c1,目标方只见 c2,其他人两张都不可见。
    const seqBeforeWithhold = state.seq;
    await applyAtom(state, {
      type: '拼点扣置',
      initiator: 0,
      target: 1,
      initiatorCard: 'c1',
      targetCard: 'c2',
    });
    check('拼点扣置');
    const v0 = buildView(state, 0);
    expect(v0.zones!.processing).toEqual(['c1']);
    expect(v0.settlementStack[0].cards).toEqual(['c1']);
    expect(v0.cardMap.c1).toBeDefined();
    expect(v0.cardMap.c2).toBeUndefined();
    expect(v0.players[0].handCount).toBe(0);
    expect(v0.players[1].handCount).toBe(0);
    expectNoId(state, 0, 'c2', '拼点扣置');
    const v1 = buildView(state, 1);
    expect(v1.zones!.processing).toEqual(['c2']);
    expect(v1.settlementStack[0].cards).toEqual(['c2']);
    expect(v1.cardMap.c2).toBeDefined();
    expect(v1.cardMap.c1).toBeUndefined();
    expectNoId(state, 1, 'c1', '拼点扣置');
    for (const v of [2, -1]) {
      const vv = buildView(state, v);
      expect(vv.zones!.processing, `viewer=${v}`).toEqual([]);
      expect(vv.settlementStack[0].cards, `viewer=${v}`).toEqual([]);
      expect(vv.players[0].handCount).toBe(0);
      expect(vv.players[1].handCount).toBe(0);
      expectNoId(state, v, 'c1', '拼点扣置');
      expectNoId(state, v, 'c2', '拼点扣置');
    }
    expect(isCardVisibleTo(state, 'c1', 0)).toBe(true);
    expect(isCardVisibleTo(state, 'c2', 0)).toBe(false);
    expect(isCardVisibleTo(state, 'c1', 2)).toBe(false);
    // 事件流也不带对方 id:非扣置者收到的 拼点扣置 事件没有 cardId/牌面
    const evt2 = JSON.stringify(eventsForViewer(state, 2, seqBeforeWithhold));
    expect(evt2).not.toContain('c1');
    expect(evt2).not.toContain('c2');

    // 亮出 → 记录清除 → 全员卡面公开,两张牌都在处理区/帧牌区(顺序与 buildView 一致)
    await applyAtom(state, {
      type: '拼点亮出',
      initiator: 0,
      target: 1,
      initiatorCard: 'c1',
      targetCard: 'c2',
    });
    check('拼点亮出');
    for (const v of viewers) {
      const vv = buildView(state, v);
      expect(vv.zones!.processing, `viewer=${v}`).toEqual(['c1', 'c2']);
      expect(vv.settlementStack[0].cards, `viewer=${v}`).toEqual(['c1', 'c2']);
      expect(vv.cardMap.c1, `viewer=${v}`).toBeDefined();
      expect(vv.cardMap.c2, `viewer=${v}`).toBeDefined();
      expect(isCardVisibleTo(state, 'c1', v)).toBe(true);
    }

    // 处理区→弃牌堆(拼点收尾)→ 帧出栈:仍公开,收敛
    for (const id of ['c1', 'c2']) {
      await applyAtom(state, {
        type: '移动牌',
        cardId: id,
        from: { zone: '处理区' },
        to: { zone: '弃牌堆' },
      });
    }
    check('入弃牌堆');
    await applyAtom(state, { type: '结算帧出栈' });
    check('帧出栈');
    for (const v of viewers) {
      expect(buildView(state, v).cardMap.c1, `viewer=${v}`).toBeDefined();
      expect(buildView(state, v).cardMap.c2, `viewer=${v}`).toBeDefined();
    }
  });

  it('移出至暂存区(界破军式 source≠target)→ 归还暂存牌:手牌暂存期间只对牌主可见(source 也不可见);装备公开', async () => {
    const state = makeState({
      players: [
        makePlayer({ index: 0, name: '徐盛', hand: ['s1'] }),
        makePlayer({ index: 1, name: 'P1', hand: ['t1', 't2'], equipment: { 武器: 'w1' } }),
        makePlayer({ index: 2, name: 'P2', hand: ['x1'] }),
      ],
      cardMap: {
        s1: makeCard('s1', '杀', '♠', '7'),
        t1: makeCard('t1', '闪', '♥', '3'),
        t2: makeCard('t2', '桃', '♦', '5'),
        x1: makeCard('x1', '杀', '♣', '8'),
        w1: makeCard('w1', '青釭剑', '♠', '6', '装备牌'),
      },
      phase: '出牌',
    });
    const viewers = [-1, 0, 1, 2];
    const { check } = setupClients(state, viewers);

    const seqBeforeStash = state.seq;
    await applyAtom(state, {
      type: '移出至暂存区',
      source: 0,
      target: 1,
      cardIds: ['t1', 'w1'],
      varsKey: '界破军/移出',
    });
    check('移出至暂存区');
    // 牌主 P1:自己的牌仍可见;装备公开
    expect(buildView(state, 1).cardMap.t1).toBeDefined();
    expect(buildView(state, 1).cardMap.w1).toBeDefined();
    // source(徐盛)与其他人/旁观:暂存的手牌 t1 不可见(cardId 编码牌面),装备 w1 公开
    for (const v of [0, 2, -1]) {
      const vv = buildView(state, v);
      expect(vv.cardMap.t1, `viewer=${v}`).toBeUndefined();
      expect(vv.cardMap.w1, `viewer=${v}`).toBeDefined();
      expectNoId(state, v, 't1', '移出至暂存区');
    }
    expect(isCardVisibleTo(state, 't1', 0)).toBe(false);
    expect(isCardVisibleTo(state, 't1', 1)).toBe(true);
    expect(isCardVisibleTo(state, 'w1', 0)).toBe(true);
    // 事件流:source 收到的 移出至暂存区 不带手牌 cardId
    const evt0 = JSON.stringify(eventsForViewer(state, 0, seqBeforeStash));
    expect(evt0).not.toContain('t1');

    // 归还:暂存的全部牌(含装备)回到 P1 手牌 → 只对 P1 可见(他人按手牌规则隐藏),记录清除
    await applyAtom(state, { type: '归还暂存牌', player: 1, varsKey: '界破军/移出' });
    check('归还暂存牌');
    expect(
      (buildView(state, 1).players[1].hand ?? []).map((c) => c.id).sort(),
    ).toEqual(['t1', 't2', 'w1']);
    for (const v of [0, 2, -1]) {
      expect(buildView(state, v).cardMap.t1, `viewer=${v}`).toBeUndefined();
      expectNoId(state, v, 't1', '归还后');
    }
    expect(isCardVisibleTo(state, 't1', 1)).toBe(true);
    expect(isCardVisibleTo(state, 't1', 0)).toBe(false);
  });

  it('录像按视角重建一致:扣牌后 baseline(各座次交集)不含暗置牌,座次私有 delta 只含自己的扣牌', () => {
    const state = makeState({
      players: [
        makePlayer({ index: 0, name: '于吉', hand: [] }),
        makePlayer({ index: 1, name: 'P1', hand: ['h1'] }),
      ],
      cardMap: {
        g1: makeCard('g1', '杀', '♣', '6'),
        h1: makeCard('h1', '闪', '♥', '3'),
        d1: makeCard('d1', '杀', '♠', '9'),
      },
      discardPile: ['g1'],
      deck: ['d1'],
      phase: '出牌',
    });
    // 直接登记(等效 扣牌 apply 的登记步骤):g1 在弃牌堆,只对扣牌者 0 可见
    setFaceDown(state, 'g1', [0], { zone: '弃牌堆' });

    const initial = [0, 1].map((v) => JSON.parse(JSON.stringify(buildView(state, v))) as GameView);
    const recorder = new ReplayRecorder();
    recorder.record(0, initial[0], []);
    recorder.record(1, initial[1], []);
    const file = recorder.finalize({ createdAt: 1000, playerCount: 2, characters: ['于吉', 'P1'] });

    // 交集(公共 baseline)不含暗置牌;座次私有 delta 只含各自可见的他人手牌/暗置牌
    expect(keysOf(file.baseline.cardMap)).not.toContain('g1');
    expect(keysOf(file.baseline.cardMap)).toEqual(['d1']);
    expect(keysOf(file.seats[0].cardMap ?? {})).toEqual(['g1']);
    expect(keysOf(file.seats[1].cardMap ?? {})).toEqual(['h1']);
    for (const v of [0, 1]) {
      const view = getViewAt(file, v, 0);
      expect(view, `viewer=${v}`).not.toBeNull();
      expect(keysOf(view!.cardMap)).toEqual(keysOf(buildView(state, v).cardMap));
    }
    const spectatorFile = filterReplayForViewer(file, null);
    const spectator = getViewAt(spectatorFile, -1, 0);
    expect(spectator).not.toBeNull();
    expect(keysOf(spectator!.cardMap)).not.toContain('g1');
    expect(JSON.stringify(spectator)).not.toContain('g1');
  });
});

describe('蛊惑 / 界蛊惑 端到端信息分级', () => {
  it('蛊惑:质疑窗口与虚拟杀结算中,不知情视角视图/增量/事件均不含扣牌 id;虚拟杀属性脱敏、知情者原样', async () => {
    const harness = new SkillTestHarness();
    const secret = makeCard('gu-end-secret', '闪', '♥', '2');
    const p1Dodge = makeCard('gu-p1-dodge', '闪', '♣', '9');
    const state = makeState({
      players: [
        makePlayer({
          index: 0,
          name: '于吉',
          character: '于吉',
          skills: ['蛊惑'],
          hand: [secret.id],
          health: 3,
          maxHealth: 3,
        }),
        makePlayer({
          index: 1,
          name: 'P1',
          character: '反',
          skills: ['闪'],
          hand: [p1Dodge.id],
        }),
        makePlayer({ index: 2, name: 'P2', character: '反', skills: ['闪'] }),
      ],
      cardMap: { [secret.id]: secret, [p1Dodge.id]: p1Dodge },
      currentPlayerIndex: 0,
      phase: '出牌',
      deck: [],
      discardPile: [],
      processing: [],
    });
    await harness.setup(state);
    const YJ = harness.player('于吉');
    const P1 = harness.player('P1');
    const P2 = harness.player('P2');
    const seqStart = state.seq;

    const leakScan = (stage: string) => {
      for (const v of [1, 2, -1]) {
        expect(
          JSON.stringify(buildView(state, v)),
          `${stage}: viewer=${v} buildView 泄漏扣牌`,
        ).not.toContain(secret.id);
      }
      for (const player of [P1, P2]) {
        expect(
          JSON.stringify(player.processedView),
          `${stage}: 增量视图泄漏扣牌`,
        ).not.toContain(secret.id);
      }
    };
    const expectNoSecretInEvents = (viewer: number, stage: string) => {
      expect(
        JSON.stringify(eventsForViewer(state, viewer, seqStart)),
        `${stage}: viewer=${viewer} 事件流泄漏扣牌`,
      ).not.toContain(secret.id);
    };

    // 扣牌质疑窗口:扣牌者可见,其他人/增量/事件不可见
    await YJ.triggerAction('蛊惑', 'use:杀', { cardId: secret.id, target: 1 });
    leakScan('质疑窗口');
    for (const v of [1, 2, -1]) expectNoSecretInEvents(v, '质疑窗口');
    expect(JSON.stringify(buildView(state, 0))).toContain(secret.id);

    // P2 不质疑,P1 不质疑 → 杀生效(虚拟杀结算中,停在询问 P1 闪)
    await P2.pass();
    leakScan('问 P1 质疑');
    await P1.pass();
    await harness.waitForStable();

    const virtualId = Object.keys(state.cardMap).find((id) => id.startsWith('蛊惑:杀:0:1:'));
    expect(virtualId).toBeDefined();
    expect(virtualId!).not.toContain(secret.id);
    leakScan('虚拟杀结算中');
    for (const v of [1, 2, -1]) expectNoSecretInEvents(v, '虚拟杀结算中');

    // 不知情视角:虚拟杀名称/类型公开,但继承自暗置扣牌的花色/点数/颜色脱敏
    for (const v of [1, 2, -1]) {
      const slash = buildView(state, v).cardMap[virtualId!];
      expect(slash, `viewer=${v}`).toBeDefined();
      expect(slash.name, `viewer=${v}`).toBe('杀');
      expect(slash.suit, `viewer=${v}`).toBe('');
      expect(slash.color, `viewer=${v}`).toBe('无色');
      expect(slash.rank, `viewer=${v}`).toBe('');
    }
    // 知情者(扣牌者)看到真实继承属性
    const ownerSlash = buildView(state, 0).cardMap[virtualId!];
    expect(ownerSlash.suit).toBe('♥');
    expect(ownerSlash.color).toBe('红');
    expect(ownerSlash.rank).toBe('2');
    // 增量视图同步脱敏(harness 自动做 buildView/processedView 全量收敛对比)
    expect(P1.processedView.cardMap[virtualId!].suit).toBe('');
    expect(P2.processedView.cardMap[virtualId!].suit).toBe('');

    // P1 不闪 → 虚拟杀结算完毕;扣牌仍在弃牌堆暗置,对其他人仍完全不可见
    await P1.pass();
    await harness.waitForStable();
    expect(harness.state.players[1].health).toBe(3);
    leakScan('结算后');
    expect(buildView(state, 0).cardMap[secret.id]).toBeDefined();
    expect(buildView(state, 1).cardMap[secret.id]).toBeUndefined();
  });

  it('蛊惑:质疑假牌 → 展示事件全员可见,牌归质疑者手牌后仅其可见;增量收敛', async () => {
    const harness = new SkillTestHarness();
    const fake = makeCard('gu-fake-reveal', '闪', '♥', '2');
    const state = makeState({
      players: [
        makePlayer({
          index: 0,
          name: '于吉',
          character: '于吉',
          skills: ['蛊惑'],
          hand: [fake.id],
          health: 3,
          maxHealth: 3,
        }),
        makePlayer({ index: 1, name: 'P1', character: '反', skills: ['闪'] }),
        makePlayer({ index: 2, name: 'P2', character: '反', skills: ['闪'] }),
      ],
      cardMap: { [fake.id]: fake },
      currentPlayerIndex: 0,
      phase: '出牌',
      deck: [],
      discardPile: [],
      processing: [],
    });
    await harness.setup(state);
    const YJ = harness.player('于吉');
    const P1 = harness.player('P1');
    const P2 = harness.player('P2');
    const seqStart = state.seq;

    await YJ.triggerAction('蛊惑', 'use:杀', { cardId: fake.id, target: 2 });
    // 质疑窗口:非知情视角无扣牌 id
    for (const v of [1, 2, -1]) {
      expect(JSON.stringify(buildView(state, v))).not.toContain(fake.id);
    }
    expect(JSON.stringify(P1.processedView)).not.toContain(fake.id);
    expect(JSON.stringify(P2.processedView)).not.toContain(fake.id);

    // P2 质疑假牌 → 展示公开 → 牌归 P2 手牌
    await P2.respond('蛊惑', {});
    await harness.waitForStable();

    // 展示事件对全员公开(含旁观)
    for (const v of [0, 1, 2, -1]) {
      const revealEvents = eventsForViewer(state, v, seqStart)
        .map((e) => e.view)
        .filter((ev): ev is ViewEvent => ev?.type === '展示' && ev.cardId === fake.id);
      expect(revealEvents.length, `viewer=${v} 应收到展示事件`).toBeGreaterThan(0);
    }
    // 归属:只有质疑者 P2 手牌里持有该牌;于吉与 P1 视图不再含它
    const v2 = buildView(state, 2);
    expect((v2.players[2].hand ?? []).map((c) => c.id)).toContain(fake.id);
    expect(v2.cardMap[fake.id]).toBeDefined();
    for (const v of [0, 1, -1]) {
      expect(JSON.stringify(buildView(state, v)), `viewer=${v}`).not.toContain(fake.id);
    }
    expect(JSON.stringify(YJ.processedView)).not.toContain(fake.id);
    expect(JSON.stringify(P1.processedView)).not.toContain(fake.id);
  });

  it('界蛊惑 dodge:质疑窗口不泄漏;无人质疑后影子的 cardId 不内嵌底牌且属性脱敏;结算收敛', async () => {
    const harness = new SkillTestHarness();
    const atk = makeCard('jie-gu-atk', '杀', '♠', '7');
    const fake = makeCard('jie-gu-fake', '杀', '♠', '8');
    const state = makeState({
      players: [
        makePlayer({
          index: 0,
          name: '界于吉',
          character: '界于吉',
          skills: ['界蛊惑', '闪'],
          hand: [fake.id],
          health: 3,
          maxHealth: 3,
        }),
        makePlayer({
          index: 1,
          name: 'P0',
          character: '反',
          skills: ['杀'],
          hand: [atk.id],
        }),
      ],
      cardMap: { [atk.id]: atk, [fake.id]: fake },
      currentPlayerIndex: 1,
      phase: '出牌',
      deck: [],
      discardPile: [],
      processing: [],
    });
    await harness.setup(state);
    const YJ = harness.player('界于吉');
    const P0 = harness.player('P0');
    const seqStart = state.seq;

    await P0.useCardAndTarget('杀', atk.id, [0]);
    await harness.waitForStable();
    await YJ.triggerAction('界蛊惑', 'dodge', { cardId: fake.id });

    // 质疑窗口:攻击者/旁观视图、增量、事件均不暴露扣牌 id;扣牌者本人可见
    for (const v of [1, -1]) {
      expect(JSON.stringify(buildView(state, v))).not.toContain(fake.id);
    }
    expect(JSON.stringify(P0.processedView)).not.toContain(fake.id);
    expect(JSON.stringify(eventsForViewer(state, 1, seqStart))).not.toContain(fake.id);
    expect(JSON.stringify(eventsForViewer(state, -1, seqStart))).not.toContain(fake.id);
    expect(JSON.stringify(buildView(state, 0))).toContain(fake.id);

    await P0.pass();
    await harness.waitForStable();

    // 无人质疑 → 假牌当闪生效,界于吉不掉血
    expect(harness.state.players[0].health).toBe(3);
    // 公开影子打出事件:cardId 不内嵌底牌 id,未知情者收到脱敏牌面
    const playEvents = eventsForViewer(state, 1, seqStart)
      .map((e) => e.view)
      .filter(
        (ev): ev is ViewEvent =>
          ev?.type === '打出' &&
          typeof ev.cardId === 'string' &&
          ev.cardId.startsWith('界蛊惑:闪:0:'),
      );
    expect(playEvents.length).toBeGreaterThan(0);
    expect(String(playEvents[0].cardId)).not.toContain(fake.id);
    expect(playEvents[0].card).toEqual({ name: '闪', suit: '', rank: '' });
    // 处理区清空且增量与全量收敛(harness 自动对比);按既定口径影子还原入弃牌堆后底牌公开
    expect(buildView(state, 1).zones!.processing).toEqual([]);
    expect(buildView(state, 1).cardMap[fake.id]).toBeDefined();
    expect(P0.processedView.cardMap[fake.id]).toBeDefined();
  });
});

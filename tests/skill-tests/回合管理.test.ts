// tests/skill-tests/回合管理.test.ts
// 回合管理(系统级)技能测试:
//   end action:出牌/弃牌阶段,玩家主动结束回合
//     1) 阶段结束(出牌)→ 阶段结束(弃牌)
//     2) 清过期标记
//     3) 回合结束(其他玩家实例的 回合结束 after hook 接手 → 启动下家回合)
//     4) 下一玩家(currentPlayerIndex 推进)
//
// 验证:
//   1. 正面:end → 出牌 → 弃牌 → 下家回合(出牌阶段,摸了 2 张)
//   2. 正面:手牌超上限 → 弃牌阶段产生 pending,玩家选牌弃
//   3. 正面:手牌未超限 → 跳过弃牌,直接下家
//   4. 负面:非自己回合 end → 拒绝
//   5. 负面:pending 期间 end → 拒绝(防死锁)
//   6. 负面:摸牌/判定/准备阶段 end → 拒绝
//   7. 负面:不是出牌/弃牌阶段(例如回合结束)end → 拒绝
import { describe, it, expect, beforeEach } from 'vitest';
import {
  SkillTestHarness,
  makeCard,
  playerMakerStrict,
  type MakePlayerOpts,
  makeState,
} from '../engine-harness';
import '../../src/engine/atoms';
import type { Atom, Card, GameState } from '../../src/engine/types';
import { findActionEntry } from '../../src/engine/core/skill';
import { isHookSuppressed } from '../../src/engine/core/skill-suppression';
import { registerSystemRespondActions } from '../../src/engine/skills/系统规则';

const makePlayerBase = playerMakerStrict({ character: '主公' });
const makePlayer = (opts: MakePlayerOpts) => makePlayerBase({ skills: ['回合管理'], ...opts });

describe('回合管理', () => {
  let harness: SkillTestHarness;

  beforeEach(() => {
    harness = new SkillTestHarness();
  });

  // ─── 正面:end ─────────────────────────────

  it('end:出牌阶段 end → 进入弃牌 → 推进到下家(下家出牌阶段 + 摸 2 张)', async () => {
    // 准备:构建 deck 让下家能摸牌
    const _deck: string[] = [];
    for (let i = 0; i < 10; i++) {
      const _id = `d${i}`;
      // 直接构造 cardMap
    }
    // P0 当前出牌阶段,P0 1 张手牌(不超限)
    const state: GameState = makeState({
      players: [
        makePlayer({ index: 0, name: 'P1', hand: ['c1'] }),
        makePlayer({ index: 1, name: 'P2', hand: [] }),
      ],
      cardMap: { c1: makeCard('c1', '杀', '♠', 'A') },
      currentPlayerIndex: 0,
      phase: '出牌',
    });
    // 给 deck 一些牌让 P2 摸牌
    const deckCards: Card[] = [];
    for (let i = 0; i < 20; i++) {
      const id = `d${i}`;
      deckCards.push({
        id,
        name: '杀',
        suit: '♠',
        color: '黑',
        rank: String(i + 1),
        type: '基本牌',
      });
      state.cardMap[id] = deckCards[i];
      state.zones.deck.push(id);
    }
    await harness.setup(state);
    const P1 = harness.player('P1');

    expect(harness.state.currentPlayerIndex).toBe(0);
    expect(harness.state.phase).toBe('出牌');

    // P0 结束回合
    await P1.triggerAction('回合管理', 'end', {});

    // 推进到下家(P2)出牌阶段
    expect(harness.state.currentPlayerIndex).toBe(1);
    expect(harness.state.phase).toBe('出牌');
    // P2 摸了 2 张
    expect(harness.state.players[1].hand.length).toBe(2);
    // view 级断言
    P1.processEvents();
    P1.expectView((v) => {
      expect(v.phase).toBe('出牌');
    });
  });

  it('end:被「非锁定技失效」压制的回合角色仍能结束回合(出牌机制类技能不受压制)', async () => {
    // 回归:界铁骑的压制曾对 回合管理 的阶段推进钩子同样生效——被压制的回合角色无论发多少次
    // end 都停在出牌阶段(多种子契约测试实测:同一座次连续派发 回合管理:end 31 次回合不推进)。
    const state: GameState = makeState({
      players: [
        makePlayer({ index: 0, name: 'P1', hand: ['c1'], tags: ['界铁骑/非锁定技失效'] }),
        makePlayer({ index: 1, name: 'P2', hand: [], skills: ['回合管理', '界铁骑'] }),
      ],
      cardMap: { c1: makeCard('c1', '杀', '♠', 'A') },
      currentPlayerIndex: 0,
      phase: '出牌',
    });
    for (let i = 0; i < 20; i++) {
      const id = `d${i}`;
      state.cardMap[id] = { ...makeCard(id, '杀', '♠', 'A') };
      state.zones.deck.push(id);
    }
    await harness.setup(state);

    // 压制范围只覆盖武将技:非锁定的武将技 hook 被压制,出牌机制类技能(回合管理)不受影响。
    expect(isHookSuppressed(harness.state, 0, '强袭')).toBe(true);
    expect(isHookSuppressed(harness.state, 0, '回合管理')).toBe(false);
    expect(isHookSuppressed(harness.state, 0, '使用牌')).toBe(false);

    await harness.player('P1').triggerAction('回合管理', 'end', {});
    expect(harness.state.currentPlayerIndex).toBe(1);
    expect(harness.state.phase).toBe('出牌');
  });

  it('弃牌阶段:手牌超上限 → 弃牌 pending 出现,弃完后推进下家', async () => {
    // 准备:HP=2,手牌 5 张 > 手牌上限(=体力 2)→ 超限 3 张
    const state: GameState = makeState({
      players: [
        makePlayer({
          index: 0,
          name: 'P1',
          hand: ['c1', 'c2', 'c3', 'c4', 'c5'],
          health: 2,
          maxHealth: 2,
        }),
        makePlayer({ index: 1, name: 'P2', hand: [] }),
      ],
      cardMap: {
        c1: makeCard('c1', '杀', '♠', '1'),
        c2: makeCard('c2', '杀', '♠', '2'),
        c3: makeCard('c3', '杀', '♠', '3'),
        c4: makeCard('c4', '杀', '♠', '4'),
        c5: makeCard('c5', '杀', '♠', '5'),
      },
      currentPlayerIndex: 0,
      phase: '出牌',
    });
    await harness.setup(state);
    const P1 = harness.player('P1');

    expect(harness.state.players[0].hand.length).toBe(5);
    expect(harness.state.players[0].maxHealth).toBe(2);

    // P0 结束回合 → 进入弃牌阶段 → 手牌超限创建 __弃牌 pending
    await P1.triggerAction('回合管理', 'end', {});

    // 必须有 pending(__弃牌,target=0):弃牌阶段已实装手牌超限检查
    const pendingSlots = [...harness.state.pendingSlots.values()];
    expect(pendingSlots.length).toBeGreaterThan(0);
    const slotAtom = pendingSlots[0].atom as {
      type?: string;
      requestType?: string;
      target?: number;
    };
    expect(slotAtom.type).toBe('请求回应');
    expect(slotAtom.requestType).toBe('__弃牌');
    expect(slotAtom.target).toBe(0);

    // 玩家回应弃 3 张牌
    const P1b = harness.player('P1');
    await P1b.respond('系统规则', { cardIds: ['c1', 'c2', 'c3'] });

    // 弃完后手牌 = 2(5 - 3),且回合推进到下家 P2 出牌阶段
    expect(harness.state.players[0].hand.length).toBe(2);
    expect(harness.state.currentPlayerIndex).toBe(1);
    expect(harness.state.phase).toBe('出牌');
  });

  it('弃牌阶段:手牌未超上限 → 无弃牌 pending,直接下家', async () => {
    // HP=4,手牌 1 张 < 4 → 不超限,直接下家
    const state: GameState = makeState({
      players: [
        makePlayer({ index: 0, name: 'P1', hand: ['c1'] }),
        makePlayer({ index: 1, name: 'P2', hand: [] }),
      ],
      cardMap: { c1: makeCard('c1', '杀', '♠', 'A') },
      currentPlayerIndex: 0,
      phase: '出牌',
    });
    // 给 deck 一些牌
    for (let i = 0; i < 20; i++) {
      const id = `d${i}`;
      state.cardMap[id] = {
        id,
        name: '杀',
        suit: '♠',
        color: '黑',
        rank: String(i + 1),
        type: '基本牌',
      };
      state.zones.deck.push(id);
    }
    await harness.setup(state);
    const P1 = harness.player('P1');

    await P1.triggerAction('回合管理', 'end', {});

    // 推进到下家 P2
    expect(harness.state.currentPlayerIndex).toBe(1);
    // P2 摸 2 张
    expect(harness.state.players[1].hand.length).toBe(2);
    // 无 __弃牌 pending
    const discardSlots = [...harness.state.pendingSlots.values()].filter((s) => {
      const a = s.atom as { requestType?: string };
      return a.requestType === '__弃牌';
    });
    expect(discardSlots.length).toBe(0);
  });

  // ─── 负面:end ─────────────────────────────

  it('end:非自己回合 → 拒绝', async () => {
    const state: GameState = makeState({
      players: [
        makePlayer({ index: 0, name: 'P1', hand: [] }),
        makePlayer({ index: 1, name: 'P2', hand: [] }),
      ],
      cardMap: {},
      currentPlayerIndex: 1,
      // P2 的回合
      phase: '出牌',
    });
    await harness.setup(state);
    const P1 = harness.player('P1');

    await P1.expectRejected({ skillId: '回合管理', actionType: 'end', params: {} });
  });

  it('end:摸牌阶段 → 拒绝(不是出牌/弃牌)', async () => {
    const state: GameState = makeState({
      players: [
        makePlayer({ index: 0, name: 'P1', hand: [] }),
        makePlayer({ index: 1, name: 'P2', hand: [] }),
      ],
      cardMap: {},
      currentPlayerIndex: 0,
      phase: '摸牌',
    });
    await harness.setup(state);
    const P1 = harness.player('P1');

    await P1.expectRejected({ skillId: '回合管理', actionType: 'end', params: {} });
  });

  it('end:判定阶段 → 拒绝(不是出牌/弃牌)', async () => {
    const state: GameState = makeState({
      players: [
        makePlayer({ index: 0, name: 'P1', hand: [] }),
        makePlayer({ index: 1, name: 'P2', hand: [] }),
      ],
      cardMap: {},
      currentPlayerIndex: 0,
      phase: '判定',
    });
    await harness.setup(state);
    const P1 = harness.player('P1');

    await P1.expectRejected({ skillId: '回合管理', actionType: 'end', params: {} });
  });

  it('end:pending 期间 → 拒绝(防死锁)', async () => {
    // 构造:有 pending 时 end 被拒
    // 通过 dispatch 一个出杀(产生 闪 pending)然后 P0 试图 end
    const slash: Card = makeCard('s1', '杀', '♠', 'A');
    const state: GameState = makeState({
      players: [
        makePlayer({ index: 0, name: 'P1', hand: ['s1'], skills: ['杀', '闪'] }),
        makePlayer({ index: 1, name: 'P2', hand: [], skills: ['闪'] }),
      ],
      cardMap: { s1: slash },
      currentPlayerIndex: 0,
      phase: '出牌',
    });
    await harness.setup(state);
    const P1 = harness.player('P1');

    // 出杀 → P2 询问闪 pending
    await P1.useCardAndTarget('杀', 's1', [1]);
    // 此时有 pending,P1 试图 end → 拒绝
    await P1.expectRejected({ skillId: '回合管理', actionType: 'end', params: {} });
  });

  it('end:弃牌阶段(手牌不超限)→ 合法(出牌/弃牌都可 end)', async () => {
    // 构造:已经在弃牌阶段(无 pending),end 应能推进
    const state: GameState = makeState({
      players: [
        makePlayer({ index: 0, name: 'P1', hand: ['c1'] }),
        makePlayer({ index: 1, name: 'P2', hand: [] }),
      ],
      cardMap: { c1: makeCard('c1', '杀', '♠', 'A') },
      currentPlayerIndex: 0,
      phase: '弃牌',
    });
    for (let i = 0; i < 20; i++) {
      const id = `d${i}`;
      state.cardMap[id] = {
        id,
        name: '杀',
        suit: '♠',
        color: '黑',
        rank: String(i + 1),
        type: '基本牌',
      };
      state.zones.deck.push(id);
    }
    await harness.setup(state);
    const P1 = harness.player('P1');

    // 弃牌阶段无 pending → end 合法
    await P1.triggerAction('回合管理', 'end', {});
    // 推进到下家
    expect(harness.state.currentPlayerIndex).toBe(1);
  });

  // ─── respond 注册到座次 ─────────────────────────
  // 来源: tests/integration/respond-registration.test.ts

  it('registerSystemRespondActions 注册到具体座次,findActionEntry 精确命中', () => {
    const state = makeState({
      players: [],
      cardMap: {},
      phase: '准备',
    });
    registerSystemRespondActions(state, 0);
    registerSystemRespondActions(state, 1);
    // 玩家0 的选将/respond
    expect(findActionEntry(state, '系统规则', 0, '选将')).toBeDefined();
    expect(findActionEntry(state, '系统规则', 0, 'respond')).toBeDefined();
    // 玩家1
    expect(findActionEntry(state, '系统规则', 1, '选将')).toBeDefined();
    expect(findActionEntry(state, '系统规则', 1, 'respond')).toBeDefined();
    // -1 不应存在(不再全局注册)
    expect(findActionEntry(state, '系统规则', -1, '选将')).toBeUndefined();
    expect(findActionEntry(state, '系统规则', -1, 'respond')).toBeUndefined();
  });

  it('选将 validate 校验只有被问询玩家能回应', () => {
    const regState = makeState({
      players: [],
      cardMap: {},
      phase: '准备',
    });
    registerSystemRespondActions(regState, 0);
    registerSystemRespondActions(regState, 1);
    const entry0 = findActionEntry(regState, '系统规则', 0, '选将')!;
    // 构造选将询问 pending,target=0
    const state: any = {
      pendingSlots: new Map([
        [
          0,
          {
            atom: { type: '选将询问', target: 0, candidates: [{ name: '刘备', skills: ['仁德'] }] },
          },
        ],
      ]),
      players: [
        {
          index: 0,
          name: 'P0',
          character: '',
          health: 4,
          maxHealth: 4,
          alive: true,
          hand: [],
          equipment: {},
          skills: [],
          vars: {},
          marks: [],
          pendingTricks: [],
          tags: [],
          judgeZone: [],
        },
        {
          index: 1,
          name: 'P1',
          character: '',
          health: 4,
          maxHealth: 4,
          alive: true,
          hand: [],
          equipment: {},
          skills: [],
          vars: {},
          marks: [],
          pendingTricks: [],
          tags: [],
          judgeZone: [],
        },
      ],
    };
    // 玩家0 能回应(被问询)
    expect(entry0.validate(state, { character: '刘备' })).toBeNull();
    // 玩家1 不能回应(不是被问询的玩家)
    const entry1 = findActionEntry(regState, '系统规则', 1, '选将')!;
    expect(entry1.validate(state, { character: '刘备' })).not.toBeNull();
  });

  // ─── 出牌阶段 __出牌 循环与超时 ─────────────────

  it('__出牌 超时 → 自动结束回合,推进到下家', async () => {
    // P0 摸牌阶段(即将推进到出牌),P0 有 1 张手牌(不超体力)
    // 从摸牌阶段开始,让 hook 链自然推进到出牌 → __出牌 循环启动
    const state: GameState = makeState({
      players: [
        makePlayer({ index: 0, name: 'P1', hand: ['c1'] }),
        makePlayer({ index: 1, name: 'P2', hand: [] }),
      ],
      cardMap: { c1: makeCard('c1', '杀', '♠', 'A') },
      currentPlayerIndex: 0,
      phase: '摸牌',
    });
    // 给 deck 一些牌让 P2 摸牌
    for (let i = 0; i < 20; i++) {
      const id = `d${i}`;
      state.cardMap[id] = {
        id,
        name: '杀',
        suit: '♠',
        color: '黑',
        rank: String(i + 1),
        type: '基本牌',
      };
      state.zones.deck.push(id);
    }
    await harness.setup(state);
    const P1 = harness.player('P1');

    // 触发阶段结束(摸牌)→ hook 推进到出牌 → __出牌 循环启动
    const { dispatch } = await import('../../src/engine/index');
    // 用 applyAtom 触发阶段链
    const { applyAtom } = await import('../../src/engine/core/apply');
    await applyAtom(harness.state, { type: '阶段结束', player: 0, phase: '摸牌' });
    await harness.waitForStable();

    // 出牌阶段应该有 __出牌 pending
    expect(harness.state.phase).toBe('出牌');
    expect(harness.state.pendingSlots.size).toBeGreaterThan(0);

    // 模拟超时:触发 __出牌 slot 的 onTimeout → 自动结束回合
    // 不用 P1.pass()(会触发 processAllEvents 自动对比,在过渡期间视图增量可能有滞后);
    // 直接 fireTimeout 并等待稳定后检查引擎状态(权威来源)。
    const { fireTimeout } = await import('../../src/engine/index');
    await fireTimeout(harness.state);
    await harness.waitForStable();

    // 超时后应推进到下家(P2)出牌阶段
    expect(harness.state.currentPlayerIndex).toBe(1);
    expect(harness.state.phase).toBe('出牌');
    // P2 摸了 2 张
    expect(harness.state.players[1].hand.length).toBe(2);
    void P1;
    void dispatch;
  });

  it('当前回合角色在自己的出牌阶段阵亡(强袭失去体力致死、无人救)→ 回合立即结束,不再给死者重建出牌窗口', async () => {
    // 回归背景:出牌窗口循环只看 phase 与 currentPlayerIndex,不看存活——当前回合角色在自己回合内
    // 阵亡后仍被重建「出牌窗口」,而死者的 pending 不投影给任何客户端、引擎对其动作一律拒绝,
    // 只能等到窗口超时(多种子契约测试实测:对已死座次派发 强袭:use 被拒「你已死亡」)。
    const state: GameState = makeState({
      players: [
        makePlayer({ index: 0, name: 'P1', hand: [], skills: ['强袭', '回合管理'], health: 1 }),
        makePlayer({ index: 1, name: 'P2', hand: [], skills: ['回合管理'] }),
        makePlayer({ index: 2, name: 'P3', hand: [], skills: ['回合管理'] }),
      ],
      cardMap: {},
      currentPlayerIndex: 0,
      phase: '摸牌',
    });
    for (let i = 0; i < 20; i++) {
      const id = `d${i}`;
      state.cardMap[id] = {
        id,
        name: '杀',
        suit: '♠',
        color: '黑',
        rank: String(i + 1),
        type: '基本牌',
      };
      state.zones.deck.push(id);
    }
    await harness.setup(state);
    const { applyAtom } = await import('../../src/engine/core/apply');
    const { fireTimeoutAndWait } = await import('../engine-harness');

    // 从摸牌阶段推进到出牌 → 出牌窗口循环启动
    await applyAtom(harness.state, { type: '阶段结束', player: 0, phase: '摸牌' });
    await harness.waitForStable();
    expect(harness.state.phase).toBe('出牌');
    expect(harness.state.pendingSlots.has(0)).toBe(true);

    // 强袭以失去体力为代价,1 体力 → 濒死;无人有桃,求桃窗口逐个超时
    await harness.player('P1').triggerAction('强袭', 'use', { cost: 'hp', target: 1 });
    for (let i = 0; i < 8 && harness.state.players[0].alive; i++) {
      await fireTimeoutAndWait(harness.state);
    }
    expect(harness.state.players[0].alive).toBe(false);

    // 回合已结束:轮到下家(逆时针下家 = 座次 2)出牌,死者没有残留的出牌窗口
    expect(harness.state.currentPlayerIndex).toBe(2);
    expect(harness.state.phase).toBe('出牌');
    expect(harness.state.pendingSlots.has(0)).toBe(false);
    expect(harness.state.pendingSlots.has(2)).toBe(true);
    // 强袭先支付代价(失去体力)再造成伤害:发动者濒死阵亡,伤害没有结算
    expect(harness.state.players[1].health).toBe(4);
  });
});

// ─── 翻面跳过整回合(对齐 rules/flow/game.md「回合开始前」) ──────────
// 回归:翻面角色跳过整回合时不 fire 回合开始/回合结束 atom,故不触发
// 「回合开始时 / 回合结束时 / 回合结束后」技能;翻回正面,cPI 跳到下一位正面玩家。
describe('回合管理 · 翻面跳过整回合', () => {
  let harness: SkillTestHarness;

  beforeEach(() => {
    harness = new SkillTestHarness();
  });

  /** 给 state 的 deck 补 n 张杀,供下家摸牌阶段摸牌。 */
  function fillDeck(state: GameState, n: number): void {
    for (let i = 0; i < n; i++) {
      const id = `d${i}`;
      state.cardMap[id] = {
        id,
        name: '杀',
        suit: '♠',
        color: '黑',
        rank: String(i + 1),
        type: '基本牌',
      };
      state.zones.deck.push(id);
    }
  }

  /** 从 atomHistory(startLen 起)找某 type+player 的 atom;找不到返回 undefined。 */
  function findAtomFor(
    state: GameState,
    startLen: number,
    type: string,
    player: number,
  ): Atom | undefined {
    return state.atomHistory
      .slice(startLen)
      .filter((e) => e.kind === 'atom')
      .map((e) => (e as { atom: Atom }).atom)
      .find((a) => a.type === type && (a as { player?: number }).player === player);
  }

  it('翻面玩家整回合被跳过:不 fire 回合开始/回合结束,翻回正面,cPI 逆时针跳到下下家', async () => {
    // 3 人:P0 当前出牌(将 end)。逆时针顺序 0→2→1,P2 翻面(应被跳过),P1 正常
    const state: GameState = makeState({
      players: [
        makePlayer({ index: 0, name: 'P0', hand: ['c1'] }),
        makePlayer({ index: 1, name: 'P1', hand: [] }),
        makePlayer({ index: 2, name: 'P2', hand: [] }),
      ],
      cardMap: { c1: makeCard('c1', '杀', '♠', 'A') },
      currentPlayerIndex: 0,
      phase: '出牌',
    });
    fillDeck(state, 20);
    // P2 已翻面(模拟上一回合被放逐/悲歌等翻面)
    state.players[2].tags = ['放逐/翻面'];
    await harness.setup(state);
    const P0 = harness.player('P0');

    const startLen = state.atomHistory.length;
    // P0 结束回合 → 完整级联 → P2 被跳过 → P1 回合开始
    await P0.triggerAction('回合管理', 'end', {});

    // P2 整回合被跳过:cPI 从 P0 直接到 P1
    expect(state.currentPlayerIndex).toBe(1);
    expect(state.phase).toBe('出牌');
    // P1 正常开始回合(摸了 2 张)
    expect(state.players[1].hand.length).toBe(2);
    // P2 翻回正面(翻面标签被消费)
    expect(state.players[2].tags).not.toContain('放逐/翻面');

    // 核心:翻面角色不 fire 回合开始/回合结束 atom
    expect(findAtomFor(state, startLen, '回合开始', 2)).toBeUndefined();
    expect(findAtomFor(state, startLen, '回合结束', 2)).toBeUndefined();
    // 对照:P1 的回合开始正常 fire
    expect(findAtomFor(state, startLen, '回合开始', 1)).toBeDefined();
  });

  it('连续两个翻面玩家都被跳过:cPI 连跳到第一个正面玩家', async () => {
    // 4 人:P0 end,逆时针 0→3→2→1,P3/P2 翻面(连跳),P1 正常
    const state: GameState = makeState({
      players: [
        makePlayer({ index: 0, name: 'P0', hand: ['c1'] }),
        makePlayer({ index: 1, name: 'P1', hand: [] }),
        makePlayer({ index: 2, name: 'P2', hand: [] }),
        makePlayer({ index: 3, name: 'P3', hand: [] }),
      ],
      cardMap: { c1: makeCard('c1', '杀', '♠', 'A') },
      currentPlayerIndex: 0,
      phase: '出牌',
    });
    fillDeck(state, 20);
    state.players[3].tags = ['放逐/翻面'];
    state.players[2].tags = ['悲歌/翻面'];
    await harness.setup(state);
    const P0 = harness.player('P0');

    const startLen = state.atomHistory.length;
    await P0.triggerAction('回合管理', 'end', {});

    // P3、P2 均被跳过:cPI 直接到 P1
    expect(state.currentPlayerIndex).toBe(1);
    expect(state.players[1].hand.length).toBe(2);
    // 两者都翻回正面
    expect(state.players[3].tags).not.toContain('放逐/翻面');
    expect(state.players[2].tags).not.toContain('悲歌/翻面');
    // P3/P2 均不 fire 回合开始/回合结束
    expect(findAtomFor(state, startLen, '回合开始', 3)).toBeUndefined();
    expect(findAtomFor(state, startLen, '回合结束', 2)).toBeUndefined();
    expect(findAtomFor(state, startLen, '回合结束', 3)).toBeUndefined();
    // P1 回合开始正常 fire
    expect(findAtomFor(state, startLen, '回合开始', 1)).toBeDefined();
  });

  it('回归:无翻面时正常轮转(不误跳)', async () => {
    // 对照组:无人翻面,P0 end → P1 正常回合(cPI=1)
    const state: GameState = makeState({
      players: [
        makePlayer({ index: 0, name: 'P0', hand: ['c1'] }),
        makePlayer({ index: 1, name: 'P1', hand: [] }),
      ],
      cardMap: { c1: makeCard('c1', '杀', '♠', 'A') },
      currentPlayerIndex: 0,
      phase: '出牌',
    });
    fillDeck(state, 20);
    await harness.setup(state);
    const P0 = harness.player('P0');

    const startLen = state.atomHistory.length;
    await P0.triggerAction('回合管理', 'end', {});

    // 正常轮到 P1
    expect(state.currentPlayerIndex).toBe(1);
    expect(state.players[1].hand.length).toBe(2);
    expect(findAtomFor(state, startLen, '回合开始', 1)).toBeDefined();
  });
});

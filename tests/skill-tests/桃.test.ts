// tests/skill-tests/桃.test.ts
// 桃(基本牌)技能测试:
//   use:出牌阶段只能对自己使用(自己须已受伤),回复 1 体力。
//   respond:濒死求桃时出桃救援(设 state.localVars['求桃/已救'] = true)
//
// 验证:
//   1. 正面:出牌阶段对自己使用,回 1 血 + 牌进弃牌堆
//   2. 正面:省略 targets 默认对自己使用,回 1 血
//   3. 正面:濒死求桃 respond(用真实 造成伤害 → 濒死 → 求桃 流程,出桃救援)
//   4. 负面:满血时 use 被拒绝(targetInjured 校验)
//   5. 负面:出牌阶段对他人使用被拒绝(只能对自己使用;救他人只走求桃 respond)
//   6. 负面:非自己回合 use 被拒绝
//   7. 负面:不在手牌的卡被拒绝
//   8. 负面:牌名不是桃(用杀当桃)被拒绝
//   9. 负面:无求桃 pending 时 respond 被拒绝
import { describe, it, expect, beforeEach } from 'vitest';
import { SkillTestHarness, makeCard, makePlayer, makeState } from '../engine-harness';

import '../../src/engine/atoms';
import type { Card, GameState } from '../../src/engine/types';

/** 默认技能集(刘备/曹操等的"系统级"基本技能,用于 setUp 真实开局) */
const _DEFAULT_SKILLS = [
  '杀',
  '闪',
  '桃',
  '酒',
  '过河拆桥',
  '顺手牵羊',
  '无中生有',
  '桃园结义',
  '借刀杀人',
  '决斗',
  '南蛮入侵',
  '万箭齐发',
  '乐不思蜀',
  '无懈可击',
  '装备通用',
  '回合管理',
];

describe('桃', () => {
  let harness: SkillTestHarness;

  beforeEach(() => {
    harness = new SkillTestHarness();
  });

  // ─── 正面:use ─────────────────────────────

  it('use:出牌阶段对自己使用 → 血量 +1,桃进弃牌堆', async () => {
    const peach = makeCard('t1', '桃', '♥');
    const state: GameState = makeState({
      players: [
        makePlayer({ index: 0, name: 'P1', hand: ['t1'], skills: ['桃'], health: 3, maxHealth: 4 }),
        makePlayer({ index: 1, name: 'P2', skills: [] }),
      ],
      cardMap: { t1: peach },
      currentPlayerIndex: 0,
      phase: '出牌',
    });
    await harness.setup(state);
    const P1 = harness.player('P1');

    await P1.useCardAndTarget('桃', 't1', [0]);

    expect(harness.state.players[0].health).toBe(4);
    expect(harness.state.zones.discardPile).toContain('t1');
    expect(harness.state.players[0].hand).not.toContain('t1');
    // view 级断言
    P1.processEvents();
    P1.expectView((v) => {
      expect(v.players[0].health).toBe(4);
      expect(v.players[0].handCount).toBe(0);
    });
  });

  it('use:省略 targets 默认对自己使用 → 血量 +1,桃进弃牌堆', async () => {
    const peach = makeCard('t1', '桃', '♥');
    const state: GameState = makeState({
      players: [
        makePlayer({ index: 0, name: 'P1', hand: ['t1'], skills: ['桃'], health: 3, maxHealth: 4 }),
        makePlayer({ index: 1, name: 'P2', skills: [] }),
      ],
      cardMap: { t1: peach },
      currentPlayerIndex: 0,
      phase: '出牌',
    });
    await harness.setup(state);
    const P1 = harness.player('P1');

    await P1.useCard('桃', 't1');

    expect(harness.state.players[0].health).toBe(4);
    expect(harness.state.zones.discardPile).toContain('t1');
  });

  it('use:出牌阶段对受伤的其他角色使用 → 拒绝(只能对自己使用桃)', async () => {
    const peach = makeCard('t1', '桃', '♥');
    const state: GameState = makeState({
      players: [
        // P1 自己也受伤(不是因满血被拒),排除「只能对自己」以外的原因
        makePlayer({ index: 0, name: 'P1', hand: ['t1'], skills: ['桃'], health: 3, maxHealth: 4 }),
        makePlayer({ index: 1, name: 'P2', skills: [], health: 2, maxHealth: 4 }),
      ],
      cardMap: { t1: peach },
      currentPlayerIndex: 0,
      phase: '出牌',
    });
    await harness.setup(state);
    const P1 = harness.player('P1');

    // 出牌阶段救他人只走濒死求桃 respond 路径,主动 use 只能指定自己
    await P1.expectRejected({
      skillId: '桃',
      actionType: 'use',
      params: { cardId: 't1', targets: [1] },
    });
    expect(harness.state.players[1].health).toBe(2);
    expect(harness.state.players[0].health).toBe(3);
    expect(harness.state.players[0].hand).toContain('t1');
  });

  // ─── 负面:use ─────────────────────────────

  it('use:对其他角色使用(双方满血) → 拒绝(只能对自己使用桃)', async () => {
    const peach = makeCard('t1', '桃', '♥');
    const state: GameState = makeState({
      players: [
        makePlayer({ index: 0, name: 'P1', hand: ['t1'], skills: ['桃'], health: 4, maxHealth: 4 }),
        makePlayer({ index: 1, name: 'P2', skills: [], health: 4, maxHealth: 4 }),
      ],
      cardMap: { t1: peach },
      currentPlayerIndex: 0,
      phase: '出牌',
    });
    await harness.setup(state);
    const P1 = harness.player('P1');

    // 出牌阶段不能对他人用桃(targets=[1] 非自己)
    await P1.expectRejected({
      skillId: '桃',
      actionType: 'use',
      params: { cardId: 't1', targets: [1] },
    });
  });

  it('use:自己满血时对自己用 → 拒绝(targetInjured 校验)', async () => {
    const peach = makeCard('t1', '桃', '♥');
    const state: GameState = makeState({
      players: [
        makePlayer({ index: 0, name: 'P1', hand: ['t1'], skills: ['桃'], health: 4, maxHealth: 4 }),
        makePlayer({ index: 1, name: 'P2', skills: [] }),
      ],
      cardMap: { t1: peach },
      currentPlayerIndex: 0,
      phase: '出牌',
    });
    await harness.setup(state);
    const P1 = harness.player('P1');

    await P1.expectRejected({
      skillId: '桃',
      actionType: 'use',
      params: { cardId: 't1', targets: [0] },
    });
  });

  it('use:非自己回合 → 拒绝', async () => {
    const peach = makeCard('t1', '桃', '♥');
    const state: GameState = makeState({
      players: [
        makePlayer({ index: 0, name: 'P1', hand: ['t1'], skills: ['桃'], health: 3, maxHealth: 4 }),
        makePlayer({ index: 1, name: 'P2', skills: [], health: 3, maxHealth: 4 }),
      ],
      cardMap: { t1: peach },
      // currentPlayerIndex = 1 → P2 的回合,P1 试图出桃
      currentPlayerIndex: 1,
      phase: '出牌',
    });
    await harness.setup(state);
    const P1 = harness.player('P1');

    await P1.expectRejected({
      skillId: '桃',
      actionType: 'use',
      params: { cardId: 't1', targets: [0] },
    });
  });

  it('use:不在手牌的卡 → 拒绝', async () => {
    const fake: Card = makeCard('cX', '桃', '♥', '2');
    const state: GameState = makeState({
      players: [
        makePlayer({ index: 0, name: 'P1', hand: [], skills: ['桃'], health: 3, maxHealth: 4 }),
        makePlayer({ index: 1, name: 'P2', skills: [], health: 3, maxHealth: 4 }),
      ],
      cardMap: { cX: fake },
      currentPlayerIndex: 0,
      phase: '出牌',
    });
    await harness.setup(state);
    const P1 = harness.player('P1');

    await P1.expectRejected({
      skillId: '桃',
      actionType: 'use',
      params: { cardId: 'cX', targets: [0] },
    });
  });

  it('use:牌名不是桃(用杀当桃) → 拒绝', async () => {
    const slash: Card = makeCard('s1', '杀', '♠', 'A');
    const state: GameState = makeState({
      players: [
        makePlayer({ index: 0, name: 'P1', hand: ['s1'], skills: ['桃'], health: 3, maxHealth: 4 }),
        makePlayer({ index: 1, name: 'P2', skills: [] }),
      ],
      cardMap: { s1: slash },
      currentPlayerIndex: 0,
      phase: '出牌',
    });
    await harness.setup(state);
    const P1 = harness.player('P1');

    await P1.expectRejected({
      skillId: '桃',
      actionType: 'use',
      params: { cardId: 's1', targets: [0] },
    });
  });

  // ─── 正面:respond(濒死求桃) ────────────────────
  // 走真实流程:P0 出杀 → P1(HP=1) 不出闪 → 受伤 → 濒死 → 求桃 → 救回

  it('respond:濒死求桃 → 出桃救援,血量回升,桃进弃牌堆', async () => {
    const slash = makeCard('c1', '杀', '♠', 'A');
    const peach = makeCard('p1', '桃', '♥', '5');
    const state: GameState = makeState({
      players: [
        makePlayer({
          index: 0,
          name: 'P1',
          hand: ['c1', 'x1'],
          skills: ['杀', '桃', '闪', '酒'],
          health: 4,
          maxHealth: 4,
        }),
        makePlayer({
          index: 1,
          name: 'P2',
          hand: ['p1'],
          skills: ['杀', '桃', '闪', '酒'],
          health: 1,
          maxHealth: 4,
        }),
      ],
      cardMap: { c1: slash, p1: peach, x1: makeCard('x1', '闪', '♥', '2') },
      currentPlayerIndex: 0,
      phase: '出牌',
    });
    await harness.setup(state);
    const P1 = harness.player('P1');
    const P2 = harness.player('P2');

    // P1(idx0) 对 P2(idx1) 出杀
    await P1.useCardAndTarget('杀', 'c1', [1]);
    // P2 被询问闪 → P2 不闪(手牌只有桃,没闪)
    await P2.pass();
    // 扣血: P2 HP=0 → 触发濒死 → 求桃 pending
    expect(harness.state.players[1].health).toBe(0);
    // 验证 pending 存在
    expect(harness.state.pendingSlots.size).toBeGreaterThan(0);

    // 模块 C:逆时针从当前回合 P1(idx0)起 → P1 先被问(手牌仅剩闪,无桃可救)→ pass
    let slotAtom = [...harness.state.pendingSlots.values()][0].atom as {
      type?: string;
      requestType?: string;
      target?: number;
    };
    expect(slotAtom.type).toBe('请求回应');
    expect(slotAtom.requestType).toBe('桃/求桃');
    expect(slotAtom.target).toBe(0);
    await P1.pass();

    // 第二问 P2(idx1,濒死者)→ 有桃自救
    slotAtom = [...harness.state.pendingSlots.values()][0].atom;
    const dyingTarget = slotAtom.target!;
    await P2.respond('桃', { cardId: 'p1' });
    // 救回(由濒死者或被询问者出桃)→ 血量 +1(0 → 1)
    expect(state.players[dyingTarget].health).toBe(1);
    // 桃进弃牌堆
    expect(harness.state.zones.discardPile).toContain('p1');
    // view 级断言
    P2.processEvents();
    P2.expectView((v) => {
      expect(v.players[dyingTarget].health).toBe(1);
      expect(v.pending).toBeNull();
    });
  });

  // ─── 负面:respond ─────────────────────────

  it('respond:无求桃 pending → 拒绝(没有「请求回应」slot)', async () => {
    const peach = makeCard('t1', '桃', '♥');
    const state: GameState = makeState({
      players: [
        makePlayer({ index: 0, name: 'P1', hand: ['t1'], skills: ['桃'], health: 4, maxHealth: 4 }),
        makePlayer({ index: 1, name: 'P2', skills: [] }),
      ],
      cardMap: { t1: peach },
      currentPlayerIndex: 0,
      phase: '出牌',
    });
    await harness.setup(state);
    const P1 = harness.player('P1');

    // 没有 pending,桃的 respond validate 应当拒绝
    await P1.expectRejected({ skillId: '桃', actionType: 'respond', params: { cardId: 't1' } });
  });
});

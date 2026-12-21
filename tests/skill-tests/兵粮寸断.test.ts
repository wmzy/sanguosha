// tests/skill-tests/兵粮寸断.test.ts
// 兵粮寸断(延时锦囊):对距离1以内一名其他角色使用。
//   判定:非梅花 → 跳过摸牌阶段;梅花 → 无效弃置。
import { describe, it, expect, beforeEach } from 'vitest';
import {
  SkillTestHarness,
  fireTimeoutAndWait,
  waitForStable,
  makePlayer,
  cardMaker,
  makeState,
} from '../engine-harness';
import { applyAtom } from '../../src/engine/core/apply';
import '../../src/engine/atoms';
import { buildView } from '../../src/engine/index';
import { auditActionEnumeration } from '../../src/server/action-audit';
import {
  botSkillActions,
  enumerateBotActions,
  resetBotActionCache,
} from '../../src/server/bot';
import { DUANLIANG_TRICK_TAG_PREFIX } from '../../src/engine/rules/vars-keys';
import type { GameState } from '../../src/engine/types';

const makeCard = cardMaker({ type: '锦囊牌' });

describe('兵粮寸断', () => {
  let harness: SkillTestHarness;

  beforeEach(() => {
    harness = new SkillTestHarness();
  });

  // ─────────────────────────────────────────────────────────────
  // 1. use action:对距离1以内的目标放置延时锦囊
  // ─────────────────────────────────────────────────────────────
  it('use action:对目标放置 兵粮寸断 延时锦囊', async () => {
    const card = makeCard('b1', '兵粮寸断', '♣');
    const state: GameState = makeState({
      players: [
        makePlayer({ index: 0, name: 'P1', hand: ['b1'], skills: ['兵粮寸断', '回合管理'] }),
        makePlayer({ index: 1, name: 'P2', skills: ['回合管理'] }),
      ],
      cardMap: { b1: card },
      currentPlayerIndex: 0,
      phase: '出牌',
    });
    await harness.setup(state);

    const P1 = harness.player('P1');
    // P1 出 兵粮寸断(对距离1以内 P2);使用时不再问无懈
    await P1.triggerAction('兵粮寸断', 'use', { cardId: 'b1', target: 1 });

    expect(harness.state.players[1].pendingTricks.length).toBe(1);
    expect(harness.state.players[1].pendingTricks[0].name).toBe('兵粮寸断');
    expect(harness.state.players[1].pendingTricks[0].source).toBe(0);
    expect(harness.state.zones.discardPile).toContain('b1');
  });

  // ─────────────────────────────────────────────────────────────
  // 2. 判定为梅花:无效,仅移除延时锦囊,不加跳过标签
  // ─────────────────────────────────────────────────────────────
  it('判定为梅花:移除延时锦囊,不加跳过标签', async () => {
    const card = makeCard('b1', '兵粮寸断', '♣');
    const judgeCard = makeCard('j1', '判定牌', '♣', '5');
    const state: GameState = makeState({
      players: [
        makePlayer({ index: 0, name: 'P1', skills: ['回合管理'] }),
        makePlayer({
          index: 1,
          name: 'P2',
          skills: ['兵粮寸断', '回合管理'],
          pendingTricks: [{ name: '兵粮寸断', source: 0, card }],
        }),
      ],
      cardMap: { b1: card, j1: judgeCard },
      currentPlayerIndex: 1,
      phase: '判定',
    });
    state.zones = { deck: ['j1'], discardPile: [], processing: [] };
    await harness.setup(state);

    void applyAtom(harness.state, { type: '阶段开始', player: 1, phase: '判定' });
    await waitForStable(harness.state); // 等到无懈 pending
    await fireTimeoutAndWait(harness.state); // 消耗无懈窗口

    // 梅花 → 仅移除延时锦囊,不加跳过摸牌标签
    expect(harness.state.players[1].pendingTricks.length).toBe(0);
    const hasSkipTag = harness.state.players[1].tags?.includes('兵粮寸断/跳过摸牌');
    expect(hasSkipTag).toBe(false);
  });

  // ─────────────────────────────────────────────────────────────
  // 3. 判定为黑桃:加跳过摸牌标签,移除延时锦囊
  // ─────────────────────────────────────────────────────────────
  it('判定为黑桃:加跳过摸牌标签,移除延时锦囊', async () => {
    const card = makeCard('b1', '兵粮寸断', '♣');
    const judgeCard = makeCard('j1', '判定牌', '♠', '5');
    const state: GameState = makeState({
      players: [
        makePlayer({ index: 0, name: 'P1', skills: ['回合管理'] }),
        makePlayer({
          index: 1,
          name: 'P2',
          skills: ['兵粮寸断', '回合管理'],
          pendingTricks: [{ name: '兵粮寸断', source: 0, card }],
        }),
      ],
      cardMap: { b1: card, j1: judgeCard },
      currentPlayerIndex: 1,
      phase: '判定',
    });
    state.zones = { deck: ['j1'], discardPile: [], processing: [] };
    await harness.setup(state);

    void applyAtom(harness.state, { type: '阶段开始', player: 1, phase: '判定' });
    await waitForStable(harness.state); // 等到无懈 pending
    await fireTimeoutAndWait(harness.state); // 消耗无懈窗口

    expect(harness.state.players[1].pendingTricks.length).toBe(0);
    const hasSkipTag = harness.state.players[1].tags?.includes('兵粮寸断/跳过摸牌');
    expect(hasSkipTag).toBe(true);
  });

  // ─────────────────────────────────────────────────────────────
  // 4. 判定后 + 摸牌阶段开始 → cancel 摸牌阶段,标签清除
  // ─────────────────────────────────────────────────────────────
  it('跳过摸牌标签存在 → 摸牌阶段开始被 cancel,标签清除', async () => {
    const state: GameState = makeState({
      players: [
        makePlayer({ index: 0, name: 'P1', skills: ['回合管理'] }),
        makePlayer({
          index: 1,
          name: 'P2',
          skills: ['兵粮寸断', '回合管理'],
          tags: ['兵粮寸断/跳过摸牌'],
        }),
      ],
      cardMap: {},
      currentPlayerIndex: 1,
      phase: '摸牌',
    });
    state.zones = { deck: [], discardPile: [], processing: [] };
    await harness.setup(state);

    // 标签存在 → 阶段开始(摸牌) before-hook(skipPhase):去标签 + 阶段结束(摸牌)推进 + cancel
    await applyAtom(harness.state, { type: '阶段开始', player: 1, phase: '摸牌' });

    // 标签被清除(skipPhase 内 去标签)
    expect(harness.state.players[1].tags?.includes('兵粮寸断/跳过摸牌')).toBe(false);
    // 摸牌阶段被 cancel 并推进到出牌:直接 apply 阶段开始(摸牌)不经 阶段结束,本身不会摸牌
    //   (摸牌实际由 阶段结束 的 after-hook 执行,本测试不进入该路径),
    //   故以「阶段已推进到出牌」证明 skipPhase 生效——否则阶段仍停在摸牌
    expect(harness.state.phase).toBe('出牌');
  });

  // ─────────────────────────────────────────────────────────────
  // 5. validate 拒绝:目标超距离(距离>1)
  // ─────────────────────────────────────────────────────────────
  it('validate 拒绝:对距离>1 的目标使用', async () => {
    const card = makeCard('b1', '兵粮寸断', '♣');
    const state: GameState = makeState({
      players: [
        makePlayer({ index: 0, name: 'P1', hand: ['b1'], skills: ['兵粮寸断', '回合管理'] }),
        makePlayer({ index: 1, name: 'P2', skills: ['回合管理'] }),
        makePlayer({ index: 2, name: 'P3', skills: ['回合管理'] }),
        makePlayer({ index: 3, name: 'P4', skills: ['回合管理'] }),
        makePlayer({ index: 4, name: 'P5', skills: ['回合管理'] }),
      ],
      cardMap: { b1: card },
      currentPlayerIndex: 0,
      phase: '出牌',
    });
    await harness.setup(state);

    const P1 = harness.player('P1');
    // P1 (index 0) 对 P3 (index 2) 距离 = 2(5人环:0→1→2 = 2,或 0→4→3→2 = 3,min=2)
    // 距离 2 > 1 → 应被拒绝
    await P1.expectRejected({
      skillId: '兵粮寸断',
      actionType: 'use',
      params: { cardId: 'b1', target: 2 },
    });
  });

  // ─────────────────────────────────────────────────────────────
  // 5b. validate 拒绝:对自己使用(延时锦囊不可置入自己判定区)
  // ─────────────────────────────────────────────────────────────
  it('validate 拒绝:对自己使用(延时锦囊不可置入自己判定区)', async () => {
    const card = makeCard('b1', '兵粮寸断', '♣');
    const state: GameState = makeState({
      players: [
        makePlayer({ index: 0, name: 'P1', hand: ['b1'], skills: ['兵粮寸断', '回合管理'] }),
        makePlayer({ index: 1, name: 'P2', skills: ['回合管理'] }),
      ],
      cardMap: { b1: card },
      currentPlayerIndex: 0,
      phase: '出牌',
    });
    await harness.setup(state);

    const P1 = harness.player('P1');
    await P1.expectRejected({
      skillId: '兵粮寸断',
      actionType: 'use',
      params: { cardId: 'b1', target: 0 },
    });
    // 被拒绝:延时锦囊未置入自己判定区、手牌未消耗
    expect(harness.state.players[0].pendingTricks.length).toBe(0);
    expect(harness.state.players[0].hand).toContain('b1');
  });

  // ─────────────────────────────────────────────────────────────
  // 5c. validate 拒绝:目标判定区已有兵粮寸断(同名不可叠加)
  // ─────────────────────────────────────────────────────────────
  it('validate 拒绝:目标判定区已有兵粮寸断(不可叠加)', async () => {
    const card = makeCard('b1', '兵粮寸断', '♣');
    const state: GameState = makeState({
      players: [
        makePlayer({ index: 0, name: 'P1', hand: ['b1'], skills: ['兵粮寸断', '回合管理'] }),
        makePlayer({
          index: 1,
          name: 'P2',
          skills: ['回合管理'],
          pendingTricks: [{ name: '兵粮寸断', source: 0, card }],
        }),
      ],
      cardMap: { b1: card },
      currentPlayerIndex: 0,
      phase: '出牌',
    });
    await harness.setup(state);

    const P1 = harness.player('P1');
    await P1.expectRejected({
      skillId: '兵粮寸断',
      actionType: 'use',
      params: { cardId: 'b1', target: 1 },
    });
    // 被拒绝:判定区仍只有 1 张,使用者手牌未消耗
    expect(harness.state.players[1].pendingTricks.length).toBe(1);
    expect(harness.state.players[0].hand).toContain('b1');
  });

  it('目标判定区已有【断粮】转化放置的兵粮寸断:该目标不可选(枚举不列)、validate 拒绝;没有牌的目标仍可选', async () => {
    // 转化牌在 cardMap 里仍是原牌名(杀),视图只能靠目标身上的标签判重;只按牌名判会漏。
    // P3 没有任何牌:兵粮寸断的引擎 canUse 不要求目标有牌,视图过滤也不得额外要求(曾误用顺手牵羊的判据)。
    const card = makeCard('b1', '兵粮寸断', '♣');
    const transformed = makeCard('t0', '杀', '♠');
    const state: GameState = makeState({
      players: [
        makePlayer({ index: 0, name: 'P1', hand: ['b1'], skills: ['兵粮寸断', '回合管理'] }),
        makePlayer({
          index: 1,
          name: 'P2',
          skills: ['回合管理'],
          pendingTricks: [{ name: '兵粮寸断', source: 2, card: transformed }],
        }),
        makePlayer({ index: 2, name: 'P3', skills: ['回合管理'] }),
      ],
      cardMap: { b1: card, t0: transformed },
      currentPlayerIndex: 0,
      phase: '出牌',
    });
    state.players[1].tags.push(`${DUANLIANG_TRICK_TAG_PREFIX}t0`);
    await harness.setup(state);

    resetBotActionCache();
    const skillActions = await botSkillActions(harness.state, 0);
    const actions = enumerateBotActions(buildView(harness.state, 0), 0, skillActions);
    const uses = actions.filter((a) => a.message.skillId === '兵粮寸断' && a.message.actionType === 'use');
    expect(uses.length).toBeGreaterThan(0);
    for (const a of uses) {
      expect(a.validTargets).not.toContain(1);
      expect(a.validTargets).toContain(2);
    }
    expect(auditActionEnumeration(harness.state, 0, skillActions)).toEqual([]);

    await harness.player('P1').expectRejected({
      skillId: '兵粮寸断',
      actionType: 'use',
      params: { cardId: 'b1', target: 1 },
    });
    expect(harness.state.players[0].hand).toContain('b1');
  });

  // ─────────────────────────────────────────────────────────────
  // 6. 回合流转回归:判定阶段结束 → 摸牌被跳过 → 不摸牌且推进到出牌
  //    回归 bug:回合管理「阶段结束」after hook 在 applyAtom(阶段开始,摸牌) 被
  //    兵粮寸断 before hook cancel 后,仍无条件执行 摸牌(×2) 与 阶段结束(摸牌),
  //    导致兵粮寸断「跳过摸牌阶段」失效——判定生效后依然摸了牌。
  //    修复要点:after hook 应在推进阶段后校验当前实际 phase,被跳过则不再摸牌。
  // ─────────────────────────────────────────────────────────────
  it('回合流转:判定阶段结束 → 摸牌被跳过 → 不摸牌且推进到出牌', async () => {
    const c1 = makeCard('d1', '杀', '♠', '7', '基本牌');
    const c2 = makeCard('d2', '闪', '♥', '2', '基本牌');
    const c3 = makeCard('d3', '桃', '♥', '3', '基本牌');
    const c4 = makeCard('d4', '杀', '♣', '8', '基本牌');
    const state: GameState = makeState({
      players: [
        makePlayer({ index: 0, name: 'P1', skills: ['回合管理'] }),
        makePlayer({
          index: 1,
          name: 'P2',
          skills: ['兵粮寸断', '回合管理'],
          tags: ['兵粮寸断/跳过摸牌'],
        }),
      ],
      cardMap: { d1: c1, d2: c2, d3: c3, d4: c4 },
      currentPlayerIndex: 1,
      phase: '判定',
    });
    state.zones = { deck: ['d1', 'd2', 'd3', 'd4'], discardPile: [], processing: [] };
    await harness.setup(state);

    const handBefore = harness.state.players[1].hand.length;
    // 判定阶段结束 → 回合管理推进:阶段开始(摸牌)[被兵粮寸断 cancel]→出牌
    await applyAtom(harness.state, { type: '阶段结束', player: 1, phase: '判定' });

    // 摸牌阶段被跳过:手牌不增加
    expect(harness.state.players[1].hand.length).toBe(handBefore);
    // 标签清除
    expect(harness.state.players[1].tags?.includes('兵粮寸断/跳过摸牌')).toBe(false);
    // 阶段推进到出牌
    expect(harness.state.phase).toBe('出牌');
  });
});

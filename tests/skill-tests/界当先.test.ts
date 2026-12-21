// 界当先(界廖化·锁定技)行为测试:
//   1. 回合开始 → 询问获得杀 → 确认 → 选牌堆 → 获得杀(无距离限制)→ 出杀造成伤害 → 结束额外阶段 → 不自伤
//   2. 回合开始 → 不获得杀 → 结束额外阶段(未造成伤害)→ 自伤1点
//   3. 当先杀无距离限制:目标超出攻击范围仍可指定
//   4. 触发条件不满足:其他玩家的回合开始不触发 owner 的当先
//   5. 从弃牌堆获取杀(来源选择=弃牌堆)
import { describe, it, expect, beforeEach } from 'vitest';
import { SkillTestHarness, disableAutoCompare, cardMaker, makeState } from '../engine-harness';
import '../../src/engine/atoms';
import { applyAtom } from '../../src/engine/core/apply';
import { buildView } from '../../src/engine/index';
import { auditActionEnumeration } from '../../src/server/action-audit';
import {
  botSkillActions,
  enumerateBotActions,
  resetBotActionCache,
} from '../../src/server/bot';
import type { GameState, PlayerState } from '../../src/engine/types';
import { createRng } from '../../src/engine/util/rng';

const mkCard = cardMaker({ type: '基本牌' });

function mkPlayer(opts: {
  index: number;
  name: string;
  faction?: PlayerState['faction'];
  hand?: string[];
  skills?: string[];
  health?: number;
  maxHealth?: number;
}): PlayerState {
  return {
    index: opts.index,
    name: opts.name,
    character: opts.name,
    health: opts.health ?? 4,
    maxHealth: opts.maxHealth ?? 4,
    alive: true,
    hand: opts.hand ?? [],
    equipment: {},
    skills: opts.skills ?? [],
    vars: {},
    marks: [],
    pendingTricks: [],
    tags: [],
    judgeZone: [],
    faction: opts.faction,
  };
}

/** 当前 pending 的 requestType(无 pending 返回 null) */
function currentRequestType(state: GameState): string | null {
  if (state.pendingSlots.size === 0) return null;
  const slot = [...state.pendingSlots.values()][0];
  return (slot.atom as { requestType?: string }).requestType ?? null;
}

describe('界当先', () => {
  let harness: SkillTestHarness;
  beforeEach(() => {
    harness = new SkillTestHarness();
  });

  // ─── 1. 获得杀 + 出杀造成伤害 → 结束额外阶段不自伤 ───────────
  it('获得杀并造成伤害 → 结束额外阶段,不自伤', async () => {
    // 关闭自动对比:额外出牌阶段的 出牌窗口 IIFE 与 杀 询问闪 存在时序竞争(已知,非引擎 bug)
    const restoreAutoCompare = disableAutoCompare();
    // 牌堆顶一张杀(供当先获取)
    const deckKill = mkCard('dk1', '杀', '♠', '7');
    // P1(目标)手中一张闪,被询问后选择不闪 → 被杀命中
    const p1Dodge = mkCard('dg1', '闪', '♥', '3');
    await harness.setup(
      makeState({
        players: [
          mkPlayer({
            index: 0,
            name: '界廖化',
            faction: '蜀',
            hand: [],
            skills: ['界当先', '杀', '闪', '回合管理'],
            health: 4,
            maxHealth: 4,
          }),
          mkPlayer({
            index: 1,
            name: 'P1',
            faction: '魏',
            hand: ['dg1'],
            skills: ['闪', '回合管理'],
          }),
        ],
        cardMap: { dk1: deckKill, dg1: p1Dodge },
        currentPlayerIndex: 0,
        phase: '准备',
        deck: ['dk1'],
        discardPile: [],
        processing: [],
      }),
    );
    const LH = harness.player('界廖化');

    // 触发回合开始 → 当先 hook 询问是否获得杀
    void applyAtom(harness.state, { type: '回合开始', player: 0 });
    await harness.waitForStable();
    expect(currentRequestType(harness.state)).toBe('界当先/confirm');

    // 确认获得杀
    await LH.respond('界当先', { choice: true });
    await harness.waitForStable();
    // 接下来询问来源
    expect(currentRequestType(harness.state)).toBe('界当先/source');

    // 选牌堆(choice=true)
    await LH.respond('界当先', { choice: true });
    await harness.waitForStable();

    // 杀已入手牌
    expect(harness.state.players[0].hand).toContain('dk1');
    // 牌堆已空
    expect(harness.state.zones.deck).not.toContain('dk1');
    // 无距离杀标记已设
    expect(harness.state.turn.vars['当先/noRangeKillCardId']).toBe('dk1');
    // 处于额外出牌阶段
    expect(harness.state.turn.vars['当先/active']).toBe(true);
    expect(harness.state.phase).toBe('出牌');
    // 出牌窗口 pending 存在
    expect(harness.state.pendingSlots.size).toBeGreaterThan(0);

    const healthBefore = harness.state.players[0].health;

    // 出杀指定 P1(P1 在攻击范围内,本用例不验证无距离,留给用例 3)
    await LH.useCardAndTarget('杀', 'dk1', [1]);
    await harness.waitForStable();
    // P1 被询问闪
    const P1 = harness.player('P1');
    await P1.pass(); // 不闪
    await harness.waitForStable();

    // P1 受伤(杀命中)
    expect(harness.state.players[1].health).toBe(3);
    // 当先杀离开手牌 → 无距离标记清除
    expect(harness.state.turn.vars['当先/noRangeKillCardId']).toBeUndefined();

    // 主动结束额外阶段
    await LH.tryDispatch({ skillId: '界当先', actionType: 'end', params: {} });
    harness.processAllEvents();
    await harness.waitForStable();

    // 额外阶段已结束
    expect(harness.state.turn.vars['当先/active']).toBeUndefined();
    // 因为已造成伤害,不自伤
    expect(harness.state.players[0].health).toBe(healthBefore);

    restoreAutoCompare();
  });

  // ─── 2. 不获得杀 → 未造成伤害 → 结束自伤1点 ───────────
  it('不获得杀 + 未造成伤害 → 结束额外阶段时自伤1点', async () => {
    await harness.setup(
      makeState({
        players: [
          mkPlayer({
            index: 0,
            name: '界廖化',
            faction: '蜀',
            hand: [],
            skills: ['界当先', '杀', '闪', '回合管理'],
            health: 4,
            maxHealth: 4,
          }),
          mkPlayer({
            index: 1,
            name: 'P1',
            faction: '魏',
            skills: ['闪', '回合管理'],
          }),
        ],
        cardMap: {},
        currentPlayerIndex: 0,
        phase: '准备',
      }),
    );
    const LH = harness.player('界廖化');
    const healthBefore = harness.state.players[0].health;

    // 触发回合开始 → 询问获得杀
    void applyAtom(harness.state, { type: '回合开始', player: 0 });
    await harness.waitForStable();
    expect(currentRequestType(harness.state)).toBe('界当先/confirm');

    // 不获得杀
    await LH.respond('界当先', { choice: false });
    await harness.waitForStable();

    // 进入出牌窗口
    expect(harness.state.turn.vars['当先/active']).toBe(true);
    expect(harness.state.phase).toBe('出牌');

    // 主动结束额外阶段(未造成伤害)
    await LH.tryDispatch({ skillId: '界当先', actionType: 'end', params: {} });
    harness.processAllEvents();
    await harness.waitForStable();

    // 额外阶段结束 + 自伤1点
    expect(harness.state.turn.vars['当先/active']).toBeUndefined();
    expect(harness.state.players[0].health).toBe(healthBefore - 1);
  });

  // ─── 3. 当先杀无距离限制:目标超出徒手攻击范围仍可指定 ───────────
  it('当先获得的杀无距离限制:可指定超出徒手范围的目标', async () => {
    const restoreAutoCompare = disableAutoCompare();
    // 牌堆顶一张杀(供当先获取)
    const deckKill = mkCard('dk2', '杀', '♠', '7');
    // P2 手中一张闪(使其进入询问闪 normal 模式,验证 杀 真正进入结算)
    const p2Dodge = mkCard('dg2', '闪', '♥', '3');
    // P2 在座次2(超出 P0 徒手攻击范围 1)
    await harness.setup(
      makeState({
        players: [
          mkPlayer({
            index: 0,
            name: '界廖化',
            faction: '蜀',
            hand: [],
            skills: ['界当先', '杀', '闪', '回合管理'],
            health: 4,
            maxHealth: 4,
          }),
          mkPlayer({
            index: 1,
            name: 'P1',
            faction: '魏',
            skills: ['闪', '回合管理'],
          }),
          mkPlayer({
            index: 2,
            name: 'P2',
            faction: '吴',
            hand: ['dg2'],
            skills: ['闪', '回合管理'],
          }),
        ],
        cardMap: { dk2: deckKill, dg2: p2Dodge },
        currentPlayerIndex: 0,
        phase: '准备',
        deck: ['dk2'],
        discardPile: [],
        processing: [],
      }),
    );
    const LH = harness.player('界廖化');

    // 触发当先,获取杀(牌堆)
    void applyAtom(harness.state, { type: '回合开始', player: 0 });
    await harness.waitForStable();
    await LH.respond('界当先', { choice: true });
    await harness.waitForStable();
    await LH.respond('界当先', { choice: true }); // 牌堆
    await harness.waitForStable();

    // 视图投影与引擎同源:turnUsage 存该张杀的 cardId(viewDistance 带牌严格匹配),
    // 枚举器把超距目标列为这张杀的可选目标,审计为空
    const view = buildView(harness.state, 0);
    expect(view.players[0]?.turnUsage?.['当先/noRangeActive']).toBe('dk2');
    resetBotActionCache();
    const skillActions = await botSkillActions(harness.state, 0);
    const slashUse = enumerateBotActions(view, 0, skillActions).find(
      (a) => a.message.skillId === '杀' && a.message.actionType === 'use' && a.message.params.cardId === 'dk2',
    );
    expect(slashUse?.validTargets).toContain(2);
    expect(auditActionEnumeration(harness.state, 0, skillActions)).toEqual([]);

    // P2 在座次2,与 P0 距离为 2(超出徒手攻击范围 1)
    // 当先杀无距离限制 → 可以指定 P2
    await LH.useCardAndTarget('杀', 'dk2', [2]);
    await harness.waitForStable();

    // 杀.use validate 通过(无距离放行生效)→ P2 进入询问闪
    // (询问闪 atom 无 requestType 字段,直接校验 atom.type)
    const P2 = harness.player('P2');
    expect(harness.state.pendingSlots.get(2)?.atom.type).toBe('询问闪');

    await P2.pass(); // P2 不闪
    await harness.waitForStable();

    // P2 受伤(杀命中)
    expect(harness.state.players[2].health).toBe(3);

    restoreAutoCompare();
  });

  // ─── 4. 触发条件不满足:其他玩家的回合开始不触发 owner 的当先 ───────────
  it('其他玩家的回合开始不触发界廖化的当先', async () => {
    await harness.setup(
      makeState({
        players: [
          mkPlayer({
            index: 0,
            name: '界廖化',
            faction: '蜀',
            skills: ['界当先', '杀', '闪', '回合管理'],
          }),
          mkPlayer({
            index: 1,
            name: 'P1',
            faction: '魏',
            skills: ['闪', '回合管理'],
          }),
        ],
        cardMap: {},
        currentPlayerIndex: 1,
        phase: '准备',
      }),
    );

    // 触发 P1 的回合开始
    void applyAtom(harness.state, { type: '回合开始', player: 1 });
    await harness.waitForStable();

    // 界廖化(player 0)的当先未触发:无 当先/confirm 询问
    expect(currentRequestType(harness.state)).not.toBe('界当先/confirm');
    // active 标志未设
    expect(harness.state.turn.vars['当先/active']).toBeUndefined();
  });

  // ─── 5. 从弃牌堆获取杀 ───────────
  it('可从弃牌堆获得杀', async () => {
    // 弃牌堆一张杀
    const discardKill = mkCard('dk3', '杀', '♥', '5');
    await harness.setup(
      makeState({
        players: [
          mkPlayer({
            index: 0,
            name: '界廖化',
            faction: '蜀',
            skills: ['界当先', '杀', '闪', '回合管理'],
          }),
          mkPlayer({
            index: 1,
            name: 'P1',
            faction: '魏',
            skills: ['闪', '回合管理'],
          }),
        ],
        cardMap: { dk3: discardKill },
        currentPlayerIndex: 0,
        phase: '准备',
        deck: [],
        discardPile: ['dk3'],
        processing: [],
      }),
    );
    const LH = harness.player('界廖化');

    void applyAtom(harness.state, { type: '回合开始', player: 0 });
    await harness.waitForStable();
    await LH.respond('界当先', { choice: true });
    await harness.waitForStable();
    // 选弃牌堆(choice=false)
    await LH.respond('界当先', { choice: false });
    await harness.waitForStable();

    // 杀已入手牌(来自弃牌堆)
    expect(harness.state.players[0].hand).toContain('dk3');
    expect(harness.state.zones.discardPile).not.toContain('dk3');
  });

  // ─── 6. 盲取:seed RNG 随机获得,而非固定第一张(2026-08-26 回归) ───────────
  // 旧实现按 zones 顺序固定取第一张杀 → 永远获得同一张牌(信息泄露 + 非随机语义)。
  // 修复后用 createRng(state.rngSeed) 盲取并写回 seed。
  it('盲取:获得 rng 选中的杀而非固定第一张,且 rngSeed 被推进写回', async () => {
    const k1 = mkCard('k1', '杀', '♠', '7');
    const k2 = mkCard('k2', '杀', '♥', '8');
    await harness.setup(
      makeState({
        players: [
          mkPlayer({
            index: 0,
            name: '界廖化',
            faction: '蜀',
            skills: ['界当先', '杀', '闪', '回合管理'],
          }),
          mkPlayer({ index: 1, name: 'P1', faction: '魏', skills: ['回合管理'] }),
        ],
        cardMap: { k1, k2 },
        currentPlayerIndex: 0,
        phase: '准备',
        deck: ['k1', 'k2'],
        discardPile: [],
        processing: [],
      }),
    );
    const LH = harness.player('界廖化');

    // 在候选 seed 中找一个使 nextInt(2)===1 的:旧实现必取 k1(zones 第一张),
    // 新实现应盲取到 k2——用例对两种实现有区分度
    let chosenSeed = -1;
    for (let s = 1; s < 10_000; s++) {
      if (createRng(s).nextInt(2) === 1) {
        chosenSeed = s;
        break;
      }
    }
    expect(chosenSeed).toBeGreaterThan(0);
    harness.state.rngSeed = chosenSeed;
    const seedBefore = harness.state.rngSeed;

    void applyAtom(harness.state, { type: '回合开始', player: 0 });
    await harness.waitForStable();
    expect(currentRequestType(harness.state)).toBe('界当先/confirm');
    await LH.respond('界当先', { choice: true });
    await harness.waitForStable();
    expect(currentRequestType(harness.state)).toBe('界当先/source');
    await LH.respond('界当先', { choice: true }); // 牌堆
    await harness.waitForStable();

    // 盲取到 k2(rng.nextInt=1),而非 zones 第一张 k1
    expect(harness.state.players[0].hand).toContain('k2');
    expect(harness.state.players[0].hand).not.toContain('k1');
    expect(harness.state.zones.deck).toEqual(['k1']);
    // seed 被消费并写回(重放确定性前提)
    expect(harness.state.rngSeed).not.toBe(seedBefore);
  });
});

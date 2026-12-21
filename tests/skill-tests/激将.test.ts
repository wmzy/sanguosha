// 激将(刘备·主公技):
//   主公技,其他蜀势力角色可以在你需要时代替你使用或打出【杀】(视为由你使用或打出)。
//
// 两种触发场景:
//   - use(主动):出牌阶段,主公请求一名蜀势力角色代替使用一张杀(指定 killTarget)。
//   - respond(响应):主公被询问杀时(决斗/南蛮入侵等),请求蜀角色代为打出杀。
//
// 实现:
//   - use action:validate(主公 + 蜀势力目标)→ execute(请求回应 → 检查处理区有杀)
//     · 出杀:杀进处理区 → 激将 execute 移杀到弃牌堆 → 指定目标 → 询问闪 → 造成伤害
//     · 不出:无效果(官方未提及原"主公摸1张"补充规则,已移除)
//   - respond action:validate(询问杀 pending + 主公 + 有蜀势力角色)
//     · 逐个询问蜀势力角色出杀(复用 杀/respondKill)
//     · 出杀:杀牌进处理区,调用方(决斗/南蛮入侵)检查处理区判断已出
//     · 全部拒绝:处理区无杀,主公承受原结算
//
// 验证:
//   1. 正面 use:蜀势力角色出杀 → 对 killTarget 造成伤害
//   2. 正面 use:蜀角色用火杀 → killTarget(藤甲)受 2 点火焰伤害(damageType 传导回归)
//   3. 正面 use:蜀势力角色不出杀 → 主公不摸牌(补充规则已移除)
//   4. 正面 respond:主公被决斗 → 激将 → 蜀角色出杀 → 主公不受伤害
//   5. 正面 respond:主公被决斗 → 激将 → 蜀角色拒绝 → 主公受伤害
//   6. 负面:非主公(ownerId≠0)不能使用
//   7. 负面:目标非蜀势力 → 拒绝
//   8. 负面:非自己回合 use → 拒绝
//   9. 负面 respond:无蜀势力角色 → 拒绝
import { describe, it, expect, beforeEach } from 'vitest';
import {
  SkillTestHarness,
  disableAutoCompare,
  makeCard,
  makePlayer as sharedMakePlayer,
  makeState,
} from '../engine-harness';
import '../../src/engine/atoms';
import { buildView } from '../../src/engine/index';
import { auditActionEnumeration } from '../../src/server/action-audit';
import { botSkillActions, enumerateBotActions, resetBotActionCache } from '../../src/server/bot';
import type { Card, Faction, GameState, PlayerState } from '../../src/engine/types';

function makePlayer(opts: {
  index: number;
  name: string;
  hand?: string[];
  skills?: string[];
  health?: number;
  maxHealth?: number;
  faction?: Faction;
}): PlayerState {
  return {
    ...sharedMakePlayer({ ...opts, character: '' }),
    faction: opts.faction,
  };
}

describe('激将', () => {
  let harness: SkillTestHarness;
  beforeEach(() => {
    harness = new SkillTestHarness();
  });

  // ─── use 正面:蜀势力角色出杀 → 造成伤害 ──────────────────────────

  it('use 正面:主公激将 → 蜀势力角色出杀 → killTarget 扣血', async () => {
    const restoreAutoCompare = disableAutoCompare();
    const slash = makeCard('k1', '杀', '♠', '7');
    const state: GameState = makeState({
      players: [
        makePlayer({ index: 0, name: 'P0', skills: ['激将'], faction: '蜀' }),
        makePlayer({ index: 1, name: 'P1', hand: ['k1'], skills: ['杀'], faction: '蜀' }),
        makePlayer({ index: 2, name: 'P2', skills: ['闪'] }),
      ],
      cardMap: { k1: slash },
      currentPlayerIndex: 0,
      phase: '出牌',
    });
    await harness.setup(state);
    const P0 = harness.player('P0');
    const P1 = harness.player('P1');
    const _P2 = harness.player('P2');

    // P0(主公)发动激将,请求 P1(蜀)出杀指定 P2
    await P0.triggerAction('激将', 'use', { target: 1, killTarget: 2 });

    // P1 被询问(激将/出杀)
    const slot = harness.state.pendingSlots.get(1);
    expect(slot?.atom.type).toBe('请求回应');
    expect((slot?.atom as { requestType?: string }).requestType).toBe('激将/出杀');

    // P1 出杀(经 激将/出杀 respond,targets 必含 killTarget=2)
    await P1.respond('激将', { cardId: 'k1', targets: [2] });

    // P2 手牌为 0 → 询问闪 skip(无 slot、无延时),直接扣血
    expect(harness.state.pendingSlots.size).toBe(0);

    // P2 扣1血
    expect(harness.state.players[2].health).toBe(3);
    // 杀进弃牌堆
    expect(harness.state.zones.discardPile).toContain('k1');
    restoreAutoCompare();
  });

  // ─── use 火杀:主公激将 → 蜀角色用火杀 → killTarget(藤甲)受 2 点火焰伤害 ──
  //    回归:修复前 use execute 手写杀结算(runDamageFlow 未传 damageType),
  //    火杀属性丢失,藤甲按普通伤害 -1 → 0 伤害。修复后走 useCard(none)
  //    → runUseFlow → 杀.resolveSlash 读 cardMap.damageType 传导。
  it('use 火杀:主公激将 → 蜀角色用火杀 → P2(藤甲)受 2 点火焰伤害', async () => {
    const restoreAutoCompare = disableAutoCompare();
    const fireSlash = { ...makeCard('k1', '杀', '♥', '5'), damageType: '火焰' as const };
    const armor: Card = {
      id: 'ar1',
      name: '藤甲',
      suit: '♠',
      color: '黑',
      rank: '2',
      type: '装备牌',
    };
    // P2 非闪填充牌(使询问闪可观察,空手会 skip)
    const p2Filler = makeCard('f2', '杀', '♠', '3');
    const state: GameState = makeState({
      players: [
        makePlayer({ index: 0, name: 'P0', skills: ['激将'], faction: '蜀' }),
        makePlayer({
          index: 1,
          name: 'P1',
          hand: [fireSlash.id],
          skills: ['杀'],
          faction: '蜀',
        }),
        makePlayer({ index: 2, name: 'P2', hand: [p2Filler.id], skills: ['闪', '藤甲'] }),
      ],
      cardMap: { k1: fireSlash, ar1: armor, f2: p2Filler },
      currentPlayerIndex: 0,
      phase: '出牌',
    });
    // P2 装备藤甲(火焰伤害 +1,普通伤害 -1)
    state.players[2].equipment = { 防具: 'ar1' };
    await harness.setup(state);
    const P0 = harness.player('P0');
    const P1 = harness.player('P1');
    const P2 = harness.player('P2');

    const before = harness.state.players[2].health;

    await P0.triggerAction('激将', 'use', { target: 1, killTarget: 2 });
    // P1 用火杀响应(经 激将/出杀 respond,targets 必含 killTarget=2)
    P1.expectPending('请求回应');
    await P1.respond('激将', { cardId: 'k1', targets: [2] });
    // P2 被询问闪 → 不闪
    P2.expectPending('询问闪');
    await P2.pass();

    // 藤甲对火焰伤害 +1 → P2 受 2 点火焰伤害(修复前 damageType 丢失 → 藤甲按普通伤害 -1 → 0 伤害)
    expect(harness.state.players[2].health).toBe(before - 2);
    expect(harness.state.zones.discardPile).toContain('k1');
    restoreAutoCompare();
  });

  // ─── use 正面:蜀势力角色不出杀 → 主公不摸牌(补充规则已移除) ────

  it('use 正面:蜀势力角色不出杀 → 主公不摸牌(补充规则已移除)', async () => {
    const slash = makeCard('k1', '杀', '♠', '7');
    const state: GameState = makeState({
      players: [
        makePlayer({ index: 0, name: 'P0', skills: ['激将'], faction: '蜀' }),
        makePlayer({ index: 1, name: 'P1', hand: ['k1'], skills: ['杀'], faction: '蜀' }),
        makePlayer({ index: 2, name: 'P2', skills: [] }),
      ],
      cardMap: { k1: slash },
      currentPlayerIndex: 0,
      phase: '出牌',
    });
    await harness.setup(state);
    const P0 = harness.player('P0');
    const P1 = harness.player('P1');

    const handBefore = harness.state.players[0].hand.length;
    await P0.triggerAction('激将', 'use', { target: 1 });

    // P1 被询问但不出杀
    const slot = harness.state.pendingSlots.get(1);
    expect(slot?.atom.type).toBe('请求回应');

    await P1.pass(); // 不出杀

    // 官方:不出杀时无效果,主公不摸牌(原"摸1张"补充规则已移除)
    expect(harness.state.players[0].hand.length).toBe(handBefore);
    // P1 的杀未消耗
    expect(harness.state.players[1].hand).toContain('k1');
  });

  // ─── respond 正面:主公被决斗 → 激将 → 蜀角色出杀 → 主公不受伤害 ──
  // (响应型代打场景:官方「你需要时」覆盖决斗/南蛮入侵等需要打出杀的场景)

  it('respond 正面:主公被决斗 → 激将 → 蜀角色出杀 → 主公不受伤害', async () => {
    const restoreAutoCompare = disableAutoCompare();
    const duel: Card = {
      id: 'jd1',
      name: '决斗',
      suit: '♠',
      color: '黑',
      rank: 'A',
      type: '锦囊牌',
    };
    const slash = makeCard('k1', '杀', '♠', '5');
    const state: GameState = makeState({
      players: [
        // P0 = 主公刘备(有激将,无杀)
        makePlayer({ index: 0, name: 'P0', skills: ['激将'], faction: '蜀' }),
        // P1 = 蜀势力角色(有杀)
        makePlayer({
          index: 1,
          name: 'P1',
          hand: ['k1'],
          skills: ['杀'],
          faction: '蜀',
        }),
        // P2 = 决斗发起者(无杀,会输掉决斗)
        makePlayer({ index: 2, name: 'P2', hand: ['jd1'], skills: ['决斗'], faction: '魏' }),
      ],
      cardMap: { jd1: duel, k1: slash },
      currentPlayerIndex: 2,
      // P2 回合
      phase: '出牌',
    });
    await harness.setup(state);
    const P0 = harness.player('P0');
    const P1 = harness.player('P1');
    const P2 = harness.player('P2');

    // P2 对 P0 出决斗(P0 是目标,先手出杀)
    await P2.useCardAndTarget('决斗', 'jd1', [0]);
    await harness.waitForStable();

    // 无懈可击窗口(broadcast)→ pass
    const slot0 = [...harness.state.pendingSlots.values()][0];
    expect(slot0?.atom.type).toBe('请求回应');
    await P0.pass();
    await harness.waitForStable();

    // P0 被询问杀(决斗目标先手)
    P0.expectPending('询问杀');

    // P0 发动激将 respond
    await P0.respond('激将', {});
    await harness.waitForStable();

    // P1(蜀势力)被询问是否出杀
    const p1Slot = harness.state.pendingSlots.get(1);
    expect(p1Slot?.atom.type).toBe('请求回应');
    expect((p1Slot?.atom as { requestType?: string }).requestType).toBe('杀/respondKill');

    // P1 出杀(代打,杀牌移入处理区)
    await P1.respond('杀', { cardId: 'k1' });
    await harness.waitForStable();

    // 决斗结算:P0 出了杀(经激将),轮到 P2 出杀
    // P2 手牌已空 → 询问杀 skip(无 slot、无延时),P2 输决斗直接扣血
    expect(harness.state.pendingSlots.size).toBe(0);
    await harness.waitForStable();

    // 决斗结算:P2 输,扣 1 血;P0(主公)未受伤
    expect(harness.state.players[0].health).toBe(4);
    expect(harness.state.players[2].health).toBe(3);
    // 杀进弃牌堆(决斗消耗)
    expect(harness.state.zones.discardPile).toContain('k1');
    // P1 的杀已消耗
    expect(harness.state.players[1].hand).not.toContain('k1');
    restoreAutoCompare();
  });

  // ─── respond 正面:主公被决斗 → 激将 → 蜀角色拒绝 → 主公受伤 ───

  it('respond 正面:主公被决斗 → 激将 → 蜀角色拒绝 → 主公受伤', async () => {
    const restoreAutoCompare = disableAutoCompare();
    const duel: Card = {
      id: 'jd1',
      name: '决斗',
      suit: '♠',
      color: '黑',
      rank: 'A',
      type: '锦囊牌',
    };
    const slash = makeCard('k1', '杀', '♠', '5');
    const state: GameState = makeState({
      players: [
        makePlayer({ index: 0, name: 'P0', skills: ['激将'], faction: '蜀' }),
        makePlayer({
          index: 1,
          name: 'P1',
          hand: ['k1'],
          skills: ['杀'],
          faction: '蜀',
        }),
        makePlayer({ index: 2, name: 'P2', hand: ['jd1'], skills: ['决斗'], faction: '魏' }),
      ],
      cardMap: { jd1: duel, k1: slash },
      currentPlayerIndex: 2,
      phase: '出牌',
    });
    await harness.setup(state);
    const P0 = harness.player('P0');
    const P1 = harness.player('P1');
    const P2 = harness.player('P2');

    await P2.useCardAndTarget('决斗', 'jd1', [0]);
    await harness.waitForStable();

    // 无懈可击窗口 → pass
    await P0.pass();
    await harness.waitForStable();

    P0.expectPending('询问杀');
    await P0.respond('激将', {});
    await harness.waitForStable();

    // P1 被询问但拒绝出杀
    const p1Slot = harness.state.pendingSlots.get(1);
    expect(p1Slot?.atom.type).toBe('请求回应');
    await P1.pass(); // 拒绝代打出杀
    await harness.waitForStable();

    // 无人代打杀 → 决斗中 P0 没出杀 → P0 输,扣 1 血
    expect(harness.state.players[0].health).toBe(3);
    // P1 的杀未消耗
    expect(harness.state.players[1].hand).toContain('k1');
    // P2 未受伤
    expect(harness.state.players[2].health).toBe(4);
    restoreAutoCompare();
  });

  // ─── 负面:非主公不能使用激将 ─────────────────────────────────

  it('负面:非主公(ownerId≠0)使用激将 → 拒绝', async () => {
    const slash = makeCard('k1', '杀', '♠', '7');
    const state: GameState = makeState({
      players: [
        makePlayer({ index: 0, name: 'P0', skills: [] }),
        makePlayer({
          index: 1,
          name: 'P1',
          hand: ['k1'],
          skills: ['激将', '杀'],
          faction: '蜀',
        }),
        makePlayer({ index: 2, name: 'P2', skills: [], faction: '蜀' }),
      ],
      cardMap: { k1: slash },
      currentPlayerIndex: 1,
      // P1 的回合
      phase: '出牌',
    });
    await harness.setup(state);
    const P1 = harness.player('P1');

    // P1(index=1)不是主公 → 拒绝
    await P1.expectRejected({
      skillId: '激将',
      actionType: 'use',
      params: { target: 2, killTarget: 0 },
    });
  });

  // ─── 负面:目标非蜀势力 → 拒绝 ────────────────────────────────

  it('负面:目标非蜀势力(魏)→ 拒绝', async () => {
    const state: GameState = makeState({
      players: [
        makePlayer({ index: 0, name: 'P0', skills: ['激将'], faction: '蜀' }),
        makePlayer({ index: 1, name: 'P1', skills: ['杀'], faction: '魏' }),
        makePlayer({ index: 2, name: 'P2', skills: [] }),
      ],
      cardMap: {},
      currentPlayerIndex: 0,
      phase: '出牌',
    });
    await harness.setup(state);
    const P0 = harness.player('P0');

    // P1 是魏势力 → 拒绝
    await P0.expectRejected({
      skillId: '激将',
      actionType: 'use',
      params: { target: 1, killTarget: 2 },
    });
  });

  it('负面:蜀势力目标无手牌 → 拒绝(无牌可代出杀,与 mount.targetFilter handCount 同源)', async () => {
    const state: GameState = makeState({
      players: [
        makePlayer({ index: 0, name: 'P0', skills: ['激将'], faction: '蜀' }),
        makePlayer({ index: 1, name: 'P1', skills: ['杀'], faction: '蜀' }), // 无手牌
        makePlayer({ index: 2, name: 'P2', skills: [] }),
      ],
      cardMap: {},
      currentPlayerIndex: 0,
      phase: '出牌',
    });
    await harness.setup(state);
    const P0 = harness.player('P0');

    await P0.expectRejected({
      skillId: '激将',
      actionType: 'use',
      params: { target: 1, killTarget: 2 },
    });
  });

  // ─── 负面:非自己回合 use → 拒绝 ──────────────────────────────

  it('负面:非自己回合使用激将 use → 拒绝', async () => {
    const state: GameState = makeState({
      players: [
        makePlayer({ index: 0, name: 'P0', skills: ['激将'], faction: '蜀' }),
        makePlayer({ index: 1, name: 'P1', skills: ['杀'], faction: '蜀' }),
        makePlayer({ index: 2, name: 'P2', skills: [] }),
      ],
      cardMap: {},
      currentPlayerIndex: 1,
      // P1 的回合
      phase: '出牌',
    });
    await harness.setup(state);
    const P0 = harness.player('P0');

    await P0.expectRejected({
      skillId: '激将',
      actionType: 'use',
      params: { target: 1, killTarget: 2 },
    });
  });

  // ─── 负面 respond:无蜀势力角色 → 拒绝 ────────────────────────

  it('负面 respond:主公被决斗但无蜀势力角色 → 激将 respond 被拒绝', async () => {
    const duel: Card = {
      id: 'jd1',
      name: '决斗',
      suit: '♠',
      color: '黑',
      rank: 'A',
      type: '锦囊牌',
    };
    const state: GameState = makeState({
      players: [
        // P0 = 主公刘备,有激将
        makePlayer({ index: 0, name: 'P0', skills: ['激将'], faction: '蜀' }),
        // P1 = 魏势力(非蜀,虽有杀但不能被激将)
        makePlayer({
          index: 1,
          name: 'P1',
          hand: ['k1'],
          skills: ['杀'],
          faction: '魏',
        }),
        makePlayer({ index: 2, name: 'P2', hand: ['jd1'], skills: ['决斗'] }),
      ],
      cardMap: { jd1: duel, k1: makeCard('k1', '杀', '♠', '5') },
      currentPlayerIndex: 2,
      phase: '出牌',
    });
    await harness.setup(state);
    const P0 = harness.player('P0');
    const P2 = harness.player('P2');

    await P2.useCardAndTarget('决斗', 'jd1', [0]);
    await harness.waitForStable();

    // 无懈可击窗口 → pass
    await P0.pass();
    await harness.waitForStable();

    // P0 被询问杀
    P0.expectPending('询问杀');

    // P0 尝试激将 respond → 被拒绝(无蜀势力角色)
    await P0.expectRejected({
      skillId: '激将',
      actionType: 'respond',
      params: {},
    });

    // 激将被拒后,询问杀仍在 → P0 pass,承受决斗伤害
    await P0.pass();
    await harness.waitForStable();
    expect(harness.state.players[0].health).toBe(3);
  });

  // ─── 枚举契约回归:回应目标候选须在回应者攻击范围内 ────────────────────
  // 旧实现 targetFilter 只查「非自己」:四座次下回应者座次 2 徒手,候选按座次序
  // 首个是座次 0(距离 2 > 攻击范围 1)→ 枚举出 激将:respond {targets:[0]} 必被
  // validate 拒「目标不在攻击范围内」。修复:发起 请求回应 时按回应者
  // inAttackRange(state, seat, t, cardId) 同源算好 candidatesByCard(可序列化),
  // 枚举器预填的合法目标原样提交必被接受。
  it('枚举契约(回归):回应目标候选按回应者攻击范围过滤,枚举出的动作必被接受', async () => {
    const slash = makeCard('k1', '杀', '♠', '7');
    const state: GameState = makeState({
      players: [
        makePlayer({ index: 0, name: 'P0', skills: ['激将'], faction: '蜀' }),
        makePlayer({ index: 1, name: 'P1', skills: [], faction: '吴' }),
        makePlayer({ index: 2, name: 'P2', hand: ['k1'], skills: [], faction: '蜀' }),
        makePlayer({ index: 3, name: 'P3', skills: [], faction: '吴' }),
      ],
      cardMap: { k1: slash },
      currentPlayerIndex: 0,
      phase: '出牌',
    });
    await harness.setup(state);
    const P0 = harness.player('P0');
    await P0.triggerAction('激将', 'use', { target: 2 });

    resetBotActionCache();
    const skillActions = await botSkillActions(harness.state, 2);
    const view = buildView(harness.state, 2);
    const actions = enumerateBotActions(view, 2, skillActions).filter(
      (a) => a.message.skillId === '激将' && a.message.actionType === 'respond',
    );
    expect(actions.length).toBeGreaterThan(0);
    // 座次 0 距回应者 2 为 2(徒手范围 1)→ 不得成为候选
    for (const a of actions) {
      expect(a.message.params.targets).not.toContain(0);
      expect(a.message.params.cardId).toBe('k1');
    }
    expect(auditActionEnumeration(harness.state, 2, skillActions)).toEqual([]);

    // 合法路径端到端:按枚举出的动作回应 → 杀命中合法目标(座次 1,距离 1)
    const first = actions[0];
    await harness.player('P2').respond('激将', first.message.params);
    await harness.waitForStable();
    expect(harness.state.players[1].health).toBe(3);
  });

  it('枚举契约(回归):无手牌的蜀势力角色不作为激将 use 目标(与 validate 同源)', async () => {
    // 回归背景:无手牌目标被选中后请求回应直接 skip(preResolve),局面无任何变化 →
    // 贪心反复选激将(契约测试 policyLoops 实测 36 次循环回避)。validate 与 targetFilter
    // 同在 handCount/hand.length > 0 处收窄,枚举器不再列出指向无手牌盟友的动作。
    const state: GameState = makeState({
      players: [
        makePlayer({ index: 0, name: 'P0', skills: ['激将', '回合管理'], faction: '蜀' }),
        makePlayer({ index: 1, name: 'P1', skills: [], faction: '蜀' }), // 无手牌
        makePlayer({ index: 2, name: 'P2', hand: ['k1'], skills: [], faction: '蜀' }),
        makePlayer({ index: 3, name: 'P3', skills: [], faction: '魏' }),
      ],
      cardMap: { k1: makeCard('k1', '杀', '♠', '7') },
      currentPlayerIndex: 0,
      phase: '出牌',
    });
    await harness.setup(state);
    resetBotActionCache();
    const skillActions = await botSkillActions(harness.state, 0);
    const actions = enumerateBotActions(buildView(harness.state, 0), 0, skillActions).filter(
      (a) => a.message.skillId === '激将' && a.message.actionType === 'use',
    );
    const targets = actions.map(
      (a) => (a.message.params as { target?: number; targets?: number[] }).target,
    );
    expect(targets).toContain(2);
    expect(targets).not.toContain(1);
    expect(auditActionEnumeration(harness.state, 0, skillActions)).toEqual([]);

    // 列出的目标原样提交被引擎接受(P2 被请求代出杀)
    await harness.player('P0').triggerAction('激将', 'use', { target: 2 });
    expect(harness.state.pendingSlots.has(2)).toBe(true);
  });
});

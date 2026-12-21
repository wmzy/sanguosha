// 界挑衅(界姜维)行为测试(界限突破版):
// 核心差异(相对标挑衅 src/engine/skills/挑衅.ts):
//   1. 每阶段限两次(标版限一次)
//   2. 目标必须"出杀 + 此杀对姜维造成伤害"才免于被弃;出杀但被闪抵消仍要被弃
//
// 用例:
//   1. 目标出杀 + 姜维不出闪(受伤)→ 免于被弃(同标版)
//   2. 目标用火杀响应 + 姜维(藤甲)→ 受 2 点火焰伤害(damageType 传导回归)
//   3. 目标出杀 + 姜维出闪(未受伤)→ 关键差异:仍弃目标一张牌
//   4. 目标无杀不出 → 弃其一张牌(同标版)
//   5. 本阶段限两次:第二次发动可执行,第三次被拒绝
//   6. validate:不能选自己
import { describe, it, expect, beforeEach } from 'vitest';
import { SkillTestHarness, cardMaker, makeState, makePlayer as sharedMakePlayer } from '../engine-harness';
import '../../src/engine/atoms';
import { buildView } from '../../src/engine/index';
import { auditActionEnumeration } from '../../src/server/action-audit';
import { botSkillActions, enumerateBotActions, resetBotActionCache } from '../../src/server/bot';
import type { Card, GameState, PlayerState } from '../../src/engine/types';

const makePlayer = (o: Parameters<typeof sharedMakePlayer>[0]): PlayerState =>
  sharedMakePlayer({ character: '反', ...o });

const mkCard = cardMaker({ suit: '♠', type: '基本牌' });

function build(opts?: {
  p0Hand?: string[];
  p0Skills?: string[];
  p1Hand?: string[];
  extraCards?: Record<string, Card>;
}): GameState {
  const cards: Record<string, Card> = { ...opts?.extraCards };
  return makeState({
    players: [
      {
        index: 0,
        name: '界姜维',
        character: '界姜维',
        health: 4,
        maxHealth: 4,
        alive: true,
        hand: opts?.p0Hand ?? [],
        equipment: {},
        skills: opts?.p0Skills ?? ['界挑衅'],
        vars: {},
        marks: [],
        pendingTricks: [],
        tags: [],
        judgeZone: [],
      },
      {
        index: 1,
        name: 'P1',
        character: '反',
        health: 4,
        maxHealth: 4,
        alive: true,
        hand: opts?.p1Hand ?? [],
        equipment: {},
        skills: ['杀'],
        vars: {},
        marks: [],
        pendingTricks: [],
        tags: [],
        judgeZone: [],
      },
    ],
    cardMap: cards,
    currentPlayerIndex: 0,
    phase: '出牌',
  });
}

describe('界挑衅', () => {
  let harness: SkillTestHarness;
  beforeEach(() => {
    harness = new SkillTestHarness();
  });

  it('目标出杀 + 姜维不出闪 → 姜维受伤,免于被弃(同标版行为)', async () => {
    const kill = mkCard('k1', '杀', '♠', '7');
    const extra = mkCard('e1', '闪', '♥', '3'); // 目标另有一张闪(不被弃,因免于被弃)
    const jwShan = mkCard('jws', '闪', '♦', '2'); // 姜维含闪:走 normal 询问闪(pass=不出闪)
    await harness.setup(
      build({
        p0Skills: ['界挑衅', '闪'],
        p0Hand: [jwShan.id],
        p1Hand: [kill.id, extra.id],
        extraCards: { k1: kill, e1: extra, jws: jwShan },
      }),
    );
    const P0 = harness.player('界姜维');
    const P1 = harness.player('P1');
    const handBefore = harness.state.players[1].hand.length; // 2

    await P0.triggerAction('界挑衅', 'use', { target: 1 });
    P1.expectPending('请求回应');
    await P1.respond('界挑衅', { cardId: 'k1', target: 0 });
    // 杀结算:姜维被询问闪 → 不出闪
    P0.expectPending('询问闪');
    await P0.pass();

    expect(harness.state.players[0].health).toBe(3); // 受 1 点伤害
    expect(harness.state.zones.discardPile).toContain('k1'); // 杀进弃牌堆
    // 关键:出杀+造成伤害 → 免于被弃,目标手牌不减少(除已出的杀)
    expect(harness.state.players[1].hand.length).toBe(handBefore - 1); // 仅扣掉出的杀
    expect(harness.state.players[1].hand).toContain('e1'); // 闪未被弃
  });

  // ─── 火杀响应界挑衅 → 姜维(藤甲)受 2 点火焰伤害(damageType 不丢失) ────
  //    回归:修复前 use execute 手写杀结算(runDamageFlow 未传 damageType),
  //    火杀属性丢失,藤甲按普通伤害 -1 → 0 伤害。修复后走 useCard(none)
  //    → runUseFlow → 杀.resolveSlash 读 cardMap.damageType 传导。
  it('目标用火杀响应界挑衅 → 姜维(藤甲)受 2 点火焰伤害', async () => {
    const fireSlash = { ...mkCard('k1', '杀', '♥', '5'), damageType: '火焰' as const };
    // 姜维非闪填充牌(使询问闪可观察,空手会 skip)
    const jwFiller = mkCard('jf', '杀', '♠', '2');
    const armor = mkCard('ar1', '藤甲', '♠', '2', '装备牌');
    const state = build({
      p0Skills: ['界挑衅', '藤甲'],
      p0Hand: [jwFiller.id],
      p1Hand: [fireSlash.id],
      extraCards: { k1: fireSlash, jf: jwFiller, ar1: armor },
    });
    // 姜维装备藤甲 + 注册藤甲技能(火焰伤害 +1,普通伤害 -1)
    state.players[0].equipment = { 防具: 'ar1' };
    await harness.setup(state);
    const P0 = harness.player('界姜维');
    const P1 = harness.player('P1');

    const before = harness.state.players[0].health;

    await P0.triggerAction('界挑衅', 'use', { target: 1 });
    // P1 用火杀响应(目标固定=姜维=0),经 界挑衅/出杀 respond
    P1.expectPending('请求回应');
    await P1.respond('界挑衅', { cardId: 'k1', target: 0 });
    // 姜维被询问闪 → 不闪
    P0.expectPending('询问闪');
    await P0.pass();

    // 藤甲对火焰伤害 +1 → 姜维受 2 点火焰伤害(修复前 damageType 丢失 → 藤甲按普通伤害 -1 → 0 伤害)
    expect(harness.state.players[0].health).toBe(before - 2);
    // 火杀进弃牌堆
    expect(harness.state.zones.discardPile).toContain('k1');
  });

  it('目标出杀 + 姜维出闪(未受伤)→ 关键差异:仍弃目标一张牌', async () => {
    const kill = mkCard('k1', '杀', '♠', '7');
    const extra = mkCard('e1', '桃', '♥', '3'); // 目标另一张牌(应被弃)
    const shan = mkCard('s0', '闪', '♦', '2'); // 姜维手中闪
    await harness.setup(
      build({
        p0Skills: ['界挑衅', '闪'],
        p0Hand: [shan.id],
        p1Hand: [kill.id, extra.id],
        extraCards: { k1: kill, e1: extra, s0: shan },
      }),
    );
    const P0 = harness.player('界姜维');
    const P1 = harness.player('P1');

    await P0.triggerAction('界挑衅', 'use', { target: 1 });
    P1.expectPending('请求回应');
    await P1.respond('界挑衅', { cardId: 'k1', target: 0 });
    // 杀结算:姜维被询问闪 → 出闪
    P0.expectPending('询问闪');
    await P0.respond('闪', { cardId: 's0' });

    // 关键差异:虽然目标出了杀,但未造成伤害 → 姜维仍弃其一张牌
    P0.expectPending('请求回应');
    await P0.respond('界挑衅', { zone: 'hand', handIndex: 0 });

    expect(harness.state.players[0].health).toBe(4); // 闪抵消,未受伤
    expect(harness.state.zones.discardPile).toContain('k1'); // 杀进弃牌堆
    expect(harness.state.zones.discardPile).toContain('s0'); // 闪进弃牌堆
    // 目标手牌减少 1(被弃):原 [k1,e1]→出 k1 后 [e1]→被弃 e1 后 []
    expect(harness.state.players[1].hand.length).toBe(0);
    expect(harness.state.zones.discardPile).toContain('e1');
  });

  it('目标无杀不出 → 姜维弃其一张牌(同标版)', async () => {
    const shan = mkCard('s1', '闪', '♥', '5');
    await harness.setup(build({ p1Hand: [shan.id], extraCards: { s1: shan } }));
    const P0 = harness.player('界姜维');
    const P1 = harness.player('P1');

    await P0.triggerAction('界挑衅', 'use', { target: 1 });
    P1.expectPending('请求回应');
    await P1.pass(); // 无杀
    P0.expectPending('请求回应');
    await P0.respond('界挑衅', { zone: 'hand', handIndex: 0 });

    expect(harness.state.players[1].hand).not.toContain('s1');
    expect(harness.state.players[1].hand.length).toBe(0);
    expect(harness.state.zones.discardPile).toContain('s1');
    expect(harness.state.players[0].health).toBe(4);
  });

  it('本阶段限两次:第二次可执行,第三次被拒绝', async () => {
    const kill1 = mkCard('k1', '杀', '♠', '7');
    const kill2 = mkCard('k2', '杀', '♣', '8');
    const extra = mkCard('e1', '桃', '♥', '3');
    await harness.setup(
      build({
        p1Hand: [kill1.id, kill2.id, extra.id],
        extraCards: { k1: kill1, k2: kill2, e1: extra },
      }),
    );
    const P0 = harness.player('界姜维');
    const P1 = harness.player('P1');

    // 第一次:目标出杀 + 姜维不闪 → 受伤,免于被弃
    await P0.triggerAction('界挑衅', 'use', { target: 1 });
    await P1.respond('界挑衅', { cardId: 'k1', target: 0 });
    await P0.pass();
    expect(harness.state.players[0].health).toBe(3);

    // 第二次:仍可执行(本阶段限两次)
    await P0.triggerAction('界挑衅', 'use', { target: 1 });
    await P1.respond('界挑衅', { cardId: 'k2', target: 0 });
    await P0.pass();
    expect(harness.state.players[0].health).toBe(2);

    // 第三次:被拒绝(已达上限 2 次)
    await P0.expectRejected({
      skillId: '界挑衅',
      actionType: 'use',
      params: { target: 1 },
    });
  });

  it('validate:不能选择自己为目标', async () => {
    await harness.setup(build());
    const P0 = harness.player('界姜维');
    await P0.expectRejected({
      skillId: '界挑衅',
      actionType: 'use',
      params: { target: 0 },
    });
  });

  // ─── 枚举契约回归:targetFilter 必须与引擎 validate 同判据(strict) ──────────
  //    引擎 validate 用 inAttackRange(state, target, ownerId)(不传 cardId):攻击范围豁免器
  //    (界武圣 方片杀)在无牌上下文一律 false → 超距目标必被拒「目标无法用杀攻击到你」。
  //    旧 targetFilter 的 viewCanAttack(view.players, t, me) 无牌宽松放行(skillHeld 界武圣
  //    激活即 true)→ 把距离 2 的界关羽列为合法目标,提交必被拒。
  //    修复:targetFilter 传 { strict: true } 与引擎同源。
  it('枚举契约(回归):有攻击范围豁免技能但无牌时不列为目标(与 validate 同源)', async () => {
    const kill = mkCard('k1', '杀', '♠', '7');
    const state = makeState({
      players: [
        makePlayer({ index: 0, name: '界姜维', character: '界姜维', skills: ['界挑衅', '回合管理'] }),
        makePlayer({ index: 1, name: 'P1', hand: [kill.id], skills: ['杀'] }),
        makePlayer({ index: 2, name: '界关羽', character: '界关羽', skills: ['界武圣'] }),
        makePlayer({ index: 3, name: 'P3', skills: ['杀'] }),
      ],
      cardMap: { k1: kill },
      currentPlayerIndex: 0,
      phase: '出牌',
    });
    await harness.setup(state);
    const P0 = harness.player('界姜维');

    resetBotActionCache();
    const skillActions = await botSkillActions(harness.state, 0);
    const view = buildView(harness.state, 0);
    const useActions = enumerateBotActions(view, 0, skillActions).filter(
      (a) => a.message.skillId === '界挑衅' && a.message.actionType === 'use',
    );
    expect(useActions.length).toBeGreaterThan(0);
    // 座次 2(界关羽,距离 2)有界武圣豁免但无牌上下文 → 不列入;座次 1/3(距离 1)仍合法
    const targets = useActions.flatMap((a) => a.validTargets);
    expect(targets).toContain(1);
    expect(targets).toContain(3);
    expect(targets).not.toContain(2);
    expect(auditActionEnumeration(harness.state, 0, skillActions)).toEqual([]);

    // 合法路径端到端:按枚举出的合法目标(座次 1)发动 → 目标出杀 → 姜维受伤,免于被弃
    await P0.triggerAction('界挑衅', 'use', { target: 1 });
    await harness.player('P1').respond('界挑衅', { cardId: 'k1', target: 0 });
    expect(harness.state.players[0].health).toBe(3);
  });
});

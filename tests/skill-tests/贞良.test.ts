// tests/skill-tests/贞良.test.ts
// 贞良(卢植·转换技·阳)枚举漂移回归:
//   阳「弃置一张与'任'颜色相同的牌,对攻击范围内一名角色造成1点伤害」。
//   「与任同色」是 view 态判据(任的颜色随明任变化),此前单一 `use` action 的
//   静态 cardFilter 写成 () => true → 枚举器把异色手牌也枚举成贞良动作,引擎
//   validate 必拒「必须弃置一张与"任"颜色相同的牌」;且 `use` 与装备通用 use
//   同名还会抢占装备牌的主动出牌主 action。
//   修复:按声明颜色注册独立 action(use:红 / use:黑,沿用声明型转化技把声明编码
//   进 actionType 的做法):cardFilter 静态限定牌色、activeWhen 判「任颜色 === 声明
//   颜色」与 validate 同源。
//   断言:(a) 只枚举与任同色的手牌,异色牌不被枚举(use:红/use:黑 互斥);
//         (b) auditActionEnumeration 零漂移(枚举动作全部过 validateClientMessage);
//         (c) 枚举出的动作原样提交被引擎接受(照常造成伤害并翻阴);
//         (d) 声明颜色与任不符 / 弃异色牌 仍被拒绝(不是靠放宽 validate)。
import { describe, it, expect, beforeEach } from 'vitest';
import { SkillTestHarness, cardMaker, makePlayer, makeState } from '../engine-harness';
import '../../src/engine/atoms';
import { setSkillModuleOverride } from '../../src/engine/skills/lifecycle';
import 贞良Mod from '../../src/engine/skills/贞良';
import { buildView } from '../../src/engine/index';
import { auditActionEnumeration } from '../../src/server/action-audit';
import { botSkillActions, enumerateBotActions, resetBotActionCache } from '../../src/server/bot';
import type { Card, GameState } from '../../src/engine/types';

setSkillModuleOverride('贞良', async () => 贞良Mod);

const REN_MARK_ID = '明任/任';
const makeCard = cardMaker({ type: '基本牌' });

function makeZhenliangState(renCardId: 'renR' | 'renB', hand: string[]): GameState {
  const cardMap: Record<string, Card> = {
    renR: makeCard('renR', '杀', '♥', '5'),
    renB: makeCard('renB', '闪', '♠', '5'),
    r1: makeCard('r1', '杀', '♦', '7'), // 红
    b1: makeCard('b1', '闪', '♠', '2'), // 黑
  };
  return makeState({
    players: [
      makePlayer({
        index: 0,
        name: 'P0',
        character: '卢植',
        hand,
        skills: ['贞良', '回合管理'],
        marks: [{ id: REN_MARK_ID, scope: 0, payload: { cardId: renCardId } }],
      }),
      makePlayer({ index: 1, name: 'P1', character: '张飞', health: 4, maxHealth: 4 }),
    ],
    cardMap,
    currentPlayerIndex: 0,
    phase: '出牌',
  });
}

/** 与运行期审计同源:buildView → 无头枚举 → auditActionEnumeration。 */
async function enumerateZhenliang(harness: SkillTestHarness, state: GameState) {
  await harness.setup(state);
  resetBotActionCache();
  const skillActions = await botSkillActions(harness.state, 0);
  const actions = enumerateBotActions(buildView(harness.state, 0), 0, skillActions);
  const drifts = auditActionEnumeration(harness.state, 0, skillActions);
  const zhenliang = actions.filter((a) => a.message.skillId === '贞良');
  return { actions, drifts, zhenliang };
}

describe('贞良(阳)枚举漂移回归', () => {
  let harness: SkillTestHarness;

  beforeEach(() => {
    harness = new SkillTestHarness();
  });

  it('目标过滤与引擎同源(严格、不带牌):攻击范围外的目标不枚举,即使视图里有按牌面豁免的状态', async () => {
    // 回归背景:targetFilter 调 viewCanAttack 不带牌 → 宽松模式「激活即放行」;引擎 inAttackRange 不带牌
    // 不应用任何按牌面豁免。攻击者身上有成略/界武圣这类按牌面豁免时,视图会把范围外目标列为可选而被引擎拒。
    const cardMap: Record<string, Card> = {
      renR: makeCard('renR', '杀', '♥', '5'),
      r1: makeCard('r1', '杀', '♦', '7'), // 红
    };
    // 4 人局:P0 到 P2 距离 2(徒手攻击范围 1)
    const state = makeState({
      players: [
        makePlayer({
          index: 0,
          name: 'P0',
          character: '卢植',
          hand: ['r1'],
          skills: ['贞良', '回合管理'],
          marks: [{ id: REN_MARK_ID, scope: 0, payload: { cardId: 'renR' } }],
        }),
        makePlayer({ index: 1, name: 'P1', character: '张飞', health: 4, maxHealth: 4 }),
        makePlayer({ index: 2, name: 'P2', character: '曹操', health: 4, maxHealth: 4 }),
        makePlayer({ index: 3, name: 'P3', character: '刘备', health: 4, maxHealth: 4 }),
      ],
      cardMap,
      currentPlayerIndex: 0,
      phase: '出牌',
    });
    // 视图里的按牌面距离豁免(成略弃过 ♣):只对 ♣ 牌生效,对「造成伤害」的目标判定不应放行
    state.turn.vars['成略/suits'] = ['♣'];
    state.turn.vars['__view/0/成略/suits'] = ['♣'];
    const { drifts, zhenliang } = await enumerateZhenliang(harness, state);
    expect(drifts).toEqual([]);
    expect(zhenliang.length).toBeGreaterThan(0);
    for (const a of zhenliang) {
      expect(a.validTargets).not.toContain(2);
      expect(a.validTargets).toContain(1);
    }
  });

  it('任=红:只枚举红牌为 use:红(黑牌不枚举),审计零漂移,枚举动作原样提交被接受', async () => {
    const { drifts, zhenliang } = await enumerateZhenliang(
      harness,
      makeZhenliangState('renR', ['r1', 'b1']),
    );
    expect(drifts).toEqual([]);
    expect(zhenliang).toHaveLength(1);
    const action = zhenliang[0].message;
    expect(action.actionType).toBe('use:红');
    expect(action.params).toMatchObject({ cardId: 'r1' });
    // 异色牌 b1 不再被枚举为贞良动作
    expect(zhenliang.some((a) => (a.message.params as { cardId?: string }).cardId === 'b1')).toBe(
      false,
    );

    // 原样提交枚举出的动作:照常造成 1 点伤害、弃红牌、翻阴
    await harness
      .player('P0')
      .triggerAction(action.skillId, action.actionType, action.params);
    await harness.waitForStable();
    expect(harness.state.players[1].health).toBe(3);
    expect(harness.state.players[0].hand).toEqual(['b1']);
    expect(harness.state.players[0].vars['贞良/usedThisTurn']).toBe(true);
    expect(harness.state.players[0].vars['贞良/态']).toBe('阴');
  });

  it('任=黑:只枚举黑牌为 use:黑(红牌不枚举),审计零漂移', async () => {
    const { drifts, zhenliang } = await enumerateZhenliang(
      harness,
      makeZhenliangState('renB', ['r1', 'b1']),
    );
    expect(drifts).toEqual([]);
    expect(zhenliang).toHaveLength(1);
    const action = zhenliang[0].message;
    expect(action.actionType).toBe('use:黑');
    expect(action.params).toMatchObject({ cardId: 'b1' });
    expect(zhenliang.some((a) => (a.message.params as { cardId?: string }).cardId === 'r1')).toBe(
      false,
    );
  });

  it('任=红且手牌只有黑牌:不枚举任何贞良动作,审计零漂移', async () => {
    const { drifts, zhenliang } = await enumerateZhenliang(
      harness,
      makeZhenliangState('renR', ['b1']),
    );
    expect(drifts).toEqual([]);
    expect(zhenliang).toEqual([]);
  });

  it('声明颜色与任不符 / 弃异色牌 → validate 仍拒绝(未放宽引擎判据)', async () => {
    await harness.setup(makeZhenliangState('renR', ['r1', 'b1']));
    const P0 = harness.player('P0');

    // 任为红却声明黑:即便弃的是黑牌也拒绝
    await P0.expectRejected({
      skillId: '贞良',
      actionType: 'use:黑',
      params: { target: 1, cardId: 'b1' },
    });
    // 声明红(与任同色)但弃异色牌:仍拒绝
    await P0.expectRejected({
      skillId: '贞良',
      actionType: 'use:红',
      params: { target: 1, cardId: 'b1' },
    });
    expect(harness.state.players[1].health).toBe(4);
    expect(harness.state.players[0].vars['贞良/态']).toBeUndefined();
  });
});

// tests/gameview/distance-card-filter-parity.test.ts
//
// 枚举器-引擎契约回归:顺手牵羊 / 兵粮寸断 的「距离 1 内」目标过滤按使用牌严格判定。
//   修复前:_distanceOne.ts 的 distanceOneSeatFilter / _delayedSkipEffect.ts 的 targetFilter
//   调 viewEffectiveDistance 不传使用牌(宽松 UI 提示模式),成略「本回合同花色牌无距离限制」
//   激活即放行;枚举器给非豁免花色(如成略弃 ♣ 后的 ♦顺手牵羊/♦兵粮寸断)列出超距目标,
//   而引擎 validateCardUse → effectiveDistance(cardId) 按牌面严格判定必拒「距离太远」。
//   修复:TargetFilter.filter 增加可选第 3 参 card(TargetFilterCardContext),
//   targetCandidates 透传;距离过滤与枚举器 computeValidTargets 均传使用牌。
//   仅攻击范围豁免类技能(界弓骑/界当先/界武圣/界烈弓/诈降)不影响 顺手牵羊/兵粮寸断 距离,
//   修复后宽松/严格两侧与引擎 effectiveDistance 一致。
//
// 每个用例断言:(a) auditActionEnumeration 为空;(b) 枚举目标与 validateClientMessage
// 一致且包含关系精确(豁免花色允许超距、非豁免花色不含超距目标);(c) 宽松 UI 提示语义
// (不传牌)保持文档契约不变。
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import '../../src/engine/atoms';
import { buildView, validateClientMessage } from '../../src/engine/index';
import { effectiveDistance } from '../../src/engine/rules/distance';
import {
  CHENGLUE_SUITS_VIEW_KEY,
  DANGXIAN_NO_RANGE_VIEW_KEY,
  GONGQI_ACTIVE_VIEW_KEY,
  slashExtraKey,
  viewMirrorKey,
} from '../../src/engine/rules/vars-keys';
import { viewEffectiveDistance } from '../../src/engine/rules/viewDistance';
import type { ClientMessage, GameState, Json } from '../../src/engine/types';
import type { AvailableAction } from '../../src/gameview/types';
import { auditActionEnumeration, type ActionDrift } from '../../src/server/action-audit';
import { botSkillActions, enumerateBotActions, resetBotActionCache } from '../../src/server/bot';
import {
  SkillTestHarness,
  assertNoEngineErrors,
  makeCard,
  makePlayer,
  makeState,
} from '../engine-harness';

// ─── 公共设施(与 slash-view-parity.test.ts 同构) ─────────────────────

const trackedStates: GameState[] = [];

function track(state: GameState): GameState {
  trackedStates.push(state);
  return state;
}

beforeEach(() => {
  resetBotActionCache();
});

afterEach(() => {
  for (const state of trackedStates.splice(0)) {
    for (const slot of state.pendingSlots.values()) {
      if (!slot.isPaused) slot.pause();
    }
  }
});

async function enumerateAndAudit(state: GameState, seat: number): Promise<{
  view: ReturnType<typeof buildView>;
  actions: AvailableAction[];
  drifts: ActionDrift[];
}> {
  resetBotActionCache();
  const view = buildView(state, seat);
  const skillActions = await botSkillActions(state, seat);
  const actions = enumerateBotActions(view, seat, skillActions);
  const drifts = auditActionEnumeration(state, seat, skillActions);
  return { view, actions, drifts };
}

function validateAt(state: GameState, message: ClientMessage) {
  return validateClientMessage(state, { ...message, baseSeq: state.seq });
}

function useMessage(
  skillId: string,
  cardId: string,
  target: number,
  ownerId = 0,
): ClientMessage {
  return {
    skillId,
    actionType: 'use',
    ownerId,
    params: { cardId, target },
    baseSeq: 0,
  };
}

function useActionsOf(actions: AvailableAction[], skillId: string, cardId: string) {
  return actions.find(
    (a) =>
      a.message.skillId === skillId &&
      a.message.actionType === 'use' &&
      a.message.params.cardId === cardId,
  );
}

/** 枚举出的每条 use 动作,其 validTargets 里的每个目标都必须被引擎 validate 接受。 */
function assertAllUseTargetsAccepted(
  state: GameState,
  actions: AvailableAction[],
  skillIds: readonly string[],
): void {
  for (const action of actions) {
    if (
      action.message.actionType !== 'use' ||
      !skillIds.includes(action.message.skillId)
    ) {
      continue;
    }
    for (const target of action.validTargets) {
      const params: Record<string, Json> = {
        ...action.message.params,
        targets: [target],
      };
      if ('target' in params) params.target = target;
      const rejection = validateClientMessage(state, {
        ...action.message,
        params,
        baseSeq: state.seq,
      });
      expect(
        rejection,
        `枚举的 ${action.message.skillId} ${String(action.message.params.cardId)} → ${target} 应被 validate 接受`,
      ).toBeNull();
    }
  }
}

/** 4 人环(0→2 距离 2)+ 许攸在座次 0(阴态成略),P2 持一张手牌供顺手牵羊取。 */
function chenglueState(opts: {
  hand: string[];
  cardMap: Record<string, ReturnType<typeof makeCard>>;
  extraSkills?: string[];
}): GameState {
  const cardMap = {
    hCl: makeCard('hCl', '闪', '♣', '5'),
    hDm: makeCard('hDm', '闪', '♦', '6'),
    v1: makeCard('v1', '杀', '♥', '7'),
    w1: makeCard('w1', '闪', '♠', '8'),
    d1: makeCard('d1', '桃', '♥', '2'),
    d2: makeCard('d2', '桃', '♥', '3'),
    ...opts.cardMap,
  };
  return track(
    makeState({
      players: [
        makePlayer({
          index: 0,
          name: 'P0',
          hand: opts.hand,
          skills: ['成略', '回合管理', ...(opts.extraSkills ?? [])],
          vars: { '成略/态': '阴' },
        }),
        // P1 在距离 1 内且持手牌 → 非豁免花色的顺手牵羊仍有合法目标(动作会被枚举)
        makePlayer({ index: 1, name: 'P1', hand: ['w1'] }),
        makePlayer({ index: 2, name: 'P2', hand: ['v1'] }),
        makePlayer({ index: 3, name: 'P3' }),
      ],
      cardMap,
      currentPlayerIndex: 0,
      phase: '出牌',
      deck: ['d1', 'd2'],
    }),
  );
}

/** 驱动成略(阴:摸 2 弃 1)弃置指定花色手牌,使 turnUsage['成略/suits'] 投影生效。 */
async function activateChenglueDiscard(
  harness: SkillTestHarness,
  discardId: string,
): Promise<void> {
  const P0 = harness.player(0);
  await P0.triggerAction('成略', 'use', {});
  await P0.respond('成略', { cardIds: [discardId] });
  await harness.waitForStable();
  assertNoEngineErrors(harness.state);
}

// ─── 1. 成略:同花色顺手牵羊无距离限制(严格按牌面) ────────────────

describe('顺手牵羊 距离过滤严格 per-card(成略同花色)', () => {
  let harness: SkillTestHarness;

  beforeEach(() => {
    harness = new SkillTestHarness();
  });

  it('成略弃 ♣ 后 ♣顺手牵羊可及距离 2、♦顺手牵羊被拒;枚举零漂移且与引擎同判据', async () => {
    const cardMap = {
      cCl: makeCard('cCl', '顺手牵羊', '♣', '3', '锦囊牌'),
      cDm: makeCard('cDm', '顺手牵羊', '♦', '3', '锦囊牌'),
    };
    // 阴态摸 2 弃 1:hCl(♣闪)仍在手 → 弃它;顺手牵羊留在手
    await harness.setup(
      chenglueState({ hand: ['hCl', 'cCl', 'cDm'], cardMap }),
    );
    await activateChenglueDiscard(harness, 'hCl');
    const state = harness.state;
    expect(state.turn.vars[CHENGLUE_SUITS_VIEW_KEY]).toEqual(['♣']);

    // 引擎:4 人环 0→2 距离 2;成略 DistanceExemptor 按牌花色严格判定
    expect(effectiveDistance(state, 0, 2, 'cCl')).toBe(1);
    expect(effectiveDistance(state, 0, 2, 'cDm')).toBe(2);
    expect(validateAt(state, useMessage('顺手牵羊', 'cCl', 2))).toBeNull();
    expect(validateAt(state, useMessage('顺手牵羊', 'cDm', 2))).toEqual({
      kind: 'rejected',
      reason: '距离太远',
    });

    const { view, actions, drifts } = await enumerateAndAudit(state, 0);
    expect(drifts).toEqual([]);
    expect(view.players[0].turnUsage?.[CHENGLUE_SUITS_VIEW_KEY]).toEqual(['♣']);
    // view 严格(带牌)与引擎同判据;宽松(不传牌)仍保留文档契约(激活即放行)
    expect(viewEffectiveDistance(view.players, 0, 2, cardMap.cCl)).toBe(1);
    expect(viewEffectiveDistance(view.players, 0, 2, cardMap.cDm)).toBe(2);
    expect(viewEffectiveDistance(view.players, 0, 2)).toBe(1);

    const clAction = useActionsOf(actions, '顺手牵羊', 'cCl');
    const dmAction = useActionsOf(actions, '顺手牵羊', 'cDm');
    expect(clAction).toBeDefined();
    expect(dmAction).toBeDefined();
    expect(clAction!.validTargets).toContain(2);
    expect(dmAction!.validTargets).not.toContain(2);
    expect(dmAction!.validTargets).toContain(1);
    assertAllUseTargetsAccepted(state, actions, ['顺手牵羊']);
  });
});

// ─── 2. 成略:同花色兵粮寸断无距离限制(严格按牌面) ────────────────

describe('兵粮寸断 距离过滤严格 per-card(成略同花色)', () => {
  let harness: SkillTestHarness;

  beforeEach(() => {
    harness = new SkillTestHarness();
  });

  it('成略弃 ♣ 后 ♣兵粮寸断可及距离 2、♦兵粮寸断被拒;枚举零漂移且与引擎同判据', async () => {
    const cardMap = {
      bCl: makeCard('bCl', '兵粮寸断', '♣', '4', '锦囊牌'),
      bDm: makeCard('bDm', '兵粮寸断', '♦', '4', '锦囊牌'),
    };
    await harness.setup(
      chenglueState({ hand: ['hCl', 'bCl', 'bDm'], cardMap }),
    );
    await activateChenglueDiscard(harness, 'hCl');
    const state = harness.state;
    expect(state.turn.vars[CHENGLUE_SUITS_VIEW_KEY]).toEqual(['♣']);

    expect(effectiveDistance(state, 0, 2, 'bCl')).toBe(1);
    expect(effectiveDistance(state, 0, 2, 'bDm')).toBe(2);
    expect(validateAt(state, useMessage('兵粮寸断', 'bCl', 2))).toBeNull();
    expect(validateAt(state, useMessage('兵粮寸断', 'bDm', 2))).toEqual({
      kind: 'rejected',
      reason: '距离太远',
    });

    const { view, actions, drifts } = await enumerateAndAudit(state, 0);
    expect(drifts).toEqual([]);
    expect(viewEffectiveDistance(view.players, 0, 2, cardMap.bCl)).toBe(1);
    expect(viewEffectiveDistance(view.players, 0, 2, cardMap.bDm)).toBe(2);
    // 宽松 UI 提示保持激活即放行
    expect(viewEffectiveDistance(view.players, 0, 2)).toBe(1);

    const clAction = useActionsOf(actions, '兵粮寸断', 'bCl');
    const dmAction = useActionsOf(actions, '兵粮寸断', 'bDm');
    expect(clAction).toBeDefined();
    expect(dmAction).toBeDefined();
    expect(clAction!.validTargets).toContain(2);
    expect(dmAction!.validTargets).not.toContain(2);
    expect(dmAction!.validTargets).toContain(1);
    assertAllUseTargetsAccepted(state, actions, ['兵粮寸断']);
  });
});

// ─── 3. 断粮(转化兵粮寸断):成略按原料牌花色严格判距 ───────────────

describe('断粮 距离过滤严格 per-card(成略同花色原料)', () => {
  let harness: SkillTestHarness;

  beforeEach(() => {
    harness = new SkillTestHarness();
  });

  it('成略弃 ♣ 后 ♣原料可超距、♠原料被拒(断层两侧与 effectiveDistance 一致;♦原料非合法牌)', async () => {
    const cardMap = {
      // 断粮可用原料须黑色基本/装备牌;♣ 命中成略豁免,♠ 不命中
      mCl: makeCard('mCl', '杀', '♣', '7', '基本牌'),
      mSp: makeCard('mSp', '杀', '♠', '8', '基本牌'),
      mDm: makeCard('mDm', '杀', '♦', '9', '基本牌'),
    };
    const state = track(
      makeState({
        players: [
          makePlayer({
            index: 0,
            name: 'P0',
            hand: ['hCl', 'mCl', 'mSp', 'mDm'],
            skills: ['成略', '断粮', '回合管理'],
            vars: { '成略/态': '阴' },
          }),
          makePlayer({ index: 1, name: 'P1', hand: ['w1'] }),
          makePlayer({ index: 2, name: 'P2', hand: ['v1'] }),
          makePlayer({ index: 3, name: 'P3' }),
        ],
        cardMap: {
          hCl: makeCard('hCl', '闪', '♣', '5'),
          v1: makeCard('v1', '杀', '♥', '7'),
          w1: makeCard('w1', '闪', '♠', '8'),
          d1: makeCard('d1', '桃', '♥', '2'),
          d2: makeCard('d2', '桃', '♥', '3'),
          ...cardMap,
        },
        currentPlayerIndex: 0,
        phase: '出牌',
        deck: ['d1', 'd2'],
      }),
    );
    await harness.setup(state);
    await activateChenglueDiscard(harness, 'hCl');
    const live = harness.state;
    expect(live.turn.vars[CHENGLUE_SUITS_VIEW_KEY]).toEqual(['♣']);

    // 引擎:成略 DistanceExemptor 按原料牌花色严格放行/拒绝
    expect(effectiveDistance(live, 0, 2, 'mCl')).toBe(1);
    expect(effectiveDistance(live, 0, 2, 'mSp')).toBe(2);
    const msg = (cardId: string, target: number): ClientMessage => ({
      skillId: '断粮',
      actionType: 'use',
      ownerId: 0,
      params: { cardId, target },
      baseSeq: 0,
    });
    expect(validateAt(live, msg('mCl', 2))).toBeNull();
    expect(validateAt(live, msg('mSp', 2))).toEqual({
      kind: 'rejected',
      reason: '断粮使用条件不满足',
    });
    // ♦(红色)不是断粮合法原料:更早被原料校验拒绝
    expect(validateAt(live, msg('mDm', 2))).toEqual({
      kind: 'rejected',
      reason: '需要黑色基本牌或装备牌',
    });

    const { view, actions, drifts } = await enumerateAndAudit(live, 0);
    expect(drifts).toEqual([]);
    expect(viewEffectiveDistance(view.players, 0, 2, cardMap.mCl)).toBe(1);
    expect(viewEffectiveDistance(view.players, 0, 2, cardMap.mSp)).toBe(2);
    expect(viewEffectiveDistance(view.players, 0, 2)).toBe(1); // 宽松 UI 提示契约不变

    const clAction = useActionsOf(actions, '断粮', 'mCl');
    const spAction = useActionsOf(actions, '断粮', 'mSp');
    expect(clAction, '♣原料有距离 2 合法目标 → 应枚举').toBeDefined();
    expect(spAction, '♠原料仍有距离 1 合法目标 → 应枚举').toBeDefined();
    expect(clAction!.validTargets).toContain(2);
    expect(spAction!.validTargets).not.toContain(2);
    expect(spAction!.validTargets).toContain(1);
    // ♦ 原料不被断粮 cardFilter 接受 → 无对应 alt 动作
    expect(useActionsOf(actions, '断粮', 'mDm')).toBeUndefined();
    assertAllUseTargetsAccepted(live, actions, ['断粮']);
  });
});

// ─── 4. 仅攻击范围豁免类技能不豁免顺手牵羊/兵粮寸断距离 ───────────

describe('攻击范围豁免类技能不影响顺手牵羊/兵粮寸断距离(宽松/严格均与引擎一致)', () => {
  const cases: Array<{
    skill: string;
    activate?: (state: GameState, cardId: string) => void;
  }> = [
    {
      skill: '界弓骑',
      activate: (state) => {
        // 引擎豁免器读 turn.vars === from;view 投影 turnUsage 为 true
        state.turn.vars[GONGQI_ACTIVE_VIEW_KEY] = 0;
        state.turn.vars[viewMirrorKey(0, GONGQI_ACTIVE_VIEW_KEY)] = true;
      },
    },
    {
      skill: '界当先',
      activate: (state, cardId) => {
        state.turn.vars['当先/noRangeKillCardId'] = cardId;
        state.turn.vars[viewMirrorKey(0, DANGXIAN_NO_RANGE_VIEW_KEY)] = cardId;
      },
    },
    {
      skill: '界武圣',
    },
    {
      skill: '界烈弓',
    },
    {
      skill: '诈降',
      activate: (state) => {
        state.turn.vars['诈降/active'] = 0;
        state.turn.vars[viewMirrorKey(0, slashExtraKey('诈降'))] = 1;
      },
    },
  ];

  for (const { skill, activate } of cases) {
    it(`${skill}:距离 2 的 顺手牵羊/兵粮寸断 目标不豁免(枚举不列、引擎拒)`, async () => {
      const harness = new SkillTestHarness();
      const cardMap = {
        c1: makeCard('c1', '顺手牵羊', '♠', '3', '锦囊牌'),
        b1: makeCard('b1', '兵粮寸断', '♣', '4', '锦囊牌'),
        v1: makeCard('v1', '杀', '♥', '7'),
        w1: makeCard('w1', '闪', '♠', '8'),
      };
      const state = track(
        makeState({
          players: [
            makePlayer({
              index: 0,
              name: 'P0',
              hand: ['c1', 'b1'],
              skills: [skill, '回合管理'],
            }),
            makePlayer({ index: 1, name: 'P1', hand: ['w1'] }),
            makePlayer({ index: 2, name: 'P2', hand: ['v1'] }),
            makePlayer({ index: 3, name: 'P3' }),
          ],
          cardMap,
          currentPlayerIndex: 0,
          phase: '出牌',
        }),
      );
      activate?.(state, 'c1');
      await harness.setup(state);

      expect(effectiveDistance(harness.state, 0, 2, 'c1')).toBe(2);
      expect(effectiveDistance(harness.state, 0, 2, 'b1')).toBe(2);
      expect(validateAt(harness.state, useMessage('顺手牵羊', 'c1', 2))).toEqual({
        kind: 'rejected',
        reason: '距离太远',
      });
      expect(validateAt(harness.state, useMessage('兵粮寸断', 'b1', 2))).toEqual({
        kind: 'rejected',
        reason: '距离太远',
      });

      const { view, actions, drifts } = await enumerateAndAudit(harness.state, 0);
      expect(drifts).toEqual([]);
      expect(viewEffectiveDistance(view.players, 0, 2)).toBe(2);
      expect(viewEffectiveDistance(view.players, 0, 2, cardMap.c1)).toBe(2);
      expect(viewEffectiveDistance(view.players, 0, 2, cardMap.b1)).toBe(2);

      const snatch = useActionsOf(actions, '顺手牵羊', 'c1');
      const duanliang = useActionsOf(actions, '兵粮寸断', 'b1');
      expect(snatch).toBeDefined();
      expect(duanliang).toBeDefined();
      expect(snatch!.validTargets).not.toContain(2);
      expect(duanliang!.validTargets).not.toContain(2);
      assertAllUseTargetsAccepted(harness.state, actions, ['顺手牵羊', '兵粮寸断']);
    });
  }
});

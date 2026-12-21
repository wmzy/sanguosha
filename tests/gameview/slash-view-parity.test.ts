// tests/gameview/slash-view-parity.test.ts
//
// 枚举器-引擎契约回归(view 侧修复,「杀」use 的两类漂移):
//   1. 杀:use 目标不合法 —— 界武圣「方片杀无距离限制」/ 界烈弓「杀的攻击范围为此杀点数」
//      是 per-card 攻击范围豁免器。view 层宽松豁免(不传牌)让枚举器给 ♠杀 也列出距离 3
//      目标,而引擎 inAttackRange(state, owner, target, cardId) 按所选杀的牌面判定必拒。
//      修复:viewDistance.ts 的 viewCanAttack/viewEffectiveDistance 增加带牌严格模式,
//      availableActions.ts 用它收紧「杀」的目标过滤与转化产出杀的影子卡牌面。
//   2. 杀:use 出杀次数已达上限 —— 成略(弃牌花色)/ 界弓骑(豁免花色)是 per-card
//      出杀豁免器,不是无限出杀。修复前成略把 '杀/unlimited/成略' 投影进 turnUsage
//      (viewSlashMax=Infinity),枚举器给非豁免花色的杀也列动作,引擎
//      canSlash(state, seat, cardId) 拒。修复:成略不再投影 unlimited;
//      action-active.ts 的 viewCanSlash(view, seat, card?) 按实体/影子卡牌面判定
//      成略/界弓骑 豁免,枚举器对每张杀(含转化产出杀)用严格模式校验次数。
//   3. 转化产出杀(武圣/界武圣)按原料牌面(影子卡)严格判定距离与次数。
//
// 每个用例断言:(a) auditActionEnumeration 为空;(b) 修复前被错误枚举的样例不再出现
// 且引擎 validate 仍拒(未放宽);(c) 枚举出的杀动作/目标都被 validateClientMessage 接受。
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import '../../src/engine/atoms';
import { buildView, validateClientMessage } from '../../src/engine/index';
import { inAttackRange } from '../../src/engine/rules/distance';
import { viewCanSlash, viewSlashMax } from '../../src/engine/rules/action-active';
import { canSlash } from '../../src/engine/rules/slash-quota';
import { viewCanAttack } from '../../src/engine/rules/viewDistance';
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

// ─── 公共设施 ────────────────────────────────────────────────────

/** 记录用过的 state,afterEach 统一 pause 残留 pending slot(避免长定时器拖住 worker)。 */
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

interface Enumerated {
  view: ReturnType<typeof buildView>;
  actions: AvailableAction[];
  drifts: ActionDrift[];
}

/** 与服务端运行期审计同源:buildView → botSkillActions → enumerateBotActions → auditActionEnumeration。 */
async function enumerateAndAudit(state: GameState, seat: number): Promise<Enumerated> {
  resetBotActionCache();
  const view = buildView(state, seat);
  const skillActions = await botSkillActions(state, seat);
  const actions = enumerateBotActions(view, seat, skillActions);
  const drifts = auditActionEnumeration(state, seat, skillActions);
  return { view, actions, drifts };
}

/** 直接使用实体牌【杀】的枚举条目所对应的牌 id(排除 preceding 转化产出杀)。 */
function directKillCardIds(actions: AvailableAction[]): string[] {
  return actions
    .filter(
      (a) =>
        !a.message.preceding?.length &&
        a.message.skillId === '杀' &&
        a.message.actionType === 'use',
    )
    .map((a) => String(a.message.params.cardId));
}

/** 某转化技 preceding 产出的【杀】条目(按原料牌 id 查)。 */
function transformKillAction(
  actions: AvailableAction[],
  transformSkillId: string,
  materialId: string,
): AvailableAction | undefined {
  return actions.find((a) => {
    const p = a.message.preceding?.[0];
    if (!p) return false;
    if (p.skillId !== transformSkillId) return false;
    const params = p.params as Record<string, Json> | undefined;
    return params?.cardId === materialId;
  });
}

/** 直接使用指定实体牌【杀】的消息(用于独立 validate 对照,不走枚举)。 */
function killUseMessage(cardId: string, targets: number[], ownerId = 0): ClientMessage {
  return {
    skillId: '杀',
    actionType: 'use',
    ownerId,
    params: { cardId, targets },
    baseSeq: 0,
  };
}

/** 枚举出的每条直接出杀动作,其 validTargets 里的每个目标都必须被引擎 validate 接受。 */
function assertDirectKillTargetsAccepted(state: GameState, actions: AvailableAction[]): void {
  for (const action of actions) {
    if (
      action.message.preceding?.length ||
      action.message.skillId !== '杀' ||
      action.message.actionType !== 'use'
    ) {
      continue;
    }
    const cardId = String(action.message.params.cardId);
    for (const target of action.validTargets) {
      const rejection = validateClientMessage(state, {
        ...action.message,
        params: { ...action.message.params, targets: [target] },
        baseSeq: state.seq,
      });
      expect(rejection, `枚举的杀 ${cardId} → ${target} 应被 validate 接受`).toBeNull();
    }
  }
}

/** 独立 validate(以当前 state.seq 为准,不经枚举/dispatch)。 */
function validateAt(state: GameState, message: ClientMessage) {
  return validateClientMessage(state, { ...message, baseSeq: state.seq });
}

// ─── 1. 杀:use 目标不合法(per-card 攻击范围豁免) ────────────────

describe('杀:use 目标不合法 — per-card 攻击范围豁免严格判定', () => {
  let harness: SkillTestHarness;

  beforeEach(() => {
    harness = new SkillTestHarness();
  });

  it('界武圣:♠杀 不枚举距离 3 目标、♦杀 枚举;枚举零漂移且引擎仍拒 ♠杀 超距', async () => {
    const cardMap = {
      sp: makeCard('sp', '杀', '♠', '8'),
      dm: makeCard('dm', '杀', '♦', '8'),
      hm: makeCard('hm', '闪', '♥', '9'),
    };
    const state = track(
      makeState({
        players: [
          makePlayer({
            index: 0,
            name: 'P0',
            hand: ['sp', 'dm', 'hm'],
            skills: ['界武圣', '回合管理'],
          }),
          makePlayer({ index: 1, name: 'P1' }),
          makePlayer({ index: 2, name: 'P2' }),
          makePlayer({ index: 3, name: 'P3' }),
          makePlayer({ index: 4, name: 'P4' }),
          makePlayer({ index: 5, name: 'P5' }),
        ],
        cardMap,
        currentPlayerIndex: 0,
        phase: '出牌',
      }),
    );
    await harness.setup(state);

    // 6 人环:0↔3 距离 3 > 徒手攻击范围 1。界武圣豁免只认方片杀(引擎豁免器读 cardMap[cardId].suit === '♦')
    expect(inAttackRange(state, 0, 3, 'sp')).toBe(false);
    expect(inAttackRange(state, 0, 3, 'dm')).toBe(true);

    // 修复前漂移样例:{"cardId":"杀-♠8","targets":[3]} 被枚举器列出但引擎 validate 拒「目标不合法」
    expect(validateAt(state, killUseMessage('sp', [3]))).toEqual({
      kind: 'rejected',
      reason: '目标不合法',
    });
    expect(validateAt(state, killUseMessage('dm', [3]))).toBeNull();

    const { view, actions, drifts } = await enumerateAndAudit(state, 0);
    expect(drifts).toEqual([]);

    // 无卡 UI 提示仍宽松(不改变既有提示行为);严格(带牌)与引擎同判据
    expect(viewCanAttack(view.players, 0, 3)).toBe(true);
    expect(viewCanAttack(view.players, 0, 3, cardMap.sp)).toBe(false);
    expect(viewCanAttack(view.players, 0, 3, cardMap.dm)).toBe(true);

    const spAction = actions.find(
      (a) => !a.message.preceding?.length && a.message.params.cardId === 'sp',
    );
    const dmAction = actions.find(
      (a) => !a.message.preceding?.length && a.message.params.cardId === 'dm',
    );
    expect(spAction).toBeDefined();
    expect(dmAction).toBeDefined();
    // ♠杀 只剩范围内目标(1/5),不再含 3;♦杀 含 3
    expect(spAction!.validTargets).not.toContain(3);
    expect(spAction!.validTargets).toContain(1);
    expect(dmAction!.validTargets).toContain(3);
    assertDirectKillTargetsAccepted(state, actions);

    // 转化路径同判据:界武圣红牌当杀 → 影子卡继承原料花色;♦杀/♦牌影子可打 3,♥牌影子不可
    const dmTransform = transformKillAction(actions, '界武圣', 'dm');
    const hmTransform = transformKillAction(actions, '界武圣', 'hm');
    expect(dmTransform).toBeDefined();
    expect(hmTransform).toBeDefined();
    expect(dmTransform!.validTargets).toContain(3);
    expect(hmTransform!.validTargets).not.toContain(3);
  });

  it('界烈弓:杀的攻击范围为此杀点数(A 杀打不到距离 2,2 杀可达)', async () => {
    const cardMap = {
      slA: makeCard('slA', '杀', '♠', 'A'),
      sl2: makeCard('sl2', '杀', '♠', '2'),
    };
    const state = track(
      makeState({
        players: [
          makePlayer({
            index: 0,
            name: 'P0',
            hand: ['slA', 'sl2'],
            skills: ['界烈弓', '回合管理'],
          }),
          makePlayer({ index: 1, name: 'P1' }),
          makePlayer({ index: 2, name: 'P2' }),
          makePlayer({ index: 3, name: 'P3' }),
        ],
        cardMap,
        currentPlayerIndex: 0,
        phase: '出牌',
      }),
    );
    await harness.setup(state);

    // 4 人环:0↔2 距离 2 > 徒手范围 1;界烈弓豁免按杀点数(点数 A=1 / 2)
    expect(inAttackRange(state, 0, 2, 'slA')).toBe(false);
    expect(inAttackRange(state, 0, 2, 'sl2')).toBe(true);
    expect(validateAt(state, killUseMessage('slA', [2]))).toEqual({
      kind: 'rejected',
      reason: '目标不合法',
    });

    const { actions, drifts } = await enumerateAndAudit(state, 0);
    expect(drifts).toEqual([]);
    const actionA = actions.find(
      (a) => !a.message.preceding?.length && a.message.params.cardId === 'slA',
    );
    const action2 = actions.find(
      (a) => !a.message.preceding?.length && a.message.params.cardId === 'sl2',
    );
    expect(actionA).toBeDefined();
    expect(action2).toBeDefined();
    expect(actionA!.validTargets).not.toContain(2);
    expect(actionA!.validTargets).toContain(1);
    expect(action2!.validTargets).toContain(2);
    assertDirectKillTargetsAccepted(state, actions);
  });
});

// ─── 2. 杀:use 出杀次数已达上限(per-card 出杀豁免) ──────────────

describe('杀:use 出杀次数已达上限 — 成略按花色豁免(严格 per-card)', () => {
  let harness: SkillTestHarness;

  beforeEach(() => {
    harness = new SkillTestHarness();
  });

  it('成略弃 ♣ 后已出 1 张杀:枚举器只列 ♣杀,♠杀 不列且 validate 拒', async () => {
    const cardMap = {
      h1: makeCard('h1', '闪', '♣', '5'),
      sp1: makeCard('sp1', '杀', '♠', '8'),
      sp2: makeCard('sp2', '杀', '♠', '9'),
      cl1: makeCard('cl1', '杀', '♣', '6'),
      dm1: makeCard('dm1', '杀', '♦', '7'),
      d1: makeCard('d1', '桃', '♥', '2'),
      d2: makeCard('d2', '桃', '♥', '3'),
    };
    const state = track(
      makeState({
        players: [
          makePlayer({
            index: 0,
            name: 'P0',
            hand: ['h1', 'sp1', 'sp2', 'cl1', 'dm1'],
            skills: ['成略', '回合管理'],
            vars: { '成略/态': '阴' },
          }),
          makePlayer({ index: 1, name: 'P1' }),
        ],
        cardMap,
        currentPlayerIndex: 0,
        phase: '出牌',
        deck: ['d1', 'd2'],
      }),
    );
    await harness.setup(state);
    const P0 = harness.player(0);

    // 阴态:摸 2 弃 1;弃 ♣闪 → 本阶段 ♣ 杀无次数限制(per-card 豁免器,不是无限出杀)
    await P0.triggerAction('成略', 'use', {});
    await P0.respond('成略', { cardIds: ['h1'] });
    await harness.waitForStable();
    assertNoEngineErrors(harness.state);
    expect(harness.state.turn.vars['成略/suits']).toEqual(['♣']);

    // 第一张 ♠杀(非豁免花色,占次数 1/1)
    await P0.useCardAndTarget('杀', 'sp1', [1]);
    await harness.waitForStable();
    assertNoEngineErrors(harness.state);
    expect(harness.state.players[1].health).toBe(3);

    const { view, actions, drifts } = await enumerateAndAudit(harness.state, 0);
    expect(drifts).toEqual([]);

    // 视图只投影花色集合,不再有宽松的 杀/unlimited/成略(viewSlashMax 不再 Infinity)
    expect(view.players[0].turnUsage?.['成略/suits']).toEqual(['♣']);
    expect(view.players[0].turnUsage?.['杀/unlimited/成略']).toBeUndefined();
    expect(viewSlashMax(view, 0)).toBe(1);
    // 带牌判据两侧一致:♣杀豁免可出,♠杀 已用满上限
    expect(viewCanSlash(view, 0, cardMap.cl1)).toBe(true);
    expect(viewCanSlash(view, 0, cardMap.sp2)).toBe(false);
    expect(canSlash(harness.state, 0, 'cl1')).toBe(true);
    expect(canSlash(harness.state, 0, 'sp2')).toBe(false);

    expect(directKillCardIds(actions)).toEqual(['cl1']);
    assertDirectKillTargetsAccepted(harness.state, actions);
    // 引擎仍拒第二张非豁免色杀(未放宽 validate)
    expect(validateAt(harness.state, killUseMessage('sp2', [1]))).toEqual({
      kind: 'rejected',
      reason: '出杀次数已达上限',
    });
  });

  it('成略弃 ♣+♦ 两种花色各一张杀(边界):已出 1 张杀后 ♣杀 与 ♦杀 都枚举,♥杀 不枚举', async () => {
    const cardMap = {
      h1: makeCard('h1', '闪', '♣', '5'),
      h2: makeCard('h2', '闪', '♦', '6'),
      sp1: makeCard('sp1', '杀', '♠', '8'),
      cl1: makeCard('cl1', '杀', '♣', '6'),
      dm1: makeCard('dm1', '杀', '♦', '7'),
      ht1: makeCard('ht1', '杀', '♥', '9'),
      d1: makeCard('d1', '桃', '♥', '2'),
    };
    const state = track(
      makeState({
        players: [
          makePlayer({
            index: 0,
            name: 'P0',
            hand: ['h1', 'h2', 'sp1', 'cl1', 'dm1', 'ht1'],
            skills: ['成略', '回合管理'],
            vars: { '成略/态': '阳' },
          }),
          makePlayer({ index: 1, name: 'P1' }),
        ],
        cardMap,
        currentPlayerIndex: 0,
        phase: '出牌',
        deck: ['d1'],
      }),
    );
    await harness.setup(state);
    const P0 = harness.player(0);

    // 阳态:摸 1 弃 2
    await P0.triggerAction('成略', 'use', {});
    await P0.respond('成略', { cardIds: ['h1', 'h2'] });
    await harness.waitForStable();
    assertNoEngineErrors(harness.state);
    expect(harness.state.turn.vars['成略/suits']).toEqual(['♣', '♦']);

    await P0.useCardAndTarget('杀', 'sp1', [1]);
    await harness.waitForStable();
    assertNoEngineErrors(harness.state);
    expect(harness.state.players[1].health).toBe(3);

    const { actions, drifts } = await enumerateAndAudit(harness.state, 0);
    expect(drifts).toEqual([]);
    // 边界:两种豁免花色各一张 → 都在枚举器列出;♥杀 第 2 张不列且引擎拒
    expect(directKillCardIds(actions)).toEqual(['cl1', 'dm1']);
    expect(validateAt(harness.state, killUseMessage('cl1', [1]))).toBeNull();
    expect(validateAt(harness.state, killUseMessage('dm1', [1]))).toBeNull();
    expect(validateAt(harness.state, killUseMessage('ht1', [1]))).toEqual({
      kind: 'rejected',
      reason: '出杀次数已达上限',
    });
    assertDirectKillTargetsAccepted(harness.state, actions);
  });

  it('武圣转化杀按影子卡花色吃成略豁免:♦红牌当杀可枚举,♥红牌当杀在用满次数后不枚举', async () => {
    const cardMap = {
      h1: makeCard('h1', '桃', '♦', '4'),
      sp1: makeCard('sp1', '杀', '♠', '8'),
      dmDodge: makeCard('dmDodge', '闪', '♦', '6'),
      htDodge: makeCard('htDodge', '闪', '♥', '7'),
      d1: makeCard('d1', '桃', '♠', '2'),
      d2: makeCard('d2', '桃', '♠', '3'),
    };
    const state = track(
      makeState({
        players: [
          makePlayer({
            index: 0,
            name: 'P0',
            hand: ['h1', 'sp1', 'dmDodge', 'htDodge'],
            skills: ['成略', '武圣', '回合管理'],
            vars: { '成略/态': '阴' },
          }),
          makePlayer({ index: 1, name: 'P1' }),
        ],
        cardMap,
        currentPlayerIndex: 0,
        phase: '出牌',
        deck: ['d1', 'd2'],
      }),
    );
    await harness.setup(state);
    const P0 = harness.player(0);

    // 阴态:摸 2(♠桃)弃 1(♦桃) → 本阶段 ♦ 牌豁免
    await P0.triggerAction('成略', 'use', {});
    await P0.respond('成略', { cardIds: ['h1'] });
    await harness.waitForStable();
    assertNoEngineErrors(harness.state);
    expect(harness.state.turn.vars['成略/suits']).toEqual(['♦']);

    // 出 ♠杀 占次数 1/1
    await P0.useCardAndTarget('杀', 'sp1', [1]);
    await harness.waitForStable();
    assertNoEngineErrors(harness.state);
    expect(harness.state.players[1].health).toBe(3);

    const { actions, drifts } = await enumerateAndAudit(harness.state, 0);
    expect(drifts).toEqual([]);
    // 单张原料继承花色:♦闪当杀(影子♦杀)命中成略豁免 → 枚举;♥闪当杀不豁免 → 不枚举
    expect(transformKillAction(actions, '武圣', 'dmDodge')).toBeDefined();
    expect(transformKillAction(actions, '武圣', 'htDodge')).toBeUndefined();
  });
});

describe('杀:use 出杀次数已达上限 — 界弓骑 杀/exemptSuit(严格 per-card)', () => {
  let harness: SkillTestHarness;

  beforeEach(() => {
    harness = new SkillTestHarness();
  });

  it('界弓骑弃 ♠ 后已出 1 张杀:枚举器只列 ♠杀,♥杀 不列且 validate 拒', async () => {
    const cardMap = {
      h1: makeCard('h1', '闪', '♠', '5'),
      sp1: makeCard('sp1', '杀', '♠', '8'),
      sp2: makeCard('sp2', '杀', '♠', '9'),
      ht1: makeCard('ht1', '杀', '♥', '6'),
      ht2: makeCard('ht2', '杀', '♥', '7'),
    };
    const state = track(
      makeState({
        players: [
          makePlayer({
            index: 0,
            name: 'P0',
            hand: ['h1', 'sp1', 'sp2', 'ht1', 'ht2'],
            skills: ['界弓骑', '回合管理'],
          }),
          makePlayer({ index: 1, name: 'P1' }),
        ],
        cardMap,
        currentPlayerIndex: 0,
        phase: '出牌',
      }),
    );
    await harness.setup(state);
    const P0 = harness.player(0);

    // 未发动:尚未出杀 → 全部杀都合法枚举
    const before = await enumerateAndAudit(state, 0);
    expect(before.drifts).toEqual([]);
    expect(directKillCardIds(before.actions).sort()).toEqual(['ht1', 'ht2', 'sp1', 'sp2']);

    await P0.triggerAction('界弓骑', 'use', { cardId: 'h1' });
    await harness.waitForStable();
    assertNoEngineErrors(harness.state);
    expect(harness.state.turn.vars['界弓骑/active']).toBe(0);
    expect(harness.state.turn.vars['界弓骑/suit']).toBe('♠');

    // 出 ♥杀(非豁免花色,占次数 1/1)
    await P0.useCardAndTarget('杀', 'ht1', [1]);
    await harness.waitForStable();
    assertNoEngineErrors(harness.state);
    expect(harness.state.players[1].health).toBe(3);

    const { view, actions, drifts } = await enumerateAndAudit(harness.state, 0);
    expect(drifts).toEqual([]);
    expect(view.players[0].turnUsage?.['杀/exemptSuit']).toBe('♠');
    expect(view.players[0].turnUsage?.['界弓骑/active']).toBe(true);
    expect(viewCanSlash(view, 0, cardMap.sp2)).toBe(true);
    expect(viewCanSlash(view, 0, cardMap.ht2)).toBe(false);
    expect(canSlash(harness.state, 0, 'sp2')).toBe(true);
    expect(canSlash(harness.state, 0, 'ht2')).toBe(false);

    expect(directKillCardIds(actions)).toEqual(['sp1', 'sp2']);
    expect(validateAt(harness.state, killUseMessage('sp1', [1]))).toBeNull();
    expect(validateAt(harness.state, killUseMessage('ht2', [1]))).toEqual({
      kind: 'rejected',
      reason: '出杀次数已达上限',
    });
    assertDirectKillTargetsAccepted(harness.state, actions);
  });
});

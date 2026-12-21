// tests/skill-tests/respond-drift.test.ts
//
// 「客户端枚举器产出的 respond 消息必须被引擎 validate 接受」回归 —— respond drift 9 技能。
//
// 运行期动作审计(src/server/action-audit.ts)在随机对局中抓到两类漂移:
//   A 类 unknownAction(观察者误答他人单播 pending):界集智 / 屯田 / 鬼才 / 奋激。
//     非目标座次看到的 view.pending 是投影层的「等待回应」confirm 占位,但共享枚举器
//     appendRespondActions 不判 pending 归属,按 requestType 首段拼出
//     { skillId, actionType:'respond', params:{ choice:true|false } } → 该座次没有
//     respond entry → 引擎判 unknownAction。
//   B 类 rejected(枚举默认参数与技能 validate 契约不一致):
//     界恂恂(topBottom 无视置顶下界)、界遗计(allocation:[])、罪论(只认
//     gained/topOrder 且 minTotal=观察张数)、界甘露(多选 targets 留空)、
//     界节命(界潜袭 禁色 hook 过滤了 mandatory 强制弃牌的 cardFilter → 候选不足)。
//
// 每个用例断言:
//   (a) auditActionEnumeration 为空 —— 枚举出的每个动作都能过 validateClientMessage;
//   (b) 修复前那条具体漂移样例不再被枚举器产出(且不合法输入仍被引擎拒绝,未放宽 validate);
//   (c) 枚举默认消息原样提交被接受,技能端到端行为符合技能描述。
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import '../../src/engine/atoms';
import { registerSkillsFromState } from '../../src/engine';
import { applyAtom } from '../../src/engine/core/apply';
import { validateClientMessage } from '../../src/engine/core/dispatch';
import { buildView } from '../../src/engine/view/buildView';
import type { Card, GameState } from '../../src/engine/types';
import type { SkillActionDef } from '../../src/gameview/types';
import { auditActionEnumeration, type ActionDrift } from '../../src/server/action-audit';
import { botSkillActions, enumerateBotActions, resetBotActionCache } from '../../src/server/bot';
import { SkillTestHarness, makeCard, makePlayer, makeState } from '../engine-harness';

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

/** 注入一个「等待型 请求回应」pending(带 resolvedTimeoutMs,buildView 不读 definition)。 */
function injectPending(
  state: GameState,
  seat: number,
  requestType: string,
  prompt: Record<string, unknown>,
  target = seat,
): void {
  state.pendingSlots.set(seat, {
    atom: { type: '请求回应', requestType, target, prompt } as never,
    definition: undefined as never,
    startTime: 0,
    deadline: 60_000,
    resolvedTimeoutMs: 60_000,
    createdSeq: 0,
    resolve: () => {},
    isBlocking: true,
    isTimeout: false,
    isPaused: false,
    pause: () => {},
  });
}

interface AuditSnapshot {
  view: ReturnType<typeof buildView>;
  actions: ReturnType<typeof enumerateBotActions>;
  drifts: ActionDrift[];
}

/** 与运行期审计同源:某座次视角 → 无头枚举 → 逐动作 validateClientMessage。 */
async function actionsAndDrift(state: GameState, seat: number): Promise<AuditSnapshot> {
  const view = buildView(state, seat);
  const skillActions: SkillActionDef[] = await botSkillActions(state, seat);
  const actions = enumerateBotActions(view, seat, skillActions);
  const drifts = auditActionEnumeration(state, seat, skillActions);
  return { view, actions, drifts };
}

function respondActionsOf(snapshot: AuditSnapshot, skillId: string) {
  return snapshot.actions.filter(
    (a) => a.message.skillId === skillId && a.message.actionType === 'respond',
  );
}

// ─── A 类:观察者视角不得枚举他人单播 pending 的确认回应 ─────────

interface ObserverCase {
  skillId: string;
  requestType: string;
  ownerPrompt: Record<string, unknown>;
  ownerHand?: string[];
  cardMap?: Record<string, Card>;
}

/**
 * 座次 1 拥有技能且是 pending 唯一目标;座次 0 是观察者。
 * 观察者视角的 pending 是「等待回应」confirm 占位 —— 不得枚举出任何 respond 动作;
 * 目标座次自身看到真实 prompt,枚举出的 respond 能过 validate。
 */
async function expectObserverCannotRespond(c: ObserverCase): Promise<void> {
  const state = track(
    makeState({
      players: [
        makePlayer({ index: 0, name: '观察者', skills: [] }),
        makePlayer({ index: 1, name: '回应者', skills: [c.skillId], hand: c.ownerHand ?? [] }),
      ],
      cardMap: c.cardMap ?? {},
      currentPlayerIndex: 0,
      phase: '出牌',
    }),
  );
  await registerSkillsFromState(state);
  injectPending(state, 1, c.requestType, c.ownerPrompt);

  // 观察者:只读「等待回应」占位(target 仍指向 1)
  const observer = await actionsAndDrift(state, 0);
  expect(observer.view.pending?.target).toBe(1);
  expect(observer.view.pending?.prompt).toMatchObject({ type: 'confirm', title: '等待回应' });
  // (a) 审计无漂移
  expect(observer.drifts).toEqual([]);
  // (b) 修复前漂移样例:观察者枚举出 { skillId, respond, choice:true|false }(unknownAction)
  expect(respondActionsOf(observer, c.skillId)).toEqual([]);
  // 引擎侧仍拒绝该占位回应 —— 修复不是靠放宽 validate
  expect(
    validateClientMessage(state, {
      skillId: c.skillId,
      actionType: 'respond',
      ownerId: 0,
      params: { choice: true },
      baseSeq: state.seq,
    }),
  ).toEqual({ kind: 'unknownAction', reason: 'unknownAction' });

  // 目标座次自身:看到真实 prompt,枚举出 respond 且全部通过 validate
  const owner = await actionsAndDrift(state, 1);
  const ownerPrompt = owner.view.pending?.prompt as unknown as { title?: string } | undefined;
  expect(ownerPrompt?.title).not.toBe('等待回应');
  expect(respondActionsOf(owner, c.skillId).length).toBeGreaterThan(0);
  expect(owner.drifts).toEqual([]);
}

describe('respond drift A 类:观察者不得枚举他人单播 pending 的回应', () => {
  it('界集智:非目标座次不再枚举 confirm respond', async () => {
    await expectObserverCannotRespond({
      skillId: '界集智',
      requestType: '界集智/confirm',
      ownerPrompt: {
        type: 'confirm',
        title: '是否发动集智摸一张牌?',
        confirmLabel: '摸牌',
        cancelLabel: '不摸',
      },
    });
  });

  it('屯田:非目标座次不再枚举 confirm respond', async () => {
    await expectObserverCannotRespond({
      skillId: '屯田',
      requestType: '屯田/confirm',
      ownerPrompt: {
        type: 'confirm',
        title: '是否发动屯田?',
        confirmLabel: '发动',
        cancelLabel: '不发动',
      },
    });
  });

  it('鬼才:非目标座次不再枚举 confirm respond(目标座次仍枚举 {cardId})', async () => {
    const h1 = makeCard('h1', '闪', '♥', '2');
    await expectObserverCannotRespond({
      skillId: '鬼才',
      requestType: '鬼才/replace',
      ownerPrompt: {
        type: 'useCard',
        title: '鬼才:是否替换判定牌?',
        cardFilter: { filter: () => true, min: 1, max: 1 },
      },
      ownerHand: ['h1'],
      cardMap: { h1 },
    });
  });

  it('奋激:非目标座次不再枚举 confirm respond', async () => {
    await expectObserverCannotRespond({
      skillId: '奋激',
      requestType: '奋激/confirm/0',
      ownerPrompt: {
        type: 'confirm',
        title: '是否发动奋激?(失去1点体力令 P0 摸两张牌)',
        confirmLabel: '发动',
        cancelLabel: '不发动',
      },
    });
  });
});

// ─── B 类:枚举器默认消息必须被引擎 validate 接受 ────────────────

describe('respond drift B 类:枚举默认 respond 消息可原样提交', () => {
  it('界遗计:distribute 默认 {allocation:[]} 合法(至多两张含 0 张,空操作)', async () => {
    const harness = new SkillTestHarness();
    const state = track(
      makeState({
        players: [
          makePlayer({ index: 0, name: 'P0', hand: ['k1'], skills: ['杀'] }),
          makePlayer({
            index: 1,
            name: 'P1',
            hand: [],
            skills: ['界遗计', '闪'],
            health: 4,
            maxHealth: 4,
          }),
          makePlayer({ index: 2, name: 'P2', hand: [], skills: ['杀'] }),
        ],
        cardMap: {
          k1: makeCard('k1', '杀', '♠', '7'),
          g1: makeCard('g1', '桃', '♥', '3'),
          g2: makeCard('g2', '桃', '♦', '4'),
        },
        currentPlayerIndex: 0,
        phase: '出牌',
        deck: ['g1', 'g2'],
      }),
    );
    await harness.setup(state);
    const P0 = harness.player('P0');
    const P1 = harness.player('P1');

    await P0.useCardAndTarget('杀', 'k1', [1]);
    P1.expectPending('请求回应');
    await P1.respond('界遗计', { choice: true });

    // giveCard 分配询问
    P1.expectPending('请求回应');
    const snapshot = await actionsAndDrift(state, 1);
    expect(snapshot.drifts).toEqual([]);
    const giveActions = respondActionsOf(snapshot, '界遗计');
    expect(giveActions).toHaveLength(1);
    // 枚举默认值:空分配(修复前此处被 validate 判「请选择分配方案」)
    expect(giveActions[0].message.params).toEqual({ allocation: [] });
    expect(
      validateClientMessage(state, {
        skillId: '界遗计',
        actionType: 'respond',
        ownerId: 1,
        params: { allocation: [] },
        baseSeq: state.seq,
      }),
    ).toBeNull();

    // (c) 原样提交:接受且为空操作(不交牌,摸到的两张保留在 P1 手中)
    expect(
      await P1.tryDispatch({
        skillId: '界遗计',
        actionType: 'respond',
        params: giveActions[0].message.params,
      }),
    ).toBe(true);
    harness.processAllEvents();
    expect([...state.players[1].hand].sort()).toEqual(['g1', 'g2']);
    expect(state.players[0].hand).toEqual([]);
    expect(state.players[2].hand).toEqual([]);
    expect(state.pendingSlots.size).toBe(0);
  });

  it('罪论:pick 枚举短形态 {cardIds},恰好获得 X 张且余牌保持原序', async () => {
    const harness = new SkillTestHarness();
    const state = track(
      makeState({
        players: [
          makePlayer({
            index: 0,
            name: '诸葛瞻',
            character: '诸葛瞻',
            hand: ['a1', 'a2'],
            skills: ['罪论', '父荫', '回合管理'],
            health: 3,
            maxHealth: 3,
          }),
          makePlayer({ index: 1, name: 'P1', character: '反', hand: ['x1'], skills: [] }),
        ],
        cardMap: {
          a1: makeCard('a1', '杀', '♣', '5'),
          a2: makeCard('a2', '闪', '♣', '6'),
          x1: makeCard('x1', '杀', '♣', '7'),
          d1: makeCard('d1', '杀', '♠', '2'),
          d2: makeCard('d2', '闪', '♥', '3'),
          d3: makeCard('d3', '桃', '♦', '4'),
        },
        currentPlayerIndex: 0,
        phase: '出牌',
        // X=1:①造成过伤害(满足)②已弃置过牌(不满足)③手牌 2 张 > P1 的 1 张(不满足)
        vars: { '罪论/伤害/0': true, '罪论/弃置/0': true },
        deck: ['d1', 'd2', 'd3'],
      }),
    );
    await harness.setup(state);
    const P0 = harness.player('诸葛瞻');

    await P0.triggerAction('回合管理', 'end');
    P0.expectPending('请求回应');
    await P0.respond('罪论', { choice: true });

    // pick 询问:观看 d1..d3,获得 1 张
    const snapshot = await actionsAndDrift(state, 0);
    expect(snapshot.drifts).toEqual([]);
    const pickActions = respondActionsOf(snapshot, '罪论');
    expect(pickActions).toHaveLength(1);
    // 枚举默认值:获得 1 张短形态(修复前默认给出全部 3 张且被拒)
    expect(pickActions[0].message.params).toEqual({ cardIds: ['d1'] });

    // (b) 修复前漂移样例:全拿 3 张 → 引擎仍拒绝(未放宽「恰好 X 张」)
    expect(
      validateClientMessage(state, {
        skillId: '罪论',
        actionType: 'respond',
        ownerId: 0,
        params: { cardIds: ['d1', 'd2', 'd3'] },
        baseSeq: state.seq,
      }),
    ).toEqual({ kind: 'rejected', reason: '应获得 1 张牌' });

    // (c) 原样提交:获得 d1,余牌 d2/d3 按原牌堆序留在牌堆顶
    expect(
      await P0.tryDispatch({
        skillId: '罪论',
        actionType: 'respond',
        params: pickActions[0].message.params,
      }),
    ).toBe(true);
    harness.processAllEvents();
    expect(state.players[0].hand).toEqual(['a1', 'a2', 'd1']);
    expect(state.zones.deck).toEqual(['d2', 'd3']);
    expect(state.pendingSlots.size).toBe(0);
  });

  it('界恂恂:topBottom 默认消息恰好置顶 2 张', async () => {
    const harness = new SkillTestHarness();
    const state = track(
      makeState({
        players: [
          makePlayer({
            index: 0,
            name: '界李典',
            character: '界李典',
            skills: ['界恂恂'],
            health: 4,
            maxHealth: 4,
          }),
          makePlayer({ index: 1, name: 'P1', character: '反' }),
        ],
        cardMap: {
          m1: makeCard('m1', '桃', '♥', '3'),
          o1: makeCard('o1', '杀', '♠', '4'),
          o2: makeCard('o2', '闪', '♣', '5'),
          o3: makeCard('o3', '酒', '♦', '6'),
          o4: makeCard('o4', '杀', '♥', '7'),
        },
        currentPlayerIndex: 0,
        phase: '摸牌',
        deck: ['m1', 'o1', 'o2', 'o3', 'o4'],
      }),
    );
    await harness.setup(state);
    const P0 = harness.player('界李典');

    // 摸牌阶段开始:询问是否发动恂恂(阶段开始 atom 只切 phase,不自动摸牌)
    void applyAtom(state, { type: '阶段开始', player: 0, phase: '摸牌' });
    await harness.waitForStable();
    harness.processAllEvents();
    P0.expectPending('请求回应');
    await P0.respond('界恂恂', { choice: true });

    // 排列询问:观看 4 张,须恰好 2 张置顶、2 张置底
    const snapshot = await actionsAndDrift(state, 0);
    expect(snapshot.drifts).toEqual([]);
    const arrangeActions = respondActionsOf(snapshot, '界恂恂');
    expect(arrangeActions).toHaveLength(1);
    const params = arrangeActions[0].message.params as {
      top?: string[];
      bottom?: string[];
    };
    // (b) 修复前枚举默认:全部 4 张留顶 {top:[o4,o3,o2,o1], bottom:[]}(被拒)
    expect(params.top).toHaveLength(2);
    expect(params.bottom).toHaveLength(2);
    expect([...(params.top ?? []), ...(params.bottom ?? [])].sort()).toEqual([
      'o1',
      'o2',
      'o3',
      'o4',
    ]);
    // 引擎仍拒绝「全留顶」
    expect(
      validateClientMessage(state, {
        skillId: '界恂恂',
        actionType: 'respond',
        ownerId: 0,
        params: { top: ['o4', 'o3', 'o2', 'o1'], bottom: [] },
        baseSeq: state.seq,
      }),
    ).toEqual({ kind: 'rejected', reason: '恂恂:须将 2 张置于牌堆顶' });

    // (c) 原样提交:牌堆按契约重排(底 → 未观察 middle → top 倒序置顶,top[0] 最先摸到)
    expect(
      await P0.tryDispatch({
        skillId: '界恂恂',
        actionType: 'respond',
        params: arrangeActions[0].message.params,
      }),
    ).toBe(true);
    harness.processAllEvents();
    expect(state.zones.deck).toEqual([
      ...(params.bottom ?? []),
      'm1',
      ...[...(params.top ?? [])].reverse(),
    ]);
    expect(state.pendingSlots.size).toBe(0);
  });

  it('界甘露:多选 choosePlayer 默认消息填满下界并可直接提交交换装备', async () => {
    const harness = new SkillTestHarness();
    const state = track(
      makeState({
        players: [
          makePlayer({
            index: 0,
            name: '界吴国太',
            character: '界吴国太',
            hand: ['c1', 'c2'],
            skills: ['界甘露', '回合管理'],
            equipment: { 防具: 'a1' },
            health: 3,
            maxHealth: 3,
          }),
          makePlayer({
            index: 1,
            name: 'P1',
            character: '反',
            skills: [],
            equipment: { 武器: 'w1' },
          }),
          makePlayer({ index: 2, name: 'P2', character: '反', skills: [] }),
        ],
        cardMap: {
          c1: makeCard('c1', '杀', '♠', '7'),
          c2: makeCard('c2', '闪', '♦', '8'),
          w1: makeCard('w1', '诸葛连弩', '♥', 'A', '装备牌', '武器'),
          a1: makeCard('a1', '仁王盾', '♠', '2', '装备牌', '防具'),
        },
        currentPlayerIndex: 0,
        phase: '出牌',
      }),
    );
    await harness.setup(state);
    const P0 = harness.player('界吴国太');

    await P0.triggerAction('界甘露', 'use');
    P0.expectPending('请求回应');

    const snapshot = await actionsAndDrift(state, 0);
    expect(snapshot.drifts).toEqual([]);
    const targetActions = respondActionsOf(snapshot, '界甘露');
    expect(targetActions).toHaveLength(1);
    // 枚举默认值:validTargets=[0,1,2] 前 min=2 个(修复前是占位 {targets:[]} 被拒)
    expect(targetActions[0].validTargets).toEqual([0, 1, 2]);
    expect(targetActions[0].message.params).toEqual({ targets: [0, 1] });

    // (b) 修复前漂移样例:空 targets 仍被引擎拒绝「需要选择两名角色」
    expect(
      validateClientMessage(state, {
        skillId: '界甘露',
        actionType: 'respond',
        ownerId: 0,
        params: { targets: [] },
        baseSeq: state.seq,
      }),
    ).toEqual({ kind: 'rejected', reason: '需要选择两名角色' });

    // (c) 原样提交:座次 0/1 各 1 件装备(X=0 无须弃牌)互换
    expect(
      await P0.tryDispatch({
        skillId: '界甘露',
        actionType: 'respond',
        params: targetActions[0].message.params,
      }),
    ).toBe(true);
    harness.processAllEvents();
    expect(state.players[0].equipment['武器']).toBe('w1');
    expect(state.players[0].equipment['防具']).toBeUndefined();
    expect(state.players[1].equipment['防具']).toBe('a1');
    expect(state.players[1].equipment['武器']).toBeUndefined();
    expect(state.players[0].hand).toEqual(['c1', 'c2']);
    expect(state.players[0].vars['界甘露/usedThisTurn']).toBe(true);
    expect(state.pendingSlots.size).toBe(0);
  });

  it('界节命:mandatory 强制弃牌不被界潜袭禁色过滤,枚举默认 4 张可直接提交', async () => {
    const harness = new SkillTestHarness();
    const state = track(
      makeState({
        players: [
          // 目标座次带「界潜袭/禁黑」:红 3 张 + 黑 5 张,须弃至 4 张即弃 4 张
          makePlayer({
            index: 0,
            name: 'P0',
            character: '界鲁肃',
            hand: ['r1', 'r2', 'b1', 'b2'],
            skills: [],
            health: 4,
            maxHealth: 4,
            tags: ['界潜袭/禁黑'],
          }),
          makePlayer({
            index: 1,
            name: 'P1',
            character: '界荀彧',
            hand: [],
            skills: ['界节命', '闪'],
            health: 3,
            maxHealth: 3,
          }),
          makePlayer({
            index: 2,
            name: 'P2',
            character: '界马岱',
            hand: ['k1'],
            skills: ['杀', '界潜袭'],
            health: 4,
            maxHealth: 4,
          }),
        ],
        cardMap: {
          r1: makeCard('r1', '桃', '♥', '6'),
          r2: makeCard('r2', '闪', '♦', '4'),
          b1: makeCard('b1', '杀', '♣', '4'),
          b2: makeCard('b2', '杀', '♣', 'J'),
          r3: makeCard('r3', '闪', '♥', 'Q'),
          b3: makeCard('b3', '铁索连环', '♣', 'Q', '锦囊牌'),
          b4: makeCard('b4', '兵粮寸断', '♣', '4', '锦囊牌'),
          b5: makeCard('b5', '杀', '♠', '7'),
          k1: makeCard('k1', '杀', '♠', '8'),
        },
        currentPlayerIndex: 2,
        phase: '出牌',
        deck: ['r3', 'b3', 'b4', 'b5'],
      }),
    );
    await harness.setup(state);
    const P0 = harness.player('P0');
    const P1 = harness.player('P1');
    const P2 = harness.player('P2');

    // P2(界马岱)出杀伤害 P1(界荀彧) → 界节命询问发动
    await P2.useCardAndTarget('杀', 'k1', [1]);
    P1.expectPending('请求回应');
    await P1.respond('界节命', { choice: true });
    P1.expectPending('请求回应');
    await P1.respond('界节命', { target: 0 });

    // 目标 P0 摸 4 张(手牌 8)后须弃 4 张:强制选牌询问
    P0.expectPending('请求回应');
    const snapshot = await actionsAndDrift(state, 0);
    expect(snapshot.drifts).toEqual([]);
    const discardActions = respondActionsOf(snapshot, '界节命');
    expect(discardActions).toHaveLength(1);
    const discardParams = discardActions[0].message.params as { cardIds?: string[] };
    // 修复前:界潜袭 禁色 hook 包装 cardFilter 把黑牌滤掉(候选仅 3 红)→ 默认只给
    // 3 张 → validate 判「必须弃置 4 张牌」。修复后候选为全部手牌,默认 4 张。
    expect(discardParams.cardIds).toHaveLength(4);
    expect(
      validateClientMessage(state, {
        skillId: '界节命',
        actionType: 'respond',
        ownerId: 0,
        params: { cardIds: ['r1', 'r2', 'r3'] },
        baseSeq: state.seq,
      }),
    ).toEqual({ kind: 'rejected', reason: '必须弃置 4 张牌' });

    // 观察者座次(1 界荀彧 / 2 界马岱)不得枚举他人 pending 的 confirm 回应
    for (const seat of [1, 2]) {
      expect((await actionsAndDrift(state, seat)).drifts).toEqual([]);
    }

    // (c) 原样提交:弃 4 张后手牌剩 4 张,流程收尾
    const handBeforeDiscard = [...state.players[0].hand];
    expect(handBeforeDiscard).toHaveLength(8);
    expect(
      await P0.tryDispatch({
        skillId: '界节命',
        actionType: 'respond',
        params: discardActions[0].message.params,
      }),
    ).toBe(true);
    harness.processAllEvents();
    const discarded = discardParams.cardIds ?? [];
    expect(state.players[0].hand).toHaveLength(4);
    expect(state.players[0].hand).toEqual(
      handBeforeDiscard.filter((id) => !discarded.includes(id)),
    );
    expect(state.pendingSlots.size).toBe(0);
  });
});

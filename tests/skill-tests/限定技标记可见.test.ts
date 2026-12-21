// 限定技已用标记 / 决堰废除标记 / 界据守时机条件 的客户端可见性回归测试。
//
// 标记唯一权威存储 = player.tags(经「加标签」/「去标签」atom 写,投影到
// view.players[].tags);技能 onMount 的 activeWhen 读视图标签、引擎 validate 读
// state 标签 —— 两侧同判据:
//   1. 使用前:枚举器列出的 use 动作逐个被 validateClientMessage 接受;
//   2. 已用 / 已废除 / 时机不满足:枚举器不再列出该动作(修复前恒列出 → 点了必拒),
//      直接提交仍被引擎 validate 拒绝(权威判据不变);
//   3. 标记同时出现在全量视图(buildView)与增量视图(processedView)的 tags。
import { describe, it, expect, beforeEach } from 'vitest';
import { SkillTestHarness, makeCard, makePlayer, makeState } from '../engine-harness';
import type { PlayerSession } from '../engine-harness';
import '../../src/engine/atoms';
import { applyAtom } from '../../src/engine/core/apply';
import { validateClientMessage } from '../../src/engine/index';
import { enumerateAvailableActions } from '../../src/gameview/availableActions';
import type { ClientMessage, GameState, Json } from '../../src/engine/types';

/** 枚举器为某玩家产出的指定技能 use 动作。 */
function enumeratedUseActions(P: PlayerSession, skillId: string) {
  return enumerateAvailableActions(P.view, P.playerIndex, P.availableActions()).filter(
    (a) => a.message.skillId === skillId && a.message.actionType === 'use',
  );
}

function validateUse(
  state: GameState,
  skillId: string,
  params: Record<string, Json> = {},
  ownerId = 0,
): string | null {
  return (
    validateClientMessage(state, {
      skillId,
      actionType: 'use',
      ownerId,
      params,
      baseSeq: 0,
    })?.reason ?? null
  );
}

/** 使用前:枚举器列出的每个 use 动作都被引擎 validate 接受(客户端枚举 ⊆ 引擎权威)。 */
function expectEnumeratedAccepted(state: GameState, actions: { message: ClientMessage }[]): void {
  expect(actions.length).toBeGreaterThan(0);
  for (const a of actions) {
    expect(
      validateClientMessage(state, a.message),
      `枚举动作应被引擎接受:${JSON.stringify(a.message)}`,
    ).toBeNull();
  }
}

/** 已用后:标签经视图可见、枚举器隐藏、直接提交仍被 validate 拒绝(权威)。 */
function expectUsedHidden(
  harness: SkillTestHarness,
  P0: PlayerSession,
  opts: {
    skillId: string;
    tag: string;
    rejectParams?: Record<string, Json>;
    rejectedReasonPart: string;
  },
): void {
  const { skillId, tag, rejectParams = {}, rejectedReasonPart } = opts;
  expect(harness.state.players[0].tags).toContain(tag);
  // 全量视图与增量视图(applyView)都能看到标签
  expect(P0.view.players[0].tags).toContain(tag);
  expect(P0.processedView.players[0].tags).toContain(tag);
  // 枚举器不再列出 use 动作
  expect(enumeratedUseActions(P0, skillId)).toEqual([]);
  // 直接提交仍被 validate 拒绝
  const reason = validateUse(harness.state, skillId, rejectParams);
  expect(reason).not.toBeNull();
  expect(reason).toContain(rejectedReasonPart);
}

describe('限定技已用标签:客户端可见性', () => {
  let harness: SkillTestHarness;
  beforeEach(() => {
    harness = new SkillTestHarness();
  });

  it('乱武:使用前枚举被接受;使用后标签可见且枚举器隐藏按钮', async () => {
    await harness.setup(
      makeState({
        players: [
          makePlayer({ index: 0, name: 'P0', character: '贾诩', skills: ['乱武'] }),
          makePlayer({ index: 1, name: 'P1', character: '曹操' }),
        ],
        currentPlayerIndex: 0,
        phase: '出牌',
      }),
    );
    const P0 = harness.player('P0');
    const P1 = harness.player('P1');

    const before = enumeratedUseActions(P0, '乱武');
    expect(before.length).toBe(1);
    expectEnumeratedAccepted(harness.state, before);

    await P0.triggerAction('乱武', 'use', {});
    // P1 无杀 → pass → 失去 1 点体力
    await P1.pass();

    expectUsedHidden(harness, P0, {
      skillId: '乱武',
      tag: '乱武/used',
      rejectedReasonPart: '乱武已使用过(限定技)',
    });
  });

  it('界乱武:使用前枚举被接受;使用后标签可见且枚举器隐藏按钮', async () => {
    await harness.setup(
      makeState({
        players: [
          makePlayer({ index: 0, name: 'P0', character: '界贾诩', skills: ['界乱武'] }),
          makePlayer({ index: 1, name: 'P1', character: '曹操' }),
        ],
        currentPlayerIndex: 0,
        phase: '出牌',
      }),
    );
    const P0 = harness.player('P0');
    const P1 = harness.player('P1');

    const before = enumeratedUseActions(P0, '界乱武');
    expect(before.length).toBe(1);
    expectEnumeratedAccepted(harness.state, before);

    await P0.triggerAction('界乱武', 'use', {});
    await P1.pass(); // 主循环问询 → 无杀失血
    await P0.pass(); // 最终杀目标问询 → 放弃

    expectUsedHidden(harness, P0, {
      skillId: '界乱武',
      tag: '乱武/used', // 界乱武沿用乱武的共享已用标签
      rejectedReasonPart: '乱武已使用过(限定技)',
    });
  });

  it('奇谋:选 X 确认后才打标签;使用后枚举器隐藏按钮', async () => {
    await harness.setup(
      makeState({
        players: [
          makePlayer({ index: 0, name: 'P0', character: '界魏延', skills: ['奇谋'] }),
          makePlayer({ index: 1, name: 'P1', character: '曹操' }),
        ],
        currentPlayerIndex: 0,
        phase: '出牌',
      }),
    );
    const P0 = harness.player('P0');

    const before = enumeratedUseActions(P0, '奇谋');
    expect(before.length).toBe(1);
    expectEnumeratedAccepted(harness.state, before);

    await P0.triggerAction('奇谋', 'use', {});
    P0.expectPending('请求回应');
    await P0.respond('奇谋', { option: '1' });

    expectUsedHidden(harness, P0, {
      skillId: '奇谋',
      tag: '奇谋/used',
      rejectedReasonPart: '奇谋已使用过(限定技)',
    });
  });

  it('界焚城:使用前枚举被接受;使用后标签可见且枚举器隐藏按钮', async () => {
    await harness.setup(
      makeState({
        players: [
          makePlayer({ index: 0, name: 'P0', character: '界李儒', skills: ['界焚城'] }),
          makePlayer({ index: 1, name: 'P1', character: '曹操', hand: ['p1a'] }),
        ],
        cardMap: { p1a: makeCard('p1a', '杀') },
        currentPlayerIndex: 0,
        phase: '出牌',
      }),
    );
    const P0 = harness.player('P0');
    const P1 = harness.player('P1');

    const before = enumeratedUseActions(P0, '界焚城');
    expect(before.length).toBe(1);
    expectEnumeratedAccepted(harness.state, before);

    await P0.triggerAction('界焚城', 'use', {});
    P0.expectPending('请求回应'); // 选起点
    await P0.respond('界焚城', { targets: [1] });
    P1.expectPending('请求回应'); // 弃牌确认
    await P1.respond('界焚城', { choice: true });
    P1.expectPending('请求回应'); // 弃牌
    await P1.respond('界焚城', { cardIds: ['p1a'] });

    expectUsedHidden(harness, P0, {
      skillId: '界焚城',
      tag: '界焚城/used',
      rejectedReasonPart: '焚城已使用过(限定技)',
    });
  });

  it('界献州:使用前枚举被接受;使用后标签可见且枚举器隐藏按钮', async () => {
    const weapon = makeCard('w1', '青釭剑', '♠', 'A', '装备牌', '武器');
    await harness.setup(
      makeState({
        players: [
          makePlayer({
            index: 0,
            name: 'P0',
            character: '界刘表',
            skills: ['界献州'],
            health: 2,
            maxHealth: 4,
            equipment: { 武器: 'w1' },
          }),
          makePlayer({ index: 1, name: 'P1', character: '曹操' }),
        ],
        cardMap: { w1: weapon },
        currentPlayerIndex: 0,
        phase: '出牌',
      }),
    );
    const P0 = harness.player('P0');
    const P1 = harness.player('P1');

    const before = enumeratedUseActions(P0, '界献州');
    expect(before.length).toBe(1);
    expectEnumeratedAccepted(harness.state, before);

    await P0.triggerAction('界献州', 'use', { target: 1 });
    P1.expectPending('请求回应');
    await P1.respond('界献州', { choice: true });

    expectUsedHidden(harness, P0, {
      skillId: '界献州',
      tag: '界献州/used',
      rejectParams: { target: 1 },
      rejectedReasonPart: '献州已使用过(限定技)',
    });
  });

  it('界解烦:使用后隐藏;第一轮回合结束用「去标签」清空 → 按钮重新出现并被接受', async () => {
    await harness.setup(
      makeState({
        players: [
          makePlayer({ index: 0, name: 'P0', character: '界韩当', skills: ['界解烦'] }),
          makePlayer({ index: 1, name: 'P1', character: '曹操' }),
        ],
        currentPlayerIndex: 0,
        phase: '出牌',
      }),
    );
    const P0 = harness.player('P0');

    const before = enumeratedUseActions(P0, '界解烦');
    expect(before.length).toBeGreaterThan(0);
    expectEnumeratedAccepted(harness.state, before);

    // 2 人局:目标 P1,P0 攻击范围内包含 P1 → P0 受询问,选令摸牌
    await P0.triggerAction('界解烦', 'use', { target: 1 });
    P0.expectPending('请求回应');
    await P0.respond('界解烦', { choice: false });

    expectUsedHidden(harness, P0, {
      skillId: '界解烦',
      tag: '界解烦/used',
      rejectParams: { target: 1 },
      rejectedReasonPart: '解烦已发动过(限定技)',
    });

    // 第一轮回合结束:before-hook 用「去标签」清空已用标签
    void applyAtom(harness.state, { type: '回合结束', player: 0 });
    await harness.waitForStable();
    harness.processAllEvents();

    expect(harness.state.players[0].tags).not.toContain('界解烦/used');
    expect(P0.processedView.players[0].tags).not.toContain('界解烦/used');
    const after = enumeratedUseActions(P0, '界解烦');
    expect(after.length).toBe(before.length);
    expectEnumeratedAccepted(harness.state, after);
  });

  it('雄乱:只能指定一名其他角色;使用后标签可见且枚举器隐藏按钮', async () => {
    await harness.setup(
      makeState({
        players: [
          makePlayer({ index: 0, name: 'P0', character: '雄乱者', skills: ['雄乱'] }),
          makePlayer({ index: 1, name: 'P1', character: '曹操' }),
          makePlayer({ index: 2, name: 'P2', character: '刘备' }),
        ],
        currentPlayerIndex: 0,
        phase: '出牌',
      }),
    );
    const P0 = harness.player('P0');

    const before = enumeratedUseActions(P0, '雄乱');
    expect(before.length).toBe(2); // P1、P2 各一个动作
    expectEnumeratedAccepted(harness.state, before);

    // 多目标一律拒绝(不能静默只取 targets[0])
    const multiTargetParams: Array<Record<string, Json>> = [
      { targets: [1, 2] },
      { target: 1, targets: [1, 2] },
    ];
    for (const params of multiTargetParams) {
      expect(validateUse(harness.state, '雄乱', params)).toBe('雄乱只能指定一名其他角色');
      await P0.expectRejected({ skillId: '雄乱', actionType: 'use', params });
    }
    // 被拒后状态未被改动
    expect(harness.state.players[0].tags).not.toContain('雄乱/used');
    expect(harness.state.turn.vars['雄乱/目标']).toBeUndefined();
    expect(enumeratedUseActions(P0, '雄乱').length).toBe(2);

    await P0.triggerAction('雄乱', 'use', { target: 1 });

    expectUsedHidden(harness, P0, {
      skillId: '雄乱',
      tag: '雄乱/used',
      rejectParams: { target: 1 },
      rejectedReasonPart: '雄乱已使用过(限定技)',
    });
  });
});

describe('决堰废除标签:客户端可见性', () => {
  let harness: SkillTestHarness;
  beforeEach(() => {
    harness = new SkillTestHarness();
  });

  /** 结束 P0 当前回合(清空限一次用量,保留 tags)。 */
  async function endTurn(): Promise<void> {
    void applyAtom(harness.state, { type: '回合结束', player: 0 });
    await harness.waitForStable();
    harness.processAllEvents();
  }

  it('只废除武器栏 + 新回合:枚举器不再列武器栏,其余栏可列且被 validate 接受', async () => {
    await harness.setup(
      makeState({
        players: [
          makePlayer({ index: 0, name: 'P0', character: '陆抗', skills: ['决堰'] }),
          makePlayer({ index: 1, name: 'P1', character: '曹操' }),
        ],
        currentPlayerIndex: 0,
        phase: '出牌',
      }),
    );
    const P0 = harness.player('P0');

    await P0.triggerAction('决堰', 'use', { slot: '武器' });
    await endTurn();

    const mid = enumeratedUseActions(P0, '决堰');
    expect(mid.map((a) => a.message.params.option)).toEqual(['防具', '坐骑', '宝物']);
    for (const a of mid) {
      expect(validateClientMessage(harness.state, a.message)).toBeNull();
    }
    // 已废除的栏位仍被引擎 validate 拒绝(权威判据不变)
    expect(validateUse(harness.state, '决堰', { slot: '武器' })).toBe('该装备栏已全部废除');
    expect(validateUse(harness.state, '决堰', { option: '武器' })).toBe('该装备栏已全部废除');
    for (const slot of ['防具', '坐骑', '宝物'] as const) {
      expect(validateUse(harness.state, '决堰', { slot })).toBeNull();
    }
  });

  it('全部装备栏废除后:整条决堰动作不再列出,四个选项全部被 validate 拒绝', async () => {
    await harness.setup(
      makeState({
        players: [
          makePlayer({
            index: 0,
            name: 'P0',
            character: '陆抗',
            skills: ['决堰'],
            tags: [
              '决堰/废除:武器',
              '决堰/废除:防具',
              '决堰/废除:进攻马',
              '决堰/废除:防御马',
              '决堰/废除:宝物',
            ],
          }),
          makePlayer({ index: 1, name: 'P1', character: '曹操' }),
        ],
        currentPlayerIndex: 0,
        phase: '出牌',
      }),
    );
    const P0 = harness.player('P0');

    expect(harness.state.players[0].tags).toContain('决堰/废除:宝物');
    expect(P0.view.players[0].tags).toContain('决堰/废除:武器');
    expect(P0.processedView.players[0].tags).toContain('决堰/废除:防御马');
    expect(enumeratedUseActions(P0, '决堰')).toEqual([]);
    for (const slot of ['武器', '防具', '坐骑', '宝物'] as const) {
      expect(validateUse(harness.state, '决堰', { slot })).toBe('该装备栏已全部废除');
      expect(validateUse(harness.state, '决堰', { option: slot })).toBe('该装备栏已全部废除');
    }
  });

  it('废除记入 tags;逐回合废除四栏后枚举器隐藏按钮且 validate 拒绝', async () => {
    await harness.setup(
      makeState({
        players: [
          makePlayer({ index: 0, name: 'P0', character: '陆抗', skills: ['决堰'] }),
          makePlayer({ index: 1, name: 'P1', character: '曹操' }),
        ],
        currentPlayerIndex: 0,
        phase: '出牌',
      }),
    );
    const P0 = harness.player('P0');

    // 使用前:4 个装备栏选项全部被枚举且全部被引擎接受
    const before = enumeratedUseActions(P0, '决堰');
    expect(before.length).toBe(4);
    expectEnumeratedAccepted(harness.state, before);

    // 第 1 次:废除武器栏 → 标签进 state / 全量视图 / 增量视图
    await P0.triggerAction('决堰', 'use', { slot: '武器' });
    expect(harness.state.players[0].tags).toContain('决堰/废除:武器');
    expect(P0.view.players[0].tags).toContain('决堰/废除:武器');
    expect(P0.processedView.players[0].tags).toContain('决堰/废除:武器');
    // 本回合已用:枚举器隐藏、validate 拒绝
    expect(enumeratedUseActions(P0, '决堰')).toEqual([]);
    expect(validateUse(harness.state, '决堰', { slot: '防具' })).toBe('本回合已使用过决堰');

    // 结束回合(清限一次)后:未废除的栏仍可枚举且选项被引擎接受
    await endTurn();
    expect(validateUse(harness.state, '决堰', { slot: '防具' })).toBeNull();
    const mid = enumeratedUseActions(P0, '决堰');
    const midDefense = mid.find((a) => a.message.params.option === '防具');
    expect(midDefense).toBeDefined();
    if (midDefense) expect(validateClientMessage(harness.state, midDefense.message)).toBeNull();

    // 逐回合废除其余三栏(防具 / 坐骑 / 宝物)
    for (const slot of ['防具', '坐骑', '宝物'] as const) {
      await P0.triggerAction('决堰', 'use', { slot });
      await endTurn();
    }
    expect(harness.state.players[0].tags).toEqual(
      expect.arrayContaining([
        '决堰/废除:武器',
        '决堰/废除:防具',
        '决堰/废除:进攻马',
        '决堰/废除:防御马',
        '决堰/废除:宝物',
      ]),
    );
    expect(P0.processedView.players[0].tags).toContain('决堰/废除:宝物');

    // 全部废除且新回合:枚举器不再列出决堰,直接提交全部被拒
    expect(enumeratedUseActions(P0, '决堰')).toEqual([]);
    for (const slot of ['武器', '防具', '坐骑', '宝物'] as const) {
      expect(validateUse(harness.state, '决堰', { slot })).toBe('该装备栏已全部废除');
      expect(validateUse(harness.state, '决堰', { option: slot })).toBe('该装备栏已全部废除');
    }
  });
});

describe('界据守:结束阶段确认入口(真实回合链路)', () => {
  let harness: SkillTestHarness;
  beforeEach(() => {
    harness = new SkillTestHarness();
  });

  function buildDeck(cardMap: Record<string, ReturnType<typeof makeCard>>, n: number): string[] {
    const ids: string[] = [];
    for (let i = 0; i < n; i++) {
      const id = `dk${i}`;
      cardMap[id] = makeCard(id, '杀', '♠', String(i + 2));
      ids.push(id);
    }
    return ids;
  }

  function pendingRequestType(state: GameState, seat = 0): string | null {
    const atom = state.pendingSlots.get(seat)?.atom as { requestType?: string } | undefined;
    return atom?.requestType ?? null;
  }

  function jushouState(
    opts: {
      hand?: string[];
      tags?: string[];
      vars?: Record<string, Json>;
      phase?: GameState['phase'];
    } = {},
  ): GameState {
    const cardMap: Record<string, ReturnType<typeof makeCard>> = {};
    for (const id of opts.hand ?? []) {
      cardMap[id] = makeCard(id, '闪', '♥', '2');
    }
    const deck = buildDeck(cardMap, 6);
    return makeState({
      players: [
        makePlayer({
          index: 0,
          name: 'P0',
          character: '界曹仁',
          skills: ['界据守', '回合管理'],
          hand: opts.hand ?? [],
          ...(opts.tags !== undefined ? { tags: opts.tags } : {}),
          ...(opts.vars !== undefined ? { vars: opts.vars } : {}),
        }),
        makePlayer({ index: 1, name: 'P1', character: '曹操', skills: [] }),
      ],
      cardMap,
      currentPlayerIndex: 0,
      phase: opts.phase ?? '出牌',
      deck,
      processing: [],
      discardPile: [],
    });
  }

  it('出牌阶段结束 → 结束阶段询问界据守 → 确认 → 翻面标签/已用可见 + 摸 4 + 弃牌', async () => {
    await harness.setup(jushouState({}));
    const P0 = harness.player('P0');

    await P0.triggerAction('回合管理', 'end', {});
    // 经弃牌阶段推进到结束阶段 → 收到 confirm 询问
    expect(pendingRequestType(harness.state)).toBe('界据守/confirm');

    await P0.respond('界据守', { choice: true });

    // 翻面标签走 tags 通道(全量视图 + 增量视图);本回合已用走 turnUsage 投影
    expect(harness.state.players[0].tags).toContain('据守/翻面');
    expect(P0.view.players[0].tags).toContain('据守/翻面');
    expect(P0.processedView.players[0].tags).toContain('据守/翻面');
    expect(P0.view.players[0].turnUsage?.['据守/usedThisTurn']).toBeTruthy();
    // 摸 4 张,进入 界据守/弃牌 强制弃牌
    expect(harness.state.players[0].hand.length).toBe(4);
    expect(pendingRequestType(harness.state)).toBe('界据守/弃牌');

    // 旧主动 use 入口已移除
    expect(enumeratedUseActions(P0, '界据守')).toEqual([]);
    expect(validateUse(harness.state, '界据守')).not.toBeNull();

    // 回应弃牌完成结算,回合推进到下家
    await P0.respond('界据守', { cardId: harness.state.players[0].hand[0] });
    await harness.waitForStable();
    harness.processAllEvents();
    expect(harness.state.players[0].hand.length).toBe(3);
    expect(harness.state.currentPlayerIndex).toBe(1);
    expect(pendingRequestType(harness.state)).toBeNull();
  });

  it('取消(不发动)→ 无效果且回合正常推进到下家', async () => {
    await harness.setup(jushouState({ hand: ['h0'] }));
    const P0 = harness.player('P0');

    await P0.triggerAction('回合管理', 'end', {});
    expect(pendingRequestType(harness.state)).toBe('界据守/confirm');
    await P0.respond('界据守', { choice: false });

    expect(harness.state.players[0].hand.length).toBe(1);
    expect(harness.state.players[0].tags).not.toContain('据守/翻面');
    expect(harness.state.players[0].vars['据守/usedThisTurn']).toBeUndefined();
    expect(harness.state.zones.deck.length).toBe(6);
    expect(harness.state.currentPlayerIndex).toBe(1);
    expect(pendingRequestType(harness.state)).toBeNull();
  });

  it('超时默认(不发动)→ 无效果且回合正常推进到下家', async () => {
    await harness.setup(jushouState({ hand: ['h0'] }));
    const P0 = harness.player('P0');

    await P0.triggerAction('回合管理', 'end', {});
    expect(pendingRequestType(harness.state)).toBe('界据守/confirm');
    await P0.pass();

    expect(harness.state.players[0].hand.length).toBe(1);
    expect(harness.state.players[0].tags).not.toContain('据守/翻面');
    expect(harness.state.players[0].vars['据守/usedThisTurn']).toBeUndefined();
    expect(harness.state.zones.deck.length).toBe(6);
    expect(harness.state.currentPlayerIndex).toBe(1);
    expect(pendingRequestType(harness.state)).toBeNull();
  });

  it('已翻面(持有 据守/翻面 标签)→ 不询问,回合正常推进', async () => {
    await harness.setup(jushouState({ hand: ['h0'], tags: ['据守/翻面'] }));
    const P0 = harness.player('P0');

    await P0.triggerAction('回合管理', 'end', {});

    expect(harness.state.players[0].hand.length).toBe(1);
    expect(harness.state.zones.deck.length).toBe(6);
    expect(harness.state.currentPlayerIndex).toBe(1);
    expect(pendingRequestType(harness.state)).toBeNull();
  });

  it('本回合已发动(usedThisTurn 已置)→ 不询问,回合正常推进', async () => {
    await harness.setup(jushouState({ hand: ['h0'], vars: { '据守/usedThisTurn': true } }));
    const P0 = harness.player('P0');

    await P0.triggerAction('回合管理', 'end', {});

    expect(harness.state.players[0].hand.length).toBe(1);
    expect(harness.state.zones.deck.length).toBe(6);
    expect(harness.state.currentPlayerIndex).toBe(1);
    expect(pendingRequestType(harness.state)).toBeNull();
  });

  it('手牌超限(有 __弃牌)→ 先完成弃牌、再询问界据守,顺序正确', async () => {
    await harness.setup(jushouState({ hand: ['c1', 'c2', 'c3', 'c4', 'c5'] }));
    const P0 = harness.player('P0');

    await P0.triggerAction('回合管理', 'end', {});
    expect(pendingRequestType(harness.state)).toBe('__弃牌');

    await P0.respond('系统规则', { cardIds: ['c1'] });
    expect(harness.state.players[0].hand.length).toBe(4);
    expect(pendingRequestType(harness.state)).toBe('界据守/confirm');
  });
});

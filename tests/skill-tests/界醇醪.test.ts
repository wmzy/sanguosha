// 界醇醪(界程普·吴·被动技)测试
//   你或你相邻角色的【杀】因弃置置入弃牌堆后,将之置于你的武将牌上,称为"醇"。
//   当一名角色处于濒死状态时,你可以移去X张"醇"视为其使用一张【酒】
//   (X为本轮以此法使用【酒】的次数)。
//
// 官方来源:三国杀 OL 界限突破 hero/620。
//
// 验证:
//   1. 存醇:owner 弃杀 → 加入醇列表
//   2. 存醇:相邻角色弃杀 → 加入醇列表(双人局互为相邻)
//   3. 存醇:非相邻角色弃杀 → 不加入
//   4. 存醇:弃非杀(桃/闪)→ 不加入
//   5. 存醇:重复弃同一杀 id 不重复入库
//   6. 用醇 X=1:首次使用,移去 1 张醇 → 视为酒 → 救回
//   7. 用醇 X=2:同轮第二次使用,需 2 张醇
//   8. 用醇:轮次切换后 X 重置为 1
//   9. 用醇 reject:醇数不足 X 时被拒
//  10. 用醇 reject:无求桃 pending 时被拒
import { describe, it, expect, beforeEach } from 'vitest';
import {
  SkillTestHarness,
  makeCard,
  makePlayer as sharedMakePlayer,
  makeState,
} from '../engine-harness';
import '../../src/engine/atoms';
import { applyAtom } from '../../src/engine/core/apply';
import { runDamageFlow } from '../../src/engine/flows/damage';
import { buildView, validateClientMessage } from '../../src/engine/index';
import {
  CHUN_MARK_PREFIX,
  CHUN_USED_MARK_ID,
  canRescueWithChun,
  chunCostX,
  chunCountOfMarks,
  chunUsedThisRoundOfMarks,
} from '../../src/engine/skills/界醇醪';
import { auditActionEnumeration } from '../../src/server/action-audit';
import {
  botSkillActions,
  enumerateBotActions,
  resetBotActionCache,
} from '../../src/server/bot';
import type { GameState, Mark } from '../../src/engine/types';

const makePlayer = (
  o: Parameters<typeof sharedMakePlayer>[0] & { faction?: '魏' | '蜀' | '吴' | '群' },
) => ({
  ...sharedMakePlayer({ character: '界程普', ...o }),
  faction: o.faction ?? '吴',
});

/** 构造一枚"醇"标记("醇"经 marks 投影到 view) */
function 醇Mark(cardId: string, scope: number): Mark {
  return { id: `${CHUN_MARK_PREFIX}${cardId}`, scope, payload: { cardId } };
}

/** 构造「本轮已用」标记(单枚,payload { round, used }) */
function 已用Mark(scope: number, round: number, used: number): Mark {
  return { id: CHUN_USED_MARK_ID, scope, payload: { round, used } };
}

/** 取 owner 的醇列表(测试辅助;从 marks 读取,与 view 同源) */
function 醇列表(state: GameState, ownerId: number): string[] {
  return (state.players[ownerId].marks ?? [])
    .filter((m) => m.id.startsWith(CHUN_MARK_PREFIX))
    .map(
      (m) =>
        (m.payload as { cardId?: string } | undefined)?.cardId ??
        m.id.slice(CHUN_MARK_PREFIX.length),
    );
}

/** 本轮已用次数(与引擎 validate 同源:mark 的 payload.round 与当前轮次比对) */
function 本轮已用(state: GameState, ownerId: number): number {
  return chunUsedThisRoundOfMarks(state.players[ownerId].marks ?? [], state.turn.round);
}

/** 「本轮已用」标记的 payload(供断言 { round, used }) */
function 已用标记Payload(state: GameState, ownerId: number): unknown {
  return (state.players[ownerId].marks ?? []).find((m) => m.id === CHUN_USED_MARK_ID)?.payload;
}

describe('界醇醪', () => {
  let harness: SkillTestHarness;

  beforeEach(() => {
    harness = new SkillTestHarness();
  });

  // ─── 1. 存醇:owner 弃杀 ─────────────────────────────

  it('存醇:owner 弃杀 → 加入醇列表', async () => {
    const slash = makeCard('s1', '杀', '♠', '7');
    const state: GameState = makeState({
      players: [
        makePlayer({
          index: 0,
          name: 'P0',
          hand: ['s1'],
          skills: ['界醇醪', '杀', '闪'],
        }),
        makePlayer({ index: 1, name: 'P1', hand: [], skills: ['闪'] }),
      ],
      cardMap: { s1: slash },
      currentPlayerIndex: 0,
      phase: '出牌',
    });
    await harness.setup(state);

    // 直接 applyAtom(弃置) 触发界醇醪 after-hook
    await applyAtom(harness.state, { type: '弃置', player: 0, cardIds: ['s1'] });
    await harness.waitForStable();

    const list = 醇列表(harness.state, 0);
    expect(list).toContain('s1');
    // 杀物理上仍在弃牌堆(只是被 earmark 为醇)
    expect(harness.state.zones.discardPile).toContain('s1');
  });

  // ─── 2. 存醇:相邻角色弃杀 ─────────────────────────────

  it('存醇:相邻角色(P1)弃杀 → 加入 P0 醇列表(双人局互为相邻)', async () => {
    const slash = makeCard('s1', '杀', '♠', '7');
    const state: GameState = makeState({
      players: [
        makePlayer({
          index: 0,
          name: 'P0',
          hand: [],
          skills: ['界醇醪', '杀', '闪'],
        }),
        makePlayer({ index: 1, name: 'P1', hand: ['s1'], skills: ['闪'] }),
      ],
      cardMap: { s1: slash },
      currentPlayerIndex: 0,
      phase: '出牌',
    });
    await harness.setup(state);

    await applyAtom(harness.state, { type: '弃置', player: 1, cardIds: ['s1'] });
    await harness.waitForStable();

    const list = 醇列表(harness.state, 0);
    expect(list).toContain('s1');
  });

  // ─── 3. 存醇:非相邻角色弃杀 ─────────────────────────────

  it('存醇:非相邻角色弃杀 → 不加入(四人局 P0 vs P2 不相邻)', async () => {
    const slash = makeCard('s1', '杀', '♠', '7');
    const state: GameState = makeState({
      players: [
        makePlayer({
          index: 0,
          name: 'P0',
          hand: [],
          skills: ['界醇醪', '杀', '闪'],
        }),
        makePlayer({ index: 1, name: 'P1', hand: [], skills: ['闪'] }),
        makePlayer({ index: 2, name: 'P2', hand: [], skills: ['闪'] }),
        makePlayer({ index: 3, name: 'P3', hand: ['s1'], skills: ['闪'] }),
      ],
      cardMap: { s1: slash },
      currentPlayerIndex: 0,
      phase: '出牌',
    });
    await harness.setup(state);

    // 四人局 P0 相邻:P3(左), P1(右)。P2 不相邻
    await applyAtom(harness.state, { type: '弃置', player: 2, cardIds: ['s1'] });
    await harness.waitForStable();

    const list = 醇列表(harness.state, 0);
    expect(list).not.toContain('s1');
  });

  // ─── 4. 存醇:弃非杀 ─────────────────────────────

  it('存醇:弃桃/闪 → 不加入醇列表', async () => {
    const peach = makeCard('p1', '桃', '♥', '5');
    const dodge = makeCard('d1', '闪', '♣', '3');
    const state: GameState = makeState({
      players: [
        makePlayer({
          index: 0,
          name: 'P0',
          hand: ['p1', 'd1'],
          skills: ['界醇醪', '杀', '闪'],
        }),
        makePlayer({ index: 1, name: 'P1', hand: [], skills: ['闪'] }),
      ],
      cardMap: { p1: peach, d1: dodge },
      currentPlayerIndex: 0,
      phase: '出牌',
    });
    await harness.setup(state);

    await applyAtom(harness.state, {
      type: '弃置',
      player: 0,
      cardIds: ['p1', 'd1'],
    });
    await harness.waitForStable();

    const list = 醇列表(harness.state, 0);
    expect(list).toEqual([]);
  });

  // ─── 5. 存醇:重复弃同一杀 id 不重复入库 ─────────────────────────────

  it('存醇:重复弃同一杀 id → 不重复入库(after-hook 去重)', async () => {
    const slash = makeCard('s1', '杀', '♠', '7');
    const state: GameState = makeState({
      players: [
        makePlayer({
          index: 0,
          name: 'P0',
          hand: ['s1'],
          skills: ['界醇醪', '杀', '闪'],
        }),
        makePlayer({ index: 1, name: 'P1', hand: [], skills: ['闪'] }),
      ],
      cardMap: { s1: slash },
      currentPlayerIndex: 0,
      phase: '出牌',
    });
    await harness.setup(state);

    // 预置 s1 已在醇列表(模拟此前已存入),再次弃置同一张杀 → 去重后仍只一张
    harness.state.players[0].marks = [醇Mark('s1', 0)];
    harness.rebuildViews();

    await applyAtom(harness.state, { type: '弃置', player: 0, cardIds: ['s1'] });
    await harness.waitForStable();

    expect(醇列表(harness.state, 0)).toEqual(['s1']);
    expect(harness.state.zones.discardPile).toContain('s1');
  });

  // ─── 6. 用醇 X=1:首次使用 ─────────────────────────────

  it('用醇 X=1:首次使用移去 1 张醇 → 视为酒 → 救回濒死者', async () => {
    const slashForDamage = makeCard('sd', '杀', '♠', 'A'); // P0 用于出杀造成伤害
    const slashFor醇 = makeCard('sc', '杀', '♠', '2'); // 用于弃置作醇
    const tao = makeCard('t1', '桃', '♥', '5'); // 让求桃询问 P0(normal),P0 选 用醇醪
    const state: GameState = makeState({
      players: [
        makePlayer({
          index: 0,
          name: 'P0',
          hand: [slashForDamage.id, 't1'],
          skills: ['界醇醪', '杀', '闪'],
        }),
        makePlayer({
          index: 1,
          name: 'P1',
          hand: [],
          skills: ['闪'],
          health: 1, // 1 血,中杀即濒死
        }),
      ],
      cardMap: { sd: slashForDamage, sc: slashFor醇, t1: tao },
      currentPlayerIndex: 0,
      phase: '出牌',
    });
    await harness.setup(state);
    const P0 = harness.player('P0');
    const _P1 = harness.player('P1');

    // 预置醇:把 sc 加到 P0 醇列表(模拟此前的存醇流程,避免依赖时序)
    // 先把 sc 加入 discardPile + 醇 marks
    harness.state.zones.discardPile.push('sc');
    harness.state.players[0].marks = [醇Mark('sc', 0)];
    harness.rebuildViews();

    // P0 出杀打 P1(1血) → 濒死
    await P0.useCardAndTarget('杀', 'sd', [1]);
    // P1 0 手牌 → 询问闪 skip → 直接受伤濒死 → 求桃(P0 有桃→normal)
    // P1 HP=0 → 触发濒死 → 求桃
    expect(harness.state.players[1].health).toBe(0);
    // 模块 C:逆时针从当前回合 P0 起 → P0 先被问(P0 有醇醪)
    P0.expectPending('请求回应');
    // P0 用醇醪
    await P0.respond('界醇醪', {});

    // 醇被消耗,濒死者被救回(回复 1 体力)
    expect(harness.state.players[1].health).toBe(1);
    expect(醇列表(harness.state, 0)).toEqual([]);
    expect(本轮已用(harness.state, 0)).toBe(1);
    expect(已用标记Payload(harness.state, 0)).toEqual({
      round: harness.state.turn.round,
      used: 1,
    });
  });

  // ─── 7. 用醇 X=2:同轮第二次使用,需 2 张醇 ────────────────────

  it('用醇 X=2:同轮第二次使用需 2 张醇 → 成功', async () => {
    const tao = makeCard('t1', '桃', '♥', '5'); // 让求桃询问 P0
    const state: GameState = makeState({
      players: [
        makePlayer({
          index: 0,
          name: 'P0',
          hand: ['t1'],
          skills: ['界醇醪', '杀', '闪'],
        }),
        makePlayer({
          index: 1,
          name: 'P1',
          hand: [],
          skills: ['闪'],
          health: 1,
        }),
      ],
      cardMap: { t1: tao },
      currentPlayerIndex: 0,
      phase: '出牌',
    });
    await harness.setup(state);
    const P0 = harness.player('P0');
    const _P1 = harness.player('P1');

    // 预置 3 张醇(足以 X=1 + X=2)
    harness.state.zones.discardPile.push('sc1', 'sc2', 'sc3');
    harness.state.players[0].marks = [
      醇Mark('sc1', 0),
      醇Mark('sc2', 0),
      醇Mark('sc3', 0),
    ];
    harness.rebuildViews();

    // 第一次濒死:X=1,用 1 醇
    void runDamageFlow(harness.state, 0, 1, 1);
    await harness.waitForStable();
    // 模块 C:逆时针从当前回合 P0 起 → P0 先被问
    await P0.respond('界醇醪', {});
    expect(harness.state.players[1].health).toBe(1);
    expect(醇列表(harness.state, 0)).toEqual(['sc2', 'sc3']); // 移去 1 张

    // 第二次濒死:X=2,用 2 醇
    void runDamageFlow(harness.state, 0, 1, 1);
    await harness.waitForStable();
    // 模块 C:P0 先被问
    await P0.respond('界醇醪', {}); // X=2 需 2 醇,P0 有 2 醇 → 成功
    expect(harness.state.players[1].health).toBe(1);
    expect(醇列表(harness.state, 0)).toEqual([]); // 移去 2 张
    expect(本轮已用(harness.state, 0)).toBe(2);
    expect(已用标记Payload(harness.state, 0)).toEqual({
      round: harness.state.turn.round,
      used: 2,
    });
  });

  // ─── 9. 用醇 reject:醇数不足 X 时被拒 ─────────────────────────────

  it('用醇 reject:醇数不足 X → 拒绝', async () => {
    // 制造 X=2 但只有 1 醇的场景:先成功用 1 次(X=1 用 1 醇),然后再次濒死但只剩 0 醇
    const tao = makeCard('t1', '桃', '♥', '5'); // 让求桃询问 P0
    const state: GameState = makeState({
      players: [
        makePlayer({
          index: 0,
          name: 'P0',
          hand: ['t1'],
          skills: ['界醇醪', '杀', '闪'],
        }),
        makePlayer({
          index: 1,
          name: 'P1',
          hand: [],
          skills: ['闪'],
          health: 1,
        }),
      ],
      cardMap: { t1: tao },
      currentPlayerIndex: 0,
      phase: '出牌',
    });
    await harness.setup(state);
    const P0 = harness.player('P0');
    const _P1 = harness.player('P1');

    // 预置 1 张醇
    harness.state.zones.discardPile.push('sc');
    harness.state.players[0].marks = [醇Mark('sc', 0)];
    harness.rebuildViews();

    // 第一次濒死:直接造成伤害(P1 1血 → 0 → 濒死)→ 用 1 醇救回
    void runDamageFlow(harness.state, 0, 1, 1);
    await harness.waitForStable();
    expect(harness.state.players[1].health).toBe(0);
    // 模块 C:逆时针从当前回合 P0 起 → P0 先被问
    await P0.respond('界醇醪', {}); // 用 1 醇救(X=1)
    expect(harness.state.players[1].health).toBe(1);
    expect(醇列表(harness.state, 0)).toEqual([]);
    expect(本轮已用(harness.state, 0)).toBe(1);

    // 第二次濒死:再造成伤害
    void runDamageFlow(harness.state, 0, 1, 1);
    await harness.waitForStable();
    expect(harness.state.players[1].health).toBe(0);
    // 模块 C:P0 先被问 → 但 X=2 需要 2 醇,P0 有 0 醇 → reject
    await P0.expectRejected({
      skillId: '界醇醪',
      actionType: 'respond',
      params: {},
    });
    // 让 P0 超时(放弃)→ P1 未被救 → 击杀
    await P0.pass();
  });

  // ─── 10. 用醇 reject:无求桃 pending 时被拒 ─────────────────────────────

  it('用醇 reject:无求桃 pending → 拒绝', async () => {
    const state: GameState = makeState({
      players: [
        makePlayer({
          index: 0,
          name: 'P0',
          hand: [],
          skills: ['界醇醪', '杀', '闪'],
        }),
        makePlayer({ index: 1, name: 'P1', hand: [], skills: ['闪'] }),
      ],
      cardMap: {},
      currentPlayerIndex: 0,
      phase: '出牌',
    });
    await harness.setup(state);
    const P0 = harness.player('P0');

    // 预置醇
    harness.state.players[0].marks = [醇Mark('fake醇', 0)];
    harness.rebuildViews();

    // 无 pending → reject
    await P0.expectRejected({
      skillId: '界醇醪',
      actionType: 'respond',
      params: {},
    });
  });

  // ─── 8. 用醇:轮次切换后 X 重置为 1 ────────────────────

  it('用醇:轮次切换后 X 重置为 1', async () => {
    const tao = makeCard('t1', '桃', '♥', '5'); // 让求桃询问 P0
    const state: GameState = makeState({
      players: [
        makePlayer({
          index: 0,
          name: 'P0',
          hand: ['t1'],
          skills: ['界醇醪', '杀', '闪'],
        }),
        makePlayer({
          index: 1,
          name: 'P1',
          hand: [],
          skills: ['闪'],
          health: 1,
        }),
      ],
      cardMap: { t1: tao },
      currentPlayerIndex: 0,
      phase: '出牌',
    });
    await harness.setup(state);
    const P0 = harness.player('P0');
    const _P1 = harness.player('P1');

    // 预置 3 张醇
    harness.state.zones.discardPile.push('sc1', 'sc2', 'sc3');
    harness.state.players[0].marks = [
      醇Mark('sc1', 0),
      醇Mark('sc2', 0),
      醇Mark('sc3', 0),
      // 第一轮已用过 1 次(payload.round=1)
      已用Mark(0, 1, 1),
    ];
    harness.rebuildViews();

    // 切换到第二轮(已用标记 payload.round=1 与当前轮 2 不同 → X 重置为 1)
    harness.state.turn.round = 2;
    harness.rebuildViews();

    // 濒死:P0 用醇 · computeX 发现 lastRound(1) ≠ currentRound(2) → 重置 → X=1
    void runDamageFlow(harness.state, 0, 1, 1);
    await harness.waitForStable();
    // 模块 C:逆时针从当前回合 P0 起 → P0 先被问
    await P0.respond('界醇醪', {}); // 若 X=2 需 2 醇,但 X 重置为 1 → 只需 1 醇 → 成功
    expect(harness.state.players[1].health).toBe(1);
    expect(醇列表(harness.state, 0)).toEqual(['sc2', 'sc3']); // 只移去 1 张(X=1)
    // 旧轮次标记失效 → 本轮已用重置为 0 后又 +1 = 1
    expect(本轮已用(harness.state, 0)).toBe(1);
    expect(已用标记Payload(harness.state, 0)).toEqual({ round: 2, used: 1 });
  });

  // ─── 11. 契约盲区回归:marks 投影 view + 同源谓词/activeWhen + 审计为空 ──

  it('契约盲区回归:醇数与本轮已用经 marks 投影 view,activeWhen 与 validate 同源(醇不足不显示按钮),求桃 pending 审计为空', async () => {
    const tao = makeCard('t1', '桃', '♥', '5');
    const state: GameState = makeState({
      players: [
        makePlayer({
          index: 0,
          name: 'P0',
          hand: ['t1'],
          skills: ['界醇醪', '回合管理'],
        }),
        makePlayer({
          index: 1,
          name: 'P1',
          hand: [],
          skills: ['闪'],
          health: 1,
        }),
      ],
      cardMap: { t1: tao },
      currentPlayerIndex: 0,
      phase: '出牌',
    });
    state.turn.round = 3;
    await harness.setup(state);
    const P0 = harness.player('P0');

    // 预置 1 张醇 + 本轮(X=3)已用 1 次 → 需要 X=2 张,醇数不足
    harness.state.players[0].marks = [醇Mark('sc', 0), 已用Mark(0, 3, 1)];
    harness.rebuildViews();

    void runDamageFlow(harness.state, 0, 1, 1);
    await harness.waitForStable();
    expect(harness.state.players[1].health).toBe(0);
    P0.expectPending('请求回应');

    const view = buildView(harness.state, 0);
    // marks 投影到 view:1 张醇 + 本轮已用标记(round=3, used=1)
    expect(view.players[0].marks.filter((m) => m.id.startsWith(CHUN_MARK_PREFIX))).toHaveLength(
      1,
    );
    expect(view.players[0].marks.find((m) => m.id === CHUN_USED_MARK_ID)?.payload).toEqual({
      round: 3,
      used: 1,
    });

    // 同源纯谓词:validate 与 mount activeWhen 读同一份 marks + round
    const viewMarks = view.players[0].marks;
    expect(chunCountOfMarks(viewMarks)).toBe(1);
    expect(chunUsedThisRoundOfMarks(viewMarks, view.turn.round)).toBe(1);
    expect(chunCostX(viewMarks, view.turn.round)).toBe(2);
    expect(canRescueWithChun(viewMarks, view.turn.round)).toBe(false);

    // 枚举器:醇数不足 → 按钮 activeWhen false;所有枚举动作仍被引擎接受
    resetBotActionCache();
    const skillActions = await botSkillActions(harness.state, 0);
    const chunAction = skillActions.find(
      (a) => a.skillId === '界醇醪' && a.actionType === 'respond',
    );
    expect(chunAction).toBeDefined();
    expect(chunAction?.activeWhen?.({ view, perspectiveIdx: 0 })).toBe(false);
    // 求桃窗口:醇不足 → 枚举器不产出界醇醪救援按钮(P3 无牌救援分支读同一 activeWhen)
    const actions = enumerateBotActions(view, 0, skillActions);
    expect(
      actions.some((a) => a.message.skillId === '界醇醪' && a.message.actionType === 'respond'),
    ).toBe(false);
    expect(auditActionEnumeration(harness.state, 0, skillActions)).toEqual([]);

    // validate 拒「醇数不足」
    const rejected = validateClientMessage(harness.state, {
      skillId: '界醇醪',
      actionType: 'respond',
      ownerId: 0,
      params: {},
      baseSeq: harness.state.seq,
    });
    expect(rejected?.reason).toBe('醇数不足');

    // 补足到 2 张醇 → X=2 足够:activeWhen true、validate 接受、respond 成功
    harness.state.players[0].marks = [
      醇Mark('sc', 0),
      醇Mark('sc2', 0),
      已用Mark(0, 3, 1),
    ];
    harness.rebuildViews();
    const view2 = buildView(harness.state, 0);
    const chunAction2 = (await botSkillActions(harness.state, 0)).find(
      (a) => a.skillId === '界醇醪' && a.actionType === 'respond',
    );
    expect(canRescueWithChun(view2.players[0].marks, view2.turn.round)).toBe(true);
    expect(chunAction2?.activeWhen?.({ view: view2, perspectiveIdx: 0 })).toBe(true);
    // 醇足够 → 求桃窗口枚举出界醇醪无牌救援动作,且该动作被引擎 validate 接受
    const actions2 = enumerateBotActions(view2, 0, skillActions);
    const chunRespond = actions2.find(
      (a) => a.message.skillId === '界醇醪' && a.message.actionType === 'respond',
    );
    expect(chunRespond).toBeDefined();
    expect(chunRespond?.message.params).toEqual({});
    expect(validateClientMessage(harness.state, chunRespond!.message)).toBeNull();
    expect(auditActionEnumeration(harness.state, 0, skillActions)).toEqual([]);

    // 直接提交枚举出的动作(端到端)
    await P0.triggerAction(
      chunRespond!.message.skillId,
      chunRespond!.message.actionType,
      chunRespond!.message.params,
    );
    expect(harness.state.players[1].health).toBe(1);
    // 移去 2 张醇 + 本轮已用更新为 { round: 3, used: 2 },均经 marks 投影到 view
    const view3 = buildView(harness.state, 0);
    expect(醇列表(harness.state, 0)).toEqual([]);
    expect(view3.players[0].marks.filter((m) => m.id.startsWith(CHUN_MARK_PREFIX))).toEqual([]);
    expect(view3.players[0].marks.find((m) => m.id === CHUN_USED_MARK_ID)?.payload).toEqual({
      round: 3,
      used: 2,
    });
  });
});

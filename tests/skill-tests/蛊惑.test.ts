// 蛊惑(于吉·主动技)行为测试:
//   1. 无人质疑 → 声明杀生效(目标受伤,扣牌入弃牌堆)
//   2. 质疑真牌 → 质疑者失1体力,声明杀仍生效(目标受伤)
//   3. 质疑假牌 → 质疑者获得此牌,作废(无伤害,扣牌归质疑者)
//   4. 声明桃·无人质疑 → 回复1体力
//   5. 限一次:同回合再次蛊惑被拒
//   6. 非法声明/非出牌阶段/无手牌 被拒
import { describe, it, expect, beforeEach } from 'vitest';
import { SkillTestHarness, makeState } from '../engine-harness';
import '../../src/engine/atoms';
import { validateClientMessage, buildView } from '../../src/engine/index';
import { markOncePerTurn } from '../../src/engine/rules/once-per-turn';
import { incSlashUsed } from '../../src/engine/rules/slash-quota';
import { auditActionEnumeration } from '../../src/server/action-audit';
import {
  botSkillActions,
  enumerateBotActions,
  resetBotActionCache,
} from '../../src/server/bot';
import type { Card, GameState, TurnPhase } from '../../src/engine/types';

function mkCard(
  id: string,
  name: string,
  suit: '♠' | '♥' | '♣' | '♦' = '♠',
  rank = '7',
  type: '基本牌' | '锦囊牌' | '装备牌' = '基本牌',
): Card {
  const color = suit === '♥' || suit === '♦' ? '红' : '黑';
  return { id, name, suit, color, rank, type };
}

function mkPlayer(opts: {
  index: number;
  name: string;
  character: string;
  hand?: string[];
  skills?: string[];
  health?: number;
  maxHealth?: number;
  equipment?: GameState['players'][number]['equipment'];
}): GameState['players'][number] {
  return {
    index: opts.index,
    name: opts.name,
    character: opts.character,
    health: opts.health ?? 4,
    maxHealth: opts.maxHealth ?? 4,
    alive: true,
    hand: opts.hand ?? [],
    equipment: opts.equipment ?? {},
    skills: opts.skills ?? [],
    vars: {},
    marks: [],
    pendingTricks: [],
    tags: [],
    judgeZone: [],
  };
}

/** 当前唯一阻塞型 pending 的 target(请求回应/询问闪 等)。
 *  跳过 isPaused slot(respond execute 内部创建新 pending 时,旧 slot 仍留但已 pause)。 */
function pendingTarget(state: GameState): number | undefined {
  const slots = [...state.pendingSlots.values()].filter((s) => !s.isPaused);
  if (slots.length === 0) return undefined;
  const atom = slots[0].atom as { target?: number; player?: number };
  return atom.target ?? atom.player;
}

/** 当前 pending 的 atom type */
function pendingType(state: GameState): string | undefined {
  const slots = [...state.pendingSlots.values()].filter((s) => !s.isPaused);
  if (slots.length === 0) return undefined;
  return (slots[0].atom as { type: string }).type;
}

function baseState(opts: {
  yujiHand: string[];
  p1Hand?: string[];
  p2Hand?: string[];
  yujiHealth?: number;
  yujiMax?: number;
  cardMap: Record<string, Card>;
  phase?: TurnPhase;
}): GameState {
  return makeState({
    players: [
      mkPlayer({
        index: 0,
        name: '于吉',
        character: '于吉',
        skills: ['蛊惑'],
        hand: opts.yujiHand,
        health: opts.yujiHealth ?? 3,
        maxHealth: opts.yujiMax ?? 3,
      }),
      mkPlayer({ index: 1, name: 'P1', character: '反', hand: opts.p1Hand ?? [], skills: ['闪'] }),
      mkPlayer({ index: 2, name: 'P2', character: '反', hand: opts.p2Hand ?? [], skills: ['闪'] }),
    ],
    cardMap: opts.cardMap,
    currentPlayerIndex: 0,
    phase: opts.phase ?? '出牌',
    deck: [],
    discardPile: [],
    processing: [],
  });
}

describe('蛊惑', () => {
  let harness: SkillTestHarness;
  beforeEach(() => {
    harness = new SkillTestHarness();
  });

  it('无人质疑 → 声明杀生效(目标受伤,扣牌入弃牌堆)', async () => {
    const s1 = mkCard('s1', '杀', '♠', '7');
    const d1 = mkCard('d1', '闪', '♥', '2');
    await harness.setup(baseState({ yujiHand: ['s1'], p1Hand: ['d1'], cardMap: { s1, d1 } }));
    const YJ = harness.player('于吉');
    const P1 = harness.player('P1');
    const P2 = harness.player('P2');

    // 于吉扣置真杀,声明为杀,目标 P1
    await YJ.triggerAction('蛊惑', 'use:杀', { cardId: 's1', target: 1 });
    expect(pendingType(harness.state)).toBe('请求回应');
    expect(pendingTarget(harness.state)).toBe(2); // 逆时针先问 P2

    await P2.pass(); // P2 不质疑
    expect(pendingType(harness.state)).toBe('请求回应');
    expect(pendingTarget(harness.state)).toBe(1); // 再问 P1

    await P1.pass(); // P1 不质疑 → 无人质疑 → 杀生效
    expect(pendingType(harness.state)).toBe('询问闪');
    expect(pendingTarget(harness.state)).toBe(1); // 目标 P1 被询问闪

    await P1.pass(); // P1 不闪 → 受伤
    await harness.waitForStable();

    expect(harness.state.players[1].health).toBe(3); // P1 受 1 点伤害
    expect(harness.state.players[2].health).toBe(4); // P2 未受伤
    expect(harness.state.zones.discardPile).toContain('s1'); // 扣牌已使用入弃牌堆
    expect(harness.state.players[0].hand).not.toContain('s1');
  });

  it('质疑真牌 → 质疑者失1体力,声明杀仍生效', async () => {
    const s1 = mkCard('s1', '杀', '♠', '7'); // 真杀
    const d1 = mkCard('d1', '闪', '♥', '2');
    await harness.setup(baseState({ yujiHand: ['s1'], p1Hand: ['d1'], cardMap: { s1, d1 } }));
    const YJ = harness.player('于吉');
    const P1 = harness.player('P1');
    const P2 = harness.player('P2');

    // 于吉扣置真杀,声明杀,目标 P1
    await YJ.triggerAction('蛊惑', 'use:杀', { cardId: 's1', target: 1 });
    expect(pendingTarget(harness.state)).toBe(2); // 逆时针先问 P2

    await P2.respond('蛊惑', {}); // P2 质疑 → 翻牌(真杀)
    // 真: P2 失1体力,然后杀生效 → 询问 P1 闪
    expect(pendingType(harness.state)).toBe('询问闪');
    expect(pendingTarget(harness.state)).toBe(1);

    await P1.pass(); // P1 不闪 → 受伤
    await harness.waitForStable();

    expect(harness.state.players[2].health).toBe(3); // P2(质疑者)失1体力
    expect(harness.state.players[1].health).toBe(3); // P1(目标)受杀伤害
    expect(harness.state.zones.discardPile).toContain('s1'); // 真牌按声明使用,入弃牌堆
  });

  it('质疑假牌 → 质疑者获得此牌,作废(无伤害)', async () => {
    const s1 = mkCard('s1', '闪', '♥', '7'); // 假牌(非杀)
    await harness.setup(baseState({ yujiHand: ['s1'], cardMap: { s1 } }));
    const YJ = harness.player('于吉');
    const P2 = harness.player('P2');

    // 于吉扣置闪,声明为杀,目标 P2(虚张声势)
    await YJ.triggerAction('蛊惑', 'use:杀', { cardId: 's1', target: 2 });
    expect(pendingTarget(harness.state)).toBe(2); // 逆时针先问 P2

    await P2.respond('蛊惑', {}); // P2 质疑 → 翻牌(闪,假)
    await harness.waitForStable();

    // 假: P2 获得此牌,作废(无伤害)
    expect(harness.state.players[2].health).toBe(4); // 质疑者不失体力
    expect(harness.state.players[1].health).toBe(4); // 其他角色未受伤(作废)
    expect(harness.state.players[2].hand).toContain('s1'); // 质疑者获得扣牌
    expect(harness.state.zones.discardPile).not.toContain('s1'); // 扣牌被取走
    expect(harness.state.players[0].hand).not.toContain('s1'); // 于吉失去此牌
  });

  it('声明桃·无人质疑 → 回复1体力', async () => {
    const t1 = mkCard('t1', '桃', '♥', '7');
    await harness.setup(
      baseState({ yujiHand: ['t1'], yujiHealth: 2, yujiMax: 3, cardMap: { t1 } }),
    );
    const YJ = harness.player('于吉');
    const P1 = harness.player('P1');
    const P2 = harness.player('P2');

    await YJ.triggerAction('蛊惑', 'use:桃', { cardId: 't1' });
    await P1.pass();
    await P2.pass();
    await harness.waitForStable();

    expect(harness.state.players[0].health).toBe(3); // 回复1体力至上限
    expect(harness.state.zones.discardPile).toContain('t1');
  });

  it('限一次:同回合再次蛊惑被拒', async () => {
    const t1 = mkCard('t1', '桃', '♥', '7');
    const t2 = mkCard('t2', '桃', '♥', '8');
    await harness.setup(
      baseState({ yujiHand: ['t1', 't2'], yujiHealth: 2, yujiMax: 3, cardMap: { t1, t2 } }),
    );
    const YJ = harness.player('于吉');
    const P1 = harness.player('P1');
    const P2 = harness.player('P2');

    // 第一次蛊惑(声明桃,无人质疑,回复)
    await YJ.triggerAction('蛊惑', 'use:桃', { cardId: 't1' });
    await P1.pass();
    await P2.pass();
    await harness.waitForStable();
    expect(harness.state.players[0].health).toBe(3);

    // 第二次蛊惑应被拒(本回合已用过)
    await YJ.expectRejected({
      skillId: '蛊惑',
      actionType: 'use:桃',
      params: { cardId: 't2' },
    });
  });

  it('非法声明/目标不合法 被拒', async () => {
    const s1 = mkCard('s1', '杀', '♠', '7');
    await harness.setup(baseState({ yujiHand: ['s1'], cardMap: { s1 } }));
    const YJ = harness.player('于吉');

    // 声明非基本牌被拒
    await YJ.expectRejected({
      skillId: '蛊惑',
      actionType: 'use:决斗',
      params: { cardId: 's1' },
    });
    // 声明杀但无目标被拒
    await YJ.expectRejected({
      skillId: '蛊惑',
      actionType: 'use:杀',
      params: { cardId: 's1' },
    });
    // 声明杀但目标是自己被拒(不在攻击范围)
    await YJ.expectRejected({
      skillId: '蛊惑',
      actionType: 'use:杀',
      params: { cardId: 's1', target: 0 },
    });
  });

  it('声明桃只能对自己:对受伤他人 use:桃 被拒(与 桃 牌同口径,救他人只走 rescue)', async () => {
    const t1 = mkCard('t1', '桃', '♥', '7');
    await harness.setup(baseState({ yujiHand: ['t1'], cardMap: { t1 } }));
    const YJ = harness.player('于吉');
    harness.state.players[1].health = 2;

    await YJ.expectRejected({
      skillId: '蛊惑',
      actionType: 'use:桃',
      params: { cardId: 't1', target: 1 },
    });
    // targets 形状同样被拒(dispatch 入口归一成 target)
    await YJ.expectRejected({
      skillId: '蛊惑',
      actionType: 'use:桃',
      params: { cardId: 't1', targets: [1] },
    });
    expect(harness.state.players[0].hand).toContain('t1');
    expect(harness.state.players[1].health).toBe(2);
  });

  it('发动时机:非出牌阶段被拒', async () => {
    const s1 = mkCard('s1', '杀', '♠', '7');
    // 弃牌阶段(activeUse 仅在出牌阶段生效)
    await harness.setup(baseState({ yujiHand: ['s1'], cardMap: { s1 }, phase: '弃牌' }));
    const YJ = harness.player('于吉');

    await YJ.expectRejected({
      skillId: '蛊惑',
      actionType: 'use:杀',
      params: { cardId: 's1', target: 1 },
    });
  });

  it('声明酒·无人质疑 → 获得酒增伤标记', async () => {
    const j1 = mkCard('j1', '酒', '♣', '7');
    await harness.setup(baseState({ yujiHand: ['j1'], cardMap: { j1 } }));
    const YJ = harness.player('于吉');
    const P1 = harness.player('P1');
    const P2 = harness.player('P2');

    await YJ.triggerAction('蛊惑', 'use:酒', { cardId: 'j1' });
    await P1.pass();
    await P2.pass();
    await harness.waitForStable();

    // 酒增伤标记(下张杀+1)
    const marks = harness.state.players[0].marks;
    expect(marks.some((m) => m.id === '酒/nextKillDamageBonus')).toBe(true);
    expect(harness.state.zones.discardPile).toContain('j1');
  });

  it('声明酒与【酒】牌共用「每回合限一次」:蛊惑声明酒后,同回合不能再使用【酒】牌', async () => {
    const j1 = mkCard('j1', '闪', '♥', '7');
    const w1 = mkCard('w1', '酒', '♣', '9');
    await harness.setup(baseState({ yujiHand: ['j1', 'w1'], cardMap: { j1, w1 } }));
    const YJ = harness.player('于吉');
    const P1 = harness.player('P1');
    const P2 = harness.player('P2');

    await YJ.triggerAction('蛊惑', 'use:酒', { cardId: 'j1' });
    await P1.pass();
    await P2.pass();
    await harness.waitForStable();
    expect(harness.state.players[0].hand).toEqual(['w1']);

    // 与 酒 牌的 canUseWine 同口径:本回合已用过酒(经蛊惑)→ 酒 牌不可再用
    const rejected = validateClientMessage(harness.state, {
      skillId: '酒',
      actionType: 'use',
      ownerId: 0,
      params: { cardId: 'w1', target: 0 },
      baseSeq: harness.state.seq,
    });
    expect(rejected?.reason).toBe('本回合已使用过酒');
    expect(harness.state.players[0].hand).toContain('w1');
  });

  it('本回合已使用过【酒】后,蛊惑声明酒被拒(与枚举器按产出牌可用性不列同源)', async () => {
    const j1 = mkCard('j1', '闪', '♥', '7');
    await harness.setup(baseState({ yujiHand: ['j1'], cardMap: { j1 } }));
    await markOncePerTurn(harness.state, 0, '酒');

    const rejected = validateClientMessage(harness.state, {
      skillId: '蛊惑',
      actionType: 'use:酒',
      ownerId: 0,
      params: { cardId: 'j1' },
      baseSeq: harness.state.seq,
    });
    expect(rejected?.reason).toBe('本回合已使用过酒');
    expect(harness.state.players[0].hand).toContain('j1');
  });

  it('出杀次数已用满时,拿【杀】当代价牌的声明(蛊惑声明酒)仍可枚举并提交(代价牌不按使用牌解释)', async () => {
    // 回归背景:出牌骨架对「牌名是杀」的选中牌一律做出杀次数校验,把技能代价牌也当成了正在使用的杀——
    // 出杀次数用满后,同一张杀经蛊惑声明桃/酒的替代出法从枚举里消失,而引擎仍放行。
    const s1 = mkCard('s1', '杀', '♠', '7');
    await harness.setup(baseState({ yujiHand: ['s1'], yujiHealth: 2, yujiMax: 3, cardMap: { s1 } }));
    await incSlashUsed(harness.state, 0);

    resetBotActionCache();
    const skillActions = await botSkillActions(harness.state, 0);
    const actions = enumerateBotActions(buildView(harness.state, 0), 0, skillActions);
    const declared = actions.filter((a) => a.message.skillId === '蛊惑').map((a) => a.message.actionType);
    expect(declared).toContain('use:酒');
    expect(declared).toContain('use:桃');
    expect(declared).not.toContain('use:杀');
    expect(actions.some((a) => a.message.skillId === '杀' && a.message.actionType === 'use')).toBe(false);
    // 本夹具的于吉没有「回合管理」技能:目录对每个座次都声明了它,引擎侧该座次无注册条目——
    // 这是夹具产物,不属于本用例的检查对象
    expect(
      auditActionEnumeration(harness.state, 0, skillActions).filter((d) => d.skillId !== '回合管理'),
    ).toEqual([]);

    const YJ = harness.player('于吉');
    await YJ.triggerAction('蛊惑', 'use:酒', { cardId: 's1' });
    await harness.player('P1').pass();
    await harness.player('P2').pass();
    await harness.waitForStable();
    expect(harness.state.players[0].marks.some((m) => m.id === '酒/nextKillDamageBonus')).toBe(true);
    expect(harness.state.zones.discardPile).toContain('s1');
  });

  it('声明杀:目标须在自己的攻击范围内(4 人局距离 2 的目标被拒,且不枚举)', async () => {
    // 引擎经 杀.ts 的 canUseSlash 拒绝范围外目标;视图过滤不带牌时原走宽松模式(按牌面豁免「激活即
    // 放行」),现与引擎同口径严格——两边都不把距离 2 的座位列为可选。
    const j1 = mkCard('j1', '闪', '♥', '7');
    const state: GameState = makeState({
      players: [
        mkPlayer({
          index: 0,
          name: '于吉',
          character: '于吉',
          skills: ['蛊惑', '闪'],
          hand: ['j1'],
          health: 3,
          maxHealth: 3,
        }),
        mkPlayer({ index: 1, name: 'P1', character: '反', hand: [], skills: [] }),
        mkPlayer({ index: 2, name: 'P2', character: '反', hand: [], skills: [] }),
        mkPlayer({ index: 3, name: 'P3', character: '反', hand: [], skills: [] }),
      ],
      cardMap: { j1 },
      currentPlayerIndex: 0,
      phase: '出牌',
      deck: [],
      discardPile: [],
      processing: [],
    });
    await harness.setup(state);

    const rejected = validateClientMessage(harness.state, {
      skillId: '蛊惑',
      actionType: 'use:杀',
      ownerId: 0,
      params: { cardId: 'j1', target: 2 },
      baseSeq: harness.state.seq,
    });
    expect(rejected?.reason).toBe('目标不合法');
    expect(
      validateClientMessage(harness.state, {
        skillId: '蛊惑',
        actionType: 'use:杀',
        ownerId: 0,
        params: { cardId: 'j1', target: 1 },
        baseSeq: harness.state.seq,
      }),
    ).toBeNull();

    resetBotActionCache();
    const skillActions = await botSkillActions(harness.state, 0);
    const declared = enumerateBotActions(buildView(harness.state, 0), 0, skillActions).filter(
      (a) => a.message.skillId === '蛊惑' && a.message.actionType === 'use:杀',
    );
    expect(declared.length).toBeGreaterThan(0);
    for (const a of declared) {
      expect(a.validTargets).not.toContain(2);
      expect(a.validTargets).toContain(1);
    }
  });

  // ─── fix①:响应路径(dodge/rescue)──

  it('use 拒绝声明闪(闪仅经 dodge 响应路径打出)', async () => {
    const f1 = mkCard('f1', '闪', '♥', '7');
    await harness.setup(baseState({ yujiHand: ['f1'], cardMap: { f1 } }));
    const YJ = harness.player('于吉');
    await YJ.expectRejected({
      skillId: '蛊惑',
      actionType: 'use:闪',
      params: { cardId: 'f1' },
    });
  });

  it('dodge:被杀时扣假牌(杀)声明为闪,无人质疑 → 抵消杀(于吉不掉血)', async () => {
    const atk = mkCard('atk', '杀', '♠', '7');
    const fake = mkCard('fake', '杀', '♠', '8'); // 真身是杀,蛊惑声明为闪(假牌)
    const state: GameState = makeState({
      players: [
        mkPlayer({
          index: 0,
          name: '于吉',
          character: '于吉',
          skills: ['蛊惑', '闪'],
          hand: ['fake'],
          health: 3,
          maxHealth: 3,
        }),
        mkPlayer({ index: 1, name: 'P0', character: '反', hand: ['atk'], skills: ['杀'] }),
      ],
      cardMap: { atk, fake },
      currentPlayerIndex: 1,
      // P0 回合
      phase: '出牌',
      deck: [],
      discardPile: [],
      processing: [],
    });
    await harness.setup(state);
    const YJ = harness.player('于吉');
    const P0 = harness.player('P0');

    // P0 出杀指定于吉 → 于吉被询问闪
    await P0.useCardAndTarget('杀', 'atk', [0]);
    expect(pendingType(harness.state)).toBe('询问闪');
    expect(pendingTarget(harness.state)).toBe(0);

    // 于吉以蛊惑扣假牌(杀)声明为闪打出
    await YJ.triggerAction('蛊惑', 'dodge', { cardId: 'fake' });
    // 质疑循环:问 P0(唯一其他角色)
    expect(pendingType(harness.state)).toBe('请求回应');
    expect(pendingTarget(harness.state)).toBe(1);
    await P0.pass(); // P0 不质疑
    await harness.waitForStable();

    // 无人质疑 → 假牌当闪生效 → 杀被抵消,于吉不掉血
    expect(harness.state.players[0].health).toBe(3);
    expect(harness.state.players[0].hand).not.toContain('fake');
  });

  it('dodge:被质疑且为假 → 作废,于吉受伤(未抵消杀)', async () => {
    const atk = mkCard('atk', '杀', '♠', '7');
    const fake = mkCard('fake', '杀', '♠', '8'); // 真身杀,声明闪(假)
    const state: GameState = makeState({
      players: [
        mkPlayer({
          index: 0,
          name: '于吉',
          character: '于吉',
          skills: ['蛊惑', '闪'],
          hand: ['fake'],
          health: 3,
          maxHealth: 3,
        }),
        mkPlayer({ index: 1, name: 'P0', character: '反', hand: ['atk'], skills: ['杀'] }),
      ],
      cardMap: { atk, fake },
      currentPlayerIndex: 1,
      phase: '出牌',
      deck: [],
      discardPile: [],
      processing: [],
    });
    await harness.setup(state);
    const YJ = harness.player('于吉');
    const P0 = harness.player('P0');

    await P0.useCardAndTarget('杀', 'atk', [0]);
    await YJ.triggerAction('蛊惑', 'dodge', { cardId: 'fake' });
    await P0.respond('蛊惑', {}); // P0 质疑 → 翻牌(杀≠闪,假)→ 作废
    await harness.waitForStable();

    // 假牌被质疑作废 → 未提供闪 → 于吉受杀伤害
    expect(harness.state.players[0].health).toBe(2);
    // 质疑者 P0 获得此假牌
    expect(harness.state.players[1].hand).toContain('fake');
  });

  it('rescue:濒死求桃时扣牌声明为桃,无人质疑 → 自救回血', async () => {
    const atk = mkCard('atk', '杀', '♠', '7');
    const fake = mkCard('fake', '杀', '♠', '8'); // 真身杀,声明桃(假)
    const state: GameState = makeState({
      players: [
        mkPlayer({
          index: 0,
          name: '于吉',
          character: '于吉',
          skills: ['蛊惑', '桃', '闪'],
          hand: ['fake'],
          health: 1,
          maxHealth: 3,
        }),
        mkPlayer({ index: 1, name: 'P0', character: '反', hand: ['atk'], skills: ['杀'] }),
      ],
      cardMap: { atk, fake },
      currentPlayerIndex: 1,
      // P0 回合
      phase: '出牌',
      deck: [],
      discardPile: [],
      processing: [],
    });
    await harness.setup(state);
    const YJ = harness.player('于吉');
    const P0 = harness.player('P0');

    // P0 出杀 → 于吉不闪 → HP=0 → 濒死 → 求桃
    // 模块 C:逆时针从当前回合 P0(idx1)起 → P0 无桃被 skip,直接问 于吉(濒死者)
    await P0.useCardAndTarget('杀', 'atk', [0]);
    await YJ.pass(); // 不闪,受伤害进濒死
    expect(harness.state.players[0].health).toBe(0);

    // 第二问 于吉(idx0,濒死者)
    const slot = [...harness.state.pendingSlots.values()][0].atom as {
      type?: string;
      requestType?: string;
      target?: number;
    };
    expect(slot.requestType).toBe('桃/求桃');
    expect(slot.target).toBe(0);

    // 于吉以蛊惑扣假牌(杀)声明为桃自救
    await YJ.triggerAction('蛊惑', 'rescue', { cardId: 'fake' });
    // 质疑循环:问 P0
    expect(pendingType(harness.state)).toBe('请求回应');
    await P0.pass(); // 不质疑
    await harness.waitForStable();

    // 无人质疑 → 假牌当桃生效 → 自救,血量回升到 1
    expect(harness.state.players[0].health).toBe(1);
    expect(harness.state.players[0].hand).not.toContain('fake');
  });

  // ─── fix②:蛊惑-杀 经处理区判定(仁王盾对假牌当杀生效)──

  it('蛊惑-杀(黑假牌)对仁王盾无效:不询问闪、不扣血', async () => {
    const fake = mkCard('fake', '闪', '♠', '8'); // 真身黑闪,蛊惑声明为杀(黑色假杀)
    const rw: Card = {
      id: 'rw',
      name: '仁王盾',
      suit: '♣',
      color: '黑',
      rank: '2',
      type: '装备牌',
      subtype: '防具',
    };
    const state: GameState = makeState({
      players: [
        mkPlayer({
          index: 0,
          name: '于吉',
          character: '于吉',
          skills: ['蛊惑'],
          hand: ['fake'],
          health: 3,
          maxHealth: 3,
        }),
        mkPlayer({
          index: 1,
          name: 'P1',
          character: '反',
          skills: ['闪', '仁王盾'],
          equipment: { 防具: 'rw' },
        }),
      ],
      cardMap: { rw, fake },
      currentPlayerIndex: 0,
      phase: '出牌',
      deck: [],
      discardPile: [],
      processing: [],
    });
    await harness.setup(state);
    const YJ = harness.player('于吉');
    const P1 = harness.player('P1');

    // 于吉扣黑假牌(闪)声明为杀,目标 P1(仁王盾)
    await YJ.triggerAction('蛊惑', 'use:杀', { cardId: 'fake', target: 1 });
    await P1.pass(); // P1 不质疑(目标本身也可质疑)
    await harness.waitForStable();

    // 黑色假杀被仁王盾判定无效:不询问闪、不扣血
    expect(harness.state.players[1].health).toBe(4);
    expect(harness.state.pendingSlots.size).toBe(0);
    expect(harness.state.zones.discardPile).toContain('fake');
  });
});

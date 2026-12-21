// 直谏(张昭张纮·吴·主动技):出牌阶段,你可以将手牌中的一张装备牌
//   置于一名其他角色的装备区(不得替换原装备),然后摸一张牌。
//
// 实现(registerAction use):
//   1. validate:自己回合 + 出牌阶段 + 无阻塞 pending + 存活 + 手牌中有装备牌 +
//      目标为其他存活角色 + 目标对应装备栏位为空(不得替换)
//   2. execute:移动牌(自己手牌→目标手牌)→ 装备(目标)→ 添加技能(装备自带技能)→ 摸牌(1)
//
// 验证:
//   1. 正面:正常使用(防具/武器)→ 装备到他人空装备区 + 摸1张
//   2. 负面:目标已有装备(同栏位)→ 拒绝
//   3. 负面:对自己使用 → 拒绝
//   4. 负面:非装备牌 → 拒绝
//   5. 负面:非自己回合 → 拒绝
//   6. 负面:目标已死亡 → 拒绝
import { describe, it, expect, beforeEach } from 'vitest';
import { SkillTestHarness, makeCard, playerMaker, makeState } from '../engine-harness';
import '../../src/engine/atoms';
import { buildView, validateClientMessage } from '../../src/engine/index';
import { auditActionEnumeration } from '../../src/server/action-audit';
import { botSkillActions, enumerateBotActions, resetBotActionCache } from '../../src/server/bot';
import { suitColor } from '../../src/engine/types';
import type { Card, GameState } from '../../src/engine/types';

/** 装备牌工厂 */
function makeEquip(
  id: string,
  name: string,
  subtype: '武器' | '防具' | '进攻马' | '防御马' | '宝物',
  suit: '♠' | '♥' | '♣' | '♦' = '♠',
  rank = 'A',
): Card {
  return { id, name, suit, color: suitColor(suit), rank, type: '装备牌', subtype };
}

const makePlayer = playerMaker({ character: '' });

describe('直谏', () => {
  let harness: SkillTestHarness;
  beforeEach(() => {
    harness = new SkillTestHarness();
  });

  // ─── 正面:正常使用 → 装备到他人 + 摸1张 ──────────────────────

  it('正面:将装备牌置于他人空装备区 → 装备成功 + 摸1张', async () => {
    const armor = makeEquip('rw', '仁王盾', '防具', '♣', '2');
    const state: GameState = makeState({
      players: [
        makePlayer({ index: 0, name: 'P1', hand: ['rw'], skills: ['直谏'] }),
        makePlayer({ index: 1, name: 'P2', skills: [] }),
      ],
      cardMap: { rw: armor },
      currentPlayerIndex: 0,
      phase: '出牌',
    });
    await harness.setup(state);
    const P1 = harness.player('P1');

    const handBefore = harness.state.players[0].hand.length;
    await P1.useCardAndTarget('直谏', 'rw', [1]);

    // P2 装备区有防具
    expect(harness.state.players[1].equipment['防具']).toBe('rw');
    // P2 技能包含仁王盾(装备自带技能)
    expect(harness.state.players[1].skills).toContain('仁王盾');
    // P1 摸了1张牌(装备牌已出,摸1张回来)
    expect(harness.state.players[0].hand.length).toBe(handBefore); // -1(出装备) +1(摸牌) = 0
    // 装备牌不在 P1 手牌中
    expect(harness.state.players[0].hand).not.toContain('rw');
  });

  it('正面:将武器牌置于他人空武器区 → 装备成功 + 摸1张', async () => {
    const weapon = makeEquip('w1', '诸葛连弩', '武器', '♦', 'A');
    const state: GameState = makeState({
      players: [
        makePlayer({ index: 0, name: 'P1', hand: ['w1'], skills: ['直谏'] }),
        makePlayer({ index: 1, name: 'P2', skills: [] }),
      ],
      cardMap: { w1: weapon },
      currentPlayerIndex: 0,
      phase: '出牌',
    });
    await harness.setup(state);
    const P1 = harness.player('P1');

    await P1.useCardAndTarget('直谏', 'w1', [1]);

    expect(harness.state.players[1].equipment['武器']).toBe('w1');
    expect(harness.state.players[1].skills).toContain('诸葛连弩');
  });

  // ─── 负面:目标已有同栏位装备 → 拒绝 ─────────────────────────

  it('负面:目标已有防具 → 拒绝(不得替换)', async () => {
    const armor1 = makeEquip('rw1', '仁王盾', '防具', '♣', '2');
    const armor2 = makeEquip('rw2', '白银狮子', '防具', '♣', '2');
    const state: GameState = makeState({
      players: [
        makePlayer({ index: 0, name: 'P1', hand: ['rw2'], skills: ['直谏'] }),
        makePlayer({
          index: 1,
          name: 'P2',
          skills: ['仁王盾'],
          equipment: { 防具: 'rw1' },
        }),
      ],
      cardMap: { rw1: armor1, rw2: armor2 },
      currentPlayerIndex: 0,
      phase: '出牌',
    });
    await harness.setup(state);
    const P1 = harness.player('P1');

    await P1.expectRejected({
      skillId: '直谏',
      actionType: 'use',
      params: { cardId: 'rw2', targets: [1] },
    });

    // P2 装备未变
    expect(harness.state.players[1].equipment['防具']).toBe('rw1');
  });

  // ─── 负面:对自己使用 → 拒绝 ─────────────────────────────────

  it('负面:对自己使用 → 拒绝', async () => {
    const armor = makeEquip('rw', '仁王盾', '防具', '♣', '2');
    const state: GameState = makeState({
      players: [
        makePlayer({ index: 0, name: 'P1', hand: ['rw'], skills: ['直谏'] }),
        makePlayer({ index: 1, name: 'P2', skills: [] }),
      ],
      cardMap: { rw: armor },
      currentPlayerIndex: 0,
      phase: '出牌',
    });
    await harness.setup(state);
    const P1 = harness.player('P1');

    await P1.expectRejected({
      skillId: '直谏',
      actionType: 'use',
      params: { cardId: 'rw', targets: [0] },
    });
  });

  // ─── 负面:非装备牌 → 拒绝 ───────────────────────────────────

  it('负面:非装备牌(基本牌)→ 拒绝', async () => {
    const slash = makeCard('k1', '杀', '♠', '7');
    const state: GameState = makeState({
      players: [
        makePlayer({ index: 0, name: 'P1', hand: ['k1'], skills: ['直谏'] }),
        makePlayer({ index: 1, name: 'P2', skills: [] }),
      ],
      cardMap: { k1: slash },
      currentPlayerIndex: 0,
      phase: '出牌',
    });
    await harness.setup(state);
    const P1 = harness.player('P1');

    await P1.expectRejected({
      skillId: '直谏',
      actionType: 'use',
      params: { cardId: 'k1', targets: [1] },
    });
  });

  // ─── 负面:非自己回合 → 拒绝 ─────────────────────────────────

  it('负面:非自己回合 → 拒绝', async () => {
    const armor = makeEquip('rw', '仁王盾', '防具', '♣', '2');
    const state: GameState = makeState({
      players: [
        makePlayer({ index: 0, name: 'P1', hand: ['rw'], skills: ['直谏'] }),
        makePlayer({ index: 1, name: 'P2', skills: [] }),
      ],
      cardMap: { rw: armor },
      currentPlayerIndex: 1,
      // P2 的回合
      phase: '出牌',
    });
    await harness.setup(state);
    const P1 = harness.player('P1');

    await P1.expectRejected({
      skillId: '直谏',
      actionType: 'use',
      params: { cardId: 'rw', targets: [1] },
    });
  });

  // ─── 负面:目标已死亡 → 拒绝 ─────────────────────────────────

  it('负面:目标已死亡 → 拒绝', async () => {
    const armor = makeEquip('rw', '仁王盾', '防具', '♣', '2');
    const state: GameState = makeState({
      players: [
        makePlayer({ index: 0, name: 'P1', hand: ['rw'], skills: ['直谏'] }),
        makePlayer({ index: 1, name: 'P2', skills: [], alive: false }),
      ],
      cardMap: { rw: armor },
      currentPlayerIndex: 0,
      phase: '出牌',
    });
    await harness.setup(state);
    const P1 = harness.player('P1');

    await P1.expectRejected({
      skillId: '直谏',
      actionType: 'use',
      params: { cardId: 'rw', targets: [1] },
    });

    // P2 装备区仍为空(未装备)
    expect(harness.state.players[1].equipment['防具']).toBeUndefined();
  });

  // ─── 负面:多目标被拒(旧实现静默取 targets[0])───────────────

  it('契约盲区回归:多目标被拒(只能指定一名目标)、栏位不匹配被拒', async () => {
    const armor = makeEquip('rw2', '仁王盾', '防具', '♣', '2');
    const weapon = makeEquip('w1', '诸葛连弩', '武器', '♦', 'A');
    const state: GameState = makeState({
      players: [
        makePlayer({ index: 0, name: 'P1', hand: ['rw2', 'w1'], skills: ['直谏', '回合管理'] }),
        makePlayer({ index: 1, name: 'P2', skills: [] }),
        makePlayer({ index: 2, name: 'P3', skills: [] }),
      ],
      cardMap: { rw2: armor, w1: weapon },
      currentPlayerIndex: 0,
      phase: '出牌',
    });
    await harness.setup(state);
    const P1 = harness.player('P1');

    const multi = validateClientMessage(harness.state, {
      skillId: '直谏',
      actionType: 'use',
      ownerId: 0,
      params: { cardId: 'rw2', targets: [1, 2] },
      baseSeq: harness.state.seq,
    });
    expect(multi?.reason).toBe('只能指定一名目标');

    const slotMismatch = validateClientMessage(harness.state, {
      skillId: '直谏',
      actionType: 'use:防具',
      ownerId: 0,
      params: { cardId: 'w1', targets: [1] },
      baseSeq: harness.state.seq,
    });
    expect(slotMismatch?.reason).toBe('装备牌与动作栏位不匹配');

    await P1.expectRejected({
      skillId: '直谏',
      actionType: 'use',
      params: { cardId: 'rw2', targets: [1, 2] },
    });
  });

  // ─── 契约盲区回归:按栏位替代动作枚举 + targetFilter 同源 + 审计为空 ──

  it('契约盲区回归:替代动作按装备栏位过滤目标(已有装备/自己不枚举),审计为空', async () => {
    const armorOld = makeEquip('rw1', '仁王盾', '防具', '♣', '2');
    const armorNew = makeEquip('rw2', '白银狮子', '防具', '♣', '1');
    const weapon = makeEquip('w1', '诸葛连弩', '武器', '♦', 'A');
    const state: GameState = makeState({
      players: [
        makePlayer({
          index: 0,
          name: 'P1',
          hand: ['rw2', 'w1'],
          skills: ['直谏', '回合管理'],
        }),
        makePlayer({
          index: 1,
          name: 'P2',
          skills: [],
          equipment: { 防具: 'rw1' },
        }),
        makePlayer({ index: 2, name: 'P3', skills: [] }),
      ],
      cardMap: { rw1: armorOld, rw2: armorNew, w1: weapon },
      currentPlayerIndex: 0,
      phase: '出牌',
    });
    await harness.setup(state);

    resetBotActionCache();
    const skillActions = await botSkillActions(harness.state, 0);
    const view = buildView(harness.state, 0);
    const actions = enumerateBotActions(view, 0, skillActions);
    const zhijian = actions.filter((a) => a.message.skillId === '直谏');
    // 手牌两张装备牌 → 各匹配一个栏位替代动作
    expect(zhijian.map((a) => a.message.actionType).sort()).toEqual(['use:武器', 'use:防具']);
    const armorEntry = zhijian.find((a) => a.message.actionType === 'use:防具');
    const weaponEntry = zhijian.find((a) => a.message.actionType === 'use:武器');
    // 防具:目标 P2 已有防具 → 被 targetFilter 排除;仅 P3 可选
    expect(armorEntry?.validTargets).toEqual([2]);
    expect(armorEntry?.message.params).toEqual({ cardId: 'rw2', targets: [2] });
    // 武器:目标 P2/P3 武器栏都空 → 二者皆可选
    expect(weaponEntry?.validTargets).toEqual([1, 2]);
    expect(auditActionEnumeration(harness.state, 0, skillActions)).toEqual([]);

    // validate 仍对已有装备目标报原错误文案
    const blocked = validateClientMessage(harness.state, {
      skillId: '直谏',
      actionType: 'use:防具',
      ownerId: 0,
      params: { cardId: 'rw2', targets: [1] },
      baseSeq: harness.state.seq,
    });
    expect(blocked?.reason).toBe('目标该装备栏位已有装备,不得替换');

    // 枚举出的动作可直接提交并被引擎接受(端到端)
    const P1 = harness.player('P1');
    await P1.triggerAction(
      armorEntry!.message.skillId,
      armorEntry!.message.actionType,
      armorEntry!.message.params,
    );
    expect(harness.state.players[2].equipment['防具']).toBe('rw2');
    expect(harness.state.players[1].equipment['防具']).toBe('rw1');
  });
});

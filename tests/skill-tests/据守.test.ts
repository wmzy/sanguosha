// tests/skill-tests/据守.test.ts
// 据守(曹仁·主动技)测试:结束阶段,你可以翻面并摸四张牌,然后弃置一张手牌
//   (若为装备牌则改为使用之)。
//
// 对齐官方 hero/29 现行描述(OL 加强版):不跳过整回合。
//
// 入口:阶段开始(回合结束) before-hook(与克己/闭月同款)。驱动真实回合链路:
// P1 点"结束回合"(回合管理 end)→ 经弃牌阶段推进到结束阶段 → 收到 据守/confirm
// 询问 → 确认 → 摸 4 + 强制弃/装备一张手牌。P2 不设 回合管理,避免下家回合启动
// 干扰断言。
//
// 验证:
//   1. 正面:出牌阶段结束 → 结束阶段询问 → 确认 → 摸 4 + 已用标记 + 无翻面标签
//   2. 正面:取消(不发动)→ 无效果且回合正常推进到下家
//   3. 正面:超时默认(不发动)→ 无效果且回合正常推进到下家
//   4. 正面:本回合已发动 → 不询问,回合正常推进
//   5. 正面:手牌超限 → 先完成系统 __弃牌,再询问据守
//   6. 正面:选非装备手牌 → 弃置该牌
//   7. 正面:选装备牌 → 装备到对应栏位(武器/防具)
//   8. 正面:空手发动 → 摸 4 后仍需强制弃 1
//   9. 负面:旧主动 use 入口已移除(枚举器不列/validate 拒绝)
//  10. 强制弃牌兜底(空响应 {} / {cardIds} 形状 / 归属守卫 / 界据守装备牌)
//  11. 完整结算后无 翻面/skipAll 残留(OL 加强版不跳过整回合)
import { describe, it, expect, beforeEach } from 'vitest';
import { SkillTestHarness, makeCard, playerMaker, makeState } from '../engine-harness';
import type { PlayerSession } from '../engine-harness';
import '../../src/engine/atoms';
import { suitColor } from '../../src/engine/types';
import { validateClientMessage } from '../../src/engine/index';
import { enumerateAvailableActions } from '../../src/gameview/availableActions';
import type { Card, GameState, Json } from '../../src/engine/types';

function makeWeapon(
  id: string,
  name: string,
  suit: '♠' | '♥' | '♣' | '♦',
  range: number,
  rank = 'A',
): Card {
  return { id, name, suit, color: suitColor(suit), rank, type: '装备牌', subtype: '武器', range };
}

function makeArmor(id: string, name: string, suit: '♠' | '♥' | '♣' | '♦', rank = 'A'): Card {
  return { id, name, suit, color: suitColor(suit), rank, type: '装备牌', subtype: '防具' };
}

const makePlayer = playerMaker({ character: '曹仁', skills: ['据守'] });

function buildDeck(cardMap: Record<string, Card>, n: number): string[] {
  const ids: string[] = [];
  for (let i = 0; i < n; i++) {
    const id = `dk${i}`;
    cardMap[id] = makeCard(id, '杀', '♠', String(i + 2));
    ids.push(id);
  }
  return ids;
}

/** 当前座次的 pending requestType(无 pending 返回 null)。 */
function pendingRequestType(state: GameState, seat = 0): string | null {
  const atom = state.pendingSlots.get(seat)?.atom as { requestType?: string } | undefined;
  return atom?.requestType ?? null;
}

function buildState(opts: {
  hand?: string[];
  cardMap?: Record<string, Card>;
  deck?: string[];
  skills?: string[];
  character?: string;
  vars?: Record<string, Json>;
  phase?: GameState['phase'];
}): GameState {
  const cardMap: Record<string, Card> = { ...(opts.cardMap ?? {}) };
  const deck = opts.deck ?? buildDeck(cardMap, 6);
  return makeState({
    players: [
      makePlayer({
        index: 0,
        name: 'P1',
        ...(opts.character !== undefined ? { character: opts.character } : {}),
        hand: opts.hand ?? [],
        skills: opts.skills ?? ['据守', '回合管理'],
        ...(opts.vars !== undefined ? { vars: opts.vars } : {}),
      }),
      makePlayer({ index: 1, name: 'P2', skills: [], character: '曹操' }),
    ],
    cardMap,
    currentPlayerIndex: 0,
    phase: opts.phase ?? '出牌',
    deck,
    processing: [],
    discardPile: [],
  });
}

describe('据守', () => {
  let harness: SkillTestHarness;

  beforeEach(() => {
    harness = new SkillTestHarness();
  });

  /** 结束当前出牌阶段 → 经弃牌阶段推进到结束阶段(停在第一个阻塞询问)。 */
  async function endPlayPhase(P1: PlayerSession): Promise<void> {
    await P1.triggerAction('回合管理', 'end', {});
  }

  async function confirmJushou(P1: PlayerSession, skillId = '据守'): Promise<void> {
    expect(pendingRequestType(harness.state)).toBe(`${skillId}/confirm`);
    await P1.respond(skillId, { choice: true });
  }

  // ─── 1. 正面:确认发动 → 摸 4 张 + 已用标记 + 无翻面标签 ────────────────
  it('正面:出牌阶段结束 → 结束阶段询问据守 → 确认 → 摸 4 张 + 已用标记 + 无翻面标签', async () => {
    const cardMap: Record<string, Card> = {};
    const deck = buildDeck(cardMap, 6);
    await harness.setup(buildState({ cardMap, deck, phase: '出牌' }));
    const P1 = harness.player('P1');

    await endPlayPhase(P1);
    // 结束阶段开始:询问是否发动据守(不是旧 use 动作)
    expect(pendingRequestType(harness.state)).toBe('据守/confirm');
    await confirmJushou(P1);

    // 摸 4 张。摸牌后手牌非空 → 创建 据守/弃牌 pending(本用例不回应弃牌前先断言)
    expect(harness.state.players[0].hand.length).toBe(4);
    expect(pendingRequestType(harness.state)).toBe('据守/弃牌');
    // 无翻面标签(OL 加强版不跳过整回合)
    expect(harness.state.players[0].tags).not.toContain('据守/翻面');
    // 已用标记
    expect(harness.state.players[0].vars['据守/usedThisTurn']).toBe(true);

    // 回应强制弃牌,让据守完整结算(不悬挂 pending)
    const chosen = harness.state.players[0].hand[0];
    await P1.respond('据守', { cardId: chosen });
    await harness.waitForStable();
    harness.processAllEvents();
    expect(harness.state.players[0].hand.length).toBe(3);
  });

  // ─── 2. 正面:取消 → 无效果且回合推进到下家 ────────────────
  it('正面:取消(不发动)→ 无效果且回合正常推进到下家', async () => {
    await harness.setup(buildState({}));
    const P1 = harness.player('P1');

    await endPlayPhase(P1);
    expect(pendingRequestType(harness.state)).toBe('据守/confirm');
    await P1.respond('据守', { choice: false });

    // 无效果:没摸牌、无已用标记
    expect(harness.state.players[0].hand.length).toBe(0);
    expect(harness.state.players[0].vars['据守/usedThisTurn']).toBeUndefined();
    expect(harness.state.zones.deck.length).toBe(6);
    // 回合正常收尾并推进到下家(下家无 回合管理,不启动其回合)
    expect(harness.state.currentPlayerIndex).toBe(1);
    expect(pendingRequestType(harness.state)).toBeNull();
  });

  // ─── 3. 正面:超时默认(不发动)→ 无效果且回合推进到下家 ────────────────
  it('正面:超时默认(不发动)→ 无效果且回合正常推进到下家', async () => {
    await harness.setup(buildState({}));
    const P1 = harness.player('P1');

    await endPlayPhase(P1);
    expect(pendingRequestType(harness.state)).toBe('据守/confirm');
    await P1.pass(); // 超时:defaultChoice=false → 不发动

    expect(harness.state.players[0].hand.length).toBe(0);
    expect(harness.state.players[0].vars['据守/usedThisTurn']).toBeUndefined();
    expect(harness.state.zones.deck.length).toBe(6);
    expect(harness.state.currentPlayerIndex).toBe(1);
    expect(pendingRequestType(harness.state)).toBeNull();
  });

  // ─── 4. 正面:本回合已发动 → 不询问 ────────────────
  it('正面:本回合已发动(usedThisTurn 已置)→ 不询问,回合正常推进', async () => {
    await harness.setup(buildState({ vars: { '据守/usedThisTurn': true } }));
    const P1 = harness.player('P1');

    await endPlayPhase(P1);
    // 不询问:无阻塞 pending 挂起,回合直接收尾推进到下家
    expect(harness.state.players[0].hand.length).toBe(0);
    expect(harness.state.zones.deck.length).toBe(6);
    expect(harness.state.currentPlayerIndex).toBe(1);
    expect(pendingRequestType(harness.state)).toBeNull();
  });

  // ─── 5. 正面:手牌超限 → 先 __弃牌,再询问据守 ────────────────
  it('正面:手牌超限(有 __弃牌)→ 先完成弃牌、再询问据守,顺序正确', async () => {
    const cardMap: Record<string, Card> = {
      c1: makeCard('c1', '闪', '♥', '1'),
      c2: makeCard('c2', '闪', '♥', '2'),
      c3: makeCard('c3', '闪', '♥', '3'),
      c4: makeCard('c4', '闪', '♥', '4'),
      c5: makeCard('c5', '闪', '♥', '5'),
    };
    const deck = buildDeck(cardMap, 6);
    await harness.setup(
      buildState({ hand: ['c1', 'c2', 'c3', 'c4', 'c5'], cardMap, deck, phase: '出牌' }),
    );
    const P1 = harness.player('P1');

    await endPlayPhase(P1);
    // 第 1 步:弃牌阶段系统要求弃 1 张(手牌 5 > 上限 4),此时不应询问据守
    expect(pendingRequestType(harness.state)).toBe('__弃牌');

    await P1.respond('系统规则', { cardIds: ['c1'] });
    expect(harness.state.players[0].hand.length).toBe(4);
    // 第 2 步:弃牌完成后才进入结束阶段询问据守
    expect(pendingRequestType(harness.state)).toBe('据守/confirm');

    await confirmJushou(P1);
    // 摸 4 张 → 手牌 8 → 据守/弃牌 强制弃 1
    expect(harness.state.players[0].hand.length).toBe(8);
    expect(pendingRequestType(harness.state)).toBe('据守/弃牌');

    const first = harness.state.players[0].hand[0];
    await P1.respond('据守', { cardId: first });
    await harness.waitForStable();
    harness.processAllEvents();
    expect(harness.state.players[0].hand.length).toBe(7);
    expect(harness.state.currentPlayerIndex).toBe(1);
  });

  // ─── 6. 正面:选非装备手牌 → 弃置该牌 ────────────────
  it('正面:选非装备手牌 → 该牌进入弃牌堆,手牌=初始1+摸4-弃1=4', async () => {
    const base: Card = makeCard('base0', '闪', '♥', '2');
    const cardMap: Record<string, Card> = { base0: base };
    const deck = buildDeck(cardMap, 6);
    await harness.setup(buildState({ hand: ['base0'], cardMap, deck }));
    const P1 = harness.player('P1');

    await endPlayPhase(P1);
    await confirmJushou(P1);

    // 据守/弃牌 pending 应出现
    expect(pendingRequestType(harness.state)).toBe('据守/弃牌');

    // 选 base0(非装备)弃置
    await P1.respond('据守', { cardId: 'base0' });
    await harness.waitForStable();
    harness.processAllEvents();

    // 初始 1 + 摸 4 - 弃 1 = 4
    expect(harness.state.players[0].hand.length).toBe(4);
    // base0 进入弃牌堆
    expect(harness.state.zones.discardPile).toContain('base0');
    // base0 不再在手中
    expect(harness.state.players[0].hand).not.toContain('base0');
    // 回合正常推进到下家
    expect(harness.state.currentPlayerIndex).toBe(1);
  });

  // ─── 7. 正面:选装备牌 → 装备到对应栏位 ────────────────
  it('正面:选装备牌 → 装备到对应栏位(非弃置)', async () => {
    const weapon = makeWeapon('wp1', '诸葛连弩', '♣', 1);
    const cardMap: Record<string, Card> = { wp1: weapon };
    const deck = buildDeck(cardMap, 6);
    await harness.setup(buildState({ hand: ['wp1'], cardMap, deck }));
    const P1 = harness.player('P1');

    await endPlayPhase(P1);
    await confirmJushou(P1);

    // 选 wp1(装备牌)→ 应装备而非弃置
    expect(pendingRequestType(harness.state)).toBe('据守/弃牌');
    await P1.respond('据守', { cardId: 'wp1' });
    await harness.waitForStable();
    harness.processAllEvents();

    // wp1 在装备区(武器栏)
    expect(harness.state.players[0].equipment['武器']).toBe('wp1');
    // wp1 不在弃牌堆
    expect(harness.state.zones.discardPile).not.toContain('wp1');
    // wp1 不在手中(已装备)
    expect(harness.state.players[0].hand).not.toContain('wp1');
    // 手牌 = 摸 4(装备牌没回手)
    expect(harness.state.players[0].hand.length).toBe(4);
  });

  // ─── 7b. 正面:防具装备牌 → 装备到防具栏 ────────────────
  it('正面:选防具装备牌 → 装备到防具栏', async () => {
    const armor = makeArmor('ar1', '八卦阵', '♣', '2');
    const cardMap: Record<string, Card> = { ar1: armor };
    const deck = buildDeck(cardMap, 6);
    await harness.setup(buildState({ hand: ['ar1'], cardMap, deck }));
    const P1 = harness.player('P1');

    await endPlayPhase(P1);
    await confirmJushou(P1);
    expect(pendingRequestType(harness.state)).toBe('据守/弃牌');
    await P1.respond('据守', { cardId: 'ar1' });
    await harness.waitForStable();
    harness.processAllEvents();

    expect(harness.state.players[0].equipment['防具']).toBe('ar1');
    expect(harness.state.zones.discardPile).not.toContain('ar1');
  });

  // ─── 8. 正面:空手发动 → 摸 4 后产生 据守/弃牌 pending(仍需弃 1) ────────────────
  it('正面:空手发动据守 → 摸 4 后产生 据守/弃牌 pending(仍需弃 1)', async () => {
    const cardMap: Record<string, Card> = {};
    const deck = buildDeck(cardMap, 6);
    await harness.setup(buildState({ cardMap, deck }));
    const P1 = harness.player('P1');

    await endPlayPhase(P1);
    await confirmJushou(P1);

    // 摸 4 张
    expect(harness.state.players[0].hand.length).toBe(4);
    // 据守/弃牌 pending 应出现(摸 4 后手牌非空)
    expect(pendingRequestType(harness.state)).toBe('据守/弃牌');

    // 选第一张(非装备)弃置
    const firstCard = harness.state.players[0].hand[0];
    await P1.respond('据守', { cardId: firstCard });
    await harness.waitForStable();
    harness.processAllEvents();

    // 弃完后手牌 = 3
    expect(harness.state.players[0].hand.length).toBe(3);
    expect(harness.state.zones.discardPile).toContain(firstCard);
  });

  // ─── 9. 负面:旧主动 use 入口已移除 ────────────────
  it('负面:旧主动 use 入口已移除(枚举器不列据守、validate 拒绝 use)', async () => {
    const cardMap: Record<string, Card> = { c1: makeCard('c1', '闪', '♥', '1') };
    await harness.setup(buildState({ hand: ['c1'], cardMap, phase: '出牌' }));
    const P1 = harness.player('P1');

    // 出牌阶段:枚举器不再产出 据守 的 use 动作
    const actions = enumerateAvailableActions(P1.view, P1.playerIndex, P1.availableActions());
    expect(actions.filter((a) => a.message.skillId === '据守' && a.message.actionType === 'use')).toEqual(
      [],
    );
    // 直接提交旧 use 仍被引擎拒绝
    expect(
      validateClientMessage(harness.state, {
        skillId: '据守',
        actionType: 'use',
        ownerId: 0,
        params: {},
        baseSeq: 0,
      }),
    ).not.toBeNull();
    // 无翻面标签
    expect(harness.state.players[0].tags).not.toContain('据守/翻面');
  });

  // ─── 10. 正面:完整结算后无 翻面/skipAll 残留 ────────────────
  it('正面:据守完整结算后无 翻面/skipAll 残留(OL 加强版不跳过整回合)', async () => {
    const cardMap: Record<string, Card> = {};
    const deck = buildDeck(cardMap, 6);
    await harness.setup(buildState({ cardMap, deck }));
    const P1 = harness.player('P1');

    await endPlayPhase(P1);
    await confirmJushou(P1);

    // 据守/弃牌 pending 出现 → 回应弃一张,让据守完整结算(不悬挂 frame/pending)
    expect(pendingRequestType(harness.state)).toBe('据守/弃牌');
    await P1.respond('据守', { cardId: harness.state.players[0].hand[0] });
    await harness.waitForStable();
    harness.processAllEvents();

    // 完整结算后:无 据守/翻面 标签(下一回合准备阶段 before-hook 不会启动跳过)
    expect(harness.state.players[0].tags).not.toContain('据守/翻面');
    // 无 据守/skipAll 标志(下一回合阶段 hook 不会 cancel)
    expect(harness.state.localVars['据守/skipAll']).toBeUndefined();
    // 回合推进到下家
    expect(harness.state.currentPlayerIndex).toBe(1);
  });

  // ─── 回归(2026-08-26):「摸四弃一」的弃一是强制代价 ────────────────
  it('强制弃牌:空响应({})→ 兜底自动弃手牌首张,不可白摸四张', async () => {
    const base: Card = makeCard('base0', '闪', '♥', '2');
    const cardMap: Record<string, Card> = { base0: base };
    const deck = buildDeck(cardMap, 6);
    await harness.setup(buildState({ hand: ['base0'], cardMap, deck }));
    const P1 = harness.player('P1');

    await endPlayPhase(P1);
    await confirmJushou(P1);

    // 弃牌询问带 mandatory 标记(前端隐藏「不回应」+ 走多选 UI 契约)
    const slot = harness.state.pendingSlots.get(0) as {
      atom?: { requestType?: string; mandatory?: boolean };
    };
    expect(slot?.atom?.requestType).toBe('据守/弃牌');
    expect(slot?.atom?.mandatory).toBe(true);

    // 空响应(浏览器旧「不回应」形状 {} / 超时 pass 同路径)→ 兜底仍须弃一张
    await P1.respond('据守', {});
    await harness.waitForStable();
    harness.processAllEvents();

    // 初始 1 + 摸 4 - 弃 1 = 4(bug 下为 5)
    expect(harness.state.players[0].hand.length).toBe(4);
    // 兜底弃的是手牌首张(base0)
    expect(harness.state.zones.discardPile).toContain('base0');
    expect(harness.state.players[0].hand).not.toContain('base0');
  });

  // 界据守同款回归:摸四后的弃一同样不可被空响应/超时绕过
  it('界据守:确认后空响应({})→ 兜底自动弃手牌首张', async () => {
    const base: Card = makeCard('base0', '闪', '♥', '2');
    const cardMap: Record<string, Card> = { base0: base };
    const deck = buildDeck(cardMap, 6);
    await harness.setup(
      buildState({
        hand: ['base0'],
        cardMap,
        deck,
        character: '界曹仁',
        skills: ['界据守', '回合管理'],
      }),
    );
    const P1 = harness.player('P1');

    await endPlayPhase(P1);
    await confirmJushou(P1, '界据守');

    const slot = harness.state.pendingSlots.get(0) as {
      atom?: { requestType?: string; mandatory?: boolean };
    };
    expect(slot?.atom?.requestType).toBe('界据守/弃牌');
    expect(slot?.atom?.mandatory).toBe(true);

    await P1.respond('界据守', {});
    await harness.waitForStable();
    harness.processAllEvents();

    // 初始 1 + 摸 4 - 弃 1 = 4(bug 下为 5)
    expect(harness.state.players[0].hand.length).toBe(4);
    expect(harness.state.zones.discardPile).toContain('base0');
  });

  // ─── 回归(2026-08-27):mandatory 多选弃牌 UI 的 {cardIds} 形状 ─ ───
  it('强制弃牌:respond({cardIds:[非首张手牌]}) → 恰弃所选牌(浏览器多选 UI 形状)', async () => {
    const base: Card = makeCard('base0', '闪', '♥', '2');
    const extra: Card = makeCard('extra0', '杀', '♠', '3');
    const cardMap: Record<string, Card> = { base0: base, extra0: extra };
    const deck = buildDeck(cardMap, 6);
    await harness.setup(buildState({ hand: ['base0', 'extra0'], cardMap, deck }));
    const P1 = harness.player('P1');

    await endPlayPhase(P1);
    await confirmJushou(P1);

    // 摸 4 后手牌 = [base0, extra0, dk0..dk3];用 {cardIds} 形状选非首张 extra0
    expect(pendingRequestType(harness.state)).toBe('据守/弃牌');
    await P1.respond('据守', { cardIds: ['extra0'] });
    await harness.waitForStable();
    harness.processAllEvents();

    // 恰弃所选的 extra0(修复前:cardIds 被忽略 → 兜底弃首张 base0)
    expect(harness.state.zones.discardPile).toContain('extra0');
    expect(harness.state.players[0].hand).not.toContain('extra0');
    expect(harness.state.players[0].hand).toContain('base0');
    expect(harness.state.zones.discardPile).not.toContain('base0');
    // 初始 2 + 摸 4 - 弃 1 = 5
    expect(harness.state.players[0].hand.length).toBe(5);
  });

  it('强制弃牌:respond({cardIds:[他人牌]}) → 归属守卫拦截,兜底弃手牌首张', async () => {
    const mine: Card = makeCard('mine0', '闪', '♥', '2');
    const others: Card = makeCard('others0', '杀', '♠', '3');
    const cardMap: Record<string, Card> = { mine0: mine, others0: others };
    const deck = buildDeck(cardMap, 6);
    const state = makeState({
      players: [
        makePlayer({ index: 0, name: 'P1', hand: ['mine0'], skills: ['据守', '回合管理'] }),
        makePlayer({ index: 1, name: 'P2', hand: ['others0'], skills: [], character: '曹操' }),
      ],
      cardMap,
      currentPlayerIndex: 0,
      phase: '出牌',
      deck,
      processing: [],
      discardPile: [],
    });
    await harness.setup(state);
    const P1 = harness.player('P1');

    await endPlayPhase(P1);
    await confirmJushou(P1);

    // 异常客户端注入他人牌 id → 不得写入选择 → 兜底弃自己手牌首张
    await P1.respond('据守', { cardIds: ['others0'] });
    await harness.waitForStable();
    harness.processAllEvents();

    expect(harness.state.zones.discardPile).toContain('mine0');
    expect(harness.state.zones.discardPile).not.toContain('others0');
    // P2 的牌未被复制/移动
    expect(harness.state.players[1].hand).toContain('others0');
  });

  it('界据守:respond({cardIds:[非首张装备牌]}) → 装备所选牌(而非兜底弃首张)', async () => {
    const keep: Card = makeCard('keep0', '闪', '♥', '2');
    const weapon = makeWeapon('wp9', '诸葛连弩', '♣', 1);
    const cardMap: Record<string, Card> = { keep0: keep, wp9: weapon };
    const deck = buildDeck(cardMap, 6);
    await harness.setup(
      buildState({
        hand: ['keep0', 'wp9'],
        cardMap,
        deck,
        character: '界曹仁',
        skills: ['界据守', '回合管理'],
      }),
    );
    const P1 = harness.player('P1');

    await endPlayPhase(P1);
    await confirmJushou(P1, '界据守');

    // 摸 4 后手牌 = [keep0, wp9, dk0..dk3];{cardIds} 形状选非首张装备牌 wp9
    expect(pendingRequestType(harness.state)).toBe('界据守/弃牌');
    await P1.respond('界据守', { cardIds: ['wp9'] });
    await harness.waitForStable();
    harness.processAllEvents();

    // 所选装备牌被使用(武器栏),首张 keep0 保留在手(修复前:忽略选择 → 弃首张 keep0)
    expect(harness.state.players[0].equipment['武器']).toBe('wp9');
    expect(harness.state.players[0].hand).toContain('keep0');
    expect(harness.state.zones.discardPile).not.toContain('keep0');
    expect(harness.state.zones.discardPile).not.toContain('wp9');
    // 初始 2 + 摸 4 - 装备 1 = 5
    expect(harness.state.players[0].hand.length).toBe(5);
  });
});

// 界看破(界卧龙诸葛·转化技)测试:
//   transform:把一张黑色牌(手牌或装备区)当【无懈可击】使用。
//   respond override(覆盖无懈可击.respond):本座次的无懈(转化或实际牌)均不可被响应。
//
// 验证:
//   1. 正面:P2 出无中生有 → 无懈窗口 → P1 界看破(黑牌当无懈)→ 抵消 + 不开第二窗口(不可被响应)
//   2. 正面:♣黑牌(非黑桃)也可转化
//   3. 正面:装备区黑牌也可转化
//   4. 正面:实际无懈牌(非界看破转化)也不开反无懈窗口(你的无懈可击不能被响应)
//   5. rollback:transform + 无懈.respond 失败 → 原卡还原
//   6. 负面:红牌 transform 被拒
//   7. 负面:无无懈窗口时 transform 被拒
//   8. availableActions:界看破 transform 声明,过滤黑牌(手牌+装备)
import { describe, it, expect, beforeEach } from 'vitest';
import {
  SkillTestHarness,
  makeCard,
  makePlayer as sharedMakePlayer,
  makeState,
} from '../engine-harness';
import '../../src/engine/atoms';
import type { Card, GameState } from '../../src/engine/types';
import { buildView, validateClientMessage } from '../../src/engine/index';
import { auditActionEnumeration } from '../../src/server/action-audit';
import { botSkillActions, enumerateBotActions, resetBotActionCache } from '../../src/server/bot';

const makePlayer = (o: Parameters<typeof sharedMakePlayer>[0]) =>
  sharedMakePlayer({
    character: '界卧龙诸葛',
    health: 3,
    maxHealth: 3,
    skills: ['无懈可击', '界看破'],
    ...o,
  });

function buildState(opts?: {
  p1Hand?: string[];
  p2Hand?: string[];
  p1Equipment?: Record<string, string>;
  p1Skills?: string[];
  p2Skills?: string[];
  extraCards?: Record<string, Card>;
  current?: number;
}): GameState {
  return makeState({
    players: [
      makePlayer({
        index: 0,
        name: 'P1',
        hand: opts?.p1Hand ?? [],
        equipment: opts?.p1Equipment,
        skills: opts?.p1Skills ?? ['无懈可击', '界看破'],
      }),
      makePlayer({
        index: 1,
        name: 'P2',
        hand: opts?.p2Hand ?? [],
        skills: opts?.p2Skills ?? ['无中生有', '无懈可击'],
      }),
    ],
    cardMap: { ...(opts?.extraCards ?? {}) },
    currentPlayerIndex: opts?.current ?? 0,
    phase: '出牌',
  });
}

describe('界看破', () => {
  let harness: SkillTestHarness;
  beforeEach(() => {
    harness = new SkillTestHarness();
  });

  // ─── 1. 正面:界看破抵消无中生有 + 不开反无懈窗口 ──────────────────
  it('P2 出无中生有 → 无懈窗口 → P1 界看破(黑牌当无懈)→ 抵消 + 不开第二窗口', async () => {
    const wzsy = makeCard('wz', '无中生有', '♥', '2', '锦囊牌');
    const black = makeCard('c1', '杀', '♠', '5'); // P1 转化为无懈的黑牌
    const state = buildState({
      // P2 回合出无中生有 → P1 界看破
      p1Hand: ['c1'],
      p2Hand: ['wz'],
      extraCards: { wz: wzsy, c1: black },
      current: 1, // P2 回合
    });
    await harness.setup(state);
    const P1 = harness.player('P1');
    const P2 = harness.player('P2');

    const p2HandBefore = harness.state.players[1].hand.length;

    // P2 出无中生有 → 移到处理区 → 开无懈窗口
    await P2.useCardAndTarget('无中生有', 'wz', [1]);
    // 无懈可击广播窗口
    P2.expectPending('请求回应');

    // P1 用界看破:黑牌 c1 → 影子无懈 → 无懈可击.respond
    await P1.transformThenRespond('界看破', { cardId: 'c1' }, '无懈可击', {
      cardId: 'c1#界看破',
    });

    // 影子无懈可击已建立(结算完成后影子条目已删,按发布到视图的牌面验证)
    const shadow = harness.lastPublishedCard('c1#界看破');
    expect(shadow).toBeDefined();
    expect(shadow?.name).toBe('无懈可击');
    expect(shadow?.shadowOf).toBe('c1');

    // 界看破关键特性:respond override 对转化无懈传 skipCancelQuery=true,
    // 无懈结算时不再询问反无懈(不可被响应)。
    await harness.waitForStable();

    // 验证「不可被响应」:全程只出现 1 个无懈询问窗口(无中生有的),无第二个反无懈窗口
    const respondRequests = harness.state.atomHistory.filter(
      (e) => e.kind === 'atom' && (e.atom as { type?: string }).type === '请求回应',
    );
    expect(respondRequests.length).toBe(1);

    // 无中生有被抵消 → P2 不摸牌
    const drawEvents = harness.state.atomHistory.filter(
      (e) => e.kind === 'atom' && (e.atom as { type?: string }).type === '摸牌',
    );
    expect(drawEvents.length).toBe(0);
    // P2 手牌减少(用了无中生有),无中生有牌进弃牌堆
    expect(harness.state.players[1].hand.length).toBe(p2HandBefore - 1);
    expect(harness.state.zones.discardPile).toEqual(expect.arrayContaining(['wz', 'c1']));
  });

  // ─── 2. 正面:♣黑牌也可转化 ──────────────────────────────────────
  it('transformThenRespond:♣黑牌当无懈 → 影子卡 name=无懈可击', async () => {
    const wzsy = makeCard('wz', '无中生有', '♥', '3', '锦囊牌');
    const club = makeCard('c2', '杀', '♣', '8');
    const state = buildState({
      p1Hand: ['c2'],
      p2Hand: ['wz'],
      extraCards: { wz: wzsy, c2: club },
      current: 1,
    });
    await harness.setup(state);
    const P1 = harness.player('P1');
    const P2 = harness.player('P2');

    await P2.useCardAndTarget('无中生有', 'wz', [1]);
    P2.expectPending('请求回应');
    await P1.transformThenRespond('界看破', { cardId: 'c2' }, '无懈可击', { cardId: 'c2#界看破' });

    expect(harness.lastPublishedCard('c2#界看破')?.name).toBe('无懈可击');
    // 界看破不可响应 → 无第二窗口 → 无中生有被抵消
    await harness.waitForStable();
    const drawEvents = harness.state.atomHistory.filter(
      (e) => e.kind === 'atom' && (e.atom as { type?: string }).type === '摸牌',
    );
    expect(drawEvents.length).toBe(0);
  });

  // ─── 3. 正面:装备区黑牌也可转化 ──────────────────────────────────
  it('transformThenRespond:装备区黑装备 → 卸下 → 影子无懈', async () => {
    const wzsy = makeCard('wz', '无中生有', '♥', '4', '锦囊牌');
    const blackEquip = makeCard('e1', '绝影', '♠', '5', '装备牌', '防御马');
    const state = buildState({
      p1Equipment: { 防御马: 'e1' },
      p2Hand: ['wz'],
      extraCards: { wz: wzsy, e1: blackEquip },
      current: 1,
    });
    await harness.setup(state);
    const P1 = harness.player('P1');
    const P2 = harness.player('P2');

    await P2.useCardAndTarget('无中生有', 'wz', [1]);
    P2.expectPending('请求回应');
    await P1.transformThenRespond('界看破', { cardId: 'e1' }, '无懈可击', {
      cardId: 'e1#界看破',
    });

    const equipShadow = harness.lastPublishedCard('e1#界看破');
    expect(equipShadow).toBeDefined();
    expect(equipShadow?.name).toBe('无懈可击');
    // 装备被卸下
    expect(harness.state.players[0].equipment['防御马']).toBeUndefined();
    await harness.waitForStable();
    const drawEvents = harness.state.atomHistory.filter(
      (e) => e.kind === 'atom' && (e.atom as { type?: string }).type === '摸牌',
    );
    expect(drawEvents.length).toBe(0);
  });

  // ─── 4. 正面:实际无懈牌同样不可被响应(官方"你的无懈可击不能被响应") ─
  // 验证 respond override 对真实无懈牌(非界看破转化)同样跳过反无懈窗口。
  it('实际无懈(非界看破转化)→ 也不开反无懈窗口(界卧龙诸葛的无懈均不可被响应)', async () => {
    const wzsy = makeCard('wz', '无中生有', '♥', '2', '锦囊牌');
    const realWuxie = makeCard('rw', '无懈可击', '♠', 'J', '锦囊牌'); // 实际无懈牌
    const state = buildState({
      p1Hand: ['rw'],
      p2Hand: ['wz'],
      extraCards: { wz: wzsy, rw: realWuxie },
      current: 1,
    });
    await harness.setup(state);
    const P1 = harness.player('P1');
    const P2 = harness.player('P2');

    await P2.useCardAndTarget('无中生有', 'wz', [1]);
    P2.expectPending('请求回应');

    // P1 用实际无懈牌(非界看破转化):官方"你的无懈可击不能被响应" → 同样不开反无懈窗口
    await P1.respond('无懈可击', { cardId: 'rw' });

    // 全程仅 1 个无懈询问窗口(无中生有的),无第二个反无懈窗口
    const respondRequests = harness.state.atomHistory.filter(
      (e) => e.kind === 'atom' && (e.atom as { type?: string }).type === '请求回应',
    );
    expect(respondRequests.length).toBe(1);
    // 无中生有被抵消 → P2 不摸牌
    const drawEvents = harness.state.atomHistory.filter(
      (e) => e.kind === 'atom' && (e.atom as { type?: string }).type === '摸牌',
    );
    expect(drawEvents.length).toBe(0);
  });

  // ─── 5. rollback:transform 成功但主 respond 失败 → 原卡还原 ─────
  it('transform rollback:transform 成功 + respond 非无懈牌失败 → 影子删除原卡还原', async () => {
    const wzsy = makeCard('wz', '无中生有', '♥', '2', '锦囊牌');
    const black = makeCard('c1', '杀', '♠', '5'); // 转化为影子无懈的黑牌
    const tao = makeCard('t1', '桃', '♥', '5'); // 非【无懈可击】,用于让主 respond 失败
    const state = buildState({
      p1Hand: ['c1', 't1'],
      p2Hand: ['wz'],
      extraCards: { wz: wzsy, c1: black, t1: tao },
      current: 1, // P2 回合 → 出无中生有开无懈窗口,使 transform 能通过
    });
    await harness.setup(state);
    const P1 = harness.player('P1');
    const P2 = harness.player('P2');

    await P2.useCardAndTarget('无中生有', 'wz', [1]);
    P2.expectPending('请求回应');

    // transform c1 成功(开窗)→ 影子 c1#界看破 入手牌;
    // 但主 respond 用非无懈牌 t1 → validate 失败 → rollback preceding transform
    await P1.expectRejected({
      skillId: '无懈可击',
      actionType: 'respond',
      params: {
        cardId: 't1',
        preceding: [{ skillId: '界看破', actionType: 'transform', params: { cardId: 'c1' } }],
      },
    });

    // rollback:影子删除,原黑牌 c1 还原,t1 仍在(无中生有无懈窗口仍挂起,与本断言无关)
    expect(harness.state.cardMap['c1#界看破']).toBeUndefined();
    expect(harness.state.cardMap['c1'].name).toBe('杀');
    expect(harness.state.players[0].hand).toEqual(expect.arrayContaining(['c1', 't1']));
    expect(harness.state.players[0].hand).toHaveLength(2);
  });

  // ─── 6. 负面:红牌 transform 被拒 ────────────────────────────────
  it('transform:红♥牌 → 拒绝(不是黑色)', async () => {
    const wzsy = makeCard('wz', '无中生有', '♥', '2', '锦囊牌');
    const red = makeCard('r1', '桃', '♥', '5');
    const state = buildState({
      p1Hand: ['r1'],
      p2Hand: ['wz'],
      extraCards: { wz: wzsy, r1: red },
      current: 1,
    });
    await harness.setup(state);
    const P1 = harness.player('P1');
    const P2 = harness.player('P2');

    await P2.useCardAndTarget('无中生有', 'wz', [1]);
    P2.expectPending('请求回应');
    // 界看破 transform 红牌 → 拒绝
    await P1.expectRejected({
      skillId: '界看破',
      actionType: 'transform',
      params: { cardId: 'r1' },
    });
  });

  // ─── 7. 负面:无无懈窗口时 transform 被拒 ────────────────────────
  it('transform:无无懈窗口(出牌阶段空闲)→ 拒绝', async () => {
    const black = makeCard('c1', '杀', '♠', '5');
    const state = buildState({
      p1Hand: ['c1'],
      extraCards: { c1: black },
    });
    await harness.setup(state);
    const P1 = harness.player('P1');
    // 出牌阶段空闲,无无懈窗口 → 界看破 transform 拒绝
    await P1.expectRejected({
      skillId: '界看破',
      actionType: 'transform',
      params: { cardId: 'c1' },
    });
  });

  // ─── 8. availableActions:界看破 transform 声明,过滤黑牌 ─────────
  it('availableActions:界看破 transform 声明,prompt 卡过滤是黑牌(手牌+装备)', async () => {
    const blackSpade = makeCard('c1', '杀', '♠', 'A');
    const blackClub = makeCard('c2', '杀', '♣', '2');
    const redHeart = makeCard('c3', '桃', '♥', 'A');
    const blackEquip = makeCard('e1', '绝影', '♠', '5', '装备牌', '防御马');
    const wzsy = makeCard('wz', '无中生有', '♥', '2', '锦囊牌');
    const state = buildState({
      p1Hand: ['c1', 'c2', 'c3'],
      p1Equipment: { 防御马: 'e1' },
      p2Hand: ['wz'],
      extraCards: { c1: blackSpade, c2: blackClub, c3: redHeart, e1: blackEquip, wz: wzsy },
      current: 1, // P2 回合
    });
    await harness.setup(state);
    const P2 = harness.player('P2');

    // P2 出无中生有开无懈窗口,使界看破 transform 激活
    await P2.useCardAndTarget('无中生有', 'wz', [1]);
    P2.expectPending('请求回应');

    const P1 = harness.player('P1');
    await P1.loadFrontend();
    const actions = P1.availableActions();
    const jieKanpo = actions.find((a) => a.skillId === '界看破' && a.actionType === 'transform');
    expect(jieKanpo).toBeDefined();
    expect(jieKanpo!.label).toBe('界看破');
    expect(jieKanpo!.prompt.type).toBe('useCard');

    const cardFilter =
      jieKanpo!.prompt.type === 'useCard' ? jieKanpo!.prompt.cardFilter.filter : null;
    expect(cardFilter).toBeDefined();
    // 手牌过滤:黑♠/黑♣通过,红♥拒绝
    expect(cardFilter!(blackSpade)).toBe(true);
    expect(cardFilter!(blackClub)).toBe(true);
    expect(cardFilter!(redHeart)).toBe(false);
    // 装备区黑牌也通过(界版:含装备区)
    expect(cardFilter!(blackEquip)).toBe(true);
  });

  // ─── 枚举回归:手牌与装备区黑色牌均进入转化原料枚举且 validate 接受 ───
  it('枚举回归:手牌与装备区黑牌均进入界看破转化枚举,且提交均被 validate 接受', async () => {
    const blackHand = makeCard('h1', '杀', '♠', '5');
    const blackEquip = makeCard('e1', '绝影', '♣', '5', '装备牌', '防御马');
    const wzsy = makeCard('wz', '无中生有', '♥', '2', '锦囊牌');
    const state = buildState({
      p1Hand: ['h1'],
      p1Equipment: { 防御马: 'e1' },
      p2Hand: ['wz'],
      extraCards: { h1: blackHand, e1: blackEquip, wz: wzsy },
      current: 1,
    });
    await harness.setup(state);
    const P2 = harness.player('P2');
    await P2.useCardAndTarget('无中生有', 'wz', [1]);
    P2.expectPending('请求回应');
    resetBotActionCache();
    const skillActions = await botSkillActions(harness.state, 0);
    const actions = enumerateBotActions(buildView(harness.state, 0), 0, skillActions);
    const kanpoActions = actions.filter((a) =>
      a.message.preceding?.some((p) => p.skillId === '界看破'),
    );
    const materialIds = kanpoActions.map((a) => a.message.preceding![0].params.cardId);
    expect(materialIds).toEqual(expect.arrayContaining(['h1', 'e1']));
    for (const a of kanpoActions) {
      expect(validateClientMessage(harness.state, a.message)).toBeNull();
    }
    expect(auditActionEnumeration(harness.state, 0, skillActions)).toEqual([]);
  });
});

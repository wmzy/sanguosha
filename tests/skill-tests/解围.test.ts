// 解围(界曹仁·转化技)测试 —— 来源:2026-08-25 bug 审查修复回归
//   修复点①:transform validate 收窄为仅装备区牌(官方:「装备区里的牌当【无懈可击】使用」,
//     原实现放行手牌中的装备牌;该收窄为纯 validate 条件变更,依赖无懈窗口才能端到端驱动,
//     本文件以效果②回归为主,效果①由类型检查与代码审查覆盖)。
//   修复点②(本文件核心):「翻面后」after-hook 触发方向曾写反——官方描述为
//     「当你从背面翻至正面时」(faceDown===false),原实现在 faceDown===true(翻成背面)时
//     触发。本文件锁定正确方向。
//
// 效果②完整链路:确认发动 → 弃一张手牌 → 选源玩家 → 选源牌 → 选目标玩家 → 移动场上牌。
import { describe, it, expect, beforeEach } from 'vitest';
import {
  SkillTestHarness,
  waitForStable,
  makeCard,
  playerMaker,
  makeState,
} from '../engine-harness';
import '../../src/engine/atoms';
import { applyAtom } from '../../src/engine/core/apply';
import { buildView } from '../../src/engine/index';
import { auditActionEnumeration } from '../../src/server/action-audit';
import { botSkillActions, enumerateBotActions, resetBotActionCache } from '../../src/server/bot';
import type { Card, GameState } from '../../src/engine/types';

const makePlayer = playerMaker({ character: '曹仁' });

function baseState(): GameState {
  const cardMap: Record<string, Card> = {
    jw1: makeCard('jw1', '杀', '♠', '7'),
    x1: makeCard('x1', '闪', '♥', '2'),
  };
  return makeState({
    players: [
      // P0 界曹仁:持有解围,手牌留一张可弃
      makePlayer({ index: 0, name: 'P0', hand: ['jw1'], skills: ['解围'] }),
      // P1 有手牌(满足"场上有可移动的牌")
      makePlayer({ index: 1, name: 'P1', character: '张辽', hand: ['x1'], skills: [] }),
    ],
    cardMap,
    currentPlayerIndex: 0,
    phase: '出牌',
    deck: [],
    discardPile: [],
    processing: [],
  });
}

describe('解围', () => {
  let harness: SkillTestHarness;

  beforeEach(() => {
    harness = new SkillTestHarness();
  });

  // ─── 触发方向回归(修复点②)────────────────────
  it('翻成背面(faceDown=true)时不触发解围', async () => {
    await harness.setup(baseState());

    await applyAtom(harness.state, { type: '翻面后', player: 0, faceDown: true });
    await waitForStable(harness.state);

    expect(harness.state.pendingSlots.get(0)).toBeUndefined();
  });

  it('从背面翻至正面(faceDown=false)时触发解围询问', async () => {
    await harness.setup(baseState());

    void applyAtom(harness.state, { type: '翻面后', player: 0, faceDown: false });
    await waitForStable(harness.state);

    const slot = harness.state.pendingSlots.get(0);
    expect(slot).toBeDefined();
    const atom = slot!.atom as { type?: string; requestType?: string };
    expect(atom.requestType).toBe('解围/confirm');
  });

  // ─── 效果②完整链路(方向修正后可达)────────────────────
  it('确认发动后弃1张手牌并将场上牌移动到目标玩家', async () => {
    await harness.setup(baseState());
    const P0 = harness.player('P0');

    // 翻回正面触发(hook 内发阻塞型询问,fire-and-forget 驱动)
    void applyAtom(harness.state, { type: '翻面后', player: 0, faceDown: false });
    await waitForStable(harness.state);

    // 步骤1:确认发动
    await P0.respond('解围', { choice: true });
    await waitForStable(harness.state);

    // 步骤2:弃置 jw1
    await P0.respond('解围', { cardId: 'jw1' });
    await waitForStable(harness.state);

    // 步骤3:源玩家 P1
    await P0.respond('解围', { target: 1 });
    await waitForStable(harness.state);

    // 步骤4:源牌(P1 手牌第 0 张 x1)
    await P0.respond('解围', { zone: 'hand', cardId: 'x1', handIndex: 0 });
    await waitForStable(harness.state);

    // 步骤5:目标玩家(2 人局只能选 P0 自己)
    await P0.respond('解围', { target: 0 });
    await waitForStable(harness.state);

    // 断言:jw1 已弃置,x1 从 P1 移动到 P0
    expect(harness.state.zones.discardPile).toContain('jw1');
    expect(harness.state.players[0].hand).toContain('x1');
    expect(harness.state.players[1].hand).not.toContain('x1');
    // 重入保护标志已清理
    expect(harness.state.localVars['解围/moving']).toBeUndefined();
  });

  // ─── 无手牌可弃时不触发 ────────────────────
  it('曹仁无手牌时不询问解围', async () => {
    const st = baseState();
    st.players[0].hand = [];
    await harness.setup(st);

    await applyAtom(harness.state, { type: '翻面后', player: 0, faceDown: false });
    await waitForStable(harness.state);

    expect(harness.state.pendingSlots.get(0)).toBeUndefined();
  });

  // ─── 枚举漂移回归:效果①原料区域(装备区) ─────────────────────
  it('枚举回归:无懈窗口下只枚举装备区原料(手牌里的装备牌不枚举),装备区牌转化提交被接受', async () => {
    const wz = makeCard('wz', '无中生有', '♥', '2', '锦囊牌');
    const handEquip = makeCard('gn', '诸葛连弩', '♣', 'A', '装备牌'); // 手牌里的装备牌:不是解围原料
    const equipped = makeCard('dl', '的卢', '♣', '5', '装备牌'); // 装备区
    const state = makeState({
      players: [
        makePlayer({
          index: 0,
          name: 'P1',
          character: '张飞',
          hand: ['wz'],
          skills: ['无中生有', '无懈可击'],
        }),
        makePlayer({
          index: 1,
          name: 'P0',
          character: '界曹仁',
          hand: ['gn'],
          equipment: { 防御马: 'dl' },
          skills: ['解围', '无懈可击'],
          health: 4,
          maxHealth: 4,
        }),
      ],
      cardMap: { wz, gn: handEquip, dl: equipped },
      currentPlayerIndex: 0,
      phase: '出牌',
    });
    await harness.setup(state);
    const P1 = harness.player('P1');
    const P0 = harness.player('P0');

    // P1 出无中生有 → 无懈可击广播窗口
    await P1.useCardAndTarget('无中生有', 'wz', [0]);
    P1.expectPending('请求回应');

    // 无头枚举 + 审计(座次 1 = 界曹仁)
    resetBotActionCache();
    const skillActions = await botSkillActions(harness.state, 1);
    const actions = enumerateBotActions(buildView(harness.state, 1), 1, skillActions);
    expect(auditActionEnumeration(harness.state, 1, skillActions)).toEqual([]);

    const jwActions = actions.filter((a) =>
      a.message.preceding?.some((p) => p.skillId === '解围'),
    );
    // 修复前:手牌优先的原料池只取手牌里的装备牌 gn → 枚举出 preceding 必被拒
    // (「现在不能使用解围」);修复后:严格按声明区域 ['装备'] 只取装备区的 dl。
    expect(jwActions).toHaveLength(1);
    expect(jwActions[0].message.skillId).toBe('无懈可击');
    expect(jwActions[0].message.actionType).toBe('respond');
    expect(jwActions[0].message.params).toMatchObject({ cardId: 'dl#解围' });
    expect(jwActions[0].message.preceding?.[0]?.params).toMatchObject({ cardId: 'dl' });

    // 装备区牌转化提交被接受:卸下 → 当作影子无懈可击 → 抵消 P1 的无中生有
    await P0.transformThenRespond('解围', { cardId: 'dl' }, '无懈可击', {
      cardId: 'dl#解围',
    });
    expect(harness.state.cardMap['dl#解围']?.name).toBe('无懈可击');
    expect(harness.state.players[1].equipment['防御马']).toBeUndefined(); // 已卸下
    // 反无懈窗口 → P1 不反无懈
    P1.expectPending('请求回应');
    await P1.pass();
    await waitForStable(harness.state);
    // 无中生有被抵消 → P1 未摸牌(手牌只因用掉 wz 而减少)
    expect(harness.state.zones.discardPile).toEqual(expect.arrayContaining(['wz', 'dl']));
  });
});

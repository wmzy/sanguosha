// 界涅槃(界庞统·限定技)行为测试:
//   1. 濒死发动界涅槃:弃所有牌+判定区、解除连环、摸3张、回复至3体力,然后获得八阵/火计/看破之一
//   2. 三选一:选择火计 → 获得火计技能(三选一分支覆盖)
//   3. 不发动界涅槃 → 进入求桃流程,无人救则死亡
//   4. 限定技:用过一次后,再次濒死不再触发
//
// OL 官方(hero):"限定技,当你处于濒死状态时,你可以:弃置所有牌,复原你的武将牌,摸三张牌,
//   回复至3点体力,然后获得八阵/火计/看破中的一个。"
import { describe, it, expect, beforeEach } from 'vitest';
import { SkillTestHarness, cardMaker, makeState } from '../engine-harness';
import '../../src/engine/atoms';
import type { GameState } from '../../src/engine/types';

const mkCard = cardMaker({ suit: '♠', type: '基本牌' });

function mkPlayer(opts: {
  index: number;
  name: string;
  character: string;
  hand?: string[];
  skills?: string[];
  health?: number;
  maxHealth?: number;
  marks?: GameState['players'][number]['marks'];
  pendingTricks?: GameState['players'][number]['pendingTricks'];
}): GameState['players'][number] {
  return {
    index: opts.index,
    name: opts.name,
    character: opts.character,
    health: opts.health ?? 3,
    maxHealth: opts.maxHealth ?? 3,
    alive: true,
    hand: opts.hand ?? [],
    equipment: {},
    skills: opts.skills ?? [],
    vars: {},
    marks: opts.marks ?? [],
    pendingTricks: opts.pendingTricks ?? [],
    tags: [],
    judgeZone: [],
  };
}

describe('界涅槃', () => {
  let harness: SkillTestHarness;
  beforeEach(() => {
    harness = new SkillTestHarness();
  });

  it('濒死发动界涅槃:弃所有牌、解除连环、摸3张、回复至3体力,然后获得八阵', async () => {
    const slash = mkCard('s1', '杀', '♠', '7');
    const hand1 = mkCard('pt1', '闪', '♣', '2');
    const hand2 = mkCard('pt2', '杀', '♣', '3');

    await harness.setup(
      makeState({
        players: [
          mkPlayer({
            index: 0,
            name: '界庞统',
            character: '界庞统',
            hand: [hand1.id, hand2.id],
            skills: ['界涅槃', '闪'],
            health: 1, // 一击即濒死
            maxHealth: 3,
            marks: [{ id: 'chained', scope: 0 }], // 处于连环状态
          }),
          mkPlayer({
            index: 1,
            name: 'P1',
            character: '反',
            hand: [slash.id],
            skills: ['杀'],
          }),
        ],
        cardMap: { s1: slash, pt1: hand1, pt2: hand2 },
        currentPlayerIndex: 1,
        phase: '出牌',
      }),
    );
    const P1 = harness.player('P1');
    const PT = harness.player('界庞统');

    // P1 杀 庞统
    await P1.useCardAndTarget('杀', 's1', [0]);
    // 庞统被询问闪 → 不出闪(pass)→ 受伤濒死
    await PT.pass();
    // 此时进入濒死流程 → 界涅槃询问发动(请求回应 pending)
    await harness.waitForStable();
    // 庞统 confirm 发动界涅槃
    await PT.respond('界涅槃', { choice: true });
    await harness.waitForStable();

    // 界涅槃主流程跑完后,逐个询问三选一(顺序 confirm)
    // 选八阵:第一个 confirm 回 true
    await PT.respond('界涅槃', { choice: true });
    await harness.waitForStable();

    // 庞统存活,回复至3点体力
    expect(harness.state.players[0].alive).toBe(true);
    expect(harness.state.players[0].health).toBe(3);
    // 原有2张手牌被弃(进弃牌堆)
    expect(harness.state.players[0].hand).not.toContain('pt1');
    expect(harness.state.players[0].hand).not.toContain('pt2');
    expect(harness.state.zones.discardPile).toContain('pt1');
    expect(harness.state.zones.discardPile).toContain('pt2');
    // 摸了3张:手牌数=3
    expect(harness.state.players[0].hand.length).toBe(3);
    // 解除连环:marks 不再含 chained
    expect(harness.state.players[0].marks.some((m) => m.id === 'chained')).toBe(false);
    // 限定技标记已设
    expect(harness.state.players[0].vars['界涅槃/used']).toBe(true);
    // 获得八阵技能(三选一)
    expect(harness.state.players[0].skills).toContain('八阵');
    void PT;
  });

  it('弃置判定区延时锦囊:乐不思蜀被移除并弃入弃牌堆', async () => {
    const slash = mkCard('s1', '杀', '♠', '7');
    const lebu = mkCard('lebu1', '乐不思蜀', '♥', '6', '锦囊牌');

    await harness.setup(
      makeState({
        players: [
          mkPlayer({
            index: 0,
            name: '界庞统',
            character: '界庞统',
            skills: ['界涅槃'],
            health: 1,
            maxHealth: 3,
            // 判定区已有延时锦囊(乐不思蜀):界涅槃“弃置所有牌”需一并弃掉
            pendingTricks: [{ name: '乐不思蜀', source: 1, card: lebu }],
          }),
          mkPlayer({
            index: 1,
            name: 'P1',
            character: '反',
            hand: [slash.id],
            skills: ['杀'],
          }),
        ],
        cardMap: { s1: slash, lebu1: lebu },
        currentPlayerIndex: 1,
        phase: '出牌',
      }),
    );
    const P1 = harness.player('P1');
    const PT = harness.player('界庞统');

    await P1.useCardAndTarget('杀', 's1', [0]);
    // 庞统 0 手牌 → 询问闪 skip → 直接受伤濒死 → 界涅槃 confirm pending
    await harness.waitForStable();
    await PT.respond('界涅槃', { choice: true }); // 发动
    await harness.waitForStable();
    await PT.respond('界涅槃', { choice: true }); // 选八阵(完成三选一)
    await harness.waitForStable();

    // 判定区延时锦囊被移除
    expect(harness.state.players[0].pendingTricks).toHaveLength(0);
    // 其卡牌被弃入弃牌堆
    expect(harness.state.zones.discardPile).toContain('lebu1');
    // 主流程照常:存活并回复至3体力
    expect(harness.state.players[0].alive).toBe(true);
    expect(harness.state.players[0].health).toBe(3);
  });

  it('判定区延时锦囊实体牌已在弃牌堆:界涅槃弃判定区不双推(恰好一张)', async () => {
    const slash = mkCard('s5', '杀', '♠', '7');
    const lebu = mkCard('lebuD', '乐不思蜀', '♥', '6', '锦囊牌');

    await harness.setup(
      makeState({
        players: [
          mkPlayer({
            index: 0,
            name: '界庞统',
            character: '界庞统',
            skills: ['界涅槃'],
            health: 1,
            maxHealth: 3,
            // 真实对局常态:判定区只持快照,实体牌在使用时已入弃牌堆
            pendingTricks: [{ name: '乐不思蜀', source: 1, card: lebu }],
          }),
          mkPlayer({
            index: 1,
            name: 'P1',
            character: '反',
            hand: [slash.id],
            skills: ['杀'],
          }),
        ],
        cardMap: { s5: slash, lebuD: lebu },
        currentPlayerIndex: 1,
        phase: '出牌',
        deck: [],
        discardPile: [lebu.id],
        processing: [],
      }),
    );
    const P1 = harness.player('P1');
    const PT = harness.player('界庞统');

    await P1.useCardAndTarget('杀', 's5', [0]);
    // 庞统 0 手牌 → 询问闪 skip → 直接受伤濒死 → 界涅槃 confirm pending
    await harness.waitForStable();
    await PT.respond('界涅槃', { choice: true }); // 发动
    await harness.waitForStable();
    await PT.respond('界涅槃', { choice: true }); // 选八阵(完成三选一)
    await harness.waitForStable();

    // 判定区快照被清除
    expect(harness.state.players[0].pendingTricks).toHaveLength(0);
    // 实体牌仍在弃牌堆且恰好一张:「弃置判定区」不得把已在弃牌堆的牌再推一次
    expect(harness.state.zones.discardPile.filter((id) => id === lebu.id)).toHaveLength(1);
    // 主流程照常:存活、回复至3体力、摸3张(不触及弃牌堆实体牌)
    expect(harness.state.players[0].alive).toBe(true);
    expect(harness.state.players[0].health).toBe(3);
    expect(harness.state.players[0].hand).toHaveLength(3);
    expect(harness.state.players[0].hand).not.toContain(lebu.id);
  });

  it('三选一:选择火计 → 获得火计技能', async () => {
    const slash = mkCard('s1', '杀', '♠', '7');
    await harness.setup(
      makeState({
        players: [
          mkPlayer({
            index: 0,
            name: '界庞统',
            character: '界庞统',
            skills: ['界涅槃'],
            health: 1,
            maxHealth: 3,
          }),
          mkPlayer({
            index: 1,
            name: 'P1',
            character: '反',
            hand: [slash.id],
            skills: ['杀'],
          }),
        ],
        cardMap: { s1: slash },
        currentPlayerIndex: 1,
        phase: '出牌',
      }),
    );
    const P1 = harness.player('P1');
    const PT = harness.player('界庞统');

    await P1.useCardAndTarget('杀', 's1', [0]);
    // 庞统 0 手牌 → 询问闪 skip → 直接受伤濒死 → 界涅槃 confirm pending
    await harness.waitForStable();
    await PT.respond('界涅槃', { choice: true });
    await harness.waitForStable();
    // 三选一:选火计→跳过八阵,确认火计
    await PT.respond('界涅槃', { choice: false }); // 跳过八阵
    await harness.waitForStable();
    await PT.respond('界涅槃', { choice: true }); // 选火计
    await harness.waitForStable();

    expect(harness.state.players[0].skills).toContain('火计');
    expect(harness.state.players[0].skills).not.toContain('八阵');
    expect(harness.state.players[0].skills).not.toContain('看破');
  });

  it('三选一:选择看破 → 获得看破技能', async () => {
    const slash = mkCard('s1', '杀', '♠', '7');
    await harness.setup(
      makeState({
        players: [
          mkPlayer({
            index: 0,
            name: '界庞统',
            character: '界庞统',
            skills: ['界涅槃'],
            health: 1,
            maxHealth: 3,
          }),
          mkPlayer({
            index: 1,
            name: 'P1',
            character: '反',
            hand: [slash.id],
            skills: ['杀'],
          }),
        ],
        cardMap: { s1: slash },
        currentPlayerIndex: 1,
        phase: '出牌',
      }),
    );
    const P1 = harness.player('P1');
    const PT = harness.player('界庞统');

    await P1.useCardAndTarget('杀', 's1', [0]);
    // 庞统 0 手牌 → 询问闪 skip → 直接受伤濒死 → 界涅槃 confirm pending
    await harness.waitForStable();
    await PT.respond('界涅槃', { choice: true });
    await harness.waitForStable();
    await PT.respond('界涅槃', { choice: false }); // 跳过八阵
    await harness.waitForStable();
    await PT.respond('界涅槃', { choice: false }); // 跳过火计
    await harness.waitForStable();
    await PT.respond('界涅槃', { choice: true }); // 选看破
    await harness.waitForStable();

    expect(harness.state.players[0].skills).toContain('看破');
  });

  it('三选一:全部拒绝 → 默认获得八阵', async () => {
    const slash = mkCard('s1', '杀', '♠', '7');
    await harness.setup(
      makeState({
        players: [
          mkPlayer({
            index: 0,
            name: '界庞统',
            character: '界庞统',
            skills: ['界涅槃'],
            health: 1,
            maxHealth: 3,
          }),
          mkPlayer({
            index: 1,
            name: 'P1',
            character: '反',
            hand: [slash.id],
            skills: ['杀'],
          }),
        ],
        cardMap: { s1: slash },
        currentPlayerIndex: 1,
        phase: '出牌',
      }),
    );
    const P1 = harness.player('P1');
    const PT = harness.player('界庞统');

    await P1.useCardAndTarget('杀', 's1', [0]);
    // 庞统 0 手牌 → 询问闪 skip → 直接受伤濒死 → 界涅槃 confirm pending
    await harness.waitForStable();
    await PT.respond('界涅槃', { choice: true }); // 发动
    await harness.waitForStable();
    await PT.respond('界涅槃', { choice: false }); // 跳过八阵
    await harness.waitForStable();
    await PT.respond('界涅槃', { choice: false }); // 跳过火计
    await harness.waitForStable();
    await PT.respond('界涅槃', { choice: false }); // 跳过看破
    await harness.waitForStable();

    // 三项全拒 → 实现默认获得第一个(八阵)
    expect(harness.state.players[0].skills).toContain('八阵');
    expect(harness.state.players[0].skills).not.toContain('火计');
    expect(harness.state.players[0].skills).not.toContain('看破');
  });

  it('不发动界涅槃 → 求桃无人救 → 死亡', async () => {
    const slash = mkCard('s2', '杀', '♠', '8');

    await harness.setup(
      makeState({
        players: [
          mkPlayer({
            index: 0,
            name: '界庞统',
            character: '界庞统',
            hand: [],
            skills: ['界涅槃'],
            health: 1,
            maxHealth: 3,
          }),
          mkPlayer({
            index: 1,
            name: 'P1',
            character: '反',
            hand: [slash.id],
            skills: ['杀'],
          }),
        ],
        cardMap: { s2: slash },
        currentPlayerIndex: 1,
        phase: '出牌',
      }),
    );
    const P1 = harness.player('P1');
    const PT = harness.player('界庞统');

    await P1.useCardAndTarget('杀', 's2', [0]);
    await PT.pass(); // 不出闪
    await harness.waitForStable();
    // 界涅槃询问 → 不发动
    await PT.respond('界涅槃', { choice: false });
    await harness.waitForStable();
    // 求桃:庞统自己没桃 → pass;P1 没桃 → pass
    while (harness.state.pendingSlots.size > 0) {
      const slot = [...harness.state.pendingSlots.values()][0];
      const target = (slot.atom as { target?: number }).target;
      await harness.player(target ?? 0).pass();
      await harness.waitForStable();
    }

    // 庞统死亡
    expect(harness.state.players[0].alive).toBe(false);
    // 界涅槃未使用
    expect(harness.state.players[0].vars['界涅槃/used']).toBeFalsy();
    void PT;
  });

  it('限定技:用过一次后再次濒死不再触发界涅槃', async () => {
    const slash1 = mkCard('s3', '杀', '♠', '4');
    const slash2 = mkCard('s4', '杀', '♠', '5');

    await harness.setup(
      makeState({
        players: [
          mkPlayer({
            index: 0,
            name: '界庞统',
            character: '界庞统',
            hand: [],
            skills: ['界涅槃'],
            health: 1,
            maxHealth: 1, // 便于二次濒死
          }),
          mkPlayer({
            index: 1,
            name: 'P1',
            character: '反',
            hand: [slash1.id, slash2.id],
            skills: ['杀', '诸葛连弩'], // 连弩:无限出杀
          }),
        ],
        cardMap: { s3: slash1, s4: slash2 },
        currentPlayerIndex: 1,
        phase: '出牌',
      }),
    );
    const P1 = harness.player('P1');
    const PT = harness.player('界庞统');

    // 第一次濒死:发动界涅槃(回复至 maxHealth=1)
    await P1.useCardAndTarget('杀', 's3', [0]);
    // 庞统 0 手牌 → 询问闪 skip → 直接受伤濒死 → 界涅槃 confirm pending
    await harness.waitForStable();
    await PT.respond('界涅槃', { choice: true });
    await harness.waitForStable();
    await PT.respond('界涅槃', { choice: false }); // 跳过八阵
    await harness.waitForStable();
    await PT.respond('界涅槃', { choice: false }); // 跳过火计
    await harness.waitForStable();
    await PT.respond('界涅槃', { choice: true }); // 选看破
    await harness.waitForStable();
    expect(harness.state.players[0].health).toBe(1);
    expect(harness.state.players[0].vars['界涅槃/used']).toBe(true);
    expect(harness.state.players[0].skills).toContain('看破');

    // 第二次杀到濒死(连弩允许多次出杀)
    await P1.useCardAndTarget('杀', 's4', [0]);
    await PT.pass();
    await harness.waitForStable();

    // 界涅槃不应再触发(used 已设):无 界涅槃/confirm 的请求回应 pending
    const requestTypes = [...harness.state.pendingSlots.values()].map(
      (s) => (s.atom as Record<string, unknown>).requestType,
    );
    expect(requestTypes).not.toContain('界涅槃/confirm');

    // 求桃:庞统无桃→死亡。pass 掉所有求桃 pending
    while (harness.state.pendingSlots.size > 0) {
      const slot = [...harness.state.pendingSlots.values()][0];
      const target = (slot.atom as { target?: number }).target ?? 0;
      await harness.player(target).pass();
      await harness.waitForStable();
    }
    // 庞统死亡(界涅槃未再次发动)
    expect(harness.state.players[0].alive).toBe(false);
    void PT;
  });
});

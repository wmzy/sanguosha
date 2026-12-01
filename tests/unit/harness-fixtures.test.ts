// tests/unit/harness-fixtures.test.ts
// 夹具工厂契约:playerMaker / playerMakerStrict 的合并方向、MakePlayerOpts 的字段透传
// 与键存在性、cardMaker 的 type 位置参数、makeState 的 turn 派生与 createGameState 委派。
//
// 这些断言守护的是「迁移 285 个本地工厂时不能改变的行为」——不是工厂实现的镜像。
import { describe, it, expect } from 'vitest';
import {
  makeCard,
  makePlayer,
  makeState,
  playerMaker,
  playerMakerStrict,
  cardMaker,
} from '../engine-harness';
import type { PlayerState } from '../../src/engine/types';

const base = (index: number, name: string) => ({ index, name });

describe('playerMaker / playerMakerStrict 的合并方向', () => {
  it('playerMaker:调用方覆盖 defaults', () => {
    const mk = playerMaker({ character: '刘备', skills: ['仁德'] });
    const p = mk({ ...base(0, 'P1'), character: '曹操' });
    expect(p.character).toBe('曹操');
    // defaults 仍然生效于调用方没传的字段
    expect(p.skills).toEqual(['仁德']);
  });

  it('playerMakerStrict:defaults 覆盖调用方', () => {
    const mk = playerMakerStrict({ character: '刘备', skills: ['仁德'] });
    const p = mk({ ...base(0, 'P1'), character: '曹操', skills: ['奸雄'] });
    expect(p.character).toBe('刘备');
    expect(p.skills).toEqual(['仁德']);
  });

  it('两者在调用方不传该字段时结果一致', () => {
    const opts = { ...base(0, 'P1') };
    expect(playerMaker({ character: '刘备' })(opts).character).toBe('刘备');
    expect(playerMakerStrict({ character: '刘备' })(opts).character).toBe('刘备');
  });

  it('defaults 为空时退化为共享 makePlayer 的默认值', () => {
    const p = playerMaker({})(base(0, 'P1'));
    expect(p.character).toBe('主公');
    expect(p.health).toBe(4);
    expect(p.maxHealth).toBe(4);
    expect(p.alive).toBe(true);
  });

  it('playerMakerStrict 的 health 覆盖调用方(历史 A 类语义)', () => {
    const mk = playerMakerStrict({ health: 3 });
    expect(mk({ ...base(0, 'P1'), health: 4 }).health).toBe(3);
  });
});

describe('MakePlayerOpts 的扩展字段与键存在性', () => {
  it('faction / identity / nickname 透传', () => {
    const p = makePlayer({
      ...base(0, 'P1'),
      faction: '魏',
      identity: '主公',
      nickname: '甲',
    });
    expect(p.faction).toBe('魏');
    expect(p.identity).toBe('主公');
    expect(p.nickname).toBe('甲');
  });

  it('未提供时不写这三个键(键存在性不漂移)', () => {
    const p = makePlayer(base(0, 'P1'));
    expect('faction' in p).toBe(false);
    expect('identity' in p).toBe(false);
    expect('nickname' in p).toBe(false);
    // 既有契约:judgeZone / tags 恒写
    expect('judgeZone' in p).toBe(true);
    expect(p.judgeZone).toEqual([]);
    expect(p.tags).toEqual([]);
  });

  it('playerMaker 的 defaults 里带 faction 时生效,并可被调用方覆盖', () => {
    const mk = playerMaker({ faction: '吴' });
    expect(mk(base(0, 'P1')).faction).toBe('吴');
    expect(mk({ ...base(0, 'P1'), faction: '蜀' }).faction).toBe('蜀');
  });
});

describe('cardMaker', () => {
  it('type 是逐调用位置参数,覆盖 defaults.type', () => {
    const mk = cardMaker({ type: '锦囊牌' });
    expect(mk('c1', '无中生有').type).toBe('锦囊牌');
    expect(mk('c2', '杀', '♠', '7', '基本牌').type).toBe('基本牌');
  });

  it('suit 默认值来自 defaults,且被逐调用覆盖', () => {
    const mk = cardMaker({ suit: '♥' });
    const d = mk('c1', '闪');
    expect(d.suit).toBe('♥');
    expect(d.color).toBe('红');
    expect(mk('c2', '闪', '♣').color).toBe('黑');
  });

  it('trickSubtype 与 extra 并入结果', () => {
    const mk = cardMaker({
      type: '锦囊牌',
      trickSubtype: '普通锦囊',
      extra: { range: 3, damageType: '火焰' },
    });
    const c = mk('c1', '火攻');
    expect(c.type).toBe('锦囊牌');
    expect(c.trickSubtype).toBe('普通锦囊');
    expect(c.range).toBe(3);
    expect(c.damageType).toBe('火焰');
  });

  it('未给 trickSubtype 时不写该键', () => {
    const c = cardMaker({})('c1', '杀');
    expect('trickSubtype' in c).toBe(false);
    expect(c).toEqual(makeCard('c1', '杀'));
  });
});

describe('makeState', () => {
  const players = () => [makePlayer(base(0, 'P1')), makePlayer(base(1, 'P2'))];

  it('turn.phase 由 phase 派生,顶层 phase 同步', () => {
    for (const phase of ['准备', '判定', '摸牌', '出牌', '弃牌', '回合结束'] as const) {
      const s = makeState({ players: players(), phase });
      expect(s.phase).toBe(phase);
      expect(s.turn.phase).toBe(phase);
    }
  });

  it('round / vars / rngSeed / currentPlayerIndex 透传', () => {
    const s = makeState({
      players: players(),
      phase: '出牌',
      round: 3,
      vars: { '杀/quotaUsed/0': 1 },
      rngSeed: 42,
      currentPlayerIndex: 1,
    });
    expect(s.turn.round).toBe(3);
    expect(s.turn.vars).toEqual({ '杀/quotaUsed/0': 1 });
    expect(s.rngSeed).toBe(42);
    expect(s.currentPlayerIndex).toBe(1);
  });

  it('默认 round=1 / vars={} / currentPlayerIndex=0 / rngSeed=0', () => {
    const s = makeState({ players: players(), phase: '出牌' });
    expect(s.turn.round).toBe(1);
    expect(s.turn.vars).toEqual({});
    expect(s.currentPlayerIndex).toBe(0);
    expect(s.rngSeed).toBe(0);
  });

  it('zones 三键齐全,deck/discardPile/processing 可分别指定', () => {
    const s = makeState({
      players: players(),
      phase: '出牌',
      deck: ['d1'],
      discardPile: ['x1'],
      processing: ['p1'],
    });
    expect(s.zones).toEqual({ deck: ['d1'], discardPile: ['x1'], processing: ['p1'] });
    const empty = makeState({ players: players(), phase: '准备' });
    expect(empty.zones).toEqual({ deck: [], discardPile: [], processing: [] });
  });

  it('委派 createGameState:补齐 clock / pendingSlots / settlementStack 等字段', () => {
    const s = makeState({ players: players(), phase: '出牌' });
    expect(s.clock).toBeDefined();
    expect(s.pendingSlots).toBeInstanceOf(Map);
    expect(s.pendingSlots.size).toBe(0);
    expect(s.settlementStack).toEqual([]);
    expect(s.atomStack).toEqual([]);
    expect(s.cardWrappers).toEqual({});
    expect(s.localVars).toEqual({});
    expect(s.actionLog).toEqual([]);
    expect(s.atomHistory).toEqual([]);
    expect(typeof s.startedAt).toBe('number');
    expect(typeof s.seq).toBe('number');
  });

  it('不额外补 judgeZone:构造时缺该键的玩家仍是缺键', () => {
    const raw: PlayerState = {
      index: 0,
      name: 'P1',
      character: 'X',
      health: 4,
      maxHealth: 4,
      alive: true,
      hand: [],
      equipment: {},
      pendingTricks: [],
      skills: [],
      vars: {},
      marks: [],
      tags: [],
    };
    const s = makeState({ players: [raw], phase: '出牌' });
    expect('judgeZone' in s.players[0]).toBe(false);
  });

  it('createGameState 的 tags 回填仍生效', () => {
    const raw = {
      index: 0,
      name: 'P1',
      character: 'X',
      health: 4,
      maxHealth: 4,
      alive: true,
      hand: [],
      equipment: {},
      pendingTricks: [],
      skills: [],
      vars: {},
      marks: [],
    } as unknown as PlayerState;
    const s = makeState({ players: [raw], phase: '出牌' });
    expect(s.players[0].tags).toEqual([]);
  });
});

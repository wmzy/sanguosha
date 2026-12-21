// 转化技原料区域声明(prompt.cardFilter.zones)的无头枚举单测:
//   解围「装备区的一张牌当【无懈可击】使用」→ zones:['装备']。
//   判据单一来源:gameViewHelpers.materialPoolCardsFrom / materialZoneAllows
//   (无头枚举 transformMaterialPool 与浏览器 usePlayInteraction/transform 同源)。
// 断言:
//   1. zones:['装备']:只取装备区的牌,手牌里的装备牌不进原料池;
//   2. zones:['手牌']:只取手牌,装备区牌被排除;
//   3. 未声明 zones:旧行为——手牌匹配数 ≥ minCards 时只取手牌,不足时并入装备区。
import { describe, it, expect } from 'vitest';
import { makeCard, makePlayer, makeState } from '../engine-harness';
import { buildView } from '../../src/engine/index';
import { enumerateBotActions } from '../../src/server/bot';
import type { GameState, PendingView } from '../../src/engine/types';
import type { AvailableAction, SkillActionDef } from '../../src/gameview/types';

const EQUIP_HAND = 'gn'; // 手牌里的装备牌(诸葛连弩)
const EQUIP_ZONE = 'eq-w'; // 装备区(青釭剑)

function makeStateWith(hand: string[]): GameState {
  return makeState({
    players: [
      makePlayer({
        index: 0,
        name: 'P0',
        hand,
        equipment: { 武器: EQUIP_ZONE },
        skills: [],
      }),
      makePlayer({ index: 1, name: 'P1', skills: [] }),
    ],
    cardMap: {
      [EQUIP_HAND]: makeCard(EQUIP_HAND, '诸葛连弩', '♣', 'A', '装备牌'),
      [EQUIP_ZONE]: makeCard(EQUIP_ZONE, '青釭剑', '♠', '6', '装备牌'),
      normal: makeCard('normal', '杀', '♠', '7', '基本牌'),
    },
    currentPlayerIndex: 0,
    phase: '出牌',
  });
}

/** 无懈可击广播窗口(pending 请求牌名 = 无懈可击 → 转化回应路径可用)。 */
function nullifyPending(): PendingView {
  const prompt = {
    type: 'useCard' as const,
    title: '是否打出无懈可击?',
    cardFilter: { min: 1, max: 1 },
  };
  return {
    type: 'awaits',
    atom: {
      type: '请求回应',
      requestType: '无懈可击',
      target: -1,
      prompt,
    } as unknown as PendingView['atom'],
    prompt,
    target: -1,
    isBlocking: true,
  };
}

function jieweiTransformAction(zones?: Array<'手牌' | '装备'>): SkillActionDef {
  return {
    skillId: '解围',
    ownerId: 0,
    actionType: 'transform',
    label: '解围',
    prompt: {
      type: 'useCard',
      title: '选择装备区的一张牌当无懈可击使用',
      cardFilter: {
        filter: (c) => c.type === '装备牌',
        min: 1,
        max: 1,
        ...(zones ? { zones } : {}),
      },
    },
    transform: (card) => ({ name: '无懈可击', sourceCardId: card.id, fromSkill: '解围' }),
    activeWhen: () => true,
  };
}

/** 枚举返回的转化原料牌 id(preceding transform 的 cardId)。 */
function materialIdsOf(actions: AvailableAction[]): string[] {
  return actions
    .filter((a) => a.message.preceding?.some((p) => p.skillId === '解围'))
    .map((a) => (a.message.preceding?.[0]?.params as { cardId?: string }).cardId ?? '');
}

describe('转化技原料区域声明(enumerateTransformActions zones)', () => {
  it("zones:['装备']:只枚举装备区牌,手牌里的装备牌不进原料池", () => {
    const view = buildView(makeStateWith([EQUIP_HAND]), 0);
    view.pending = nullifyPending();
    const actions = enumerateBotActions(view, 0, [jieweiTransformAction(['装备'])]);
    expect(materialIdsOf(actions)).toEqual([EQUIP_ZONE]);
  });

  it("zones:['手牌']:只枚举手牌,装备区牌被排除", () => {
    const view = buildView(makeStateWith([EQUIP_HAND]), 0);
    view.pending = nullifyPending();
    const actions = enumerateBotActions(view, 0, [jieweiTransformAction(['手牌'])]);
    expect(materialIdsOf(actions)).toEqual([EQUIP_HAND]);
  });

  it("未声明 zones:旧行为——手牌有匹配时只取手牌(不并入装备区)", () => {
    const view = buildView(makeStateWith([EQUIP_HAND]), 0);
    view.pending = nullifyPending();
    const actions = enumerateBotActions(view, 0, [jieweiTransformAction()]);
    expect(materialIdsOf(actions)).toEqual([EQUIP_HAND]);
  });

  it('未声明 zones:手牌无匹配时并入装备区(旧兜底行为)', () => {
    const view = buildView(makeStateWith(['normal']), 0);
    view.pending = nullifyPending();
    const actions = enumerateBotActions(view, 0, [jieweiTransformAction()]);
    expect(materialIdsOf(actions)).toEqual([EQUIP_ZONE]);
  });
});

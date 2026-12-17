// 技能实例「注册作用域自动记账」契约:onInit 内调用的注册类 API(action / hook / provider)
// 自动记入该实例的卸载清单,unloadSkillInstance 据此清理——包括为其他座次注册的条目
// (unregisterActionsForInstance 的 `skillId:ownerId:` 前缀扫描够不着的那类)。
// 另含全局 hook 的每局一次落点:不随任何座次技能实例的卸载/重建而消失或重复注册。
import { describe, it, expect } from 'vitest';
import '../../src/engine/atoms';
import type { GameState } from '../../src/engine/types';
import type { AtomHookEntry } from '../../src/engine/types/skill';
import {
  findActionEntry,
  getAfterHooks,
  registerAction,
  registerAfterHook,
} from '../../src/engine/core/skill';
import { applyAtom } from '../../src/engine/core/apply';
import { registerSlashQuotaProvider, slashQuotaMax } from '../../src/engine/rules/slash-quota';
import {
  instantiateSkill,
  setSkillModuleOverride,
  unloadSkillInstance,
} from '../../src/engine/skills/lifecycle';
import { registerSkillsFromState } from '../../src/engine/index';
import {
  fireTimeoutAndWait,
  makeCard,
  makePlayer,
  makeState,
  waitForStable,
} from '../engine-harness';

const CROSS_SEAT = '测试·跨座次注册';
const RERUN = '测试·重复实例化';

/** 不返回 unloader;注册全部落在其它座次名下。 */
setSkillModuleOverride(CROSS_SEAT, async () => ({
  createSkill: (id, ownerId) => ({ id, ownerId, name: id, description: '' }),
  onInit(skill, state) {
    registerAction(
      state,
      skill.id,
      1,
      'use',
      () => null,
      async () => {},
    );
    registerAfterHook(state, skill.id, 2, '摸牌', async () => {});
    registerSlashQuotaProvider(state, 1, () => 5);
  },
}));

/** 一个 hook 注册在自己座次,一个注册在座次 1 名下。 */
setSkillModuleOverride(RERUN, async () => ({
  createSkill: (id, ownerId) => ({ id, ownerId, name: id, description: '' }),
  onInit(skill, state) {
    registerAfterHook(state, skill.id, skill.ownerId, '摸牌', async () => {});
    registerAfterHook(state, skill.id, 1, '弃置', async () => {});
  },
}));

function threeSeatState(): GameState {
  return makeState({
    players: [
      makePlayer({ index: 0, name: 'P0' }),
      makePlayer({ index: 1, name: 'P1' }),
      makePlayer({ index: 2, name: 'P2' }),
    ],
    phase: '出牌',
  });
}

describe('技能实例注册作用域自动记账', () => {
  it('onInit 不返回 unloader 时,为其他座次注册的 action/hook/provider 随实例卸载全部清除', async () => {
    const state = threeSeatState();
    await instantiateSkill(state, CROSS_SEAT, 0);
    expect(findActionEntry(state, CROSS_SEAT, 1, 'use')).toBeDefined();
    expect(
      getAfterHooks(state, '摸牌').some((h) => h.skillId === CROSS_SEAT && h.ownerId === 2),
    ).toBe(true);
    expect(slashQuotaMax(state, 1)).toBe(5);

    unloadSkillInstance(state, CROSS_SEAT, 0);

    expect(findActionEntry(state, CROSS_SEAT, 1, 'use')).toBeUndefined();
    expect(getAfterHooks(state, '摸牌').some((h) => h.skillId === CROSS_SEAT)).toBe(false);
    expect(slashQuotaMax(state, 1)).toBe(1);
  });

  it('卡名同名技能实例卸载:自身注册清除,使用牌为该座次按卡名注册的 use action 仍在', async () => {
    const state = threeSeatState();
    await registerSkillsFromState(state);
    // 铁索连环 既是卡名(在 CardEffect 注册表)又是技能模块:use action 由 使用牌 按卡名注册,
    // recast action 由 铁索连环 自身注册。
    await instantiateSkill(state, '铁索连环', 0);
    expect(findActionEntry(state, '铁索连环', 0, 'recast')).toBeDefined();
    expect(findActionEntry(state, '铁索连环', 0, 'use')).toBeDefined();

    unloadSkillInstance(state, '铁索连环', 0);

    expect(findActionEntry(state, '铁索连环', 0, 'recast')).toBeUndefined();
    expect(findActionEntry(state, '铁索连环', 0, 'use')).toBeDefined();
  });

  it('重复 instantiateSkill(幂等重建)后同名 hook 不重复', async () => {
    const state = threeSeatState();
    await instantiateSkill(state, RERUN, 0);
    const own = () => getAfterHooks(state, '摸牌').filter((h) => h.skillId === RERUN).length;
    const other = () => getAfterHooks(state, '弃置').filter((h) => h.skillId === RERUN).length;
    expect(own()).toBe(1);
    expect(other()).toBe(1);

    await instantiateSkill(state, RERUN, 0);

    expect(own()).toBe(1);
    expect(other()).toBe(1);
  });

  it('全局 hook 不随座次 0 的「使用牌」实例卸载/重建而消失或重复,规则包初始化重入也不叠加', async () => {
    const judgeCard = makeCard('judge1', '杀', '♠', '7');
    const indulgence = makeCard('ind1', '乐不思蜀', '♠', '6', '锦囊牌', '延时锦囊');
    const state = makeState({
      players: [
        makePlayer({
          index: 0,
          name: 'P0',
          pendingTricks: [{ name: '乐不思蜀', source: 1, card: indulgence }],
        }),
        makePlayer({ index: 1, name: 'P1' }),
      ],
      cardMap: { [judgeCard.id]: judgeCard, [indulgence.id]: indulgence },
      deck: [judgeCard.id],
      phase: '判定',
    });
    await registerSkillsFromState(state);

    // 给延时锦囊的 判定阶段 after-hook 包一层调用计数(注册表条目可变,直接换 handler)。
    const delayedHooks = () =>
      getAfterHooks(state, '阶段开始').filter((h) => h.skillId === '延时锦囊');
    expect(delayedHooks()).toHaveLength(1);
    let fired = 0;
    const countHook = (h: AtomHookEntry) => {
      const original = h.handler;
      h.handler = async (ctx) => {
        fired++;
        await original(ctx);
      };
    };
    for (const h of delayedHooks()) countHook(h);

    unloadSkillInstance(state, '使用牌', 0);
    await instantiateSkill(state, '使用牌', 0);

    // 每个延时锦囊结算时开一个无懈可击广播窗口(无人持有无懈 → 逐个超时跳过)。
    const settling = applyAtom(state, { type: '阶段开始', player: 0, phase: '判定' });
    for (let i = 0; i < 8; i++) {
      await waitForStable(state);
      if (state.pendingSlots.size === 0) break;
      await fireTimeoutAndWait(state);
    }
    await settling;

    // 恰好触发一次,且该次结算确实把判定区的乐不思蜀处理掉了。
    expect(fired).toBe(1);
    expect(state.players[0].pendingTricks).toHaveLength(0);

    // bootstrap 与 registerSkillsFromState 对同一 state 各跑一次规则包 onInit:
    // 系统身份的全局 hook 不得叠加(叠加 = 双触发)。
    await registerSkillsFromState(state);
    expect(delayedHooks()).toHaveLength(1);
    expect(getAfterHooks(state, '扣减体力').filter((h) => h.skillId === '系统规则')).toHaveLength(
      1,
    );
  });
});

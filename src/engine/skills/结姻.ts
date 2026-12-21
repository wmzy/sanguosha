// 结姻(孙尚香·主动技):
//   出牌阶段限一次,你可以弃置两张手牌,令你与一名已受伤的男性角色各回复1点体力。
//
// 规则要点(描述备注 + FAQ):
//   - 限一次/回合:用 player.vars['结姻/usedThisTurn'] 标记,回合用量 atom 同步到 view。
//   - 只能弃手牌(描述明确"两张手牌");装备区牌不可。
//   - 目标必须是「已受伤的男性角色」:受伤(health<maxHealth)+ 男性(gender==='男')+ 存活。
//     孙尚香本人为女性,自身不可能成为合法目标(性别检查天然排除)。
//   - 双方各回 1 点:孙尚香本人与目标「各」回复1点体力;孙尚香若满血,回复体力 atom
//     会按 Math.min 限制不超上限,无需技能处理。"已受伤"仅约束男性目标,不约束孙尚香。
//   - 回复体力不能超过体力上限:回复体力 atom.apply 已 Math.min 限制,无需技能处理。
//
// 前端交互:select 2 张手牌 + 选 1 名已受伤男性目标 → distribute/allocate 提交 allocation。
//   兼容简单格式 cardIds + target(测试/headless 直发)。
import type { GameState, FrontendAPI, Json, Skill } from '../types';
import { applyAtom } from '../core/apply'
import { popFrame, pushFrame } from '../core/frame';
import { usedThisTurn, markOncePerTurn, activeUnlessUsedThisTurn } from '../rules/once-per-turn';
import { registerAction } from '../core/skill';
import { getGender } from '../data/character-meta';
import { engineCanPlayNowReason } from '../util/skillRuntime';
import type { SkillModule } from '../types';

export function createSkill(id: string, ownerId: number): Skill {
  return {
    id,
    ownerId,
    name: '结姻',
    description: '出牌阶段限一次,弃两张手牌,令你与一名已受伤的男性角色各回复1点体力',
  };
}

/** 结姻目标合法性(引擎 validate 与 mount targetFilter 同源):存活 + 已受伤 + 男性。 */
export function isJieyinTarget(
  p:
    | {
        alive?: boolean;
        health?: number;
        maxHealth?: number;
        character?: string;
      }
    | undefined,
): boolean {
  if (!p || p.alive === false) return false;
  if ((p.health ?? 0) >= (p.maxHealth ?? 0)) return false; // 已受伤 = health < maxHealth
  return getGender(p.character ?? '') === '男';
}

/** 从 params 规范化出 { cardIds, target }。
 *  支持三种格式:
 *   1. distribute/allocate: params.allocation = [{target, cardIds}]
 *   2. 简单: params.cardIds = [...] + params.target = idx
 *   3. 单卡兼容(不适用于结姻,需 2 张): params.cardId + params.target */
function resolveParams(
  params: Record<string, Json>,
): { cardIds: string[]; target: number } | null {
  const allocation = params.allocation as Array<{ target: number; cardIds: string[] }> | undefined;
  if (Array.isArray(allocation) && allocation.length > 0) {
    // 合并所有条目的牌(结姻只取 1 个目标,但允许分配 UI 产生单条目)
    const cardIds = allocation.flatMap((a) => a.cardIds);
    const target = allocation[0].target;
    return { cardIds, target };
  }
  const cardIds = params.cardIds as string[] | undefined;
  const target = params.target as number | undefined;
  if (Array.isArray(cardIds) && typeof target === 'number') {
    return { cardIds, target };
  }
  return null;
}

export function onInit(skill: Skill, state: GameState) {
  const ownerId = skill.ownerId;
  registerAction(
    state,
    skill.id,
    ownerId,
    'use',
    (state: GameState, params: Record<string, Json>) => {
      // 通用合法条件:自己回合 + 出牌阶段 + 无阻塞 pending
      const playError = engineCanPlayNowReason(state, ownerId);
      if (playError) return playError;
      const self = state.players[ownerId];
      // 限一次/回合
      if (usedThisTurn(state, ownerId, '结姻')) return '本回合已使用过结姻';
      // 手牌不少于 2
      if (self.hand.length < 2) return '手牌不足两张';

      const resolved = resolveParams(params);
      if (!resolved) return '需要选择两张手牌和一名目标';
      const { cardIds, target } = resolved;
      // 恰好 2 张
      if (cardIds.length !== 2) return '必须弃置两张手牌';
      // 都在手中且不重复
      const set = new Set(cardIds);
      if (set.size !== 2) return '不能弃置相同的牌';
      if (!cardIds.every((id) => self.hand.includes(id))) return '牌不在手牌中';
      // 目标合法
      if (!isJieyinTarget(state.players[target])) return '目标必须是已受伤的男性角色';
      return null;
    },
    async (state: GameState, params: Record<string, Json>) => {
      const resolved = resolveParams(params);
      if (!resolved) return; // validate 已保证非空,防御
      const { cardIds, target } = resolved;
      // 限一次标记:同步设 vars + 回合用量 atom 投影 view(防 dispatch 重入)
      await markOncePerTurn(state, ownerId, '结姻');
      await pushFrame(state, '结姻', ownerId, { cardIds, target });
      // 1. 弃置两张手牌
      await applyAtom(state, { type: '弃置', player: ownerId, cardIds, voluntary: true });
      // 2. 令「你与目标」各回复 1 点体力(描述:你 与 一名已受伤男性角色 各 回复1点)
      //    先孙尚香后目标;回复体力 atom 限制不超过上限,满血则无效。
      await applyAtom(state, { type: '回复体力', target: ownerId, amount: 1, source: ownerId });
      await applyAtom(state, { type: '回复体力', target, amount: 1, source: ownerId });
      await popFrame(state);
    },
  );
}

export function onMount(skill: Skill, api: FrontendAPI) {
  api.defineAction('use', {
    label: '结姻',
    style: 'primary',
    prompt: {
      type: 'distribute',
      mode: 'allocate',
      title: '结姻：弃两张手牌,令你与一名已受伤的男性角色各回复1点体力',
      source: 'hand',
      minTotal: 2,
      maxTotal: 2,
      minPerTarget: 2,
      maxPerTarget: 2,
      allowSelf: false,
      targetFilter: (view, target) => isJieyinTarget(view.players[target]),
    },
    activeWhen: (ctx) => {
      if (!activeUnlessUsedThisTurn('结姻')(ctx)) return false;
      const me = ctx.view.players[ctx.perspectiveIdx];
      if (!me) return false;
      // 手牌不足两张时引擎 validate 必拒「手牌不足两张」→ 不激活
      return (me.hand?.length ?? me.handCount ?? 0) >= 2;
    },
  });
}

export default { createSkill, onInit, onMount } satisfies SkillModule;

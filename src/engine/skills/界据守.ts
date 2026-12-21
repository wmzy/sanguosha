// src/engine/skills/界据守.ts
// 界据守(界曹仁·主动技):结束阶段,你可以翻面并摸四张牌,然后弃置一张手牌
//   (若弃置的是装备牌则改为使用之)。
//
// 与标版据守的区别:
//   - 标版:不添加 '据守/翻面' 标签(OL 加强版不跳过整回合)。
//   - 界版:翻面并跳过下一回合;询问/条件/效果体/弃牌步骤/respond 注册复用标版据守
//     导出的 registerJushouFamily,仅注入 skipTag/flipOnUse 与 requestType/标题差异。
//
// 实现(基于标版据守):
//   - 结束阶段入口:阶段开始(回合结束) before-hook(标/界共享)——旧的主动 use 动作
//     在真实回合链里不可达,已移除。条件满足(自己回合/存活/未翻面/本回合未用)时
//     askConfirm 询问;确认 → 加翻面标签 + 摸 4 张 → 选一张手牌弃置/装备 → 标记已用。
//   - 翻面标签触发下一回合跳过(机制与悲歌/放逐一致,before-hook 消费标签 + cancel 阶段)。
//   - 内部标签/每回合限一次 vars 键沿用 '据守/翻面'、'据守/usedThisTurn';
//     弃牌询问 requestType 为 '界据守/弃牌',confirm 询问 requestType 为 '界据守/confirm'。
import type { FrontendAPI, GameState, Skill, SkillModule } from '../types';
import { registerFlipSkipTurnHooks } from '../flows/face-down';
import { defineConfirmAction } from '../util/skillRuntime';
import { registerJushouFamily } from './据守';
import { JIEJUSHOU_DISCARDED_KEY, JUSHOU_FLIPPED_KEY } from '../rules/vars-keys';

const SKIP_TAG = JUSHOU_FLIPPED_KEY;
const CONFIRM_RT = '界据守/confirm';
const CONFIRM_TITLE = '是否发动据守?(翻面摸四张,然后弃置一张手牌)';
const DISCARD_RT = JIEJUSHOU_DISCARDED_KEY;
const DISCARD_PROMPT_TITLE = '界据守:选择一张手牌弃置(装备牌将改为使用)';

export function createSkill(id: string, ownerId: number): Skill {
  return {
    id,
    ownerId,
    name: '界据守',
    description: '结束阶段:翻面并摸四张牌,然后弃置一张手牌(装备牌改为使用之)',
  };
}

export function onInit(skill: Skill, state: GameState) {
  const ownerId = skill.ownerId;

  // ── 结束阶段入口 + confirm/弃牌 respond(标/界共享注册)──
  registerJushouFamily(state, skill.id, ownerId, {
    skillId: skill.id,
    confirmRt: CONFIRM_RT,
    confirmTitle: CONFIRM_TITLE,
    discardRt: DISCARD_RT,
    discardPromptTitle: DISCARD_PROMPT_TITLE,
    skipTag: SKIP_TAG,
    flipOnUse: true,
  });

  // ── 下一回合跳过:共用 face-down 通用版 hook 对(准备阶段消费翻面标签 + skipAll,
  //    阶段结束(准备) before-hook 主动推进回合) ────────────────
  registerFlipSkipTurnHooks(state, skill.id, ownerId, '据守');
}

export function onMount(_skill: Skill, api: FrontendAPI) {
  defineConfirmAction(api, 'respond', {
    label: '界据守',
    title: CONFIRM_TITLE,
  });
}

export default { createSkill, onInit, onMount } satisfies SkillModule;

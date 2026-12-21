// src/engine/skills/急救.ts
// 急救(华佗·群雄):
//   在你的回合外,你可以将一张红色牌当【桃】使用。
//
// 模型:直接 respond action(对标 酒.respond "濒死时当桃用")。
//   回合外【桃】的唯一用途是濒死求桃救援——故急救只需一个 respond action:
//   当存在针对自己的 桃/求桃 pending 时,弃一张红色牌,触发救援(求桃/已救)。
//   runDyingFlow 见此标志后对濒死角色 回复体力 +1。
//
// 设计说明:
//   - 严格"回合外":currentPlayerIndex !== ownerId(自己回合内应用真桃,而非急救)。
//   - 仅红色手牌(♥♦)。官方描述为"一张红色牌",但官方规则 FAQ 明确为"红色手牌";
//     装备区红色牌需额外卸载装备流程,超出当前范围,此处不实现。
//   - 与 酒.respond 同构:移动牌 手牌→弃牌堆 + 设 localVars['求桃/已救']。
import type { FrontendAPI, GameState, Json, Skill, SkillModule } from '../types';
import { applyAtom } from '../core/apply';
import { registerAction, declareAlternativeResponse } from '../core/skill';
import { requireRequestType } from '../util/skillRuntime';
import { QIUTAO_SAVED_KEY } from '../rules/vars-keys';

/** 是否轮到回合外(急救唯一发动时机;引擎 validate 与 onMount activeWhen 共用同一判据)。 */
function isOutsideOwnTurn(currentPlayerIndex: number, ownerId: number): boolean {
  return currentPlayerIndex !== ownerId;
}

export function createSkill(id: string, ownerId: number): Skill {
  return {
    id,
    ownerId,
    name: '急救',
    description: '在你的回合外,你可以将一张红色牌当【桃】使用。',
  };
}

export function onInit(skill: Skill, state: GameState) {
  const ownerId = skill.ownerId;

  // 声明替代回应能力:急救可在桃/求桃时用红色牌当桃(非字面牌),
  // preResolve 须走 normal 询问——否则持红牌但无字面桃时会走 silent/skip 被剥夺技能。
  declareAlternativeResponse(state, ownerId, '请求回应', '桃/求桃');

  // respond:濒死求桃时,将一张红色手牌当桃救援
  registerAction(
    state,
    skill.id,
    ownerId,
    'respond',
    (state: GameState, params: Record<string, Json>) => {
      // 回合外:自己回合内不得用急救(应用真桃)
      if (!isOutsideOwnTurn(state.currentPlayerIndex, ownerId)) return '急救只能在回合外使用';
      // 必须是针对自己的 桃/求桃 pending(ownerCheck 校验 atom.target 指向本座次)
      const check = requireRequestType(state, ownerId, ['桃/求桃'], {
        ownerCheck: ownerId,
        wrongTypeError: '当前不是求桃',
        mismatchError: '当前不是求桃',
      });
      if (check.error) return check.error;
      // 牌校验:必须是手中的红色牌
      const cardId = params.cardId as string | undefined;
      if (!cardId) return 'cardId required';
      const self = state.players[ownerId];
      if (!self.hand.includes(cardId)) return '牌不在手牌中';
      const card = state.cardMap[cardId];
      if (!card) return '牌不存在';
      if (card.color !== '红') return '只能使用红色牌';
      return null;
    },
    async (state: GameState, params: Record<string, Json>) => {
      const cardId = params.cardId as string;
      // 红色手牌进弃牌堆(与 桃.respond / 酒.respond 同构:直接 手牌→弃牌堆)
      await applyAtom(state, {
        type: '移动牌',
        cardId,
        from: { zone: '手牌', player: ownerId },
        to: { zone: '弃牌堆' },
      });
      // 标记已救援,runDyingFlow 据此对濒死角色回复 1 体力
      state.localVars[QIUTAO_SAVED_KEY] = true;
    },
  );
}

export function onMount(_skill: Skill, api: FrontendAPI) {
  api.defineAction('respond', {
    label: '急救',
    style: 'primary',
    respondFor: '桃/求桃',
    prompt: {
      type: 'useCard',
      title: '急救：将一张红色牌当桃使用',
      cardFilter: { filter: (c) => c.color === '红', min: 1, max: 1 },
    },
    // 发动时机声明(与 validate 同判据:回合外才可发动;自己回合内求桃窗口不得枚举)
    activeWhen: (ctx) => isOutsideOwnTurn(ctx.view.currentPlayerIndex, ctx.perspectiveIdx),
  });
}

export default { createSkill, onInit, onMount } satisfies SkillModule;

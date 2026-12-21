// 桃 CardEffect — 基本牌·桃的使用结算。
//
// resolve: 回复目标 1 点体力。
// target.kind='wounded': 出牌阶段只能对自己(且已受伤)使用;对他人用桃只走濒死求桃
// 的 respond 路径(见下方 respond.validate / playRescueCard)。

import type { Card } from '../../types';
import { applyAtom } from '../../core/apply';
import { defaultPlayActive } from '../../rules/action-active';
import { firstTarget, requireHandCard, requireRequestType } from '../../util/skillRuntime';
import type { CardEffect, GameState, ResolveCtx } from '../../types';
import { QIUTAO_SAVED_KEY } from '../../rules/vars-keys';

/** 桃的牌特有校验：出牌阶段只能对自己使用(且自己须已受伤);
 *  对他人使用桃仅限濒死求桃的 respond 路径(不受此校验约束)。 */
function canUsePeach(
  state: import('../../types').GameState,
  ownerId: number,
  params: Record<string, import('../../types').Json>,
): string | null {
  const target = firstTarget(params) ?? ownerId;
  if (target !== ownerId) return '出牌阶段只能对自己使用桃';
  const self = state.players[ownerId];
  return self?.alive === true && self.health < self.maxHealth
    ? null
    : '桃只能对受伤角色使用';
}

/** 桃的结算：回复目标 1 点体力 */
async function resolvePeach(ctx: ResolveCtx): Promise<void> {
  const { state, source, target } = ctx;
  await applyAtom(state, { type: '回复体力', target, amount: 1, source });
}

/** 濒死救援尾段：把救援牌（桃/酒）从手牌移入弃牌堆并置 localVars['求桃/已救']=true，
 *  runDyingFlow 据此判断是否有人救援。桃/酒 的 respond.execute 共用。 */
export async function playRescueCard(
  state: GameState,
  ownerId: number,
  cardId: string,
): Promise<void> {
  await applyAtom(state, {
    type: '移动牌',
    cardId,
    from: { zone: '手牌', player: ownerId },
    to: { zone: '弃牌堆' },
  });
  state.localVars[QIUTAO_SAVED_KEY] = true;
}

/** 桃使用阶段激活条件：默认出牌条件 + 自己已受伤（满血不可出桃）。 */
function peachActiveWhen(ctx: import('../../types').ActionContext): boolean {
  if (!defaultPlayActive(ctx)) return false;
  const p = ctx.view.players[ctx.perspectiveIdx];
  return p ? p.health < p.maxHealth : false;
}

export const peachEffect: CardEffect = {
  timing: '出牌阶段',
  target: { kind: 'wounded', min: 0, max: 1 },
  canUse: canUsePeach,
  resolve: resolvePeach,
  // respond:濒死求桃时出桃救援——移动牌到弃牌堆并置 localVars['求桃/已救']=true,
  // runDyingFlow 据此判断是否有人救援。
  respond: {
    validate: (state, ownerId, params) => {
      // pending 必须是 请求回应 且 requestType='求桃'(ownerCheck:只问本人)
      const check = requireRequestType(state, ownerId, ['桃/求桃'], {
        wrongTypeError: '当前不是求桃',
        mismatchError: '当前不是求桃',
        ownerCheck: ownerId,
      });
      if (check.error) return check.error;
      const cardId = params.cardId as string | undefined;
      if (cardId) {
        const handCheck = requireHandCard(state, ownerId, cardId, '桃');
        if (handCheck) return handCheck;
      }
      return null;
    },
    execute: async (state, ownerId, params) => {
      const cardId = params.cardId as string | undefined;
      if (!cardId) return;
      await playRescueCard(state, ownerId, cardId);
    },
  },
  prompt: {
    type: 'useCardAndTarget',
    title: '出桃',
    cardFilter: { filter: (c: Card) => c.name === '桃', min: 1, max: 1 },
    targetFilter: {
      min: 0,
      max: 1,
      // 出牌阶段只能对自己使用桃:仅自己已受伤时可选(与 canUsePeach 同源)
      allowSelf: true,
      filter: (view, target) => {
        if (target !== view.currentPlayerIndex) return false;
        const p = view.players[target];
        return p?.alive === true && p.health < p.maxHealth;
      },
    },
    // 出牌阶段默认自疗：前端无需手动选目标，自动以自己为目标提交。
    // 后端 canUsePeach 仍校验目标受伤；满血时 activeWhen 阻止出牌。
    selfTarget: true,
  },
  respondPrompt: {
    type: 'useCard',
    title: '打出桃',
    cardFilter: { filter: (c: Card) => c.name === '桃', min: 1, max: 1 },
  },
  label: '桃',
  style: 'primary',
  activeWhen: peachActiveWhen,
};


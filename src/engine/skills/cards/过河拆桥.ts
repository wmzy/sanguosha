// 过河拆桥 CardEffect — 普通锦囊·过河拆桥的使用结算。
//
// resolve: 询问无懈可击 →（若未被抵消）弹选牌面板弃置目标一张牌。
// target.kind='other': 任意其他角色（无距离限制）。
// respond/resolve 走 cards/_pickPanel 共享实现（顺手牵羊同构，obtain/discard 差异注入）。

import type { Card } from '../../types';
import { createPickPanelResolve, createPickPanelRespond } from './_pickPanel';
import { hasObtainableCards } from '../../util/player-query';
import type { CardEffect } from '../../types';

const PICK_REQUEST_TYPE = '过河拆桥_选牌';

/** 过河拆桥牌特有校验：目标有牌、非自己 */
function canUseDismantle(
  state: import('../../types').GameState,
  ownerId: number,
  params: Record<string, import('../../types').Json>,
): string | null {
  const targets = params.targets as number[] | undefined;
  if (!Array.isArray(targets) || targets.length === 0) return '目标不合法';
  for (const t of targets) {
    if (t === ownerId) return '不能对自己使用';
    if (!state.players[t]?.alive) return '目标已死亡';
    const p = state.players[t];
    // 仅检查目标是否有牌(手牌/装备/判定区);装备保护由界奇才 before-hook 在选牌面板拦截
    if (!hasObtainableCards(p)) return '目标无可弃置的牌';
  }
  return null;
}

export const dismantleEffect: CardEffect = {
  timing: '出牌阶段',
  target: { kind: 'other', min: 1, max: 1 },
  canUse: canUseDismantle,
  resolve: createPickPanelResolve({
    mode: 'discard',
    requestType: PICK_REQUEST_TYPE,
    title: '选择弃置的目标牌',
  }),
  // 选牌 respond：使用者从目标区域选一张牌（requestType='过河拆桥_选牌'）。
  // 原逻辑来自 src/engine/skills/过河拆桥.ts 的 respond registerAction。
  // 装备候选校验开启:界奇才 before-hook 已从面板过滤受保护装备(防具/宝物),
  // respond 层防绕过(见 cards/_pickPanel 文件头)。
  respond: createPickPanelRespond({
    requestType: PICK_REQUEST_TYPE,
    validateEquipmentInPanel: true,
  }),
  prompt: {
    type: 'useCardAndTarget',
    title: '过河拆桥',
    cardFilter: { filter: (c: Card) => c.name === '过河拆桥', min: 1, max: 1 },
    // 与 canUseDismantle 同源:目标须有可弃置的牌(否则枚举出必拒目标)。
    targetFilter: {
      min: 1,
      max: 1,
      filter: (view, t) =>
        t !== view.currentPlayerIndex &&
        view.players[t]?.alive !== false &&
        hasObtainableCards(view.players[t]),
    },
  },
  label: '过河拆桥',
  style: 'primary',
};

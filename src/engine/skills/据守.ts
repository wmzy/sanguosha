// src/engine/skills/据守.ts
// 据守(曹仁·主动技):结束阶段,你可以翻面并摸四张牌,
//   然后弃置一张手牌(若为装备牌则改为使用之)。
//
// 对齐官方 hero/29 现行描述(OL 加强版)。
//
// 实现差异说明:
//   - 旧版(本文件历史实现):翻面摸 3 + 跳过整回合。
//   - 新版(本实现,对齐 OL 加强版):摸 4 + 弃 1 手牌(装备牌则使用之)。
//     "翻面"在 OL 加强版中不实际产生跳过整回合的效果——为保持与本引擎
//     "翻面=跳过下一回合"语义解耦,本实现不添加 '据守/翻面' 标签,
//     故不会触发 skipAll/skipTurn 行为(对齐 OL 加强版"不跳过整回合"规则)。
//
// 实现:
//   - 结束阶段入口:阶段开始(回合结束) before-hook(同克己/闭月)。
//     弃牌/结束阶段没有可提交动作的窗口,旧的主动 use 动作在真实回合链里不可达,已移除。
//     条件满足(自己回合 / 存活 / 未翻面[界] / 本回合未用)时 askConfirm 询问是否发动
//     (文案沿用原主动按钮 title);确认 → 摸 4 张 → 选一张手牌弃置/装备 → 标记已用。
//   - 弃置/装备交互:效果内嵌 请求回应(requestType 标 '据守/弃牌' /
//     界 '界据守/弃牌'),玩家选一张手牌 → 若为装备牌则装备(含旧装备替换),否则弃置。
//     等待型 atom 的结果读返回值 result(不经 localVars 中继)。
//   - 无手牌时跳过弃置/装备步骤(规则要求弃一张手牌,无手牌则免)。
//
// 本文件同时导出据守族共享核心(validateJushouUse/jushouDiscardOrEquip/
// registerJushouFamily):标/界的发动条件、效果体、弃牌步骤、confirm+弃牌 respond
// 注册逐字相同,仅询问 requestType/标题与翻面差异不同;界据守.ts 消费这些导出,
// 只写"翻面 + 跳过下一回合"差异段。
//
// 注:界曹仁的界据守(独立文件)仍保留"翻面+跳过下一回合"机制,与本标版规则不同。
import type { FrontendAPI, GameState, Skill } from '../types';
import type { SkillModule } from '../types';
import { applyAtom } from '../core/apply';
import { popFrame, pushFrame } from '../core/frame';
import { usedThisTurn, markOncePerTurn } from '../rules/once-per-turn';
import { registerAction } from '../core/skill';
import { equipReplacingOld } from './_equipReplace';
import { flipFaceDown } from '../flows/face-down';
import {
  askConfirm,
  defineConfirmAction,
  firstCardIdOf,
  registerPhaseStartHook,
  requireRequestType,
} from '../util/skillRuntime';
import { optional, pArray, pBoolean, pObject, pString } from '../util/paramSchema';
import { slotOf } from '../util/equip-slot';
import { TIMEOUT_SEC } from '../util/timeouts';

const CONFIRM_RT = '据守/confirm';
const CONFIRM_TITLE = '是否发动据守?(翻面摸四张,然后弃置一张手牌)';
const DISCARD_RT = '据守/弃牌';
const DISCARD_PROMPT_TITLE = '据守:选择一张手牌弃置(装备牌将改为使用)';

/** 据守族差异参数(标/界共享实现,差异全部显式注入)。 */
export interface JushouFamilyOptions {
  /** 结算帧/skillId(标 '据守' / 界 '界据守') */
  skillId: string;
  /** confirm 询问 requestType('据守/confirm' / '界据守/confirm') */
  confirmRt: string;
  /** confirm 询问标题(沿用原主动按钮 title 文案) */
  confirmTitle: string;
  /** 摸牌后强制弃一张手牌的询问 requestType('据守/弃牌' / '界据守/弃牌') */
  discardRt: string;
  /** 摸牌后强制弃一张手牌的询问标题 */
  discardPromptTitle: string;
  /** 界版:已持有该翻面标签(已翻面)时不再询问 */
  skipTag?: string;
  /** 界版:发动时先翻面(加 '据守/翻面' 标签,由 face-down 通用 hook 跳过下一回合) */
  flipOnUse?: boolean;
}

const JUSHOU_OPTIONS: JushouFamilyOptions = {
  skillId: '据守',
  confirmRt: CONFIRM_RT,
  confirmTitle: CONFIRM_TITLE,
  discardRt: DISCARD_RT,
  discardPromptTitle: DISCARD_PROMPT_TITLE,
};

/** respond 参数形状:confirm({choice}/{confirmed})与弃牌选牌({cardId}/{cardIds})两形态并集。 */
const JUSHOU_RESPOND_PARAMS = pObject({
  choice: optional(pBoolean),
  confirmed: optional(pBoolean),
  cardId: optional(pString()),
  cardIds: optional(pArray(pString())),
});

export function createSkill(id: string, ownerId: number): Skill {
  return {
    id,
    ownerId,
    name: '据守',
    description: '结束阶段:翻面并摸四张牌,然后弃置一张手牌(装备牌改为使用之)',
  };
}

/**
 * 据守族发动条件判定(标/界共用,错误文案/vars 键逐字相同):
 * 时机的"结束阶段"由 阶段开始(回合结束) before-hook 保证(不再读 state.phase——
 * before-hook 里 apply 尚未把 state.phase 置为 '回合结束',仍停在上一阶段);
 * 条件:自己回合、存活、本回合未用过;opts.skipTag 传入时(界版)额外要求未持有该翻面标签。
 */
export function validateJushouUse(
  state: GameState,
  ownerId: number,
  opts: { skipTag?: string } = {},
): string | null {
  const myTurn = state.currentPlayerIndex === ownerId;
  const self = state.players[ownerId];
  const selfAlive = self?.alive === true;
  // 已经翻面/已用过 → 不能再次发动(界版传入 skipTag 时生效)
  const notSkipped = opts.skipTag === undefined || !self.tags.includes(opts.skipTag);
  const notUsed = !usedThisTurn(state, ownerId, '据守');
  const ok = myTurn && selfAlive && notSkipped && notUsed;
  return ok ? null : '现在不能发动据守';
}

/**
 * 据守族共用:摸牌后的强制"弃置一张手牌(装备牌改为使用之)"步骤。
 * 超时/非法提交兜底自动弃手牌首张;装备牌走完整替换装备流程
 * (移除旧技能→卸下→弃旧→装备→添加新技能)。无手牌时跳过(无牌则免)。
 * 标/界仅 询问 requestType 与弹窗标题前缀不同;选择读等待型 atom 的 result。
 */
export async function jushouDiscardOrEquip(
  state: GameState,
  ownerId: number,
  discardRt: string,
  promptTitle: string,
): Promise<void> {
  const self = state.players[ownerId];
  if (self.hand.length > 0) {
    const applied = await applyAtom(state, {
      type: '请求回应',
      requestType: discardRt,
      target: ownerId,
      prompt: {
        type: 'useCard',
        title: promptTitle,
        cardFilter: { filter: () => true, min: 1, max: 1 },
      },
      // 强制弃牌(摸四的代价,不可放弃):超时由下方兜底自动弃首张
      mandatory: true,
      timeout: TIMEOUT_SEC.selectCardOrTarget,
    });
    // 等待型 atom 的结果读返回值 result(dispatch 在 respond 成功后写入),不经 localVars 中继
    let chosenId = firstCardIdOf(applied?.result);
    // 强制弃牌兜底:超时/空响应/非法(非自己手牌)→ 自动弃手牌首张(不放弃弃牌义务)
    if (!chosenId || !self.hand.includes(chosenId)) {
      chosenId = self.hand[0];
    }
    if (chosenId && self.hand.includes(chosenId)) {
      const card = state.cardMap[chosenId];
      const slot = slotOf(card);
      if (card?.type === '装备牌' && slot) {
        // 装备牌:使用之(替换旧装备,逻辑同 装备通用)
        await equipReplacingOld(state, ownerId, slot, chosenId);
      } else {
        // 非装备牌:弃置
        await applyAtom(state, { type: '弃置', player: ownerId, cardIds: [chosenId], voluntary: true });
      }
    }
  }
}

/**
 * 据守族共用效果体(确认发动后调用;标/界仅 flipOnUse 与 requestType/标题不同):
 * 限一次标记 → 结算帧 → (界:翻面) → 摸 4 张 → 强制弃/装备一张手牌 → 关闭帧。
 */
async function executeJushouEffect(
  state: GameState,
  ownerId: number,
  opts: JushouFamilyOptions,
): Promise<void> {
  // 限一次标记:同步设 vars + 回合用量 atom 投影 view(防重入)
  await markOncePerTurn(state, ownerId, '据守');
  await pushFrame(state, opts.skillId, ownerId, {});
  try {
    if (opts.flipOnUse) {
      // 翻面:加标签(下一回合开始时被消费)
      await flipFaceDown(state, ownerId, '据守');
    }
    // 摸四张牌(OL 加强版),然后弃置一张手牌(若为装备牌则改为使用之)
    await applyAtom(state, { type: '摸牌', player: ownerId, count: 4 });
    await jushouDiscardOrEquip(state, ownerId, opts.discardRt, opts.discardPromptTitle);
  } finally {
    await popFrame(state);
  }
}

/**
 * 注册据守族全部引擎钩子(标/界共享):
 *   1) respond:confirm(是否发动)与弃牌选牌共用同一注册键(skillId, ownerId, 'respond')
 *      ——registerAction 单键覆盖,故合并为一个 action(同 _guanxing 的 confirm+arrange
 *      形态);execute 为空操作,回应参数由 dispatch 写入等待型 atom 的 result。
 *   2) 阶段开始(回合结束) before-hook:条件满足时 askConfirm 询问;确认 → 执行效果体。
 */
export function registerJushouFamily(
  state: GameState,
  skillId: string,
  ownerId: number,
  opts: JushouFamilyOptions,
): void {
  registerAction(
    state,
    skillId,
    ownerId,
    'respond',
    (s, _params) =>
      requireRequestType(s, ownerId, [opts.confirmRt, opts.discardRt], {
        wrongTypeError: '当前不是选牌窗口',
        mismatchError: `当前不是${skillId}询问`,
      }).error,
    async () => {},
    undefined,
    JUSHOU_RESPOND_PARAMS,
  );

  registerPhaseStartHook(state, skillId, ownerId, '回合结束', async (ctx) => {
    const guardOpts = opts.skipTag !== undefined ? { skipTag: opts.skipTag } : {};
    if (validateJushouUse(ctx.state, ownerId, guardOpts) !== null) return;

    // 询问是否发动据守(选不发动 / 超时 defaultChoice=false → 无效果,回合照常收尾)
    const confirmed = await askConfirm(ctx.state, opts.confirmRt, ownerId, {
      title: opts.confirmTitle,
      defaultChoice: false,
      timeout: TIMEOUT_SEC.skillDecision,
    });
    if (!confirmed) return;

    await executeJushouEffect(ctx.state, ownerId, opts);
  });
}

export function onInit(skill: Skill, state: GameState) {
  registerJushouFamily(state, skill.id, skill.ownerId, JUSHOU_OPTIONS);
}

export function onMount(_skill: Skill, api: FrontendAPI) {
  defineConfirmAction(api, 'respond', {
    label: '据守',
    title: CONFIRM_TITLE,
  });
}

export default { createSkill, onInit, onMount } satisfies SkillModule;

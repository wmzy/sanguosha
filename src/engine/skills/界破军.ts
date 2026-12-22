// 界破军(界徐盛·被动技,OL 界限突破官方逐字):
//   当你使用【杀】指定目标后,你可以将其至多X张牌移出游戏直到回合结束(X为其体力值)。
//   你使用的【杀】对手牌区与装备区内牌数皆不大于你的角色造成的伤害+1。
//
// 与标 破军 的区别:
//   - 标版:当你于出牌阶段使用【杀】指定目标后,你可以将其至多X张牌移出游戏直到回合结束。
//   - 界版:① 触发阶段不限出牌阶段(描述删去"于出牌阶段",意为只要"使用杀"即可触发,
//     实际仍受杀的使用时机约束——只能在出牌阶段主动出杀);② 新增"增伤效果":对手牌数与
//     装备数皆≤自己的角色,杀的伤害+1。
//
// 实现(模式 A 触发型 + before-hook 增伤):
//   ① 主效果(指定目标 after-hook):
//      - 触发条件:atom.source === ownerId(徐盛使用的杀)+ cardId 对应的牌名为'杀'(转化杀的
//        影子卡 name 也是'杀')。
//      - 询问发动;确认后两步选牌:先 chooseOption 选移出张数(1~X,X = target 当前体力值),
//        再逐张 pickTargetCard 盲选(手牌只给张数/按 handIndex 取,装备明牌给 cardId)。
//        不向使用者下发目标手牌 cardId(避免泄漏暗牌身份)。
//      - 通过 移出至暂存区 atom 把这些牌暂存到 target.vars['界破军/移出']。
//   ② 增伤效果(造成伤害 before-hook):
//      - 触发条件:atom.source === ownerId + cardId 对应的牌名为'杀'(同一张杀的伤害)。
//      - 校验:target.hand.length ≤ self.hand.length 且 target 装备数 ≤ self 装备数。
//      - 命中:return { kind:'modify', atom: {...atom, amount: atom.amount+1} }。
//   ③ 回合结束 after-hook:遍历所有玩家,对 vars['界破军/移出'] 非空者调用 归还暂存牌 atom。
//
// 限制与边界:
//   - X = target.health(若 target health 为 0 或负,跳过;濒死目标不触发破军)
//   - target 须在 指定目标 时仍存活(杀结算时可能因前一目标死亡而中断,但 指定目标 是先逐个声明)
//   - 移出 0 张等价于不发动(confirm 询问的"不发动"分支)
//   - 增伤效果在造成伤害前即时校验,反映移出后的牌区状态(如目标已被破军搬空,更易触发+1)
//   - 归还时机:移出所在回合的回合结束(破军规则"直到回合结束")。
//     破军可能在他人回合触发(借刀杀人/乱武 逼徐盛出杀,source 仍为徐盛),
//     故按 EXILE_TURN_KEY 记录的移出回合精确归还,而非固定徐盛回合结束。
//   - 归还目标已死亡:牌进弃牌堆(由 归还暂存牌 atom 处理)
//
// 跨 atom 通信:
//   - target.vars['界破军/移出']:被破军移出的牌列表(per-target),由 移出至暂存区 写、归还暂存牌 读
//   - 三次询问(confirm / chooseOption 张数 / pickTargetCard 逐张)的结果全部经等待型 atom
//     返回值 result 传递;respond validate 按 pending prompt 形状(选项/剩余装备/手牌数)校验
//
// 命名:文件名/loader key/character skill name 均为 '界破军'(避开标破军冲突,标破军尚未实现);
//   内部 Skill.name = '破军'(OL 官方技能名,玩家可见)。
import type {
  FrontendAPI,
  GameState,
  HookResult,
  Json,
  Skill,
} from '../types';
import { getHealthValue } from '../types';
import { applyAtom } from '../core/apply'
import { pushFrame, popFrame } from '../core/frame';
import { registerAfterHook, registerBeforeHook } from '../core/skill';
import type { SkillModule } from '../types';
import {
  askActivationConfirm,
  registerSkillRespond,
  type MatchedRequestTypeCheck,
  createSkillFactory,
  defineConfirmAction,
  optionOf,
} from '../util/skillRuntime';
import { totalCardCount, isSlashCardById, equipmentCardIds } from '../util/player-query';
import { JIEPOJUN_REMOVED_KEY } from '../rules/vars-keys';
import { TIMEOUT_SEC } from '../util/timeouts';
import { askPickTargetCardMany } from '../flows/pick-card-panel';

const SKILL_ID = '界破军';
const DISPLAY_NAME = '破军';
/** target.vars 键:被破军移出的牌列表(per-target) */
const EXILE_VARS_KEY = JIEPOJUN_REMOVED_KEY;
/** target.vars 键:移出发生时所在的回合主(player 座次)。
 *  破军规则"直到回合结束"指移出所在回合结束;移出可能发生在他人回合
 *  (借刀杀人/乱武 逼徐盛出杀,source 仍为徐盛),故须按移出回合归还,
 *  而非固定在徐盛回合结束。 */
const EXILE_TURN_KEY = '界破军/移出回合';

/** 询问 requestTypes */
const RT_ASK_USE = `${SKILL_ID}/askUse`; // 发动?
const RT_ASK_COUNT = `${SKILL_ID}/askCount`; // 选移出张数(1~X)
const RT_ASK_CARDS = `${SKILL_ID}/askCards`; // 逐张盲选(手牌 handIndex / 装备 cardId)

export const createSkill = createSkillFactory({
  name: DISPLAY_NAME,
  description:
    '当你使用【杀】指定目标后,你可以将其至多X张牌移出游戏直到回合结束(X为其体力值)。你使用的【杀】对手牌区与装备区内牌数皆不大于你的角色造成的伤害+1',
});

export function onInit(skill: Skill, state: GameState) {
  const ownerId = skill.ownerId;

  // ── respond:统一处理三种询问(发动 / 选张数 / 逐张选牌) ──
  registerSkillRespond(state, skill, {
    requestTypes: [RT_ASK_USE, RT_ASK_COUNT, RT_ASK_CARDS],
    checkOptions: {
      mismatchError: '当前不是界破军回应',
    },
    validate: (
      st: GameState,
      params: Record<string, Json>,
      check: MatchedRequestTypeCheck,
    ): string | null => {
      const rt = check.requestType;

      if (rt === RT_ASK_USE) {
        // choice=true/false
        return null;
      }
      const slot = st.pendingSlots.get(ownerId);
      const prompt = (
        slot?.atom as
          | {
              prompt?: {
                type?: string;
                options?: Array<{ value: string }>;
                equipment?: Array<{ cardId: string }>;
                handCount?: number;
              };
            }
          | undefined
      )?.prompt;

      if (rt === RT_ASK_COUNT) {
        if (prompt?.type !== 'chooseOption') return '询问上下文异常';
        const option = params.option;
        if (typeof option !== 'string') return '需要选择移出张数';
        if (!(prompt.options ?? []).some((o) => o.value === option)) return '移出张数超出范围';
        return null;
      }
      // RT_ASK_CARDS:单张选择——装备 {zone:'equipment',cardId} / 手牌盲选 {zone:'hand',handIndex}
      if (prompt?.type !== 'pickTargetCard') return '询问上下文异常';
      if (params.zone === 'equipment') {
        if (typeof params.cardId !== 'string') return '需要选择一张装备牌';
        if (!(prompt.equipment ?? []).some((e) => e.cardId === params.cardId)) {
          return '牌不在目标装备区';
        }
        return null;
      }
      if (params.zone === 'hand') {
        const handIndex = params.handIndex;
        if (typeof handIndex !== 'number' || !Number.isInteger(handIndex) || handIndex < 0) {
          return '手牌位置不合法';
        }
        if (handIndex >= (prompt.handCount ?? 0)) return '手牌位置超出范围';
        return null;
      }
      return '需要选择手牌或装备牌';
    },
  });

  // ── 主效果:指定目标 after-hook ──
  registerAfterHook(state, skill.id, ownerId, '指定目标', async (ctx) => {
    const atom = ctx.atom; // 徐盛使用的杀
    if (!isSlashCardById(ctx.state, atom.cardId)) return; // 仅杀触发
    const target = atom.target;
    if (typeof target !== 'number') return;
    const targetPlayer = ctx.state.players[target];
    if (!targetPlayer?.alive) return;
    // 自己对自己不触发(理论上杀不能指定自己,保险起见)
    if (target === ownerId) return;

    // X = target 当前体力值(<=0 时跳过)
    const X = getHealthValue(targetPlayer);
    if (X <= 0) return;
    // 目标须有牌可移
    if (totalCardCount(targetPlayer) === 0) return;

    await pushFrame(ctx.state, SKILL_ID, ownerId, {});
    try {
      // ── 1. 询问发动 ──
      const useConfirmed = await askActivationConfirm(ctx.state, RT_ASK_USE, ownerId, {
        title: `是否发动破军?(将 ${targetPlayer.name} 至多 ${X} 张牌移出游戏直到回合结束)`,
        timeout: TIMEOUT_SEC.skillDecision,
      });
      if (useConfirmed !== true) return;

      // ── 2. 先选移出张数(1~maxPick),再逐张盲选(不泄漏目标手牌 cardId) ──
      // 重新读取(防御 pending 期间状态变化)
      const targetNow = ctx.state.players[target];
      if (!targetNow?.alive) return;
      const Xnow = Math.min(X, getHealthValue(targetNow));
      if (Xnow <= 0) return;
      const maxPick = Math.min(Xnow, totalCardCount(targetNow));
      if (maxPick <= 0) return;

      const countResponse = await applyAtom(ctx.state, {
        type: '请求回应',
        requestType: RT_ASK_COUNT,
        target: ownerId,
        prompt: {
          type: 'chooseOption',
          title: `破军:选择移出 ${targetNow.name} 的牌数(1~${maxPick})`,
          options: Array.from({ length: maxPick }, (_, i) => ({
            value: String(i + 1),
            label: `移出 ${i + 1} 张牌`,
          })),
        },
        timeout: TIMEOUT_SEC.respondDefault,
      });
      const count = Number(optionOf(countResponse?.result ?? undefined));
      if (!Number.isInteger(count) || count < 1 || count > maxPick) return; // 超时/无效 → 不发动

      const targetForPick = ctx.state.players[target];
      if (!targetForPick?.alive) return;
      const picked = await askPickTargetCardMany(ctx.state, ownerId, target, targetForPick, {
        requestType: RT_ASK_CARDS,
        title: `破军:选择 ${targetForPick.name} 的牌移出游戏`,
        count,
      });
      if (!picked || picked.length === 0) return;

      // ── 3. 通过 移出至暂存区 atom 把牌暂存到 target.vars ──
      await applyAtom(ctx.state, {
        type: '移出至暂存区',
        source: ownerId,
        target,
        cardIds: picked,
        varsKey: EXILE_VARS_KEY,
      });
      // 记录移出所在回合(用于回合结束按正确回合归还;借刀/乱武逼杀时可能是他人回合)
      ctx.state.players[target].vars[EXILE_TURN_KEY] = ctx.state.currentPlayerIndex;
    } finally {
      await popFrame(ctx.state);
    }
  }, { ownerIs: 'source' });

  // ── 增伤效果:造成伤害 before-hook ──
  registerBeforeHook(
    state,
    skill.id,
    ownerId,
    '造成伤害时',
    async (ctx): Promise<HookResult | void> => {
      const atom = ctx.atom; // 徐盛造成的伤害
      if (!isSlashCardById(ctx.state, atom.cardId)) return; // 仅杀伤害
      const target = atom.target;
      if (typeof target !== 'number') return;
      if (target === ownerId) return; // 自残不触发(理论上杀伤害来源是自己、目标是他人)
      const targetPlayer = ctx.state.players[target];
      const selfPlayer = ctx.state.players[ownerId];
      if (!targetPlayer || !selfPlayer) return;
      // 条件:target 手牌数 ≤ self 手牌数 且 target 装备数 ≤ self 装备数
      if (targetPlayer.hand.length > selfPlayer.hand.length) return;
      if (equipmentCardIds(targetPlayer).length > equipmentCardIds(selfPlayer).length) return;
      // 命中:伤害 +1
      const amount = typeof atom.amount === 'number' ? atom.amount : 0;
      return {
        kind: 'modify',
        atom: { ...ctx.atom, amount: amount + 1 },
      };
    }, { ownerIs: 'source' },
  );

  // ── 回合结束 after-hook:归还所有破军移出的牌 ──
  registerAfterHook(state, skill.id, ownerId, '回合结束', async (ctx) => {
    const atom = ctx.atom;
    const turnOwner = atom.player;
    // 遍历所有玩家,归还"移出所在回合 = 当前回合主"的暂存牌。
    // 破军可能在他人回合触发(借刀杀人/乱武 逼徐盛出杀),故按 EXILE_TURN_KEY
    // 精确匹配当前回合主,而非固定徐盛回合结束。
    for (let i = 0; i < ctx.state.players.length; i++) {
      const p = ctx.state.players[i];
      if (!p) continue;
      const exiledTurn = p.vars[EXILE_TURN_KEY];
      if (typeof exiledTurn !== 'number' || exiledTurn !== turnOwner) continue;
      const exiled = p.vars[EXILE_VARS_KEY];
      if (Array.isArray(exiled) && exiled.length > 0) {
        await applyAtom(ctx.state, { type: '归还暂存牌', player: i, varsKey: EXILE_VARS_KEY });
      }
      delete p.vars[EXILE_TURN_KEY];
    }
  }, {  });

}

export function onMount(_skill: Skill, api: FrontendAPI) {
  defineConfirmAction(api, 'respond', {
    label: DISPLAY_NAME,
    style: 'primary',
    title: '破军',
    confirmLabel: '发动',
    cancelLabel: '不发动',
  });
}

export default { createSkill, onInit, onMount } satisfies SkillModule;

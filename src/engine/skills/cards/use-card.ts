// 使用牌：统一的卡牌使用入口技能。
//
// 本文件只是「使用牌」技能模块:逐卡名注册 use action(skillId=卡名)与卡牌结算的全局钩子。
// 使用事件的结算编排(runUseFlow/runSettlementPhase/resumeDelayedSettlement/chargeOnSettle)
// 与具体技能无关,位于 flows/use-card.ts。
// 对齐文档 use.md 使用事件的结算流程。
// CardEffect 定义在 types/card-effect.ts,注册表容器在 flows/card-effect-registry.ts(注册入口在 skills/cards/index.ts)。
// validate 在 skills/cards/validate.ts。

import type {
  FrontendAPI,
  GameState,
  GameView,
  Json,
  Skill,
  SkillModule,
} from '../../types';
import { applyAtom } from '../../core/apply';
import { registerAction, registerBeforeHook, registerAfterHook } from '../../core/skill';
import { optional, pObject, pSeats, pString } from '../../util/paramSchema';
import { validateCardUse, computeAutoTargets } from '../../skills/cards/validate';
import { getCardEffect, getAllCardEffects } from '../../skills/cards';
import { defaultPlayActive, viewTrickBlocked } from '../../rules/action-active';
import { NORMAL_TRICK_NAMES } from '../../core/deck';
import { PLAY_BLOCK_TAGS } from '../../rules/vars-keys';
import { chargeOnSettle, resumeDelayedSettlement, runUseFlow } from '../../flows/use-card';

import { registerWineHook } from './酒';
import { registerChainConductionHook } from '../../flows/face-down';
import { createSkillFactory } from '../../util/skillRuntime';

export const createSkill = createSkillFactory({
  name: '使用牌',
  description: '统一的卡牌使用入口',
});

/** 注册延时锦囊（乐不思蜀/兵粮寸断/闪电）的全局判定阶段 after-hook + 跳过阶段 before-hook。
 *  在 index bootstrap / registerSkillsFromState 中调用。
 *  全局注册(ownerId=-1)：判定阶段 hook 检查 atom.player 的判定区有无延时锦囊。 */
export function registerDelayedTrickHooks(state: GameState): void {
  // 判定阶段 after-hook：判定区有延时锦囊 → 逐个结算最后置入的，循环直到清空（对齐 game.md）
  //
  // 用 after-hook 而非 before-hook：game.md 时序为「判定阶段开始时」(能发动技能:勇略)
  // →「判定阶段」(检测判定区延时锦囊并结算) →「判定阶段结束时」。before-hook 在 apply
  // 和 after-hook 之前执行，会把延时锦囊结算提前到「判定阶段开始时」技能之前。
  // after-hook 在 apply 之后执行，且系统级 hook(ownerId<0)在 runAfterHooks 中排在玩家
  // after-hook 之后——故勇略等「判定阶段开始时」玩家 after-hook 先触发，延时锦囊结算随后。
  registerAfterHook(state, '延时锦囊', -1, '阶段开始', async (ctx) => {
    const atom = ctx.atom;
    if (atom.type !== '阶段开始' || atom.phase !== '判定') return;
    const player = atom.player;
    const self = ctx.state.players[player];
    if (!self) return;

    // 延时锦囊名单从 cardEffectMap 按 delayed 标志派生(数据驱动)
    const delayedTrickNames = getAllCardEffects()
      .filter(([, e]) => e.delayed)
      .map(([name]) => name);

    // 循环：逐个结算最后置入的延时锦囊，直到判定区无延时锦囊。
    //   规则：判定阶段检测判定区有延时锦囊 → 结算最后置入的 → 重复直到判定区清空。
    //   每次 resumeDelayedSettlement 内部 resolve 都会移除当前玩家的该延时锦囊
    //   （乐不思蜀/兵粮寸断 resolve 移除自身；闪电 resolve 移除当前玩家闪电后移给下家），
    //   故 while 循环每次回到顶部重新查找时数量递减，不会死循环。
    while (true) {
      // 牌堆耗尽则无法判定，直接结束
      if (ctx.state.zones.deck.length === 0) return;

      // 取最后置入的延时锦囊（规则：结算最后置入的）
      const trick = [...self.pendingTricks]
        .reverse()
        .find((t) => delayedTrickNames.includes(t.name));
      if (!trick) break;

      const cancelled = await resumeDelayedSettlement(
        ctx.state,
        trick.source,
        player,
        trick.name,
        trick.card.id,
      );
      if (cancelled) {
        const effect = getCardEffect(trick.name);
        if (effect?.onCancelled) {
          // 牌特有抵消善后（如闪电传递下家，不弃置）；自行负责延时锦囊移除
          await effect.onCancelled(ctx.state, player, trick.card.id);
        } else {
          // 默认：移除延时锦囊（弃置）——乐不思蜀/兵粮寸断
          await applyAtom(ctx.state, {
            type: '移除延时锦囊',
            player,
            trickName: trick.name,
          });
        }
      }
    }
  });

  // 跳过阶段 before-hook：遍历注册表中声明 skipPhase 的延时锦囊,
  //   对应 tag 存在且阶段匹配 → 跳过(乐不思蜀跳出牌、兵粮寸断跳摸牌)
  registerBeforeHook(state, '延时锦囊', -1, '阶段开始', async (ctx) => {
    const atom = ctx.atom;
    if (atom.type !== '阶段开始') return;
    const player = atom.player;
    const self = ctx.state.players[player];
    if (!self) return;
    if (atom.phase !== '出牌' && atom.phase !== '摸牌') return;
    for (const [, effect] of getAllCardEffects()) {
      const sp = effect.skipPhase;
      if (!sp) continue;
      if (sp.phase !== atom.phase) continue;
      if (self.tags.includes(sp.tag)) {
        const { skipPhase: doSkip } = await import('../../rules/skip-phase');
        return doSkip(ctx.state, atom, sp.tag);
      }
    }
  });
}

/**
 * 注册与卡牌结算相关的引擎级全局 hooks(ownerId=-1):酒增伤 / 延时锦囊判定 / 连环传导。
 *
 * 落点是规则包 onInit(modes/身份局.ts)——每局一次,不随任何座次技能实例的卸载/重建
 * 而消失或重复注册。使用牌实例自身只注册本座次的逐卡名 use action。
 */
export function registerGlobalCardHooks(state: GameState): void {
  registerWineHook(state);
  registerDelayedTrickHooks(state);
  registerChainConductionHook(state);
}

/** 卡牌 use action 的 params 形状:cardId 必填(转化时是影子卡 id);targets 可缺省
 *  (target 单数形状已由 dispatch 入口归一成 targets;self / AOE 牌可不带)。 */
const CARD_USE_PARAMS = pObject({ cardId: pString('牌 id'), targets: optional(pSeats()) });

/** 注册 use action：逐卡名注册（skillId=卡名），validate 查 CardEffect 注册表，execute 调 runUseFlow。
 *  按卡名注册而非统一 '使用牌' skillId，是为了：
 *  1. 保持 triggerAction('杀','use',...) 等调用向后兼容
 *  2. 让 界火计/界乱击 等 registerAction('万箭齐发',...) 覆盖机制仍然生效
 *  3. 前端 transform.name='万箭齐发' → skillId='万箭齐发' 路由不变
 *
 *  在实例注册作用域内调用:注销闭包自动记入本座次 使用牌 实例的卸载清单。 */
export function onInit(skill: Skill, state: GameState): void {
  const ownerId = skill.ownerId;

  for (const [cardName, effect] of getAllCardEffects()) {
    // '生效前' 牌为纯回应牌（闪/无懈可击）：只有 respond 入口，无主动 use action
    // （与 onMount 跳过口径一致；validateCardUse 同样拒绝，双保险）。
    if (effect.timing === '生效前') continue;
    registerAction(
      state,
      cardName,
      ownerId,
      'use',
      (state: GameState, params: Record<string, Json>) => {
        const cardId = params.cardId as string | undefined;
        if (!cardId) return 'cardId required';
        const card = state.cardMap[cardId];
        if (!card) return '牌不存在';
        if (card.name !== cardName) return `不是${cardName}`;
        // target/targets 两种 wire 形状已由 core/index.ts dispatch 入口统一归一
        // (normalizeMessageTargetShape,含 preceding),此处直接读取 targets。
        return validateCardUse(state, ownerId, params, cardName);
      },
      async (state: GameState, params: Record<string, Json>) => {
        const cardId = params.cardId as string;
        // target/targets 形状归一同上:dispatch 入口已统一,此处不再补齐。
        // preUse 钩子：双目标牌（借刀杀人）提取 killTarget 存入 localVars，返回真实 targets。
        let targets = effect.preUse
          ? effect.preUse(state, ownerId, params)
          : ((params.targets as number[]) ?? []);
        // 自动计算目标：self → [ownerId](强制,忽略客户端误传目标);AOE(allOthers/allPlayers) → 全场
        if (effect.target.kind === 'self') {
          targets = [ownerId];
        } else if (targets.length === 0) {
          targets = computeAutoTargets(state, ownerId, cardName);
        }
        // 合法性已由本 action 的 validate 完成;此处直接走使用结算流程 + 计费(onSettle)
        await runUseFlow(state, ownerId, cardId, targets, cardName, {
          onSettle: chargeOnSettle(state, ownerId, cardId),
        });
      },
      undefined,
      CARD_USE_PARAMS,
    );
  }
}

/** 视角玩家是否被禁出牌:与引擎 isCardBanned 同源,读 view.players[].tags
 *  (PLAY_BLOCK_TAGS:义绝/往烈 的 turn-scoped 禁出牌标签)。 */
function isViewPlayBanned(view: GameView, seat: number): boolean {
  const tags = view.players[seat]?.tags;
  return !!tags && PLAY_BLOCK_TAGS.some((t) => tags.includes(t));
}

/** 使用牌的 UI：按卡名注册 use action 的 UI 配置（从 CardEffect 注册表驱动）。
 *  每张 CardEffect 的 prompt/label/style/activeWhen 成为一个 use action 定义。
 *  skillIdOverride=卡名（与 onInit 按卡名注册的 engine action 对齐）。 */
export function onMount(_skill: Skill, api: FrontendAPI) {
  for (const [cardName, effect] of getAllCardEffects()) {
    // '生效前' 牌为纯回应牌（闪/无懈可击）：在效果生效前作为回应打出，无主动 use 入口。
    if (effect.timing === '生效前') continue;
    const baseActive = effect.activeWhen;
    // 普通锦囊牌受「本回合不能使用锦囊牌」阻断(界巧说没赢):与引擎 validateUseCard →
    // isTrickBlocked 同源,读 view.turnUsage 的 '锦囊/blocked/<来源>' 投影(viewTrickBlocked)。
    const normalTrick = NORMAL_TRICK_NAMES.has(cardName);
    api.defineAction(
      'use',
      {
        label: effect.label,
        style: effect.style,
        prompt: effect.prompt,
        // 显式并入缺省出牌条件(defaultPlayActive,与 isActiveAction 的缺省分支等价)
        // + 禁出牌标签判据(isCardBanned 同源):禁出牌期间手牌不再可点、枚举器不再列出 use。
        activeWhen: (ctx) =>
          defaultPlayActive(ctx) &&
          !isViewPlayBanned(ctx.view, ctx.perspectiveIdx) &&
          !(normalTrick && viewTrickBlocked(ctx.view, ctx.perspectiveIdx)) &&
          (baseActive ? baseActive(ctx) : true),
      },
      cardName,
    );
  }
}

export default { createSkill, onInit, onMount } satisfies SkillModule;

// 打出牌：统一的卡牌打出入口技能。
//
// 对齐文档 play.md 打出事件的结算流程：
//   1. 声明打出时（时机1，转化技 before-hook 可替换）
//   2. 置入处理区（移动牌 atom：手牌→处理区）
//   3. 打出牌时（时机2，雷击/涯角/银月枪 after-hook）
//
// 打出（play）与使用（use）的区别：
//   打出没有目标选择、没有效果结算——仅声明一张牌并置入处理区供调用方检查。
//   闪对万箭齐发是"打出"；杀对南蛮入侵/决斗是"打出"。
//
// 注意：打出牌不需要 pushFrame/popFrame——因为打出不涉及结算循环。
// 打出牌的调用方（如询问闪/询问杀 atom 的 pending slot resolver）会创建自己的帧。
// runPlayFlow 只负责声明+置入处理区+触发打出时机。
//
// 与使用牌（use-card）并存：使用牌走 runUseFlow 编排完整目标结算，打出牌仅声明+置入。

import type { FrontendAPI, GameState, Json, Skill, SkillModule } from '../../types';
import { applyAtom } from '../../core/apply'
import { frameCards } from '../../core/frame';
import { registerAction } from '../../core/skill';
import { optional, pObject, pString } from '../../util/paramSchema';
import { getAllCardEffects } from '../../skills/cards';
import { runUseFlow } from '../../flows/use-card';
import { DIXIAO_RESPONDED_KEY } from '../../rules/vars-keys';

export function createSkill(id: string, ownerId: number): Skill {
  return {
    id,
    ownerId,
    name: '打出牌',
    description: '统一的卡牌打出入口',
  };
}

/**
 * runPlayFlow：编排打出事件的结算流程（文档 play.md）。
 *
 * 三步原子：
 *   1. 声明打出时（转化技 before-hook 可替换牌）
 *   2. 置入处理区（移动牌：手牌→处理区）
 *   3. 打出牌时（雷击/涯角/银月枪 after-hook）
 *
 * 不含帧管理：打出不涉及结算循环，调用方负责自己的帧。
 *
 * @param state   游戏状态
 * @param player  打出者
 * @param cardId  实体牌 id（须在手牌中）
 */
export async function runPlayFlow(
  state: GameState,
  player: number,
  cardId: string,
): Promise<void> {
  // 时机1：声明打出时（转化技 before-hook 可替换）
  await applyAtom(state, { type: '声明打出时', player, cardId });

  // 置入处理区
  await applyAtom(state, {
    type: '移动牌',
    cardId,
    from: { zone: '手牌', player },
    to: { zone: '处理区' },
  });

  // 时机2：打出牌时（雷击/涯角/银月枪 after-hook）
  await applyAtom(state, { type: '打出牌时', player, cardId });
}

/** 打出牌的统一清理：消耗当前结算帧处理区中的全部【杀】牌（移入弃牌堆），
 *  返回被消耗的牌 id 列表（按帧内顺序）。
 *
 *  使用场景：询问出杀（`询问杀` atom 或 `请求回应` 杀/respondKill）后，调用方据返回值
 *  判断目标是否出了杀（长度 > 0 = 出了杀），并把杀牌统一移入弃牌堆。
 *  替代此前散落在 南蛮入侵/决斗/借刀杀人/无双 各自手写的 `处理区→弃牌堆` 清理。
 *
 *  设计要点：
 *  - 清理必须在 `applyAtom(询问杀)` 返回之后进行——询问期间杀牌须留在处理区供检测
 *    （决斗循环的下一轮还会复用处理区检测，故每轮询问后即清理）。
 *  - 闪/无懈走 runUseFlow，内部已自洽清理（手牌→处理区→弃牌堆），不经过本函数。
 *  - runPlayFlow 本身不含清理（打出牌的清理时机取决于调用方逻辑）。
 */
export async function consumePlayedSlashes(state: GameState): Promise<string[]> {
  const kills = frameCards(state).filter((id) => state.cardMap[id]?.name === '杀');
  for (const id of kills) {
    await applyAtom(state, {
      type: '移动牌',
      cardId: id,
      from: { zone: '处理区' },
      to: { zone: '弃牌堆' },
    });
  }
  return kills;
}

/** 卡牌 respond 的 params 形状:cardId 可缺省(缺省 = 不回应/pass);转化回应时是影子卡 id。 */
const CARD_RESPOND_PARAMS = pObject({ cardId: optional(pString('牌 id')) });

/** 注册 respond action：逐卡名注册（skillId=卡名），路由到 CardEffect.respond。
 *  有 respond 字段的卡牌（闪/桃/酒/无懈可击 等）按卡名注册 respond action。
 *  无 respond 字段的牌（如杀）不注册 respond——南蛮/决斗 的杀由 询问杀 atom
 *  的默认 resolver 处理。
 *
 *  effect kind（闪/无懈）：respond execute 走 runUseFlow（与普通牌一致）。
 *  牌移动（手牌→处理区→弃牌堆）由 runUseFlow 内部完成。
 *  resolve 中设下层帧（被抵消牌的帧）cancelled=true。
 *  其他 kind：按原样走 effect.respond.execute。 */
export function onInit(skill: Skill, state: GameState) {
  const ownerId = skill.ownerId;

  for (const [cardName, effect] of getAllCardEffects()) {
    if (!effect.respond) continue;
    if (effect.target.kind === 'effect') {
      // effect kind（闪/无懈）：走 runUseFlow + 询问抵消标记 RESPONDED_KEY
      registerAction(
        state,
        cardName,
        ownerId,
        'respond',
        (s: GameState, p: Record<string, Json>) => effect.respond!.validate(s, ownerId, p),
        async (s: GameState, p: Record<string, Json>) => {
          const cardId = p.cardId as string;
          // 无 cardId = 玩家选择不回应（pass），不触发 runUseFlow；
          // pending slot 由 dispatch resolve，询问抵消 循环检测 RESPONDED_KEY=false → 退出
          if (!cardId) return;
          // 标记本次询问已 respond（询问抵消 循环据此决定是否开新窗口）
          s.localVars[DIXIAO_RESPONDED_KEY] = true;
          await runUseFlow(s, ownerId, cardId, [ownerId], cardName);
        },
        undefined,
        CARD_RESPOND_PARAMS,
      );
    } else {
      registerAction(
        state,
        cardName,
        ownerId,
        'respond',
        (s: GameState, p: Record<string, Json>) => effect.respond!.validate(s, ownerId, p),
        (s: GameState, p: Record<string, Json>) => effect.respond!.execute(s, ownerId, p),
        undefined,
        CARD_RESPOND_PARAMS,
      );
    }
  }
}

/** 打出牌的 UI：按卡名注册 respond action 的 UI 配置（从 CardEffect.respond 驱动）。
 *  有 respond 字段的牌（闪/桃/酒/无懈可击 等）注册一个 respond action。
 *  skillIdOverride=卡名（与 onInit 按卡名注册的 engine action 对齐）。 */
export function onMount(_skill: Skill, api: FrontendAPI) {
  for (const [cardName, effect] of getAllCardEffects()) {
    if (!effect.respond) continue;
    api.defineAction(
      'respond',
      {
        label: effect.label,
        style: effect.style,
        prompt: effect.respondPrompt ?? effect.prompt,
      },
      cardName,
    );
  }
}

export default { createSkill, onInit, onMount } satisfies SkillModule;

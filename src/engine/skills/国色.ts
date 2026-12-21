// 国色(大乔·主动技/转化):你可以将一张方块牌当【乐不思蜀】使用。
//
// 实现策略(独立 use,镜像断粮——延时锦囊转化技的标准模型):
//   国色与断粮(黑色牌→兵粮寸断)同构,均为"延时锦囊转化技"。采用独立 use action:
//   validate 校验方块牌 + 距离≤1;execute 直接放置 name='乐不思蜀' 的延时锦囊。
//   判定/跳过出牌阶段/无懈可击抵消的效果由现有 乐不思蜀.ts 的 hooks 处理
//   (它们只认 pendingTricks.name === '乐不思蜀',与转化来源无关)。
//
//   为何不镜像奇袭(transform+影子卡+主 action):
//   奇袭的影子卡(`${id}#奇袭`)入弃牌堆时,引擎按 shadowOf 还原并 delete 影子
//   (见 移动牌.apply 的 to.zone==='弃牌堆' 分支)。但延时锦囊会把 trick.card.id
//   持久存入目标 pendingTricks,buildView 以 `pendingTricks.map(t => t.card.id)`
//   投影到 view——若用影子卡 id,影子被 delete 后 view.cardMap 查无此卡,
//   前端无法渲染判定区。故延时锦囊转化必须用独立 use(原卡 id 永驻 cardMap),
//   这正是断粮的模型。奇袭的影子模型只适用于"卡牌被完全消耗"的即时锦囊(过河拆桥)。
//
// 装备区方块牌:描述明确"可以使用装备区的方块牌"。execute 中先「卸下」
//   (装备区→手牌,产生 ViewEvent + 清除武器距离 vars),再走标准打出流程
//   (与奇袭处理装备牌一致)。
//
// 距离规则:与乐不思蜀一致——乐不思蜀无距离限制,可对任意其他角色使用。
//
// 原牌归宿:原方块牌经 处理区→弃牌堆,进入弃牌堆(满足"使用后原牌进入弃牌堆")。
//   乐不思蜀被无懈可击抵消或判定结束后,由 乐不思蜀.ts 的 移除延时锦囊 清 pendingTricks。
//   无次数限制(描述明确)。
import type { Card, FrontendAPI, GameView, GameState, Json, Skill, SkillModule } from '../types';
import { applyAtom } from '../core/apply';
import { popFrame, pushFrame } from '../core/frame';
import { placeDelayedTrickTransform } from './_delayedTrickTransform';
import { defaultPlayActive } from '../rules/action-active';
import { registerAction } from '../core/skill';
import { engineCanPlayNow, firstTarget } from '../util/skillRuntime';
import { ownsCard } from '../util/player-query';
import { GUOSE_LEBUSI_TRICK_TAG_PREFIX } from '../rules/vars-keys';

const TRICK_NAME = '乐不思蜀';

/** 国色/界国色 转化放置的乐不思蜀在 view 侧无牌名(原牌可能是方块杀/闪/装备),
 *  用目标 tag 记录「该 cardId 在判定区是乐不思蜀」;判据与 target.pendingTricks 取交集,
 *  过期 tag 无害。国色与界国色共用同一前缀,保证两侧 targetFilter 口径一致。 */
export const LEBUSI_TRICK_TAG_PREFIX = GUOSE_LEBUSI_TRICK_TAG_PREFIX;

/** 目标判定区是否已有乐不思蜀(引擎 validate 与 mount targetFilter 同源判据):
 *  tricks 的元素带 name 时(引擎 state / view.cardMap 可查牌名)按牌名判;
 *  转化牌看 tags 上的 cardId 标记。 */
export function hasLebusiInJudge(
  tricks: readonly { id: string; name?: string }[],
  tags: readonly string[] | undefined,
): boolean {
  return tricks.some(
    (t) =>
      t.name === TRICK_NAME ||
      (tags ?? []).includes(`${LEBUSI_TRICK_TAG_PREFIX}${t.id}`),
  );
}

/** 国色可用牌:方块(♦)牌(手牌或装备区)——界国色 复用同一判据 */
export function isGuoseCard(card: Card | undefined): boolean {
  return !!card && card.suit === '♦';
}

export function createSkill(id: string, ownerId: number): Skill {
  return {
    id,
    ownerId,
    name: '国色',
    description: '你可以将一张方块牌当【乐不思蜀】使用',
  };
}

export function onInit(skill: Skill, state: GameState) {
  const ownerId = skill.ownerId;

  registerAction(
    state,
    skill.id,
    ownerId,
    'use',
    (state: GameState, params: Record<string, Json>): string | null => {
      const self = state.players[ownerId];
      if (!self?.alive) return '玩家不存在或已死亡';
      if (typeof params.cardId !== 'string') return '需要选择一张牌';

      const cardId = params.cardId;
      // 方块牌可在手牌或装备区(描述:有方块牌——手牌或装备区的牌)
      if (!ownsCard(self, cardId)) return '牌不在手牌或装备区';
      if (!isGuoseCard(state.cardMap[cardId])) return '需要一张方块牌';

      // 目标:兼容 target(number) 与 targets(number[]) 两种提交形式(与乐不思蜀一致)
      const target = firstTarget(params);
      if (typeof target !== 'number') return '需要选择目标';
      if (target === ownerId) return '不能对自己使用';
      const targetPlayer = state.players[target];
      if (!targetPlayer?.alive) return '目标不存在或已死亡';
      // 目标判定区已有乐不思蜀时不可使用(与乐不思蜀自身规则一致)
      if (
        hasLebusiInJudge(
          targetPlayer.pendingTricks.map((t) => ({ id: t.card.id, name: t.name })),
          targetPlayer.tags,
        )
      ) {
        return '目标判定区已有乐不思蜀';
      }

      // 距离:与乐不思蜀一致——乐不思蜀无距离限制,可对任意其他角色使用
      // 时机(自己回合+出牌阶段+无阻塞,存活已由上方早退校验)由 engineCanPlayNow 统一判定
      const ok = engineCanPlayNow(state, ownerId);
      return ok ? null : '国色使用条件不满足';
    },
    async (state: GameState, params: Record<string, Json>): Promise<void> => {
      const from = ownerId;
      const cardId = params.cardId as string;
      const target = firstTarget(params);
      await pushFrame(state, '国色', from, { ...params });

      // 放置延时锦囊(装备区方块牌先卸下;判定/跳过出牌/无懈 hooks 见 乐不思蜀.ts)
      await placeDelayedTrickTransform(state, {
        from,
        target: target as number,
        cardId,
        trickName: TRICK_NAME,
        fallback: { suit: '♦', color: '红', rank: 'A' },
        allowEquipment: true,
      });
      // 目标 tag 标记「该 cardId 在判定区是乐不思蜀」,供 view targetFilter 共源判重
      await applyAtom(state, {
        type: '加标签',
        player: target as number,
        tag: `${LEBUSI_TRICK_TAG_PREFIX}${cardId}`,
      });

      await popFrame(state);
    },
  );

}

export function onMount(skill: Skill, api: FrontendAPI) {
  api.defineAction('use', {
    label: '国色',
    style: 'danger',
    prompt: {
      type: 'useCardAndTarget',
      title: '国色:将一张方块牌当乐不思蜀使用',
      cardFilter: { filter: (c: Card) => isGuoseCard(c), min: 1, max: 1 },
      targetFilter: {
        min: 1,
        max: 1,
        // 仅排除自己与死亡角色:乐不思蜀无距离限制,可对任意其他存活角色使用
        filter: (view: GameView, t: number) => {
          const me = view.currentPlayerIndex;
          if (t === me) return false;
          const tp = view.players[t];
          if (!tp) return false;
          if (tp.alive === false) return false;
          // 判定区已有乐不思蜀(原生或转化放置) → 不可选(与引擎 validate 同源判据)
          if (
            hasLebusiInJudge(
              (tp.pendingTricks ?? []).map((id) => ({
                id,
                name: view.cardMap[id]?.name,
              })),
              tp.tags,
            )
          ) {
            return false;
          }
          return true;
        },
      },
    },
    activeWhen: (ctx) => {
      if (!defaultPlayActive(ctx)) return false;
      const p = ctx.view.players[ctx.perspectiveIdx];
      if (!p) return false;
      // 手牌或装备区有方块牌即可发动
      const hasDiamondInHand = p.hand?.some((c) => isGuoseCard(c)) ?? false;
      if (hasDiamondInHand) return true;
      const equipIds = Object.values(p.equipment ?? {});
      const hasDiamondEquip = equipIds.some((id) => {
        const card = id ? ctx.view.cardMap[id] : undefined;
        return isGuoseCard(card);
      });
      return hasDiamondEquip;
    },
  });
}

export default { createSkill, onInit, onMount } satisfies SkillModule;

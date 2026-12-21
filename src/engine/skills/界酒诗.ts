// 界酒诗(界曹植·主动技,OL 界限突破官方逐字):
//   你可以将武将牌翻至背面,视为使用一张【酒】。
//   若你的武将牌背面朝上,你使用的"落英"牌无距离限制且不能被响应。
//   当你受到伤害后,或回合外累计获得至少X张"落英"牌后(X为你体力值上限),
//   若你的武将牌背面朝上,你可以翻至正面。
//
// 与标版区别:标版酒诗只支持"翻面+受伤翻回正面"。界版扩展:
//   1. 背面朝上时,"落英"牌无距离限制且不能被响应。
//   2. 翻回正面机制扩展:除受伤后,新增"回合外累计获得至少X张落英牌后"触发。
//
// 实现说明:
//   - 主动技 use:仅当正面朝上时可发动 → 加 '酒诗/翻面' 标签 + 视为使用一张酒
//     (走 酒.ts 的 mark 机制:加 '酒/nextKillDamageBonus' 标记,本回合下一张杀+1)
//   - 翻面标签机制:与据守/放逐一致,tag 后缀 '/翻面'。本技能不跳过整回合
//     (与据守加强版一致),仅表示武将牌背面朝上。
//   - 自动翻回正面 1:造成伤害 after-hook(target=自己且 amount>0)→ 若有 '/翻面' 标签 →
//     询问是否翻回正面 → 清除所有 '/翻面' 标签。
//   - 自动翻回正面 2:由界落英 在外得累计 ≥ maxHealth 时内联触发询问
//     (requestType='界酒诗/flipBack',结果经等待型 atom result 传递)。
//   - "落英牌无距离限制且不能被响应":引擎中落英只获取牌,不"使用",无可观察行为。
//     本实现加 '酒诗/背面' 标签为概念占位(同 'X/翻面' 同义),不改变行为。
//
// 关键点:
//   - 视为使用酒:通过 mark '酒/nextKillDamageBonus'(scope=-1,duration='turn'),
//     与 酒.ts 一致;造成伤害 before-hook 消费 mark 增伤(由 酒.ts 自身 hook 实现)。
//   - 武将牌朝向:tags.some(t => t.endsWith('/翻面'))
//   - 受到伤害"后":after-hook 挂 造成伤害(target=自己)。
//   - 翻回询问:prompt.type='confirm',默认 false(玩家可选)。
import type {
  FrontendAPI,
  GameState,
  Json,
  Skill,
} from '../types';
import { applyAtom } from '../core/apply'
import { popFrame, pushFrame } from '../core/frame';
import { removeCard, upsertCard } from '../core/card-map';
import {
  registerAction,
  registerAfterHook,
  hasBlockingPending,
} from '../core/skill';
import { runUseFlow } from '../flows/use-card';
import type { SkillModule } from '../types';
import { askConfirm, requireRequestType, defineConfirmAction } from '../util/skillRuntime';
import { JIEJIUSHI_FLIP_BACK_KEY } from '../rules/vars-keys';
import { defaultPlayActive } from '../rules/action-active';
import { TIMEOUT_SEC } from '../util/timeouts';

const SKILL_ID = '界酒诗';
const DISPLAY_NAME = '酒诗';
/** 翻面标签:加=背面朝上,清除=翻回正面。 */
const FLIP_TAG = '酒诗/翻面';
const USE_RT_CONFIRM = '界酒诗/confirm';
const DAMAGE_FLIP_RT = '界酒诗/damageFlip';

/** 共享给界落英 的翻回询问 requestType */
export const FLIP_BACK_RT = JIEJIUSHI_FLIP_BACK_KEY;

export function createSkill(id: string, ownerId: number): Skill {
  return {
    id,
    ownerId,
    name: DISPLAY_NAME,
    description:
      '翻面视为使用酒;背面朝上时落英牌增强;受伤后或回合外累计获X张落英牌后可翻回正面',
  };
}

/** 武将牌正面朝上(无任意 '/翻面' 后缀标签;引擎 validate 与 view activeWhen 共用)。 */
export function isJiusiFaceUp(tags: readonly string[]): boolean {
  return !tags.some((t) => t.endsWith('/翻面'));
}

/** 武将牌是否背面朝上(存在任意 '/翻面' 后缀标签) */
function isFlipped(tags: readonly string[]): boolean {
  return !isJiusiFaceUp(tags);
}

/** 翻回正面:清除所有 '/翻面' 后缀标签,并补发「翻面后」时机(与 flipFaceDown 对称,
 *  供解围等消费者感知翻回正面)。 */
async function flipBackToFaceUp(state: GameState, ownerId: number): Promise<void> {
  const tags = state.players[ownerId]?.tags ?? [];
  const flipTags = tags.filter((t) => t.endsWith('/翻面'));
  for (const tag of flipTags) {
    await applyAtom(state, { type: '去标签', player: ownerId, tag });
  }
  if (flipTags.length > 0) {
    await applyAtom(state, { type: '翻面后', player: ownerId, faceDown: false });
  }
}

/** 视为使用一张【酒】:走 runUseFlow virtual（resolve=加增伤标记） */
async function virtualWine(state: GameState, source: number): Promise<void> {
  const cardId = `${SKILL_ID}:酒:${source}:${state.seq}`;
  upsertCard(state, { id: cardId, name: '酒', suit: '', color: '无色', rank: 'A', type: '基本牌' });
  await runUseFlow(state, source, cardId, [source], '酒', { virtual: true });
  removeCard(state, cardId);
}

export function onInit(skill: Skill, state: GameState) {
  const ownerId = skill.ownerId;

  // ── use:主动发动界酒诗(翻至背面 + 视为酒) ──────────────────────
  registerAction(
    state,
    skill.id,
    ownerId,
    'use',
    (st: GameState, _params: Record<string, Json>) => {
      const myTurn = st.currentPlayerIndex === ownerId;
      const inPlayPhase = st.phase === '出牌';
      const free = !hasBlockingPending(st);
      const self = st.players[ownerId];
      const selfAlive = self?.alive === true;
      // 仅正面朝上时可发动(描述:"翻至背面")
      const faceUp = isJiusiFaceUp(self?.tags ?? []);
      const ok = myTurn && inPlayPhase && free && selfAlive && faceUp;
      return ok ? null : '现在不能发动酒诗';
    },
    async (st: GameState, _params: Record<string, Json>) => {
      await pushFrame(st, SKILL_ID, ownerId, {});
      try {
        // 1) 翻至背面:加标签 + 补发「翻面后」时机(与据守/放逐/界悲歌一致;
        //    解围等 /翻面 hook 消费者依赖此事件,须与 flipFaceDown 等价补发)
        await applyAtom(st, { type: '加标签', player: ownerId, tag: FLIP_TAG });
        await applyAtom(st, { type: '翻面后', player: ownerId, faceDown: true });
        // 2) 视为使用一张酒:加 mark,本回合下一张杀伤害+1
        await virtualWine(st, ownerId);
      } finally {
        await popFrame(st);
      }
    },
  );

  // ── respond:玩家在 酒诗 各询问下的选择 ──
  // choice 字段统一用于:use 确认 / 受伤翻回 / 落英触发翻回
  registerAction(
    state,
    skill.id,
    ownerId,
    'respond',
    (s: GameState, _params: Record<string, Json>): string | null =>
      requireRequestType(s, ownerId, [USE_RT_CONFIRM, DAMAGE_FLIP_RT, FLIP_BACK_RT], {
        mismatchError: '当前不是酒诗询问',
      }).error,
    async () => {},
  );

  // ── 造成伤害 after:曹植受伤后,若背面朝上 → 询问是否翻回正面 ──
  // 注:不用 registerOnDamagedAsTarget——酒诗不限伤害来源(无来源闪电/自伤也触发
  // 翻回询问),该 helper 的 `source===undefined||source===ownerId` 前导守卫会漏触发,
  // 故保留手写两行守卫(target/amount)。
  registerAfterHook(state, skill.id, ownerId, '受到伤害后', async (ctx) => {
    const atom = ctx.atom;
    if ((atom.amount ?? 0) <= 0) return;

    const self = ctx.state.players[ownerId];
    if (!self?.alive) return;
    if (!isFlipped(self.tags)) return; // 仅背面朝上时询问翻回

    const flip = await askConfirm(ctx.state, DAMAGE_FLIP_RT, ownerId, {
      title: '酒诗:受到伤害后,是否将武将牌翻至正面?',
      confirmLabel: '翻至正面',
      cancelLabel: '保持背面',
      defaultChoice: false,
      timeout: TIMEOUT_SEC.triggerConfirm,
    });
    if (!flip) return;

    await flipBackToFaceUp(ctx.state, ownerId);
  }, { ownerIs: 'target' });

}

export function onMount(_skill: Skill, api: FrontendAPI) {
  defineConfirmAction(api, 'use', {
    label: DISPLAY_NAME,
    title: '是否发动酒诗?(翻至背面,视为使用一张酒)',
    activeWhen: (ctx) => {
      const p = ctx.view.players[ctx.perspectiveIdx];
      if (!p) return false;
      // Same-source predicate as engine validate: default play window (my turn + play
      // phase + no blocking pending) + alive + face-up (tags projected into view).
      return defaultPlayActive(ctx) && p.alive === true && isJiusiFaceUp(p.tags ?? []);
    },
  });
  defineConfirmAction(api, 'respond', { label: DISPLAY_NAME, title: '酒诗', confirmLabel: '确认', cancelLabel: '取消', style: 'default' });
}

export default { createSkill, onInit, onMount } satisfies SkillModule;

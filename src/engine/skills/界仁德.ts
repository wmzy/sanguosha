// 界仁德(界刘备):
//   出牌阶段,每名角色限一次,你可以交给一名其他角色任意张手牌。
//   当你本阶段以此法给出第二张牌时,你可以视为使用一张基本牌
//   (使用【杀】有次数限制)。
//
// OL 官方:
//   "出牌阶段,每名角色限一次,你可以交给一名其他角色任意张手牌。
//    当你本阶段以此法给出第二张牌时,你可以视为使用一张基本牌
//    (使用【杀】有次数限制)。"
//
// 与标仁德区别:
//   - 标仁德:以此法给出第二张时【回复1点体力】(回血),无限次给牌(每名角色无限制)。
//   - 界仁德:【不回血】,改为可"视为使用一张基本牌"(杀/桃/酒);每名角色每回合限一次。
//
// 给牌主流程(校验/移动/计数/onMount distribute 按钮)复用标版仁德导出的
// createRendeSkill 工厂;本文件只写差异:
//   - 每名角色每回合限一次(self.vars['仁德/givenTargets'],回合结束清空)。
//   - 跨过第二张时触发"视为使用基本牌"询问:用 self.vars['仁德/basicUsed'] 防重入(每阶段一次)。
//   - 基本牌范围:杀/桃/酒(闪无主动使用场景,故不提供)。
//   · 杀:须尊重出杀次数限制(canSlash 预检;计数由 chargeOnSettle 的 onSettle 负责)。
//   · 桃:目标须已受伤(health<maxHealth),存活。
//   · 酒:仅对自己,标记下一张杀伤害+1。
//   - 转化卡:用 `仁德:杀:${source}:${target}:${seq}` 等虚拟卡 id,无实体;不入弃牌堆。
import type { FrontendAPI, GameState, GameView, Skill } from '../types';
import { removeCard, upsertCard } from '../core/card-map';
import { registerAction } from '../core/skill';
import { inAttackRange } from '../rules/distance';
import { canSlash } from '../rules/slash-quota';
import { usedThisTurn } from '../rules/once-per-turn';
import { projectTurnUsage } from '../rules/turn-usage';
import { runUseFlow } from '../flows/use-card';
import { askChooseTarget, askResponse, defineConfirmAction, optionOf, requireRequestType } from '../util/skillRuntime';
import { runVirtualSlash } from './cards/_virtualSlash';
import { createRendeSkill, type RendeOptions } from './仁德';
import type { SkillModule } from '../types';
import { JIU_UNLIMITED_KEY, RENDE_BASIC_USED_KEY } from '../rules/vars-keys';
import { TIMEOUT_SEC } from '../util/timeouts';

/** 本回合已给过牌的目标列表(权威存 player.vars,后缀 /givenTargets 随「回合结束」清空;
 *  经 projectTurnUsage 投影 view.players[ownerId].turnUsage 供 distribute targetFilter 共源)。 */
const GIVEN_TARGETS_KEY = '仁德/givenTargets';

/** view 侧判据(distribute 面板与无头枚举共用):该目标本回合是否已收过界仁德的牌。 */
export function isGivenTargetView(view: GameView, ownerId: number, target: number): boolean {
  const given = view.players[ownerId]?.turnUsage?.[GIVEN_TARGETS_KEY];
  return Array.isArray(given) && given.includes(target);
}

// 请求回应的 requestType(隔离 respond 路由)
const CHOICE_RT = '界仁德/basicChoice';
const TARGET_RT = '界仁德/basicTarget';

/** 视为使用一张【桃】:走 runUseFlow virtual（resolve=回复体力） */
async function virtualPeach(state: GameState, source: number, target: number): Promise<void> {
  const t = state.players[target];
  if (!t?.alive) return;
  if (t.health >= t.maxHealth) return;
  const cardId = `仁德:桃:${source}:${target}:${state.seq}`;
  upsertCard(state, { id: cardId, name: '桃', suit: '', color: '无色', rank: 'A', type: '基本牌' });
  await runUseFlow(state, source, cardId, [target], '桃', { virtual: true });
  removeCard(state, cardId);
}

/** 视为使用一张【酒】:走 runUseFlow virtual（resolve=加增伤标记） */
async function virtualWine(state: GameState, source: number): Promise<void> {
  const cardId = `仁德:酒:${source}:${source}:${state.seq}`;
  upsertCard(state, { id: cardId, name: '酒', suit: '', color: '无色', rank: 'A', type: '基本牌' });
  await runUseFlow(state, source, cardId, [source], '酒', { virtual: true });
  removeCard(state, cardId);
}

const OPTIONS: RendeOptions = {
  skillName: '界仁德',
  description:
    '出牌阶段:每名角色限一次,将任意张手牌交给一名其他角色;本阶段给出第二张时,可视为使用一张基本牌',
  mountTitle: '界仁德：选择要送出的手牌和目标角色(每名角色每回合限一次)',
  crossGuardKey: RENDE_BASIC_USED_KEY,
  extraValidate: (state, ownerId, normalized) => {
    // 界仁德:每次只能交给一名角色 + 本回合未交给过该角色(每名角色每回合限一次)
    const self = state.players[ownerId];
    const distinctTargets = new Set(normalized.map((t) => t.target));
    const singleTarget = distinctTargets.size === 1;
    const givenTargets = Array.isArray(self.vars[GIVEN_TARGETS_KEY])
      ? (self.vars[GIVEN_TARGETS_KEY] as number[])
      : [];
    const notGivenBefore = !givenTargets.includes(normalized[0].target);
    return singleTarget && notGivenBefore;
  },
  afterGive: async (state, from, targets, shouldOfferBasic) => {
    const self = state.players[from];
    // 记录已给目标(本回合不能再给),并同步投影到 view(客户端 targetFilter 读 turnUsage)
    const givenTargets = Array.isArray(self.vars[GIVEN_TARGETS_KEY])
      ? (self.vars[GIVEN_TARGETS_KEY] as number[])
      : [];
    for (const t of targets) {
      if (!givenTargets.includes(t.target)) givenTargets.push(t.target);
    }
    self.vars[GIVEN_TARGETS_KEY] = givenTargets;
    await projectTurnUsage(state, from, GIVEN_TARGETS_KEY, givenTargets);

    // 界仁德核心新增:本阶段首次给出第二张 → 询问视为使用基本牌
    if (!shouldOfferBasic) return;
    // 标记本阶段已触发(防重入;每名角色每回合限一次给牌 + 一次询问)
    self.vars[RENDE_BASIC_USED_KEY] = true;

    // 步骤1:询问选择基本牌类型(杀/桃/酒,或不使用;未回应 → 不使用)
    const picked = optionOf(
      await askResponse(state, CHOICE_RT, from, {
        prompt: {
          type: 'chooseOption',
          title: '界仁德:视为使用一张基本牌?',
          options: [
            { value: '杀', label: '杀' },
            { value: '桃', label: '桃' },
            { value: '酒', label: '酒' },
            { value: '不使用', label: '不使用' },
          ],
        },
        defaultChoice: '不使用',
        timeout: TIMEOUT_SEC.respondDefault,
      }),
    );
    const choice = picked === '杀' || picked === '桃' || picked === '酒' ? picked : '不使用';

    if (choice === '杀') {
      // 须尊重出杀次数限制:已达上限则不发起目标询问
      if (!canSlash(state, from)) {
        // 已达上限:不使用,直接结束(不计为已使用次数)
      } else {
        const slashTarget = await askChooseTarget(state, TARGET_RT, from, {
          title: '界仁德:选择【杀】的目标(攻击范围内一名其他角色)',
          filter: (_view: GameView, t: number) =>
            t !== from &&
            state.players[t]?.alive === true &&
            inAttackRange(state, from, t),
          timeout: TIMEOUT_SEC.respondDefault,
        });
        if (typeof slashTarget === 'number' && state.players[slashTarget]?.alive) {
          // 出杀次数累加已由 runVirtualSlash 的 charge 计费负责
          await runVirtualSlash(state, from, slashTarget, { prefix: '仁德', charge: true });
        }
      }
    } else if (choice === '桃') {
      // 桃:目标须已受伤(任意已受伤角色,含自己)
      const peachTarget = await askChooseTarget(state, TARGET_RT, from, {
        title: '界仁德:选择【桃】的目标(一名已受伤角色,可对自己)',
        filter: (_view: GameView, t: number) => {
          const tp = state.players[t];
          return !!tp?.alive && tp.health < tp.maxHealth;
        },
        timeout: TIMEOUT_SEC.respondDefault,
      });
      if (typeof peachTarget === 'number' && state.players[peachTarget]?.alive) {
        await virtualPeach(state, from, peachTarget);
      }
    } else if (choice === '酒') {
      // 酒增伤(使用方法Ⅰ)每回合限一次:已用过且无"酒/无次数限制"豁免则不使用
      // (与 杀 的 canSlash 预检对称;canUseWine 同款判定)。否则视为使用一张酒。
      if (
        usedThisTurn(state, from, '酒') &&
        !state.players[from]?.tags.includes(JIU_UNLIMITED_KEY)
      ) {
        // 本回合已用酒增伤:不使用,直接结束
      } else {
        await virtualWine(state, from);
      }
    }
    // choice === '不使用' / 超时 → 不使用,直接结束
  },
  extraInit: (state, skillId, ownerId) => {
    // ── respond:处理界仁德视为使用基本牌的 choice/target 询问 ──
    registerAction(
      state,
      skillId,
      ownerId,
      'respond',
      (s: GameState): string | null =>
        requireRequestType(s, ownerId, [CHOICE_RT, TARGET_RT], {
          mismatchError: '当前不是仁德询问',
        }).error,
      // execute 无效果:所选基本牌 / 目标由 dispatch 写入等待型 atom 的 result,afterGive 直接读
      async () => {},
    );
  },
  extraMount: (api) => {
    defineConfirmAction(api, 'respond', {
      label: '界仁德',
      title: '界仁德',
      style: 'default',
    });
  },
};

const rende = createRendeSkill(OPTIONS);

export const { createSkill, onInit } = rende;

/** 在工厂注册的 distribute use 动作上注入「本回合已给过的目标不可再选」targetFilter,
 *  与 extraValidate 同源(读投影 key);其余 action(respond confirm 等)原样转发。 */
export function onMount(skill: Skill, api: FrontendAPI): void {
  const wrappedApi: FrontendAPI = {
    ...api,
    defineAction(actionType, opts, skillIdOverride) {
      if (
        actionType === 'use' &&
        opts.prompt.type === 'distribute'
      ) {
        api.defineAction(
          actionType,
          {
            ...opts,
            prompt: {
              ...opts.prompt,
              // 界仁德「每次只能交给一名角色」:枚举器/浏览器分配面板读同一上限
              maxTargets: 1,
              targetFilter: (view, target) =>
                !isGivenTargetView(view, skill.ownerId, target),
            },
          },
          skillIdOverride,
        );
        return;
      }
      api.defineAction(actionType, opts, skillIdOverride);
    },
  };
  rende.onMount(skill, wrappedApi);
}

export default { createSkill, onInit, onMount } satisfies SkillModule;

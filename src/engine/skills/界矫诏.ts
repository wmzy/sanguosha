// 界矫诏(界郭皇后·转化技,OL 界限突破官方逐字):
//   出牌阶段限一次,你可将一张牌当本轮未有角色使用过的基本或普通锦囊牌使用。
//
// 界限突破(相对标矫诏 郭皇后):
//   1. 标矫诏:展示一张手牌,令距离最近的角色声明一种基本牌,本回合展示牌当声明牌使用
//      (被动声明、限基本牌、限最近角色、不能对自己使用)。
//   2. 界矫诏:玩家自主声明一种"本轮未有角色使用过的"基本或普通锦囊牌,转化后使用
//      (主动声明、含普通锦囊、范围放宽为本轮未使用)。
//
// 实现要点(模型同武圣——preceding 转化 + 主 use):
//   - transform action: 入参 cardId(原牌)+ outputName(目标牌名)
//   - validate: 自己回合 + 出牌阶段 + 无 pending + 限一次/回合 + outputName 合法 +
//     outputName 不在本轮已用牌名集合 + 原牌在手牌
//   - execute: 当作 atom 创建影子卡(shadowId=${cardId}#界矫诏,工厂 registerTransformAction
//     统一构造;限一次标记在 beforeExecute 同步设 vars)
//   - rollback: 主 action validate 失败时撤销转化(工厂删影子 + extraRollback 清限一次标记,
//     手牌由 dispatch 快照还原)
//   - 限一次: player.vars['界矫诏/usedThisTurn'](后缀 /usedThisTurn 由「回合结束」atom 自动清空)
//   - 本轮已用牌名: owner 的 tags 携带 `界矫诏/已用牌名/<round>/<牌名>`(PlayerState.tags 恒投影到
//     view.players[].tags——validate 读 state.players[].tags、activeWhen 读 view.players[].tags,
//     两侧同源;新轮 tag 轮次不符自然失效,标记时懒清理旧轮 tag;validate 纯只读无副作用)
//   - 已用牌名追踪: 注册「结算帧入栈」after hook——任何玩家 push 任何 frame(skillId 为
//     基本牌/普通锦囊牌名)时,经 `加标签` atom 追加(Set 语义,防重复)
//
// 命名: 文件名/loader key/character skill name 均为 '界矫诏'(避开标矫诏冲突);
//   内部 Skill.name = '矫诏'(OL 官方技能名,玩家可见)。
//
// 待澄清: 文档未说明"修改矫诏"(殚心)对矫诏的具体效果,故本实现按文档逐字:
//   矫诏效果恒为基础版本,殚心仅做计数(见 界殚心.ts)。
import type { ActionContext, FrontendAPI, GameState, GameView, Json, Skill } from '../types';
import { setPlayerVarUsage } from '../rules/turn-usage';
import { applyAtom } from '../core/apply';
import { registerAfterHook } from '../core/skill';
import { usedThisTurn as usedOncePerTurn } from '../rules/once-per-turn';
import { defaultPlayActive } from '../rules/action-active';
import { engineCanPlayNowReason } from '../util/skillRuntime';
import { TRANSFORM_ACTION_PREFIX } from '../util/declaredActionType';
import { NORMAL_TRICK_NAMES } from './cards/non-delay-tricks';
import {
  mountTransformAction,
  registerTransformAction,
  type TransformActionOptions,
} from '../util/skillRuntime';
import type { SkillModule } from '../types';

const SKILL_ID = '界矫诏';
const DISPLAY_NAME = '矫诏';

/** 本回合是否已用过矫诏(限一次)。后缀 /usedThisTurn 由「回合结束」atom 自动清空。 */
const USED_KEY = `${SKILL_ID}/usedThisTurn`;
/** 本轮已用牌名的 tag 前缀:`${SKILL_ID}/已用牌名/<round>/<牌名>`。
 *  轮次编码进 tag → 新轮旧 tag 自然失效(无需懒重置);tags 恒投影到 view,
 *  validate(state.tags) 与 activeWhen(view.tags) 同一份数据。 */
const USED_TAG_PREFIX = `${SKILL_ID}/已用牌名/`;

function usedNameTag(round: number, name: string): string {
  return `${USED_TAG_PREFIX}${round}/${name}`;
}

/** 本轮该牌名是否已有角色使用过(引擎侧:读 owner 的 tags,纯只读)。 */
function usedThisRound(state: GameState, ownerId: number, name: string): boolean {
  return state.players[ownerId]?.tags.includes(usedNameTag(state.turn.round, name)) ?? false;
}

/** 本轮该牌名是否已有角色使用过(view 侧:与 validate 同一份 tag,供 activeWhen)。 */
function usedThisRoundInView(view: GameView, ownerId: number, name: string): boolean {
  return view.players[ownerId]?.tags?.includes(usedNameTag(view.turn.round, name)) ?? false;
}

/**
 * 矫诏可声明的目标牌名(基本牌 + 普通锦囊)——技能自身的有意子集,由单一来源派生:
 *   - 普通锦囊 = skills/cards/non-delay-tricks.ts 的 NORMAL_TRICK_NAMES
 *     (非延时锦囊 12 张 − 响应锦囊·无懈可击 − 延时锦囊 乐不思蜀/兵粮寸断/闪电);
 *   - 基本牌仅 杀/桃/酒(排除闪:闪 timing='生效前',纯回应牌,无 use action,
 *     不能主动"使用");装备牌不在声明范围。
 */
const ALLOWED_NAMES: ReadonlySet<string> = new Set(['杀', '桃', '酒', ...NORMAL_TRICK_NAMES]);

export function createSkill(id: string, ownerId: number): Skill {
  return {
    id,
    ownerId,
    name: DISPLAY_NAME,
    description: '出牌阶段限一次,你可将一张牌当本轮未有角色使用过的基本或普通锦囊牌使用',
  };
}

/** 标记一个牌名为本轮已用(Set 语义,防重复),并懒清理旧轮遗留 tag。
 *  经 加标签/去标签 atom 写入(同步快路径:第一个 await 前生效并投影到 view)。 */
async function markUsedName(state: GameState, ownerId: number, name: string): Promise<void> {
  if (!ALLOWED_NAMES.has(name)) return;
  const self = state.players[ownerId];
  if (!self) return;
  const round = state.turn.round;
  const currentPrefix = `${USED_TAG_PREFIX}${round}/`;
  for (const tag of self.tags.filter(
    (t) => t.startsWith(USED_TAG_PREFIX) && !t.startsWith(currentPrefix),
  )) {
    await applyAtom(state, { type: '去标签', player: ownerId, tag });
  }
  const tag = usedNameTag(round, name);
  if (!self.tags.includes(tag)) {
    await applyAtom(state, { type: '加标签', player: ownerId, tag });
  }
}

/** 本回合是否已用过矫诏(rules/once-per-turn 共享版,键 = `${SKILL_ID}/usedThisTurn`)。 */
function usedJiaozhaoThisTurn(state: GameState, ownerId: number): boolean {
  return usedOncePerTurn(state, ownerId, SKILL_ID);
}

/** 每个声明牌名的 transform 五件套工厂配置(actionType=`transform:<牌名>`)。 */
function transformOptionsFor(outputName: string): TransformActionOptions {
  return {
    outputName,
    actionType: `${TRANSFORM_ACTION_PREFIX}${outputName}`,
    // 产出牌此刻不可主动使用(如【桃】自己未受伤)时 validate 拒绝(与枚举器同源,纯只读)
    requireProducedUsable: true,
    validate: (st: GameState, ownerId: number, params: Record<string, Json>): string | null => {
      const playError = engineCanPlayNowReason(st, ownerId);
      if (playError) return playError;
      if (usedJiaozhaoThisTurn(st, ownerId)) return '本回合已使用过矫诏';
      const self = st.players[ownerId];

      const cardId = params.cardId as string | undefined;
      if (typeof cardId !== 'string') return '需要选择一张牌';
      if (!self.hand.includes(cardId)) return '牌不在手牌中';
      if (usedThisRound(st, ownerId, outputName)) return `本轮已有角色使用过【${outputName}】`;
      return null;
    },
    // 限一次标记:同步设 vars(防 dispatch 重入)+ 回合用量 atom 投影 view(前端禁用按钮)。
    // 必须在第一个 await 之前设置(见制衡.ts 注释);setPlayerVarUsage 内部先写 vars 再 await。
    beforeExecute: async (st: GameState, ownerId: number) => {
      await setPlayerVarUsage(st, ownerId, USED_KEY, true);
    },
    // rollback 追加:撤销限一次标记(transform 失败 → 矫诏算作未用;
    // 删影子/手牌还原由工厂 + dispatch 快照处理)
    extraRollback: (st: GameState, ownerId: number) => {
      delete st.players[ownerId]?.vars[USED_KEY];
    },
    // 每个声明牌名一个 action(与客户端按钮一一对应):点哪个按钮 = 声明哪张牌,
    // 产出牌名由 transform 回调固定返回该牌名。仅当本轮该牌名尚未被使用过时激活
    // (与后端 validate 的「本轮已有角色使用过【X】」同源,避免按钮点了被拒)。
    // (旧实现只有一个无 transform 回调的 'transform' action,浏览器提交缺 outputName、
    //  无头枚举直接跳过 → 该技能在任何真实客户端都不可发动。)
    mount: {
      label: `${DISPLAY_NAME}·${outputName}`,
      style: 'primary',
      prompt: {
        type: 'useCard',
        title: `矫诏:将一张牌当【${outputName}】使用`,
        description: '出牌阶段限一次;转化后按声明的牌正常结算',
        cardFilter: { filter: () => true, min: 1, max: 1 },
      },
      // 与 validate 同源:本轮该牌名已用(tag 投影)→ 隐藏;产出牌不可主动使用(桃未受伤等)
      // 由 requireProducedUsable 的 activeWhen 包装追加同一判据。
      activeWhen: nameActiveWhen(outputName),
    },
  };
}

export function onInit(skill: Skill, state: GameState): void {
  const ownerId = skill.ownerId;

  // ── transform action: 把手牌转化为影子"声明的牌"(新建 Card 实体,shadowOf 指向原卡)。
  //    作为 preceding 在 <outputName>.use 之前执行。<outputName>.validate 读 cardMap[影子id] 通过。
  //    五件套(影子 id 后缀=技能 id '界矫诏'、当作、rollback、defineAction)由工厂统一实现;
  //    每个声明牌名一个 action(actionType=`transform:<牌名>`,与客户端按钮一一对应)。
  for (const outputName of ALLOWED_NAMES) {
    registerTransformAction(state, skill.id, ownerId, transformOptionsFor(outputName));
  }

  // ── 「结算帧入栈」after hook: 任何玩家 push 任何 frame(skillId 为基本/普通锦囊)时
  //    自动追加到本轮已用牌名集合。同一 frame 多次触发(Set 语义)不会重复。
  registerAfterHook(state, skill.id, ownerId, '结算帧入栈', async (ctx) => {
    const atom = ctx.atom;
    const name = atom.skillId;
    if (typeof name !== 'string') return;
    if (!ALLOWED_NAMES.has(name)) return;
    await markUsedName(ctx.state, ownerId, name);
  });
}

/** 基础激活:出牌阶段 + 本回合未用过矫诏 + 有手牌(onMount activeWhen 与工厂 mount 共用)。 */
function baseActiveWhen(ctx: ActionContext): boolean {
  if (!defaultPlayActive(ctx)) return false;
  const p = ctx.view.players[ctx.perspectiveIdx];
  if (!p) return false;
  if (p.turnUsage?.[USED_KEY]) return false; // 本回合已用过
  return (p.handCount ?? 0) > 0;
}

/** 声明牌名的按钮需:基础激活 + 本轮该牌名未被使用过(与 validate 同源,tag 投影)。 */
function nameActiveWhen(name: string): (ctx: ActionContext) => boolean {
  return (ctx: ActionContext): boolean =>
    baseActiveWhen(ctx) && !usedThisRoundInView(ctx.view, ctx.perspectiveIdx, name);
}

export function onMount(skill: Skill, api: FrontendAPI) {
  // 每个声明牌名一个 action(与后端 `transform:<牌名>` 一一对应),onMount 声明由工厂统一构造。
  for (const outputName of ALLOWED_NAMES) {
    mountTransformAction(api, skill.id, transformOptionsFor(outputName));
  }
}

export default { createSkill, onInit, onMount } satisfies SkillModule;

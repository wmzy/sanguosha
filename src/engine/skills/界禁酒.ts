// 界禁酒(界高顺·群·锁定技,OL hero/604 界限突破官方逐字):
//   "锁定技，你的【酒】视为点数K的【杀】。其他角色不能于你的回合使用【酒】。"
//
// 与标版 高顺 禁酒(docs/research/武将技能/群雄/高顺.md)对比:
//   - 标版:"你的【酒】视为【杀】"(未指定点数)。
//   - 界版:"你的【酒】视为点数K的【杀】"(显式点数 K,拼点/烈弓等读点数场景更稳定)。
//   - 界版新增"其他角色不能于你的回合使用【酒】"(回合内禁他人酒救援)。
//   两版有差异 + 标版高顺未实现 → 独立界版文件。
//
// 实现要点:
//   - 锁定技,自动生效,无主动询问。
//   - "你的【酒】视为点数K的【杀】":转化技模式(镜像 武圣/酒池)。
//     owner 选一张【酒】手牌 → 点 禁酒 → 提交 preceding=[界禁酒.transform] + 主 action=杀.use。
//     transform 创建影子卡(名=杀,点数=K,影子 id 键 '界禁酒' 与标版隔离)。
//     杀技能零感知界禁酒——它看到的永远是 cardMap 里的一张"杀"(点数 K)。
//     酒的所有原本使用方式(增伤/濒死当桃)依然保留——禁酒只是"额外可用作 K 杀"。
//   - "其他角色不能于你的回合使用【酒】":wrap 其他玩家(非 owner)的 酒.respond action。
//     通过 回合开始 after-hook 延迟执行(registerSkillsFromState 按座次逐个实例化,
//     界禁酒 onInit 时排在其后的玩家的 酒.respond 尚未注册;首个 回合开始 发生在
//     全部技能实例化之后)。遍历所有非 owner 玩家 pid,读出其 酒:pid:respond 原始 entry,
//     重新注册为 wrapped 版:validate 头部检查 state.currentPlayerIndex===ownerId → 拒绝;
//     否则调用原 validate。execute/rollback 原样保留。unload 时恢复原始 entry。
//     主作用场景:owner 回合内他人濒死,无法用 酒 自救(仍可用 桃)。
//
//   - 点数 K:当作 atom 默认继承首张原卡的 rank,本技需强制覆盖为 'K'。
//     applyAtom(当作) 之后经写入口 mutateCard 改影子卡 rank='K'。
//     影子卡是纯数据,原地改它不破坏 invariants(引擎约定:影子卡创建/调整豁免)。
//
// 命名:文件名/loader key/character skill name 均为 '界禁酒'(避开标版潜在冲突);
//   内部 Skill.name = '禁酒'(OL 官方技能名,玩家可见)。
import type {
  Card,
  FrontendAPI,
  GameState,
  GameView,
  HookResult,
  Json,
  Skill,
  SkillModule,
} from '../types';
import {
  registerAction,
  registerAfterHook,
  registerBeforeHook,
  hasBlockingPending,
  findActionEntry,
  registerActionEntry,
} from '../core/skill';
import type { ActionEntry } from '../types';
import { defaultPlayActive, viewCanSlash } from '../rules/action-active';
import { viewCanAttack } from '../rules/viewDistance';
import { mutateCard } from '../core/card-map';
import {
  mountTransformAction,
  registerTransformAction,
  type TransformActionOptions,
} from '../util/skillRuntime';

const _SKILL_ID = '界禁酒';
const DISPLAY_NAME = '禁酒';
/** 影子卡固定点数:K(界版官方逐字"视为点数K的【杀】")。 */
const SHADOW_RANK = 'K';

export function createSkill(id: string, ownerId: number): Skill {
  return {
    id,
    ownerId,
    name: DISPLAY_NAME,
    description:
      '锁定技:你的【酒】视为点数K的【杀】;其他角色不能于你的回合使用【酒】',
    isLocked: true,
  };
}

/** 保存被 wrap 的原始 酒:pid:respond entry,供卸载时恢复。
 *  state-bound WeakMap,key=GameState,value=Map<pid, originalEntry>。 */
const wrappedOriginalsByState = new WeakMap<
  GameState,
  Map<number, ActionEntry>
>();

function getWrappedOriginalsMap(state: GameState): Map<number, ActionEntry> {
  let m = wrappedOriginalsByState.get(state);
  if (!m) {
    m = new Map();
    wrappedOriginalsByState.set(state, m);
  }
  return m;
}

/** transform 五件套工厂配置(酒 → 影子杀;afterExecute 强制点数 K)。 */
const TRANSFORM_OPTIONS: TransformActionOptions = {
  outputName: '杀',
  validate: (st: GameState, ownerId: number, params: Record<string, Json>): string | null => {
    // 锁定技常驻(任意回合);转化需在自己回合 + 无 pending + 存活 + 手牌 + 酒
    const myTurn = st.currentPlayerIndex === ownerId;
    const free = !hasBlockingPending(st);
    const self = st.players[ownerId];
    const selfAlive = self.alive === true;
    const cardId = params.cardId as string;
    const cardIdOk = typeof cardId === 'string';
    const card = cardIdOk ? st.cardMap[cardId] : undefined;
    const cardInHand = cardIdOk && self.hand.includes(cardId);
    const isWine = !!card && card.name === '酒';
    const ok = myTurn && free && selfAlive && cardInHand && isWine;
    return ok ? null : '现在不能使用禁酒';
  },
  // 强制覆盖点数为 K(当作 atom 默认继承首张原卡 rank,界禁酒需固定 K)。
  // 影子卡是纯数据,原地改它不破坏 invariants(引擎约定:影子卡创建/调整豁免)。
  afterExecute: (st: GameState, _ownerId: number, shadowId: string): void => {
    mutateCard(st, shadowId, (shadow) => {
      shadow.rank = SHADOW_RANK;
    });
  },
  mount: {
    label: DISPLAY_NAME,
    style: 'passive',
    prompt: {
      type: 'useCardAndTarget',
      title: '选择一张【酒】当点数K的【杀】使用',
      cardFilter: {
        filter: (c: Card) => c.name === '酒',
        min: 1,
        max: 1,
      },
      targetFilter: {
        min: 1,
        max: 1,
        // 攻击范围检查(转化出的杀同样需距离):filter 仅为前端 UI 提示,后端 杀.use 权威校验
        filter: (view: GameView, t: number) =>
          viewCanAttack(view.players, view.currentPlayerIndex, t),
      },
    },
    activeWhen: (ctx) => {
      const p = ctx.view.players[ctx.perspectiveIdx];
      if (!p?.alive) return false;
      const hasWine = p.hand?.some((c) => c.name === '酒') ?? false;
      if (!hasWine) return false;
      // 转化出的是【杀】,需遵守出杀次数上限(与武圣一致),否则按钮在已用尽杀次数时仍亮起
      return defaultPlayActive(ctx) && viewCanSlash(ctx.view, ctx.perspectiveIdx);
    },
  },
};

export function onInit(skill: Skill, state: GameState): (() => void) | void {
  const ownerId = skill.ownerId;

  // ─── transform action:把【酒】手牌转化为影子"杀"(点数 K)──
  // 五件套(影子 id 后缀=技能 id '界禁酒'、当作、rollback、defineAction)由工厂统一实现;
  // validate 逐字保留原逐条件拒绝文案,afterExecute 强制覆盖点数为 K。
  registerTransformAction(state, skill.id, ownerId, TRANSFORM_OPTIONS);

  // ─── wrap 其他玩家的 酒.respond:owner 回合内禁止他人用酒 ──
  //   酒.respond 由 使用牌 skill 按座次逐个实例化时注册。registerSkillsFromState
  //   按座次+skills 序遍历,界禁酒 onInit 运行时,排在其后的玩家的 酒.respond 尚未
  //   注册 → 直接在 onInit 里 wrap 会漏掉这些玩家。改为延迟到首次 回合开始
  //   after-hook 执行:首个 回合开始 发生在所有技能实例化之后(开局流程),此时
  //   全部 酒.respond 已就绪。after-hook 在每次 回合开始 触发,wrapWineRespond 幂等。
  //   wrap 仅注入 validate 头部检查;execute/rollback 保留原引用(零行为变化)。
  registerAfterHook(
    state,
    skill.id,
    ownerId,
    '回合开始',
    async () => {
      wrapWineRespond(state, ownerId);
    },
  );

  // ─── 求桃候选过滤:owner 回合内被问求桃的其他角色,候选牌排除【酒】──
  //   求桃 prompt.cardFilter.filter(canRescueWith)允许酒自救 → 投影层算出的候选含酒
  //   → 客户端枚举出 酒:respond → 被上面 wrapped validate 拒(禁酒)「枚举出的动作被引擎拒」。
  //   此处 modify 请求回应 atom 的 prompt.cardFilter.filter 去掉酒,与 wrapped validate
  //   共用 isWineForbidden 同源判据。用 modify 而非 cancel:被问者仍可用桃/急救等救援;
  //   若手牌只有酒,getCardResponseMode 按过滤后 filter 判无匹配 → silent(不弹可操作询问)。
  //   以系统 hook(ownerId=-1)注册:hasAlternativeResponse 把「ownerId===target 的
  //   请求回应 before-hook」一律视为替代回应能力 → 挂在 ownerId 下会让 owner 自己被问求桃时
  //   恒走 normal(手牌为空也不 skip,阻塞求桃循环)。本 hook 只改候选 filter,不提供回应牌。
  registerBeforeHook(
    state,
    skill.id,
    -1,
    '请求回应',
    async (ctx): Promise<HookResult | void> => {
      const atom = ctx.atom;
      if (atom.requestType !== '桃/求桃') return;
      const asked = atom.target;
      if (typeof asked !== 'number') return;
      if (!isWineForbidden(ctx.state, ownerId, asked)) return;
      const prompt = atom.prompt;
      if (prompt.type !== 'useCard') return;
      const baseFilter = prompt.cardFilter.filter;
      return {
        kind: 'modify',
        atom: {
          ...atom,
          prompt: {
            ...prompt,
            cardFilter: {
              ...prompt.cardFilter,
              filter: (c: Card) => c.name !== '酒' && (!baseFilter || baseFilter(c)),
            },
          },
        },
      };
    },
  );

  // 卸载时恢复被 wrap 的 酒 entry:这不是注册表注销,不在注册作用域的自动记账范围,
  // 故 onInit 仍返回该清理函数。
  return () => {
    // 恢复所有被 wrap 的原始 酒:pid:respond entry
    const map = getWrappedOriginalsMap(state);
    for (const [, original] of map) {
      registerActionEntry(state, original);
    }
    map.clear();
  };
}

/** 禁酒禁制判据(wrapped validate 与求桃候选过滤同一来源):
 *  owner 的回合内、被问者不是 owner 本人 → 不能使用【酒】。 */
function isWineForbidden(state: GameState, ownerId: number, seat: number): boolean {
  return state.currentPlayerIndex === ownerId && seat !== ownerId;
}

/** 遍历所有非 owner 玩家,wrap 其 酒.respond(幂等)。
 *  wrap 后 validate 头部检查:owner 回合内拒绝他人用酒,否则委托原 validate。 */
function wrapWineRespond(state: GameState, ownerId: number): void {
  for (const p of state.players) {
    if (p.index === ownerId) continue;
    const pid = p.index;
    if (getWrappedOriginalsMap(state).has(pid)) continue;
    const original = findActionEntry(state, '酒', pid, 'respond');
    if (!original) continue;
    getWrappedOriginalsMap(state).set(pid, { ...original });
    const originalValidate = original.validate;
    registerAction(
      state,
      '酒',
      pid,
      'respond',
      (st: GameState, params: Record<string, Json>): string | null => {
        if (isWineForbidden(st, ownerId, pid)) {
          return '禁酒:界高顺的回合内,其他角色不能使用【酒】';
        }
        return originalValidate(st, params);
      },
      original.execute,
      original.rollback,
    );
  }
}

export function onMount(skill: Skill, api: FrontendAPI) {
  // 前端:界禁酒是转化技(酒→杀),与武圣(红→杀)同构。transform action 的 prompt.type
  // 必须是 useCardAndTarget + targetFilter——否则两处前端约定会使其不可用:
  //   - PlayerCardLarge.triggerableActions 过滤 (useCardAndTarget && transform):useCard
  //     不会渲染为可点技能按钮,玩家无法触发禁酒。
  //   - availableActions(AI) 转化枚举要求 prompt.type===useCardAndTarget,否则 cardFilter=null
  //     被跳过,AI 无法构造 preceding + 目标。
  // 前端 UI 流程:选【酒】手牌 → 选目标 → 点禁酒 → 提交 preceding=[界禁酒.transform] + 杀.use。
  mountTransformAction(api, skill.id, TRANSFORM_OPTIONS);
}

export default { createSkill, onInit, onMount } satisfies SkillModule;

// ActionPrompt 类型:前端交互契约(出牌/选目标/分配/选将/选牌/选花色等 prompt)。
// 原 src/engine/types.ts 的 `==================== ActionPrompt ====================` 段。

import type { Card, Faction, Json } from './state';
import type { GameView } from './view';

/** action 激活上下文:传给 activeWhen 谓词,供 action 声明"我什么时候该被激活"。
 *  这是 view 的一个子集——只包含决定激活与否的字段,避免谓词读到过多状态。
 *  语义:前端在渲染前为每个 action 计算 isActive = activeWhen?.(ctx) ?? false,
 *  只有 active 的 action 才渲染为可交互控件(出牌按钮/技能按钮高亮)。
 *  缺省 activeWhen = "出牌阶段且为当前视角回合且无 pending"(最常见的主动出牌场景)。 */
export interface ActionContext {
  /** 当前 view(完整,供谓词按需读取 phase/players/pending 等) */
  view: GameView;
  /** 当前视角座次(看谁;正式模式 = viewer) */
  perspectiveIdx: number;
}

/** action 激活谓词。返回 true = 该 action 在当前上下文下应被激活(渲染为可交互)。 */
export type ActionActiveWhen = (ctx: ActionContext) => boolean;

export type ActionPrompt =
  | UseCardPrompt
  | SelectTargetPrompt
  | UseCardAndTargetPrompt
  | ConfirmPrompt
  | DistributePrompt
  | ChoosePlayerPrompt
  | ChooseCharacterPrompt
  | PickProcessingCardPrompt
  | PickTargetCardPrompt
  | ChooseSuitPrompt
  | ChooseOptionPrompt;

export interface CardFilter {
  filter?: (card: Card) => boolean;
  /** 多卡转化的组合约束(仅多卡 transform 生效):如 乱击/界乱击 要求两张牌同花色。
   *  单卡 filter 无法表达「两张牌之间」的约束,故单独声明;与 filter 同为本地函数
   *  (跨进程序列化时丢失,由引擎 validate 兜底)。
   *  无头枚举(availableActions)据此过滤组合,浏览器据此禁止提交非法组合——
   *  否则客户端会枚举/提交出引擎必拒的动作(AI 反复挑中同一非法组合 → 空转)。 */
  comboFilter?: (cards: Card[]) => boolean;
  /** 可序列化的合法手牌 id 列表(权威,跨进程);filter 为本地冗余,序列化时丢失。
   *  投影层(toViewEvents/buildView)对未显式提供的 prompt 自动跑 filter 计算。
   *  与 ChoosePlayerPrompt.candidates 同构——前端据此重建 cardFilter(成员判断),
   *  解决技能代价弃牌(如 界放权/放权/据守)等 filter 无法跨进程传递的问题。 */
  candidates?: string[];
  /** 原料区域声明(转化技用):声明后原料池**只**取这些区域里满足 filter 的牌
   *  (如解围「装备区的一张牌当【无懈可击】使用」→ ['装备'])。
   *  可序列化字面量数组,过 SSE 无损;缺省 = 旧行为(手牌优先,手牌匹配数不足
   *  min/minCards 时并入装备区)。浏览器候选/点选与无头枚举共用同一判据
   *  (gameViewHelpers.materialPoolCards / materialZoneAllows)。 */
  zones?: Array<'手牌' | '装备'>;
  min: number;
  max: number;
}

/** 目标过滤第 3 参(可选):「正在使用的牌」牌面上下文。
 *  结构同 rules/viewDistance.ts 的 ViewCardContext(types 层不依赖 rules,故内联)。
 *  缺省 = 宽松 UI 提示(per-card 豁免激活即放行);传入 = 严格判据(与引擎
 *  effectiveDistance / inAttackRange 的 cardId 判据同源)。 */
export interface TargetFilterCardContext {
  id?: string;
  suit?: Card['suit'];
  color?: Card['color'];
  rank?: string;
}

export interface TargetFilter {
  min: number;
  max: number;
  filter?: (view: GameView, target: number, card?: TargetFilterCardContext) => boolean;
  /** 权威的可序列化候选，优先于本地 filter；只包含公开座次。 */
  candidates?: number[];
  /** 每次使用必须包含的目标（例如借刀杀人指定的被杀角色）。 */
  required?: number[];
  /** 选中牌关联的权威约束；仅发送给能看到该牌的回应者。 */
  candidatesByCard?: Record<string, number[]>;
  maxByCard?: Record<string, number>;
  /** 是否允许以自己为目标（铁索连环：一至两名角色含自己）。
   *  无 filter 的目标选择默认排除自己；设此 flag 后前端/无头枚举将自己纳入可选目标。 */
  allowSelf?: boolean;
  /** 多槽位目标(语义不同的多个目标,如借刀杀人 A 持武器 + B 在 A 攻击范围)。
   *  有 slots 时 min/max 忽略,前端按槽位顺序渲染,每个槽位独立选择。
   *  ctx.selected 包含已选座次(前序槽位),供后续槽位依赖前序选择。
   *  filter 仅为前端 UI 提示(高亮/禁用),不参与后端 validate。 */
  slots?: Array<{
    label: string;
    candidates?: number[];
    filter?: (view: GameView, target: number, ctx: { selected: number[] }) => boolean;
  }>;
}

export interface UseCardPrompt {
  type: 'useCard';
  title: string;
  description?: string;
  cardFilter: CardFilter;
}
export interface SelectTargetPrompt {
  type: 'selectTarget';
  title: string;
  description?: string;
  targetFilter: TargetFilter;
  /** 提交时除 target 外**必须**附带的参数变体(如强袭的代价 cost:'hp'|'discard')。
   *  数据驱动:枚举层(无头客户端/AI)为「每个变体 × 每个合法目标」生成一个 action,
   *  避免客户端提交缺参被 validate 拒(强袭此前只有 target → 永远被拒)。
   *  缺省 = 无额外参数。 */
  paramVariants?: Array<{
    label: string;
    params: Record<string, Json>;
    /** 该变体额外需要一张满足此过滤的牌(如强袭·弃武器需要一张武器牌),提交时写入
     *  `params.cardId`:浏览器取当前选中的手牌、否则自己的装备区武器;无头枚举按
     *  「每个候选牌 × 每个合法目标」展开。缺省 = 不需要牌。 */
    cardFilter?: (card: Card) => boolean;
  }>;
}
export interface UseCardAndTargetPrompt {
  type: 'useCardAndTarget';
  title: string;
  description?: string;
  cardFilter: CardFilter;
  targetFilter: TargetFilter;
  /** 自动以自己为目标(桃/酒):前端无需手动选目标,直接提交 target=self。 */
  selfTarget?: boolean;
}
export interface ConfirmPrompt {
  type: 'confirm';
  title: string;
  description?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  /** 禁用 confirm 按钮(如界狂骨满血时回复体力无意义)。引擎设置,前端据此 disabled。
   *  引擎层仍接受 choice=true 以防客户端绕过(效果由业务上限截断,无害)。 */
  confirmDisabled?: boolean;
}
export interface DistributePrompt {
  type: 'distribute';
  title: string;
  description?: string;
  /** 分配模式:
   *  - 'allocate'(默认,遗计/仁德):把手牌逐张分配给若干目标,提交 `allocation=[{target,cardIds}]`。
   *  - 'select'(制衡):只选若干张牌,提交 `cardIds=[...]`。
   * 被动 pending(遗计)走 allocate;主动技(仁德/制衡)由 onMount 指定。 */
  mode?: 'allocate' | 'select';
  /** 静态牌列表(遗计 pending 用:引擎摸出的指定两张)。
   *  与 source 二选一:有 cardIds = 静态;有 source = 动态;都没有 = 默认当前视角手牌。 */
  cardIds?: string[];
  /** 动态选牌来源(主动技用,随手牌/装备变化):
   *  - 'hand' 或缺省:当前视角手牌。
   *  - 'handAndEquip':手牌 + 装备区(制衡用)。 */
  source?: 'hand' | 'handAndEquip';
  /** allocate 模式:每个目标最少/最多收几张。默认 1..99。 */
  minPerTarget?: number;
  maxPerTarget?: number;
  /** allocate 模式:可分配的目标角色数上限(缺省不限)。界仁德「每次只能交给一名角色」= 1。
   *  引擎 extraValidate、枚举器与浏览器 distribute 面板读同一个值。 */
  maxTargets?: number;
  /** 总选牌数限制(两种模式通用)。默认 1..99。select 模式主要约束。 */
  minTotal?: number;
  maxTotal?: number;
  /** allocate 模式:是否允许分配给自己(仁德不允许,遗计允许)。默认 true。 */
  allowSelf?: boolean;
  /** allocate 模式:目标合法性过滤(存活/非自己等由前端组合判断)。 */
  targetFilter?: (view: GameView, target: number) => boolean;
  /** select 模式的提交形状:true = `{ top, bottom }` 划分(观星族:选中的牌按点选
   *  顺序置顶,其余观察牌置底),缺省 = `{ cardIds }`(制衡/贯石斧等)。
   *  由引擎显式声明,客户端不得按 requestType 字面量猜(观星/界观星/恂恂 三个
   *  requestType 各不相同,按前缀判断漏两个)。 */
  topBottom?: true;
}
export interface ChoosePlayerPrompt {
  type: 'choosePlayer';
  title: string;
  description?: string;
  min: number;
  max: number;
  /** 可序列化的候选目标座次列表(权威,跨进程);filter 为本地冗余,序列化时丢失。
   *  投影层(toViewEvents/buildView)对未显式提供的 prompt 自动跑 filter 计算。 */
  candidates?: number[];
  filter?: (view: GameView, target: number) => boolean;
}

/** 选将(从候选人中选一个武将) */
export interface ChooseCharacterPrompt {
  type: 'chooseCharacter';
  title: string;
  description?: string;
  /** 可选武将列表 */
  candidates: Array<{ name: string; skills: string[]; baseId?: string }>;
}

/** 选牌面板(五谷丰登:从处理区亮出的 N 张明牌中选一张到手牌)。
 *  使用者可看见全部候选牌,直接点具体 cardId。
 *
 *  respond params: { cardId }
 *  超时默认:选候选列表第一张牌(不放弃选牌机会)。 */
export interface PickProcessingCardPrompt {
  type: 'pickProcessingCard';
  title: string;
  description?: string;
  /** 处理区明牌候选(使用者可见) */
  cards: Array<{ cardId: string; cardName: string; suit: Card['suit']; rank: string }>;
}

/** 选花色(反间:目标从 ♠♥♣♦ 中猜一种花色)。
 *  respond params: { suit: '♠' | '♥' | '♣' | '♦' }。
 *  超时默认:选 ♠(不放弃猜测机会,描述未指定超时行为)。 */
export interface ChooseSuitPrompt {
  type: 'chooseSuit';
  title: string;
  description?: string;
}

/** 选项选择(化身:从多个结构化选项中选一个)。
 *  respond params: { option: value }
 *  超时默认:由各技能的兜底逻辑处理(如 askSelectSkill 的 usable[0])。
 *
 *  武将牌面板:characterCards 附带每张武将牌的可视化数据(势力色+技能列表),
 *  key = option.value(武将名),供前端渲染武将牌选择面板。无 characterCards 时
 *  前端只渲染普通选项按钮列表。 */
export interface ChooseOptionPrompt {
  type: 'chooseOption';
  title: string;
  description?: string;
  options: Array<{
    value: string;
    label: string;
    description?: string;
    /** 选项级激活条件(前端声明,与 action 级 activeWhen 同名同形):返回 false 的选项
     *  不进入可用动作枚举(枚举器跳过该选项,但保留其在 options 中的原始下标作 variantIndex,
     *  与浏览器按钮变体下标同源)。仅 onMount 的 SkillActionDef.prompt 使用,不进 wire。 */
    activeWhen?: (ctx: ActionContext) => boolean;
  }>;
  /** 武将牌可视化数据。key = option.value(武将名) */
  characterCards?: Record<string, { faction: Faction; skills: string[] }>;
}

/** 选牌面板(过河拆桥/顺手牵羊生效后,使用者从目标区域选一张牌)。
 *  流程:选牌 → 选目标(任一区域有牌即合法) → 出牌(不指定具体卡) → 询问无懈 →
 *        本 pending 弹出 → 使用者按区域选具体牌 → respond。
 *
 *  - 装备区/判定区是明牌:使用者可见,直接选具体 cardId。
 *  - 手牌是暗牌:使用者只能凭牌背位置盲选第 K 张 —— 这正是博弈核心:
 *    目标可偷偷调整手牌顺序,使用者根据历史推测规律,目标可反向博弈。
 *
 *  respond params:
 *    { zone: 'equipment', cardId } / { zone: 'judge', cardId } / { zone: 'hand', handIndex }
 *  超时默认:若目标有明牌选第一张明牌,否则盲选 hand[0]。 */
export interface PickTargetCardPrompt {
  type: 'pickTargetCard';
  title: string;
  description?: string;
  /** 被选牌的玩家座次 */
  target: number;
  /** 选牌模式:discard=弃置所选牌(过河拆桥/寒冰剑等),obtain=获得所选牌(顺手牵羊/反馈等)。
   *  界奇才等装备保护技据此判断是否过滤防具/宝物(仅 discard 模式保护)。 */
  mode?: 'discard' | 'obtain';
  /** 装备区明牌候选(使用者可见) */
  equipment: Array<{ slot: string; cardId: string; cardName: string }>;
  /** 判定区明牌候选(使用者可见) */
  judge: Array<{ cardId: string; cardName: string }>;
  /** 手牌张数(盲选用,前端渲染 N 个牌背) */
  handCount: number;
}

/** 所有 prompt 类型的运行时清单(与上方各 interface 的 type 字面量一一对应)。
 *  用途:浏览器(AwaitingPrompt)与无头(availableActions)各自的处理表都声明为
 *  `Record<PromptType, …>`——新增 prompt 类型时两侧同时编译报错,逼出实现;
 *  配一条契约测试断言两侧覆盖表与本体清单完全相等。
 *  ⚠️ 新增/删除 prompt 类型时必须同步本表(它同时是 PromptType 的唯一来源)。 */
export const PROMPT_TYPES = [
  'useCard',
  'selectTarget',
  'useCardAndTarget',
  'confirm',
  'distribute',
  'choosePlayer',
  'chooseCharacter',
  'pickProcessingCard',
  'chooseSuit',
  'chooseOption',
  'pickTargetCard',
] as const;

export type PromptType = (typeof PROMPT_TYPES)[number];

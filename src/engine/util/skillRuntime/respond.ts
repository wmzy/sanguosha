// src/engine/util/skillRuntime/respond.ts — pending 询问与 respond 注册样板。
// (自 util/skillRuntime.ts 按内聚拆出;导出经桶文件 skillRuntime.ts re-export,调用方零改动。)
// 收敛 skills/ 下逐字复制的样板:
//   requireRequestType:respond validate 的「读 pending slot → 断言 请求回应 → 比对 requestType」三连;
//   requireHandCard:respond validate 的「cardId 在手牌 + cardMap 查名」两连(桃/酒 求援族);
//   registerConfirmRespond:confirm 型 respond 注册(validate + 空 execute;结果走等待型 atom 的 result);
//   registerChoiceRespond:confirm 二选一 respond 注册(同上;枚举映射由调用方按 confirmResultOf 派生);
//   confirmResultOf / firstCardIdOf / cardIdsOf / firstTargetOf / optionOf:等待型 atom result 字段读取工具;
//   askConfirm / askResponse:请求回应询问(applyAtom 后读返回值 result,不经 localVars);
//   askChooseTarget:单目标选择询问(askResponse 的 choosePlayer 特化,返回 firstTargetOf(result));
//   askMandatoryCardChoice:强制选牌询问(询问 + 超时兜底 hand.slice);
//   currentRequestType:读座次当前 pending 的 requestType;
//   hasNullifyWindow:无懈可击广播窗口扫描(看破/界看破/解围 转化 validate 共用);
//   blockedByOtherPending:其他阻塞型 pending 扫描(与 hasNullifyWindow 并列,同三技能共用);
//   registerRespondForAllSeats:respond 注册到全部座次的 for 循环样板(鞬出 骨架)。
// 命名:函数/类型英文;业务字面量(atom 类型 '请求回应'/错误文案)保持中文。
import type {
  ActionPrompt,
  GameView,
  GameState,
  Json,
  ParamSchema,
  PendingResult,
  Skill,
} from '../../types';
import { registerAction } from '../../core/skill';
import { applyAtom } from '../../core/apply';
import { firstCardId, firstTarget, normalizeCardIds } from './misc';
import { optional, pBoolean, pObject } from '../paramSchema';

// ────────────────────────── respond validate 样板 ──────────────────────────

export interface RequireRequestTypeOptions {
  /** requestType 不在允许列表时的错误文案 */
  mismatchError: string;
  /** pending slot 缺失时的错误文案(默认 '当前不需要回应') */
  noSlotError?: string;
  /** slot 的 atom 类型不是 请求回应 时的错误文案(默认同 noSlotError) */
  wrongTypeError?: string;
  /** 可选:校验 slot.atom.target 指向该座次(求桃/求杀 等窗口只问本人,
   *  与 杀/桃/闪/借刀杀人 手写的 target 校验同文案)。不符返回统一文案 '不是问你的';
   *  校验先于 类型/requestType 比对(与各技能手写顺序一致)。 */
  ownerCheck?: number;
  /** 可选:精确列表不命中(或列表为空)时的前缀兜底。按序尝试,
   *  首个 atom.requestType.startsWith(prefix) 命中即通过。 */
  requestTypePrefixes?: readonly string[];
}

export type RequestTypeCheck =
  | { error: string; requestType: null }
  | { error: null; requestType: string };

/**
 * respond validate 通用样板:读座次的 pending slot → 断言 atom 为 请求回应 → 比对 requestType。
 * 任一步不满足即返回对应错误文案;全部通过时返回匹配到的 requestType(供后续按类型分支校验参数)。
 *
 * 用法:
 * ```ts
 * const check = requireRequestType(state, ownerId, [CONFIRM_RT, ARRANGE_RT], {
 *   mismatchError: '当前不是恂恂询问',
 * });
 * if (check.error) return check.error;
 * const rt = check.requestType;
 * ```
 *
 * 前缀兜底(requestTypePrefixes)用于「动态拼接 requestType」的询问——
 * 奋激 每个目标一个 rt(`${prefix}/${target}`),无法穷举精确列表:
 * ```ts
 * const check = requireRequestType(state, ownerId, [], {
 *   mismatchError: '当前不是奋激询问',
 *   requestTypePrefixes: ['奋激/confirm'],
 * });
 * ```
 * 精确列表命中优先;列表不命中(或为空)才按序尝试前缀,首个 startsWith 命中
 * 返回实际命中的完整 rt(供 validate/execute 按 rt 分支处理,如 奋激 按 rt 区分目标)。
 */
export function requireRequestType(
  state: GameState,
  seat: number,
  requestTypes: readonly string[],
  opts: RequireRequestTypeOptions,
): RequestTypeCheck {
  const atom = state.pendingSlots.get(seat)?.atom;
  const noSlotError = opts.noSlotError ?? '当前不需要回应';
  if (!atom) return { error: noSlotError, requestType: null };
  if (
    opts.ownerCheck !== undefined &&
    (atom as { target?: number }).target !== opts.ownerCheck
  ) {
    return { error: '不是问你的', requestType: null };
  }
  if (atom.type !== '请求回应') {
    return { error: opts.wrongTypeError ?? noSlotError, requestType: null };
  }
  if (!requestTypes.includes(atom.requestType)) {
    for (const prefix of opts.requestTypePrefixes ?? []) {
      if (atom.requestType.startsWith(prefix)) {
        return { error: null, requestType: atom.requestType };
      }
    }
    return { error: opts.mismatchError, requestType: null };
  }
  return { error: null, requestType: atom.requestType };
}

/**
 * respond validate 的手牌校验样板:cardId 必须在 seatId 的手牌中;传 expectedName 时
 * 再经 cardMap 查名,不符返回 `不是${expectedName}`(与 cards/use-card、cards/validate
 * 的通用查名文案同源)。全部通过返回 null。
 *
 * 收敛 桃/酒/界铁骑/青龙偃月刀 等 respond validate 里重复的:
 * ```ts
 * const self = state.players[ownerId];
 * if (!self.hand.includes(cardId)) return '牌不在手牌中';
 * const card = state.cardMap[cardId];
 * if (card?.name !== '桃') return '不是桃';
 * ```
 * cardId 是否必选(酒 的 'cardId required')/可选(桃 的 `if (cardId)`)由调用方先行判断。
 */
export function requireHandCard(
  state: GameState,
  seatId: number,
  cardId: string,
  expectedName?: string,
): string | null {
  const self = state.players[seatId];
  if (!self?.hand.includes(cardId)) return '牌不在手牌中';
  if (expectedName !== undefined && state.cardMap[cardId]?.name !== expectedName) {
    return `不是${expectedName}`;
  }
  return null;
}

// ────────────────────────── 等待型 atom result 读取工具 ──────────────────────────

/**
 * 等待型 atom(请求回应 等)返回值 result 的 confirm 归一:
 *   - null/undefined(超时/跳过/atom 被取消/无回应)→ null,由调用方按默认值兜底;
 *   - 否则 result.choice === true 或 result.confirmed === true(客户端两种键名形态),
 *     `{}` 等缺省回应 → false(取消)。
 * 替代旧 respond execute 写 localVars[confirmedKey] + 等待方读键的布尔中继。
 */
export function confirmResultOf(result: PendingResult | undefined): boolean | null {
  if (result == null) return null;
  return result.choice === true || result.confirmed === true;
}

/** result 单卡 id:cardIds[0] 优先,回落单数 cardId;未回应/无 → undefined。 */
export function firstCardIdOf(result: PendingResult | undefined): string | undefined {
  return result == null ? undefined : firstCardId(result);
}

/** result 多卡 id 列表:cardIds 数组优先,回落单数 cardId;未回应/无 → []。 */
export function cardIdsOf(result: PendingResult | undefined): string[] {
  return result == null ? [] : normalizeCardIds(result);
}

/** result 单目标座次:targets[0] 优先,回落单数 target;未回应/无 → undefined。 */
export function firstTargetOf(result: PendingResult | undefined): number | undefined {
  return result == null ? undefined : firstTarget(result);
}

/** result 目标座次列表:targets 数组优先(取其中 number),回落单数 target;未回应/无 → []。 */
export function targetsOf(result: PendingResult | undefined): number[] {
  if (result == null) return [];
  if (Array.isArray(result.targets)) {
    return result.targets.filter((t): t is number => typeof t === 'number');
  }
  return typeof result.target === 'number' ? [result.target] : [];
}

/** result 字符串 option(chooseOption 类回应);未回应/无/非字符串 → undefined。 */
export function optionOf(result: PendingResult | undefined): string | undefined {
  const value = result?.option;
  return typeof value === 'string' ? value : undefined;
}

/** result 数字 option(chooseOption / 数字选项回应,数字或数字串);未回应/无/非数 → undefined。 */
export function numberOptionOf(result: PendingResult | undefined): number | undefined {
  const value = result?.option;
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number(value);
    return Number.isFinite(n) ? n : undefined;
  }
  return undefined;
}

// ────────────────────────── confirm 型询问/respond 样板 ──────────────────────────

/** confirm 型 respond 的 params 形状:choice / confirmed 是客户端两种键名形态,都可缺省(缺省 = 取消)。 */
const CONFIRM_PARAMS = pObject({ choice: optional(pBoolean), confirmed: optional(pBoolean) });

/** registerSkillRespond 通过 requestType 校验后的 check(已保证 error 为 null)。 */
export interface MatchedRequestTypeCheck {
  error: null;
  requestType: string;
}

/** registerSkillRespond 可选项。 */
export interface SkillRespondOptions {
  /** 允许的 requestType 列表(传给 requireRequestType 比对)。 */
  requestTypes: readonly string[];
  /** requireRequestType 的错误文案/前缀兜底/ownerCheck 等选项(原样透传)。 */
  checkOptions: RequireRequestTypeOptions;
  /** requestType 校验通过后的业务参数校验;第三参为命中的 check。 */
  validate: (
    state: GameState,
    params: Record<string, Json>,
    check: MatchedRequestTypeCheck,
  ) => string | null;
  /** 可选:回应 execute(缺省空操作;结果仍由 dispatch 写入等待型 atom 的 result)。 */
  execute?: (state: GameState, params: Record<string, Json>) => Promise<void>;
  /** 可选:非 state 副作用清理(同 registerAction)。 */
  rollback?: (state: GameState, params: Record<string, Json>) => void | Promise<void>;
  /** 可选:params 形状声明(同 registerAction)。 */
  paramsSchema?: ParamSchema<unknown>;
}

/**
 * 注册绑定到当前技能实例的 respond action,并把 respond validate 最常见的
 * 「requireRequestType 校验 → if (check.error) return check.error → 按 requestType 分支校验」
 * 收敛成单次声明:
 *   - `requestTypes` + `checkOptions` 由 helper 交给 `requireRequestType`;
 *   - 通过后调用 `validate(state, params, check)`,调用方直接读 `check.requestType`
 *     分支,不必再手写 slot 查询 / 错误早退;
 *   - `execute` 缺省为空操作(结果经等待型 atom 的 `result` 传递,与 registerConfirmRespond 一致)。
 *
 * 仅适用于「所有分支共用同一组 requestTypes 校验且无 execute 副作用」的 respond 形态(绝大多数
 * 技能);需要其他 pending 类型(询问闪/询问杀等)或自定义 execute 的 respond 用 `registerSkillAction`。
 * 返回 unloader(registerAction 原样透传)。
 */
export function registerSkillRespond(
  state: GameState,
  skill: Pick<Skill, 'id' | 'ownerId'>,
  opts: SkillRespondOptions,
): () => void {
  const ownerId = skill.ownerId;
  return registerAction(
    state,
    skill.id,
    ownerId,
    'respond',
    (st, params) => {
      const check = requireRequestType(st, ownerId, opts.requestTypes, opts.checkOptions);
      if (check.error !== null) return check.error;
      return opts.validate(st, params, { error: null, requestType: check.requestType });
    },
    opts.execute ?? (async () => {}),
    opts.rollback,
    opts.paramsSchema,
  );
}

/** registerConfirmRespond 可选项。 */
export interface ConfirmRespondOptions {
  /** requestType 不匹配时的错误文案(默认 `当前不是${skillId}确认`) */
  mismatchError?: string;
  /** pending slot 缺失时的错误文案(默认 '当前不需要回应') */
  noSlotError?: string;
  /** slot 的 atom 类型不是 请求回应 时的错误文案(默认同 noSlotError) */
  wrongTypeError?: string;
}

/**
 * 注册 confirm 型 respond action(单一 confirm 询问):
 *   validate = requireRequestType(单 requestType);
 *   execute  = 空操作——回应参数由 dispatch 在 execute 成功后写入等待型 atom 的
 *   result(choice/confirmed 是客户端两种键名形态,一并接受),等待方经
 *   confirmResultOf(applyAtom 返回值.result) 或 askConfirm 读取。
 * 仅适用于「该 respond 只处理一个 confirm 询问」的形态;confirm 之外还分支
 * 选牌/选人/额外参数校验的 respond(反馈/寒冰剑/界利驭/界强识 模式)不适用,
 * 仍由各技能手写分支。返回 unloader(registerAction 原样透传)。
 */
export function registerConfirmRespond(
  state: GameState,
  skillId: string,
  ownerId: number,
  requestType: string,
  opts: ConfirmRespondOptions = {},
): () => void {
  return registerAction(
    state,
    skillId,
    ownerId,
    'respond',
    (st, _params) =>
      requireRequestType(st, ownerId, [requestType], {
        mismatchError: opts.mismatchError ?? `当前不是${skillId}确认`,
        ...(opts.noSlotError !== undefined ? { noSlotError: opts.noSlotError } : {}),
        ...(opts.wrongTypeError !== undefined ? { wrongTypeError: opts.wrongTypeError } : {}),
      }).error,
    async () => {},
    undefined,
    CONFIRM_PARAMS,
  );
}

/** registerChoiceRespond 可选项。 */
export interface ChoiceRespondOptions {
  /** requestType 不匹配时的错误文案(默认 `当前不是${skillId}选择`) */
  mismatchError?: string;
}

/**
 * 注册「confirm 二选一」respond action(与 registerConfirmRespond 同构):
 *   validate = requireRequestType(单 requestType);
 *   execute  = 空操作——回应参数由 dispatch 写入等待型 atom 的 result,等待方经
 *   confirmResultOf(result) === true 判定确认,再自行映射 true/false 到两个业务枚举值
 * (choice/confirmed 是客户端两种键名形态,一并接受,同 registerConfirmRespond)。
 * 收敛「确认/取消映射到两个枚举值」的注册样板:
 *   勤学/志继 `choice===true ? 'draw' : 'heal'`、崩坏 `? 'maxHealth' : 'health'`。
 * 仅适用于「该 respond 只处理一个 confirm 二选一」的形态;confirm 之外还分支
 * 选牌/选人的 respond(刚烈 双 requestType 分流)不适用,仍由技能手写。
 * 返回 unloader(registerAction 原样透传)。
 */
export function registerChoiceRespond(
  state: GameState,
  skillId: string,
  ownerId: number,
  requestType: string,
  opts: ChoiceRespondOptions = {},
): () => void {
  return registerAction(
    state,
    skillId,
    ownerId,
    'respond',
    (st, _params) =>
      requireRequestType(st, ownerId, [requestType], {
        mismatchError: opts.mismatchError ?? `当前不是${skillId}选择`,
      }).error,
    async () => {},
    undefined,
    CONFIRM_PARAMS,
  );
}

/** askConfirm 可选项(title/文案/超时各技能现状不同,逐字透传,不得统一)。 */
export interface AskConfirmOptions {
  /** prompt.title */
  title: string;
  /** prompt.description(可选) */
  description?: string;
  /** prompt.confirmLabel(可选) */
  confirmLabel?: string;
  /** prompt.cancelLabel(可选) */
  cancelLabel?: string;
  /** 超时/跳过(result 为 null)时的默认选择。请求回应.onTimeout 不代答 confirm,
   *  超时 → result=null → 按本值兜底(defaultChoice === true 才为 true)。 */
  defaultChoice?: boolean;
  /** 超时秒数(各技能不同:再起/反馈/寒冰剑/界利驭 10、克己/界强识 15、博图 20) */
  timeout?: number;
}

/**
 * confirm 型询问:applyAtom(请求回应,confirm prompt) → 读等待型 atom 的返回值 result,
 * 经 confirmResultOf 归一为 boolean(超时/跳过 result=null 按 defaultChoice 兜底;
 * `{}` 等无 choice/confirmed 的回应视为取消)。
 * 跨函数记忆(如 屯田「判定牌生效后」hook 需知是否确认)由调用方存入 player.vars
 * 或帧参数,不得再经 localVars 中继。
 */
export async function askConfirm(
  state: GameState,
  requestType: string,
  target: number,
  opts: AskConfirmOptions,
): Promise<boolean> {
  const applied = await applyAtom(state, {
    type: '请求回应',
    requestType,
    target,
    prompt: {
      type: 'confirm',
      title: opts.title,
      ...(opts.description !== undefined ? { description: opts.description } : {}),
      ...(opts.confirmLabel !== undefined ? { confirmLabel: opts.confirmLabel } : {}),
      ...(opts.cancelLabel !== undefined ? { cancelLabel: opts.cancelLabel } : {}),
    },
    ...(opts.defaultChoice !== undefined ? { defaultChoice: opts.defaultChoice } : {}),
    ...(opts.timeout !== undefined ? { timeout: opts.timeout } : {}),
  });
  return confirmResultOf(applied?.result) ?? (opts.defaultChoice === true);
}

/** askActivationConfirm 可选项:标准「发动/不发动」询问的默认值可被显式覆盖。 */
export type ActivationConfirmOptions = Omit<
  AskConfirmOptions,
  'confirmLabel' | 'cancelLabel' | 'defaultChoice'
> & {
  confirmLabel?: string;
  cancelLabel?: string;
  defaultChoice?: boolean;
};

/**
 * 标准「是否发动」confirm 询问:缺省 `confirmLabel='发动'`、`cancelLabel='不发动'`、
 * `defaultChoice=false`(超时/跳过视为不发动),其余 title/description/timeout 等由调用方传入。
 * 收敛 skills/ 下反复手写的三行固定选项;需要不同按钮文案/默认值时显式覆盖。
 */
export async function askActivationConfirm(
  state: GameState,
  requestType: string,
  target: number,
  opts: ActivationConfirmOptions,
): Promise<boolean> {
  return askConfirm(state, requestType, target, {
    confirmLabel: '发动',
    cancelLabel: '不发动',
    defaultChoice: false,
    ...opts,
  });
}

// ────────────────────────── 请求回应通用三段式 ──────────────────────────

export interface AskResponseOptions {
  /** prompt(必填;type 由调用方决定:useCard/choosePlayer/chooseOption/…) */
  prompt: ActionPrompt;
  /** 超时秒数;缺省不注入 → 请求回应 atom 默认(30,无懈可击 10) */
  timeout?: number;
  /** 超时/跳过的缺省回应(透传 atom defaultChoice) */
  defaultChoice?: Json;
  /** 强制型询问(前端隐藏"不回应"按钮;headless 不生成 skip)。弃牌/给牌义务型选用。 */
  mandatory?: boolean;
}

/** 请求回应询问:applyAtom({type:'请求回应',…}) 后返回等待型 atom 的返回值 result
 *  (dispatch 在 respond execute 成功后写入的回应参数;超时/跳过/取消为 null)。
 *  respond execute 不再写 localVars 结果键,调用方用 confirmResultOf /
 *  firstCardIdOf / cardIdsOf / firstTargetOf / optionOf 读取字段
 *  (界弓骑选目标、界荐言声明/选目标、放权弃牌/选额外目标、化身 选项等)。 */
export async function askResponse(
  state: GameState,
  requestType: string,
  target: number,
  opts: AskResponseOptions,
): Promise<PendingResult> {
  const applied = await applyAtom(state, {
    type: '请求回应',
    requestType,
    target,
    prompt: opts.prompt,
    ...(opts.mandatory !== undefined ? { mandatory: opts.mandatory } : {}),
    ...(opts.defaultChoice !== undefined ? { defaultChoice: opts.defaultChoice } : {}),
    ...(opts.timeout !== undefined ? { timeout: opts.timeout } : {}),
  });
  return applied?.result ?? null;
}

// ────────────────────────── 单目标选择询问 ──────────────────────────

/** askChooseTarget 可选项。 */
export interface AskChooseTargetOptions {
  /** prompt.title */
  title: string;
  /** prompt.filter(可选;choosePlayer 目标合法性投影,与引擎 validate 同判据) */
  filter?: (view: GameView, t: number) => boolean;
  /** 选择数下限(缺省 1) */
  min?: number;
  /** 选择数上限(缺省 1) */
  max?: number;
  /** 超时秒数;缺省不注入 → 请求回应 atom 默认 */
  timeout?: number;
  /** 超时/跳过的缺省回应(透传 atom defaultChoice) */
  defaultChoice?: Json;
}

/** 单目标选择询问(askResponse 的 choosePlayer 特化):applyAtom(请求回应,choosePlayer prompt)
 * → 从返回值 result 读 firstTargetOf(result),返回选中的座次号(未回应为 undefined)。
 *  respond execute 不再写 localVars;调用方技能自己的 respond 只需保留 validate,
 *  execute 可为空操作(回应参数由 dispatch 写入等待型 atom 的 result)。
 *  多目标(读 targets 数组)/超时兜底 -1 等变体不要用本 helper,仍由各技能手写。 */
export async function askChooseTarget(
  state: GameState,
  requestType: string,
  ownerId: number,
  opts: AskChooseTargetOptions,
): Promise<number | undefined> {
  const result = await askResponse(state, requestType, ownerId, {
    prompt: {
      type: 'choosePlayer',
      title: opts.title,
      min: opts.min ?? 1,
      max: opts.max ?? 1,
      ...(opts.filter ? { filter: opts.filter } : {}),
    },
    ...(opts.defaultChoice !== undefined ? { defaultChoice: opts.defaultChoice } : {}),
    ...(opts.timeout !== undefined ? { timeout: opts.timeout } : {}),
  });
  return firstTargetOf(result);
}

// ────────────────────────── 强制选牌询问(弃牌/给牌义务) ──────────────────────────

export interface MandatoryCardChoiceOptions {
  /** 选牌数(prompt cardFilter min=max)与超时兜底张数。 */
  count: number;
  /** prompt.title */
  title: string;
  /** 超时秒数(各技能现状 15/20/30,逐字透传;缺省走 请求回应 atom 默认 30)。 */
  timeout?: number;
}

/** 强制选牌询问:applyAtom(请求回应,useCard prompt,mandatory=true,filter 恒真,
 * min=max=count)→ 从返回值 result 读 cardIdsOf(result) → 超时/空回应兜底
 * hand.slice(0, count)(不放弃选牌义务;请求回应.onTimeout 对 mandatory 不处理,
 * 由本函数统一兜底)。
 *  仅做「询问 + 兜底」,返回选中的 cardIds;后续 atom 由调用方执行——弃置(英魂/进趋/
 * 界自守 等)、给予(好施)、voluntary 代价弃置(缔盟)语义各异,不收敛。
 *  回应合法性(cardIds 均在手牌、张数恰为 count、无重复)由各技能自己的 respond
 * validate 保证;兜底条件按「结果为空」判定,与可达路径上的原逐站点行为等价。 */
export async function askMandatoryCardChoice(
  state: GameState,
  requestType: string,
  target: number,
  opts: MandatoryCardChoiceOptions,
): Promise<string[]> {
  const result = await askResponse(state, requestType, target, {
    prompt: {
      type: 'useCard',
      title: opts.title,
      cardFilter: { filter: () => true, min: opts.count, max: opts.count },
    },
    mandatory: true,
    ...(opts.timeout !== undefined ? { timeout: opts.timeout } : {}),
  });
  const ids = cardIdsOf(result);
  if (ids.length > 0) return ids;
  return state.players[target]?.hand.slice(0, opts.count) ?? [];
}

// ────────────────────────── pending requestType 读取 ──────────────────────────

/** 当前 pending 的 requestType(类型安全读取)。座次无 pending 时返回 undefined。 */
export function currentRequestType(state: GameState, ownerId: number): string | undefined {
  const slot = state.pendingSlots.get(ownerId);
  if (!slot) return undefined;
  return (slot.atom as { requestType?: string }).requestType;
}

// ────────────────────────── 无懈可击广播窗口 ──────────────────────────

/** 当前是否存在无懈可击广播窗口(玩家可回应):扫描 pendingSlots 找
 *  请求回应 + requestType='无懈可击',广播型(target<0)或精确指向本玩家。
 *  看破/界看破/解围 的转化 validate 与 activeWhen 共用此判据(自 看破.ts 上提)。 */
export function hasNullifyWindow(state: GameState, playerId: number): boolean {
  for (const slot of state.pendingSlots.values()) {
    const atom = slot.atom as { type?: string; requestType?: string; target?: number };
    if (atom.type !== '请求回应') continue;
    if (atom.requestType !== '无懈可击') continue;
    // 广播型(target<0)或精确指向本玩家
    if (typeof atom.target === 'number' && (atom.target < 0 || atom.target === playerId))
      return true;
  }
  return false;
}

/** 是否存在无懈可击窗口之外的阻塞型 pending:扫描 pendingSlots,跳过非阻塞 slot 与
 *  无懈窗口本身(请求回应 + requestType='无懈可击'),其余任一存在即视为阻塞。
 *  与 hasNullifyWindow 并列,同为看破/界看破/解围 转化 validate 的共用判据
 *  (转化不应打断正在进行的结算;无懈窗口是当前响应目标,允许)。 */
export function blockedByOtherPending(state: GameState): boolean {
  for (const slot of state.pendingSlots.values()) {
    const atom = slot.atom as { type?: string; requestType?: string };
    if (!slot.isBlocking) continue;
    if (atom.type === '请求回应' && atom.requestType === '无懈可击') continue;
    return true;
  }
  return false;
}

// ────────────────────── respond 注册到全部座次的 for 循环样板 ──────────────────────

/**
 * 把技能的 respond action 注册到全部座次(每个座次一个 (skillId, seat, 'respond') 键,
 * validate/execute 收到座次号,自行读 pendingSlots.get(seat))。
 * 收敛各技能 onInit 里「for 每个座次 registerAction(...respond...)」的样板
 * (技能可被任意座次的玩家获得,注册须覆盖全部座次)。须在 onInit 注册作用域内调用:
 * 逐座次的注销闭包自动记入该技能实例的卸载清单,本函数不返回 unloader。
 */
export function registerRespondForAllSeats(
  state: GameState,
  skillId: string,
  validate: (
    state: GameState,
    seat: number,
    params: Record<string, Json>,
  ) => string | null,
  execute: (
    state: GameState,
    seat: number,
    params: Record<string, Json>,
  ) => Promise<void>,
  paramsSchema?: ParamSchema<unknown>,
): void {
  for (const p of state.players) {
    const seat = p.index;
    registerAction(
      state,
      skillId,
      seat,
      'respond',
      (st, params) => validate(st, seat, params),
      (st, params) => execute(st, seat, params),
      undefined,
      paramsSchema,
    );
  }
}

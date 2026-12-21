// Skill 类型:技能定义/结算帧/pending slot/registry/事件 envelope。
// 原 src/engine/types.ts 的 Skill/Registry/SkillDef 段(PendingView 已移至 view.ts)。

import type { Card, CardWrapper, GameState, Json } from './state';
import type {
  Atom,
  AtomAfterContext,
  AtomBeforeContext,
  AtomDefinition,
  AtomEffect,
  HookResult,
  ViewEvent,
  ViewEventSplit,
} from './atom';
import type { GameView, PendingView } from './view';
import type { ActionActiveWhen, ActionPrompt } from './prompt';

// ==================== Skill ====================

export interface Skill {
  id: string;
  ownerId: number;
  name: string;
  description: string;
  /** 是否为锁定技/装备技(防具/武器等)——此属性为引擎扩展点提供输入。
   *  用于"非锁定技失效"类效果(suppression provider):为 true 的技能 hook 不被压制。
   *  技能自行声明,引擎不解析描述字符串,避免引擎核心感知技能描述。 */
  isLocked?: boolean;
}

/**
 * 结算帧:execute 本地状态。纯数据——所有状态变更通过顶层函数 applyAtom/pushNotify。
 * 技能通过 pushFrame 创建并压入 settlementStack;技能负责 popFrame 配对弹出。
 *
 * `params` 的两层语义:
 *  - **配置数据**(cardId/targets 等):pushFrame 时初始化,后续只读。
 *  - **可变结算状态**(如 resolvedTargets):允许 mutate 数组元素(引用语义),
 *    用于被动技能在 hook 中修改结算目标。典型:流离在 成为目标 after hook 中
 *    改写 frame.params.resolvedTargets[i],杀在后续结算循环读到新目标。
 *    这种 mutate 绑定在特定帧上,天然支持嵌套(南蛮→杀→流离 各有独立帧),
 *    优于迁到全局 localVars(会被嵌套同名帧覆盖)。
 *  - 不要替换 params 对象本身,只改内部字段。
 *
 * 跨 atom 通信的一般途径是 state 观察(zones/tags/marks/localVars);
 * params 的可变字段是针对"结算目标在 hook 中被改写"这一场景的特设机制。
 */
export interface SettlementFrame {
  skillId: string;
  from: number;
  /** execute 本地参数。pushFrame 时初始化;配置字段只读,resolvedTargets 等可变字段允许 mutate 元素。 */
  params: Record<string, Json>;
  /** 本帧的牌区(替代全局 zones.processing)。牌的进出通过 移动牌 atom({ zone: '处理区' }) 隐式操作栈顶帧的此字段。
   *  嵌套结算时各帧各自独立——天然隔离,无需 find(name) 脆弱区分。 */
  cards: string[];
  /** 本帧对应的牌是否被抵消（闪抵消杀 / 无懈可击抵消锦囊）。
   *  抵消牌（闪/无懈）走 runUseFlow → resolve 时设下层帧(stack[length-2]).cancelled=true。
   *  runSettlementPhase 在询问抵消之后、效果生效之前检查此字段：cancelled → 发被抵消 atom → 跳过 resolve。
   *  多目标锦囊每个目标结算开始时重置为 false（per-target 独立抵消）。 */
  cancelled: boolean;
}

/** Pending 区——等待玩家操作的 slot */
export interface PendingSlot {
  atom: Atom;
  definition: AtomDefinition;
  startTime: number;
  deadline: number;
  /** 实际生效的超时毫秒数(createAndAwaitSlot 据此设 deadline)。用于 buildView 的 totalMs,
   *   与前端进度条口径一致。silent 模式下为 SHORT_DELAY_MS(不走 timeoutSec)。 */
  resolvedTimeoutMs?: number;
  /** 是否为阻塞型 pending。非阻塞型(出牌窗口)不阻止玩家出牌/用技,不计入 hasBlockingPending。 */
  isBlocking: boolean;
  /** 创建时的 state.seq，作为 pending 窗口版本号。
   *  respond 路径用 action.pendingSeq 与此对比：不匹配 = 响应了过期窗口 → 拒绝。
   *  close-reopen 时新 slot 会有新 createdSeq。 */
  createdSeq: number;
  resolve: () => void;
  /** 超时定时器是否已触发(已被 fireTimeout 接管)。dispatch 据 this 丢弃竞态中的用户 action */
  isTimeout: boolean;
  /** 是否已 pause(dispatch 启动 respond execute 前调用)。
   *  buildView 跳过 paused slot——因 respond execute 内部可能创建新 pending slot,
   *  旧 slot 仍在 pendingSlots 但已不再代表当前问询。 */
  isPaused: boolean;
  /** 取消超时定时器(不触发)。dispatch 走用户 action 路径前调用,让 respond execute 独占推进 */
  pause: () => void;
  /** 同一响应窗口的同步占有权。已被其他 dispatch claim、已暂停或已超时时返回 false。 */
  claim?: () => boolean;
  readonly isClaimed?: boolean;
  /** 释放尚未提交的占有权；已 pause 的已提交响应不得释放。 */
  releaseClaim?: () => void;
  /** 内部:由引擎创建 pending 时挂上,供 fireTimeout 立即触发 onTimeout(绕过真实 setTimeout) */
  _fireTimeoutNow?: () => Promise<void>;
  /** 把超时定时器按剩余时长(deadline − 当前相对时间)重挂到 state.clock 当前的时间源。
   *  由 switchClock 在换时钟后调用(core/clock.ts);已超时/已 resolve/已 pause 的 slot 不重挂。
   *  apply.ts 创建的 slot 恒有;测试手搭的字面量 slot 不持有真实定时器,故可缺省。 */
  reschedule?: () => void;
  /** 回应结果:dispatch 在 respond / 主动 action 的 execute **成功后**写入 message.params;
   *  超时、跳过、execute 抛错时保持 undefined。apply 在 slot resolve 后把它写回等待型 atom 的
   *  result,等待方按返回值分支,不再经 state.localVars 中继。 */
  result?: Record<string, Json>;
  /** 广播型 pending 中已放弃回应的玩家集合(skip 机制)。
   *  全员 skip 时提前触发超时,不必等真实定时器。仅广播型 slot 使用。 */
  skippedPlayers?: Set<number>;
}

export interface ClientMessage {
  skillId: string;
  actionType: string;
  ownerId: number;
  params: Record<string, Json>;
  baseSeq: number;
  /** 可选：respond 响应的 pending 窗口 seq。
   *  服务端校验 slot.createdSeq === pendingSeq：不匹配 = 响应了过期窗口 → 拒绝。
   *  主动 action 不带此字段（不影响）。 */
  pendingSeq?: number;
  /**
   * 可选:在主 action 前顺序执行的前置 action 序列(转化类)。
   * dispatch 逐个 validate+execute;主 action validate 失败或 preceding execute 抛错时,
   * dispatch 先逆序调用 preceding 各自可选的 rollback(仅非 state 副作用),再按入口快照
   * 整体还原 state(core/rollback.ts)。典型:武圣转化(红牌→杀) 在 杀.use 之前。
   */
  preceding?: Array<{ skillId: string; actionType: string; params: Record<string, Json> }>;
}

export interface NotifyEvent {
  skillId: string;
  eventType: string;
  data: Json;
  views?: ReadonlyMap<string, Json>;
}

export interface ActionLogEntry {
  id: string;
  timestamp: number;
  message: ClientMessage;
  baseSeq: number;
}
// ==================== 内部 Registry 类型 ====================

/** action params 形状校验结果。 */
export type ParamParseResult<T = Json> = { ok: true; value: T } | { ok: false; reason: string };

/** action params 的声明式形状(组合子见 util/paramSchema.ts)。
 *  dispatch 在 entry.validate 之前运行:形状不对直接拒绝,validate/execute 里的字段断言
 *  (params.cardId as string 等)从此有运行时依据。 */
export interface ParamSchema<T = Json> {
  /** path 是字段路径(根为空串,出错时拼进 reason)。 */
  parse(value: unknown, path: string): ParamParseResult<T>;
}

export interface ActionEntry {
  skillId: string;
  ownerId: number;
  actionType: string;
  /** 可选:params 形状声明,dispatch 先于 validate 运行;缺省只要求是对象。 */
  paramsSchema?: ParamSchema<unknown>;
  /** 验证消息合法性:返回 null 表示通过,返回字符串为错误信息。 */
  validate: (state: GameState, params: Record<string, Json>) => string | null;
  /** 技能 execute:顶层函数式 API。 */
  execute: (state: GameState, params: Record<string, Json>) => Promise<void>;
  /** 可选:仅用于快照覆盖不到的非 state 副作用清理(注册表/技能实例等,典型:解围 重新实例化
   *  被 移除技能 卸载的装备技能)。状态(手牌/装备/cardMap/vars…含顺序)由 dispatch 入口
   *  快照统一还原,不在这里恢复。 */
  rollback?: (state: GameState, params: Record<string, Json>) => void | Promise<void>;
}

/** 注册级守卫:派发器在调用 handler 之前判定,不通过则跳过该 hook(等价于 handler 首行的同名提前 return)。 */
export interface HookGuard {
  /** atom 上代表「事件主体」的字段路径必须等于注册座次 ownerId;字段缺失 = 不匹配。
   *  'from.player' 指 移动牌 的 from.player。 */
  ownerIs?: 'target' | 'source' | 'player' | 'from.player' | 'initiator';
  /** 注册座次(ownerId)必须存活。 */
  requireAlive?: boolean;
}

export interface AtomHookEntry {
  skillId: string;
  ownerId: number;
  atomType: string;
  phase: 'before' | 'after';
  /** 注册级守卫:before/after 派发器经 hookGuardPasses 在调用 handler 前判定,不通过则跳过。 */
  guard?: HookGuard;
  /** before 钩子可返回 HookResult(pass/modify/cancel);after 钩子返回 void */
  handler: (ctx: AtomBeforeContext | AtomAfterContext) => Promise<HookResult | void>;
}

// ==================== SkillDef ====================

/**
 * 旧 BackendAPI(给 onInit 传闭包)已删除。
 * 新版 onInit 签名:`(skill: Skill, state: GameState) => (() => void) | void`。
 * ownerId 从 skill.ownerId 取(座次下标,与 PlayerState.index 一致);
 * skill 内部直接 import { registerAction, registerBeforeHook, registerAfterHook } from '../core/skill'
 * 并调用。
 *
 * onInit 由 lifecycle 在「注册作用域」内执行(runInRegistrationScope):这些注册类 API
 * (action / before·after hook / 判定改判 / 替代回应声明 / provider 注册表)返回的注销闭包
 * 自动记入该技能实例的卸载清单——包括为其它座次或 ownerId=-1 注册的条目;
 * unloadSkillInstance 逆序执行全部闭包。故 onInit 无需(也不应)返回「调用各注销闭包」的 unloader。
 * 返回值只用于「非注册类清理」(取消外部订阅、清定时器等):返回的函数同样追加进卸载清单。
 */
export interface SkillModule {
  createSkill: (id: string, ownerId: number) => Skill;
  onInit?: (skill: Skill, state: GameState) => (() => void) | void;
  /** 声明前端 UI。返回值不被消费(前端 skillActionRegistry 与服务端 bot 都直接调用后丢弃),
   *  api.defineAction 本身也不需要注销——返回 void。 */
  onMount?: (skill: Skill, api: FrontendAPI) => void;
}

export interface FrontendAPI {
  viewer: number;
  onEvent(handler: (event: GameEvent, view: GameView) => void): () => void;
  defineAction(
    actionType: string,
    opts: {
      label: string;
      style?: 'primary' | 'danger' | 'default' | 'passive';
      prompt: ActionPrompt;
      transform?: (card: Card) => CardWrapper;
      /** 激活谓词:声明该 action 何时该被前端渲染为可交互控件。
       *  缺省(undefined)时的语义由前端集中实现:出牌类(use)缺省 = 出牌阶段+当前视角回合+无 pending。
       *  主动技(confirm/distribute/转化)按需声明更宽或更窄的条件。 */
      activeWhen?: ActionActiveWhen;
      /** respond action 服务的 pending requestType(如 '桃/求桃')。
       *  前端据此区分"同种回应的不同 rescue 路径":求桃时桃/酒/急救均可救援,
       *  但各自的 respond action cardFilter 不同,需按此标记合并筛选并路由 skillId。 */
      respondFor?: string;
    },
    /** 可选 skillId 覆盖:默认用 FrontendAPI 实例的 skillId。
     *  使用牌/打出牌 技能按卡名批量注册 UI 时用它指定每张牌的卡名为 skillId,
     *  与 engine 层按卡名注册的 action 对齐。 */
    skillIdOverride?: string,
  ): void;
  playEffect(effect: AtomEffect): void;
}

export type GameEvent =
  | { kind: 'atom'; seq: number; atom: Atom; viewEvents?: ViewEventSplit }
  | {
      kind: 'notify';
      seq: number;
      skillId: string;
      eventType: string;
      data: Json;
      views?: ReadonlyMap<string, Json>;
      pendingViews?: Readonly<Record<string, import('./view').PendingView | null>>;
    };

/** 引擎唯一权威事件源条目。apply 时写入，不可变。
 *  替代旧的模块级 event-stream 单例。
 *  viewSync:不对应任何 Atom 的纯视图同步条目(cardMap 增量,见 view/cardMapSync.ts),
 *  ownerViews 恒空,othersView 对所有 viewer 可见;与 atom 条目一样经 eventsForViewer 投影
 *  为 envelope.view,走 viewReducer。 */
export type AppliedAtomEntry = (
  | { kind: 'atom'; seq: number; timestamp: number; atom: Atom; viewEvents: ViewEventSplit }
  | { kind: 'viewSync'; seq: number; timestamp: number; viewEvents: ViewEventSplit }
  | {
      kind: 'notify';
      seq: number;
      timestamp: number;
      skillId: string;
      eventType: string;
      data: Json;
      views?: ReadonlyMap<string, Json>;
    }
) & { pendingViews?: Readonly<Record<string, PendingView | null>> };

/** 事件 envelope(per-viewer 已分叉)。session 广播用。
 *  从 engine/types 导出避免 engine→server 循环依赖。 */
export interface GameEventEnvelope {
  seq: number;
  /** 事件 timestamp,相对 game startedAt */
  timestamp: number;
  /** atom / viewSync 事件(per-viewer 分叉后的视图事件) */
  view?: ViewEvent;
  /** 通知事件(per-viewer 分叉后的 data) */
  notify?: { skillId: string; eventType: string; data: Json };
  /** This viewer's authoritative pending change at this sequence. */
  pending?: PendingView | null;
}

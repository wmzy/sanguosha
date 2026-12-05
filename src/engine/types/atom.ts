// Atom 类型:原子操作联合类型 + 定义接口 + 视图事件 + 钩子上下文。
// 原 src/engine/types.ts 的 `==================== Atom ====================` 段及 hook 上下文。

import type { DamageType } from './state';
import type { EquipSlot, GameState, Json, Mark, PendingTrick } from './state';
import type { ActionPrompt } from './prompt';
import type { GameView } from './view';
import type { SettlementFrame } from './skill';

/** 回合用量的权威写入位置。省略 key/value 时复用公开投影键值。 */
export interface TurnUsageAuthority {
  scope: 'player' | 'turn';
  key?: string;
  value?: Json;
}

/** Atom 等待配置(pending)。有此字段 = 等待型 atom。apply 流程走完后进 pending 区。
 等待型 atom 不可被取消——必走完(响应/超时)之一(没有 drop 机制)。
 `timeout` 与 `onTimeout` 都是必填,无合理默认值。 */
export interface AtomPending<A = Atom> {
  /** 超时后的行为。**必填**——一个 async 函数,引擎在 slot 超时时调用。
   *  内部可自由编排 applyAtom(支持多步操作),每个 applyAtom 照常走完整 pipeline(hooks 正常触发)。
   *  典型:无副作用 `async () => {}`;自动弃牌 `async (s, a) => { await applyAtom(s, 弃牌atom) }` */
  onTimeout: (state: GameState, atom: A) => Promise<void>;
  /** 前端提示(告诉前端渲染什么 UI) */
  prompt: ActionPrompt;
  /** 超时毫秒。**必填**——无合理默认值,常见值:询问闪/询问杀 15s,请求回应 30s */
  timeout: number;
  /** 是否为阻塞型 pending(需要玩家先回应才能继续)。默认 true。
   *  非阻塞型 pending 表示一个"控制权 token"——玩家可在其期间自由操作(如出牌阶段的 出牌窗口),
   *  出牌/用技的 validate 只检查阻塞型 pending。 */
  isBlocking?: boolean;
  /** 卡牌回应型 atom 的响应可用性预检(在 apply→emit event→after hooks 之后、创建 slot 之前调用)。
   *  - 'skip'       = 立即跳过:不创建 slot、无延时,target 手牌为 0(手牌数本就公开)。
   *  - { delayMs }  = silent:创建短延时 slot(delayMs 固定,不走 timeoutSec 缩放),
   *                   且 toViewEvents/applyView 不向 target 展示可操作 prompt(target 有手牌但无匹配牌)。
   *  - null         = 正常询问(维持现状)。
   *  默认 null。仅 询问闪/询问杀/请求回应(useCard+cardFilter) 实现此字段。 */
  preResolve?: (state: GameState, atom: A) => 'skip' | { delayMs: number } | null;
}

export interface AtomEffect {
  sound?: string;
  animation?: string;
  vfx?: string; // Lottie 特效资源 ID，指向 anim/{id}，可打包替换
  screenEffect?: string;
  particles?: string;
  duration?: number;
  volume?: number;
  blockUntilDone?: boolean;
}

/** 前端视图事件——后端 atom 的前端投影。纯数据，可序列化。
 *  索引签名值类型用 unknown 而非 Json:pending 内含 ActionPrompt
 *  (带函数类型),非纯 Json;各 atom 塞任意字段,前端 applyView 用 as 断言读取。
 *  动画/音效(effect)不下发,前端通过 AtomDefinition.effect 静态查表获取。 */
export interface ViewEvent {
  /** 事件类型（与后端 atom type 一致，可按需别名，如 移动牌→弃牌） */
  type: string;
  /**
   * 原始 atom 类型。当 ViewEvent.type 与 atom.type 不同时设置，
   * 前端据此查找 AtomDefinition.applyView。
   * 相同时省略（前端 fallback 到 type）。
   */
  atomType?: string;
  /** 事件数据（已脱敏，只含前端需要的字段） */
  [key: string]: unknown;
  /** 等待信息（仅等待型 atom） */
  pending?: { startTime: number; deadline: number; prompt: ActionPrompt };
}

/** Per-player 视图分叉——toViewEvents 的返回值。key 是座次下标(引擎只认座次) */
export interface ViewEventSplit {
  /** 指定玩家看到的专属视图事件。值为 null = 该玩家看不到此事件 */
  ownerViews: ReadonlyMap<number, ViewEvent | null>;
  /** 其余玩家看到的通用视图事件。null = 其他人不感知此 atom */
  othersView: ViewEvent | null;
}

export type ZoneLoc =
  | { zone: '牌堆' }
  | { zone: '弃牌堆' }
  | { zone: '手牌'; player: number }
  | { zone: '处理区' };

/** 牌移动的原因(失去原因字段,对齐 出牌流程重设计.md 模块 F)。
 *  由 runMoveCardFlow 透传到 移动到目标区域前/后 时机 atom,供连营/落英/屯田等
 *  「失去牌」类技能区分触发场景(如 reason='弃置' && to='弃牌堆')。
 *  仅在有「失去原因」语义的关键路径(弃置/获得/给予,经 runMoveCardFlow 迁移)
 *  传递 reason;其余移动(手牌→处理区等)reason 为 undefined。 */
export type MoveReason =
  | '使用'
  | '打出'
  | '弃置'
  | '获得'
  | '给予'
  | '交换'
  | '判定'
  | '系统处理';

export type DistanceVarsDelta = { attackMod?: number; defenseMod?: number; attackRange?: number };

export type Atom =
  // 卡牌/资源
  | { type: '摸牌'; player: number; count: number; fromBottom?: boolean }
  | { type: '弃置'; player: number; cardIds: string[]; voluntary?: boolean }
  | { type: '移动牌'; cardId: string; from: ZoneLoc; to: ZoneLoc }
  // 移动牌编排时机标记(对齐 出牌流程重设计.md 模块 F / move.md):事件标记型,
  // validate 恒通过,apply 无副作用,只提供 before/after hook 注册点。由 move-flow.ts 的
  // runMoveCardFlow 在实质移动牌前后依次发出。
  //   移动到目标区域前:纵玄/章武② 可改变目标区域(before-hook modify to)。
  //   移动到目标区域后:连营/伤逝/落英/屯田 等「失去牌」技能(after-hook,按 reason 区分)。
  // reason 为失去原因(弃置/获得/给予 等迁移路径透传;其余移动为 undefined)。
  // 与 移动牌(底层搬运 atom)区分——后者保留为底层操作,无 hook 时机。
  | { type: '移动到目标区域前'; cardId: string; from: ZoneLoc; to: ZoneLoc; reason?: MoveReason }
  | { type: '移动到目标区域后'; cardId: string; from: ZoneLoc; to: ZoneLoc; reason?: MoveReason }
  | { type: '获得'; player: number; cardId: string; from?: number }
  | { type: '给予'; cardId: string; from: number; to: number }
  | { type: '装备'; player: number; cardId: string }
  | { type: '卸下'; player: number; slot: EquipSlot }
  | { type: '重洗' }
  | { type: '整理牌堆'; cards: string[]; topCount?: number; bottomCount?: number }
  // 角色状态
  // 伤害编排时机标记(对齐 出牌流程重设计.md 模块 A / damage.md 8 时机):事件标记型,
  // validate 恒通过,apply 无副作用,只提供 before/after hook 注册点。由 damage-flow.ts 的
  // runDamageFlow 编排函数依次发出(在扣减体力前补发这 7 个时机)。
  // 伤害结算开始时/造成伤害时/受到伤害时 三者的 before-hook 可 modify amount(加伤/减伤),
  // 其 afterApply 把折叠后的最终 amount 回写 state.localVars[DAMAGE_AMOUNT_KEY] 供编排函数读取。
  | { type: '伤害结算开始时'; source: number; target: number; amount: number; cardId?: string; damageType?: DamageType }
  | { type: '造成伤害时'; source: number; target: number; amount: number; cardId?: string; damageType?: DamageType }
  | { type: '受到伤害时'; source: number; target: number; amount: number; cardId?: string; damageType?: DamageType }
  | { type: '造成伤害后'; source: number; target: number; amount: number; cardId?: string; damageType?: DamageType }
  | { type: '受到伤害后'; source: number; target: number; amount: number; cardId?: string; damageType?: DamageType }
  | { type: '伤害结算结束时'; source: number; target: number; amount: number; cardId?: string; damageType?: DamageType }
  | { type: '伤害结算结束后'; source: number; target: number; amount: number; cardId?: string; damageType?: DamageType }
  | { type: '回复体力'; target: number; amount: number; source?: number }
  | { type: '失去体力'; target: number; amount: number }
  // 扣减体力:编排函数 runDecreaseLifeFlow/runDamageFlow 的底层体力扣减 atom(只扣 health,无伤害 hook)。
  // 与 造成伤害 区分:后者是单 atom + before/after hook 的旧伤害入口,A 模块重构时迁移调用方。
  | { type: '扣减体力'; target: number; amount: number }
  // 体力编排时机标记(对齐 decreaselife.md/recoverlife.md/loselife.md):事件标记型,
  // validate 恒通过,apply 无副作用,只提供 before/after hook 注册点。由 life-flow.ts 的编排函数发出。
  | { type: '确定回复数值时'; target: number; amount: number; source?: number }
  | { type: '回复体力后'; target: number; amount: number; source?: number }
  | { type: '失去体力时'; target: number; amount: number }
  | { type: '失去体力后'; target: number; amount: number }
  | { type: '扣减体力前'; target: number; amount: number }
  | { type: '扣减体力时'; target: number; amount: number }
  | { type: '扣减体力后'; target: number; amount: number }
  | { type: '陷入濒死'; target: number }
  // 濒死编排时机标记(对齐 出牌流程重设计.md 模块 C / neardeath.md):事件标记型,
  // validate 恒通过,apply 无副作用,只提供 before/after hook 注册点。由系统规则.runDyingFlow
  // 在濒死流程中发出。陷入濒死 atom 保留为濒死开始的系统通知(不屈/涅槃/伏枥/仁心等 after-hook);
  // 进入濒死状态时 为补益/随势①独立时机(先于求桃,补益可能直接回血化解);
  // 新的濒死状态时 在被救仍濒死时触发(重置响应起点为当前响应者,重新逆时针)。
  | { type: '进入濒死状态时'; target: number }
  | { type: '新的濒死状态时'; target: number }
  // 死亡编排时机标记(对齐 出牌流程重设计.md 模块 B / death.md 5 时机):由 death-flow.ts 的
  // 编排函数 runDeathFlow 在角色死亡时依次发出。亮身份牌前/死亡时/死亡后 为事件标记型
  // (apply 无副作用,只提供 before/after hook 注册点);亮身份牌 apply 揭示身份(view 层);
  // 系统处理牌 为实质 atom——弃手牌/装备入弃牌堆 + alive=false。
  // killer 为致死来源(伤害路径透传;体力致死/自杀为 undefined),供 死亡时/死亡后 的技能读取
  // (断肠移除凶手技能、行殇/界节命等死亡时技)。
  | { type: '亮身份牌前'; player: number }
  | { type: '亮身份牌'; player: number }
  | { type: '死亡时'; player: number; killer?: number }
  | { type: '系统处理牌'; player: number }
  | { type: '死亡后'; player: number; killer?: number }
  // 标记/状态
  // distanceVars: 可选的距离修正 view 同步通道(技能如屯田加田时携带,
  //   applyView 据此同步 view.distanceVars——后端 vars 由技能自行维护)。
  | { type: '加标记'; player: number; mark: Mark; distanceVars?: DistanceVarsDelta }
  | { type: '去标记'; player: number; markId: string; distanceVars?: DistanceVarsDelta }
  | { type: '清过期标记'; player: number }
  | { type: '设横置'; player: number; chained: boolean }
  | { type: '设上限'; player: number; amount: number }
  // 体力上限编排时机标记(由 runSetMaxHealthFlow 在 设上限 后发出):事件标记型,apply 无副作用。
  | { type: '减上限后'; player: number }
  | { type: '加上限后'; player: number }
  // 状态变更编排时机标记(对齐 出牌流程重设计.md 模块 E):事件标记型,validate 恒通过,
  // apply 无副作用,只提供 before/after hook 注册点。由各状态变更编排路径在实质操作后发出。
  //   翻面后:flipFaceDown/flipFaceUp 在 加标签/去标签 后发出(faceDown=true=翻成背面,false=翻回正面)。
  //   横置后:setChain 在 设横置 后发出(chained 携带新状态)。
  //   武将牌明置后/武将牌移除后:暗将机制未引入,暂仅定义(闺秀①②未来消费)。
  //   游戏牌亮出后:牌面公开时机(鹰扬未来消费),暂仅定义。
  | { type: '翻面后'; player: number; faceDown: boolean }
  | { type: '横置后'; player: number; chained: boolean }
  | { type: '武将牌明置后'; player: number }
  | { type: '武将牌移除后'; player: number }
  | { type: '游戏牌亮出后'; player: number; cardId: string }
  | { type: '加标签'; player: number; tag: string }
  | { type: '去标签'; player: number; tag: string }
  // 技能管理
  | { type: '添加技能'; player: number; skillId: string }
  | { type: '移除技能'; player: number; skillId: string }
  // 流程
  | { type: '回合开始'; player: number }
  | { type: '回合结束'; player: number }
  // 回合结束后(game.md「回合结束后」,已离开该角色回合内):事件标记型,apply 无副作用。
  // 由 回合管理 / performSkipTurn 在 回合结束 之后发出(仅当 回合结束 未被 cancel)。
  // 博图/化身② 等技能挂其 after/before-hook;下一家 beginTurn 也挂其 after-hook。
  | { type: '回合结束后'; player: number }
  | { type: '阶段开始'; player: number; phase: string }
  | { type: '阶段结束'; player: number; phase: string }
  // 阶段间时机标记(对齐 出牌流程重设计.md 模块 J / game.md「X阶段与Y阶段间」时机):事件标记型,
  // validate 恒通过,apply 无副作用,只提供 before/after hook 注册点。由 回合管理.ts 的阶段结束
  // after-hook 在 阶段结束 与 阶段开始(next) 之间发出。from/to 为相邻阶段名。
  // before-hook cancel → 不 apply 阶段开始(next),跳过下一阶段(等价于 skipPhase)。
  | { type: '阶段间'; player: number; from: string; to: string }
  | { type: '下一玩家' }
  // 目标
  | { type: '指定目标'; source: number; cardId?: string; target: number }
  | { type: '成为目标'; source: number; cardId?: string; target: number }
  // 使用结算前时机(文档 use.md):事件标记型,apply 无副作用,只提供 hook 注册点
  | { type: '选择目标时'; source: number; cardId: string; targets: number[] }
  | { type: '使用时'; source: number; cardId: string }
  | { type: '指定目标后'; source: number; cardId?: string; target: number }
  | { type: '成为目标后'; source: number; cardId?: string; target: number }
  // 打出结算时机(文档 play.md):事件标记型,apply 无副作用,只提供 hook 注册点
  | { type: '声明打出时'; player: number; cardId: string }
  | { type: '打出牌时'; player: number; cardId: string }
  // 判定
  | { type: '添加延时锦囊'; player: number; trick: PendingTrick }
  | { type: '移除延时锦囊'; player: number; trickName: string }
  // 拼点两步化(对齐 出牌流程重设计.md 模块 G / rankcompare.md):由 rank-flow.ts 的
  // runRankCompareFlow 编排函数依次发出。
  //   拼点扣置:apply 把两张拼点牌从手牌移入处理区(面朝下);toViewEvents 对非扣置者隐藏牌面
  //     (发起方只看到自己的牌,目标方只看到自己的牌,其他人两张都看不到)。
  //   拼点亮出:纯视图事件(apply 无副作用),向全员公开两张拼点牌的牌面。
  //   拼点后:纯标记,after-hook 触发拼点后效果(酣战获杀/纵适获牌 等未来迁移至此)。
  | { type: '拼点扣置'; initiator: number; target: number; initiatorCard: string; targetCard: string }
  | { type: '拼点亮出'; initiator: number; target: number; initiatorCard: string; targetCard: string }
  // 拼点后 携带两张拼点牌 cardId + 结果——在两张牌已入弃牌堆之后发出
  // (钩子读 discardPile 取牌)。供 酣战获杀/纵适获牌 等拼点后效果 hook 读取。
  | { type: '拼点后'; initiator: number; target: number; initiatorCard: string; targetCard: string; result: '赢' | '没赢' }
  // 初始化
  | { type: '抽身份'; playerCount: number; seed: number }
  | {
      type: '选将询问';
      target: number;
      candidates: Array<{ name: string; skills: string[]; baseId?: string }>;
      prompt?: ActionPrompt;
    }
  | {
      type: '并行选将';
      selections: Array<{ target: number; candidates: Array<{ name: string; skills: string[]; baseId?: string }> }>;
    }
  | { type: '分配武将'; target: number; character: string; skills: string[] }
  | {
      type: '亮将';
      /** 选将结束一次性公开全部角色(选将保密策略的收尾广播) */
      assignments: Array<{
        target: number;
        character: string;
        faction?: import('./state').Faction;
        maxHealth: number;
        health: number;
        skills: string[];
      }>;
    }
  | { type: '初始化洗牌'; seed: number }
  | {
      type: '发牌';
      handSize: number;
      /** 额外发牌座次(身份局主公先手补偿:基础规则 1.1.4 主公额外摸 1 张)。 */
      bonusSeat?: number;
      /** 该座次额外发牌张数(仅 bonusSeat 有效,默认 0)。 */
      bonusCount?: number;
    }
  | { type: '判定'; player: number; judgeType: string }
  // 收取判定牌:技能把判定牌移出处理区(记入自身 vars/marks,如屯田的"田")。
  //   与 判定(翻入处理区)对称,两端都有 view 投影(processing 增减)。
  | { type: '收取判定牌'; player: number; cardId: string }
  // 判定编排时机标记(对齐 出牌流程重设计.md 模块 H / judge.md):事件标记型,
  // validate 恒通过,apply 无副作用,只提供 before/after hook 注册点。由 judge-flow.ts 的
  // runJudgeFlow 在判定流程中依次发出。与 判定(底层翻牌 atom)区分——后者保留为底层操作,
  // 其 apply(翻牌)+ afterApply(runJudgeModifiers 改判)+ afterHooks(消费+移弃牌堆)不变。
  //   判定时:判定开始前(咒缚可替换判定牌来源)——已接入 runJudgeFlow。
  //   判定牌生效前/判定牌生效后:判定牌翻开后、生效前后的时机(鬼才/鬼道改判 / 天妒洛神屯田获得)。
  //     当前仅定义,暂不接入编排(与 statechange-timing 的 武将牌明置后 同构——待 hook 迁移再接入)。
  | { type: '判定时'; player: number; judgeType: string }
  | { type: '判定牌生效前'; player: number; judgeType: string; cardId?: string }
  | { type: '判定牌生效后'; player: number; judgeType: string; cardId?: string }
  // 使用结算时机(通用:杀/锦囊等)
  | { type: '检测有效性'; source: number; target: number; cardId: string }
  // 使用结算中时机(use.md):生效前(闪 hook)/生效时(谦逊)/生效后(resolve)/使用结算结束时
  | { type: '生效前'; source: number; target: number; cardId: string }
  | { type: '生效时'; source: number; target: number; cardId: string }
  | { type: '生效后'; source: number; target: number; cardId: string }
  | { type: '使用结算结束时'; source: number; target: number; cardId: string }
  // 使用结算后时机(use.md 使用结算后):事件标记型,validate 恒通过,apply 无副作用。
  // 在所有目标结算完毕后(逐目标 使用结算结束时 之后)、popFrame 之前由 runUseFlow 发出。
  // apply 不做牌移动(沿用 runUseFlow 中既有的 移动牌 调用),只提供 before/after hook 注册点,
  // 供奔袭①等"使用结算结束后"技能挂载。延时锦囊的结算延迟到判定阶段,不在使用时触发此 atom。
  | { type: '使用结算结束后'; source: number; cardId: string }
  | { type: '被抵消'; source: number; target: number; cardId: string }
  // 等待回应
  | { type: '询问闪'; target: number; source: number }
  | { type: '询问杀'; target: number; source: number }
  | {
      type: '请求回应';
      requestType: string;
      target: number;
      prompt: ActionPrompt;
      defaultChoice?: Json;
      timeout?: number;
      /** 仅用于 requestType='无懈可击':本次无懈抵消的目标座次(-1=整体抵消/单目标锦囊,N=全体锦囊的某个目标)。
       * 无懈 respond execute 据此翻转 localVars[`无懈/被抵消/${cancelTarget}`]。 */
      cancelTarget?: number;
      /** 强制型回应(如英魂弃牌):前端隐藏"不回应"按钮 + 走多牌选择 UI,headless 不生成 skip。
       *  超时后由调用方(技能自身)负责 auto-discard。 */
      mandatory?: boolean;
    }
  // 出牌阶段的控制权 token——非阻塞型 pending,表示"当前玩家可自由出牌/用技"。
  // 玩家每次操作都 resolve 它(重建),超时则结束回合。不计入 hasBlockingPending。
  | { type: '出牌窗口'; player: number; timeout?: number }
  // 转化包装:将 N 张手牌当【杀】使用(武圣/丈八蛇矛等通用)
  | { type: '当作'; player: number; cardIds: string[]; shadowId: string; outputName: string; outputDamageType?: '普通' | '火焰' | '雷电' }
  // 结算帧管理(走 atom 管线,保证前后端 settlementStack 同步)
  | { type: '结算帧入栈'; skillId: string; from: number; params?: Record<string, Json> }
  | { type: '结算帧出栈' }
  | { type: '设置帧抵消'; frameIndex: number; cancelled: boolean }
  // 结算帧 params 变更(走 atom,保证前端同步);省略 frameIndex 时操作栈顶。
  | { type: '帧参数赋值'; frameIndex?: number; key: string; value: Json }
  // 回合用量:权威用量与公开投影同时提交,authority 不进入 ViewEvent。
  | { type: '回合用量'; player: number; key: string; value: Json; authority?: TurnUsageAuthority | readonly TurnUsageAuthority[] }
  // 翻牌判定(通用):牌堆顶一张牌置于 player.vars[varsKey] 列表;点数与已有牌重复则移去(进弃牌堆)。
  // 重复判定结果写入 localVars[resultKey]。服务于「翻一张牌作标记,点数去重」型技能(周泰不屈/界不屈)。
  // varsKey=创牌列表的 player.vars 键名(由调用方技能指定,如 '不屈/创牌');
  // resultKey=重复判定结果写入的 localVars 键名(如 '不屈/重复')。
  | { type: '置创牌'; player: number; varsKey: string; resultKey: string }
  // 于吉·蛊惑:扣置一张手牌(面朝下移入弃牌堆暂存),声明为某基本牌。牌的真实身份对其他人隐藏。
  // apply:手牌→弃牌堆(面朝下)+ localVars['蛊惑/扣牌'] 记录 cardId 供后续揭示/给牌/生效。
  | { type: '扣牌'; player: number; cardId: string; declaredName: string }
  // 于吉·蛊惑:翻开(展示)已扣置的牌,向所有人公开其真实身份。纯视图事件,不改 state(牌仍在弃牌堆)。
  | { type: '展示'; player: number; cardId: string }
  // 展示结束:收起前端「粘性展示卡」的纯控制信号(与 展示 对偶)。火攻等流程收尾时广播
  // (使用者已弃牌/不弃/超时/无同花色可弃)——旁观/回放/其他座次没有本地动作,
  // 「不弃/超时」路径后续也无事件可推断收尾,只能靠此事件收卡。无 effect/toViewLog(纯控制信号)。
  | { type: '展示结束'; player: number; cardId: string }
  // 移出至暂存区:把指定玩家的若干牌(手牌/装备)移出游戏,暂存于 target.vars[varsKey]。
  // 通用操作,服务于所有「暂时移出→到时归还」型技能:界谦逊(自身手牌) / 界破军(他人手牌+装备) / 未来的攻心·权计·隐识等。
  // source=操作者(谦逊=自己,破军=徐盛);target=牌主;varsKey=暂存键名(由调用方技能自定义)。
  | { type: '移出至暂存区'; source: number; target: number; cardIds: string[]; varsKey: string }
  // 归还暂存牌:把此前 移出至暂存区 暂存的牌(player.vars[varsKey])归还手牌。
  // 与 移出至暂存区 配对;player 已死亡时牌进弃牌堆。
  | { type: '归还暂存牌'; player: number; varsKey: string };

export interface AtomDefinition<A = unknown> {
  type: string;
  validate(state: GameState, atom: A): string | null;
  apply(state: GameState, atom: A): void;
  /**
   * atom 自身的后处理——在所有技能 after hooks 执行完毕后调用。
   * 用于清理 atom 创建的临时状态(如判定牌从处理区移入弃牌堆)。
   * 与技能 after hooks 区分:这是 atom 定义自身的职责,不是技能 hook。
   */
  afterHooks?(state: GameState, atom: A): void;
  /**
   * atom 自身的「应用后」阶段——在 apply 与视图广播之后、技能 after hooks 之前执行。
   *
   * 用于需要在所有消费方读取 atom 结果前完成的「就地改写」阶段。典型:判定 atom
   * 在此触发改判钩子(鬼才/鬼道),改判完成后消费方(闪电/兵粮寸断等)的 after hook
   * 读到的即为改判后的最终牌。
   *
   * 与 before hooks 区别:before hooks 在 apply 之前、可 cancel/modify atom;afterApply
   * 在 apply 之后、只能就地 mutate state(如改判直接改写结算帧顶牌)。
   * 与技能 after hooks 区别:afterApply 严格先于后者,且承担 atom 级编排职责而非某技能的结算。
   *
   * 可含异步与嵌套 applyAtom(如改判会发起 请求回应 等待玩家)。仅对 apply 能落地、
   * 无 cancel 语义的 atom 有意义;引擎在等待型 atom 的 pending resolve 后也会调用。
   */
  afterApply?(state: GameState, atom: A): Promise<void>;
  pending?: AtomPending<A>;
  /** 并行等待型 atom:声明如何拆分为多个单-target slot。
   *  引擎据此自动拆分,无需硬编码偏序判断。未实现 = 单 target。
   *  返回值中的 slotAtom 作为子 slot 的 atom,会使用自身 type 对应的 def 做 pending。
   *  典型场景:并行选将(拆成 选将询问)。 */
  parallelSplit?: (atom: A) => Array<{ target: number; slotAtom: Atom }>;
  /**
   * 将后端 atom 转换为前端可消费的视图事件。**必填**——不存在「回退为原始 atom
   * 广播」的默认路径:那会把 seed/prompt/手牌等内部字段下发给所有 viewer
   * (2026-11 的 抽身份.seed 泄漏即此路径)。
   *
   * ⚠️ 在 apply 之前调用——此时 state 尚未变更，可以读取即将被消费的数据
   * （如摸牌前读取牌堆顶的牌面信息）。
   *
   * 返回 ViewEventSplit 实现 per-player 信息分级和参数脱敏。
   * ViewEvent 是纯数据（可序列化），不含函数。
   * 不需要视图事件时返回 `broadcast(null)`（= 全员不可见），不要省略本方法。 */
  toViewEvents(state: GameState, atom: A): ViewEventSplit;
  /**
   * 前端视图状态更新。与后端 apply 对称——apply 修改 GameState，applyView 修改 GameView。
   *
   * 前端收到 ViewEvent 后，按 `event.atomType ?? event.type` 查找 AtomDefinition，
   * 调用此函数增量更新 GameView。
   * 未实现 = 前端回退到全量 buildView。
   */
  applyView?(view: GameView, event: ViewEvent): void;
  /** effect 作为 toViewEvents 未实现时的 fallback。 */
  effect?: AtomEffect;
  /**
   * 前端根据 ViewEvent 生成游戏日志条目。纯展示层，不在网络传输中携带。
   * ViewEvent 已含生成日志所需的所有数据（player/target/amount/cardName 等）。
   *
   * event 已经过 toViewEvents 分叉:当前视角能看到的字段（如 owner 的摸牌 cards）
   * 已包含在 event 中。viewer 为当前视角座次，便于进一步判断「我」相关文案。
   * resolveName 把座次映射为玩家名，便于把日志里的目标/来源写成角色名而不是 `P1`。
   * 返回 null 表示该事件不写日志。
   */
  toViewLog?(
    event: ViewEvent,
    viewer: number,
    resolveName?: PlayerNameResolver,
  ): { player: number; text: string } | null;
}

/** 玩家名查询函数:把座次 index 映射为人类可读的名字(如 '刘备' / 'P1' 兜底)。
 *  由 viewReducer/engine-harness 调用方注入,避免 atom 各自在 text 中拼 `P${n}` 等座次号。
 *  返回 undefined 表示名字未知(可回退为 `P${n}`),实现方应容错。 */
export type PlayerNameResolver = (idx: number) => string | undefined;

/**
 * 引擎原子操作管线说明:
 *
 * "操作 gameState 的函数"全部为顶层 export,skill 通过 import 直接调用,
 * 参数显式传 state + 调用参数。例如:`applyAtom(state, atom)` / `pushFrame(state, ...)`。
 */

/**
 * before 钩子对当前 atom 的干预结果。
 * - pass:不干预,管线继续(默认;返回 void 也视为 pass)
 * - modify:修改 atom 参数,管线用新 atom 继续 validate/apply。后续 before 钩子收到修改后的 atom。
 *   典型:藤甲减伤、护甲减伤、酒加伤——叠加生效(座次序)。
 * - cancel:取消当前 atom,不进入 validate/apply/after hooks。
 *   典型:仁王盾黑杀无效、寒冰剑改为弃牌、检测有效性目标无效。后续 before 钩子不再跑。
 *   cancel 是确定性事件:管线推一个 notify 事件让前端感知(非静默)。
 *   调用方可通过 applyAtom 返回值(false)感知 cancel,据此跳过后续逻辑(如杀跳过无效目标)。
 */
export type HookResult = { kind: 'pass' } | { kind: 'modify'; atom: Atom } | { kind: 'cancel' };

/** 所有 atom 类型名的联合(Atom 各成员的 type 字面量)。
 *  供 hook 注册泛型收窄:registerBeforeHook<'造成伤害时'> 让 ctx.atom 收窄到对应形状。 */
export type AtomName = Atom['type'];

/** 按类型名提取对应的 atom 形状。AtomOfName<AtomName> 退化为完整 Atom(默认值,向后兼容)。 */
export type AtomOfName<T extends AtomName> = Extract<Atom, { type: T }>;

/** before 钩子上下文:atom 执行前调用。
 *  泛型 A 收窄 atom 到指定形状;默认 Atom(全联合),向后兼容。
 *  registerBeforeHook 内部用 AtomOfName<T> 把类型名映射为 atom 形状传入。 */
export interface AtomBeforeContext<A extends Atom = Atom> {
  state: GameState;
  atom: A;
  /** 钩子注册时的 ownerId(skill 实例的所属玩家,座次下标) */
  ownerId: number;
  /** 当前结算帧(只读) */
  readonly frame: SettlementFrame;
  /** 当前结算帧 params 的只读快照(回应数据通过 dispatch 注入) */
  readonly params: Record<string, Json>;
}

export interface AtomAfterContext<A extends Atom = Atom> {
  state: GameState;
  atom: A;
  /** 钩子注册时的 ownerId(skill 实例的所属玩家,座次下标) */
  ownerId: number;
  /** 当前结算帧(只读) */
  readonly frame: SettlementFrame;
  /** 当前结算帧 params 的只读快照(回应数据通过 dispatch 注入) */
  readonly params: Record<string, Json>;
}

# CLAUDE.md

## 项目概述

三国杀数字卡牌游戏。React + TypeScript + Hono + Vite。

## 命名规则

> **判断口诀**：先看是不是"业务概念"（玩家/技能/卡牌/装备/状态/游戏事件/业务操作动词）—— 是 → 中文；再看是不是"真正的实现层协议"（仅用于 wire 格式 / 前端 UI 派发 / 通用工具抽象）—— 是 → 保留英文；其余（函数名、变量名、常量名）→ 英文。

### 1. 文件名

- **英文**：`src/engine/skill.ts`、`src/engine/atoms/damage.ts`、`src/server/room.ts`
- **中文允许**（无法翻译的专有名词，或业务概念是中文本身）：
  - 国家（引擎目录用英文）：`src/engine/data/characters/wei.ts`
  - 人名/技能名/卡牌名：`src/engine/skills/雷击.ts`、`src/engine/skills/八卦阵.ts`、`tests/skill-tests/诸葛连弩.test.ts`
  - 文件聚合：`tests/skill-tests/八卦阵.test.ts`

**反例**：`src/engine/skills/leiji.ts`（拼音）、`src/engine/skills/bagua.ts`（拼音）、`src/server/protocol-adapter/pendingToAction.ts`（业务协议适配器用拼音）→ 应为 `雷击.ts` / `八卦阵.ts` / `等待转动作.ts`。
另：`src/shared/characters/魏.ts` 也不应使用——`shared/characters/` 目录已迁到 `src/engine/data/characters/`，且目录按势力（wei/shu/wu/qun）组织而非汉字。

### 2. 函数名 / 变量名 / 常量名 → 英文

实现层标识符一律英文。**注意**：函数名是英文，不代表它 dispatch 的**业务操作字面量**（如 `Atom.type`）也得是英文——`{ type: '摸牌' }` 中 `type` 字段值才是业务操作字面量，遵循 §3 业务概念 → 中文。

**正例**：
```ts
function drawCards(state: GameState, player: string, count: number) { ... }
const initialHandSize = 4;
const MAX_DAMAGE = 3;
const at: Atom = { type: '摸牌', player, count: 2 };   // 函数英文，type 字面量中文
```

**反例**：
```ts
function 摸牌(state, player) { ... }                // 函数名应是英文
const 初始手牌 = 4;                                  // 变量名应是英文
const at: Atom = { type: 'draw', player, count: 2 }; // 字面量应是业务术语中文
```

### 3. 业务概念（业务标识符）→ 中文

覆盖范围：**角色名、技能名、卡牌名、装备名、装备效果名、游戏事件名、状态名、核心操作动词**。这是项目核心数据，参与逻辑判断、UI 展示、存档 key 检索——必须用中文以便玩家识别。"摸牌"/"弃置"/"重铸"/"拼点"/"判定"等三国杀术语翻译成英文泛词会丢失精确度，玩家和技能文案反而看不懂。

**正例**：
```ts
// Skill.id 与 name 一致（中文）
registerSkill({ id: '奸雄', name: '奸雄', ... });
registerSkill({ id: '诸葛连弩', name: '诸葛连弩', ... });
registerSkill({ id: '八卦阵', name: '八卦阵', ... });

// 装备效果类型
type WeaponEffect =
  | { type: '诸葛连弩'; range: number }   // id === 卡名
  | { type: '青釭剑'; ... };

// 业务操作字面量（与玩家熟悉的术语对齐）
const at: Atom = { type: '摸牌', player: ctx.self, count: 2 };
const at2: Atom = { type: '重铸', player: ctx.self, cardIds };
trigger: { event: '受到伤害', source: '角色' };
```

**反例**（已发现的历史违规）：
```ts
// 装备 skill id 全部蹩脚英文
registerSkill({ id: 'unlimitedKills', name: '诸葛连弩', ... });
registerSkill({ id: 'judgeDodge',    name: '八卦阵',   ... });
registerSkill({ id: 'blockBlackKill', name: '仁王盾',  ... });
// 违反"业务概念→中文"。同时去掉 EQUIPMENT_SKILL_MAP 反向映射表，让 id === card.name。

// 武器/防具效果用蹩脚英文
type WeaponEffect =
  | { type: 'unlimitedKills' | 'ignoreArmor' | 'chaseDodge' | 'forceHit' | 'dualWeapon' };
// 应直接用卡名作 type。

// 原子操作 opcode 用英文泛词
{ type: 'draw' | 'damage' | 'heal' | 'discard' | 'moveCard' | 'equip' | 'judge' }
// 应为 '摸牌' | '造成伤害' | '回复体力' | '弃置' | '移动牌' | '装备' | '判定'

// 内部 vars 通用 key
vars['distanceBonus']     // 应为 '马术/距离修正'
vars['skipDraw']          // 应为 '突袭/跳过摸牌'
vars['unlimitedKills']    // 应为 '诸葛连弩/active'
// 通用约定：所有业务 vars 走 "技能名/属性" 命名空间
```

### 4. 类型接口字段名 → 英文结构 key；字段值/业务字面量 → 中文

字段名是结构 key（与 wire/JSON 形状一致），保留英文；承载游戏语义的**字段值**与**业务字面量**用中文。

**正例（与现有代码一致）**：
```ts
export interface PlayerState {
  health: number;           // 字段名英文（结构 key）
  maxHealth: number;
  hand: string[];
  equipment: Partial<Record<EquipSlot, string>>;
  skills: string[];
}

interface ZoneRef {
  zone: '手牌' | '牌堆' | '弃牌堆' | '装备' | '延时锦囊';  // 字段值是业务概念 → 中文
  player?: string;
}

const at: Atom = { type: '摸牌', player: 0, count: 2 };   // 业务字面量 → 中文
```

**反例**：
```ts
interface ZoneRef { zone: 'hand' | 'deck'; }   // 业务值被翻译成英文
const at: Atom = { type: 'draw' };             // 业务字面量被翻译成英文
```

### 5. 真正的实现层协议字段 → 保留英文

只有**纯协议层 / 纯 UI 派发层**才保留英文。判别标准：这个字面量**不对应玩家/技能/卡牌/游戏操作中的任何业务概念**，仅作为底层调度 key 或 CSS 钩子。

**保留英文**：

- **服务端 wire 协议 message type（SSE）**：`ServerMessage.type = 'event' | 'initialView' | 'error' | 'room_joined' | 'room_state' | 'room_list' | 'chat_history' | 'gameOver' | 'game_started' | 'player_joined' | 'player_left' | 'player_disconnected' | 'player_reconnected' | ...`——权威定义见 `src/server/protocol.ts` 的 `ServerMessage`（含 seat_swap/spectator/view_* 等族）。
- **客户端 wire 协议**：上行全部走 REST（`POST /api/rooms/:id/action`、`reorder`、`ready`、`start_game` ……），车身类型见 `src/server/protocol.ts` 的 `ClientMessage`（**不是** WS 消息）。引擎层动作消息是 `src/engine/types/skill.ts` 的 `ClientMessage`（skillId/actionType/ownerId/params/baseSeq）。
- **客户端 UI 动画分类 type**：`Animation.type = 'cardMove' | 'cardFlip' | 'damagePopup' | 'healGlow' | 'drawCards' | 'discardCards' | 'equipItem' | 'unequipItem' | 'death' | 'skillActivate' | 'pendingPrompt' | 'trickReveal' | 'nextPlayer'`（CSS 钩子 + 纯前端派发 key，不进入引擎逻辑）
- **抽象工具类型名 / 抽象工具文件名**：`EquipmentSlots`、`PlayerState`、`GameState`、`_armorDamageBlock.ts`、`_fireKillDamageBonus.ts`（这些是工具型抽象，不是具体技能概念）
- **结构化数据的字段 key**（如 `ZoneRef.zone` 字段名）—— 字段**值**按 §4 走中文，字段名本身是结构 key，保留英文

**业务操作字面量 → 中文**（与 §3 业务概念联动）：

- **原子操作 opcode**：`Atom.type` 为中文业务动词（`'摸牌' | '弃置' | '造成伤害' | ...`）；完整清单以 `src/engine/types/atom.ts` 的 `Atom` 联合为准。
- **玩家动作**：引擎统一为 `ClientMessage { skillId, actionType, ownerId, params, baseSeq }`。`skillId` 为技能/卡名中文；`actionType` 是实现层路由 key（`'use'` / `'respond'` / `'start'` / `'end'` / `'skip'` / `'discard'` / `'selectChar'`），保留英文。`GameAction` / `PendingAction` 类型已删除（见 `docs/architecture/引擎架构.md` §10）。
- **prompt 种类**：`PromptType = 'useCard' | 'selectTarget' | 'useCardAndTarget' | 'confirm' | 'distribute' | 'choosePlayer' | 'chooseCharacter' | 'pickProcessingCard' | 'chooseSuit' | 'chooseOption' | 'pickTargetCard'`（`src/engine/types/prompt.ts` 的 `PROMPT_TYPES` 是唯一运行时清单；值是协议/UI 派发 key，保留英文）。
- **服务端 notify 事件**：事件名与 atom 同步（中文）；`eventType` 为 notify 派发 key（如 `'pendingResolved'`），保留英文。
- **目标过滤 type**：`TargetFilter` 的 `type` 为中文（`'射程内' | '自己' | '其他角色' | '无目标'`）。

> **正反例**：
> ```ts
> // 业务操作字面量：中文（与玩家熟悉的术语对齐）
> const at: Atom = { type: '摸牌', player: ctx.self, count: 2 };
> const at2: Atom = { type: '重铸', player: ctx.self, cardIds: [...] };
> trigger: { event: '受到伤害', source: '角色' };
>
> // 客户端 CSS 钩子 / UI 派发：英文
> animationQueue.push({ type: 'damagePopup', target, amount });
>
> // wire 协议：英文（不属于任何业务概念）
> ws.send(serialize({ type: 'join_room', roomId }));
> ```

### 6. 业务 vars 命名空间

`PlayerState.vars` 内的业务键统一走 `技能名/属性` 命名空间，禁止裸英文通用 key：

**正例**：
```ts
vars['裸衣/active']
vars['裸衣/usedThisTurn']
vars['离间/usedThisTurn']
vars['青囊/usedThisTurn']
vars['仁德/healedThisPhase']
vars['杀/usedThisTurn']
vars['洛神/judgeResult']
vars['据守/flipped']
vars['志继/awakened']
vars['若愚/awakened']
vars['魂姿/awakened']
vars['凿险/awakened']
vars['涅槃/used']
vars['再起/skipNormalDraw']
vars['屯田/count']
vars['马术/距离修正']     // 取代裸 'distanceBonus'
vars['突袭/跳过摸牌']     // 取代裸 'skipDraw'
vars['诸葛连弩/active']   // 取代裸 'unlimitedKills'
```

**反例**（裸英文 key）：
```ts
vars['distanceBonus']   // 应改为 '马术/距离修正'
vars['skipDraw']        // 应改为 '突袭/跳过摸牌'
vars['unlimitedKills']  // 应改为 '诸葛连弩/active'
```

### 总结决策表

| 类别 | 命名 | 示例 |
|---|---|---|
| 文件名（具体技能/卡牌）| 中文 | `src/engine/skills/雷击.ts`、`tests/skill-tests/诸葛连弩.test.ts` |
| 文件名（聚合/工具/协议）| 英文 | `src/engine/skill.ts`、`src/server/room.ts`、`_armorDamageBlock.ts` |
| 函数名 / 变量名 / 常量名 | 英文 | `drawCards`、`initialHandSize`、`count` |
| 业务标识符（角色/技能/卡牌/装备/装备效果）| **中文** | `'奸雄'`、`'诸葛连弩'`、`'八卦阵'` |
| 业务操作字面量（Atom.type / TargetFilter.type / 技能与卡名）| **中文** | `'摸牌'`、`'重铸'`、`'造成伤害'`、`'射程内'`、`'杀'` |
| 动作路由 key（ClientMessage.actionType / PromptType）| 英文 | `'use'`、`'respond'`、`'choosePlayer'` |
| 类型接口字段名 | 英文（结构 key）| `health`、`hand`、`equipment`、`PlayerState.health` |
| 类型接口字段值 / 业务字面量 | **中文** | `zone: '手牌'`、`{ type: '摸牌' }` |
| 业务 vars key | `技能名/属性` 命名空间 | `'裸衣/active'`、`'马术/距离修正'` |

| 类型名（承载业务字段的容器）| 英文 | `EquipmentSlots`、`PlayerState` |
| wire 协议 message type | 英文 | `ServerMessage.type: 'join_room'`、`ClientMessage.type: 'action'` |
| 前端 UI 动画 type（CSS 钩子）| 英文 | `Animation.type: 'damagePopup'` |
| 抽象工具 / 通用 hook 文件名 | 英文 | `_armorDamageBlock.ts`、`src/engine/skill.ts` |
| 结构化数据字段 key（如 `zone`）| 英文（值按 §4 改中文）| `ZoneRef.zone: '手牌'` |

## 开发规范

- 测试驱动开发（TDD）：先写测试，再写实现
- 每次提交前运行 `pnpm typecheck` 和 `pnpm test`
- 使用 `pnpm lint --fix` 修复代码风格
- 组件使用 named export（不用 default export）
- 服务端状态管理使用 plain object + event emitter，不用状态管理库
- **技能样板优先用 `util/skillRuntime`，禁止复制样板**：同一段不含业务语义的代码在 ≥2 个技能文件重复出现，就提取到 `src/engine/util/skillRuntime/`（经 `util/skillRuntime.ts` 桶导出）并配单测；技能文件只保留业务判据、错误文案与结算逻辑。现有标准 helper 必须优先复用：
  - 技能声明/注册：`createSkillFactory({ name, description, isLocked? })`（`export const createSkill = createSkillFactory({...})`）；`registerSkillAction(state, skill, actionType, validate, execute, rollback?, paramsSchema?)`；`registerSkillRespond(state, skill, { requestTypes, checkOptions, validate(state, params, check), execute?, paramsSchema? })`（`validate` 内直接用 `check.requestType` 分支，缺省空 execute）；简单单 confirm/二选一用 `registerConfirmRespond` / `registerChoiceRespond`；全座次 respond 用 `registerRespondForAllSeats`。
  - 询问/结果读取：`askConfirm` / `askActivationConfirm`（标准「发动/不发动/超时=不发动」）/ `askResponse` / `askChooseTarget` / `askMandatoryCardChoice`；`confirmResultOf` / `firstCardIdOf` / `cardIdsOf` / `firstTargetOf` / `targetsOf` / `optionOf` / `numberOptionOf`；params 归一 `normalizeCardIds` / `firstCardId` / `firstTarget`。
  - UI/hook 守卫：`defineConfirmAction` / `makeConfirmMount`；`registerOnOwnSlashDodged` / `registerOnDamagedAsTarget` / `registerPhaseStartHook` / `registerDamageBonusHook` / `registerJudgeCardHook`；跨座次轮询 `pollSeats`。
  - 不要为了去重把有真实差异的技能业务流程强抽成一个工厂；也不要新增第二套同义 helper。新增/扩展包装 `validate` 回调的 helper 时，同步更新 `tests/engine/vars-projection-contract.test.ts` 对 validate 回调的扫描入口（`registerAction` / `registerSkillAction` / 对象属性 `validate`）。
- **引擎分层**：`src/engine/{core,atoms,flows,rules,skills,view,data,util,types,modes}/`——武将技能与装备技能统一在 `skills/`（装备技能在根、卡牌效果在 `skills/cards/`），角色声明在 `data/characters/`，规则包实现与开局组合根在 `modes/`。引擎入口是 `src/engine/index.ts`（纯门面 re-export `core/` 的 `create`/`dispatch`/`restore` 等与 `modes/bootstrap` 的 `bootstrap`/`checkGameOver` 等）。详细 ADR：`docs/decisions/0030-skill-character-decouple.md`。

## 关键架构决策

- **服务器权威架构**：游戏状态在服务端维护，客户端只接收公开信息
- **技能模块化**：角色/卡牌数据只声明技能 id；技能实现是 `SkillModule { createSkill, onInit, onMount }`（`skills/<技能名>.ts`），`onInit` 命令式注册 action/hook，`onMount` 声明前端 UI。技能类别（限定/觉醒/主公）是 `data/skill-categories.ts` 的静态表（由 description 首段契约测试兜底），不要在各技能里手抄名单
- **种子化随机数**：使用 Mulberry32 PRNG，相同种子产生相同序列，支持确定性重播
- **Command Log 日志**：记录操作而非状态快照，服务端日志 + 每个玩家视角日志
- **牌堆方向唯一约定**：`zones.deck` **末尾 = 牌堆顶**（`docs/architecture/引擎架构.md`）。
  取牌/翻牌/看顶一律走末尾：`摸牌` 取 `slice(-count)`、`置创牌` 用 `pop()`、
  `判定`/`红颜`/`五谷丰登` 也取末尾；`整理牌堆` 的 `cards` 按 `[底 … 顶]` 构造。
  曾出现 4 处按 `deck[0]` 当顶（判定/红颜/界红颜/五谷丰登）→ 观星/恂恂 置顶的牌对判定无效、
  判定牌与下一张摸牌不同源。新增取牌代码务必与 `摸牌` 同向。
- **判定区延时锦囊的实体牌归属**：延时锦囊（乐不思蜀/兵粮寸断/闪电）在**使用时**实体牌就已入
  弃牌堆（`flows/use-card.ts` 的 `runUseFlow` delayed 分支），`pendingTricks` 只持牌面快照 `{ name, source, card }`。
  任何「清空判定区」路径（顺手牵羊/过河拆桥选判定区、死亡 `系统处理牌`、涅槃/界涅槃、行殇）
  都**不得**再把这张实体牌 push/获得——否则弃牌堆同一张牌出现两次（重洗后同牌两个实例），
  或同时存在于弃牌堆与手牌（牌唯一归属不变量）。统一走 `src/engine/core/judge-zone.ts` 的
  `locateCard` / `discardJudgeZoneCard` / `obtainJudgeZoneCard`。
- **view 放宽投影契约**：view 层（`viewSlashMax`/`viewCanSlash`/`viewEffectiveDistance`/
  `viewCanAttack`）是浏览器按钮、选目标置灰与无头/AI 枚举的唯一判据。技能放宽了引擎侧限制
  （出杀次数 / 距离 / 攻击范围）就必须同步投影到 `view.turnUsage`：出杀族用
  `'杀/extra/<技能>'`、`'杀/unlimited/<技能>'` 前缀键，距离族用具名键（见 `vars-keys.ts` 的
  `TURN_SCOPED_VIEW_KEYS`），经「回合用量」atom 投影；该 atom 的 apply 还会镜像到
  `turn.vars['__view/<key>']`，供 `buildView`（初始/重连视图）重建。漏投影 = 引擎放行但
  客户端发不出动作（按钮消失 / 目标选不中），整类效果在客户端不可用。
- **判定流程的牌移动必须经 atom**：判定牌从牌堆顶翻入结算帧后，离开处理区只有两条合法路径，
  都必须走 atom 才有 view 投影（否则增量视图与 `buildView` 永久漂移：弃牌堆计数虚高、
  收走方手牌数多 1）：
  - 入弃牌堆 / 被天妒·双雄·界落英 拿走 / 被鬼才·鬼道 改判替换 → `移动牌`（收尾见
    `flows/judge.ts` 的 `cleanupJudgeCard`，改判见 `replaceJudgeCard`）；
  - 被屯田·界屯田 收作"田"（移出游戏，只存 `marks[].payload.cardId`）→ `收取判定牌`。
  `判定.applyView` 只做 `deckCount-1` + 判定牌进 `processing`，**不得**预支
  `discardPileCount+1`（判定牌被收走时它根本没进弃牌堆）。
- **影子卡 id 后缀 = 技能 id**：客户端（浏览器 `usePlayInteraction`、无头 `availableActions`）
  构造主 action 的 cardId 为 `${选中牌 id 以 # 连接}#${skillId}`。引擎转化技创建影子卡时必须
  用**同一个 skillId** 作后缀——写成技能名（界武圣 `#武圣`、界疠火 `#疠火`、界父魂 `#父魂`）
  会让主 action 读不到 `cardMap[影子 id]` → validate 恒失败，该转化技在客户端整类不可用。
  另：同一技能可有多个转化 action（界父魂 = `transform` 两张牌 + `武圣transform` granted 单张），
  客户端枚举按 `action.transform` 存在判定（非 `actionType === 'transform'`），preceding 回填
  action 自身的 actionType。
- **被拒动作不得改变玩家可见的有序数组**：`dispatch` 在跑 preceding 之前快照各玩家的
  `hand`/`marks`，任一 reject 路径回滚后按快照还原（内容 + 顺序）。手牌/标记顺序是客户端
  可见状态（UI 排列 + `pickTargetCard` 盲选的 `handIndex` 按位置取值），技能各自的 rollback
  回调把原牌 push 回末尾会让在线客户端与权威 `buildView` 顺序错位、玩家选到的牌不是点击的那张。
- **客户端枚举的每个动作/目标都必须能被引擎接受**（最高频 bug 类：引擎支持但客户端发不出/发了被拒）：
  - 目标合法性由引擎 validate 权威判定，客户端 `targetFilter`/`choosePlayer.filter` 是**同一判据的投影**。
    写成占位 `return true` 或漏写 → 枚举出必拒目标（挑衅 范围、激将 势力，玩家点了没反应 / AI 确定性
    挑选反复撞同一非法目标空转）。距离族用 `viewCanAttack`（与后端 `inAttackRange` 同源）。
  - 替代出法（`enumerateAltActions`）与转化技一样要按自身 prompt 派生目标（义绝 弃牌+选目标）。
  - 多卡转化的组合约束用 `CardFilter.comboFilter` 声明（乱击/界乱击 两张同花色）——单卡 filter
    表达不了「两张牌之间」的约束；无头枚举据此过滤组合、浏览器据此拦提交。
  - 客户端声明的参数取值必须与引擎 validate 同源（`paramVariants` 的 cost：界强袭是 `'damage'`
    不是标版的 `'hp'`）。
- **目标形状归一（dispatch 边界）**：客户端对目标有两种 wire 形状——普通牌/技能代价牌发
  `targets:[idx]`，延时锦囊发 `target:idx`（`buildPlayParams`）；回应 `useCardAndTarget` 型 pending
  固定发 `targets`（`handleRespond`）。`使用牌` skill 自带 target→targets 兼容，但**自带
  use/respond action 的技能拿不到它**，故 `dispatch` 入口统一补齐两种形状（缺哪种补哪种，已有值
  不覆盖；单数只取 `targets[0]`）。新技能读 `params.target` 或 `params.targets` 都可。
- **转化技的方向与目标语义由「产出牌」决定，不由 transform action 自身声明决定**：
  - 产出牌名由 `action.transform(当前选中的牌).name` 求值——浏览器 `transformWrapperName`
    必须跟随选牌（进入模式时的样本名只是占位），否则多向转化技（龙胆 杀↔闪、界龙胆 四向）的
    方向被手牌顺序钉死：主 action 不存在（按钮消失）或方向不符（引擎拒）。
  - 目标语义取**产出牌自己的 use action**（`findUseActionForCard` 按产出牌名查）：酒（无目标）、
    桃（selfTarget，提交 `targets:[自己]`）、杀（攻击范围）；沿用 transform 自己的 targetFilter
    会把「对他人」的目标塞给 桃/酒 → 恒拒。产出牌此刻不可用（闪/无懈无主动 use 入口、桃需已受伤）
    则不该枚举/渲染（`hasUseEntry` + 产出 action 的 `activeWhen`）。
- **声明型转化技把「声明」编码进 actionType**：界渐营/界矫诏 需要玩家声明牌名（outputName），
  客户端无法凭空提供 → 每个声明牌名注册一个 action（`transform:杀` / `transform:无中生有`…），
  `transform` 回调固定返回该牌名。新增同类技能照此办理，勿再依赖「前端声明面板」这类未实现的 UI。
- **`AtomDefinition.toViewEvents` 必填，禁止「原始 atom 广播」兜底**：视图事件是唯一的信息分级
  出口；省略它会沿 `resolveViewEvents` 的兜底把 atom 字段原样广播给所有 viewer（2026-11 的
  `抽身份.seed` 泄漏：seed 决定身份分配/选将候选/整副牌序）。不产生视图事件必须显式
  `broadcast(null)`。默认 seed 用 `crypto.randomInt`（见 `randomSessionSeed`），不得用 `Date.now()`。
- **prompt 类型覆盖契约**：`src/engine/types/prompt.ts` 的 `PROMPT_TYPES` 是 prompt 种类的唯一
  运行时清单；浏览器 `client/view/promptCoverage.ts` 与无头 `client/headless/promptCoverage.ts`
  各有一张 `Record<PromptType, string>`——新增 prompt 类型时两侧编译报错（配
  `tests/client/prompt-coverage.test.ts`）。提交形状由引擎显式声明（如
  `DistributePrompt.topBottom`），客户端不得按 requestType 字面量猜（观星族三个 requestType 不同）。
- **调试房 playerId 是游客模型，不得触及真实房间**：`bindPlayerRoom`/`unbindPlayerRoom` 带守卫
  （真实房间映射不被调试房覆盖/误删），调试房 join/autoJoin 对「已属于真实房间」的 playerId 直接 409；
  公开房间列表对非成员抹掉 `playerIds/playerNames/hostId`（只留 `hostName` 昵称）。
- **读 `GameViewCtx` 的组件一律「context 消费壳 + 内部 memo impl」**：`useGameView()` 只允许出现在
  导出的壳组件里（`src/client` 内共 15 处真实调用点，全部在壳内，`*Impl` 内 0 处）；壳按**当前 view**
  算好派生值后投影给 memo impl，**impl 内禁止 useContext**——context value 每条 WS 消息都换引用，
  会穿透 memo 强制重渲染 → 拦截全部失效。comparator 按「渲染实际读取的字段」比：
  - 派生值集合投影成**内容可比的数组**（如 `seatTargetable`/`seatTargetInfos`），**不能**改成比回调
    引用——把 `isTargetable`/`seatTargetInfo` 包成稳定引用再比引用，会漏掉「某座次变得不可选」这类
    真实变化（座位高亮/距离角标陈旧）；
  - 内联 JSX/数组不进 comparator（`SeatArcLayout` 的 `bottomSlot` 交给壳渲染，`selectedTargetNames`
    比内容）；
  - 回调引用稳定用 `src/client/hooks/useEventCallback.ts`（内层 `useCallback` 保
    `react-hooks/exhaustive-deps` 校验，外层 `useRef`+`useCallback` 换恒定引用；**禁用** React
    `useEffectEvent`——渲染期调用会抛错）；
  - 投影不得改语义：`view.players[i]` 的数组下标访问不得改写成 `find(p => p.index === …)`；
    `view.pending` 只被整体替换、从不原地改 → 同引用即同内容，可按引用比较。
  - 值对象比较键统一放 `src/client/utils/memo.ts`，避免多组件各写一份口径漂移。
  - 验收指标 = **impl 内计数器**的 render 次数（`<DevProfiler>` 计的是壳，不可用），测完必须删掉
    计数器与探针文件；行为保持型重构用 DOM 行为级守门测试兜底（改造前后均绿，收益靠计数器度量）。
  已按此改造 9 个组件（`ZoneCornerCounts`/`EventBanner`/`CharSelectWaitingOverlay`/`ActionOverlay`/
  `OverlaysLayer`/`CenterActionBar`/`HandArea`/`AwaitingPrompt`/`SeatArcLayout`）：无关事件拦截
  90/90、impl render 合计 118 → 24。详见 `docs/superpowers/plans/2026-11-29-gameview-context-memo.md`
  与 `docs/superpowers/reviews/2026-11-30-gameview-context-memo-review.md`。
- **技能注册作用域自动记账，`onInit` 不返回 unloader**：`instantiateSkill` 在 `runInRegistrationScope`
  （`core/registration-scope.ts`，只依赖 types 的叶子模块——provider 注册表也要用它，不能经 `core/skill.ts`
  绕成环）内同步跑 `onInit`；期间所有注册类 API（`registerAction`/`registerActionEntry`/`registerBeforeHook`/
  `registerAfterHook`/判定改判/`declareAlternativeResponse`/`rules/provider-registry.ts` 的 provider 注册，以及
  封装它们的 skillRuntime helper）返回的注销闭包自动记入该实例的卸载清单，`unloadSkillInstance` 逆序执行，
  再用 `unregisterActionsForInstance` 前缀扫描兜底运行期（hook 体内）的注册（卡名同名技能跳过）。
  - `onInit` 不要返回「调用各注销闭包」的 unloader；返回值只用于**非注册类清理**（清 tags/vars、还原被
    改性的牌、恢复被覆盖的 action）。`onMount` 返回 void（前端 `api.defineAction` 不需要注销）。
  - 每局一份的全局 hook（系统规则 hooks、`registerGlobalCardHooks` 的酒增伤/延时锦囊判定/连环传导、
    每座次系统 respond action）注册在规则包 `onInit`（`modes/身份局.ts`，系统身份 `系统规则:系统` 的作用域
    内，先卸载再注册保证幂等），不要挂在某个座次的技能实例上。
- **actionLog 是时间线，restore 按时间戳重放**：日志条目只追加，不得插到已有条目之前。盲选面板打开时
  由 `appendHandOrderEntry`（`flows/pick-card-panel.ts`）追加「设置手牌顺序」快照；`restore` 按时间戳稳定
  排序后重放，该快照恰在盲选 respond 之前生效。重放期间 `state.replaying` 置位，`appendHandOrderEntry`
  不再追加（顺序只来自日志）。重放中被引擎拒绝的条目**立即抛错**（带条目下标/动作/原因），不得静默跳过。
- **换时间源与恢复的时间连续性**：引擎内一切时间都是相对毫秒 `clock.now() - startedAt`。换时钟必须走
  `switchClock(state, next)`（`core/clock.ts`：重定基 `startedAt` + 存活 slot `reschedule()`）；只给
  `state.clock` 赋新值会让定时器死在旧时钟上、相对时间跳成 epoch（挂机误判、窗口永不超时）。持久化只在
  稳定点落盘（`GameSession.persistAsync` 用 `isIdle`/`whenIdle`），wrapper 带 `snapshotAtMs` 与 pending
  投影；`restore(..., { until, pending })` 把虚拟时钟逐定时事件推进到快照时刻，快照时刻仍开着的询问保持
  开着；恢复后 `diffRestoredState` 比对摘要（不一致记 error，`SGS_RESTORE_STRICT=1` 抛错）。
  `startGame`/`restoreState` 在 `create` 后立即写 `state.rngSeed`——洗牌前落的盘要能按同一 seed 重建。
- **`applyAtom` 返回折叠后的 atom**：`applyAtom<A extends Atom>(state, atom): Promise<A | null>`——返回
  before hook 的 modify 逐个叠加后**真正被应用**的 atom，被 cancel 时返回 `null`。需要读 hook 修正后的终值
  （伤害时机的 amount/source，见 `flows/damage.ts`）直接用返回值，不要经 `state.localVars` 中继。
  hook 的 modify 约定为 `{ ...ctx.atom, <字段>: 新值 }`（只改字段不改 type）。
- **纯时机标记必须有消费者**：`makeTimingAtom` / 静默型 `makeEventMarkerAtom` 产出的标记在无 hook 时不产生
  视图事件，没有消费者就是纯开销（每次 emission 跑一遍管线 + history + seq）。新增时机标记必须至少有一处
  `register{Before,After}Hook` 消费者，由 `tests/engine/timing-atom-consumers.test.ts` 守住。有视图负载的
  事件标记（`选择目标时`/`生效后`/`当作`/`拼点亮出` 等）不在此列。
- **浏览器合法性判据来自动作索引**：`src/gameview/availableActions.ts` 的 `enumerateAvailableActions` /
  `appendRespondActions` 是无头客户端、AI、bot 与浏览器的同一份枚举。浏览器经
  `src/client/hooks/usePlayInteraction/actionIndex.ts` 建索引（memo 键 = view/座次/手牌/技能声明/pending），
  手牌可点、技能按钮与变体激活（`activeSkillKeys`，内容可比）、目标可选、能否提交、回应候选一律从索引派生；
  组件与工具不要再直接用 `isActiveAction`/`activeWhen` 判激活（会漂移出「按钮亮了但引擎必拒」）。
  新增 prompt 类型或动作形态时扩展枚举器（同时修复 AI），不要在 hook 或组件里补第二份策略。
- **影响动作合法性的技能状态用标签，不用 vars**：整局/多回合的状态（限定技已用、决堰废除栏位、禁出牌、
  本轮已用牌名）以 `player.tags` 为唯一权威存储——`validate` 读 `state.players[i].tags`，onMount 的
  `activeWhen` / `targetFilter` 读 `view.players[i].tags`，执行时经 `加标签` / `去标签` atom 写入（这两个
  atom 上没有 hook，`void applyAtom(...)` 在第一个 await 之前同步生效并发布视图事件）；回合内的状态走
  「回合用量」通道。直接写 `player.vars` 的键不得作为 validate 判据
  （`tests/engine/vars-projection-contract.test.ts`）。「结束阶段 / 弃牌阶段你可以…」的可选技能没有主动
  动作窗口，用 `registerPhaseStartHook(…, '回合结束')` + `askConfirm`（克己 / 据守先例）。
- **枚举器消费的声明能力**（浏览器 / 无头 / AI / bot 共用，引擎 validate 是权威）：选项级
  `ChooseOptionPrompt.options[i].activeWhen`（保留原始下标）、转化原料区域 `CardFilter.zones`、
  `DistributePrompt.maxTargets`、声明编码进 actionType（`use:红` / `transform:黑`）、转化动作的
  `requireProducedUsable`；`viewEffectiveDistance` / `viewCanAttack` / `viewCanSlash` 带牌才严格（枚举器
  必须传牌；没有特定牌的判据用 `{ strict: true }`）；`TargetFilter.filter` 的第 3 参 `card` 是选中牌牌面，按牌面的
  距离豁免靠它生效；他人座位的阻塞询问经 `view.hasOtherBlockingPending` 投影，`defaultPlayActive` 与结束回合判据
  （`isFreePlayWindow`）同源，且与 `engineCanPlayNowReason` / `回合管理:end` 的 validate 一样要求视角玩家存活；观察者不枚举他人单播 pending 的回应；求桃分支评估救援技的 `activeWhen`；求援类主动技（激将 / 界激将）的目标要求有手牌（validate 与 `targetFilter` 同源，启发式 `scoreSocialAsk` 把手牌越多评得越高、无手牌=5）。详见
  `docs/architecture/引擎架构.md` §4.9。
- **当前回合角色在自己回合内阵亡 → 回合立即结束**：`回合管理` 的出牌窗口循环以「当前回合角色存活」为条件，阵亡即
  `阶段结束(出牌)` 正常收尾到下家（不给死者重建窗口）。死亡流程 `runDeathFlow` 在 `系统处理牌`（alive=false）之后
  清掉死亡座次的 pending 槽（暂停/认领中的槽只从 `pendingSlots` 摘除、由 dispatch cleanupSlot 结束时 resolve，
  其余走超时路径）——稳定点上死亡座次不得有 pending 槽（枚举契约 / 自对弈按引擎不变量断言，不再跳过死亡座次）；
  bot 座次以存活守卫跳过死者。
- **「非锁定技失效」只压制武将技**：`core/skill-suppression.ts` 的 `isHookSuppressed` 对出牌机制类技能
  （`rules/system-skills.ts` 的 `DEFAULT_SKILLS`：回合管理 / 使用牌 / 打出牌 / 装备通用 / 铁索连环）与锁定技永不
  压制——否则被压制的回合角色连阶段推进钩子都被跳过，回合无法结束。新增机制类技能登记进 `DEFAULT_SKILLS`，不要在
  provider 里手写白名单；`targetFilter` 需要势力判据时直接读 `view.players[].faction`（亮将后公开，别只写在 validate）。
- **回合制阻断统一投影成前缀键**：`'杀/blocked/<来源>'`（`slashBlockedKey`）与 `'锦囊/blocked/<来源>'`
  （`trickBlockedKey`）；消费端是 `viewCanSlash` / `viewTrickBlocked`、`skills/cards/use-card.ts` 的 `activeWhen`
  与转化工厂（`util/skillRuntime/transform.ts`：产出普通锦囊的转化 action validate / mount `activeWhen` /
  `producedCardUseErrorInView` 同文拒绝「本回合不能使用锦囊牌」；普通锦囊按 `core/deck.ts` 的 `NORMAL_TRICK_NAMES` 判）。
  引擎侧新注册 `registerSlashBlocker` / `registerTrickBlocker` 的技能必须同步投影，否则枚举出必拒。
- **替代回应能力只认 `declareAlternativeResponse` 声明**：`core/card-response-availability.ts` 的
  `hasAlternativeResponse` 不再扫描「ownerId===target 的响应 atom before-hook」——完杀 / 界完杀 / 界禁酒 / 界潜袭 /
  义绝 / 铁骑 等只 cancel 或改候选 filter 的钩子不提供替代回应牌，却会让目标恰好是钩子 owner 时恒走 normal
  （空手牌也不 skip，阻塞求桃循环）。八卦阵 / 八阵 的「判定视为出闪」在 before-hook 内 askConfirm 后 cancel
  询问闪（before-hook 先于 preResolve 运行），无需声明；凡提供替代回应路径（转化 / 转交 / action 型）的技能必须在
  其 onInit 调用 `declareAlternativeResponse`。
- **技能请求上下文从 state 推导，不写 localVars 中继**：respond validate 与主流程用同一组纯函数从 state 求值
  （罪论 的观察牌 `observedCards` / 应得张数 `computeZuilunX`：询问期间阻塞型 pending 挂起，牌堆与条件不变），
  跨 atom 的共享「已选 / 已回应」localVars 键只保留真正的场景探针（如 `求桃/已救`）。
- **cardId 编码牌面，视图 / 事件带出 id 即泄漏牌面**：扣牌、拼点扣置、暂存区的牌经 `core/face-down.ts`
  的暗置登记簿过滤（`isCardVisibleTo` / `visibleCardMap` / `cardMapSync` / `buildView` 同源），入弃牌堆
  统一清记录；需要「不知道牌面的选择」用 `flows/pick-card-panel.ts` 的 `askPickTargetCard(Many)`（只下发
  `handCount` 与 `handIndex`），不要用 distribute 下发目标手牌 cardIds。
- **生产 bot 与测试 harness 共用循环保护**：`src/ai/loopGuard.ts`（同一局面指纹连续重复时排除无进展
  动作，如无人应答的激将）；只作用于 bot 座次，人类座次不受影响。`ai-mcp` 的技能目录随技能签名变化
  清空重注册（同浏览器 `useSkillActions`）。
- **跨模块业务 vars 键声明在 `rules/vars-keys.ts`**：被 ≥2 个模块读写的键（技能 ↔ 引擎原子/流程/视图，或
  标 ↔ 界）必须用 `vars-keys.ts` 的常量，禁止在别处再写同值字面量（`turnUsage-projection-meta.test.ts`
  守住常量值唯一）；只在本技能内部使用的键仍按「技能名/属性」就近写。引擎判据读取的 vars 键必须对视图
  可见（view 侧同源读取 / 投影通道 / 带理由的白名单），技能不得直接写判据键而不投影
  （`tests/engine/vars-projection-contract.test.ts`；现存客户端盲区登记在其 `KNOWN_GAPS`，修复后删条目）。
- **cardMap 写入口唯一、按视角过滤、增量靠 `cardMapSync` 事件**：`state.cardMap` 的增/删/原地改/整表替换一律经
  `core/card-map.ts` 的写入口（`upsertCard` / `removeCard` / `mutateCard` / `replaceCardMap`），直接写不会进同步
  （`tests/engine/card-map-writers.test.ts` 静态守住）。`GameView.cardMap` 按视角过滤（`view/card-visibility.ts`）：
  不可见 ⟺ 在他人手牌里；例外结算帧 `params.revealedIds` 里的「亮出的牌」在帧存活期间对所有人可见。
  wire 视图（浏览器/无头/回放）的 `cardMap` 是副本，只靠 `view/cardMapSync.ts` 发布的 `cardMapSync` 事件
  （upsert / removed）维护：每个标准视角一份（`ownerViews`），变更来源是 cardMap 内容脏、手牌归属变化与
  亮出的牌集合变化。引擎在每次 `notifyStateChange` 与 **run 归零的稳定点**（`core/run-tracker.ts` 的
  `addIdleListener`，由 `core/notify.ts` 挂接）自动发布差异——技能在最后一个 atom 之后才改 cardMap
  （`runVirtualSlash` 删虚拟牌、原地改牌）也由稳定点补发覆盖，不要手写这类视图事件。测试 harness 的
  processedView 已去别名，视图一致性对比真正覆盖 cardMap；影子卡随牌入弃牌堆后条目即删，测「转化产出的牌面」
  用 `harness.lastPublishedCard(id)`，不要断言结算后的 `state.cardMap[影子 id]`。录像 v2 的
  `baseline.cardMap` 是各座次交集，座次私有条目在 `SeatDelta.cardMap`。
- **增量视图必须与 `buildView` 收敛，生产环境有审计**：`src/server/session.ts` 每个稳定点轮转审计一个
  视角（`scheduleViewAudit` → `diffViewConsistency`；距离判据另有 `diffDistanceParity` 单边对账），不一致
  记 error 并向该视角重发基线；调试房逐 atom 全视角对账。动作枚举同样有稳定点审计（`scheduleActionAudit`
  → `src/server/action-audit.ts`：把枚举器产出的动作过一遍 `validateClientMessage`，漂移记 error，
  `SGS_ACTION_AUDIT=0` 关闭）。新增 atom/ViewEvent 时 toViewEvents 与 applyView
  必须对称，harness 的自动对比会当场报出（`disableAutoCompare` 只用于装置直接改状态的场景）。
- **hook 守卫写成声明**：`register{Before,After}Hook(state, skillId, ownerId, atomType, handler, guard?)`，
  `guard: HookGuard { ownerIs?: 'target' | 'source' | 'player' | 'from.player' | 'initiator'; requireAlive?: boolean }`
  由派发器在调用 handler 前判定。「事件主体是本人 / 本人存活」用 guard 声明，不在 handler 首行手写。
- **`applyAtom` 对无 hook、非等待型 atom 同步跑完**（`core/apply.ts` 的 `tryApplySync` 时序契约）：
  `void applyAtom(...)` 之后立刻读 state / buildView 依赖它。不要依赖「await applyAtom 至少让出一个微任务」。
- **等待型 atom 的结果读返回值 `result`，不经 `state.localVars` 中继**：`(await applyAtom(state, { type: '请求回应', … })).result`
  是回应的 params（respond / 主动动作 execute 成功后由 dispatch 写入 `slot.result`）；超时、跳过、`preResolve` 判 skip、
  execute 抛错都是 `null`。respond 的 execute 只做效果，不再写「某某已选」之类的结果键。「从起点逆时针逐座次询问」
  的求援类循环用 `util/skillRuntime/poll.ts` 的 `pollSeats`（`ask` 返回 `'next' | 'stop' | 座次`），已迁移：求桃、护驾、
  激将、蛊惑、界蛊惑、界焚城；不同构的循环（界解烦 / 界再起）保留各自写法、只读 `result`。各技能手写的 respond
  与两条共享流程（选牌面板 `flows/pick-card-panel.ts` 经 `pickResultOf(result)`、无懈循环 `flows/cancel.ts`）都已迁移，
  不要再引入跨模块共享的「已选 / 已回应」localVars 键。respond 里「不回应」也会写 `result`（可能是 `{}`）——判「是否
  回应」看关键字段（如无懈可击的 cardId），不要只判 `result != null`。仍被其它模块当「场景
  探针」读的键（如 `救援` 读 `求桃/已救`）保留，不要顺手删。
- **pending 超时基数统一取 `util/timeouts.ts` 的 `TIMEOUT_SEC.<用途>`**：`AtomDefinition.pending.timeout` 与技能询问
  的 `timeout` 不写数字字面量，按「玩家被要求做什么」选键（`triggerConfirm` 10 / `cardResponse` 与 `skillDecision`
  15 / `selectCardOrTarget` 20 / `respondDefault` 30 / `playWindow` 50 / `chooseCharacter` 60）；
  `core/timeout.ts` 的 `resolveTimeoutMs` 在未配置 `config.timeoutSec` 时回退该基数；
  `tests/engine/timeout-literals.test.ts` 以 AST 静态守住。历史代码在三档间有混用，按种类归档是行为变更，另议。
- **action params 的形状用 schema 声明**：`registerAction(..., rollback?, paramsSchema?)`，组合子在
  `util/paramSchema.ts`（`pObject` / `pString` / `pSeat` / `pSeats` / `pNumber` / `pBoolean` / `pLiteral` /
  `pArray` / `optional` / `pUnion`）。dispatch 先于 `validate` 运行，失败原因形如
  `参数不合法:targets[0] 应为座次`。卡牌 use/respond、`registerTransformAction`、
  `registerConfirmRespond` / `registerChoiceRespond` 已统一接入；手写 `registerAction` 的新动作按同一方式声明
  形状，业务判据（是否在手牌、射程）仍留在 validate。
- **层间导入边界由 eslint 守住**（`eslint.config.mjs` 的 `engineBoundary`，见 `docs/architecture/引擎架构.md` §9）：
  依赖方向 types → core/atoms/rules → flows → skills → modes（组合根）。出牌编排 `runUseFlow` / `runSettlementPhase` 在
  `flows/use-card.ts`，濒死 `runDyingFlow` / `canRescueWith` 在 `flows/death.ts`；组合根（`modes/`）之外的层不得 import
  任何 `skills/*`（含卡牌层）：CardEffect 查表走容器 `flows/card-effect-registry.ts`，注册入口 `skills/cards/index.ts`
  只由显式触发点加载（`modes/bootstrap.ts`、`tests/setup.ts`、`src/gameview/gameViewHelpers.ts`、`skills/lifecycle.ts`、
  `src/ai-mcp/server.ts`），flows 不得 import view/data。违例改设计，不加 ignores 例外。
- **持久化快照在稳定点同步序列化**：`src/server/persistence.ts` 的 `saveRoom` 在稳定点当场
  `JSON.stringify(wrapper)`（序列化失败只记 error，不抛进引擎），只把文件写入推迟到空闲。不要对活引用
  延迟序列化——之后的状态推进会污染快照。
- **session 的广播在引擎稳定点合批**：`src/server/session.ts` 的 `state.onStateChange` 只置脏并做必须在
  通知点判定的事（录像基线捕获、调试房逐 atom 影子对账），广播 / 持久化 / 审计调度 / bot 调度 /
  `checkGameOver` 统一在稳定点（active run 归零，由 `core/run-tracker.ts` 的 `addIdleListener` 触发）排
  一次微任务 flush（`queueFlush` → `flushStateChanges`）。execute 链推进中途不广播（客户端只能稳定点后行动，
  中间帧本就不可操作）；`viewBuffering` 期间排到的 flush 挂起，由 `runAction` 在 dispatch 返回后补排。
  `await handleAction()` 返回时该批已广播（dispatch 的 `settle` 比 flush 晚两个微任务）。
- **动作失败的两条反馈通道互斥**：SSE `actionRejected`（协议 code 或引擎 validate 的中文文案）每条必报，
  走 `onActionRejected`；HTTP 失败只走 `onError`（HGC `reportRequestError` 不再同时进拒绝通道）。浏览器对两条
  通道都弹提示，所以一次失败只能进一条；不要重新加「只提示协议 code」的门控（规则拒绝曾因此在客户端完全静默）。
  `HGC.sendAction` 对同一条 action（含 baseSeq/pendingSeq）做 5 秒在途去重；`useHotkeys` 忽略按键自动重复。
- **应用内对话框**：确认 / 提示一律用 `src/client/hooks/useConfirm.tsx`（`confirm()` / `alert()` + 渲染 `dialog`），
  禁止 `window.confirm` / `alert`（阻塞整页、无法自动化）。焦点在关闭时回到触发元素（不要放进卸载清理：
  StrictMode 开发态会模拟一次卸载）。层级：对话框 10300 > 错误 toast 10200 > 游戏遮罩 ≤10110。
- **动效队列不得挡住阻塞型询问**：本视角出现阻塞型询问且横幅队列有积压时，`GameView` 调
  `onSkipEvents({ backlogOnly: true })` 只清积压（在播的一条保留），询问最多等这一条；被翻牌动画挡住时横幅给
  「跳过 ⏭」。判定用 `useEventPlayback.ts` 的 `hasBlockingPromptForPerspective`（与 `AwaitingPrompt` 渲染条件同源，
  出牌窗口不算）。`animations.css` 末尾的 `prefers-reduced-motion` 块把 CSS 动效压到近 0：新增「终态不可见且承载
  信息」的 keyframes 必须在该块里重定义为静止可见。
- **键盘与触屏可达**：手牌（`HandArea`/`HandCard`）与座位（`SeatArcLayout`/`PlayerSeatView`）是 `role="button"` +
  漫游 tabIndex（整组只有一个 Tab 停靠点），Enter/Space = 单击、方向键移焦点、Shift+Enter = 双击座位；手牌重排用
  Pointer Events（HTML5 DnD 触屏无效）。新增可点元素照此办理，状态写进 `aria-label`（不要只放原生 `title`）。
  结束回合在「本回合未出过牌且仍有可出动作」时两步确认（`usePlayInteraction.endTurnArmed`，按钮与快捷键 E 共用）。
- **手机横屏走紧凑档（`src/client/components/layoutTier.ts`）**：视口高 < 560 进入 phone 档——画布设计高 400、
  宽 700–1000、缩放≈1，布局参照官方《三国杀》移动版横屏对局（一圈头像位围着牌桌、手牌压在最下、自己的
  武将位在底栏一端、技能按钮贴在旁边）。桌面档设计高 900 不变，不要为矮视口降低它（8 人局在 820 时两侧
  座位已重叠）。触屏竖屏仍由 `NarrowScreenHint` 的全屏遮罩引导横屏。
  - 分档的唯一入口：`GameView` 的 `useLayoutTier()` → `GameViewScaler`（画布尺寸 + 画布根节点 `data-tier`）与
    `GameViewCtx.layoutTier`（需要不同 DOM 的组件分支）。纯样式差异写在被覆盖的同一个 `css` 块末尾的
    `[data-tier='phone'] & { … }` 里，不另起一套组件；本仓库 wyw 构建下不能内插类名，覆盖块不能写在别的 `css` 块里。
  - 紧凑档座位是头像位（`PlayerSeatView compact`，148×60：小立绘 + 身份/玩家名 / 武将名·座号 / 体力·手牌数 /
    判定区·装备槽），位表是 `phoneSeatLayout`（顶排 ≤3、两侧各 ≤2，与桌面 `ARC_PRESETS` 同环序）。装备牌名、
    技能描述、判定牌等明细点按头像位进 `SeatInspectPopover`（左侧复用桌面完整座位卡 + 右侧文字明细；Esc /
    遮罩 / ✕ 关闭，焦点回到座位）。日志/聊天在紧凑档收进顶栏「📜」抽屉。
  - 手牌重叠靠相邻牌的负外边距与按 `handList` 宽度求值的百分比外边距：`HandCard` 必须是 `handList` 的直接
    flex 子项（不要包 div，否则每张牌都是各自包裹层的 `:first-of-type`），张数经 `--hand-n` 写在 `handList` 上。
- **重连重试先确认房间还在**：横幅「重试」走 `useMultiplayerRoom.retryConnect`——先 `GET /api/rooms/:id`，
  不存在则回「房间不存在」页；仍在才 `HGC.retryConnect()` 重新开流。等待阶段的快速房在 SSE 断开时即被服务端销毁，
  而 EventSource 对 404 永久失败且不暴露状态码，直接重试只会停在「重连失败」。

## 测试

```bash
pnpm test              # 运行 core 项目（默认；技能测试见下）
pnpm test:skills       # 运行技能测试项目
pnpm test:all          # 运行全部 Vitest 测试（core + skills）
pnpm test -- tests/unit/state.test.ts  # 运行单个文件
pnpm test:watch        # 监听模式
```

日常只跑变更相关测试：`pnpm test --changed --maxWorkers=2`（core）或
`pnpm test:all --changed --maxWorkers=2`（含技能）。确需全量时显式限制并发。
叠加路径过滤必须写成 `--changed=HEAD <路径…>`（等号给 `--changed` 赋值）；`--changed <路径>`（空格分隔）会把
路径当成变更集本身而忽略过滤。用 fs/AST 扫源码的静态契约测试不 import 被守护文件，必须加一行
`void import.meta.glob('../../src/engine/**/*.ts');` 把源码登记进模块图，否则只改源码时 `--changed` 不会选中它。

`tests/integration/enumeration-contract.test.ts` 是常驻的多种子枚举契约（默认 40 局，约 20 秒）：随机 5–8 名
武将打完整局，每个稳定点把全部候选座位的枚举动作过一遍引擎 validate，断言零漂移、零引擎 error、零停滞。
出现新的「技能 / 卡牌 / prompt 形态」漂移时按失败消息里的 `skillId:actionType:reason` 与样例 params 定位；
`ENUM_CONTRACT_GAMES=<n>` 调局数，`ENUM_CONTRACT_ONLY=<i,j>` 定向复现，`ENUM_CONTRACT_SKIP=1` 仅限修复进行中
的定向调试。测试夹具直接驱动引擎开局时，启动第一回合的三个 atom 必须包在 `runDetached(state, …)` 里
（与 dispatch 的 execute 同款记账），否则主公首个自动阶段的技能询问会挂到 30 秒真实超时并被绕过。

## 文件结构

- `src/client/` — 前端 React 应用（含 `headless/` 无头客户端与 AI 枚举）
- `src/engine/` — 游戏引擎（纯逻辑）
  - `skills/` — 武将与装备技能实现（`SkillModule`），按技能单文件（汉字命名），`skills/cards/` 为卡牌效果（`index.ts` 是 CardEffect 注册入口，容器在 `flows/card-effect-registry.ts`）
  - `modes/` — 规则包实现（`身份局.ts`/`1v1.ts`）与开局组合根 `bootstrap.ts`；模式接口与动态加载表在 `rules/types.ts`、`rules/registry.ts`
  - `data/characters/` — 角色声明（`CharacterConfig`），按势力组织
  - `core/`、`atoms/`、`flows/`、`rules/`、`view/`、`types/` — 引擎核心（调度/原子操作/流程/规则/视图投影/类型）
  - `index.ts` — 引擎对外唯一入口（门面 re-export）
- `src/server/` — 后端服务器（Hono REST + SSE）
- `src/ai-mcp/` — AI agent 用的 MCP server（stdio）
- `src/db/` — PGlite + drizzle（用户/会话/房间元数据）
- `tests/` — 测试
- `docs/` — 设计文档和实现计划

## 环境

- Node.js >= 22
- pnpm
- 开发服务器：`pnpm dev`（端口 3930）

### 端口测试规范（CRITICAL）

- **所有本地 HTTP/REST/SSE 测试一律走 3930 端口**（`http://localhost:3930`）——这是 vite dev server 的唯一监听端口，前端和 Hono REST API 共享该端口。
- 启动 dev server 前必须先确认 3930 端口空闲；**若已有实例在跑，先 kill 掉再启动**，否则新实例会因端口占用失败、或请求被打到旧实例（携带过时的 SSR 模块缓存，表现为新加路由 404）。
  ```bash
  # 检查并清理 3930 占用
  ss -ltnp 2>/dev/null | grep 3930 && pkill -f 'vite.*3930|node.*vite' || true
  ```
- vite dev server 的 SSR 模块缓存（`server.ssrLoadModule`）在进程内首次加载后固定，**改 server 代码后仅靠重启进程不一定够**：若遇到新路由/新逻辑不生效（如新端点 404），清 vite 缓存目录再重启：
  ```bash
  rm -rf node_modules/.vite node_modules/.vite-temp && pnpm dev
  ```

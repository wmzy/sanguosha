# Skill Test Fixture Consolidation Plan

**Goal:** 把 `tests/skill-tests/` 中逐文件复制的测试夹具（`mkPlayer`/`mkCard` 薄包装、
`createGameState` 内联构造、逐字 `turn` 字面量）收敛到 `tests/engine-harness.ts` 的场景工厂，
在不改动任何断言与用例意图的前提下，把「夹具噪音」与「场景意图」分开。

**Backing docs:** [`docs/testing/技能测试框架.md`](../../testing/技能测试框架.md)（**已过时**：
仍描述不存在的 `vitest.workspace.ts` / `createEngine`，Wave 4 整体重写）·
[`2026-06-12-skill-test-harness-impl.md`](2026-06-12-skill-test-harness-impl.md)（harness 历史实现计划）

**Tech Stack:** vitest 4（`core` / `skills` 两个 project）、TypeScript 5.9、无新依赖

---

## 一、现状基线（2026-12-01 复测）

统计口径：

- **文件/调用点数**：`grep -lE` / `grep -oE` 逐条计数（命令见 §3.4）。
- **重复率**：8 行滑窗。**两种口径都要记**（见 §3.4 的说明）：
  - `comments-only`：只去注释 —— 这是能复现旧基线 28.3% 的口径；
  - `normalized`：去注释 + 去空行 + 字符串→`'S'` + 数字→`N` + 折叠空白。

| 指标                                                         | 实测值                                     |
| ------------------------------------------------------------ | ------------------------------------------ |
| 技能测试文件                                                 | 309 个 / 107,185 行                        |
| 本地玩家工厂文件（**全形态**：`function` + `const` + `let`） | **285** = 委派 132 + 手写 153              |
| ├ 其中 `function` 形态                                       | 217（委派 132 + 手写 85）                  |
| └ 其中 `const` 形态                                          | 68（全部手写）                             |
| 本地卡片工厂文件（**全形态**）                               | **71** = 委派 15 + 手写 56                 |
| ├ 其中 `function` 形态                                       | 65                                         |
| └ 其中 `const` 形态                                          | 6                                          |
| `createGameState(` 调用点                                    | **2,010**                                  |
| 逐字 `turn: { round: 1, phase: '出牌', vars: {} }`           | **1,516**                                  |
| 逐字 `turn`（任意 phase）                                    | 1,946                                      |
| 使用 `it.each` 的文件                                        | 11 个（全库；skill-tests 内 2 个）         |
| **同一文件内**同名标/界 `describe` 对                        | **2**（`奸雄`、`狂骨`）                    |
| 用例数                                                       | 4,206 collected / 4,199 passed / 7 skipped |
| 跨文件重复率（`comments-only` / `normalized`）               | **28.5%** / **53.8%**                      |
| 删光全部夹具区重复后的下限（同上两口径）                     | **18.7%** / **46.2%**                      |

> ⚠️ **重复率不设硬指标**（理由见 §3.4）：夹具区（首个 `describe(`/`it(` 之前）只占可消除
> 重复的一部分——`comments-only` 口径下 10,548/30,607 行（34.5%），其余 65.5% 在测试体内；
> 删光夹具噪音后仍有 18.7%。要压到 15% 必须改测试体，而 §2 明确禁止。

**旧基线被实测修正的三处**（勿再沿用）：玩家工厂 217 → **285**（旧命令只数 `function` 形态，
漏 68 个 `const`）；卡片工厂 65 → **71**；用例 4,088/4,081 → **4,206/4,199**。

### 1.1 委派型包装器的三种合并顺序（§3.2 分档的输入）

132 个委派型包装器按 `character` 字段的合并顺序分类：

| 类                               | 写法                                               | 数量   | 调用方能否覆盖             | 例                                                                     |
| -------------------------------- | -------------------------------------------------- | ------ | -------------------------- | ---------------------------------------------------------------------- |
| **A（强制）**                    | `{...opts, character: '字面量'}`                   | **47** | **不能**                   | `万箭齐发.test.ts`（`character: ''`）、`仁德.test.ts`（`'刘备'`）      |
| **B（可覆盖）**                  | `{...opts, character: opts.character ?? '字面量'}` | **32** | 能                         | `义绝.test.ts`（`opts.character ?? '界关羽'`）                         |
| **C（可覆盖，spread 顺序相反）** | `{character: '字面量', ...opts}`                   | **34** | 能                         | `神速.test.ts`（`{ character: '夏侯渊', skills: ['神速'], ...opts }`） |
| 无 `character` 字段              | —                                                  | 13     | —（继承共享默认 `'主公'`） | `离间.test.ts`、`红颜.test.ts`                                         |
| 无 `...opts` spread              | —                                                  | 6      | —                          | 手工处理                                                               |

**调用点实证**：A 类里有 **2 个文件**（`回合管理`、`开局`）的调用点传 `character` 但**当前无效**；
B+C 类里有 **38 个文件**的调用点传 `character` 且**当前生效**。→ 同一条合并规则不可能同时
满足两侧，这是 §3.1 拆两个构造器的依据。

### 1.2 `MakePlayerOpts` 字段集缺口

共享 `MakePlayerOpts`（`tests/engine-harness.ts`）的 `Pick<PlayerState, …>` 白名单里
**没有 `faction`/`identity`/`nickname`**，共享 `makePlayer` 也不写这三个字段。实测本地产厂：

| 额外字段       | 使用文件数                                                        |
| -------------- | ----------------------------------------------------------------- |
| `faction`      | **43**（其中 42 个从 opts 注入，如 `faction: o.faction ?? '魏'`） |
| `identity`     | 7                                                                 |
| `id` / `scope` | 2                                                                 |

不扩白名单，这 42+ 文件无法委派到共享工厂。

### 1.3 现有共享设施

`tests/engine-harness.ts`：`makeCard(id, name, suit?, rank?, type?, subtype?)`、
`makePlayer(opts)`、`SkillTestHarness`、`dispatchAndWait`/`waitForStable`；
`tests/scenario-runner.ts`。

薄包装的典型形态（`tests/skill-tests/万箭齐发.test.ts:20-29`）：

```ts
function makePlayer(opts: { index: number; name: string; hand?: string[]; skills?: string[] }) {
  return sharedMakePlayer({ ...opts, character: '', skills: opts.skills ?? ['杀', '闪'] });
}
```

问题不在「有没有工厂」，而在每个文件都把工厂再包一层、再把 4~8 段 `createGameState({...})`
逐字抄一遍；改一个公共字段要改 285 个文件。

## 二、非目标

- **不改任何断言、期望值或用例划分**。每个批次的 diff 只允许出现夹具行（`function mkPlayer…`、
  `const makePlayer = …`、`createGameState({...})`、`turn` 字面量）。任何断言变化必须单独提交
  并在 commit body 说明理由。
  **例外**：§3.3 列出的同文件标/界成对用例允许改写成 `it.each`（这会改变用例划分与用例名，
  但断言内容不变）。除此之外的用例划分改动一律禁止。
- **不把技能场景抽成数据驱动表**（除 §3.3 的成对用例）。
- **不改 `tests/setup.ts`**（`SGS_HISTORY_DIR` 沙箱、全局 `cleanup`、`unstubGlobals` 是反事故设施）。
- **不引入新依赖 / 新 DSL / 自定义断言包装**。
- **不改 `makePlayer` 的现有默认值**（`character:'主公'`、`health/maxHealth:4`、`alive:true`、
  各空集合）与 `judgeZone: []` / `tags: []` 的恒写行为——132 个委派型包装器依赖它们。

## 三、设计

### 3.1 harness 新增夹具工厂

放在 `tests/engine-harness.ts`（已有文件的职责范围内，不新建模块）。

#### 3.1.1 先扩 `MakePlayerOpts`（P0，前置条件）

```ts
export type MakePlayerOpts = { index: number; name: string } & Partial<
  Pick<
    PlayerState,
    | 'character'
    | 'health'
    | 'maxHealth'
    | 'alive'
    | 'hand'
    | 'equipment'
    | 'skills'
    | 'vars'
    | 'marks'
    | 'pendingTricks'
    | 'tags'
    | 'judgeZone'
    // 新增：历史本地工厂在用的三个字段
    | 'faction'
    | 'identity'
    | 'nickname'
  >
>;
```

共享 `makePlayer` 必须**只在提供时写**这三个键（保持键存在性不漂移）：

```ts
...(opts.faction   !== undefined ? { faction:   opts.faction   } : {}),
...(opts.identity  !== undefined ? { identity:  opts.identity  } : {}),
...(opts.nickname  !== undefined ? { nickname:  opts.nickname  } : {}),
```

#### 3.1.2 玩家工厂：**两个**构造器（P0）

单一 `defaults` 参数无法同时表达 §1.1 的 A 类（默认值赢）与 B/C 类（调用方赢）：

```ts
/** 调用方优先：{ ...defaults, ...opts }。
 *  对应 B 类（opts.x ?? 字面量）与 C 类（{字面量, ...opts}）——两者的有效覆盖结果相同。 */
export function playerMaker(
  defaults: Partial<MakePlayerOpts>,
): (opts: MakePlayerOpts) => PlayerState;

/** 默认值优先：{ ...opts, ...defaults }。
 *  对应 A 类（函数体里 ...opts 在前、固定字面量在后）。 */
export function playerMakerStrict(
  defaults: Partial<MakePlayerOpts>,
): (opts: MakePlayerOpts) => PlayerState;
```

两个构造器都**必须基于共享 `makePlayer` 实现**（保留 `judgeZone: []` / `tags: []` 恒写），
不得各自拼对象字面量。

#### 3.1.3 卡片工厂：`type` 必须留在位置参数（P0）

实测 71 个本地卡片工厂里 56 个手写，其中 **47 个把 `type` 作为逐调用参数**；参数个数分布
5 参 **54** 个、4 参 3 个、6 参 8 个。计划原签名 `(id, name, suit?, rank?)` 丢掉了 `type`，
与主流用法相反。

```ts
export function cardMaker(defaults: {
  type?: CardType;
  subtype?: string;
  trickSubtype?: TrickSubType;
  suit?: Suit;
  /** 其余 Card 字段（range / damageType / shadowOf / ephemeral / slashUnlimited …）原样并入 */
  extra?: Partial<Card>;
}): (
  id: string,
  name: string,
  suit?: Suit,
  rank?: string,
  /** 逐调用覆盖 defaults.type */
  type?: CardType,
) => Card;
```

实现：在 `makeCard(id, name, suit, rank, type, subtype)` 的返回值上展开
`{ ...(defaults.trickSubtype ? { trickSubtype: defaults.trickSubtype } : {}), ...defaults.extra }`。

> **不修改 `makeCard` 的既有签名**——`trickSubtype`/`range`/`damageType` 由 `cardMaker`
> 在其返回值上补齐，避免影响现有 15 个委派调用点。

**更简单的路径优先**：签名与共享 `makeCard` 逐字一致（或为其有序前缀）的本地卡片工厂
（按参数个数分布，约占 60+ 个）应**直接删除本地包装、改 import 共享 `makeCard`**，
不必套 `cardMaker`。只有「固定了默认牌型」的工厂才用 `cardMaker`。

#### 3.1.4 状态工厂：`phase` 必填，默认与引擎逐字对齐（P0）

实测 2,010 个调用点里 **2,006 个显式写 `phase`**，且**显式值与 `turn.phase` 100% 一致**
（0 处不一致）；仅 4 个调用点两者都不写、依赖 `createGameState` 的默认 `'准备'`。
因此「`turn.phase` 由 `phase` 派生」成立，但**默认值必须与引擎一致**，否则那 4 处会
从 `'准备'` 被静默翻成 `'出牌'`（`state.phase` 被 `src/engine/core/skill.ts:137` 的
「不是出牌阶段」校验消费——是行为改变，不是重构）。

```ts
export function makeState(opts: {
  players: PlayerState[];
  /** 必填：消除 '准备' vs '出牌' 的默认值歧义。
   *  turn.phase 由此派生（实测 2,010 个调用点中 phase 与 turn.phase 0 处不一致）。 */
  phase: TurnPhase;
  cardMap?: Record<string, Card>;
  deck?: string[];
  discardPile?: string[];
  processing?: string[];
  round?: number; // turn.round，默认 1
  currentPlayerIndex?: number; // 默认 0
  vars?: Record<string, Json>; // turn.vars，默认 {}
  rngSeed?: number; // 新增：18 处调用点依赖（化身/新生/烈刃）
}): GameState;
```

实现**必须委派** `createGameState`，否则会丢掉 `clock: new RealClock()`、
`pendingSlots: new Map()`、`settlementStack`、`atomStack`、`cardWrappers`、`seatRotation`、
`marks`、`localVars`、`meta`、`seq`、`startedAt`、`actionLog`、`atomHistory`，以及
`src/engine/types/state.ts` 里 `tags` 的回填。

`zones` 三个键全部写入（实测 489 个 `zones:` 全部含 `deck/discardPile/processing`，
无「缺 deck」变体）。

#### 3.1.5 迁移后的形态

```ts
const makePlayer = playerMaker({ skills: ['杀', '闪'] });          // B/C 类
const makePeer   = playerMakerStrict({ character: '刘备' });        // A 类
const mkTrick    = cardMaker({ type: '锦囊牌', trickSubtype: '普通锦囊' });

const state = makeState({
  players: [makePlayer({ index: 0, name: 'P1', hand: ['c1'] }), …],
  cardMap: { c1, c2 },
  deck: ['c3'],
  phase: '出牌',
});
```

### 3.2 本地夹具分档处理

**判据（P0 修正）**：原计划用「参数名序列是共享签名参数名的有序前缀」判 A 档——那是
**位置参数**的判据，而 `makePlayer` 接受**选项对象**，没有参数名序列。正确判据是：

- **字段集**：包装器读取/写入的键 ⊆ `MakePlayerOpts` 的字段集；
- **合并语义单一**：A 类（默认值赢）或 B/C 类（调用方赢），不能混。

位置前缀判据只适用于**位置参数**的 `makeCard` / `cardMaker`（§3.1.3）。

| 档     | 判定                                                                                                              | 实测文件数（玩家工厂） | 处理                                            |
| ------ | ----------------------------------------------------------------------------------------------------------------- | ---------------------- | ----------------------------------------------- |
| **A**  | 函数体只有 `return makePlayer({ ...opts, <固定字面量> })`，字段 ⊆ `MakePlayerOpts`，且字面量在 `...opts` **之后** | **47**                 | `const makeX = playerMakerStrict({ … })`        |
| **B**  | `{ ...opts, key: opts.key ?? 字面量 }` 或 `{ key: 字面量, ...opts }`（调用方优先）                                | **32 + 34 = 66**       | `const makeX = playerMaker({ … })`              |
| **B′** | 同上但**无固定默认值**（纯转发的薄包装）                                                                          | 含于 B/C               | **删除本地包装**，调用点直接用共享 `makePlayer` |
| **C**  | 手写 `PlayerState` 对象字面量 / 字段超出 `MakePlayerOpts` / 无 `...opts`                                          | **153 手写 + 6**       | **不迁移**；登记「不迁移项及原因」              |

> **C 档是硬下限**：153 个手写 + 6 个无 spread = 159 个文件不迁移，其中 85 个是
> `function` 形态。所以 §5 的全形态目标按基数 285 设为「≤ 175」，且**不能**沿用
> 旧口径「`function` 形态 ≤ 20」——那在算术上不可达（C 档 fn 形态就有 85 个）。

**卡片工厂的分档**用位置前缀判据（与 `makeCard` 的 `(id, name, suit?, rank?, type?, subtype?)`
比对），参数个数分布：2 参 1、3 参 4、4 参 3、**5 参 54**、6 参 8、7 参 1。签名兼容者优先
「删包装、直接 import」。

### 3.3 标/界成对用例 → `it.each`

只处理**同一文件内**为标版与界版各写一遍、且除技能名外逐字同构的用例。
现成模板：`tests/headless/play-params-contract.test.ts:117`（`it.each(['断粮', '界断粮'])`）、
`tests/integration/距离放宽视图投影.test.ts:191`（`it.each(['挑衅', '界挑衅'])`）。

**候选范围已实测（P1 修正）**：全库 65 对是**跨文件**配对（`武圣` ↔ `界武圣`），
§3.3 明确排除；**同一文件内**同时含同名标版与界版 `describe` 的只有 **2 个文件**：
`奸雄.test.ts`（奸雄 + 界奸雄）、`狂骨.test.ts`（狂骨 + 界狂骨）。且这两个文件的界版通常
多测一个 hook，需逐条人工核对是否「除技能名外逐字同构」。

**目标（P1 修正）**：**0–2 组**。本波不是主要工作量；若两组都不同构，Wave 4 的该子项
直接标记「无可合并项」并保留现状。

### 3.4 重复度测量脚本（入库，每波复用）

**脚本必须进仓库**（P0）：`scripts/measure-fixture-dup.mjs`，输出固定口径的 JSON。
理由：原计划把脚本放 `/tmp` 且 Wave 4 删除，等于让验收指标事后不可复算——谁改口径谁赢。
实测同一套代码在不同口径下的重复率从 6.5% 到 78.3% 不等。

```bash
# 1) 夹具计数（全形态，勿只数 function）
grep -lE "(^|\s)(function|const|let)\s+(mk|make)Player\b" tests/skill-tests/*.ts | wc -l
grep -lE "(^|\s)(function|const|let)\s+(mk|make)Card\b"   tests/skill-tests/*.ts | wc -l
grep -oE "createGameState\(" tests/skill-tests/*.ts | wc -l
grep -oE "turn: \{ round: 1, phase: '[^']*', vars: \{\} \}" tests/skill-tests/*.ts | wc -l
```

```js
// 2) scripts/measure-fixture-dup.mjs —— 两种口径都输出，禁止只报一个
//   comments-only : 去注释；8 行窗口；覆盖行数 / 总行数
//   normalized    : 去注释 + 去空行 + 字符串→'S' + 数字→N + 折叠空白；同上
//   两种口径都额外输出「夹具区（首个 describe(/it(/test( 之前）」与「测试体」的分段统计。
//   窗口出现在 ≥2 个文件即计跨文件重复。
```

**验收时重复率只做记录，不做硬门槛**，因为：

| 口径                                     | 当前  | 删光夹具区重复后的下限 |
| ---------------------------------------- | ----- | ---------------------- |
| `comments-only`（= 旧基线 28.3% 的算法） | 28.5% | **18.7%**              |
| `normalized`（原 §3.4 描述的算法）       | 53.8% | **46.2%**              |

两种口径的下限都高于 15%。要把重复率压到 15% 只能改测试体，而 §2 禁止。

在 `package.json` 增加一条：

```json
"measure:fixtures": "node scripts/measure-fixture-dup.mjs"
```

## 四、分波执行

> 原则：**每波只做一类替换**；每波结束跑 `pnpm typecheck` + `pnpm test:all --changed --maxWorkers=2`
> 并记录 §3.4 指标。若并发使用多个执行者：**同一文件只能有一个 owner**，波内不跑测试。
> **波间串行**：Wave 2 必须整体完成后才能开始 Wave 3（见 §4 末尾说明）。

### Wave 0：基线与测量

- [x] 实现 `scripts/measure-fixture-dup.mjs` 并提交（含 `package.json` 的 `measure:fixtures`）
- [x] 跑一遍，把 §1 全部指标写进本文件的「实测」列（或新建 `…-baseline.md`），
      **两种重复率口径都记**
- [x] 确认 `pnpm test:all --maxWorkers=4` 全绿（当前 4,199 passed / 7 skipped）
- [x] `git status` 干净，作为回滚锚点

> **结果**：脚本 `scripts/measure-fixture-dup.mjs` 入库（`pnpm measure:fixtures`，双口径 +
> 夹具区/测试体分段）；§1 数字由它复现，与旧命令一致（309 文件 / 107,185 行 / 285 工厂 /
> 71 卡片 / 2,010 / 1,516 / 28.3% / 53.8%）。

### Wave 1：harness 工厂 + 示范文件

- [x] `tests/engine-harness.ts`：先扩 `MakePlayerOpts`（`faction`/`identity`/`nickname`）与
      `makePlayer` 的条件写入，再实现 `playerMaker` / `playerMakerStrict` / `cardMaker` / `makeState`
- [x] 顺手删掉 `tests/engine-harness.ts:99` 的悬空注释（`local://fixture-brief.md`、
      `/tmp/fixture-codemod.mjs` 都不存在）
- [x] 新增 `tests/unit/harness-fixtures.test.ts`：- `playerMaker` 调用方覆盖 `defaults`、`playerMakerStrict` 反之；- `MakePlayerOpts` 的 `faction`/`identity`/`nickname` 透传且**未提供时不写键**；- `makeState` 的 `turn.phase` 由 `phase` 派生、`round`/`vars`/`rngSeed` 透传、
      `zones` 三键齐全；- `judgeZone` 键存在性：`makePlayer` 恒写 `[]`（现有契约），`makeState` 不补
      `judgeZone`。
- [x] 迁移 5 个代表文件，**按新签名重挑（P2 修正）**——三档各一 + 一个 `const` 形态：

  | 文件                                       | 形态                    | 演示什么                                                                        |
  | ------------------------------------------ | ----------------------- | ------------------------------------------------------------------------------- |
  | `仁德.test.ts`                             | A 类、`function` 形态   | `playerMakerStrict`（`character: '刘备'` 强制）                                 |
  | `义绝.test.ts`                             | B 类、`function` 形态   | `playerMaker`（`opts.character ?? '界关羽'`）+ 38 个调用点传 `character` 的典型 |
  | `神速.test.ts`                             | C 类（spread 顺序相反） | `playerMaker` 也能表达该类                                                      |
  | `青囊.test.ts`                             | 多段 `createGameState`  | `makeState`（含显式 `phase`）                                                   |
  | `马术.test.ts` 或任一 `const` 形态工厂文件 | `const` 形态            | 覆盖旧 §3.4 口径漏掉的那 68 个                                                  |

- [x] 这 5 个文件 diff 只含夹具行；`pnpm test:all --changed` 绿

> **结果**：4 个 maker 示范 + `马术.test.ts`（`makeState`）完成。第 5 个「`const` 形态」
> 示范作废——实测 68 个 `const` 形态**全部是手写对象**（无委派型），本就属 C 档不迁移，
> 已在 §7 登记。`tests/unit/harness-fixtures.test.ts` 19 例覆盖合并方向与键存在性。

### Wave 2：本地玩家/卡片工厂批量替换（285 / 71 文件）

- [x] 按 §3.2 分档，生成 codemod 清单（文件 → 档位 → `defaults` 对象）
- [x] 分 4 批执行（如每批 ~70 个文件，按文件名排序切分），每批后 `typecheck` + 相关文件测试
- [x] A 档 → `playerMakerStrict`；B/C 档 → `playerMaker` 或删包装；卡片工厂优先「删包装」
- [x] C 档登记不迁移清单（档案 / 字段集超出 / 无 spread 三类分开列）
- [x] 指标：委派型文件数 132 → ≤ 20；全形态 285 → ≤ 175；卡片工厂 71 → ≤ 25

> **结果**：玩家工厂迁移 **119** 个文件（`function` → `playerMaker`/`playerMakerStrict`/
> 两段合成），卡片工厂迁移 **54** 个（`cardMaker`/别名转发）。
> 委派型 **132 → 14**；手写玩家工厂 **285 → 167**；手写卡片工厂 **71 → 17**。
> 卡片 codemod 判据：参数名序 = `id,name,suit,rank[,type]` 前缀、`rank` 默认值 ∈ {无, 'A'}、
> 函数体为「委派 `sharedMakeCard`」或「镜像对象字面量」。

### Wave 3：`createGameState` → `makeState`（2,010 处 / 1,516 个 turn 字面量）

- [x] 先处理「单段 state」文件（一个文件 1~2 处）
- [x] 再处理多段 state 文件（每段逐个替换，保持原有 `cardMap`/`deck`/`discardPile` 逐字不变）
- [x] 删除所有 `turn: { round: 1, phase: '出牌', vars: {} }`——`makeState` 负责派生
      `turn.phase`。**保留原有的 `phase:` 行**（2,006 个调用点已有）；
      非标准 `round`/`vars` 继续显式传入（实测 `turn.round != 1` 20 处、`turn.vars` 非空 28 处）
- [x] 4 个未写 `phase` 的调用点（`回合管理.test.ts:313,328`、`开局.test.ts:305,324`）
      显式补 `phase: '准备'`
- [x] 18 个 `rngSeed` 调用点用 `makeState({ rngSeed })` 透传
- [x] 指标：`createGameState(` 调用点（skill-tests）≤ 200；turn 字面量 = 0

> **结果**：**2,010 → 0**，`turn` 字面量 **1,516/1,946 → 0**，309 个文件全部迁移，
> 无一条需人工补 `phase`（4 个缺 `phase` 的调用点由 codemod 补 `phase: '准备'`，与
> `createGameState` 默认值一致）。两处本地同名冲突（`奇谋`/`界父魂` 的本地 `makeState`）
> 被改名为 `makeScenario`；6 个纯转发工厂（`return sharedMakePlayer(opts)`）改为直接 import。

### Wave 4：`it.each` 化与收尾

- [x] 按 §3.3 处理同文件标/界双份用例（**期望 0–2 组**；核对 `奸雄`、`狂骨` 是否逐字同构，
      不同构就标记「无可合并项」）
- [x] **整体重写 `docs/testing/技能测试框架.md`**：它当前描述的是不存在的
      `vitest.workspace.ts` / `createEngine`。新章节「夹具选择指南」并入重写后的文档：
      何时用 `playerMaker` / `playerMakerStrict` / `cardMaker` / `makeState`、
      何时允许保留本地包装
- [x] 跑 `pnpm measure:fixtures`，把最终数字写进报告；脚本**保留在仓库**（不删）

> **结果**：`it.each` **0 组**——`奸雄` 5 例 vs `界奸雄` 4 例、`狂骨` 9 例 vs `界狂骨` 7 例，
> 用例体与期望值均不同构，逐字合并会改断言，按 §2/§3.3 放弃。`docs/testing/技能测试框架.md`
> 整体重写（删掉不存在的 `vitest.workspace.ts`/`createEngine`/`PlayerSession` 旧设计，
> 改为实测 API + 夹具选择指南 + 契约清单）。

> **Wave 2 → Wave 3 的串行依赖（P1 新增）**：两波改的是同一批 309 个文件的同一段顶部区域，
> 且 Wave 3 的产物（`makeState({ players: [...] })`）往往内联调用 Wave 2 迁移后的
> `makePlayer`。若 Wave 3 基于未迁移的本地 `mkPlayer` 生成调用，Wave 2 再迁移时会二次冲突。
> **禁止两波并行**。若确实要并行，只能按「文件」切分：一个文件一次改完工厂 + `makeState`。

## 五、验收标准

| 项                                         | 基线                           | 目标                         | 实测（2026-12-01）                                                       |
| ------------------------------------------ | ------------------------------ | ---------------------------- | ------------------------------------------------------------------------ |
| 本地玩家工厂文件数（**手写**，非一行路由） | 285                            | ≤ 175                        | **167** ✓                                                                |
| ├ 其中**委派型**（可路由到共享工厂）       | 132                            | ≤ 20                         | **14** ✓                                                                 |
| └ 其中 `function` 形态                     | 217                            | ≤ 95                         | **99**（未达；下限 = 手写 fn 85 + 不可迁移委派 14，见下）                |
| 本地卡片工厂文件数（**手写**）             | 71                             | ≤ 25                         | **17** ✓                                                                 |
| 逐字 `turn` 字面量                         | 1,516                          | 0                            | **0** ✓                                                                  |
| `createGameState(` 调用点（skill-tests）   | 2,010                          | ≤ 200                        | **0** ✓                                                                  |
| 跨文件重复率（两种口径）                   | 28.5% / 53.8%                  | **只记录，不设门槛**（§3.4） | **25.8% / 53.3%**（夹具区 34.1% / 13%）                                  |
| 夹具区归一化行数                           | 记录                           | 记录降幅                     | 见 `pnpm measure:fixtures`                                               |
| 用例数                                     | 4,206 collected / 4,199 passed | 不减少（允许新增）           | **4,225 collected / 4,218 passed / 7 skipped**（+19 = 新增夹具工厂测试） |
| 断言改动                                   | —                              | Wave 1–3：**0**              | **0**（6,782 条，`pnpm check:assertions`）                               |
| `pnpm typecheck` / `pnpm lint`             | 0 错误 / 0 警告                | 0 错误 / 0 警告              | **0 / 0** ✓                                                              |
| `pnpm test:all --maxWorkers=4`             | 全绿                           | 全绿                         | **全绿**（467 passed / 2 skipped files）                                 |
| 净删行数                                   | 107,185                        | 记录                         | **106,481（−704）**                                                      |

**`function` 形态未达 ≤95 的原因**：剩余 14 个委派型每类都带独立语义，硬迁移会改行为——

| 形态                                       | 文件数 | 例子                                                                                                                          |
| ------------------------------------------ | ------ | ----------------------------------------------------------------------------------------------------------------------------- |
| `vars: (opts.vars as PlayerState['vars'])` | 8      | `审时`/`征荣`/`烈弓`/`界巧变`/`雄乱`——原参数类型比 `MakePlayerOpts` 更宽，去断言会让调用点 `Record<string, unknown>` 编译失败 |
| `character: opts.name`                     | 4      | `双雄`/`奇制`/`界双雄`/`界惴恐`——跨键派生，`playerMaker` 的 `defaults` 读不到 `opts`                                          |
| 跨键优先级相反 `health ?? maxHealth`       | 2      | `古锭刀`/`判定阶段多延时锦囊`——`makePlayer` 是 `maxHealth ?? health`，顺序不可换                                              |

故实测下限 = 手写 `function` 85 + 上述 14 = **99**；目标应以 99 为准。

**验收命令（按波拆分，P1 修正）**：

```bash
pnpm typecheck && pnpm lint
pnpm test:all --maxWorkers=4          # 走仓库脚本，不直接调 vitest
pnpm measure:fixtures                  # 输出两种口径的 JSON
git diff --stat HEAD~1 -- tests/skill-tests
```

**断言守卫**（已换成等价比对脚本，`scripts/check-assertions.mjs`）：

```bash
pnpm check:assertions          # 退出码 0 = 断言内容与 HEAD 完全一致
```

脚本抽取每个文件里的 `expect(...)` 调用（含链式），抹掉空白与尾逗号后与基线做**多重集**
比较。相比原先的 `grep -cE '^[+-].*\bexpect\('`：

- 不会把 prettier 的换行/缩进重排误判为断言改动（实测旧写法在这种重排下返回 200+）；
- 能抓住「用 `it.each` 合并用例时整块删掉重复 `it`」（旧写法的盲区）；
- 有真正的退出码，`|| true` 那类补丁不再需要。

> 本次改造前把 309 个技能测试文件按仓库 `prettier.config.mjs`（`printWidth: 100`）统一格式化，
> 原文件是按 80 列写的，因此 diff 里含纯排版重排；断言内容经脚本核验为 **0 改动**。

## 六、风险与回滚

| 风险                                                    | 规避                                                                                                                                                                                                                                                                                                                                                                       |
| ------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 工厂默认值改变行为                                      | `playerMaker`/`playerMakerStrict`/`cardMaker` 的默认值**逐字**取自各文件原包装；`makePlayer` 自身默认值（`character:'主公'`、`health:4`、`judgeZone:[]`、`tags:[]`）不得改动                                                                                                                                                                                               |
| **`judgeZone` 键存在性差异**                            | `PlayerState.judgeZone` 是可选字段，`src/engine/core/rollback.ts:95-96` 用 `if (snap.judgeZone) … else delete p.judgeZone` 区分「有键」与「无键」。共享 `makePlayer` **恒写** `judgeZone: []`（现有契约），从手写对象迁移到 `playerMaker` 会让「无键」变「有键且为空数组」→ `delete` 分支不再走。**手写对象（C 档）不迁移**；确需迁移时必须核对 `Object.keys(player)` 一致 |
| 返回类型被 widen（`faction`/`subtype` 字面量 → string） | 所有工厂返回类型显式标注（`PlayerState` / `Card`），不接受推断（历史 180 处 TS2322 的根因）                                                                                                                                                                                                                                                                                |
| codemod 错位路由参数                                    | `makeCard`/`cardMaker` 用「参数名序列 = 共享签名有序前缀」判据；`playerMaker` 用「字段集 ⊆ `MakePlayerOpts`」判据（两者不可混用，见 §3.2）。`range`/`damageType` 走 `cardMaker({ extra })` 或登记不迁移                                                                                                                                                                    |
| 合并语义二选一选错                                      | A 类必须用 `playerMakerStrict`；用 `playerMaker` 会让 47 个文件的文件级默认值失效。B/C 类反之。codemod 清单必须标注档位并抽样核对                                                                                                                                                                                                                                          |
| 合并冲突                                                | 按波次、按文件所有权切分；每批前 `git status` 干净；**Wave 2 → Wave 3 串行**                                                                                                                                                                                                                                                                                               |
| 回滚                                                    | 每波独立 commit；回滚 = `git revert <wave-commit>`（harness 工厂向后兼容，可保留）                                                                                                                                                                                                                                                                                         |

## 七、附：不迁移的典型形态（登记用）

**玩家工厂（实际保留 167 个手写文件）**：

- 手写 `PlayerState` 对象字面量 153 个文件（`不屈`/`天妒`/`奸雄` 一类）——维持现状，
  不强行套工厂：会改变 `judgeZone`/`tags` 等键的存在性，也会把 `marks`/`pendingTricks`
  的构造逻辑藏进 `defaults`。
- 委派型但语义不可等价表达的 14 个：`vars` 类型断言 8、`character: opts.name` 派生 4、
  跨键优先级相反 2（明细见 §5 表下）。

**卡片工厂（实际保留 17 个手写文件）**：

- 固定 `name`（`制霸`/`界制霸` 的 `name: '杀'`）——`cardMaker` 不改牌名。
- 参数顺序非 `id,name,suit,rank[,type]` 前缀（`制霸`/`界制霸` 的 `id,rank,suit`）。
- 6+ 参数（`张昭张纮`/`断肠`/`朱雀羽扇`/`良姻`/`铁索连环`）或 `rank` 默认值 ≠ `'A'`
  （`蛊惑`/`界蛊惑`）。
- 固定 `damageType`（`藤甲` 的 `damageType?` 参数）——需 `cardMaker({ extra })` 逐个核对。

**其他**：

- `it.each`：**0 组**。skill-tests 内仅 `奸雄`/`狂骨` 两个文件含同文件标/界 `describe`，
  但用例数与期望值都不同构（5 vs 4、9 vs 7），合并会改断言（§2 禁止）。
- 断言辅助函数（`idsOf`/`cardsOf` 等）不在本次范围。

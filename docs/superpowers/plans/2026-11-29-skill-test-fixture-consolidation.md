# Skill Test Fixture Consolidation Plan

**Goal:** 把 `tests/skill-tests/` 中逐文件复制的测试夹具（`mkPlayer`/`mkCard` 薄包装、
`createGameState` 内联构造、逐字 `turn` 字面量）收敛到 `tests/engine-harness.ts` 的场景工厂，
在不改动任何断言与用例意图的前提下，把「夹具噪音」与「场景意图」分开。

**Backing docs:** [`docs/testing/技能测试框架.md`](../../testing/技能测试框架.md)（权威测试方案）·
[`2026-06-12-skill-test-harness-impl.md`](2026-06-12-skill-test-harness-impl.md)（harness 历史实现计划）

**Tech Stack:** vitest 4（`core` / `skills` 两个 project）、TypeScript 5.9、无新依赖

---

## 一、现状基线（2026-11-29 实测）

统计口径：`find tests/skill-tests -name '*.test.ts'` + `grep -oE` 计数；重复率用「归一化 8 行滑窗」扫描
（字符串/数字替换为占位符、去注释与平凡行；窗口在 ≥2 个文件出现即计为跨文件重复）。

| 指标 | 实测值 |
|---|---|
| 技能测试文件 | 309 个 / 107,185 行 |
| 本地定义 `mkPlayer`/`makePlayer` 的文件 | **217** 个 |
| 本地定义 `mkCard`/`makeCard` 的文件 | 65 个 |
| `createGameState(` 调用点 | **2,010** 处 |
| 逐字 `turn: { round: 1, phase: '出牌', vars: {} }` | **1,516** 处 |
| 使用 `it.each` 的文件 | 10 个（全库） |
| 归一化行重复率（skill-tests） | 48.9%（跨文件 28.3%） |

现有共享设施：`tests/engine-harness.ts`（`makeCard(id, name, suit?, rank?, type?, subtype?)`、
`makePlayer(opts)`、`SkillTestHarness`、`dispatchAndWait`/`waitForStable`）、`tests/scenario-runner.ts`。
薄包装的典型形态（`tests/skill-tests/万箭齐发.test.ts:18-29`）：

```ts
function makePlayer(opts: { index: number; name: string; hand?: string[]; skills?: string[] }) {
  return sharedMakePlayer({ ...opts, character: '', skills: opts.skills ?? ['杀', '闪'] });
}
```

问题不在「有没有工厂」，而在每个文件都把工厂再包一层、再把 4~8 段 `createGameState({...})`
逐字抄一遍；改一个公共字段要改 200+ 个文件。

## 二、非目标

- **不改任何断言、期望值或用例划分**。每个批次的 diff 只允许出现夹具行（`function mkPlayer…`、
  `createGameState({...})`、`turn` 字面量）。任何断言变化必须单独提交并在 commit body 说明理由。
- **不把技能场景抽成数据驱动表**（除标/界成对且逐字同构的用例，见 §3.3）。
- **不改 `tests/setup.ts`**（`SGS_HISTORY_DIR` 沙箱、全局 `cleanup`、`unstubGlobals` 是反事故设施）。
- **不引入新依赖 / 新 DSL / 自定义断言包装**。

## 三、设计

### 3.1 harness 新增三个夹具工厂

放在 `tests/engine-harness.ts`（已有文件的职责范围内，不新建模块）：

```ts
/** 按文件内固定默认值生成 makePlayer 变体:消除 217 个逐字薄包装。
 *  例:const makePlayer = playerMaker({ character: '', skills: ['杀', '闪'] });
 *  返回函数签名与 makePlayer 一致(index/name 必填)。 */
export function playerMaker(defaults: Partial<PlayerState>): (opts: MakePlayerOpts) => PlayerState;

/** 按文件内固定牌型生成 makeCard 变体:消除 65 个 mkCard 薄包装。
 *  例:const mkTrick = cardMaker({ type: '锦囊牌', trickSubtype: '普通锦囊' }); */
export function cardMaker(
  defaults: { type?: CardType; subtype?: string; trickSubtype?: TrickSubType; suit?: Suit },
): (id: string, name: string, suit?: Suit, rank?: string) => Card;

/** 出牌阶段标准局:替代内联 createGameState + 逐字 turn 字面量。
 *  默认:phase='出牌'、turn={round:1, phase, vars: {}}、currentPlayerIndex=0、
 *  zones={deck:[],discardPile:[],processing:[]}、cardMap={}。 */
export function makeState(opts: {
  players: PlayerState[];
  cardMap?: Record<string, Card>;
  deck?: string[];
  discardPile?: string[];
  processing?: string[];
  phase?: TurnPhase;
  round?: number;
  currentPlayerIndex?: number;
  vars?: Record<string, Json>;
}): GameState;
```

迁移后每个文件顶部的夹具从 20~35 行降到 1~2 行：

```ts
const makePlayer = playerMaker({ character: '', skills: ['杀', '闪'] });
const state = makeState({ players: [makePlayer({ index: 0, name: 'P1', hand: ['c1'] }), …], cardMap: { c1, c2 }, deck: ['c3'] });
```

### 3.2 本地夹具分三档处理

| 档 | 判定 | 处理 |
|---|---|---|
| A. 薄包装（占比最高） | 函数体只有 `return sharedMakePlayer({ ...opts, <固定默认值> })`，且参数名序列是 `MakePlayerOpts` 的有序前缀 | codemod 改为 `const makePlayer = playerMaker({ … })`；无固定默认值时删除包装、调用点直接用 `makePlayer` |
| B. 有 per-file 语义但可表达 | 例：`mkPlayer` 额外派生 `vars`、`judgeZone`，或 `mkCard` 固定 `type/subtype` | 保留包装，但函数体改用 `playerMaker(...)`/`cardMaker(...)`，只留差异字段 |
| C. 手写对象 | 函数体直接拼 `PlayerState`（如 `tests/skill-tests/不屈.test.ts:24-40`）或签名与 `MakePlayerOpts` 不兼容 | **不迁移**；在批次报告中登记「不迁移项及原因」 |

> 判定的关键：**变体的参数名序列必须是共享签名参数名的有序前缀**。第 5/6 参是
> `damageType`/`trickSubtype` 这类错位变体不能路由到 `type`/`subtype`；带额外行为
> （如固定 `range=2`）的变体直接剔除。抽样核对同构率后再跑 codemod，别按文件数估算。

### 3.3 标/界成对用例 → `it.each`

只处理**同一文件内**为标版与界版各写一遍、且除技能名外逐字同构的用例。
现成模板：`tests/headless/play-params-contract.test.ts:117`（`it.each(['断粮', '界断粮'])`）、
`tests/integration/距离放宽视图投影.test.ts:191`（`it.each(['挑衅', '界挑衅'])`）。

扫描候选：`grep -lE "界" tests/skill-tests/*.test.ts` 后人工比对同文件内的双份 describe。
预期收益有限（跨文件对子不算），不作为主要工作量。

### 3.4 重复度测量脚本（每波验收复用）

```bash
# 1) 夹具计数
grep -lE "^(export )?function (mk|make)Player\b" tests/skill-tests/*.ts | wc -l
grep -oE "createGameState\(" tests/skill-tests/*.ts | wc -l
grep -oE "turn: \{ round: 1, phase: '出牌', vars: \{\} \}" tests/skill-tests/*.ts | wc -l
```

```js
// 2) 归一化滑窗重复率(一次性脚本,放 /tmp 或 tmp/,不进仓库)
//   - 归一化:去注释、去空行、字符串→'S'、数字→N、折叠空白;
//   - 8 行窗口哈希,统计「出现在 ≥2 个文件」的窗口覆盖行数 / 归一化总行数。
```

## 四、分波执行

> 原则：**每波只做一类替换**；每波结束跑 `pnpm typecheck` + `pnpm test:all --changed --maxWorkers=2`
> 并记录指标。若并发使用多个执行者：**同一文件只能有一个 owner**，波内不跑测试。

### Wave 0：基线与测量

- [ ] 记录 §1 全部指标到本文件的「实测」列（或新建 `docs/superpowers/plans/…-baseline.md`）
- [ ] 确认 `pnpm test:all --maxWorkers=4` 全绿（当前 4081 passed / 7 skipped）
- [ ] `git status` 干净，作为回滚锚点

### Wave 1：harness 工厂 + 5 个示范文件

- [ ] `tests/engine-harness.ts` 实现 `playerMaker` / `cardMaker` / `makeState`（含 JSDoc 与默认值说明）
- [ ] 新增 `tests/unit/harness-fixtures.test.ts`：工厂默认值、覆盖优先级、`makeState` 的 turn 派生
- [ ] 迁移 5 个代表文件：`武圣.test.ts`（薄包装）/ `青囊.test.ts`（逐段 createGameState）/
      `神速.test.ts`（多段内联）/ `龙胆.test.ts`（变形）/ `马术.test.ts`（最小）
- [ ] 这 5 个文件 diff 只含夹具行；全量测试绿

### Wave 2：本地 `mkPlayer`/`makePlayer` 批量替换（217 文件）

- [ ] 按 §3.2 分档，A 档生成 codemod 清单（文件 → 固定默认值对象）
- [ ] 分 4 批执行（如每批 ~55 个文件，按文件名排序切分），每批后 `typecheck` + 相关文件测试
- [ ] B 档手工改函数体（`playerMaker`/`cardMaker`），C 档登记不迁移清单
- [ ] 指标：A 档文件数 → 0；本地 `function mkPlayer|makePlayer` ≤ 20（剩余为 B/C 档）

### Wave 3：`createGameState` → `makeState`（2010 处 / 1516 个 turn 字面量）

- [ ] 先处理 5 个示范文件外的「单段 state」文件（一个文件 1~2 处）
- [ ] 再处理多段 state 文件（每段逐个替换，保持原有 `cardMap`/`deck` 内容逐字不变）
- [ ] 删除所有 `turn: { round: 1, phase: '出牌', vars: {} }`（`makeState` 负责派生）
      ；非标准 turn（自定义 round/vars/phase）继续显式传入 `vars`/`round`/`phase`
- [ ] 指标：`createGameState(` 调用点（skill-tests）≤ 200；turn 字面量 = 0

### Wave 4：`it.each` 化与收尾

- [ ] 按 §3.3 处理同文件标/界双份用例（目标 ≥ 5 组）
- [ ] 残余薄包装与不迁移项在 `docs/testing/技能测试框架.md` 补一节「夹具选择指南」
      （新文件该用哪个工厂；何时允许保留本地包装）
- [ ] 跑重复度扫描，记录最终数字；删除一次性脚本

## 五、验收标准

| 项 | 目标 |
|---|---|
| 本地 `mkPlayer`/`makePlayer` 文件数 | ≤ 20（基线 217） |
| 逐字 `turn` 字面量 | 0（基线 1,516） |
| `createGameState(` 调用点（skill-tests） | ≤ 200（基线 2,010） |
| 跨文件重复率（归一化 8 行窗口） | ≤ 15%（基线 28.3%） |
| 用例数 | 不减少（基线 4088 collected / 4081 passed，只允许新增） |
| 断言改动 | 0（`git diff -U0` 中 `expect(` 行不允许出现） |
| `pnpm typecheck` / `pnpm lint` | 0 错误 / 0 警告 |
| `pnpm test:all --maxWorkers=4` | 全绿 |
| 净删行数 | 记录实际值（预期 ≥ 6000） |

验收命令：

```bash
pnpm typecheck && pnpm lint
pnpm exec vitest run --maxWorkers=4 --no-passWithNoTests
git diff --stat HEAD -- tests/skill-tests
git diff -U0 HEAD -- tests/skill-tests | grep -c '^[+-].*expect(' || true   # 期望 0
```

## 六、风险与回滚

| 风险 | 规避 |
|---|---|
| 工厂默认值改变行为 | `playerMaker`/`cardMaker` 的默认值**逐字**取自各文件原包装；`makePlayer` 自身默认值（`character:'主公'`、`health:4`）不得改动 |
| 返回类型被 widen（`faction`/`subtype` 字面量 → string） | 所有工厂返回类型显式标注（`PlayerState` / `Card`），不接受推断（历史 180 处 TS2322 的根因） |
| `toStrictEqual` 对 `undefined` 键敏感 | 迁移前后对同一文件跑 `vitest run <file>`；必要时显式补 `judgeZone: []` 等键 |
| codemod 错位路由参数 | 只接受「参数名序列 = 共享签名有序前缀」的变体；`range`/`damageType`/`trickSubtype` 变体人工处理 |
| 合并冲突 | 按波次、按文件所有权切分；每批前 `git status` 干净 |
| 回滚 | 每波独立 commit；回滚 = `git revert <wave-commit>`（harness 工厂向后兼容，可保留） |

## 七、附：不迁移的典型形态（登记用）

- `function mkPlayer(opts: { …; vars?: Record<string, unknown> }): GameState['players'][number]`
  直接手写对象（`不屈.test.ts` 一类）——维持现状，不强行套工厂。
- 带业务语义的本地卡工厂（如固定 `range` 的武器卡、固定 `suit` 的判定牌）——
  保留包装，但函数体改用 `cardMaker({...})` + 覆盖差异字段。
- 断言辅助函数（`idsOf`/`cardsOf` 等）不在本次范围。

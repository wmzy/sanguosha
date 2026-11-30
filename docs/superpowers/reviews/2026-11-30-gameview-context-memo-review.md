# 评审：GameView Context Consumer Memo Refactor Plan

- **评审对象**：`docs/superpowers/plans/2026-11-29-gameview-context-memo.md`
- **评审日期**：2026-11-30
- **评审方式**：只读核验（生产代码零改动）。行号/字段清单逐条对照仓库；引用稳定性与 memo 命中率用临时探针实测（tsx 脚本 + jsdom vitest），探针已删除。

## 整体判定

**不建议按现文执行。**

计划的架构方向（context 消费壳 + 内部 memo impl）本身没问题，且与 `GameViewCtx.tsx:8-11` 的既定约定一致。但计划把收益建立在一个**被实测证伪的前提**上：它假定存在若干"引用稳定的稳定输入"（`perspectiveHand`、`orderedPlayers`）可直接用作 memo comparator 的命中条件。实测证明这两个引用在**占事件绝大多数的 `msg.view` 事件**下每次都变，因此：

- **Wave 2 的 comparator 全部不可命中**（零收益）；
- 若为了命中而排除 handler 引用，则 impl 内部闭包持有旧 `view` → **陈旧 UI 风险**（正确性问题，不是命中率问题）；
- **Wave 0 的测量方法失效**（`DevProfiler` 数的是壳的 commit，不是 impl 的 render），所以计划无法自证收益，也无法在实施中发现退化。

计划 §6 风险表把"handler 引用不稳定"标注为"只影响命中率不影响正确性"，这个定性是错的；它恰恰是本计划最需要先解决的**前置条件**，而非可延后的独立改动。

因此建议：**先修 §2 / §3.2 / §3.3 / §5 / Wave 0 / Wave 4，再执行**；Wave 1（纯壳化、无 comparator）可先行，因为它本身无害且是后续所有工作的地基。

---

## P0 阻断项

### P0-1 两个"稳定输入"断言为假

**计划原文**（§2 现状表）：
- `perspectiveHand` 已是 useMemo（`GameView.tsx:226`），引用稳定
- `orderedPlayers` 来自 `useSeatOrder`，内部 useMemo（`useSeatOrder.ts:18`）

**实测（真实函数路径：真实 `applyServerMessage` + 真实 `useSeatOrder` + 真实 `perspectiveHand` memo 模式）：**

```
REAL perspectiveHand stable? false | REAL orderedPlayers stable? false
```

**根因链：**

1. `src/client/headless/viewMaintainer.ts:33` `applyServerMessage` —— 收到 `msg.view` 时调用 `cloneViewForMutation`。
2. `src/client/utils/viewMaintenance.ts:52` `cloneViewForMutation` 重建 `players: view.players.map(...)`（**新数组 + 新 player 对象**），且 `hand: p.hand ? [...p.hand] : p.hand`（**新手牌数组**）。
3. `useSeatOrder.ts` 的 `useMemo(..., [players, perspectiveIdx])` 中 `players = view.players` → dep 每事件变 → 新数组。
4. `GameView.tsx` 的 `perspectiveHand` useMemo dep 是 `perspectivePlayer.hand` → 同样是每事件新建的数组 → 新引用。

**关键限定条件（计划缺失）：** 稳定性取决于消息形态。实测：

| 事件形态 | `view` 引用 | `view.players` 引用 | `player.hand` 引用 |
|---|---|---|---|
| `msg.view`（atom 事件，占绝大多数） | 变 | **变** | **变** |
| pending-only / deadline-only | 变 | 不变 | 不变 |

`applyServerMessage` 的 pending/deadline 路径是浅拷贝 `{...view}`，保留 `view.players` 引用；只有 `msg.view` 路径才走 `cloneViewForMutation`。所以任何"引用稳定"断言都必须限定消息形态，否则在主导事件下失效——而计划通篇按"每条 WS 消息"泛化。

**影响：**

- §3.3 `SeatArcLayout` 行："props 浅比较（`orderedPlayers` 引用已稳定）" → **永远为 false**，memo 永不命中。
- §3.3 `HandArea` 行：comparator 含"`perspectiveHand` 引用" → **永远为 false**。
- §2 把这两项列为"已具备的稳定输入（壳可以直接转发）" → 事实上它们是**每事件必变**的输入。

**修正建议：** comparator 一律走**内容级比较**，不依赖引用：
- `orderedPlayers` → 比较 `(index, name, alive, character)` 元组序列；
- `perspectiveHand` → 比较 card id 序列（`c.id` join）；
- 玩家数组 → 比较 `name/alive` 序列（`ZoneInfoBar.tsx:126` 的 `zoneInfoBarPropsEqual` 已是这个写法，可直接参照）。

---

### P0-2 Wave 2 的 comparator 不可命中，且存在陈旧 handler 的正确性风险

**计划原文**（§3.3 `CenterActionBar` 行）："`play` 解构字段逐项（:80-103 的 23 项）"。

**事实核对：**

| 项 | 计划 | 实测 |
|---|---|---|
| `CenterActionBar` 的 `play` 字段数 | 23 项 | **40 项**，范围 `:62-103` |
| `HandArea` 的 `play` 字段数 | 11 项，`:82-96` | 11 项 ✅，范围实为 `:85-97` |

**致命点：`play` 里约 18 个字段是 handler / 每次渲染新建的派生值，引用每渲染即变：**

| 字段 | 来源 | 身份 |
|---|---|---|
| `playRules` | `usePlayInteraction.ts:462` → `derivePlayRules`（`gameViewHelpers.ts:407-427`） | 返回**新对象字面量**，未 memo |
| `altActions` | `:471` IIFE | 新数组 |
| `playButtonState` | `:479` IIFE | 新对象 |
| `activeDistribute` | `distribute.ts:120` IIFE | 新对象 |
| `transformWrapperName` | `transform.ts:126` IIFE | 新值 |
| `transformSubmit` | `transform.ts:389` IIFE | 新函数 |
| `handlePlayCard` | `:677`，deps 含 `view` | 每事件新 |
| `handleCardDoubleClick` | `:939`，deps 含 `view` | 每事件新 |
| `handleCardClick` | `:991`，deps 含 `activeDistribute` | 每渲染新 |
| `handleSkillAction` | `:784`，deps 含 `perspectiveHand` + `nameToIndex` | 每事件新 |
| `handleTargetClick` | `:714`，deps 含 `view` | 每事件新 |
| `isTargetable` | `:587`，deps 含 `view` | 每事件新 |
| `nameToIndex` | `:285`，deps `[view.players]` | 每事件新 |

（`distExternalCandidates`（`distribute.ts:149`）是 useMemo，是 `play` 里少数稳定项之一。）

**两条路都不通：**

- **比较 handler 引用** → comparator 恒 false → memo 永不命中 → **零收益**（还白付一层 comparator 开销）。
- **排除 handler 引用** → impl 拿到的 `handlePlayCard` 等闭包仍捕获旧 `view`/`perspectiveHand`，点下去会用**过期状态**发请求（例如 `buildPlayParams` 用了旧的手牌/旧的目标集）→ **陈旧 UI / 陈旧请求**，是正确性缺陷。

**这直接推翻计划 §6 风险表的定性：**"`send`/handler 引用不稳定 → 只影响命中率不影响正确性"。实际上：比较 handler → 命中率 0；不比较 handler → 正确性问题。计划还把"另起『usePlayInteraction 返回对象 memo 化』的独立改动"列为后续项，但按上面的依赖关系，**它不是独立后续项，而是 Wave 2 的前置条件**。

**同时，计划把"现有合规范例"当成了安全性论据，但这些先例本身也不命中：**

| 组件 | comparator | 是否比较 handler | 实际命中 |
|---|---|---|---|
| `PlayerCardLarge.tsx:296-325` | `playerCardLargePropsEqual` | 是：`prev.onSkillAction === next.onSkillAction` | `onSkillAction` = `handleSkillAction`，deps 含 `perspectiveHand` + `nameToIndex` → **恒 false** |
| `EquipColumn.tsx:234-265` | `equipColumnPropsEqual` | 是：`prev.onSkillAction === next.onSkillAction` | 同上 → **恒 false** |
| `HandCard.tsx:189-213` | `handCardPropsEqual` | 是：`prev.onCardClick === next.onCardDoubleClick` | `handleCardClick` deps 含 `activeDistribute` → **每渲染新** → 恒 false |
| `PlayerSeatView.tsx:422` | `playerSeatPropsEqual` | 是：`onTargetClick` / `onSeatDoubleClick` | `handleTargetClick` deps 含 `view` → 每事件新 → 恒 false |
| `InfoDock.tsx:411` | **无自定义 comparator**（`memo(({...}) => ...)` 默认浅比较） | — | props 含 `view` 本身 → **恒 false** |
| `GameHeader.tsx:63` | `gameHeaderPropsEqual` | 否（比较 `round`/`phase`/`character`/版本号） | ✅ 可命中 |
| `ZoneInfoBar.tsx:126` | `zoneInfoBarPropsEqual` | 否（比较处理区 cardId、玩家名、末尾日志、计数） | ✅ 可命中 |
| `PlayPhasePrompt.tsx:172` | `playPhasePromptPropsEqual` | — | 需单独核对 |

**结论：** 可作为正面先例的只有 `GameHeader` / `ZoneInfoBar`——它们恰好是**不比较 handler**、只比较**内容级字段**的那两个。这恰恰说明：**可行路径是内容级比较 + handler 稳定化，不是"逐字段比较 `play` 解构"**。计划 §7 把 `InfoDock` 列为"已是合规模式"的依据也不成立——它的 `memo` 没有自定义 comparator，且 props 直传 `view`，等于没做。

**修正建议（Wave 2 前置）：**
1. **handler 稳定化**：把 `usePlayInteraction` 的返回 handler 改为 ref 化（`useEventCallback` 模式：`const ref = useRef(fn); ref.current = fn; return useCallback((...a) => ref.current(...a), [])`），使 handler 引用跨渲染恒定。这同时让 `PlayerCardLarge` / `EquipColumn` / `HandCard` / `PlayerSeatView` 现有的 comparator 开始命中——**收益比计划设想的 7 个组件更大**。
2. **派生值 memo 化**：`playRules` / `altActions` / `playButtonState` / `activeDistribute` / `transformSubmit` 等用 `useMemo` 固化，或在 comparator 中按内容比较。
3. **comparator 改为内容级**：比较 `play` 的**数据字段**（选中卡 id、目标集、模式状态），**不比较 handler 引用**（依赖第 1 步让 handler 稳定）。

---

### P0-3 Wave 0 的测量方法失效（`DevProfiler` 数的是壳，不是 impl）

**计划原文**（Wave 0）：在 `GameView.tsx` 给 7 个组件补 `<DevProfiler id="…">`，记录 render 次数；§五验收："render 次数显著下降（目标 ≥50% 降幅）"。

**实测（jsdom 探针，真实 React + 真实 `<Profiler>`）：**

```
Q1 implRenders = 1  profilerCalls = 11
```

即：impl 只渲染 1 次（memo 完美拦截），而 Profiler 回调触发 11 次。

**原因：** React `<Profiler>` 的 `onRender` 在**被包裹子树发生 commit** 时触发。壳组件本身会随 ctx 变化重渲染（这正是壳+impl 模式的设计），每次壳重渲染都会 commit 一次子树 → Profiler 计数 ≈ **壳的重渲染次数**，与 impl 是否被 memo 拦截**无关**。

**影响：** 计划的核心量化验收指标（"render 次数下降 ≥50%"）用计划指定的方法**测不出来**——按计划实施后，DevProfiler 数字不会下降，会被误判为"改造无效"，或者更糟：为压这个数字而做无效优化。

现有 `DevProfiler` 用法（`GameView.tsx:721/732` GameHeader、`:751/870` SeatArcLayout、`:945/954` PlayerCardLarge）全部包住**壳组件**，与探针场景一致。

**修正建议：** 在 impl 内部埋计数器（`useRef` 计数 + `useEffect` 上报，或开发模式下 `console.count`），用 impl 自身的 render 次数作基线/对比；`DevProfiler` 仅用于观察 `actualDuration`。基线必须在**改造前**采集（对现有 7 个组件加计数器），否则没有对照。

---

### P0-4 `AwaitingPrompt` 的 pending 字段清单严重缺漏

**计划原文**（§3.2 规则 4 / §3.3 AwaitingPrompt 行）：只需比较 `pending` 的 `target` / `atom.requestType` / `prompt.type` / `prompt.title` / `deadline` / `totalMs`。

**实际读取面（`src/client/components/AwaitingPrompt.tsx`）：**

| 行 | 读取 | 计划是否覆盖 |
|---|---|---|
| :99 | `pending.atom.type` | ❌（只列了 `atom.requestType`） |
| :99 | `pending.atom.cancelTarget` | ❌ |
| :103 | `view.players.find(p => p.index === cancelTarget)?.name` | ❌ |
| :105 | `view.zones?.processing` | ❌ |
| :107 | `view.cardMap[id]` | ❌ |
| :118 | `pending.prompt.title` | ✅ |
| :120-121 | `pending.prompt.description` | ❌ |
| :151 | `pickTargetCardEntries(pending.prompt)` → 读 `prompt.equipment[]` / `prompt.judge[]` / `prompt.handCount` | ❌ |
| :214 | `pending.prompt.type === 'pickProcessingCard'` + `p.cards` | ❌ |
| :243-245 | `prompt.confirmLabel` / `cancelLabel` / `confirmDisabled` | ❌ |
| :265-311 | `prompt.type === 'chooseOption'` → `p.options[]`（`value`/`label`）+ `p.characterCards[opt.value]`（`faction`/`skills`） | ❌ |
| :313 | `prompt.type === 'chooseSuit'` | ❌（计划列了 `prompt.type` 但未列 suits 分支语义） |
| :336 | `choosePlayerCandidates(view, p)` | ❌ |
| :337-338 | `p.max` / `p.min` | ❌ |

**特别危险的两处：**

1. **`choosePlayerCandidates`（`gameViewHelpers.ts:665-671`）**：`prompt.candidates` 存在则直接返回，否则 `view.players.filter(p => p.alive && (!prompt.filter || prompt.filter(view, p.index)))` —— 需要**完整 `view`**（`filter` 是本地函数，序列化后丢失，只能靠 `candidates` 注入）。投影若丢掉 `alive`，候选集合会变。
2. **`p.characterCards[opt.value].skills`**（`:274`）——选将面板的技能列表，投影丢 `characterCards` 会让武将牌技能区空白。

**且 `:336-338` 用的是 `view.players` 的**数组下标**访问**：`const names = view.players; names[t]?.name`** —— 投影必须保持数组顺序/下标对齐，**不能**改成按 `p.index` 查找（语义不同：`view.players` 是按座次序排列的紧凑数组）。同理 `EventBanner.tsx:103` 的 `view.players[reveal.player as number]?.name` 也是下标访问。

**修正建议：** §3.3 AwaitingPrompt 的投影改为显式的"数据投影"清单（`pending` 全量语义 + `players` 投影 + `cardMap` 子集 + `zones.processing`），并且 comparator 比较**投影后的具体字段值**，而不是"引用"。特别地，`choosePlayer` 分支的候选集必须由 `prompt.candidates` 完整传递。

---

### P0-5 `OverlaysLayer` 投影不足（`CharSelectWaitingOverlay` 需要完整 `view`）

**计划原文**（§3.3 OverlaysLayer 行）："`view.pending` 只在注释里提及，选将状态走 `charSelect` prop"。

**事实：** `OverlaysLayer.tsx` 渲染 `<CharSelectWaitingOverlay view={view} perspectiveIdx={perspectiveIdx} />`（`src/client/components/CharSelectWaitingOverlay.tsx`），该子组件 props 就是 `{ view: GameView; perspectiveIdx: number; overlaySlot?: ReactNode }`，内部读取：

- `view.pending?.atom?.type`（:35）
- `view.pending!.deadline` / `view.pending!.totalMs`（:36-37）
- `view.players.filter(...)`（:38）——需要 `character` / `name` / `skills`
- `view.players[perspectiveIdx]`（:44）——需要 `character` / `name` / `identity`

**影响：** 计划设想的 `OverlaysLayer` 投影（viewer / perspectiveIdx / playerIdentities / charSelect）**不足以**支撑 `CharSelectWaitingOverlay`——要么该子组件也要改成壳+impl 并单独投影，要么 `OverlaysLayer` 必须把完整 `view` 传下去（那 memo 就没有意义了）。

**修正建议：** §3.3 明确 `CharSelectWaitingOverlay` 的处置（纳入范围并单独列投影字段，或从 `OverlaysLayer` 中拆出），并把 `pending.atom.type` / `deadline` / `totalMs` / `players[].character` / `name` / `skills` / `identity` 列入投影。

---

## P1 项

### P1-1 `InfoDock` 不能作为"合规范例"

计划 §3.2 / §7 反复引用 `InfoDock.tsx:411,520-521` 作为"context 消费壳 + 内部 memo impl"的先例。实测：`InfoDockImpl = memo(({ view, chatMessages, ... }) => {...})`——**没有自定义 comparator**，走默认浅比较，而 props 里直传 `view`（每次事件新引用）→ **memo 永不命中**。它只有"壳"的形状，没有"命中"的实质。

### P1-2 Wave 4 的 grep 验收不成立

- 计划命令：`grep -rn "useGameView()" src/client --include='*.tsx' | wc -l`，期望"与壳数量一致"。实测当前 = **17**，其中包含 `GameView.tsx:7`（注释）、`GameView.tsx:678`（注释）、`GameViewCtx.tsx:58`（**定义本身**）——真实调用点只有 **14** 处。这个数字在改造前后不会等于"壳数量"，无法作为验收。
- "每个文件恰好 1 处"也不成立：`ZoneInfoBar.tsx` 有**两处**真实调用（`:101` `ZoneCornerCounts` + `:160` `ZoneInfoBar`）。

**修正建议：** 改用 `grep -rn "useGameView()" src/client --include='*.tsx' | grep -v "^\S*:\s*[0-9]*:\s*//" | grep -v "export function useGameView"` 之类的排除式命令，并人工核对清单（14 处 → 改造后应为 N 个壳 + 0 个 impl 内的直接调用）。

### P1-3 漏掉第 8 个未 memo 的直接消费者 `ZoneCornerCounts`

`ZoneInfoBar.tsx:100-101` 的 `ZoneCornerCounts` 是一个**独立的导出组件**，直接 `useGameView()` 且**没有 memo**。计划 §7 把它归入"本轮不动的组件"（因为 `ZoneInfoBar` 已合规），但 `ZoneCornerCounts` 是另一条路径——它每次 WS 事件都会重渲染。计划的"7 个组件"清单因此不完整。

**修正建议：** 纳入范围，或在 §7 显式写明排除理由（成本极低，渲染量小）。

### P1-4 字段数与行号错误

| 计划 | 实测 |
|---|---|
| `CenterActionBar` 的 `play` 字段"23 项（:80-103）" | **40 项，:62-103** |
| `HandArea` 的 `play` 字段"11 项（:82-96）" | 11 项 ✅，**`:85-97`** |
| §5 验收命令"与壳数量一致" | 见 P1-2 |

字段数差 17 项，直接影响 comparator 的实现工作量与"逐项比较"的可行性判断。

### P1-5 现有"合规范例"的 comparator 自身也不命中

见 P0-2 表格：`PlayerCardLarge` / `EquipColumn` / `HandCard` / `PlayerSeatView` 的 comparator 都比较了每事件必变的 handler 引用 → 恒 false。

**推论（计划未提及）：** 计划想通过新写 7 个组件的 comparator 获得的收益，很大一部分**本可以通过修好这 4 个已有 comparator 直接获得**（因为 `onSkillAction` / `onCardClick` / `onTargetClick` 一旦稳定，这 4 处立刻命中）。这大幅改变了优先级排序：**handler 稳定化应是第一优先，而不是"另起独立改动"**。

### P1-6 收益上界的现实约束

- `AwaitingPrompt` 只在 `pending` 存在且非弃牌/翻牌阶段时挂载（`GameView.tsx:794-799` 的条件），其 memo 收益天然受限于 pending 生命周期窗口。
- `HandCard` / `PlayerSeatView` 已是 memo，额外收益取决于其 comparator 命中率——而现状（比较每事件变的 handler）几乎不命中。
- 因此"7 个组件 render 次数下降"的可观测量级，需在 Wave 0 用**正确的方法**（impl 内计数器）实测后重新评估，不应预设目标值。

---

## 可执行修正建议（按顺序）

### 第 0 步（先做，Wave 0 修正版）
1. 在 7 个目标组件**内部**（impl 里）埋 render 计数器，采集改造前基线。
2. 不以 `DevProfiler` 计数作验收指标（P0-3）。

### 第 1 步（Wave 2 的前置，最高收益）
3. **handler 稳定化**：`usePlayInteraction` 的返回 handler 改 `useEventCallback` 模式（ref 化）。顺带让 `PlayerCardLarge` / `EquipColumn` / `HandCard` / `PlayerSeatView` 的现有 comparator 开始命中——**这一项的收益可能超过新建 7 个壳**。
4. **派生值 memo 化**：`playRules` / `altActions` / `playButtonState` / `activeDistribute` / `transformSubmit`。

### 第 2 步（§2 修正）
5. 删除"稳定输入"一节，或改为"**内容级可比较**输入"：
   - `orderedPlayers` → `(index, name, alive, character)` 元组；
   - `perspectiveHand` → card id 序列；
   - `players` → `name/alive` 序列（照抄 `zoneInfoBarPropsEqual` 的写法）。
6. 明确标注**消息形态限定**：只有 pending-only / deadline-only 事件保留 `view.players` 引用；`msg.view` 事件一律重建。comparator 必须在 `msg.view` 事件下可命中。

### 第 3 步（§3.2 / §3.3 修正）
7. comparator 规则改为：**只比较内容级字段，不比较 handler 引用**（前提是第 1 步已让 handler 稳定）。
8. 补全 `AwaitingPrompt` 字段清单（P0-4 的表格，含 `atom.type` / `atom.cancelTarget` / `description` / `equipment` / `judge` / `handCount` / `cards` / `confirmLabel` / `cancelLabel` / `confirmDisabled` / `options` / `characterCards` / `max` / `min` / `candidates`）。
9. 投影**必须保留下标语义**：`AwaitingPrompt:336` 的 `names[t]`、`EventBanner:103` 的 `view.players[reveal.player]` 都是数组下标访问，不能改写成 `find(p => p.index === ...)`。
10. `OverlaysLayer` 增列 `CharSelectWaitingOverlay` 的处置与所需字段（P0-5）。
11. `ActionOverlay` 的 `findSeatEl` 收窄为 `Pick<GameView, 'players'>` 是**可行的**（`gameViewHelpers.ts:860-864` 只用 `view.players.find`），`findSeatCenter` / `VfxLayer` 调用点无需改动——这一条计划判断正确。

### 第 4 步（Wave 4 / §5 修正）
12. 把 `ZoneCornerCounts`（`ZoneInfoBar.tsx:100`）纳入范围，或在 §7 写明排除理由。
13. 修正 grep 验收命令：排除注释行与 `GameViewCtx.tsx:58` 的定义行；基准数字是 **14 个真实调用点**。
14. 修正字段数：`CenterActionBar` 40 项 `:62-103`、`HandArea` 11 项 `:85-97`。
15. 验收标准改为"impl render 次数"而非"Profiler 次数"，并把 ≥50% 目标降级为"待基线实测后设定"。

### 第 5 步（§6 风险表修正）
16. 把"handler 引用不稳定"从"只影响命中率"改为**最高优先级前置条件**，并明确其正确性影响（不处理则要么零收益、要么陈旧 handler）。
17. 删除"`usePlayInteraction` 返回对象 memo 化是独立后续改动"的定性——它是 Wave 2 的前置。

---

## 附录：核验方法与证据

| 断言 | 核验方式 | 结果 |
|---|---|---|
| `perspectiveHand` / `orderedPlayers` 引用稳定性 | 真实 `applyServerMessage` + 真实 `useSeatOrder` + 真实 memo 模式，jsdom vitest 探针 | 两者均 **不稳定**（`msg.view` 事件后） |
| `view` / `view.players` / `hand` 引用在两类消息下的行为 | 真实 `applyServerMessage` 驱动 | `msg.view`：全变；pending-only：仅顶层变 |
| 现有 comparator 命中率 | 静态核对 deps + 运行时引用探针 | `PlayerCardLarge` / `EquipColumn` / `HandCard` / `PlayerSeatView` / `InfoDock` **恒不命中**；`GameHeader` / `ZoneInfoBar` 可命中 |
| `DevProfiler` 计数语义 | jsdom + 真实 `<Profiler>` 探针 | `implRenders = 1`，`profilerCalls = 11` → 计数的是壳 |
| `useGameView()` 真实调用点数 | `grep` + 逐行分类 | 17 行命中 / **14 个真实调用点** |
| 各组件 `play` 字段数与行号 | `awk` 逐行核对 | `CenterActionBar` 40 项 `:62-103`；`HandArea` 11 项 `:85-97` |
| 临时探针 | 已全部删除 | `git status` 干净 |

> 评审期间未修改任何生产代码；所有临时探针文件（`tests/client/__probe_plan.test.tsx`、`tests/client/__probe_real.test.tsx`、`probe_ref.mts`、`/tmp/probe_ref.ts`）已在交付前删除。

---

## 实施状态（第 1 步已完成，2026-11-30）

按上文「可执行修正建议 · 第 1 步」（建议 3、4）落地，并**同步补齐 comparator 覆盖**——
handler 稳定化会使 `PlayerCardLarge`/`EquipColumn`/`HandCard`/`PlayerSeatView` 的现有
comparator 首次真正命中，任何未比较的渲染输入都会从「浪费一次 render」变成「陈旧 UI」，
故二者必须同一改动交付。

### 改动清单

| 文件 | 改动 |
|---|---|
| `src/client/hooks/useEventCallback.ts`（新增） | 恒定引用 + 调用最近一次渲染闭包；`ref.current = fn` 渲染期写入（与 `GameView.tsx` / `ActionOverlay.tsx` 的 `viewRef` 同约定）。未用 React 19 `useEffectEvent`：渲染期调用会抛错，且官方不建议作为 prop 传给子组件 |
| `src/client/hooks/usePlayInteraction.ts` | `handleSkillAction` / `handleCardClick` / `handleCardDoubleClick` / `handleTargetClick` 改为「内层 `useCallback` + 外层 `useEventCallback`」（保留 `exhaustive-deps` 校验）；`playRules` / `altActions` / `playButtonState` 改 `useMemo` |
| `src/client/hooks/usePlayInteraction/distribute.ts` | `activeDistribute` / `distSubmit` 改 `useMemo` |
| `src/client/hooks/usePlayInteraction/transform.ts` | `transformSubmit` 改 `useMemo` |
| `src/client/utils/gameViewHelpers.ts` | 新增 `triggerableActionsOf`（impl 与 comparator 共用白名单）与 `activeActionSignature`（派生激活态签名） |
| `src/client/components/PlayerCardLarge.tsx` | impl 改用 `triggerableActionsOf`；comparator 增加 `usedThisTurnEqual`（`turnUsage['<技能>/usedThisTurn']`）与激活态签名比较（放在廉价比较之后短路） |
| `src/client/components/EquipColumn.tsx` | 新增本地 `equipSkillActionsOf`（impl/comparator 共用）；comparator 增加激活态签名比较 |

`handleEquipCardClick`（`GameView.tsx:485`）依赖 `[handleCardClick]`，随 `handleCardClick` 稳定后自动稳定；
`onSeatDoubleClick` 原本已由 `DebugLobby` 的 `useCallback(…, [])` 稳定。
`isTargetable` **未**稳定化：它只在 `SeatArcLayout` 渲染期被调用，且 `PlayerSeatView` 收到的是布尔值，
其引用不进入任何 comparator。

### 为什么必须比较「派生激活态」而不是 view 字段

`activeWhen` 是技能自定义谓词，可读 `ctx.view` 任意部分（全仓 143 处 `activeWhen` 中 49 处读
`ctx.view.players`、7 处 `cardMap`、5 处 `pending`、4 处 `phase`、4 处 `currentPlayerIndex`；
另有 `双雄`/`审时`/`强袭` 读 `turnUsage`）。逐字段枚举必然漏 → `activeActionSignature` 在比较期
直接求值 `isActiveAction` 的布尔向量（按 `skillActions` 下标对齐，两处过滤函数 impl/comparator 共用）。

### 验证（实测）

- 新增 `tests/client/useEventCallback.test.ts`：引用恒定 / 调用最新闭包 / 参数透传（4 例）。
- `tests/client/usePlayInteraction.test.ts` 追加 2 例：view 全量重建后 4 个 handler 引用恒定；
  恒定引用**不等于**冻结闭包（rerender 到 distribute pending 后，用首渲染拿到的引用调用仍走新分支）。
- 新增 `tests/client/gameview-memo-comparator.test.tsx`：3 例陈旧 UI 回归（`turnUsage` 禁用文案、
  他方阵亡翻转 `activeWhen` 后按钮由禁用变可点、装备技 `⚡` 徽章出现）+ 1 例命中率守卫。
  命中率守卫用 `activeWhen` 调用计数区分「comparator 命中（2 次签名求值）」与「未命中（+1 次 impl 渲染）」：
  语义等价的 view 全量重建 → **2**（命中）；激活态翻转 → **3**（重渲染）。
- 上述 4 个断言在实现前均为红（如 `expected '当前条件不满足（阶段/体力/目标等限制）' to be '本回合已发动过（每回合限一次）'`、
  `expected [] to deeply equal ['c-dist']`），实现后全绿。
- `pnpm typecheck` 通过；`pnpm exec eslint`（改动涉及全部 10 个文件）0 error；
  core 项目全量 **1622 passed / 7 skipped**。

### 仍未做（后续步骤）

`playRules` 之外，`altActions` / `playButtonState` / `activeDistribute` / `transformSubmit` / `distSubmit`
的依赖仍含 `view` 或每事件重建的 `perspectiveHand`/`perspectiveEquipment`，因此**跨 WS 事件不获得引用
稳定**，收益限于「同一 view 对象下的重渲染（动画/flash 驱动）不再重算」。跨事件稳定需要内容级比较，
属后续「壳 + memo impl / 内容键」步骤。

### 第 2 步（§2 修正）已完成，2026-11-30

对应建议 5、6。原「已具备的稳定输入」一节整体删除，改为**内容级可比较输入**规格 +
**消息形态限定**；规格同时落成可执行代码（`src/client/utils/memo.ts` 三个比较键）。

#### 消息形态限定（写入计划 §二，并经真实消息路径实测）

| 消息形态 | 客户端动作 | 引用变化 |
|---|---|---|
| `event` 且带 `view`（atom 投影，绝大多数事件） | `cloneViewForMutation` → `viewReducer` | **全量重建**：`view` / `view.players` / 每个 player 对象 / `hand` 数组 |
| `event` 只带 `notify` / `pending` / `deadline` | `{...view, pending}` 顶层浅拷贝 | 仅顶层 `view` 变；`view.players` 及其元素引用**保持** |

结论：**「引用稳定」不是任何输入的前提**；comparator 必须在 `event`+`view` 下可命中（计划 §3.2 新增规则 8）。

#### 内容级比较键（`src/client/utils/memo.ts`）

| 输入 | 内容级键 | 实现 |
|---|---|---|
| `perspectiveHand` | card id 序列（牌内容按 cardId 不可变） | `handIdsEqual` |
| `orderedPlayers` | (index, name, alive, character) 元组序列 | `seatOrderEqual` |
| `view.players` | name/alive 序列（下标即座次，照抄 `zoneInfoBarPropsEqual`） | `playerNamesAliveEqual` |

#### 计划文档改动

- §二：新增「输入的引用稳定性（消息形态限定）」「内容级可比较输入」两小节；删除原「已具备的稳定输入」。
- §3.2：新增规则 8（comparator 必须在 `event`+`view` 下可命中）。
- §3.3：`HandArea` 的 `perspectiveHand` 引用 → card id 序列；`SeatArcLayout` 的 `orderedPlayers` 引用 →
  元组序列；`CenterActionBar` 字段数 23 → **40**（`:62-103`），`HandArea` 行号 `:82-96` → `:85-97`
  （评审建议 14 的字段数修正提前并入本步，避免同一张表半真半假）。
- Wave 0：`sed` 范围同步为 `'62,103p'` / `'85,97p'`。

#### 验证

`tests/client/memo-content-keys.test.ts`（9 例，新增）：3 组单元语义（card id 序列 / 座位元组 / name-alive 序列）
+ 3 组真实消息路径（走真实 `applyServerMessage`）：

- `event`+`view`：断言 `view` / `players` / `player` / `hand` 四层引用**全部重建**，同时三个内容键**全部相等**
  （并断言事件确实生效：他人 `handCount` +1，防止空转假阳性）；
- 真实 `useSeatOrder` 的 `orderedPlayers`：引用换、元素对象换、元组序列相等；
- `pending`-only 事件：`view.players` 与 `player` 引用**保持**（消息形态限定的另一半）。

该文件用 **node 环境**（不用 jsdom）：`useSeatOrder` 的取样改用 `react-dom/server` 的 `renderToString`，
避免 `isolate:false` 下 jsdom 拆环境时残留的异步任务外溢到后续测试文件。

`pnpm typecheck` 通过；`pnpm exec eslint` 0 error；core 全量 **1631 passed / 7 skipped**（连续 3 次全绿）。

> 一次全量运行曾出现 3 个文件 / 8 个用例失败 + 3 个 unhandled error（发生在本步新增 jsdom 测试文件之后的首个全量运行），
> 随后 8 次全量运行均未复现，故未能定位到具体用例；已把新增测试文件改为 node 环境以消除最可能的污染源。
> 仓库已有同类记录：`docs/decisions/0011-lifecycle-atoms.md:90`「1 memo 偶发失败为预先存在」。

#### 本步未做（后续步骤）

- 建议 7–11（第 3 步）：comparator 规则、待确认字段清单、投影保序、`OverlaysLayer` 增列、`findSeatEl` 收窄。
- 建议 12–15（第 4 步）：`ZoneCornerCounts` 纳入范围、grep 验收命令、字段数（已并入本步）、验收指标改为 impl render 次数。
- 建议 16–17（第 5 步）：§六 风险表改写。
- 建议 P1-1（`InfoDock` 不能作为「合规范例」，§一 / §七 引用不成立）尚未落到计划文档——归入第 3 步。

### 第 3 步（§3.2 / §3.3 修正）已完成，2026-11-30

对应建议 7–11 + P1-1。规格落到计划文档 §一 / §3.2 / §3.3 / §四 / §七，
并把其中唯一可落地的代码前置（建议 11）先行实现。

#### 建议 7 —— comparator 只比较内容级字段，不比较 handler 引用

写成 §3.2 新规则 3，并写明**前提与后果**：
- 比较 handler 引用 → handler 一旦不稳定（漏包 `useEventCallback`）comparator 恒 false → 零收益；
- 不比较 handler → impl 继续持有旧闭包 → 用过期 `view`/手牌发请求 → 正确性缺陷；
- 前提：handler 必须保持 `useEventCallback` 包装（引用恒定 + 调用最新闭包），
  comparator 命中时 impl 持有的 handler 仍会调用最新闭包。

#### 建议 8 —— `AwaitingPrompt` 的 pending 字段清单补全

§3.3 下新增「`AwaitingPrompt` 的 pending 读取面」表（16 行，逐项给出**读取位置 + 字段 + 投影要求**），
覆盖原计划完全没列的：`atom.type` / `atom.cancelTarget` / `prompt.description` / `prompt.equipment[]` /
`prompt.judge[]` / `prompt.handCount` / `prompt.cards[]` / `confirmLabel` / `cancelLabel` /
`confirmDisabled` / `options[]` / `characterCards[]` / `max` / `min` / `candidates` / `zones.processing` / `cardMap` 子集。

两处高危项单独标注：
- `choosePlayerCandidates`（`gameViewHelpers.ts:696-704`）优先用 `prompt.candidates`，
  缺省才 `view.players.filter(p => p.alive && (!filter || filter(view, p.index)))`
  → 投影需含 `alive` + `index`，且 `candidates` 必须完整传递（`filter` 是本地函数，序列化后丢失）；
- `p.characterCards[opt.value].skills`（`:274`）—— 投影丢 `characterCards` 会让武将牌技能区空白。

#### 建议 9 —— 投影保留下标语义

写成 §3.2 新规则 10，并给出**准确依据**：`view.players` 按座次紧凑排列
（`buildView.ts:116` 的 `state.players.map((_p, i) => projectPlayer(state, i, …))` → `players[i].index === i`），
`AwaitingPrompt` 的 `names[t]?.name` 与 `EventBanner` 的 `view.players[reveal.player]` 是**下标访问**。
投影若**过滤或重排**玩家数组，下标会指向错误玩家 → 只能整段透传或保持同序同长的精简投影。
同时点明 `choosePlayerCandidates` 内部按 `p.index` 取候选是**另一套语义**，不可混用。

#### 建议 10 —— `OverlaysLayer` / `CharSelectWaitingOverlay` 处置

§3.3 明确：`CharSelectWaitingOverlay` 的 props 就是 `{ view, perspectiveIdx }`，内部读
`view.pending?.atom?.type`(:35)、`view.pending!.deadline`/`totalMs`(:36-37)、
`view.players.filter(...)`(:38)、`view.players[perspectiveIdx]`(:44)
→ 二选一：要么它也改壳+impl 并单独投影，要么 `OverlaysLayer` 必须传完整 `view`（memo 失去意义）。
**取前者**：纳入范围为第 8 个组件，Wave 1 增加对应条目，组件计数 7 → 8（Goal / §五 / Wave 0 / Wave 4）。

#### 建议 11 —— `findSeatEl` 收窄（**已实现**）

`gameViewHelpers.ts:894` 的第一参收窄为 `Pick<GameView, 'players'>`（实现只用 `view.players.find`）。
`findSeatCenter` / `VfxLayer` / `ActionOverlay` 调用点零改动（`GameView` 天然可赋给该结构类型）。

契约测试 `tests/client/find-seat-el.test.ts`（2 例，jsdom）：只传 `{ players }` 的对象即可定位座次 DOM。
该测试在收窄前**类型检查即失败**（`tsc` 报「missing viewer, currentPlayerIndex, phase, turn …」），
收窄后通过——类型级契约被测试锁住。

#### P1-1 —— `InfoDock` 不再被当作合规模板

- §一 的「现有合规范例」改为 `GameHeader.tsx:80` / `ZoneInfoBar.tsx:160` / `PlayPhasePrompt.tsx:199` /
  `EquipColumn.tsx:272` / `PlayerCardLarge.tsx:332`，并加显式警示：`InfoDock.tsx:520` 只有壳的形状，
  `InfoDockImpl`(`:411`) 是 `memo(({...}) => ...)`，**无自定义 comparator** 且 props 直传 `view` → 永不命中。
- §七：`InfoDock` 本轮仍不动，但**理由改正**（不再说它「已是合规模式」）；要真正命中需单独改造。

#### 验证

`pnpm typecheck` 通过；`pnpm exec eslint` 0 error；core 全量测试通过（详见本节末尾的运行结果）。

#### 本步未做（后续步骤）

- 建议 12–15（第 4 步）：`ZoneCornerCounts` 纳入范围（组件数 8 → 9）、grep 验收命令修正、
  验收指标改为「impl render 次数」而非 Profiler 次数。
- 建议 16–17（第 5 步）：§六 风险表改写——**注意**：§六 现存「`send`/handler 引用不稳定 | 只影响命中率不影响正确性」
  一行与 §3.2 新规则 3 的结论相反，待第 5 步修正（这是 §六 与 §3.2 之间已知的暂时不一致）。

### 附带修复：atom 注册表的循环依赖（2026-11-30，实施中发现）

第 3 步的验证阶段暴露出一个**先前未被归因的随机失败**，追查后确认是**引擎侧真实缺陷**，
与本次评审无关但会污染所有后续验证，故一并修复。

#### 现象

`tests/engine/pending-broadcast-fallback.test.ts` 偶发失败（4 次全量运行中 1 次），
错误为：

```
检测到引擎异常(fire-and-forget execute 抛错,之前会被静默吞掉):
  1. Atom "请求回应" not found
    at throwMissing (src/engine/core/atom.ts:20:9)
    at getAtomDef (src/engine/core/atom.ts:16:44)
    at applyAtom (src/engine/core/apply.ts:230:17)
```

#### 根因（运行时探针实证）

导入环：`src/engine/atoms/index.ts` → `src/engine/atoms/请求回应.ts` → `src/engine/core/apply.ts`
→ `src/engine/core/atom.ts` → `src/engine/atoms/index.ts`。

`atoms/index.ts` 在**模块求值期**用对象字面量构造注册表。若某个 atom 模块**先于** `atoms/index.ts`
被求值（例：`src/ai-mcp/heuristics.ts:17` 与 `src/client/components/GameView.tsx:25` 直接
`import ... from '.../atoms/请求回应'`；`src/engine/skills/系统规则.ts:9`、`断肠.ts:21`、
`src/client/utils/skillDisplay.ts:14` 直接 `import ... from '.../atoms/选将'`；
测试侧 `tests/ai-mcp/heuristics.test.ts` 等 5 处），则循环中的绑定尚未初始化，
vite SSR 的命名空间属性读出 `undefined` → 注册表缺项 → 运行期 `getAtomDef` 抛 `Atom ... not found`。

探针（`tests/client/__probe_atommap.test.ts`，已删除）实测：

| 入口 | `atomMap['请求回应']` |
|---|---|
| `src/engine/atoms` | `object` ✅ |
| `src/engine/core/apply` | `object` ✅ |
| `src/ai-mcp/heuristics`（直接进 atom 模块） | **`undefined`** ❌ |
| `src/engine/atoms/请求回应`（直接进 atom 模块） | **`undefined`** ❌ |

影响面：① 同一 worker 内后续测试文件被污染（`isolate: false` 共享模块缓存）→ 随机失败；
② `src/ai-mcp`（MCP server）的入口经 `playHandler → heuristics → atoms/请求回应`，
存在同样的残缺注册表风险。

#### 修复

- `src/engine/atoms/index.ts`：`export const atomMap = {...}` 改为 **懒构建**的
  `getAtomMap()`（`atomMapCache` 缓存）——把绑定读取推迟到首次查表（运行期），
  此时全部模块已求值 → **与导入顺序无关**。原子定义清单一字未动。
- `src/engine/core/atom.ts:16`：改用 `getAtomMap()`（唯一消费方）。
- 回归测试 `tests/engine/atom-registry-order.test.ts`（3 例）：分别以
  `atoms/请求回应`、`atoms/选将`、`core/apply` 为入口，断言注册表**无 undefined 项**
  且关键 atom 可查。修复前前两例红（`expected undefined to be defined`），修复后全绿。

#### 为什么不选「消除直接 import」

另一条思路是禁止任何文件绕过 `atoms/index.ts` 直接 import atom 模块（需搬走
`discardKeepPriorityOf` / `DEFAULT_SKILLS`、改 7 处 import、加 lint 规则），
但它依赖「所有入口都守规矩」；懒构建让**任何**导入顺序都安全，且不需要搬迁常量。

#### 附带修复 2：技能模块懒加载跨文件竞态（测试基础设施）

修复注册表后，第 3 次全量运行出现**另一种**随机失败：

```
Cannot load '/src/engine/flows/recast.ts' imported from src/engine/skills/铁索连环.ts
after the environment was torn down. This is not a bug in Vitest.
```

成因：技能模块是懒动态 import（`src/engine/skills/vite-glob.ts` 的 `import.meta.glob`），
而 `isolate: false` 下**模块缓存跨文件共享、环境逐文件销毁**。某文件触发冷加载后未等它完成
就结束 → 环境被销毁 → 在途 import 失败；下一个文件复用同一模块实例时捕获该错误
（表现为 `assertNoEngineErrors` 失败）。这同时解释了第 2 步遗留的「8 个测试随机失败」。

修复（仅测试侧，`tests/setup.ts`）：全局 `beforeAll` 预载全部技能模块
（`buildSkillModuleSpecs()` → `getSkillModule()`，失败按 `allSettled` 忽略），
使共享模块缓存里已有全部技能模块 → 任何文件都只命中缓存，不再有跨文件的在途 import。
代价：全量套件 +6s（55s → 61s）。

### 第 3 步验证结果（2026-11-30）

| 检查 | 结果 |
|---|---|
| `pnpm typecheck` | 通过 |
| `pnpm exec eslint`（本步 8 个文件） | 0 error |
| `tests/client/find-seat-el.test.ts`（新增） | 2 passed；收窄前 `tsc` 报「missing viewer, currentPlayerIndex, phase, turn …」→ 类型级红灯 |
| `tests/engine/atom-registry-order.test.ts`（新增） | 3 passed；修复前 2 例红（`expected undefined to be defined`） |
| core 全量（修复后连跑 4 次） | 148 passed / 2 skipped 文件，1636 passed / 7 skipped 用例，**连续 4 次全绿** |

对照：修复前 4 次全量里有 2 次随机失败（1 次 `Atom "请求回应" not found`，1 次
`Cannot load '.../flows/recast.ts' ... after the environment was torn down`）。

### 本步改动清单

| 文件 | 改动 |
|---|---|
| `docs/superpowers/plans/2026-11-29-gameview-context-memo.md` | §一 合规先例改正 + `InfoDock` 警示；§3.2 新增规则 3/4/5/10（只比内容级字段、数组/对象按内容比、pending 完整清单指向、投影保留下标语义）；§3.3 重写 `EventBanner`/`ActionOverlay`/`OverlaysLayer`/`AwaitingPrompt` 行 + 新增 `CharSelectWaitingOverlay` 行 + 「pending 读取面」16 行表；§四 Wave 1 增 `CharSelectWaitingOverlay` 条目、标注 `findSeatEl` 收窄已实现；§七 `InfoDock` 理由改正；组件计数 7 → 8（Goal/§五/Wave 0/Wave 4） |
| `src/client/utils/gameViewHelpers.ts` | `findSeatEl` 第一参收窄为 `Pick<GameView,'players'>` |
| `tests/client/find-seat-el.test.ts`（新增） | 结构类型契约测试（2 例） |
| `src/engine/atoms/index.ts` | `atomMap` 常量 → `getAtomMap()` 懒构建（消除循环依赖导致的注册表缺项） |
| `src/engine/core/atom.ts` | 改用 `getAtomMap()`；注释同步 |
| `src/client/view/reducer.ts` | 注释同步（`atomMap` → 注册表） |
| `tests/engine/atom-registry-order.test.ts`（新增） | 注册表顺序无关回归测试（3 例） |
| `tests/setup.ts` | 全局 `beforeAll` 预载技能模块，消除懒 import 跨文件竞态 |

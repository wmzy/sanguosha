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

### 第 4 步（Wave 4 / §5 修正）已完成，2026-11-30

按「可执行修正建议 · 第 4 步」落地 **建议 12–15**（建议 14 的字段数已在第 2 步完成，本步复核无误）。

| 建议 | 落点 | 复核证据 |
|---|---|---|
| 12 `ZoneCornerCounts` 纳入范围 | §二 现状表新增行、§3.3 新增行（壳投影三个**标量** `deckCount`/`discardPileCount`/`cardMapSize`）、Wave 1 新增条目、§七 增加「同文件两个组件要分清」的说明、组件数 8 → **9** | `ZoneInfoBar.tsx:100` 导出、`:101` 读 ctx、`:111` deckCount、`:119` discardPileCount；`cardMap` 只用于 fallback `Object.keys(view.cardMap).length` → 壳层算成标量，impl 不需要 `view` |
| 13 修正 grep 验收命令 | Wave 4 + §五 验收命令 | **实测：现状 14 处真实调用点**（裸 grep 17 处 = 14 + `GameView.tsx:7`/`:678` 两条注释 + `GameViewCtx.tsx:58` 定义）；`ZoneInfoBar.tsx` 天然 2 处 → 「每文件恰好 1 处」不成立；改造后期望 **15**（+`CharSelectWaitingOverlay` 新壳） |
| 14 字段数 | 已在第 2 步修正 | 复核：`CenterActionBar` `:62-103` → **40** 个字段；`HandArea` `:85-97` → **11** 个字段 |
| 15 验收标准改 impl render 次数 | §五 性能行、Wave 0、§六 风险表、Wave 4 | 原「≥50% 降幅」预设**基于错误的 Profiler 度量**（Profiler 计数的是壳），降级为「待基线实测后设定」；Wave 0 改为在 impl 内埋计数器，并写明「壳重渲染就会触发 Profiler 回调」的实测数据（`implRenders = 1 / profilerCalls = 11`） |

**新发现（本次实测）**：排除注释行的正则必须写成 `: *//`（**零个或多个**空格）——
`GameView.tsx:7` 的注释在**行首无缩进**，用 `: +//`（至少一个空格）会漏掉它，
把现状计数算成 15（与改造后的目标值撞号，验收将失去区分力）。计划文档已写入该陷阱。

本步仅改文档（`docs/superpowers/plans/2026-11-29-gameview-context-memo.md`），无生产代码变更。

### 第 5 步（§6 风险表修正）已完成，2026-11-30

按「可执行修正建议 · 第 5 步」落地 **建议 16、17**（评审建议清单至此全部落地）。

| 建议 | 落点 | 说明 |
|---|---|---|
| 16 handler 引用不稳定 → **最高优先级前置条件** | §六 风险表第 3 行重写 | 原文「只影响命中率不影响正确性；若命中率为 0，另起独立改动」**定性错误**。改为：Wave 2 依赖的前置条件，不满足则①比较 handler 引用 → comparator 恒 false → **零收益**；②按 §3.2 规则 3 不比较引用 → impl 持有旧闭包 → 用过期 `view`/手牌发请求 → **陈旧 handler（正确性缺陷）**。并写明第 1 步的落实载体 `src/client/hooks/useEventCallback.ts`（引用恒定 + 调用最新闭包），以及「新增/改动 handler 必须保持 `useEventCallback` 包装」的 review 检查点 |
| 17 删除「`usePlayInteraction` 返回对象 memo 化是独立后续改动」 | §六 该行末句删除 + §四 Wave 2 新增**前置**条目 | 该项是 **Wave 2 的前置**，不是可延后的独立改动。Wave 2 前置条目写明：第 1 步已完成 handler 稳定化与派生值 memo 化（`playRules`/`altActions`/`playButtonState`/`activeDistribute`/`distSubmit`/`transformSubmit`）；残留每事件重建项只有 `perspectiveHand`/`perspectiveEquipment` → 按内容比（`handIdsEqual` / 装备槽逐键）；`play` 整体**无法**按引用 memo 化（`perspectiveHand` 是渲染输入且每事件重建）→ comparator 必须逐字段比内容；某字段若既不稳定又无法内容比较，**在本波内解决**，不得留作后续独立改动 |

**一致性**：§3.2 新规则 3、§六 风险表第 3 行、§四 Wave 2 前置条目现在指向同一结论
（handler 稳定化 = 前置条件，且第 1 步已满足），不再有「只影响命中率」的说法残留。

第 1–5 步（评审建议 1–17）至此全部落地。下一步进入计划本身的 Wave 0–4 实现
（9 个组件的「context 消费壳 + 内部 memo impl」），按 Wave 逐个组件单独提交。

### 第 5 步（§6 风险表修正）已完成，2026-11-30（附实测 handler 清单）

按「可执行修正建议 · 第 5 步」落地 **建议 16、17**（评审建议清单至此全部落地）。

| 建议 | 落点 | 说明 |
|---|---|---|
| 16 handler 引用不稳定 → **最高优先级前置条件** | §六 风险表第 3 行重写 | 原文「只影响命中率不影响正确性；若命中率为 0，另起独立改动」**定性错误**。改为：Wave 2 依赖的前置条件，不满足则①比较 handler 引用 → comparator 恒 false → **零收益**；②按 §3.2 规则 3 不比较引用 → impl 持有旧闭包 → 用过期 `view`/手牌发请求 → **陈旧 handler（正确性缺陷）** |
| 17 删除「`usePlayInteraction` 返回对象 memo 化是独立后续改动」 | §六 该行末句删除 + §四 Wave 2 新增两条**前置**条目 | 该项是 **Wave 2 的前置**，不是可延后的独立改动；「某字段若既不稳定又无法内容比较，**在本波内解决**」 |

**本步实测发现（重要，影响 Wave 2 可行性）：第 1 步的 handler 稳定化只覆盖了 4/18。**

对 `usePlayInteraction` 及其 4 个子 hook（`discard.ts`/`respond.ts`/`transform.ts`/`distribute.ts`）
逐个解析 `useCallback` 依赖数组，判定「依赖里是否含每事件重建的值」：

| handler | 位置 | 每事件换引用？ | 依赖里的每事件重建项 |
|---|---|---|---|
| `handlePlayCard` | `usePlayInteraction.ts:699` | ❌ 是 | `view`、`perspectiveHand` |
| `handleRespond` | `respond.ts:147` | ❌ 是 | `view`、`candidateCards`、`pendingRespondInfo`、`respondTargets`、`respondTargetFilter`、`pendingTargetIdx`、`discardRespond` |
| `handlePlayRespond` | `respond.ts:199` | ❌ 是 | 依赖 `handleRespond`（链式） |
| `handleConfirmDiscard` | `discard.ts:66` | ❌ 是 | `pendingRespondInfo` |
| `handleDiscardSelectAll` / `handleDiscardInvert` | `discard.ts:100` / `:109` | ❌ 是 | `perspectiveHand` |
| `handleTransformPlay` | `transform.ts:311` | ❌ 是 | `perspectiveHand` |
| `handleTransformSelectAll` / `handleTransformInvert` | `transform.ts:170` / `:195` | ❌ 是 | `perspectiveHand` |
| `handleDistSubmit` / `handleDistSelectAll` / `handleDistInvert` | `distribute.ts:247` / `:217` / `:224` | ❌ 是 | `activeDistribute`——其 `useMemo` deps 含 `perspectiveHand`/`perspectiveEquipment` → **memo 也每事件重建**（第 1 步的 memo 化只保证同输入下不重算，不保证跨事件引用恒定） |
| `handleEndTurn` / `handleDistClear` / `cancelSelection` / `clearDiscard` / `setDistributeMode` | 各处 | ✅ 恒定 | deps 为 state / memo / setter |
| `handleSkillAction` / `handleCardClick` / `handleCardDoubleClick` / `handleTargetClick` | `usePlayInteraction.ts:955`/`:1076`/`:1018`/`:807` | ✅ 恒定 | 第 1 步已用 `useEventCallback` 包裹 |

→ `CenterActionBar` 的 40 个 `play` 字段中 **17 个每事件换引用**，分两类：
**12 个回调**（`handlePlayCard`/`handleRespond`/`handlePlayRespond`/`handleConfirmDiscard`/
`handleDiscardSelectAll`/`handleDiscardInvert`/`handleTransformPlay`/`handleTransformSelectAll`/
`handleTransformInvert`/`handleDistSubmit`/`handleDistSelectAll`/`handleDistInvert`）——
回调无法按内容比较，只能 `useEventCallback` 包裹；
**5 个值**（`altActions`/`playButtonState`/`activeDistribute`/`distSubmit`/`transformSubmit`）——
按内容比较即可。⚠️ `distSubmit`（`{ canSubmit, label }`）与 `transformSubmit`
（`{ needsTarget, canSubmit }`）是 `useMemo` 返回的**值对象不是回调**，本表初版误记为回调，
已在第 6 步实现时改正。
引用已恒定的：`playRules`（deps 仅 `selectedUseAction`/`selectedTargetFilter`）、`handleEndTurn`/
`handleDistClear`/`cancelSelection`/`clearDiscard`/`setDistributeMode` 及全部 state/primitive 字段。
若不先补齐那 14 个回调，Wave 2 的 `CenterActionBar` memo 化必然二选一：
比较引用 → comparator 恒 false（零收益）；不比较 → impl 持旧闭包（用过期 `view`/手牌发请求）。

已把该清单写入计划 §四 Wave 2 前置、§3.2 规则 3（并把规则 3 的表述从「第 1 步已完成 handler 稳定化」
修正为「只覆盖 4 个，其余 12 个必须在 Wave 2 内补齐」）、§六 风险表第 3 行。

### 第 6 步（Wave 2 前置：12 个回调稳定化）已完成，2026-11-30

第 5 步查出的「`CenterActionBar` 收到的回调每事件换引用」按 TDD 落地修复。

**先写失败测试**（`tests/client/usePlayInteraction.test.ts` 追加 `usePlayInteraction · 回调引用稳定性`）：

1. `12 个回调在 view/手牌变更后引用保持恒定` —— 渲染后换一个 `view` 与整手牌 `rerender`，逐项断言
   `after[key] === before[key]`。
2. `引用恒定的回调仍执行最新闭包（弃牌全选按最新手牌）` —— 捕获旧引用，`rerender` 换手牌后调用
   捕获的 `handleDiscardSelectAll`，断言选中新牌 —— 直接暴露「impl 持旧闭包 → 用过期手牌发请求」。

红灯：
```
AssertionError: handlePlayCard: expected [Function] to be [Function]
AssertionError: expected [ 'c-kill' ] to deeply equal [ 'c-peach' ]
Tests  2 failed | 98 passed (100)
```
第二条正是正确性缺陷本身（旧闭包选中了旧手牌 `c-kill`）。

**实现**：12 个回调统一改为「内层 `useCallback` 保留依赖数组 + 外层 `useEventCallback`」，
与第 1 步的 4 个同构（保留 `react-hooks/exhaustive-deps` 对闭包体的校验能力）：

| 文件 | 包裹点（行号） |
|---|---|
| `src/client/hooks/usePlayInteraction.ts` | `handlePlayCard` :736 |
| `usePlayInteraction/respond.ts` | `handleRespond` :198、`handlePlayRespond` :210 |
| `usePlayInteraction/discard.ts` | `handleConfirmDiscard` :85、`handleDiscardSelectAll` :111、`handleDiscardInvert` :122 |
| `usePlayInteraction/transform.ts` | `handleTransformSelectAll` :195、`handleTransformInvert` :207、`handleTransformPlay` :390 |
| `usePlayInteraction/distribute.ts` | `handleDistSelectAll` :223、`handleDistInvert` :231、`handleDistSubmit` :283 |

附带收益：`respondInDiscardWindow`（deps 含 `handleConfirmDiscard`）与 `handlePlayRespondImpl`
（deps 含 `handleRespond`）的依赖也随内层引用恒定而稳定。

**文档修正**：第 5 步把 `distSubmit`/`transformSubmit` 误记为「回调」。实测两者是 `useMemo` 返回的
值对象（`{ canSubmit, label }` / `{ needsTarget, canSubmit }`）→ 改为「按内容比较」，不计入包裹清单。
故本轮实际包裹 **12 个**（非 14）。计划 §3.2 规则 3、§四 Wave 2 前置、§六 风险表已同步改正。

**语义安全性**：`useCallback` → `useEventCallback` 只改变**引用身份**，调用期读到的闭包集合与改前一致
（依赖变化时同样拿到新闭包），因此不改变任何既有行为——`tests/integration` + `tests/client` 全量 58 文件
535 用例通过可作证。

**验证**：

| 检查 | 结果 |
|---|---|
| 新增测试（红 → 绿） | 红 2 failed / 98 passed → 绿 `Tests 100 passed (100)` |
| `pnpm typecheck` | 通过（`tsc --noEmit` 无输出） |
| `pnpm exec eslint`（6 个改动文件） | 0 error / 0 warning |
| `pnpm test --changed --maxWorkers=2` | `Test Files 12 passed (12)` / `Tests 188 passed (188)` |
| `vitest run tests/integration tests/client --maxWorkers=4` | `Test Files 58 passed (58)` / `Tests 535 passed (535)` |

**遗留（明确不做）**：`handleDistToggle`/`handleDistAllocate` 同样不恒定，但当前无任何组件消费
（仅 hook 内部与返回对象），等被 memo impl 消费时再按同一手法处理。

### 第 7 步（Wave 1：`ZoneCornerCounts` 壳/impl 拆分）已完成，2026-11-30

计划 Wave 1 的第 9 个组件（最低风险项）落地。

**改动**（`src/client/components/ZoneInfoBar.tsx:98-145`）：原先组件在函数里直接 `useGameView()`
读 `view`，每条 WS 消息（`cloneViewForMutation` 全量重建）都重渲染。改为：

- **壳** `ZoneCornerCounts`：读 ctx，投影成**两个标量** `deckCount` / `discardPileCount`；
- **impl** `ZoneCornerCountsImpl`：只接收标量，`memo()` **默认浅比较**（props 全为 primitive，
  自定义 comparator 无增益；比 comparator 更强的是它连「壳重渲染但标量不变」都跳过）；
- 删掉 `if (!view) return null`（`GameViewCtxValue.view` 类型为非空 `GameView`，该分支是死代码，
  且会让「壳 → impl」的投影多一条不可达路径）。

**一个容易踩的投影陷阱（已避开）**：计划原写「投影三个标量（含 `cardMapSize`）」。
但 `cardMap` 只用于 `zones` 缺失时的 fallback——若把 `cardMapSize` 单独算好传下去，
**每条 WS 事件都要跑一次 `Object.keys(view.cardMap).length`**（O(牌数) 分配），
比改造前更慢。实现改为在壳里保留 `view.zones?.deckCount ?? Object.keys(view.cardMap).length`
（`??` 惰性求值，`zones` 存在时零额外开销），因此只需两个标量。计划 §3.3 已同步改正。

**度量（Wave 0 方法，impl 内临时计数器，测完已删）**：同一序列 —— 挂载 1 次 → 10 条
「牌堆/弃牌不变、仅 view/log 换引用」的事件 → 1 条真正改变计数的事件。

| 阶段 | 挂载后 | 10 条无关事件后 | 无关事件拦截率 | 真变化渲染 |
|---|---|---|---|---|
| 改造前 | 1 | **11**（10 条全渲染） | 0/10 | 1 |
| 改造后 | 1 | **1**（全部拦截） | **10/10** | 1（不得陈旧 ✓） |

即 impl 渲染 12 → 2（降 83%），无关事件 100% 跳过，且真实计数变化仍必渲染。

**守门测试**（`tests/client/zone-corner-counts.test.tsx`，jsdom，5 例；改造前后都必须通过，
因为拆分只移动 context 读取点、不改 DOM）：

| 用例 | 防的缺陷 |
|---|---|
| 渲染 `zones.deckCount` / `discardPileCount` | 投影漏字段（HUD 数字恒 0） |
| `zones` 缺失回退（`cardMap` 牌数 / 0） | 丢 fallback |
| 计数为 `0` 不回退 | 把 `??` 写成 `\|\|` |
| 无关字段变更后计数不陈旧 | memo 误判相等 → 陈旧 HUD |
| `data-zone-anchor` 锚点保留 | 卡牌飞行动画定位失效（`cardMoveAnimation.ts:48-49`） |

说明：这 5 例在改造**前**即为绿（它们是回归守门，不是红灯测试——行为必须不变）；
渲染次数下降由上面的临时计数器度量。

**验证**：

| 检查 | 结果 |
|---|---|
| 守门测试 | `Tests 5 passed (5)`（改造前后各跑一次） |
| `pnpm typecheck` | 通过 |
| `pnpm exec eslint`（2 个改动文件） | 0 error / 0 warning |
| `vitest run tests/integration tests/client --maxWorkers=4` | `Test Files 59 passed (59)` / `Tests 540 passed (540)` |

临时文件已清理（`tests/client/__probe_zcc.test.tsx`、`/tmp/zcc-metrics.json`、源码内 `TEMP-MEASURE` 计数器）。

### 第 8 步（Wave 1：`EventBanner` 壳/impl 拆分）已完成，2026-11-30

**改动**（`src/client/components/EventBanner.tsx`）：

- 壳 `EventBanner`：读 ctx，投影**一个标量** `revealOwnerName`
  = `view.players[reveal.player]?.name`（**下标访问**，规则 10；`reveal` 为空时不取）；
- impl `EventBannerImpl`：`memo()` **默认浅比较**——props 为
  `current`/`reveal`（事件队列 state，引用稳定）、`pendingCount`（数字）、
  `onSkip`（`useEventPlayback.skipAll` → `reset` 的 `useCallback([])` 链 → 引用恒定）、
  `revealOwnerName`（字符串），故**无需自定义 comparator**；
- `renderRevealCard(reveal, view)` → `renderRevealCard(reveal, ownerName)`：展示者名改由壳传入，
  impl 内不再触碰 `view`（顺带去掉 `GameView` 类型导入）。

**实测**（impl 内临时计数器，测完已删；序列 = 挂载 + 10 条「无关 ctx 变化」+ 1 条玩家改名）：

| 阶段 | 10 条无关事件后 impl 渲染 | 拦截率 | 真变化渲染 |
|---|---|---|---|
| 改造前 | 11（10 条全渲染） | 0/10 | 1 |
| 改造后 | 1（全部拦截） | **10/10** | 1（展示者名更新 ✓） |

impl 渲染 12 → 2（降 83%）。注意：横幅/积压角标**完全不依赖 view**，原先却在每条 WS 消息里整棵重渲染。

**守门测试**（`tests/client/event-banner.test.tsx`，jsdom，8 例；改造前后均绿——拆分不改 DOM）：

| 用例 | 防的缺陷 |
|---|---|
| 展示者名按 `reveal.player` 下标取自 `view.players` | 投影改写成按 index 查找 → 名字错位 |
| `reveal.player` 越界 → 标签退化「展示」 | 空值处理丢失 |
| 玩家改名后标签更新 | memo 误判 → 陈旧标签 |
| `reveal` 无 card → 不渲染展示卡 | 空 card 分支丢失 |
| 判定翻牌横幅渲染判定类型与卡面 | 横幅路径回归 |
| `current=null` → 不渲染横幅 | 空 current 分支回归 |
| 积压角标：`>1` 且有 `onSkip` 才显示 | 角标条件回归 |
| 积压角标：`≤1` 或无 `onSkip` 不显示 | 同上 |

**验证**：

| 检查 | 结果 |
|---|---|
| 守门测试 | `Tests 8 passed (8)`（改造前后各跑一次） |
| `pnpm typecheck` | 通过 |
| `pnpm exec eslint`（2 个改动文件） | 0 error / 0 warning（初版测试里一处多余 `as ViewEvent` 断言被规则拦下，已删） |
| `vitest run tests/integration tests/client --maxWorkers=4` | `Test Files 60 passed (60)` / `Tests 548 passed (548)` |

临时探针已清理（`tests/client/__probe_eb.test.tsx`、`/tmp/eb-metrics.json`、源码内计数器）。

### 第 9 步（Wave 1：`CharSelectWaitingOverlay` 拆出 + 壳/impl）已完成，2026-11-30

计划里结构改动最大的一项：该遮罩原先是 `OverlaysLayer` 的**内联子组件**，由父组件把整个
`view` + `perspectiveIdx` 当 props 传下来——`OverlaysLayer` 因此无法 memo（一 memo 就传旧 view 给孩子）。

**改动**：

1. `CharSelectWaitingOverlayProps` 从 `{ view, perspectiveIdx, overlaySlot }` 收窄为 `{ overlaySlot }`；
   组件改为 **context 消费壳**（自己 `useGameView()`），`OverlaysLayer` 调用点同步改
   （`<CharSelectWaitingOverlay overlaySlot={overlaySlot} />`）。
   → 这也是它能进 memo 的前提：ctx 变化会穿透 memo 直接广播给 consumer，故 `OverlaysLayer`
   将来即使被 memo 拦截、不重渲染子节点，本组件仍能收到新 view。
2. 壳投影 5 个渲染输入 → memo impl（自定义 comparator）：
   | 投影 | 比较方式 |
   |---|---|
   | `selectDeadline` / `selectTotalMs` | `===`（`pending.atom.type==='选将询问'` 只在壳内用于派生这两个值，impl 不需要该标记） |
   | `selectingNames`（未选玩家的名字已 join） | `===` |
   | `selectedChar`（当前视角武将名） | `===` |
   | `charSkills`（已过滤默认/装备/主公技） | `shallowArrayEqual`（`visibleSkillsOf` 每次返回新数组） |
   | `overlaySlot` | `===`（debug 模式是上层内联 JSX，会保守失配；正式模式无插槽不受影响——宁可漏命中，不可陈旧） |
3. impl 内保留 `useSkillDescReady()`：技能模块异步加载完成后由 impl 自己触发重渲染补 title
   （`memo` 只拦截父级驱动的渲染，不拦截自身 hook 触发的更新）。

**TDD**：测试按新 API 渲染（无 `view` prop）→ 红灯两类：

```
TypeError: Cannot read properties of undefined (reading 'pending')
TS2739: Type '{ overlaySlot: ReactNode }' is missing ... view, perspectiveIdx
Tests  6 failed (6)
```

实现后 6/6 绿。首轮有一个测试失败是**测试本身的夹具错误**（改名对象选错：改名的是已选玩家，
不会出现在「正在选将」列表里）→ 改为给未选玩家改名后通过，实现未被修改。

**实测**（临时计数器，测完已删；挂载 + 10 条投影无关的 WS 事件 + 1 条「另一人也选完」）：

| 指标 | 次数 |
|---|---|
| 壳渲染（= 改造前组件的渲染次数：同一函数体/同一输入，仅拆分位置不同） | 12 |
| impl 渲染（改造后） | **2**（挂载 1 + 真变化 1） |
| 无关事件拦截率 | **10/10** |

**验证**：

| 检查 | 结果 |
|---|---|
| 守门测试 | `Tests 6 passed (6)`（红 6 failed → 绿） |
| `pnpm typecheck` | 通过 |
| `pnpm exec eslint`（3 个改动文件） | 0 error / 0 warning（`isPendingCharSelect` 曾作为冗余投影被 `no-unused-vars` 拦下，已从 impl props/comparator 删除） |
| `vitest run tests/integration tests/client --maxWorkers=4` | `Test Files 61 passed (61)` / `Tests 554 passed (554)` |

临时探针已清理（`tests/client/__probe_csw.test.tsx`、`/tmp/csw-metrics.json`、两处计数器）。

### 第 10 步（Wave 1：`ActionOverlay` 壳/impl）已完成，2026-11-30

**特殊之处**：本组件的 `view` **只被 effect 使用**（群锦囊目标取 `view.pending.target`、箭头端点用
`findSeatEl(view, idx)` 查座位 DOM），渲染输出与 view 无关。因此 memo 化的风险不是「投影漏字段」，
而是 **effect 读到陈旧 view**：impl 被 memo 跳过时若 `viewRef` 不更新，下一条事件会按旧玩家名查座位
→ 箭头指向错座位或画不出来。

**实现选择（比计划更强的方案）**：计划原本写「壳投影 `pendingTarget`/`players`」。改为
**壳持有 `viewRef`**：

| 位置 | 职责 |
|---|---|
| 壳 `ActionOverlay` | `useGameView()` → `const viewRef = useRef(view); viewRef.current = view;`（渲染期写入，沿用 GameView 既有约定） |
| impl `ActionOverlayImpl` | props = `{ current, viewRef }`（均为稳定引用）→ `memo()` **默认浅比较**；effect 仍只依赖 `current`（另列 `viewRef` 满足 `exhaustive-deps`，其引用恒定不会引发重跑） |

为什么不按计划投影成值 props：投影值会在 **memo 跳过**时留在 impl 旧闭包里，effect 随后用它画箭头 →
正是陈旧缺陷；而 ref 由壳在每次 ctx 变化时更新，无论 impl 是否渲染都是最新值。

**实测**（impl 内临时计数器，测完已删；序列 = 挂载 + 10 条无关 ctx 变化 + 1 条真事件）：

| 阶段 | 10 条无关事件后 impl 渲染 | 拦截率 | 真事件渲染数 |
|---|---|---|---|
| 改造前 | 11 | 0/10 | 2（event + effect 的 setInfo/setArrow） |
| 改造后 | 1 | **10/10** | 2（不变 ✓） |

**守门测试**（`tests/client/action-overlay.test.tsx`，jsdom，6 例；改造前后均绿）。关键手法：给
`[data-player-name]` 座位元素打桩 `getBoundingClientRect`，精确断言 `svg line` 的四个端点：

| 用例 | 防的缺陷 |
|---|---|
| 双方座位命中 → 端点 = 两座位中心 | 坐标换算回归 |
| 目标座位缺失 → 不画箭头 | 空命中处理 |
| 非群锦囊的「打出牌时」→ 不画箭头 | 目标推导越界 |
| 群锦囊 + `pending.target` → 箭头指向该座次 | `pending.target` 读取丢失 |
| 群锦囊 + 无 pending → 不画箭头 | 同上 |
| **改名后再来新事件 → 按最新名字查到新座位** | **memo 后 viewRef 陈旧（本步最大风险）** |

**过程中的两处 lint 修正**：① 测试里的 `rect as DOMRect` 是多余断言（结构已兼容）→ 删；
② effect 依赖数组补上 `viewRef`（`exhaustive-deps` 要求；引用恒定，不影响重跑语义）。

**验证**：

| 检查 | 结果 |
|---|---|
| 守门测试 | `Tests 6 passed (6)`（改造前后各一次） |
| `pnpm typecheck` | 通过 |
| `pnpm exec eslint`（2 个改动文件） | exit 0，0 error / 0 warning |
| `vitest run tests/integration tests/client --maxWorkers=4` | `Test Files 62 passed (62)` / `Tests 560 passed (560)` |

临时探针已清理（`tests/client/__probe_ao.test.tsx`、`/tmp/ao-metrics.json`、impl 内计数器）。

### 第 11 步（Wave 1 收尾：`OverlaysLayer` 壳/impl + `onAction` 稳定化）已完成，2026-12-01

**两个前置问题（先解决才能 memo）**：

1. `onAction` 引用不稳定：`PlayingStage` 传 `handleAction = (a) => mp.sendAction(a)`（每次渲染新建）、
   `SpectatingStage` 传内联 `() => {}`。它同时是 `send`（`GameView` 的 `useCallback` 依赖）与
   `OverlaysLayer` 的 prop → 传染整条链。
   修复：`GameView` 内 `const onActionStable = useEventCallback(onAction)`，`send` 改依赖它，
   `OverlaysLayer onAction={onActionStable}`。**附带收益**：`send` 现在跨 WS 事件引用恒定
   （此前每条消息都变），ctx 里的 `send` 不再无谓变化。
2. `charSelect` **不能**像原计划那样「引用透传，不深比较」：`useCharSelect` 每次渲染都构造
   `{ candidates, target, pending }` 新对象 → 引用恒失配。改为按字段比较
   （`target` 数字、`pending`/`candidates` 引用——二者挂在 `view.pending` 上，pending 不变时引用稳定）。

**改动**（`src/client/components/OverlaysLayer.tsx`）：壳读 ctx，投影 4 个标量 →
memo impl + 自定义 comparator：

| 投影 | 比较方式 |
|---|---|
| `viewerIdentity`（`view.players[view.viewer].identity`） | `===` |
| `selectTargetIsLord`（`view.players[charSelect?.target].identity === '主公'`） | `===` |
| `perspectiveIdentity`（`view.players[perspectiveIdx].identity`） | `===` |
| `perspectiveIdx` | `===` |
| `charSelect` | `target`/`pending`/`candidates` 字段比较 |
| `overlaySlot` | `===`（debug 模式上层内联 JSX → 保守失配） |
| `onAction` / `onIdentityConfirm` | `===`（前者已稳定化，后者本就是 `useCallback([])`） |

impl 内不再出现 `view`；三个子遮罩（身份揭示/选将/等待）的开关全部由投影值决定。

**实测**（经真实 `GameViewComponent` 链渲染，`onAction` 每次 rerender 传新的内联箭头——与
`PlayingStage` 一致；序列 = 挂载 + 10 条内容相同的新 view + 1 条「选将询问 pending 出现」）：

| 阶段 | 挂载 | 10 条无关事件后 | 拦截率 | 真变化 |
|---|---|---|---|---|
| 改造前 | 2 | 12 | 0/10 | +2 |
| 改造后 | 1 | 1 | **10/10** | +1 |

（改造后挂载只渲染 1 次：GameView 挂载期的第二次渲染因 props/ctx 未变被 memo 跳过。）

**守门测试**（`tests/client/overlays-layer.test.tsx`，jsdom，7 例；改造前后均绿）：

| 用例 | 防的缺陷 |
|---|---|
| 身份揭示按 `views.players[view.viewer].identity` 渲染（'你的身份'/'主公'） | 投影丢 viewer 身份 → 身份牌不出现 |
| viewer 无身份 → 不渲染身份牌 | 空身份处理 |
| 目标座次是主公 → '主公选将' / '主公已亮明身份' | `selectTargetIsLord` 投影 |
| 主公变忠臣后标题变 'P1 选将中' | 投影陈旧（本步核心风险） |
| `charSelectInProgress` → 等待遮罩 | 等待层开关 |
| 无选将进行 → 无任何遮罩 | 误渲染 |
| `readOnly` → 空渲染（回放不被遮罩挡住） | 回放回归 |

**过程中的一处失误（已修正）**：给 impl 埋计数器时误把逗号表达式写进解构参数表 → `TS1109/TS1128`
语法错误；改为函数体首条语句后正常。计数器与探针测完已删。

**验证**：

| 检查 | 结果 |
|---|---|
| 守门测试 | `Tests 7 passed (7)`（改造前后各一次） |
| `pnpm typecheck` | 通过 |
| `pnpm exec eslint`（3 个改动文件） | exit 0，0 error / 0 warning |
| `vitest run tests/integration tests/client --maxWorkers=4` | `Test Files 63 passed (63)` / `Tests 567 passed (567)` |

**Wave 1 完成**：`EventBanner` / `ActionOverlay` / `OverlaysLayer` / `CharSelectWaitingOverlay` / `ZoneCornerCounts`
共 5 个组件（9 个目标里除 Wave 0 基线与 Wave 2/3 之外的展示层）全部落地，实测一律 10/10 无关事件拦截。

### 第 12 步（Wave 2：`CenterActionBar` 壳/impl + 40 字段逐项 comparator）已完成，2026-12-01

**结构**：壳从 `GameViewCtx` 投影 `canOperate` → memo impl（impl 不读 context，见
`GameViewCtx.tsx` 顶部约定：context 变化会穿透 memo 强制重渲染）。

**comparator 口径**（按「渲染实际读取的字段」比，多比无意义、少比会陈旧）：

| 类别 | 字段 | 比较方式 |
|---|---|---|
| 值对象 | `altActions` / `playButtonState` / `transformSubmit` / `activeDistribute` / `transformMode` | 按内容（字段）比，不看对象引用 |
| 集合 | `distSelected`(Set) / `distAllocations` | 成员 / 目标+牌 id 序列 |
| 数组 | `selectedMultiTargets` / `selectedForDiscard` | 逐元素（顺序敏感） |
| handler | 18 个 | 引用比（均已在第 6 步稳定化） |
| 语义字段 | `pending` | 只读 `prompt.type`（「不回应」/「交出武器」）→ 比该字段 |
| props | 10 项 + `canOperate` | `===` |

**实测**（经真实 `GameViewComponent` 链，每次 rerender 传新内联 `onAction`——与 `PlayingStage` 一致；
序列 = 挂载 + 10 条内容相同的新 view + 1 条「回应 pending 出现」）：

| 阶段 | 挂载 | 10 条无关事件后 | 拦截率 | 真变化 |
|---|---|---|---|---|
| 改造前 | 2 | 12 | 0/10 | +2 |
| 改造后 | 1 | 1 | **10/10** | +1 |

改造后真变化那一轮额外断言了 DOM 含「不回应」→ 证明是「重渲染且内容正确」，不是「跳过但陈旧」。

**守门测试**（`tests/client/center-action-bar.test.tsx`，16 例）：回应窗口 4 例（不回应/打出置灰/
`useCardAndTarget` → 交出武器/无牌可出一键跳过）、出牌与替代动作 4 例、弃牌/结束回合/distribute/转化/
目标提示 5 例、**防陈旧** 3 例（`playButtonState.canPlay` 翻转、`distSelected` 计数变化、
`canOperate` 变 false → 按钮消失）。

**顺带修正**：`play` 夹具（约 50 字段）抽到 `tests/client/playFixture.ts` 共用——
此前 `CenterActionBar` 与 `HandArea` 两份手抄夹具必然漂移。

### 第 13 步（Wave 2：`HandArea` 壳/impl + 稳定 4 个回调）已完成，2026-12-01

**前置（不解决则 comparator 恒失配，零收益）**：

| 回调 | 产出位置 | 不稳定原因 | 处理 |
|---|---|---|---|
| `canPlayHandCard` | `GameView` | deps 含 `view` | `useEventCallback` 包裹 |
| `isRespondableCard` | `GameView` | deps 含 `respondCandidateIdSet`（每事件重建） | 同上 |
| `handDisabledReason` | `GameView` | deps 含 `view` | 同上 |
| `handleDrop` | `useHandReorder` | deps 含 `orderedHand`（每事件重建） | 同上（hook 内） |

`handleDragStart`(deps `[]`)、`handleCardClick`/`handleCardDoubleClick`（第 1 步已稳定）本就恒定。

**结构**：壳投影 `perspectiveName`/`canOperate` → memo impl。comparator：`perspectiveHand`/
`orderedHand`/`distExternalCandidates` 比 card id 序列；`transformMode`/`activeDistribute`/
`distAllocations` 比内容；`distSelected`/`timeoutFallbackIds` 比成员；`onReorderHand` 只比真值
（只决定「能否拖拽」）。

**实测**（经真实 `GameViewComponent` 链；序列 = 挂载 + 10 条内容相同的新 view + 1 条「我方多一张牌」）：

| 阶段 | 挂载 | 10 条无关事件后 | 拦截率 | 真变化 |
|---|---|---|---|---|
| 改造前 | 2 | 12 | 0/10 | +1 |
| 改造后 | 1 | 1 | **10/10** | +1 |

**守门测试**（`tests/client/hand-area.test.tsx`，10 例）：标题张数/旁观空态/无手牌空态、
按 `orderedHand` 渲染牌列表、`orderedHand` 变化后列表更新、distribute 提示与外部候选区、
`distSelected` 计数变化、`perspectiveHand` 变化后标题张数更新、`canOperate=false` 仍渲染手牌。

**共享化**：值对象比较键（`transformModeEqual`/`activeDistributeEqual`/`distAllocationsEqual`/
`playButtonStateEqual`/`transformSubmitEqual`/`altActionsEqual`/`playRulesEqual`）收敛到
`src/client/utils/memo.ts`——`CenterActionBar` 与 `HandArea` 共用同一比较口径,避免两份实现漂移。

**验证**：

| 检查 | 结果 |
|---|---|
| 守门测试 | `tests/client/hand-area.test.tsx` + `center-action-bar.test.tsx` → 26 passed |
| `pnpm typecheck` | 通过 |
| `pnpm exec eslint`（8 个改动文件） | exit 0 |
| `vitest run tests/integration tests/client --maxWorkers=4` | `Test Files 65 passed (65)` / `Tests 593 passed (593)` |

### 第 14 步（Wave 2 收尾：`AwaitingPrompt` 壳/impl + pending 语义投影）已完成，2026-12-01

**结构**：壳从 `GameViewCtx` 投影 `canOperate`/`perspectiveName`/`send`，并按**当前 view** 算好
三个派生值后投影：`wuxieHint`（无懈可击上下文文案）、`chooseCandidates`（choosePlayer 候选）、
`playerNames`（座位名，按座次下标 —— 等价 `view.players[i].name`，保持数组下标语义）。
impl 不读 view ✓。

**comparator 口径**：

| 类别 | 字段 | 比较方式 |
|---|---|---|
| pending | `pending` | **按引用**。引擎侧 pending 只被整体替换、从不原地改（`utils/viewMaintenance.ts:50`）→ 引用不变 ⇒ 内容不变；引用变化（新 prompt）必然重渲染 |
| 派生对象 | `pendingRespondInfo` | 只读 `skillId` → 比该字段 |
| 派生对象 | `processingPicks` | 全量候选牌逐字段 + 被选走映射逐条目 |
| 派生对象 | `autoSkipPrefs` | 只读 `optInSkip` 映射（键集合 + 值） |
| 数组 | `chooseCandidates` / `playerNames` | 壳按当前 view 算好后投影 → 顺序敏感逐元素比 |
| 其余 | `broadcastSkipped` / `respondCandidateCount` / `canOperate` / `perspectiveName` / `send` / `onToggleAutoSkip` / `wuxieHint` | `===` |

**实测**（经真实 `GameViewComponent` 链；序列 = 挂载 + 10 条内容相同的新 view（**pending 对象
保持同一引用**，与引擎行为一致）+ 1 条「新 pending 对象」）：

| 阶段 | 挂载 | 10 条无关事件后 | 拦截率 | 真变化 |
|---|---|---|---|---|
| 改造前 | 2 | 12 | 0/10 | +2 |
| 改造后 | 2 | 2 | **10/10** | +2 |

挂载与真变化各 2 次来自 `usePendingState` 的派生落地（`pendingRespondInfo` 由 null 变为有值），
属真实内容变化，不是重复渲染。

**守门测试**（`tests/client/awaiting-prompt.test.tsx`，22 例）：框架 3 例（标题/`已跳过`/`等待 … 回应`）、
confirm 2 例、chooseSuit 1 例、choosePlayer 3 例（单选/多选计数与确认/`不选择`）、
pickTargetCard 2 例（装备区明牌 + 手牌盲选位次 + 回传 zone/cardId）、
pickProcessingCard 2 例（含「已被P1选走」置灰）、chooseOption 2 例（含 characterCards 技能列表）、
useCard 类文案 3 例、无懈可击上下文 2 例（含**改名后提示更新**防陈旧）、自动跳过开关 2 例。

**Wave 2 完成**：`CenterActionBar` / `HandArea` / `AwaitingPrompt` 三个组件均实测 10/10 无关事件拦截。

**验证**：

| 检查 | 结果 |
|---|---|
| 守门测试 | `tests/client/awaiting-prompt.test.tsx` → 22 passed |
| `pnpm typecheck` | 通过 |
| `pnpm exec eslint`（2 个改动文件） | exit 0 |
| `vitest run tests/integration tests/client --maxWorkers=4` | `Test Files 66 passed (66)` / `Tests 615 passed (615)` |

### 第 15 步（Wave 3：`SeatArcLayout` 壳/impl + 座位派生值投影）已完成，2026-12-01

**结构**：壳读 `GameViewCtx` + props，按**当前 view** 算好座位派生值后投影给 memo impl；
底部操作坞（`bottomSlot`）由壳渲染。

**两处关键设计**：

1. **`bottomSlot` 由壳渲染，不进 comparator**。它是 GameView 内联的 JSX（每次渲染新引用），
   进 comparator 会恒失配 → memo 形同虚设。壳渲染 `{bottomSlot != null && <div class="seatBottomDock">…}`，
   impl 只渲染弧形座位（Fragment，不产生 DOM 节点）→ **DOM 结构与拆分前完全一致**
   （操作坞仍是 `seatArcContainer` 的最后一个子节点）。
2. **`isTargetable`/`seatTargetInfo` 的逐座次结果由壳投影**（比内容，不比引用）。
   两者都是 `useCallback` 且依赖含 `view` → 每条事件换引用；若把它们包成稳定引用再比引用，
   「某座次变得不可选」（玩家阵亡/距离变化）会被 comparator 漏掉 → 座位高亮与距离角标陈旧。
   壳按当前 view 逐座次算好 `seatTargetable: boolean[]` 与
   `seatTargetInfos: {distance, reason}[]`，impl 只渲染。

**comparator 口径**：

| 类别 | 字段 | 比较方式 |
|---|---|---|
| 玩家 | `orderedPlayers` | 逐个 `playerVisibleEqual`（与 PlayerSeatView 自身 comparator 同口径） |
| 数组 | `selectedTargetNames` / `playerNames` / `seatTargetable` | 逐元素（顺序敏感） |
| 派生数组 | `seatTargetInfos` | 逐座次比 distance/reason |
| pending | `pendingTarget` / `pendingDeadline` / `pendingTotalMs` | 比值 |
| 动画 Map | `damageFlashIndices` / `healFlashIndices` / `hpChangeNumbers` | 比引用（`useAnimationState` 的 state 值，引用稳定） |
| 集合 | `disconnectedSeats` | 比成员 |
| handler | `onTargetClick` / `onSeatDoubleClick` | 比引用 |
| 牌表 | `cardMap` | **不比**（牌内容按 cardId 不可变；新卡 id 只可能伴随玩家手牌/装备变化，已被 `playerVisibleEqual` 捕获；PlayerSeatView 自身 comparator 也不比较 view） |

**顺带重构**：`PlayerSeatView` 的 prop 从 `view: GameView` 收窄为 `cardMap: GameView['cardMap']`
——座位卡只按 cardId 查牌（装备牌名/牌面），不需要整份 view；收窄后父组件不必为它传整份 view。

**实测**（经真实 `GameViewComponent` 链；序列 = 挂载 + 10 条内容相同的新 view + 1 条「P1 掉血」）：

| 阶段 | 挂载 | 10 条无关事件后 | 拦截率 | 真变化 |
|---|---|---|---|---|
| 改造前 | 2 | 12 | 0/10 | +2 |
| 改造后 | 1 | 1 | **10/10** | +2 |

**守门测试**（`tests/client/seat-arc-layout.test.tsx`，12 例）：座位数量（`data-player-name`）、
座位卡体力数字、体力变化后更新（防陈旧）、精准 pending 倒计时（仅命中座次）、
广播型 pending（阵亡座位不显示）、无 pending 无倒计时、`suppressCountdown` 隐藏倒计时、
距离角标显示、不可选原因变化后角标 title 更新（防陈旧）、非选目标阶段无角标、
`bottomSlot` 渲染/不渲染。

**验证**：

| 检查 | 结果 |
|---|---|
| 守门测试 | `tests/client/seat-arc-layout.test.tsx` → 12 passed |
| `pnpm typecheck` | 通过 |
| `pnpm exec eslint`（3 个改动文件） | exit 0 |
| `vitest run tests/integration tests/client --maxWorkers=4` | `Test Files 67 passed (67)` / `Tests 627 passed (627)` |

### 第 16 步（Wave 4 收尾：验收 + 注释 + 最终实测）已完成，2026-12-01

**验收（计划 §五）**：

| 项 | 结果 |
|---|---|
| 结构 | 9 个组件全部「壳 + memo impl」；impl 内 `useGameView()` **0 处** |
| 调用点 | 计划命令实测 **15 处**，逐处定位外层函数名：**全部在导出壳内** |
| 注释清理 | `__probe_*.test.tsx` 0 残留；源码内 `TEMP-MEASURE` 0 残留；`<DevProfiler>` 仍为原有三个 id（`GameHeader`/`SeatArcLayout`/`PlayerCardLarge`） |
| 注释同步 | `GameViewCtx.tsx` 顶部消费者清单补齐 9 个新改造组件 + 6 个改造前已合规组件 |
| 行为 | `vitest run --maxWorkers=4`（全量）→ `Test Files 466 passed \| 2 skipped (468)` / `Tests 4199 passed \| 7 skipped (4206)` |
| 类型/风格 | `pnpm typecheck` 通过；改动文件 `eslint` exit 0 |

**最终 impl render 次数**（impl 内计数器；序列 = 挂载 + 10 条内容相同的新 view + 1 条真变化）：

| 组件 | 改造前 | 改造后 | 拦截 |
|---|---|---|---|
| `ZoneCornerCounts` | 12 | 2 | 10/10 |
| `EventBanner` | 12 | 2 | 10/10 |
| `CharSelectWaitingOverlay` | 12（壳） | 2 | 10/10 |
| `ActionOverlay` | 13 | 3 | 10/10 |
| `OverlaysLayer` | 14 | 3 | 10/10 |
| `CenterActionBar` | 14 | 3 | 10/10 |
| `HandArea` | 13 | 2 | 10/10 |
| `AwaitingPrompt` | 14 | 4 | 10/10 |
| `SeatArcLayout` | 14 | 3 | 10/10 |
| **合计** | **118** | **24** | **90/90** |

降幅 ≈ **80%**；真变化那一轮 9 个组件全部仍渲染（无「跳过但陈旧」）。

**本轮沉淀的可复用判据**（后续再加 memo 组件时按此走）：

1. **壳只做投影，impl 一律不读 context**（context 变化会穿透 memo）。
2. **凡是「派生值集合」都要投影成内容可比的数组**——不能改成比回调引用：
   `isTargetable`/`seatTargetInfo` 包成稳定引用后，「某座次变得不可选」会被 comparator 漏掉。
3. **内联 JSX/数组不能进 comparator**：`bottomSlot` 交给壳渲染；`selectedTargetNames` 比内容。
4. **回调引用稳定用 `useEventCallback`**（内层 `useCallback` 保 `exhaustive-deps` 校验，外层换恒定引用）。
5. **投影不得改语义**：数组下标访问（`view.players[i]`）保持下标，不改写成 `find(p => p.index === …)`。

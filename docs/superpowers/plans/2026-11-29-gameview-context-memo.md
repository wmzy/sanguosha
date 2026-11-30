# GameView Context Consumer Memo Refactor Plan

**Goal:** 把 9 个直接 `useGameView()` 且未 memo 的组件改成项目既定的「context 消费壳 + 内部 memo impl」
模式（约定见 `src/client/components/GameViewCtx.tsx:8-11`），消除「每条 WS 事件全量重渲染」，
且**不改变任何视觉与行为**。

**Backing docs:** [`docs/superpowers/specs/2026-06-20-gameview-refactor-design.md`](../specs/2026-06-20-gameview-refactor-design.md)

**Tech Stack:** React 19、linaria（不涉及样式改动）

---

## 一、背景：为什么 memo 组件本身不等于修好

`GameView` 每条 WS 消息都会产生新的 `view` 引用，`ctxValue` 随之重建；
**消费 context 的组件在 context value 变化时必然重渲染，`memo()` 拦不住**。
项目已有约定（`GameViewCtx.tsx:8-11`）：

> 带自定义 comparator 的 memo 子组件（GameHeader/ZoneInfoBar/PlayPhasePrompt/EquipColumn/
> PlayerCardLarge/InfoDock）一律采用「context 消费壳 + 内部 memo impl」模式消费本 context：
> 导出的壳组件从 context 取共享字段转发给保持原 comparator 的 memo impl；
> 禁止在 memo impl 内直接 useContext。

现有合规范例：`GameHeader.tsx:80`、`ZoneInfoBar.tsx:160`、`PlayPhasePrompt.tsx:199`、
`EquipColumn.tsx:272`、`PlayerCardLarge.tsx:332`（均为「context 消费壳 + 内部 memo impl + 自定义 comparator」）。

> ⚠️ `InfoDock.tsx:520` **不是**合规范例：它只有壳的形状，`InfoDockImpl`（`:411`）是
> `memo(({...}) => ...)`，**没有自定义 comparator**（走默认浅比较），且 props 直传 `view`
> （每次事件新引用）→ memo 永不命中。可作为正面先例的只有 `GameHeader` / `ZoneInfoBar` /
> `PlayPhasePrompt`——它们恰好都**不比较 handler 引用**、只比较**内容级字段**。

## 二、现状（2026-11-29 实测；2026-11-30 复核输入稳定性）

| 组件 | 行数 | 直接 `useGameView()` 位置 | 从 ctx 读取 | 渲染实际用到的 ctx/view 字段 |
|---|---|---|---|---|
| `AwaitingPrompt.tsx` | 415 | :76 | `view, canOperate, perspectiveName, send` | `view.players`（名/存活）、`view.zones?.processing`、`view.cardMap`（仅处理区牌名，:107） |
| `CenterActionBar.tsx` | 406 | :61 | `canOperate` | 无 `view.*`；`play` 解构 40 个字段（:62-103） |
| `SeatArcLayout.tsx` | 144 | :69 | `view, perspectiveName, perspectiveIdx` | `view.pending.{target,totalMs,deadline}`（:23,100,102）、`view.players`（findIndex/alive，:27,94） |
| `HandArea.tsx` | 246 | :84 | `perspectiveName, canOperate` | 无 `view.*`；`play` 解构 11 个字段（:85-97） |
| `EventBanner.tsx` | 209 | :52 | `view` | `view.players[reveal.player].name`（:103） |
| `ActionOverlay.tsx` | 292 | :147 | `view` | `view.pending.target`（:169-170，经 `viewRef`）、`findSeatEl(view,…)`（:191-192，实际只用 `view.players` 名字） |
| `OverlaysLayer.tsx` | 116 | :40 | `view, perspectiveIdx` | `view.viewer`、`view.players[].identity`（:68-82）；`view.pending` 只在注释里提及，选将状态走 `charSelect` prop |
| `ZoneInfoBar.tsx`（`ZoneCornerCounts` 部分） | 162 | :101 | `view` | `view.zones?.deckCount`（:111）、`view.zones?.discardPileCount`（:119）、`Object.keys(view.cardMap).length`（fallback，:111）——**同文件的 `ZoneInfoBar`（:160）已是合规壳，不在范围内** |

### 输入的引用稳定性（消息形态限定）

引用是否重建由**消息形态**决定。浏览器与无头端走同一条路径
（`useMultiplayerRoom` → `HeadlessGameClient` → `applyServerMessage`，
见 `src/client/headless/viewMaintainer.ts`）：

| 消息形态 | 客户端动作 | 引用变化 |
|---|---|---|
| `event` 且带 `view`（atom 投影，绝大多数事件） | `cloneViewForMutation` → `viewReducer` 原地增量 | **全量重建**：`view`、`view.players` 数组、每个 player 对象、`hand` 数组 |
| `event` 只带 `notify` / `pending` / `deadline` | `{...view, pending}` 顶层浅拷贝 | 仅顶层 `view` 变；`view.players` 及其元素引用**保持** |

实测见 `tests/client/memo-content-keys.test.ts`「真实消息路径」用例（走真实 `applyServerMessage`）。

**结论：不得把「引用稳定」当作任何输入的前提**——在主流的 `event`+`view` 形态下引用必然变化，
comparator 必须在该形态下可命中，故一律比较**内容**。

### 内容级可比较输入（取代原「已具备的稳定输入」一节）

原节断言 `perspectiveHand` / `orderedPlayers` / `ctxValue`「引用稳定」——**经实测为假**：
它们只在「GameView 因非 view 原因重渲染」时稳定，对 WS 事件驱动的重渲染无效
（`useMemo` 的依赖 `view.players` 本身每事件重建）。三者改为内容级比较键：

| 输入 | 内容级比较键 | 实现（`src/client/utils/memo.ts`） |
|---|---|---|
| `perspectiveHand` | **card id 序列**（牌内容按 cardId 不可变） | `handIdsEqual` |
| `orderedPlayers` | **(index, name, alive, character) 元组序列** | `seatOrderEqual` |
| `view.players` | **name/alive 序列**（照抄 `zoneInfoBarPropsEqual` 的写法；下标即座次） | `playerNamesAliveEqual` |

`ctxValue` 的稳定性只对「壳随 ctx 重渲染」有意义，不作为 comparator 输入。

**其余不稳定输入（comparator 必须逐字段比较）：**

- `play` 是 `usePlayInteraction` 返回的对象字面量，每次渲染新建引用。
- `pending`（`view.pending`）也是投影产物；`view.players` 数组每条消息新建。
- 因此**不允许**在 comparator 里比较 `play`/`view`/`pending` 的整体引用，必须按渲染字段比较。

## 三、设计

### 3.1 结构

```tsx
// 导出壳:唯一允许调用 useGameView() 的地方,自身不 memo
export function Xxx(props: XxxProps) {
  const { view, canOperate, perspectiveName } = useGameView();
  return (
    <XxxImpl
      {...props}
      playerNames={/* 窄切片投影:只含渲染所需字段 */}
      pendingTarget={view.pending?.target ?? -1}
      canOperate={canOperate}
      perspectiveName={perspectiveName}
    />
  );
}

// 内部 impl:memo + 自定义 comparator,禁止 useGameView()
const XxxImpl = memo(function XxxImpl({ ... }: XxxImplProps) { /* 原实现,原样搬移 */ }, xxxPropsEqual);
```

### 3.2 规则

1. **壳层只做投影，不做渲染决策**。若投影需要遍历玩家/牌（O(n) 且 n≤8），可接受；
   禁止在壳层调用 `JSON.stringify(view)` 之类的高成本签名。
2. **comparator 的字段清单来源 = 实现体内实际渲染引用**。每个 impl 顶部用
   `// comparator 覆盖: a/b/c ...` 注释维护；新增渲染字段必须同步 comparator（review 检查点）。
3. **只比较内容级字段，不比较 handler 引用**。前提是 handler **引用恒定**：第 1 步已把
   `usePlayInteraction` 的 4 个跨模式 handler 改为 `useEventCallback`（**引用恒定 + 调用最新闭包**），
   现已把 `CenterActionBar` 收到的 12 个不稳定回调全部包裹（清单与行号见 §四 Wave 2 前置），
   因此 comparator **不需要**比较回调引用；仍按内容比较的只剩 5 个值字段
   （`altActions`/`playButtonState`/`activeDistribute`/`distSubmit`/`transformSubmit`）：
   - 比较 handler 引用 → handler 一旦不稳定（漏包 `useEventCallback`），comparator 恒 false → 零收益；
   - 不比较 handler → impl 继续持有旧闭包 → 用过期 `view`/手牌发请求 → **正确性缺陷**。
   **前提**：新增/改动 handler 时必须保持 `useEventCallback` 包装（见 `usePlayInteraction.ts` 与
   `src/client/hooks/useEventCallback.ts`）；comparator 命中时 impl 持有的 handler 仍会调用最新闭包。
4. **数组/对象**：比较**内容**而非引用。壳层投影出的对象每次渲染都是新引用，直接浅比较等于恒不等；
   必须逐字段比较，或用 §二 的内容级键（`handIdsEqual` / `seatOrderEqual` / `playerNamesAliveEqual`）。
   玩家列表只比较渲染实际用到的字段（`index`/`name`/`alive`/`identity`/`handCount` 等），
   **不要**比较整个 player 对象。
5. **`pending`**：比较渲染字段，不比较对象引用。完整清单见 §3.3 `AwaitingPrompt` 行及其下方
   「pending 读取面」表（原计划只列 6 个字段，严重缺漏）。
6. **impl 内禁止 `useGameView()`**（会击穿 memo）；壳层是唯一 ctx 消费者。
7. 不改 `GameViewCtxValue` 形状；不改 `GameView` 的编译编排（除非某个投影需要新字段，需单独提交并说明）。
8. **不要 memo 壳组件**（壳必须随 ctx 重渲染）；只 memo impl。
9. **comparator 必须在 `event`+`view` 消息下可命中**：该形态会重建全部引用（见 §二「消息形态限定」），
   故禁止以「引用相等」作为未变化的判据；一律用 §二 的内容级比较键
   （`handIdsEqual` / `seatOrderEqual` / `playerNamesAliveEqual`）。
10. **投影必须保留下标语义**：`view.players` 是**按座次紧凑排列**的数组
    （`projectPlayer` 按 `i` 投影，`players[i].index === i`）。`AwaitingPrompt` 的
    `const names = view.players; names[t]?.name` 与 `EventBanner` 的
    `view.players[reveal.player as number]?.name` 都是**下标访问**——投影若**过滤或重排**玩家数组，
    下标会指向错误玩家。投影只能整段透传（或保持同序同长的精简投影），
    不得过滤/排序，也不得改写成 `find(p => p.index === ...)`。
    （注意：`choosePlayerCandidates` 内部的 `view.players.filter(...)` 是**按 `p.index`** 取候选，
    与上述下标访问是两套语义，不可混用。）

### 3.3 逐组件实施要点

| 组件 | 壳投影 | comparator 额外字段 | 备注 |
|---|---|---|---|
| `CenterActionBar` | `play` + `canOperate` | `play` 解构字段逐项（:62-103 的 40 项）+ 已传 props | `play` 引用不稳定，逐字段是唯一正确做法 |
| `HandArea` | `play` + `perspectiveName` + `canOperate` | `play` 解构字段逐项（:85-97 的 11 项）+ `perspectiveHand` 的 card id 序列（`handIdsEqual`）+ 其余 props | `perspectiveHand` 引用不稳定（每事件重建），按内容比 |
| `EventBanner`（**已实现**） | `revealOwnerName`（按 `reveal.player` 取的名字，`reveal=null` 时不取） | React 默认浅比较（props 全为稳定引用/字面量） | 不传整个 `players`，只传被渲染的那一个名字；`view.players[reveal.player]` 是**下标访问**（规则 10），投影不得过滤/重排玩家数组。实测：`current`/`reveal` 来自事件队列 state、`onSkip` 来自 `useEventPlayback.skipAll`（`useCallback([])` 链）→ 引用恒定，故无需自定义 comparator |
| `ActionOverlay` | `pendingTarget` + `seatPlayers: { players }` 形状（供 `findSeatEl` 用） | `current` 引用 + `pendingTarget` + `players` 名字列表 | impl 内保留 ref 语义：`pendingRef`/`playersRef` 每次渲染赋值，effect 依赖仍只 `[current]`（与现状一致）；`findSeatEl` 第一参已收窄为 `Pick<GameView,'players'>`（结构类型，`findSeatCenter` / `VfxLayer` 调用点零改动） |
| `OverlaysLayer` | `viewer`、`perspectiveIdx`、`playerIdentities`（index→identity）、`charSelect` 引用 **+ `CharSelectWaitingOverlay` 所需字段（见下）** | props 浅比较 + 上述投影 | `CharSelectWaitingOverlay` 的 props 就是 `{ view, perspectiveIdx }`，内部读 `view.pending?.atom?.type`(:35)、`view.pending!.deadline`/`totalMs`(:36-37)、`view.players.filter(...)`(:38)、`view.players[perspectiveIdx]`(:44) → **要么把它也改成壳+impl 并单独投影，要么 `OverlaysLayer` 必须传完整 `view`（memo 失去意义）**。本计划取前者：`CharSelectWaitingOverlay` **纳入范围**（第 8 个组件；`ZoneCornerCounts` 为第 9 个），单独投影 `pendingAtomType`/`deadline`/`totalMs`/`players`（character/name/skills/identity） |
| `AwaitingPrompt` | `pending` 的**全量语义投影**（见下方「pending 读取面」表）、`players`（index/name/alive）、`cardMap` 子集、`zones.processing`、`canOperate`、`perspectiveName`、`send` | props 浅比较 + pending 语义字段（逐项，见下表）+ `players` 内容键 + `cardMap` 子集内容 + `processingCards` 内容 + `pendingRespondInfo`/`processingPicks`/`autoSkipPrefs` 内容 + `respondCandidateCount` | 该组件只在有 pending 时挂载（`GameView.tsx:800` 条件内）；无 pending 时不产生成本 |
| `SeatArcLayout` | `players`（name/alive）、`pendingTarget`、`pendingTotalMs`、`pendingDeadline`、`perspectiveName`、`perspectiveIdx` | props 浅比较 + `orderedPlayers` 的 (index, name, alive, character) 元组序列（`seatOrderEqual`）+ 上述投影 | `orderedPlayers` 引用不稳定（每事件重建），按内容比；**必须包含 `totalMs`/`deadline`**：倒计时环读它们（:100-102）；只比较 target 会让倒计时冻结 |
| `CharSelectWaitingOverlay`（新增） | `pendingAtomType`、`deadline`、`totalMs`、`players`（character/name/skills/identity） | props 浅比较 + 上述投影 | 从 `OverlaysLayer` 中拆出并单独 memo；`view.players[perspectiveIdx]` 是**下标访问**（规则 10） |
| `ZoneCornerCounts`（新增 · **已实现**） | `deckCount`、`discardPileCount`（**两个标量**） | React 默认浅比较（props 全 primitive，无需自定义 comparator） | 读 `view.zones?.deckCount`（:111）/ `view.zones?.discardPileCount`（:119）；`cardMap` 只在 `zones` 缺失时作 fallback → 壳层用 `view.zones?.deckCount ?? Object.keys(view.cardMap).length` 直接算成 `deckCount`（`??` 惰性求值，**不**单独传 `cardMapSize`——那会让每条 WS 事件都跑一次 `Object.keys`）。impl 不碰 context、无 pending/handler 依赖 |

#### `AwaitingPrompt` 的 pending 读取面（规则 5 的完整清单）

| 位置 | 读取 | comparator / 投影要求 |
|---|---|---|
| `:99` | `pending.atom.type` | 必须比较（`请求回应` 决定是否走无懈提示） |
| `:99` | `pending.atom.requestType` | 必须比较 |
| `:99` | `pending.atom.cancelTarget` | 必须比较（无懈提示的目标座次） |
| `:103` | `view.players.find(p => p.index === cancelTarget)?.name` | 投影需含 `index` + `name`（**按 `p.index` 查找**，非下标） |
| `:105` | `view.zones?.processing` | 投影需含处理区 cardId 序列 |
| `:107` | `view.cardMap[id]` → 锦囊名 | 投影需含 `cardMap` 子集（仅处理区牌） |
| `:118` | `pending.prompt.title` | 必须比较 |
| `:120-121` | `pending.prompt.description` | 必须比较 |
| `:151` | `pickTargetCardEntries(pending.prompt)` → `prompt.equipment[]`（slot/cardId/cardName）、`prompt.judge[]`（cardId/cardName）、`prompt.handCount` | 三者都必须比较（盲选位置数量变化会错位） |
| `:214` | `prompt.type === 'pickProcessingCard'` + `p.cards[]`（cardId/cardName/suit/rank） | 必须比较 |
| `:243-245` | `prompt.confirmLabel` / `cancelLabel` / `confirmDisabled` | 必须比较 |
| `:265-311` | `prompt.type === 'chooseOption'` → `p.options[]`（value/label）+ `p.characterCards[opt.value]`（faction/skills） | 必须比较；**`characterCards` 缺失会让武将牌技能区空白** |
| `:313` | `prompt.type === 'chooseSuit'` | 必须比较（分支语义） |
| `:336` | `choosePlayerCandidates(view, p)` → `prompt.candidates` 或 `view.players.filter(p => p.alive && (!filter || filter(view, p.index)))` | 投影需含 `players[].alive` + `players[].index`；`prompt.candidates` 必须**完整**传递（`filter` 是本地函数，序列化后丢失） |
| `:337-338` | `p.max` / `p.min` | 必须比较（单选/多选与累积下限） |
| `:336` | `const names = view.players; names[t]?.name` | **下标访问**（规则 10）——投影不得过滤/重排玩家数组 |

## 四、分波执行

> 每波结束：`pnpm typecheck` + `pnpm lint` + 相关 jsdom 测试 + 手动 dev 走查（见 §5）。
> 每个组件一个 commit；comparator 出问题时单文件 revert。

### Wave 0：基线与前置

> 度量方法必须是 **impl 内部计数器**。`<DevProfiler>` 计数的是**壳**（壳随 ctx 变化必然重渲染），
> 实测同一场景 `implRenders = 1` 而 `profilerCalls = 11` → Profiler 计数不能作为 impl 渲染次数。

- [ ] 在 9 个组件的 **impl 内部**埋 render 计数器（如 `globalThis.__implRenderCounts?.[id]++`，
      dev only），采集**改造前**基线；计数器在改造完成后删除
- [ ] 本地 `pnpm dev` + 调试房（或录像回放）播放 ≥100 条事件，记录每个组件的 **impl render 次数**
- [ ] 若某组件在「无关事件」上的 impl render 占比 <5%，在计划中记录并跳过（无收益，不值得 comparator 风险）
- [ ] 确认 `play` 解构字段清单与 §3.3 一致（`sed -n '62,103p' CenterActionBar.tsx`、`sed -n '85,97p' HandArea.tsx`）

### Wave 1：纯展示组件（风险最低）

- [ ] 前置：`findSeatEl` 第一参收窄为 `Pick<GameView, 'players'>`（结构类型；`findSeatCenter`/VfxLayer 调用点无需改）——**已实现**（`gameViewHelpers.ts:894`，契约测试 `tests/client/find-seat-el.test.ts`）
- [x] `EventBanner`：壳投影 `revealOwnerName` + `memo` impl（默认浅比较，见 §3.3）。实测（同一 11 事件序列）：
      改造前 impl 渲染 **12** 次（10 条无关事件全渲染），改造后 **2** 次（10 条全部拦截，真变化仍渲染 1 次）。
      守门测试 `tests/client/event-banner.test.tsx`（8 例：展示者名下标投影、越界退化、改名不陈旧、
      无 card 不渲染、判定翻牌横幅、积压角标显示/隐藏）
- [x] `ActionOverlay`：壳**持有 `viewRef`**（渲染期写入最新 view），impl props = `{ current, viewRef }`（全稳定引用，
      默认浅比较）。比原计划的「投影 `pendingTarget`/`players`」更安全：view 只在 **effect** 里用
      （群锦囊目标 + 座位 DOM 查询），投影成 props 会在 memo 跳过时喂给 effect 旧闭包；ref 由壳每次渲染更新，
      effect 读到的永远是当次最新 view。实测（挂载 + 10 条无关事件 + 1 条真事件）：改造前 **13** 次渲染
      （10 条无关全渲染），改造后 **3** 次（10/10 拦截；真事件仍 1+1=2 次，与改造前一致）。
      守门测试 `tests/client/action-overlay.test.tsx`（6 例，含「改名后 effect 不得读陈旧 view」）
- [x] `OverlaysLayer`：壳投影 4 个标量（`viewerIdentity`/`selectTargetIsLord`/`perspectiveIdentity`/`perspectiveIdx`）
      + memo impl（自定义 comparator，🈶`charSelect` **不能**引用透传——`useCharSelect` 每渲染都新建该对象 →
      按 `target`/`pending`/`candidates` 字段比较）。前置：`GameView` 用 `useEventCallback` 稳定 `onAction`
      （`PlayingStage` 的 `handleAction`、`SpectatingStage` 的内联 `() => {}` 每次渲染新建），`send` 也随之引用恒定。
      实测（经真实 `GameViewComponent` 链，每次传内联 `onAction`）：改造前 **14** 次渲染（10 条无关全渲染），
      改造后 **3** 次（10/10 拦截）。守门测试 `tests/client/overlays-layer.test.tsx`（7 例）
- [x] `CharSelectWaitingOverlay`：从 `OverlaysLayer` 的 props 中拆出为**独立 context 消费壳** + memo impl。
      投影（最终实测口径）：`selectDeadline`/`selectTotalMs`/`selectingNames`/`selectedChar`/`charSkills`
      （`pendingAtomType` 只在壳内用于派生 deadline/totalMs，impl 不需要，故不投影）。props 从
      `{view, perspectiveIdx, overlaySlot}` 收窄为 `{overlaySlot}`（`OverlaysLayer` 调用点已同步）。
      实测（挂载 + 10 条无关事件 + 1 条真变化）：壳渲染 **12** 次（= 改造前组件渲染次数），impl **2** 次
      （10/10 拦截）。守门测试 `tests/client/char-select-waiting-overlay.test.tsx`（6 例）
- [x] `ZoneCornerCounts`：`ZoneInfoBar.tsx:98-145` → 壳投影**两个**标量 + `memo` impl（默认浅比较，见 §3.3）；
      同文件的 `ZoneInfoBar` 不动。实测（同一 11 事件序列）：改造前 impl 渲染 **12** 次（10 条无关事件全渲染），
      改造后 **2** 次（10 条无关事件全部被 memo 拦截，仅真计数变化渲染 1 次）。守门测试
      `tests/client/zone-corner-counts.test.tsx`（5 例：两个计数、zones 缺失回退、`0` 不回退、无关字段变更后不陈旧、动画锚点属性）
- [ ] 跑 `tests/integration/gameview-skill-button.test.tsx` + 手动走查：事件横幅/箭头/选将遮罩

### Wave 2：交互组件

- [x] **前置（正确性硬前置）· 已完成**：`CenterActionBar` / `HandArea` 收到的**回调**必须**引用恒定**——
      否则 memo impl 持有旧闭包 → 用过期 `view`/手牌发请求 → **正确性缺陷**（§3.2 规则 3）。
      实测：`CenterActionBar` 的 40 个 `play` 字段中 **17 个每事件换引用**，分两类：
      - **12 个回调 → 已全部 `useEventCallback` 包裹**（第 1 步 4 个 + 本轮 8 个补齐；行号为包裹点）：
        `handlePlayCard`（`usePlayInteraction.ts:736`，deps `view`/`perspectiveHand`）、
        `handleRespond`（`respond.ts:198`，deps `view`/`candidateCards`/`pendingRespondInfo`/
        `respondTargets`/`respondTargetFilter`/`pendingTargetIdx`/`discardRespond`）、
        `handlePlayRespond`（`respond.ts:210`，链式依赖 `handleRespond`）、
        `handleConfirmDiscard`（`discard.ts:85`）、`handleDiscardSelectAll`（`discard.ts:111`）、
        `handleDiscardInvert`（`discard.ts:122`）、`handleTransformSelectAll`（`transform.ts:195`）、
        `handleTransformInvert`（`transform.ts:207`）、`handleTransformPlay`（`transform.ts:390`）、
        `handleDistSelectAll`（`distribute.ts:223`）、`handleDistInvert`（`distribute.ts:231`）、
        `handleDistSubmit`（`distribute.ts:283`）。
      - **5 个值 → comparator 按内容比较**：`altActions`（deps 含 `view`）、`playButtonState`
        （deps 含 `view`/`perspectiveHand`）、`activeDistribute`（memo deps 含 `perspectiveHand`/
        `perspectiveEquipment`）、`distSubmit`（`{ canSubmit, label }`）、`transformSubmit`
        （`{ needsTarget, canSubmit }`）。
        ⚠️ 后两者是**值对象不是回调**（`distribute.ts:322` / `transform.ts:392` 的 `useMemo` 返回对象），
        不能 `useEventCallback`；早先文档误记为「回调」已改正。
      引用**已恒定**的：`playRules`（deps 仅 `selectedUseAction`/`selectedTargetFilter`）、
      `handleEndTurn`/`handleDistClear`/`cancelSelection`/`clearDiscard`/`setDistributeMode`
      及全部 state / primitive 字段。
      未消费但同样不恒定的返回项（无 memo impl 消费，本轮不动）：`handleDistToggle`/
      `handleDistAllocate`——若将来被 memo impl 消费，按同一手法包裹。
- [ ] **前置（字段级）**：`play` 整体**无法**按引用 memo 化（`perspectiveHand` 是渲染输入且每事件重建）
      → comparator 必须逐字段比内容；某字段若既不稳定又无法内容比较，**在本波内解决**，
      不得留作后续独立改动。
- [x] `CenterActionBar`：`play` 字段逐项 comparator（40 项，:62-103）。实测（经真实
      `GameViewComponent` 链）：改造前 **14** 次渲染 → 改造后 **3** 次，10 条无关事件 **10/10** 拦截，
      真变化仍渲染。守门测试 `tests/client/center-action-bar.test.tsx`（16 例）。
- [x] `HandArea`：同上 + `perspectiveHand`（11 项，:85-97）。**额外前置**：4 个回调的
      `useCallback` 依赖含 `view`/`orderedHand`（每事件换引用）→ 先用 `useEventCallback` 稳定
      （`canPlayHandCard`/`isRespondableCard`/`handDisabledReason` 在 `GameView`，
      `handleDrop` 在 `useHandReorder`），否则 comparator 恒失配。
      实测：改造前 **13** 次渲染 → 改造后 **2** 次，10 条无关事件 **10/10** 拦截。
      守门测试 `tests/client/hand-area.test.tsx`（10 例）。
- [x] 值对象比较键收敛到 `src/client/utils/memo.ts`（`transformModeEqual`/`activeDistributeEqual`/
      `distAllocationsEqual`/`playButtonStateEqual`/`transformSubmitEqual`/`altActionsEqual`/
      `playRulesEqual`），两个组件共用，避免同一比较口径写两份。
- [x] `AwaitingPrompt`：pending 语义字段 comparator（重点检查：过河拆桥盲选、五谷选牌、
      无懈提示、观星外部候选区、反间花色按钮）。**pending 按引用比**：引擎侧 pending 只被整体
      替换、从不原地改（`utils/viewMaintenance.ts`）→ 引用不变即内容不变；引用变化必然重渲染。
      壳按当前 view 算好 `wuxieHint`/`chooseCandidates`/`playerNames` 后投影（impl 不读 view）。
      实测：改造前 **14** 次渲染 → 改造后 **4** 次，10 条无关事件 **10/10** 拦截。
      守门测试 `tests/client/awaiting-prompt.test.tsx`（22 例）。
- [ ] 跑 `tests/client/usePlayInteraction.test.ts`、`tests/integration/gameview-skill-button.test.tsx`、
      `tests/client/useReplay.test.tsx`（如涉及）

### Wave 3：`SeatArcLayout`

- [x] 壳投影 + impl memo；comparator 含 `pending.target`/`totalMs`/`deadline` 与玩家 name/alive
- [x] 重点走查：倒计时环（出牌/回应/弃牌）、群锦囊广播高亮（`pending.target < 0` 分支）、
      选中目标高亮、旁观视角
- [x] 实测：改造前 **14** 次渲染 → 改造后 **3** 次，10 条无关事件 **10/10** 拦截。
      守门测试 `tests/client/seat-arc-layout.test.tsx`（12 例）。
      两处关键设计：
      1. **`bottomSlot` 由壳渲染**（不进 comparator）——它是内联 JSX，每渲染新引用，
         进 comparator 会恒失配；操作坞仍是 `seatArcContainer` 的最后一个子节点，DOM 不变。
      2. **`isTargetable`/`seatTargetInfo` 的逐座次结果由壳投影**（比内容）——它们的
         `useCallback` 依赖含 `view`，每条事件换引用；若改成稳定引用再比引用，
         「某座次变得不可选」这类变化会被漏掉（座位高亮/距离角标陈旧）。
- [ ] 与 Wave 0 基线对比 render 次数

### Wave 4：收尾

- [x] 验收命令（**排除注释行与定义行**；基准是**真实调用点数**，不是「每文件 1 处」）：

      ```bash
      grep -rn "useGameView()" src/client --include='*.tsx' \
        | grep -vE "^[^:]+:[0-9]+: *//" \
        | grep -v "export function useGameView" \
        | wc -l
      ```

      期望 **15** 处：现状 14 处 + `CharSelectWaitingOverlay` 新增壳 1 处。
      `ZoneInfoBar.tsx` 天然有 **2** 处（`ZoneCornerCounts` + `ZoneInfoBar` 两个壳）——
      「每个文件恰好 1 处」不成立（另 2 处注释在 `GameView.tsx:7`/`:678`、1 处定义在 `GameViewCtx.tsx:58`，
      裸 grep 会数成 17）。
      注：排除注释的正则必须是 `: *//`（**零个或多个**空格）——`GameView.tsx:7` 的注释在**行首**
      无缩进，用 `: +//`（至少一个空格）会漏掉它并把计数算成 15。
- [x] 人工核对：每处调用都在**导出壳**内，`*Impl` 函数体内 **0 处**（grep 无法判定，需逐处看）
      ——脚本逐处定位最近的外层函数名：15 处全部为导出壳（`ActionOverlay`/`AwaitingPrompt`/
      `CenterActionBar`/`CharSelectWaitingOverlay`/`EventBanner`/`HandArea`/`OverlaysLayer`/
      `SeatArcLayout`/`ZoneCornerCounts` + 改造前已合规的 `EquipColumn`/`GameHeader`/
      `InfoDock`/`PlayPhasePrompt`/`PlayerCardLarge`/`ZoneInfoBar`），`*Impl` 内 0 处。
- [x] 更新 `GameViewCtx.tsx` 的注释：消费者清单补上本次 9 个组件
- [x] 移除 Wave 0 埋的临时计数器与仅用于本次测量的 `<DevProfiler>` id（保留原有三个）
      ——全部临时计数器/探针文件已删（`__probe_*.test.tsx` 0 残留，源码内 `TEMP-MEASURE` 0 残留）；
      `<DevProfiler>` 仍是原有三个 id：`GameHeader` / `SeatArcLayout` / `PlayerCardLarge`。
- [x] 记录最终 **impl render 次数**到本文件「实测」表（或新基线文件）——见下方「最终实测」小节。

### 最终实测（2026-12-01，impl 内计数器）

序列 = 挂载 + 10 条**内容相同**的新 view（每条 WS 消息都会重建 view/players/hand 引用）
+ 1 条真变化；计数器置于 **impl 内部**（`<DevProfiler>` 计的是壳，不可用）。

| 组件 | 改造前 impl render | 改造后 impl render | 无关事件拦截 |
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

降幅 ≈ **80%**；真变化那一轮全部仍渲染（无「跳过但陈旧」）。计数器与探针文件已随每步删除。

## 五、验收标准

| 项 | 目标 |
|---|---|
| 结构 | 9 个组件全部为「壳 + memo impl」；impl 内 0 处 `useGameView()` |
| 行为 | 现有客户端/集成测试全绿；手动走查清单全部通过（见下） |
| 性能 | 指标 = **impl render 次数**（**不是** `<DevProfiler>` 计数：壳重渲染就会触发 Profiler 回调，实测 `implRenders = 1 / profilerCalls = 11`）。基线由 Wave 0 的 impl 内计数器采集；无相关字段变化的事件下，9 个组件的 impl render 次数应显著下降。**降幅目标待基线实测后设定**——此前预设的「≥50%」建立在错误的度量方式上，先记实测数字再定阈值 |
| 代码 | `pnpm typecheck` / `pnpm lint` 0 错误 0 警告；不新增 eslint-disable |
| 范围 | 不改 `GameViewCtxValue`、不改渲染 JSX 结构（diff 中只应出现组件签名/壳/impl 边界与 comparator） |

验收命令：

```bash
pnpm typecheck && pnpm lint
pnpm exec vitest run --maxWorkers=4 tests/client tests/integration tests/unit --no-passWithNoTests
# 真实 ctx 消费点数（排除注释行与定义行）：期望 15（现状 14 + CharSelectWaitingOverlay 新壳）
grep -rn "useGameView()" src/client --include='*.tsx' \
  | grep -vE "^[^:]+:[0-9]+: *//" \
  | grep -v "export function useGameView" \
  | wc -l
```

手动走查清单（dev 环境，逐项确认无闪烁/陈旧显示）：

1. 出牌阶段：选牌、选目标、取消选择、结束回合、弃牌阶段自动预览。
2. 回应窗口：出闪/出杀/无懈可击、一键不回应、倒计时环。
3. 技能交互：制衡 distribute、观星 arrange、反间四花色、过河拆桥盲选、五谷选牌。
4. 事件流：连续摸牌/伤害/装备/判定事件（横幅与箭头队列）、群锦囊广播高亮。
5. 旁观/回放：旁观视角手牌计数、回放倍速与步进、暂停/继续。

## 六、风险与回滚

| 风险 | 规避 |
|---|---|
| comparator 漏字段 → UI 陈旧（最高风险） | 字段清单从实现体反推 + 文件内注释 + 手动走查清单；每组件单独提交 |
| `pending`/`play` 引用比较导致 memo 永不命中 | 一律逐字段；用 **impl render 计数器**验证命中率（Profiler 计数的是壳，不能用），无下降就视为未完成 |
| `send`/handler 引用不稳定 | **最高优先级前置条件**（Wave 2 依赖它，**不是**可延后的独立改动）。第 1 步已用 `useEventCallback`（`src/client/hooks/useEventCallback.ts`）把 `usePlayInteraction` 的 4 个跨模式 handler 变成「引用恒定 + 调用最新闭包」，第 1 步的 4 个之外，Wave 2 前置已把其余 **8 个**不稳定回调补齐（共 12 个回调，行号见 §四 Wave 2 前置），
剩余 5 个不稳定字段是值对象（`altActions`/`playButtonState`/`activeDistribute`/`distSubmit`/`transformSubmit`），
按内容比较即可。前置不满足时的两种后果：① comparator 比较 handler 引用 → 恒 false → **零收益**；② 按 §3.2 规则 3 不比较引用 → impl 持有旧闭包 → 用过期 `view`/手牌发请求 → **陈旧 handler（正确性缺陷）**。新增/改动 handler 必须保持 `useEventCallback` 包装（review 检查点） |
| 壳层投影成本过高 | 投影只遍历 ≤8 名玩家/≤若干张处理区牌；禁止 `JSON.stringify` |
| 选将/身份遮罩状态错乱 | `OverlaysLayer` 的 `charSelect` 直接透传引用，不深比较；走查选将流程 |
| 回滚 | 每组件独立 commit；`git revert <component-commit>` |

## 七、附：本次不动的组件

`GameHeader`、`ZoneInfoBar`、`PlayPhasePrompt`、`EquipColumn`、`PlayerCardLarge`
已是合规模式（壳 + 自定义 comparator impl），不在本次范围；仅在 Wave 4 的注释清单里列出。

> 注意区分同文件内的两个组件：`ZoneInfoBar`（`ZoneInfoBar.tsx:160`）**不动**，
> 而 `ZoneCornerCounts`（`ZoneInfoBar.tsx:100`，另一个导出、同样未 memo）**纳入本次范围**
> ——它是左下角牌堆/弃牌堆计数，直接读 ctx，改造收益明确且实现最简（见 §3.3）。

`InfoDock` 本轮**也不动**，但理由与上列不同：它只有壳的形状，`InfoDockImpl`（`InfoDock.tsx:411`）
是 `memo(({...}) => ...)`，**无自定义 comparator** 且 props 直传 `view` → memo 永不命中。
要让它真正命中需单独改造（补 comparator + 投影），不在本计划范围内。

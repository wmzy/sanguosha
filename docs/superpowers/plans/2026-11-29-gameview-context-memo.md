# GameView Context Consumer Memo Refactor Plan

**Goal:** 把 7 个直接 `useGameView()` 且未 memo 的组件改成项目既定的「context 消费壳 + 内部 memo impl」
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

现有合规范例：`InfoDock.tsx:411,520-521`、`PlayerCardLarge.tsx:327-332`。

## 二、现状（2026-11-29 实测）

| 组件 | 行数 | 直接 `useGameView()` 位置 | 从 ctx 读取 | 渲染实际用到的 ctx/view 字段 |
|---|---|---|---|---|
| `AwaitingPrompt.tsx` | 415 | :76 | `view, canOperate, perspectiveName, send` | `view.players`（名/存活）、`view.zones?.processing`、`view.cardMap`（仅处理区牌名，:107） |
| `CenterActionBar.tsx` | 406 | :61 | `canOperate` | 无 `view.*`；`play` 解构 23 个字段（:80-103） |
| `SeatArcLayout.tsx` | 144 | :69 | `view, perspectiveName, perspectiveIdx` | `view.pending.{target,totalMs,deadline}`（:23,100,102）、`view.players`（findIndex/alive，:27,94） |
| `HandArea.tsx` | 246 | :84 | `perspectiveName, canOperate` | 无 `view.*`；`play` 解构 11 个字段（:82-96） |
| `EventBanner.tsx` | 209 | :52 | `view` | `view.players[reveal.player].name`（:103） |
| `ActionOverlay.tsx` | 292 | :147 | `view` | `view.pending.target`（:169-170，经 `viewRef`）、`findSeatEl(view,…)`（:191-192，实际只用 `view.players` 名字） |
| `OverlaysLayer.tsx` | 116 | :40 | `view, perspectiveIdx` | `view.viewer`、`view.players[].identity`（:68-82）；`view.pending` 只在注释里提及，选将状态走 `charSelect` prop |

已具备的稳定输入（壳可以直接转发）：

- `perspectiveHand` 已是 `useMemo`（`GameView.tsx:226`），引用稳定。
- `orderedPlayers` 来自 `useSeatOrder`，内部 `useMemo`（`useSeatOrder.ts:18`）。
- `ctxValue` 由 `GameView.tsx:682` 的 `useMemo` 构造。

**不稳定输入（comparator 必须逐字段比较）：**

- `play` 是 `usePlayInteraction` 返回的对象字面量（`usePlayInteraction.ts:1052`），每次渲染新建引用。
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
3. **数组/对象**：优先转发壳层投影出的**新对象**并浅比较（投影本身是纯函数、字段少）；
   玩家列表比较 `length` + 每项参与渲染的字段（`name/alive/identity/handCount` 等）。
4. **`pending`**：比较渲染字段（`target`、`atom.requestType`、`prompt.type`、`prompt.title`、
   `deadline`、`totalMs`），不比较对象引用。
5. **impl 内禁止 `useGameView()`**（会击穿 memo）；壳层是唯一 ctx 消费者。
6. 不改 `GameViewCtxValue` 形状；不改 `GameView` 的编译编排（除非某个投影需要新字段，需单独提交并说明）。
7. **不要 memo 壳组件**（壳必须随 ctx 重渲染）；只 memo impl。

### 3.3 逐组件实施要点

| 组件 | 壳投影 | comparator 额外字段 | 备注 |
|---|---|---|---|
| `CenterActionBar` | `play` + `canOperate` | `play` 解构字段逐项（:80-103 的 23 项）+ 已传 props | `play` 引用不稳定，逐字段是唯一正确做法 |
| `HandArea` | `play` + `perspectiveName` + `canOperate` | `play` 解构字段逐项（:82-96 的 11 项）+ `perspectiveHand` 引用 + 其余 props | `perspectiveHand` 已稳定 |
| `EventBanner` | `revealOwnerName`（按 `reveal.player` 取的名字，`reveal=null` 时不取） | props 浅比较 + `revealOwnerName` | 不传整个 `players`，只传被渲染的那一个名字 |
| `ActionOverlay` | `pendingTarget` + `seatPlayers: { players }` 形状（供 `findSeatEl` 用） | `current` 引用 + `pendingTarget` + `players` 名字列表 | impl 内保留 ref 语义：`pendingRef`/`playersRef` 每次渲染赋值，effect 依赖仍只 `[current]`（与现状一致）；`findSeatEl` 第一参收窄为 `Pick<GameView,'players'>`（结构类型，`findSeatCenter` 调用点零改动） |
| `OverlaysLayer` | `viewer`、`perspectiveIdx`、`playerIdentities`（index→identity）、`charSelect` 引用 | props 浅比较 + 上述投影 | `view.pending` 不参与渲染，无需投影 |
| `AwaitingPrompt` | `players`（name/alive）、`processingCards`（处理区牌名，用于无懈提示）、`pending` 引用 + 语义字段、`canOperate`、`perspectiveName`、`send` | props 浅比较 + pending 语义字段 + `players` 投影 + `processingCards` 投影 + `pendingRespondInfo`/`processingPicks`/`autoSkipPrefs`/`onToggleAutoSkip` 引用 + `respondCandidateCount` | 该组件只在有 pending 时挂载（`GameView.tsx:800` 条件内）；无 pending 时不产生成本 |
| `SeatArcLayout` | `players`（name/alive）、`pendingTarget`、`pendingTotalMs`、`pendingDeadline`、`perspectiveName`、`perspectiveIdx` | props 浅比较（`orderedPlayers` 引用已稳定）+ 上述投影 | **必须包含 `totalMs`/`deadline`**：倒计时环读它们（:100-102）；只比较 target 会让倒计时冻结 |

## 四、分波执行

> 每波结束：`pnpm typecheck` + `pnpm lint` + 相关 jsdom 测试 + 手动 dev 走查（见 §5）。
> 每个组件一个 commit；comparator 出问题时单文件 revert。

### Wave 0：基线与前置

- [ ] 在 `GameView.tsx` 给 7 个组件补 `<DevProfiler id="…">`（现有：GameHeader/SeatArcLayout/
      PlayerCardLarge；`DevProfiler` 仅 dev 生效，生产零开销）
- [ ] 本地 `pnpm dev` + 调试房（或录像回放）播放 ≥100 条事件，记录每个 id 的 render 次数/平均耗时
- [ ] 若某组件在「无关事件」上的 render 占比 <5%，在计划中记录并跳过（无收益，不值得 comparator 风险）
- [ ] 确认 `play` 解构字段清单与 §3.3 一致（`sed -n '80,103p' CenterActionBar.tsx`、`sed -n '82,96p' HandArea.tsx`）

### Wave 1：纯展示组件（风险最低）

- [ ] 前置：`findSeatEl` 第一参收窄为 `Pick<GameView, 'players'>`（结构类型；`findSeatCenter`/VfxLayer 调用点无需改）
- [ ] `EventBanner`：壳 + impl，comparator 见 §3.3
- [ ] `ActionOverlay`：壳投影 `pendingTarget`/`players`，impl 内 ref 语义保持 effect 只依赖 `current`
- [ ] `OverlaysLayer`：同上（`charSelect` 引用透传，不深比较）
- [ ] 跑 `tests/integration/gameview-skill-button.test.tsx` + 手动走查：事件横幅/箭头/选将遮罩

### Wave 2：交互组件

- [ ] `CenterActionBar`：`play` 字段逐项 comparator
- [ ] `HandArea`：同上 + `perspectiveHand`
- [ ] `AwaitingPrompt`：pending 语义字段 comparator（重点检查：过河拆桥盲选、五谷选牌、
      无懈提示、观星外部候选区、反间花色按钮）
- [ ] 跑 `tests/client/usePlayInteraction.test.ts`、`tests/integration/gameview-skill-button.test.tsx`、
      `tests/client/useReplay.test.tsx`（如涉及）

### Wave 3：`SeatArcLayout`

- [ ] 壳投影 + impl memo；comparator 含 `pending.target`/`totalMs`/`deadline` 与玩家 name/alive
- [ ] 重点走查：倒计时环（出牌/回应/弃牌）、群锦囊广播高亮（`pending.target < 0` 分支）、
      选中目标高亮、旁观视角
- [ ] 与 Wave 0 基线对比 render 次数

### Wave 4：收尾

- [ ] `grep -rn "useGameView()" src/client/components` 确认：每个文件恰好 1 处且在导出壳内
- [ ] 更新 `GameViewCtx.tsx` 的注释：消费者清单补上本次 7 个组件
- [ ] 删除临时 `<DevProfiler>` 里仅用于本次测量的 id（保留原有三个）
- [ ] 记录最终 Profiler 数字到本文件「实测」表（或新基线文件）

## 五、验收标准

| 项 | 目标 |
|---|---|
| 结构 | 7 个组件全部为「壳 + memo impl」；impl 内 0 处 `useGameView()` |
| 行为 | 现有客户端/集成测试全绿；手动走查清单全部通过（见下） |
| 性能 | 基线对比：无相关字段变化的事件下，7 个组件 render 次数显著下降（记录实际数字；目标：SeatArcLayout/OverlaysLayer ≥50% 降幅） |
| 代码 | `pnpm typecheck` / `pnpm lint` 0 错误 0 警告；不新增 eslint-disable |
| 范围 | 不改 `GameViewCtxValue`、不改渲染 JSX 结构（diff 中只应出现组件签名/壳/impl 边界与 comparator） |

验收命令：

```bash
pnpm typecheck && pnpm lint
pnpm exec vitest run --maxWorkers=4 tests/client tests/integration tests/unit --no-passWithNoTests
grep -rn "useGameView()" src/client --include='*.tsx' | wc -l   # 与壳数量一致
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
| `pending`/`play` 引用比较导致 memo 永不命中 | 一律逐字段；Profiler 验证命中率，无下降就视为未完成 |
| `send`/handler 引用不稳定 | 只影响命中率不影响正确性；若命中率为 0，另起「usePlayInteraction 返回对象 memo 化」的独立改动 |
| 壳层投影成本过高 | 投影只遍历 ≤8 名玩家/≤若干张处理区牌；禁止 `JSON.stringify` |
| 选将/身份遮罩状态错乱 | `OverlaysLayer` 的 `charSelect` 直接透传引用，不深比较；走查选将流程 |
| 回滚 | 每组件独立 commit；`git revert <component-commit>` |

## 七、附：本次不动的组件

`GameHeader`、`ZoneInfoBar`、`PlayPhasePrompt`、`EquipColumn`、`PlayerCardLarge`、`InfoDock`
已是合规模式（壳 + comparator impl），不在本次范围；仅在 Wave 4 的注释清单里列出。

// src/engine/view/reducer.ts
// 视图 reducer(ENGINE-DESIGN §8.2.3):按 ViewEvent 增量更新 GameView。
//
// 收到 ViewEvent 后,按 event.atomType ?? event.type 查找 AtomDefinition,
// 调用其 applyView 增量更新 GameView。effect 的播放由客户端 useEventPlayback + EventBanner
// 处理,不在此处(本 reducer 只负责 view 状态更新,纯数据变换)。
//
// pending 的清除由 session 下发的权威 pending 快照驱动,不在本 reducer 内推断。
// 与后端 apply 对称:apply 改 GameState,applyView 改 GameView。
// 服务端(调试会话影子视图)与客户端(无头/回放/浏览器)共用本实现。
//
// 不可变更新(COW):applyView 实现仍以原地突变书写(64 个 atom 的既有约定),
// 但 produce(draft) 把突变收束为「只复制被写的路径」——未触碰的 player/帧/cardMap
// 保持原引用。这样 prev/next 不共享可变状态(取代手写 cloneViewForMutation 的全量拷贝),
// 且 React memo 对未变化切片可继续用引用比较。
import { produce, setAutoFreeze } from 'immer';
import { getAtomDef } from '../core/atom';
import type { GameView, PlayerNameResolver, ViewEvent } from '../types';

// 必须关闭 immer 自动冻结:buildView 的 cardMap 与权威 state.cardMap 共享引用
// (create.ts 刻意保持引用,让开局前视图已含全部标准牌);冻结视图会连带冻结
// state.cardMap,后续 初始化洗牌 的 delete/写入直接抛 TypeError。
// 视图层自身不得绕过 reducer 突变(applyServerMessage/replay/session 影子均在浅拷贝上写
// deadline/pending;业务组件只读)。
setAutoFreeze(false);

/**
 * 按 ViewEvent 增量更新 GameView。
 *
 * - 查找 AtomDefinition:优先 event.atomType(转换语义),fallback event.type
 * - 调用 applyView(view, event) 增量更新
 * - 调用 toViewLog(event) 生成日志条目并 push 到 view.log(time 来自 envelope timestamp)
 * - 未实现 applyView 的 atom:view 不变(调用方可选择 fallback 全量 buildView)
 *
 * 返回新的 GameView(结构共享);未实现 applyView 的 atom 直接返回原 view。
 */
export function viewReducer(view: GameView, event: ViewEvent, time = 0): GameView {
  const type = event.atomType ?? event.type;
  const def = getAtomDef(type);
  const hasApply = typeof def.applyView === 'function';
  const hasLog = typeof def.toViewLog === 'function';
  if (!hasApply && !hasLog) return view;
  return produce(view, (draft) => {
    def.applyView?.(draft, event);
    if (!hasLog) return;
    // 注入玩家名解析器:把座次号映射为角色名,供日志展示如「对 张角 造成了 1 点伤害」。
    const resolveName: PlayerNameResolver = (idx) => {
      if (idx < 0) return undefined;
      const p = draft.players.find((q) => q.index === idx);
      return p?.name;
    };
    const logEntry = def.toViewLog?.(event, view.viewer, resolveName);
    if (logEntry) {
      draft.log.push({ time, player: logEntry.player, text: logEntry.text });
    }
  });
}

// src/client/utils/viewMaintenance.ts
// 实时连接(headless/viewMaintainer)与录像回放(replay/replayEngine)共用的
// GameView 维护原语:pendingResolved 清除判定 / deadline 同步。两条链路各自维护
// view 快照,但对 pending/deadline 的口径必须一致,故收敛于此。
// (viewReducer 已改为 immer COW,不再需要全量 cloneViewForMutation。)

import type { GameView } from '../../engine/types';

/** pendingResolved 通知是否应清除当前 view 的 pending(宽松口径,取回放端完整版):
 *  - target < 0:系统/广播清除;
 *  - target === viewer:本连接视角自己的 slot 已解决(前端座次逻辑);
 *  - pending?.target === target:slot 精确匹配(harness 逻辑)。
 *  任一满足即清。实时端此前只判第 1/3 条,与回放端口径不一致;实时端的
 *  view.pending 只投影本 viewer 的 slot(target 只会是 viewer 或广播 -1),
 *  补上 target===viewer 不会误清他人 pending。 */
export function shouldClearPending(
  pending: GameView['pending'],
  target: number,
  viewer: number,
): boolean {
  return target < 0 || target === viewer || pending?.target === target;
}

/** 把 view 的 deadline/deadlineTotalMs 同步为 pending 快照(或 DeadlineInfo)携带的值;
 *  source 为 null/undefined 时清零(deadline=null, totalMs=0),与 pending 清除路径同口径。
 *  实时端与回放端在「pending 变化 → deadline 跟随」「pending 清除 → deadline 清零」
 *  两条路径上重复此三元赋值,收敛于此。原地写 view——调用方传入 viewReducer 结果前
 *  须先做顶层浅拷贝(immer 结果为冻结对象)。 */
export function syncDeadline(
  view: GameView,
  source: { deadline?: number; totalMs?: number } | null | undefined,
): void {
  view.deadline = source?.deadline ?? null;
  view.deadlineTotalMs = source?.totalMs ?? 0;
}


// Per-viewer event projection, including private, separately sequenced pending metadata.
import type { GameState, GameEventEnvelope } from '../types';

export function eventsForViewer(state: GameState, viewer: number, sinceSeq = 0): GameEventEnvelope[] {
  // atomHistory 的 seq 单调递增(applyAtom / notifyPendingResolved / pushNotify / pendingChanged /
  // cardMap 的 viewSync 都是先 state.seq += 1 再 push;回滚同步截断 history + 回退 seq;服务端裁剪只从头部摘除),
  // 故二分定位首个 seq > sinceSeq 的条目,跳过水位以下的前缀(广播/重连每个连接各扫一遍)。
  // NaN 水位:比较恒为 false → lo 停在 0,与线性版(恒不跳过)一致。
  const history = state.atomHistory;
  let lo = 0;
  let hi = history.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (history[mid].seq <= sinceSeq) lo = mid + 1;
    else hi = mid;
  }
  const out: GameEventEnvelope[] = [];
  for (let i = lo; i < history.length; i++) {
    const entry = history[i];
    const envelope: GameEventEnvelope = { seq: entry.seq, timestamp: entry.timestamp };
    // viewSync(cardMap 增量)带 per-viewer ownerViews:标准 viewer 无变化时显式为 null
    // (屏蔽 othersView);othersView 是全量 diff,只给非标准 viewer(未知座次/调试)回落。
    if (entry.kind === 'atom' || entry.kind === 'viewSync') {
      const owner = entry.viewEvents.ownerViews.get(viewer);
      const event = owner === null ? null : owner ?? entry.viewEvents.othersView;
      if (event) envelope.view = event;
    } else {
      const data = entry.views ? entry.views.get(String(viewer)) ?? null : entry.data;
      if (data !== null) envelope.notify = { skillId: entry.skillId, eventType: entry.eventType, data };
    }
    const pendingKey = String(viewer);
    if (entry.pendingViews && Object.prototype.hasOwnProperty.call(entry.pendingViews, pendingKey)) {
      envelope.pending = entry.pendingViews[pendingKey];
    }
    // Hidden atom/notify does not hide a separately visible pending delta, and never exposes another viewer's snapshot.
    if (envelope.view || envelope.notify || envelope.pending !== undefined) out.push(envelope);
  }
  return out;
}

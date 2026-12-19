// src/engine/util/skillRuntime/poll.ts — 逆时针轮询 helper(等待型询问的编排样板)。
//
// 与 flows/death.ts 求桃循环同构:从起点起按 (seat - 1 + n) % n 逆时针逐个候选座次询问,
// 一轮内每个候选座次至多被问一次;ask 的返回值决定走向:
//   'next' — 继续问下一个候选(本轮内不再回头问已问过的座次);
//   'stop' — 立即结束轮询(如首个出闪者 / 首个质疑者);
//   number — 仍要继续(如出桃后目标仍濒死):以该座次为新起点重开一轮,已问集合重置
//            为仅含它(即该座次本身在新一轮里不会再被问)。
// 循环内的同步前缀(扫描 + 记入已问)在首个 await 之前执行:首个 ask 内的等待型 atom
// 仍在调用方同一同步段内建 slot。
// util 层只依赖 types(eslint 分层边界)。
import type { GameState } from '../../types';

export interface PollSeatsOptions {
  /** 首个候选座次(含);缺省 = state.currentPlayerIndex。轮询方向固定为逆时针(座次递减)。 */
  start?: number;
  /** 座次是否可被询问(存活/势力/手牌数等条件;每次走到该座次时求值)。 */
  canAsk: (seat: number) => boolean;
  /** 询问一个候选座次:await 一次等待型 atom 的回应结算后给出轮询走向。 */
  ask: (seat: number) => Promise<'next' | 'stop' | number>;
}

export async function pollSeats(state: GameState, opts: PollSeatsOptions): Promise<void> {
  const n = state.players.length;
  if (n === 0) return;
  let cursor = (((opts.start ?? state.currentPlayerIndex) % n) + n) % n;
  let asked = new Set<number>();

  for (;;) {
    let seat: number | undefined;
    for (let i = 0; i < n; i++) {
      const candidate = (cursor - i + n) % n;
      if (asked.has(candidate)) continue;
      if (!opts.canAsk(candidate)) continue;
      seat = candidate;
      break;
    }
    if (seat === undefined) return;
    asked.add(seat);
    const verdict = await opts.ask(seat);
    if (verdict === 'stop') return;
    if (typeof verdict === 'number') {
      cursor = (((verdict % n) + n) % n);
      asked = new Set([cursor]);
    }
  }
}

// core/clock.ts — 时间源抽象:统一真实定时器与虚拟时钟。
//
// 引擎内部时间语义统一为「相对 game startedAt 的单调毫秒」:
//   now() 返回绝对单调毫秒(RealClock=Date.now, VirtualClock=虚拟时间),
//   调用方用 now() - state.startedAt 得到相对时间。
//   schedule(delayMs, fn) 在 now()+delayMs 时刻触发 fn,返回取消函数。
//
// 引入动机(架构讨论结论):
//   1. 重放(restore)需要确定性超时——超时是「时间戳 + 确定时长」的纯函数推导,
//      不应依赖真实系统时间。虚拟时钟在重放时按 actionLog 时间戳精确推进,
//      自然触发到期超时,消除 drainUnresolvedBlockingSlots 的「猜超时」逻辑。
//   2. 真实 setTimeout 与竞态处理(slot.pause/clearTimeout/isTimeout)是
//      执行模型的历史债,Clock 抽象统一两套语义。
import type { GameState } from '../types';

export interface Clock {
  /** 当前绝对单调毫秒(RealClock=Date.now;VirtualClock=虚拟时间)。 */
  now(): number;
  /** 在 now()+delayMs 时刻调度 fn。返回取消函数(已触发或取消后 fn 不再执行)。 */
  schedule(delayMs: number, fn: () => void | Promise<void>): () => void;
}

/** 切换时间源,保持「相对游戏开始」的时间连续。
 *
 *  引擎内一切时间都是相对毫秒 `clock.now() - state.startedAt`(日志时间戳、slot 的
 *  startTime/deadline、挂机判定)。换时钟后若不重定基 startedAt,相对时间会从虚拟
 *  小数值(如 44ms)跳成 epoch 毫秒:新日志条目与旧条目时间戳不同量纲、slot 剩余时长
 *  变成负的 epoch、无限超时房的首次挂机扫描就把当前玩家转给 bot。
 *
 *  做法:以新旧时钟各采样一次 now,把 startedAt 重定基为 `next.now() - 旧相对时间`,
 *  使切换瞬间前后相对时间不变;再把存活 pending slot 的定时器按剩余时长重挂到新时钟
 *  (旧时钟连同其事件队列一起丢弃,没人重挂的话超时永远不触发)。
 *
 *  契约:只在稳定点(无 active run)调用——此时没有 slot 处于 claimed 的同步占有段。 */
export function switchClock(state: GameState, next: Clock): void {
  const relativeNow = state.clock.now() - state.startedAt;
  state.startedAt = next.now() - relativeNow;
  state.clock = next;
  for (const slot of state.pendingSlots.values()) slot.reschedule?.();
}

/** 真实时钟:包装 Date.now + setTimeout。正常对局默认使用。 */
export class RealClock implements Clock {
  now(): number {
    return Date.now();
  }

  schedule(delayMs: number, fn: () => void | Promise<void>): () => void {
    const timer = setTimeout(fn, delayMs);
    return () => clearTimeout(timer);
  }
}

/** 虚拟时钟:确定性重放用。时间由 advanceTo 显式推进,事件按到期顺序触发。 */
export class VirtualClock implements Clock {
  private current = 0;
  private events: Array<{ at: number; fn: () => void; cancelled: boolean }> = [];

  now(): number {
    return this.current;
  }

  /** 最近一个未取消事件的到期时刻(绝对虚拟时间);没有则 null。 */
  peekNextAt(): number | null {
    let min: number | null = null;
    for (const ev of this.events) {
      if (ev.cancelled) continue;
      if (min === null || ev.at < min) min = ev.at;
    }
    return min;
  }

  schedule(delayMs: number, fn: () => void | Promise<void>): () => void {
    const ev = { at: this.current + delayMs, fn, cancelled: false };
    this.events.push(ev);
    return () => {
      ev.cancelled = true;
    };
  }

  /** 推进到时刻 t(单调不减),按到期顺序 await 触发所有到期事件。
   *  循环收集以处理「事件触发过程中新 schedule 的到期事件」。
   *  fn 内部可能 schedule 新事件(如超时编排创建新 slot),其 at 基于推进后的 current。 */
  async advanceTo(t: number): Promise<void> {
    if (t < this.current) return;
    this.current = t;
    // 反复收集并触发到期事件,直到无到期事件(处理触发中新增的到期事件)。
    for (;;) {
      const due = this.events
        .filter((e) => !e.cancelled && e.at <= this.current)
        .sort((a, b) => a.at - b.at);
      if (due.length === 0) break;
      this.events = this.events.filter((e) => e.cancelled || e.at > this.current);
      for (const ev of due) {
        await ev.fn();
      }
    }
  }
}

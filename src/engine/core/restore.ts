// core/restore.ts — 从持久化数据恢复游戏:actionLog 重放 + 旧日志兜底。
// 自 core/index.ts 拆出(纯搬移);dispatch 经 './index' 引入,循环依赖为 ESM
// 活绑定,双方均只在函数体内互调,无顶层求值,安全。
import type { ActionLogEntry, ClientMessage, GameState } from '../types';
import type { VirtualClock } from './clock';
import { whenIdle } from './run-tracker';
import type { PendingSlotProjection } from './state-digest';
import { dispatch } from './index';
import type { GameConfig } from './index';

export interface RestoreOptions {
  /** 快照时刻(相对 startedAt 的毫秒,即持久化 wrapper 的 snapshotAtMs)。
   *
   *  提供时:条目重放完后把虚拟时钟推进到该时刻,让「快照时刻之前已到期」的超时按原局
   *  确定性触发(超时的 onTimeout 副作用不在 actionLog,只能靠时间线触发);此后**不再**
   *  强制超时阻塞型 pending——快照时刻仍开着的询问恢复后继续等玩家。
   *  未提供(旧记录/直接调用)时保持旧行为:末尾强制触发残留阻塞型 pending 的超时。 */
  until?: number;
  /** 快照时刻仍开着的 pending slot 投影(projectPendingSlots)。
   *
   *  原局真实定时器比 deadline 略晚触发、slot 创建时刻也比日志时间戳晚 δ(执行链耗时),
   *  纯按虚拟时钟推导会让「快照时刻仍开着的窗口」在重放中提前超时 → 恢复后少一个询问。
   *  故重放结束、推进到 until 之前,用快照投影校正仍存活 slot 的 startTime/deadline
   *  (并重挂定时器),剩余时长即快照时刻的真实剩余。身份(座次/atom)对不上的 slot
   *  不校正——这类分歧由摘要比对报出。 */
  pending?: PendingSlotProjection[];
}

/**
 * 从持久化数据恢复游戏:重放 actionLog(跳过开局条目,bootstrap 会重新生成)推进到正确状态。
 * 确定性重建完整 state + skill 注册。
 *
 * actionLog[0] 是 开局 start(bootstrap 重新生成),从 [1] 开始重放。任一条目被引擎拒绝
 * 即抛错(条目下标 + 动作标识 + 拒绝原因):被拒条目意味着重放已与原局错位,静默跳过
 * 会让恢复出的对局少一步且无从察觉。
 *
 * state.clock 必须是 VirtualClock(session 在 bootstrap 前注入):
 *   - 重放按 actionLog 时间戳确定性推进虚拟时钟,到期超时自然触发(onTimeout 编排),
 *     替代旧 drainUnresolvedBlockingSlots 的「猜超时」逻辑。
 *   - dispatch 返回 settle 信号(execute 挂起或完成),替代旧的轮询
 *     (waitForResponsiveSlot / waitForPendingOrDone / waitForSeqStable)。
 */
export async function restore(
  state: GameState,
  _gameConfig: GameConfig,
  actionLog: ActionLogEntry[],
  options: RestoreOptions = {},
): Promise<GameState> {
  const entries = actionLog.slice(1);
  // 旧格式日志(缺陷①修复前)不含 skip 条目:广播槽(无懈可击)被全员快速 skip 的事实
  // 未被记录。兜底:重放非无懈 action 前,若广播槽仍滞留(时间戳未推进到其超时时刻,
  // 说明原局是快速 skip 而非超时 resolve),替所有存活玩家补发 skip,等价原局全员
  // 放弃无懈。新格式日志自带 skip 条目,广播按条目忠实 resolve,不进入此分支。
  const legacyLog = !entries.some((e) => e.message.actionType === 'skip');
  // 按时间戳稳定排序后重放(index 仍报告原数组下标,便于对照落盘文件)。对局中 actionLog 的
  // 数组序就是时间序,唯一的例外来自旧版本日志:它把「设置手牌顺序」(面板打开时刻)插在倒数
  // 第二条,于是排在了更早发生的条目(如 __skip)之前。按数组序重放会先把时钟跳到面板时刻,
  // 让本应由那条更早的 skip 解决的无懈广播提前超时 → skip 转而强制解决刚打开的选牌面板 →
  // 盲选 respond 被拒。排序后顺序快照恰在「面板打开」这一刻生效。
  const ordered = entries
    .map((entry, i) => ({ entry, index: i + 1 }))
    .sort((a, b) => a.entry.timestamp - b.entry.timestamp);
  // 重放期间「原局已记入日志的副作用」不得再生成一次:选牌面板重执行时不再追加手牌顺序
  // 快照(appendHandOrderEntry),顺序快照只来自下面被重放的条目。
  state.replaying = true;
  for (const { entry, index } of ordered) {
    const msg = entry.message;
    // 先把虚拟时钟推进到该命令的时间戳:沿途按各定时器的精确到期时刻触发到期超时。
    // (超时 resolve 上一条 execute 的 slot → 其 resume 到下一个挂起点或完成。)
    await advanceClockTo(state, entry.timestamp);
    // 「设置手牌顺序」是选牌面板打开时追加进 actionLog 的服务端内部快照
    // (pick-card-panel.appendHandOrderEntry),原对局从不走 dispatch。这里直接 mutate 目标
    // 手牌(排列校验镜像 handleReorderHand:order 须是当前 hand 的合法排列,否则说明重放已
    // 错位,静默跳过),并把条目原样保留进重放后的 actionLog —— session.restoreState 用
    // fresh.actionLog 作为后续持久化/再次恢复的权威日志,丢弃它会丢失盲选顺序。
    if (msg.actionType === '设置手牌顺序') {
      const target = msg.params?.target;
      const order = msg.params?.order;
      const player = typeof target === 'number' ? state.players[target] : undefined;
      if (
        player &&
        Array.isArray(order) &&
        order.length === player.hand.length &&
        order.every((id) => typeof id === 'string' && player.hand.includes(id))
      ) {
        player.hand = [...(order as string[])];
      }
      state.actionLog.push({ ...entry, id: String(state.actionLog.length) });
      continue;
    }
    if (legacyLog) await autoSkipLingeringBroadcast(state, msg, index);
    // 重放该命令:dispatch 后等 execute 挂起(slot 创建)或执行完成。
    const result = await dispatch(state, msg);
    const settleError = await result.settle;
    if (!result.accepted) {
      throw new Error(
        `restore: actionLog[${index}] 重放被拒 ${actionIdentity(msg)} state.seq=${state.seq} 原因: ${settleError?.message ?? result.reason ?? '未知'}`,
      );
    }
    if (settleError) throw settleError;
  }

  if (options.until !== undefined) {
    // 快照时刻的时间线:先按快照校正仍开着的询问的计时(见 RestoreOptions.pending),
    // 再推进虚拟时钟到快照时刻,最后再校正一次——推进途中由超时编排新建、且在快照时刻
    // 仍开着的 slot,同样以快照投影的计时为准。
    if (options.pending) adoptSnapshotTiming(state, options.pending);
    await advanceClockTo(state, options.until);
    if (options.pending) adoptSnapshotTiming(state, options.pending);
    delete state.replaying;
    return state;
  }

  // 旧记录(无快照时刻)重放完毕:排空开局 execute 的异步 resume 链,并触发残留阻塞型
  // pending 的超时。开局 execute 跨多个 respond 的 resume 不被任何单次 settle 覆盖
  // (settle 只覆盖「当前 dispatch 的 execute」),需在此排空微任务让其推进到下一个挂起点。
  // 阻塞型 pending(如界放权询问)在原对局中被超时处理(fireTimeout 副作用不在 actionLog),
  // 触发其超时让 execute 继续;非阻塞 pending(出牌窗口)不触发——restore 停在正常游戏状态。
  for (let guard = 0; guard < 200; guard++) {
    // 等稳定点:挂起的 execute resume 链推进到下一个 slot 或完成。
    await whenIdle(state);
    const blocking = [...state.pendingSlots.values()].filter((s) => s.isBlocking);
    if (blocking.length === 0) break;
    for (const slot of blocking) {
      await slot._fireTimeoutNow?.();
    }
  }
  delete state.replaying;
  return state;
}

/** 动作标识(skillId/actionType/ownerId/baseSeq):拒绝信息里定位日志条目用。 */
function actionIdentity(msg: ClientMessage): string {
  return [
    `skillId=${msg.skillId}`,
    `actionType=${msg.actionType}`,
    `ownerId=${msg.ownerId}`,
    `baseSeq=${msg.baseSeq}`,
  ].join(' ');
}

/** 用快照投影校正仍存活 slot 的计时并重挂定时器(见 RestoreOptions.pending)。
 *  按 pendingSlots 插入序与快照投影逐位匹配:座次与 atom 类型不一致视为重放已错位,
 *  不校正(摘要比对会报出该分歧),不得拿错的 slot 顶替。 */
function adoptSnapshotTiming(state: GameState, pending: PendingSlotProjection[]): void {
  const live = [...state.pendingSlots.entries()];
  for (let i = 0; i < live.length && i < pending.length; i++) {
    const [target, slot] = live[i];
    const snap = pending[i];
    if (snap.target !== target || snap.atom.type !== slot.atom.type) continue;
    slot.startTime = snap.startTime;
    slot.deadline = snap.deadline;
    slot.reschedule?.();
  }
}

/** 把虚拟时钟推进到相对时刻 relativeTarget(绝对时刻 startedAt + relativeTarget)。
 *
 *  不是一步跳到目标:沿途按每个定时器事件的精确到期时刻逐个触发。超时编排里新建的
 *  slot 的 startTime/deadline 因此落在它真实的创建时刻(deadline = 到期时刻 + timeout),
 *  与真实时钟下 setTimeout 到点触发的结果一致;若直接跳到目标时刻,链式超时会被压到
 *  同一虚拟瞬间,后续窗口的 deadline 全部错位。
 *  每轮先等稳定点:resume 链可能跨真实异步边界,新增 slot 的定时器才出现在事件队列里。 */
async function advanceClockTo(state: GameState, relativeTarget: number): Promise<void> {
  const clock = state.clock as VirtualClock;
  const target = state.startedAt + relativeTarget;
  for (let guard = 0; guard < 1000; guard++) {
    await whenIdle(state);
    const next = clock.peekNextAt();
    if (next === null || next > target) break;
    await clock.advanceTo(next);
  }
  await clock.advanceTo(target);
  await whenIdle(state);
}

/** 旧格式日志(无 skip 条目)兜底:重放 msg 前,若广播型槽(无懈可击)滞留且 msg
 *  不是对它的无懈回应,替所有存活玩家补发 skip——原局全员放弃无懈的事实未被记录,
 *  不补发则 msg 会在广播 resolve 前被 validate 拒绝(hasBlockingPending),respond
 *  丢失 → 整局发散。最后一名玩家 skip 后广播 fireTimeoutNow resolve,父 execute 经
 *  settle 排空 resume 到下一挂起点,随后 msg 的 dispatch 不会误命中已消亡的 pending。
 *  补发的 skip 走 dispatch 正常路径,会记入重放后的 actionLog(旧格式自此转为新格式)。 */
async function autoSkipLingeringBroadcast(
  state: GameState,
  msg: ClientMessage,
  index: number,
): Promise<void> {
  const hasBroadcast = () =>
    [...state.pendingSlots.values()].some((s) => {
      const t = (s.atom as { target?: unknown }).target;
      return typeof t === 'number' && t < 0;
    });
  for (let guard = 0; guard < 10; guard++) {
    if (!hasBroadcast()) return;
    // msg 本身是对该广播的无懈回应:直接 dispatch 让它 resolve,不替玩家放弃。
    if (msg.skillId === '无懈可击') return;
    for (const p of state.players) {
      if (!p.alive) continue;
      // 广播可能已被上一条 skip resolve(全员放弃):补发前重新确认仍滞留,
      // 避免误 skip 后续新出现的非广播 pending(如选牌面板)。
      if (!hasBroadcast()) break;
      const skipMsg: ClientMessage = {
        skillId: '__skip',
        actionType: 'skip',
        ownerId: p.index,
        params: {},
        baseSeq: state.seq,
      };
      const result = await dispatch(state, skipMsg);
      const settleError = await result.settle;
      if (!result.accepted) {
        throw new Error(
          `restore: actionLog[${index}] 重放前补发旧格式 skip 被拒 ${actionIdentity(skipMsg)} state.seq=${state.seq} 原因: ${settleError?.message ?? result.reason ?? '未知'}`,
        );
      }
    }
  }
}

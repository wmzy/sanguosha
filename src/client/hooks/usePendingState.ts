// src/client/hooks/usePendingState.ts
// pending(待回应)状态派生 hook。从 GameView.tsx 提取。
//
// 从 view.pending 推导出前端需要的派生量:
//   isPerspectiveAwaiting — 当前视角是否在等待回应
//   isDiscardPhase / discardMin / discardMax — 弃牌窗口
//   skippedBroadcast — 广播型 pending 的本地跳过标记(无懈可击等)
//   deadline — 倒计时基准
//   pendingRespondInfo — 已 resolve 的 respond 信息(memo 化,避免渲染期重复 resolve)
//   broadcastKey — 广播去重 key(memo 化,统一调用点)
// pending 变化时自动重置 skippedBroadcast 和弃牌选中。

import { useState, useEffect, useMemo } from 'react';
import type { GameView, PendingView } from '../../engine/types';
import {
  resolvePendingRespond,
  getBroadcastKey,
  type PendingRespondInfo,
} from '../../gameview/pendingRespond';
import type { SkillActionDef } from '../skillActionRegistry';

export interface PendingState {
  /** 原始 pending(可能 null) */
  pending: PendingView | null;
  /** pending 的 target 座次;无 pending 时为 -1 */
  pendingTargetIdx: number;
  /** 当前视角是否在等待回应(广播型 target<0 也算) */
  isPerspectiveAwaiting: boolean;
  /** 是否为弃牌窗口(requestType === '__弃牌') */
  isDiscardPhase: boolean;
  /** 弃牌窗口的最少/最多张数 */
  discardMin: number;
  discardMax: number;
  /** 广播型 pending 的本地跳过标记集合 */
  skippedBroadcast: Set<string>;
  /** 标记某广播 pending 已跳过(无懈可击"不回应"后避免重复弹窗) */
  markBroadcastSkipped: (key: string) => void;
  /** 倒计时基准(pending 优先,否则 deadline) */
  deadline: number | null;
  /** 倒计时总时长(ms):pending 优先用 pending.totalMs,否则用 deadlineTotalMs。 */
  deadlineTotalMs: number;
  /** 已 resolve 的 respond 信息(memo 化);消费方不应再自行调 resolvePendingRespond。 */
  pendingRespondInfo: PendingRespondInfo | null;
  /** 广播去重 key(memo 化);pending 为 null 时为空串。 */
  broadcastKey: string;
  /** 广播型 pending(target<0)且本视角已本地跳过(无懈可击等点「不回应」后避免
   *  重复弹窗):GameView(倒计时/按钮门控)与 AwaitingPrompt(已跳过提示)共用
   *  同一派生,不再各自判 pendingTargetIdx<0 && skippedBroadcast.has(key)。 */
  broadcastSkipped: boolean;
}

interface AtomLike {
  requestType?: string;
  prompt?: { cardFilter?: { min?: number; max?: number } };
}

function readAtom(pending: PendingView | null): AtomLike | null {
  if (!pending?.atom) return null;
  return pending.atom as unknown as AtomLike;
}

/**
 * 推导 pending 相关派生状态。
 * @param view          引擎视图
 * @param perspectiveIdx 当前视角座次
 * @param skillActions   当前视角玩家的技能 actions(用于 resolvePendingRespond memo)
 */
export function usePendingState(
  view: GameView,
  perspectiveIdx: number,
  skillActions: SkillActionDef[],
): PendingState {
  const pending = view.pending;
  const pendingTargetIdx = pending?.target ?? -1;
  // 非阻塞型 pending(出牌窗口)不计入 awaiting —— 它是出牌阶段的控制权 token,
  // 不是需要回应的询问。isBlocking !== false 即视为阻塞(旧数据缺省兼容)。
  const isBlocking = pending !== null && pending.isBlocking !== false;
  const isPerspectiveAwaiting =
    isBlocking && (pendingTargetIdx < 0 || pendingTargetIdx === perspectiveIdx);

  const atom = readAtom(pending);
  const reqType = atom?.requestType;
  // 弃牌窗口:系统弃牌阶段(__弃牌) 或 强制型 useCard 弃牌(mandatory=true,如英魂弃牌)。
  // 两者都走多牌选择 UI(selectedForDiscard 累加 + 确认弃牌按钮),无"不回应"按钮。
  const isMandatoryDiscard =
    pending?.mandatory === true && pending?.prompt?.type === 'useCard';
  const isDiscardPhase =
    (pending !== null && reqType === '__弃牌') || isMandatoryDiscard;
  const discardMin = isDiscardPhase
    ? (atom?.prompt?.cardFilter?.min ?? 0)
    : 0;
  const discardMax = isDiscardPhase
    ? (atom?.prompt?.cardFilter?.max ?? discardMin)
    : 0;

  // pending 变化时清空广播跳过标记
  // 复用 getBroadcastKey:纳入 target/cancelTarget,使铁索连环等"同一 atomType+requestType、
  // 不同目标"的多目标询问被区分;同时与 markBroadcastSkipped/skippedBroadcast 使用同一套 key 逻辑,避免漂移。
  const pendingKey = pending ? getBroadcastKey(pending) : '';
  const [skippedBroadcast, setSkippedBroadcast] = useState<Set<string>>(new Set());
  useEffect(() => {
    setSkippedBroadcast(new Set());
  }, [pendingKey]);

  const markBroadcastSkipped = useMemo(
    () => (key: string) => {
      setSkippedBroadcast((prev) => new Set(prev).add(key));
    },
    [],
  );

  const deadline = pending?.deadline ?? view.deadline ?? null;
  const deadlineTotalMs = pending?.totalMs ?? view.deadlineTotalMs;

  // memo:一次 resolve,避免渲染期多次调用(AwaitingPrompt/GameView 手牌 map 原先各调 4+ 次)。
  // 依赖 pending + skillActions + view/perspectiveIdx 引用(救援技 activeWhen 读 view:
  // 如急救按 currentPlayerIndex 判回合外);skillActions 由 useSkillActions 在 view 变化时更新引用。
  const pendingRespondInfo = useMemo(
    () => resolvePendingRespond(pending, skillActions, undefined, { view, perspectiveIdx }),
    [pending, skillActions, view, perspectiveIdx],
  );
  const broadcastKey = useMemo(() => (pending ? getBroadcastKey(pending) : ''), [pending]);
  // 广播型 pending 已本地跳过(原 GameView/AwaitingPrompt 两处同判据各算一份,收敛至此)
  const broadcastSkipped = pendingTargetIdx < 0 && skippedBroadcast.has(broadcastKey);

  return {
    pending,
    pendingTargetIdx,
    isPerspectiveAwaiting,
    isDiscardPhase,
    discardMin,
    discardMax,
    skippedBroadcast,
    markBroadcastSkipped,
    deadline,
    deadlineTotalMs,
    pendingRespondInfo,
    broadcastKey,
    broadcastSkipped,
  };
}

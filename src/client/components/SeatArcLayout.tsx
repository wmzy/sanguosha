// src/client/components/SeatArcLayout.tsx
// 弧形座位布局 — 从 GameView.tsx 抽出
//
// 职责:把 orderedPlayers.slice(1) 沿弧形排列,每个渲染一个 <PlayerSeatView>。
// 纯展示,所有数据和回调由 props 传入。底部可插入操作坞(prompt/倒计时/按钮)。
// 共享数据(view/perspectiveName)来自 GameViewCtx,专属数据仍走 props。
//
// 结构(壳/impl 拆分,见文件末尾 memo 化说明):
//   壳 —— 读 GameViewCtx + props,按当前 view 算出「座位相关派生值」后投影给 impl;
//         底部操作坞(bottomSlot)由壳渲染(内容是内联 JSX,每渲染新引用,不能进 comparator)。
//   impl(memo)—— 只渲染弧形座位,按投影值渲染,不再读 view。
// DOM 结构与拆分前完全一致(操作坞仍是 seatArcContainer 的最后一个子节点)。

import { memo, useCallback, useState, type ReactNode } from 'react';
import { cx } from '@linaria/core';
import type { GameView } from '../../engine/types';
import * as styles from './gameViewStyles';
import { arcLayout, phoneSeatLayout } from '../../gameview/gameViewHelpers';
import { playerVisibleEqual, shallowArrayEqual, shallowSetEqual } from '../utils/memo';
import { PlayerSeatView } from './PlayerSeatView';
import { CountdownBar } from './CountdownBar';
import { useGameView } from './GameViewCtx';
import type { HpChangeNumber } from '../hooks/useAnimationState';
import { DEFAULT_COUNTDOWN_TOTAL_MS } from '../hooks/useCountdown';
import { useEventCallback } from '../hooks/useEventCallback';

/** 座次的距离/不可选原因(壳按当前 view 算好后投影) */
interface SeatTargetInfo {
  distance: number | null;
  reason: string | null;
}

/**
 * 计算指定座次的倒计时 deadline(投影版)。
 *  - pending 精准命中该座次(target === idx)→ pending.deadline
 *  - 广播型 pending(target < 0,如无懈可击)→ 所有活玩家的座次都共享此 deadline
 *  - 否则 → null(该座次不在等待)
 * pendingTarget 为 null 表示当前没有 pending。
 */
function seatDeadlineFor(
  pendingTarget: number | null,
  pendingDeadline: number | null,
  alive: boolean | undefined,
  idx: number,
): number | null {
  if (pendingTarget === null) return null;
  if (pendingTarget < 0) {
    // 广播型:活玩家共享
    return alive ? pendingDeadline : null;
  }
  return pendingTarget === idx ? pendingDeadline : null;
}

export interface SeatArcLayoutProps {
  /** 来自 useSeatOrder 的有序玩家列表(不含…… 实际仍含 self,内部 slice(1)) */
  orderedPlayers: GameView['players'];
  currentPlayerName: string;
  /** 目标选择相关(透传给 PlayerSeatView) */
  selectedNeedsTarget: boolean;
  /** 已选中目标 name 集合(透传给座位高亮;双目标含 A+B) */
  selectedTargetNames: string[];
  /** 父组件传入的距离检查函数 */
  isTargetable: (idx: number) => boolean;
  onTargetClick: (name: string) => void;
  /** 双击座次卡片(透传给 PlayerSeatView)。 */
  onSeatDoubleClick?: (index: number) => void;
  /** 动画 */
  damageFlashIndices: Map<number, number>;
  healFlashIndices: Map<number, number>;
  /** 体力变化漂浮数字(伤害 -N / 回血 +N),透传给座位卡 */
  hpChangeNumbers: Map<number, HpChangeNumber>;
  turnVersion: number;
  /** 游戏中已断线的座次集合(view player index),座位卡据此显示离线角标 */
  disconnectedSeats?: Set<number>;
  /** 翻牌动画期间隐藏座位倒计时:与 AwaitingPrompt 的 isPlayingFlipAnim 门控同步,
   *  避免牌还没翻完倒计时已扣掉 flip 时长(bar 与 prompt 不同步)。
   *  不伪造暂停——deadline 仍是服务端真实时钟,动画结束后恢复显示真实剩余。 */
  suppressCountdown?: boolean;
  /** 广播型 pending(无懈可击等)当前视角已点「不回应」:隐藏自己座位的倒计时条。
   *  与 GameView 底部操作坞的 broadcastSkipped 门控同源——玩家已跳过,
   *  自己的座位条不再倒数(其他仍在等待的座次照常显示)。 */
  broadcastSkipped?: boolean;
  /** 选目标阶段座位提示:返回该座次的距离(徽章展示)与不可选原因(title)。 */
  seatTargetInfo?: (idx: number) => { distance: number | null; reason: string | null };
  /** 查看座位详情(紧凑档:点按不在选目标模式的头像位;透传给 PlayerSeatView)。 */
  onSeatInspect?: (index: number) => void;
  /** 贴在座位区底部的操作坞(提示/倒计时/主按钮) */
  bottomSlot?: ReactNode;
}

/** impl props:SeatArcLayoutProps(去掉 bottomSlot)+ 壳投影的派生值。
 *  impl 不得直接读 GameViewCtx——context 变化会穿透 memo 强制重渲染,拦截失效
 *  (见 GameViewCtx.tsx 顶部约定)。 */
interface SeatArcLayoutImplProps
  extends Omit<SeatArcLayoutProps, 'bottomSlot' | 'isTargetable' | 'seatTargetInfo'> {
  /** 座次名(按座次下标):realIdx 的查表口径与 view.players.findIndex(p => p.name === …) 同源 */
  playerNames: string[];
  /** 各座次是否可选为目标(壳按当前 view 算好) */
  seatTargetable: boolean[];
  /** 各座次的距离/不可选原因(壳按当前 view 算好) */
  seatTargetInfos: SeatTargetInfo[];
  /** pending 投影(投影自 view.pending) */
  pendingTarget: number | null;
  pendingDeadline: number | null;
  pendingTotalMs: number | null;
  /** 当前视角(投影自 GameViewCtx) */
  perspectiveIdx: number;
  perspectiveName: string;
  /** 卡牌表(投影自 view.cardMap;牌内容按 id 不可变,内容不变不需比) */
  cardMap: GameView['cardMap'];
  /** 键盘漫游(Tab 停靠点)所在座次(realIdx):整圈唯一 tabIndex=0 的座位。
   *  壳按「获焦座次 + 模式」派生(选目标模式默认落在第一个可选目标,否则首个座位)→ 比值。 */
  tabStopIdx: number;
  /** 座位获得焦点时把停靠点移过去(壳的 useEventCallback,引用稳定)→ 比引用。 */
  onSeatFocus: (realIdx: number) => void;
  /** 紧凑档(手机横屏):座位渲染为头像位,按 phoneSeatLayout 的锚点定位(壳投影) */
  compact: boolean;
}

function SeatArcLayoutImpl(props: SeatArcLayoutImplProps) {
  const {
    orderedPlayers,
    currentPlayerName,
    selectedNeedsTarget,
    selectedTargetNames,
    onTargetClick,
    onSeatDoubleClick,
    damageFlashIndices,
    healFlashIndices,
    hpChangeNumbers,
    turnVersion,
    disconnectedSeats,
    suppressCountdown,
    broadcastSkipped,
    playerNames,
    seatTargetable,
    seatTargetInfos,
    pendingTarget,
    pendingDeadline,
    pendingTotalMs,
    perspectiveIdx,
    perspectiveName,
    cardMap,
    tabStopIdx,
    onSeatFocus,
    onSeatInspect,
    compact,
  } = props;

  return (
    <>
      {orderedPlayers.slice(1).length > 0 &&
        orderedPlayers.slice(1).map((player, i) => {
          const totalOthers = orderedPlayers.length - 1;
          const realIdx = playerNames.findIndex((n) => n === player.name);
          // 桌面档:武将卡沿上半弧(百分比定位);紧凑档:头像位贴顶排(百分比水平居中)或
          // 左右缘(px 定位,贴边由 seatSlotAnchor* 类负责)
          const chipPos = compact ? phoneSeatLayout(totalOthers, i) : null;
          const seatPos = compact
            ? { leftPct: chipPos?.anchor === 'center' ? chipPos.x : 0, top: `${chipPos?.y ?? 0}px` }
            : (() => {
                const { leftPct, topPct } = arcLayout(totalOthers, i);
                return { leftPct, top: `${topPct}%` };
              })();
          const seatStyle = { '--seat-left': `${seatPos.leftPct}%`, '--seat-top': seatPos.top };
          // 门控集中在 deadline 派生这一处(渲染条件 seatDeadline !== null 不动),
          // 翻牌动画期间所有座位条统一隐藏,动画结束自动恢复为真实剩余时间。
          // 广播已跳过的自己座位同样隐藏(与操作坞 CountdownBar 的 broadcastSkipped 门控同源)。
          let seatDeadline = suppressCountdown
            ? null
            : seatDeadlineFor(pendingTarget, pendingDeadline, player.alive, realIdx);
          if (broadcastSkipped && realIdx === perspectiveIdx && (pendingTarget ?? 0) < 0)
            seatDeadline = null;
          const seatTotalMs = pendingTotalMs ?? DEFAULT_COUNTDOWN_TOTAL_MS;
          const targetInfo = seatTargetInfos[realIdx] ?? { distance: null, reason: null };
          return (
            <div
              key={player.name}
              className={cx(
                styles.seatArcSlot,
                chipPos && styles.seatSlotChip,
                chipPos?.anchor === 'left' && styles.seatSlotAnchorLeft,
                chipPos?.anchor === 'right' && styles.seatSlotAnchorRight,
              )}
              data-seat-arc-slot
              style={seatStyle as React.CSSProperties}
            >
              <PlayerSeatView
                player={player}
                index={realIdx}
                cardMap={cardMap}
                isCurrentPlayer={player.name === currentPlayerName}
                isPerspective={player.name === perspectiveName}
                needsTarget={selectedNeedsTarget}
                isTargetable={seatTargetable[realIdx] ?? false}
                selectedTargetNames={selectedTargetNames}
                onTargetClick={onTargetClick}
                onSeatDoubleClick={onSeatDoubleClick}
                isTabStop={realIdx === tabStopIdx}
                onSeatFocus={onSeatFocus}
                compact={compact}
                onSeatInspect={onSeatInspect}
                isDamaged={damageFlashIndices.has(realIdx)}
                damageVersion={damageFlashIndices.get(realIdx) ?? 0}
                isHealed={healFlashIndices.has(realIdx)}
                healVersion={healFlashIndices.get(realIdx) ?? 0}
                hpChange={hpChangeNumbers.get(realIdx)}
                isTurnGlow={player.name === currentPlayerName && turnVersion > 0}
                isDisconnected={disconnectedSeats?.has(realIdx) ?? false}
                seatDistance={targetInfo.distance}
                untargetableReason={targetInfo.reason}
              />
              {seatDeadline !== null && (
                <CountdownBar deadline={seatDeadline} totalMs={seatTotalMs} />
              )}
            </div>
          );
        })}
    </>
  );
}

// ─── memo 化 ────────────────────────────────────────────────────────────────
// 弧形座位区每条 WS 事件都会重建 view(players 数组、hand 数组全变)→ 座位区整体重渲染。
// comparator 按「渲染实际读取的字段」比较:
//
//   · orderedPlayers:逐个比**可见字段**(playerVisibleEqual,与 PlayerSeatView 自己的
//     comparator 同口径)。座位卡的血量/装备/存活等任何可见变化都会触发重渲染,
//     不会漏;不可见字段(hand 内容等)不比——座位卡不渲染手牌内容。
//   · selectedTargetNames:内联数组 → 比内容(顺序敏感)。
//   · seatTargetable / seatTargetInfos:壳按当前 view 算好的逐座次派生值 → 比内容。
//     (不能改成比 isTargetable/seatTargetInfo 的引用:它们的 useCallback 依赖含 view,
//     每条事件换引用;且引用稳定后「某座次变得不可选」这类变化会被漏掉——
//     派生值比内容才能既稳定又不陈旧。)
//   · playerNames:座次名数组 → 比内容。
//   · pendingTarget / pendingDeadline / pendingTotalMs:pending 投影 → 比值。
//   · tabStopIdx(键盘 Tab 停靠点座次)→ 比值;onSeatFocus(壳的 useEventCallback)→ 比引用。
//   · 动画 Map(damageFlashIndices 等):useAnimationState 的 useState 值,引用稳定 → 比引用。
//   · disconnectedSeats:集合 → 比成员。
//   · cardMap:**不比**。牌内容按 cardId 不可变(见 CLAUDE.md:cardMap 预填全部标准牌),
//     新增卡 id 只可能伴随玩家手牌/装备变化——那已被 playerVisibleEqual 捕获。
//     PlayerSeatView 自己的 comparator 也不比较 view(同一口径)。
//
// 比较器不导出:正确性由 DOM 行为级守门测试保证(见 tests/client/seat-arc-layout.test.tsx)。

/** seatTargetInfos 内容比较:逐座次比 distance/reason。 */
function seatTargetInfosEqual(a: SeatTargetInfo[], b: SeatTargetInfo[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i].distance !== b[i].distance || a[i].reason !== b[i].reason) return false;
  }
  return true;
}

/** memo:弧形座位区只在「座位区实际会变」时重渲染。 */
function seatArcLayoutPropsEqual(
  prev: SeatArcLayoutImplProps,
  next: SeatArcLayoutImplProps,
): boolean {
  if (
    prev.currentPlayerName !== next.currentPlayerName ||
    prev.selectedNeedsTarget !== next.selectedNeedsTarget ||
    prev.turnVersion !== next.turnVersion ||
    prev.suppressCountdown !== next.suppressCountdown ||
    prev.broadcastSkipped !== next.broadcastSkipped ||
    prev.perspectiveIdx !== next.perspectiveIdx ||
    prev.perspectiveName !== next.perspectiveName ||
    prev.pendingTarget !== next.pendingTarget ||
    prev.pendingDeadline !== next.pendingDeadline ||
    prev.pendingTotalMs !== next.pendingTotalMs ||
    // 键盘漫游(Tab 停靠点):座次下标 → 比值
    prev.tabStopIdx !== next.tabStopIdx ||
    prev.compact !== next.compact ||
    prev.onSeatInspect !== next.onSeatInspect ||
    // 动画 Map:useAnimationState 的 state 值,引用稳定
    prev.damageFlashIndices !== next.damageFlashIndices ||
    prev.healFlashIndices !== next.healFlashIndices ||
    prev.hpChangeNumbers !== next.hpChangeNumbers ||
    // handler
    prev.onTargetClick !== next.onTargetClick ||
    prev.onSeatDoubleClick !== next.onSeatDoubleClick ||
    prev.onSeatFocus !== next.onSeatFocus
  ) {
    return false;
  }
  // 座位序玩家:逐个比可见字段
  if (prev.orderedPlayers.length !== next.orderedPlayers.length) return false;
  for (let i = 0; i < prev.orderedPlayers.length; i += 1) {
    if (!playerVisibleEqual(prev.orderedPlayers[i], next.orderedPlayers[i])) return false;
  }
  // 已选目标名(内联数组)
  if (!shallowArrayEqual(prev.selectedTargetNames ?? [], next.selectedTargetNames ?? [])) return false;
  // 断线座次集合
  const aDisc = prev.disconnectedSeats;
  const bDisc = next.disconnectedSeats;
  if (aDisc !== bDisc && (!aDisc || !bDisc || !shallowSetEqual(aDisc, bDisc))) return false;
  // 座次派生值
  if (!shallowArrayEqual(prev.playerNames, next.playerNames)) return false;
  if (!shallowArrayEqual(prev.seatTargetable, next.seatTargetable)) return false;
  if (!seatTargetInfosEqual(prev.seatTargetInfos, next.seatTargetInfos)) return false;
  return true;
}

const SeatArcLayoutMemo = memo(SeatArcLayoutImpl, seatArcLayoutPropsEqual);

/** context 消费壳:读 GameViewCtx + 按当前 view 算好座位派生值,投影给 memo impl;
 *  底部操作坞(bottomSlot)由壳渲染——它是内联 JSX,每渲染新引用,不能进 comparator。 */
export function SeatArcLayout(props: SeatArcLayoutProps) {
  const { view, perspectiveName, perspectiveIdx, layoutTier } = useGameView();
  const compact = (layoutTier ?? 'desktop') === 'phone';
  const { orderedPlayers, selectedNeedsTarget, isTargetable, seatTargetInfo, bottomSlot } = props;

  const playerNames = view.players.map((p) => p.name);
  const seatTargetable = view.players.map((_, i) => isTargetable(i));
  const seatTargetInfos: SeatTargetInfo[] = selectedNeedsTarget
    ? view.players.map((_, i) => seatTargetInfo?.(i) ?? { distance: null, reason: null })
    : [];

  // 键盘漫游(Tab 停靠点):整圈只有一个座位 tabIndex=0。state 记「获焦座次 + 当时的模式」,
  // 模式切换 / 座次离场时自动回退到默认停靠点(选目标模式优先落在第一个可选目标,否则首个座位),
  // 纯派生,不需要 effect 重置。
  const [roving, setRoving] = useState<{ realIdx: number; needsTarget: boolean } | null>(null);
  const handleSeatFocusImpl = useCallback(
    (realIdx: number) => setRoving({ realIdx, needsTarget: selectedNeedsTarget }),
    [selectedNeedsTarget],
  );
  const handleSeatFocus = useEventCallback(handleSeatFocusImpl);

  const arcRealIdxs = orderedPlayers
    .slice(1)
    .map((p) => playerNames.indexOf(p.name))
    .filter((i) => i >= 0);
  const firstTargetableIdx = selectedNeedsTarget
    ? arcRealIdxs.find((i) => seatTargetable[i])
    : undefined;
  const defaultTabStopIdx = firstTargetableIdx ?? arcRealIdxs[0] ?? -1;
  const tabStopIdx =
    roving?.needsTarget === selectedNeedsTarget && arcRealIdxs.includes(roving.realIdx)
      ? roving.realIdx
      : defaultTabStopIdx;

  return (
    <div className={styles.seatArcContainer} data-seat-arc>
      <SeatArcLayoutMemo
        orderedPlayers={orderedPlayers}
        currentPlayerName={props.currentPlayerName}
        selectedNeedsTarget={selectedNeedsTarget}
        selectedTargetNames={props.selectedTargetNames}
        onTargetClick={props.onTargetClick}
        onSeatDoubleClick={props.onSeatDoubleClick}
        damageFlashIndices={props.damageFlashIndices}
        healFlashIndices={props.healFlashIndices}
        hpChangeNumbers={props.hpChangeNumbers}
        turnVersion={props.turnVersion}
        disconnectedSeats={props.disconnectedSeats}
        suppressCountdown={props.suppressCountdown}
        broadcastSkipped={props.broadcastSkipped}
        playerNames={playerNames}
        seatTargetable={seatTargetable}
        seatTargetInfos={seatTargetInfos}
        pendingTarget={view.pending?.target ?? null}
        pendingDeadline={view.pending?.deadline ?? null}
        pendingTotalMs={view.pending?.totalMs ?? null}
        perspectiveIdx={perspectiveIdx}
        perspectiveName={perspectiveName}
        cardMap={view.cardMap}
        tabStopIdx={tabStopIdx}
        onSeatFocus={handleSeatFocus}
        onSeatInspect={props.onSeatInspect}
        compact={compact}
      />
      {bottomSlot != null && <div className={styles.seatBottomDock}>{bottomSlot}</div>}
    </div>
  );
}

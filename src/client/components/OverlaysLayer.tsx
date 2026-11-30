// src/client/components/OverlaysLayer.tsx
// 选将/身份遮罩层。纯展示组件,不含视角切换逻辑。
// 共享数据(view/perspectiveIdx)来自 GameViewCtx,专属数据仍走 props。
// 视角控制 UI 由上层通过 overlaySlot 注入,透传到各遮罩的角落。
import { memo, type ReactNode } from 'react';
import { CharSelectOverlay } from './CharSelectOverlay';
import { CharSelectWaitingOverlay } from './CharSelectWaitingOverlay';
import { IdentityRevealOverlay } from './IdentityRevealOverlay';
import { useGameView } from './GameViewCtx';
import { getCharacterMeta } from '../../engine/data/character-meta';
import type { PendingView, Json } from '../../engine/types';

export interface OverlaysLayerProps {
  // 选将状态(由 useCharSelect 派生,父组件传入)
  isCharSelectPending: boolean;
  charSelect: {
    candidates: Array<{ name: string; skills: string[]; baseId?: string }>;
    target: number;
    pending: PendingView | null;
  } | null;
  charSelectInProgress: boolean;
  // 身份揭示态(父组件持有)
  showIdentityReveal: boolean;
  onIdentityConfirm: () => void;
  onAction: (action: {
    skillId: string;
    actionType: string;
    ownerId: number;
    params: Record<string, Json>;
  }) => void;
  /** 遮罩角落插槽:上层渲染视角控制等 debug UI。 */
  overlaySlot?: ReactNode;
  /** 只读模式(回放):为 true 时不渲染任何阻塞性遮罩(选将/身份揭示),
   *  避免回放初始画面被选将遮罩遮挡。默认 false。 */
  readOnly?: boolean;
}

/** 壳投影给 memo impl 的额外字段(全部 primitive;charSelect 本身每渲染都是新对象,按字段比较)。 */
interface OverlaysLayerImplProps extends OverlaysLayerProps {
  /** view.players[view.viewer]?.identity(身份揭示) */
  viewerIdentity: string | undefined;
  /** view.players[charSelect?.target ?? -1]?.identity === '主公' */
  selectTargetIsLord: boolean;
  /** view.players[perspectiveIdx]?.identity(选将遮罩的视角身份色) */
  perspectiveIdentity: string | undefined;
  /** 展示视角座次(选将遮罩 isSelfSelecting / viewer) */
  perspectiveIdx: number;
}

/** comparator 覆盖:charSelect(字段)/ isCharSelectPending / charSelectInProgress /
 *  showIdentityReveal / readOnly / onIdentityConfirm / onAction / overlaySlot /
 *  perspectiveIdx / viewerIdentity / selectTargetIsLord / perspectiveIdentity。
 *  · charSelect 每渲染都是新对象(useCharSelect 内联构造)→ 按 target/pending/candidates 比较;
 *  · onAction 由 GameView 用 useEventCallback 稳定;overlaySlot 在 debug 模式是上层内联 JSX
 *    (每次父渲染新建)→ 保守失配,宁可漏命中不可陈旧。 */
function overlaysLayerPropsEqual(
  prev: OverlaysLayerImplProps,
  next: OverlaysLayerImplProps,
): boolean {
  const a = prev.charSelect;
  const b = next.charSelect;
  if (a !== b) {
    if (a === null || b === null) return false;
    if (a.target !== b.target || a.pending !== b.pending || a.candidates !== b.candidates) {
      return false;
    }
  }
  return (
    prev.isCharSelectPending === next.isCharSelectPending &&
    prev.charSelectInProgress === next.charSelectInProgress &&
    prev.showIdentityReveal === next.showIdentityReveal &&
    prev.readOnly === next.readOnly &&
    prev.perspectiveIdx === next.perspectiveIdx &&
    prev.viewerIdentity === next.viewerIdentity &&
    prev.selectTargetIsLord === next.selectTargetIsLord &&
    prev.perspectiveIdentity === next.perspectiveIdentity &&
    prev.onIdentityConfirm === next.onIdentityConfirm &&
    prev.onAction === next.onAction &&
    prev.overlaySlot === next.overlaySlot
  );
}

function OverlaysLayerImpl({
  isCharSelectPending,
    charSelect,
    charSelectInProgress,
    showIdentityReveal,
    onIdentityConfirm,
    onAction,
  overlaySlot,
  readOnly = false,
  viewerIdentity,
  selectTargetIsLord,
  perspectiveIdentity,
  perspectiveIdx,
}: OverlaysLayerImplProps) {
  const charCandidates = charSelect?.candidates ?? [];
  const charSelectTarget = charSelect ? charSelect.target : -1;
  const charSelectPending = charSelect?.pending ?? null;

  // 只读模式(回放):不渲染任何阻塞性遮罩,直接返回空片段。
  // 回放从 initialView 开始,其 pending 可能是选将询问,会触发遮罩遮挡游戏画面;
  // 回放中 onAction=noop,用户也无法交互关闭,故整体禁用。
  if (readOnly) {
    return <></>;
  }

  return (
    <>
      {/* 身份揭示弹窗:身份分配后立即显示,盖在选将遮罩之上(zIndex 10110 > 10100)。
          玩家点「确认」后 showIdentityReveal 置 false,露出下方的选将界面。
          因此身份揭示发生在选将之前,符合开局先亮身份再选将的流程。 */}
      {showIdentityReveal && viewerIdentity && (
        <IdentityRevealOverlay identity={viewerIdentity} onConfirm={onIdentityConfirm} />
      )}
      {/* ─── 选将遮罩(读 view.pending) ─── */}
      {isCharSelectPending && charSelectTarget >= 0 && (
        <CharSelectOverlay
          candidates={charCandidates}
          charSelectTarget={charSelectTarget}
          isSelfSelecting={charSelectTarget === perspectiveIdx}
          isLord={selectTargetIsLord}
          viewer={perspectiveIdx}
          viewerIdentity={perspectiveIdentity}
          deadline={charSelectPending?.deadline ?? null}
          totalMs={charSelectPending?.totalMs ?? 60_000}
          getCharacterMeta={getCharacterMeta}
          onSelect={(characterName) => {
            // 发送选将 respond action 到引擎
            onAction({
              skillId: '系统规则',
              actionType: '选将',
              ownerId: charSelectTarget,
              params: { character: characterName },
            });
          }}
          overlaySlot={overlaySlot}
        />
      )}

      {/* ─── 选将阶段等待遮罩 ───
          两种场景统一用 CharSelectWaitingOverlay:
          A) 并行选将:当前视角已选但其他人还在选(perspectiveCharSelected=true)
          B) 串行选将(主公先选):当前视角还没轮到选,但选将正在进行
             (isCharSelectPending=false, charSelectInProgress=true, perspectiveCharSelected=false)
          场景 B 之前靠 buildView 的 fake pending(view.pending 指向主公 slot)驱动
          CharSelectOverlay 渲染「等待主公选将」,但 fake pending 会造成倒计时共用 bug。
          现在 buildView 不再给非选将玩家设 pending,改由这里直接渲染等待遮罩。 */}
      {!isCharSelectPending && charSelectInProgress && (
        <CharSelectWaitingOverlay overlaySlot={overlaySlot} />
      )}
    </>
  );
}

const OverlaysLayerMemo = memo(OverlaysLayerImpl, overlaysLayerPropsEqual);

/** context 消费壳:把 view 投影成 4 个标量(身份/主公判定/视角身份/座次)转发给 memo impl。
 *  三层遮罩互不重叠(身份揭示 → 选将 → 等待),WS 事件只要投影值不变就不重渲染。 */
export function OverlaysLayer(props: OverlaysLayerProps) {
  const { view, perspectiveIdx } = useGameView();
  const selectTarget = props.charSelect?.target ?? -1;
  return (
    <OverlaysLayerMemo
      {...props}
      perspectiveIdx={perspectiveIdx}
      viewerIdentity={view.players[view.viewer]?.identity}
      selectTargetIsLord={view.players[selectTarget]?.identity === '主公'}
      perspectiveIdentity={view.players[perspectiveIdx]?.identity}
    />
  );
}

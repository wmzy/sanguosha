// src/client/components/CharSelectWaitingOverlay.tsx
// 选将期间的等待遮罩。两种场景:
//   A) 并行选将:当前视角已选完但其他人还在选 → 展示已选武将卡 + 等待提示
//   B) 串行选将(主公先选):当前视角还没轮到选 → 仅展示等待提示(无武将卡)
// 选将完成后(场景 A):遮罩中央展示玩家已选的武将卡(势力色背景 + 武将名 + 体力 + 技能),
// 明确反馈选择结果,禁止重新选将。
// 倒计时只在当前视角连接有选将 pending 时显示(场景 A 中自己还没选完的 slot);
// 不会显示其他玩家的倒计时(避免「共用倒计时」混淆)。

import { memo, type ReactNode } from 'react';
import { CountdownBar } from './CountdownBar';
import { useGameView } from './GameViewCtx';
import { shallowArrayEqual } from '../utils/memo';
import { getCharacterCardVisuals, hideImgOnError } from '../utils/characterVisuals';
import { getSkillDescription } from '../../engine/skills/lifecycle';
import { useSkillDescReady } from '../hooks/useSkillDescReady';
import { SkillTag } from './SkillTooltip';
import * as styles from './gameViewStyles';
import { displaySkillName, visibleSkillsOf } from '../utils/skillDisplay';

export interface CharSelectWaitingOverlayProps {
  /** 底部插槽:上层渲染视角控制等 debug UI(如「切换视角」按钮)。 */
  overlaySlot?: ReactNode;
}

/** 壳投影给 memo impl 的渲染输入(全部为 primitive / 内容可比较值)。 */
interface CharSelectWaitingOverlayImplProps {
  selectDeadline: number | null;
  selectTotalMs: number;
  /** 尚未选将的玩家名(已 join) */
  selectingNames: string;
  /** 当前视角已选武将名('' = 未选) */
  selectedChar: string;
  /** 当前视角武将自身技能 id(已过滤默认/装备/主公技) */
  charSkills: string[];
  overlaySlot?: ReactNode;
}

/** comparator 覆盖:selectDeadline / selectTotalMs / selectingNames /
 *  selectedChar / charSkills(内容)/ overlaySlot。
 *  charSkills 每次壳渲染都是新数组 → 必须按内容比较;overlaySlot 是上层内联 JSX(debug 模式每
 *  父渲染新建)→ 按引用比较会保守失配(debug 模式下命中率降低但不会陈旧,正式模式无插槽不受影响)。 */
function charSelectWaitingPropsEqual(
  prev: CharSelectWaitingOverlayImplProps,
  next: CharSelectWaitingOverlayImplProps,
): boolean {
  return (
    prev.selectDeadline === next.selectDeadline &&
    prev.selectTotalMs === next.selectTotalMs &&
    prev.selectingNames === next.selectingNames &&
    prev.selectedChar === next.selectedChar &&
    shallowArrayEqual(prev.charSkills, next.charSkills) &&
    prev.overlaySlot === next.overlaySlot
  );
}

function CharSelectWaitingOverlayImpl({
  selectDeadline,
  selectTotalMs,
  selectingNames,
  selectedChar,
  charSkills,
  overlaySlot,
}: CharSelectWaitingOverlayImplProps) {
  useSkillDescReady(); // 技能模块加载后重渲染,确保已选武将技能描述 title 命中
  const { faction, factionColor, charImg, maxHealth } = getCharacterCardVisuals(selectedChar);

  return (
    <div className={styles.charSelectWaitingOverlay}>
      {/* 已选武将卡:明确反馈选择结果,禁止重新选将 */}
      {selectedChar && (
        <div
          className={styles.selectedCharCard}
          style={{ '--faction-color': factionColor } as React.CSSProperties}
        >
          {/* 立绘作卡片背景 */}
          {charImg && (
            <div className={styles.selectedCharPortrait} aria-hidden>
              <img
                className={styles.selectedCharPortraitImg}
                src={charImg}
                alt=""
                loading="lazy"
                decoding="async"
                onError={hideImgOnError}
              />
            </div>
          )}
          {/* 文字内容浮在立绘上 */}
          <div className={styles.selectedCharMeta}>
            <div className={styles.selectedCharLabel}>你的选择</div>
            <div className={styles.selectedCharName}>{selectedChar}</div>
            <div className={styles.selectedCharFaction}>{faction}</div>
            <div className={styles.selectedCharHpRow}>
              {Array.from({ length: maxHealth }, (_, i) => (
                <span key={i} className={styles.selectedCharHpDot} />
              ))}
            </div>
            {charSkills.length > 0 && (
              <div className={styles.selectedCharSkills}>
                {charSkills.map((s, i) => (
                  // 描述按原 id(s)查询;展示名(name/子节点)去前导"界"
                  <SkillTag key={s} name={displaySkillName(s)} description={getSkillDescription(s)}>
                    {i > 0 ? ' / ' : ''}{displaySkillName(s)}
                  </SkillTag>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
      <div>{selectedChar ? '✅ 已选择武将,等待其他玩家选将...' : '⏳ 等待其他玩家选将...'}</div>
      <div className={styles.charSelectWaitingSub}>{selectingNames} 正在选将</div>
      {/* 选将倒计时 */}
      <div className={styles.charSelectWaitingCountdown}>
        <CountdownBar deadline={selectDeadline} totalMs={selectTotalMs} />
      </div>
      {/* 底部插槽(debug 视角控制等,由上层注入) */}
      {overlaySlot}
    </div>
  );
}

const CharSelectWaitingOverlayMemo = memo(
  CharSelectWaitingOverlayImpl,
  charSelectWaitingPropsEqual,
);

/** context 消费壳:选将等待遮罩的渲染输入几乎全是 view 的派生值
 *  (pending 类型/倒计时、未选玩家名、当前视角武将卡),在壳层算成标量 + 内容可比较数组后
 *  转发给 memo impl;impl 不读 context,WS 事件里只要投影值不变就不重渲染。 */
export function CharSelectWaitingOverlay({ overlaySlot }: CharSelectWaitingOverlayProps) {
  const { view, perspectiveIdx } = useGameView();
  // debug 多 WS 模型下,每个座次连接的 view.pending 直接就是该座次的选将询问;
  // 当前视角连接的 pending 是选将询问时,直接取其 deadline 用于倒计时。
  const isPendingCharSelect = view.pending?.atom?.type === '选将询问';
  const me = view.players[perspectiveIdx];
  return (
    <CharSelectWaitingOverlayMemo
      selectDeadline={isPendingCharSelect ? (view.pending!.deadline ?? null) : null}
      selectTotalMs={isPendingCharSelect ? (view.pending!.totalMs ?? 60_000) : 60_000}
      selectingNames={view.players
        .filter((p) => !p.character)
        .map((p) => p.name)
        .join('、')}
      selectedChar={me?.character ?? ''}
      // player.skills 包含默认技能,只展示武将自身技能。选将期无装备技能、
      // 主公技照常展示 → 关闭装备/主公技过滤(见 utils/skillDisplay)
      charSkills={visibleSkillsOf(me, { equipment: false, lord: false })}
      overlaySlot={overlaySlot}
    />
  );
}

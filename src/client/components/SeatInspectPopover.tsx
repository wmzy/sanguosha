// src/client/components/SeatInspectPopover.tsx
// 座位详情弹层:点按座位查看该玩家的完整信息。参照官方《三国杀》移动版「点一下武将牌查看
// 武将信息」——紧凑档(手机横屏)的座位只显示成头像位(小立绘 + 体力/手牌数/装备槽),
// 装备牌名、技能描述、判定牌等明细都在这里展开。
//
// 左侧直接复用桌面档的完整座位卡(PlayerSeatView 非 compact:名牌 + 立绘卡 + 装备/判定/
// 技能/标记标签行),右侧是适合触屏阅读的「技能名:描述」「装备:牌名 描述」文字列表
// (桌面档技能描述靠 hover 浮层,触屏上看不到)。
//
// 交互:打开时焦点进入面板;Esc / 点遮罩 / ✕ 关闭,关闭后焦点回到触发的座位。Esc 在
// document 捕获阶段拦截,不再冒泡到 window 上的全局快捷键(useHotkeys)。
import { useCallback, useEffect, useRef } from 'react';
import { viewEffectiveDistance } from '../../engine/rules/viewDistance';
import { getSkillDescription } from '../../engine/skills/lifecycle';
import { useSkillDescReady } from '../hooks/useSkillDescReady';
import { displaySkillName, groupDisplayMarks, visibleSkillsOf } from '../utils/skillDisplay';
import { SUIT_COLOR } from './gameViewConstants';
import { PlayerSeatView } from './PlayerSeatView';
import { useGameView } from './GameViewCtx';
import * as styles from './gameViewStyles';

export interface SeatInspectPopoverProps {
  /** 要查看的座次(view.players 下标);null 时不渲染 */
  index: number | null;
  onClose: () => void;
}

const NOOP = () => {};

export function SeatInspectPopover({ index, onClose }: SeatInspectPopoverProps) {
  const { view, perspectiveIdx, currentPlayerName } = useGameView();
  useSkillDescReady(); // 技能模块加载后重渲染,确保技能描述命中
  const panelRef = useRef<HTMLDivElement>(null);
  const shownIndex = index;

  const close = useCallback(() => {
    if (shownIndex === null) return;
    // 焦点回到触发的座位(座位根节点 role=button、tabIndex=-1,可被脚本聚焦)
    document
      .querySelector<HTMLElement>(`[data-player-name="${cssEscape(view.players[shownIndex]?.name ?? '')}"][data-seat-index]`)
      ?.focus({ preventScroll: true });
    onClose();
  }, [shownIndex, onClose, view.players]);

  // 打开时焦点进入面板(每次 index 变化重新聚焦)
  useEffect(() => {
    panelRef.current?.focus({ preventScroll: true });
  }, [index]);

  // Esc 关闭:捕获阶段拦截,不冒泡到 window 上的全局快捷键
  useEffect(() => {
    if (index === null) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      close();
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [index, close]);

  if (index === null) return null;
  const player = view.players[index];
  if (!player) return null;

  const distance = viewEffectiveDistance(view.players, perspectiveIdx, index);
  const skills = visibleSkillsOf(player);
  const marks = groupDisplayMarks(player.marks);
  const equips = Object.entries(player.equipment).map(([slot, cardId]) => ({
    slot,
    card: cardId ? view.cardMap[cardId] : undefined,
  }));

  return (
    <div className={styles.inspectBackdrop} onClick={close}>
      <div
        ref={panelRef}
        className={styles.inspectPanel}
        role="dialog"
        aria-modal="true"
        aria-label={`${player.name} 的座位详情`}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
      >
        <button type="button" className={styles.inspectClose} onClick={close} aria-label="关闭">
          ✕
        </button>
        {/* 完整座位卡:固定按桌面档尺寸渲染(不受紧凑档 --hero-card-h 缩小影响) */}
        <div className={styles.inspectCard} data-inspect-card>
          <PlayerSeatView
            player={player}
            index={index}
            cardMap={view.cardMap}
            isCurrentPlayer={player.name === currentPlayerName}
            isPerspective={index === perspectiveIdx}
            needsTarget={false}
            isTargetable={false}
            selectedTargetNames={[]}
            onTargetClick={NOOP}
          />
        </div>
        <div className={styles.inspectDetails}>
          <h3 className={styles.inspectTitle}>
            {player.character || '未知'}
            <span className={styles.inspectSubtitle}>
              {player.name} · 体力 {player.health}/{player.maxHealth} · 手牌 {player.handCount} · 距离{' '}
              {distance}
            </span>
          </h3>
          {skills.length > 0 && (
            <dl className={styles.inspectList}>
              {skills.map((skill) => (
                <div key={skill} className={styles.inspectItem}>
                  <dt className={styles.inspectItemName}>{displaySkillName(skill)}</dt>
                  <dd className={styles.inspectItemDesc}>
                    {getSkillDescription(skill) ?? '（描述加载中）'}
                  </dd>
                </div>
              ))}
            </dl>
          )}
          {(equips.length > 0 || (player.pendingTricks?.length ?? 0) > 0) && (
            <dl className={styles.inspectList}>
              {equips.map(({ slot, card }) => (
                <div key={slot} className={styles.inspectItem}>
                  <dt className={styles.inspectItemName}>
                    <span style={{ color: SUIT_COLOR[card?.suit ?? '♠'] ?? '#ccc' }}>
                      {card?.name ?? '未知'} {card?.suit}
                      {card?.rank}
                    </span>
                    <span className={styles.inspectItemTag}>{slot}</span>
                  </dt>
                  <dd className={styles.inspectItemDesc}>{card?.description}</dd>
                </div>
              ))}
              {(player.pendingTricks ?? []).map((cardId) => {
                const card = view.cardMap[cardId];
                return (
                  <div key={cardId} className={styles.inspectItem}>
                    <dt className={styles.inspectItemName}>
                      <span style={{ color: SUIT_COLOR[card?.suit ?? '♠'] ?? '#ccc' }}>
                        {card?.name ?? cardId} {card?.suit}
                        {card?.rank}
                      </span>
                      <span className={styles.inspectItemTag}>判定区</span>
                    </dt>
                    <dd className={styles.inspectItemDesc}>{card?.description}</dd>
                  </div>
                );
              })}
            </dl>
          )}
          {marks.length > 0 && (
            <dl className={styles.inspectList}>
              {marks.map((badge) => (
                <div key={badge.key} className={styles.inspectItem}>
                  <dt className={styles.inspectItemName}>{badge.label}</dt>
                  <dd className={styles.inspectItemDesc}>{badge.title}</dd>
                </div>
              ))}
            </dl>
          )}
        </div>
      </div>
    </div>
  );
}

/** 简单 CSS.escape:座次名进入属性选择器前转义引号与反斜杠 */
function cssEscape(s: string): string {
  return s.replace(/["\\\]]/g, '\\$&');
}

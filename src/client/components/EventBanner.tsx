// src/client/components/EventBanner.tsx
// Effect 驱动的事件卡牌动效层(GameView 内部,非阻塞)。
//
// 当 useEventPlayback 的 current event 的 effect.animation === 'flip'
// 且 ViewEvent 携带 card 字段时,渲染一张中央浮动卡牌:
//   1. 从上方弹出(模拟从牌堆翻出)
//   2. 3D 翻转揭示花色点数
//   3. effect.duration 到点后消失(由 useEventPlayback 出队驱动)
//
// 判定牌的「停留在处理区」由 useDebugMultiConnection 的 processing 延迟逻辑
// + ZoneInfoBar 渲染负责,本组件只负责翻牌瞬间的动效。
//
// 非 effect.animation='flip' 的事件不渲染(无卡牌动效需求)。
// pointer-events: none —— 不拦截玩家交互。
//
// 队列控制(顶部中央):
//   - 积压角标:待播 ≥1 条时渲染「+N 排队中」+ ⏭ 一键清空(无参调用 onSkip =
//     useEventPlayback.skipAll,走 reset 按最新 seq 对齐;仅按钮开启命中);
//   - 跳过当前:gatingPrompt(本视角询问被 current 的翻牌动画挡住)且 current 非空时
//     渲染「跳过 ⏭」(调用 onSkip 整段跳过,询问立即出现;1 条在播 + 0 条排队时唯一入口)。
// 共享数据(view)来自 GameViewCtx,专属数据(current/reveal/pendingCount/onSkip/gatingPrompt)仍走 props。

import { memo } from 'react';
import * as styles from './gameViewStyles';
import { SUIT_COLOR } from './gameViewConstants';
import { CardFace } from './CardFace';
import { useGameView } from './GameViewCtx';
import type { Card, ViewEvent } from '../../engine/types';
import { getAtomDef } from '../../engine/core/atom';
import type { QueuedEvent } from '../hooks/useEventPlayback';

/** ViewEvent 自带的 effect 片段(移动牌等派生事件携带;静态 atom 走 getAtomDef) */
type EventEffect = { animation?: string; duration?: number } | undefined;

export interface EventBannerProps {
  /** 当前播放的事件(null = 空闲,不渲染) */
  current: QueuedEvent | null;
  /** 粘性展示卡(火攻等「展示手牌」):最新展示事件,常驻至玩家操作/新展示。
   *  顶部中央翻入后停住(不淡出),不门控任何交互。 */
  reveal?: ViewEvent | null;
  /** 待播队列积压数(useEventPlayback.pendingCount,不含当前播放中事件)。
   *  ≥1 时显示「+N 排队中」角标(积压感知:串行播放每条 ≥400ms,箭头 1200ms)。 */
  pendingCount?: number;
  /** 一键跳过事件播放(无参调用):清空积压/当前横幅并按最新 seq 对齐,后续新事件照常播放。
   *  不提供则不显示角标与跳过按钮(回放等无队列场景)。 */
  onSkip?: () => void;
  /** 本视角的询问此刻正被 current 的翻牌动画挡住(GameView 传入):
   *  为真且 current 非空时显示「跳过 ⏭」(服务端询问超时按真实时钟走,不能让玩家干等动画)。 */
  gatingPrompt?: boolean;
}

/** 内部 memo impl 的 props:原有 props + 壳投影的展示者名。 */
interface EventBannerImplProps extends EventBannerProps {
  /** 展示者名:壳按 `reveal.player` **下标**从 view.players 取(规则 10:不得改写为按 index 查找)。
   *  reveal 为空时为 undefined。 */
  revealOwnerName: string | undefined;
}

function EventBannerImpl({
  current,
  reveal = null,
  pendingCount = 0,
  onSkip,
  gatingPrompt = false,
  revealOwnerName,
}: EventBannerImplProps) {
  // 粘性展示卡:独立于定时队列渲染(即使队列空闲也常驻,不门控任何交互)
  const revealNode = renderRevealCard(reveal, revealOwnerName);
  return (
    <>
      {revealNode}
      {renderBacklogControls(pendingCount, onSkip, !!revealNode, gatingPrompt, !!current)}
      {renderBanner(current)}
    </>
  );
}

/** props 全为稳定引用/字面量(current/reveal 来自事件队列状态,onSkip 来自 useEventPlayback.skipAll,
 *  已是 useCallback 恒定引用)→ React 默认浅比较即可,无需自定义 comparator。 */
const EventBannerMemo = memo(EventBannerImpl);

/** context 消费壳:只把「展示者名」投影给 memo impl(其余渲染输入都是 props)。
 *  粘性展示卡之外的横幅/积压角标完全不依赖 view,原先却在每条 WS 消息里整棵重渲染。 */
export function EventBanner(props: EventBannerProps) {
  // 共享数据来自 GameViewCtx(view:粘性展示卡查展示者玩家名)
  const { view } = useGameView();
  const revealOwnerName = props.reveal
    ? view.players[props.reveal.player as number]?.name
    : undefined;
  return <EventBannerMemo {...props} revealOwnerName={revealOwnerName} />;
}

/** 队列控制行:待播积压角标(≥1 条)与「跳过当前」入口。
 *  两个按钮都无参调用 onSkip(整段跳过:清空积压/当前横幅并按最新 seq 对齐;不得把
 *  点击事件对象透传成 SkipEventsOptions);服务端询问超时按真实时钟走,不能让玩家干等动画。
 *  粘性展示卡在场时下移避让(同占 top:8 中央位)。
 *  容器 pointer-events:none,仅按钮可点(不挡座位/手牌交互)。 */
function renderBacklogControls(
  pendingCount: number,
  onSkip: (() => void) | undefined,
  hasReveal: boolean,
  gatingPrompt: boolean,
  hasCurrent: boolean,
) {
  if (!onSkip) return null;
  const showBadge = pendingCount >= 1;
  const showSkipCurrent = gatingPrompt && hasCurrent;
  if (!showBadge && !showSkipCurrent) return null;
  return (
    <div
      className={
        hasReveal
          ? `${styles.eventBacklogLayer} ${styles.eventBacklogBelowReveal}`
          : styles.eventBacklogLayer
      }
    >
      {showBadge && <span className={styles.eventBacklogBadge}>+{pendingCount} 排队中</span>}
      {showSkipCurrent ? (
        <button
          type="button"
          className={styles.eventBacklogSkipBtn}
          onClick={() => onSkip()}
          title="跳过当前动画，立即显示询问"
          aria-label="跳过当前动画"
        >
          跳过 ⏭
        </button>
      ) : (
        <button
          type="button"
          className={styles.eventBacklogSkipBtn}
          onClick={() => onSkip()}
          title="清空积压事件，立即对齐到最新"
          aria-label="清空积压事件"
        >
          ⏭
        </button>
      )}
    </div>
  );
}

/** 粘性展示卡:火攻/界火计/义绝/蛊惑 等「展示手牌」事件的常驻渲染。
 *  顶部中央翻入(revealCardIn)后停住,不淡出;消失由 React 卸载驱动
 *  (玩家操作 send / 新展示事件替换 / 引擎「展示结束」收尾信号),展示时长不受定时限制。 */
function renderRevealCard(reveal: ViewEvent | null, ownerName: string | undefined) {
  if (!reveal) return null;
  const card = reveal.card as Pick<Card, 'name' | 'suit' | 'rank'> | undefined;
  if (!card) return null;
  const effect = reveal.effect as EventEffect;
  return (
    <div className={styles.revealCardLayer}>
      <div
        className={styles.revealCard}
        style={
          {
            '--flip-duration': `${effect?.duration ?? 700}ms`,
            '--suit-color': SUIT_COLOR[card.suit] ?? '#ccc',
          } as React.CSSProperties
        }
      >
        <div className={styles.eventCardLabel}>{ownerName ? `${ownerName} 展示` : '展示'}</div>
        <div className={styles.eventCardBody}>
          <CardFace name={card.name} suit={card.suit} rank={card.rank} size="large" />
        </div>
      </div>
    </div>
  );
}

/** 中央定时横幅(原 EventBanner 主体) */
function renderBanner(current: QueuedEvent | null) {
  if (!current) return null;

  const atomType = current.event.atomType ?? current.event.type;
  const def = getAtomDef(atomType);
  // 优先用 ViewEvent 自带 effect(移动牌派生的「打出」等事件),fallback 到 atom 静态 effect。
  // 移动牌 是底层通用 atom 无静态 effect,其 toViewEvents 为各语义分支(打出/弃牌/摸牌)
  // 单独构造 effect,必须从这里取,否则 animation/duration 查不到。
  const effect = (current.event.effect as EventEffect) ?? def.effect;

  // 取动画名;flip 走原 3D 翻牌逻辑,fade/shake/pulse/slide/highlight/flash 走通用分支。
  const animName = effect?.animation;
  if (!animName) return null;

  // 必须有 card 字段(判定牌 / 打出的牌等)
  const card = current.event.card as Pick<Card, 'name' | 'suit' | 'rank'> | undefined;
  if (!card) return null;

  const eventType = current.event.type;
  // 打出由中央 PlayHistoryStrip 展示,不再翻牌;仅判定等保留 flip。
  if (eventType === '打出') return null;

  // 非 flip 系统动效：渲染中央浮动卡牌 + CSS animation(全局 animations.css 的 keyframes)。
  // duration 默认 400ms(flip 默认 1800ms 由下方原逻辑保留)。
  if (animName !== 'flip') {
    const duration = effect?.duration ?? 400;
    return (
      <div className={styles.eventCardLayer}>
        <div style={{ animation: `${animName} ${duration}ms ease-in-out` }}>
          <CardFace name={card.name} suit={card.suit} rank={card.rank} size="large" />
        </div>
      </div>
    );
  }

  const suitColor = SUIT_COLOR[card.suit] ?? '#ccc';
  const judgeType = current.event.judgeType as string | undefined;
  // 待判定牌:判定区同名延时锦囊(乐不思蜀/闪电/兵粮寸断)的牌面,由判定 atom
  // toViewEvents 在 apply 前从 pendingTricks 携带。技能判定(八卦阵/铁骑等)无此字段。
  const pendingCard = current.event.pendingCard as
    | { name: string; suit: string; rank: string }
    | undefined;

  // 判定结果翻牌卡(翻牌动画只作用于判定结果,待判定牌不翻转)
  const resultFlip = (
    <div
      className={styles.eventCardFlip}
      style={
        {
          '--flip-duration': `${effect?.duration ?? 1800}ms`,
          '--suit-color': suitColor,
        } as React.CSSProperties
      }
    >
      {judgeType && <div className={styles.eventCardLabel}>{judgeType}</div>}
      <div className={styles.eventCardBody}>
        <CardFace name={card.name} suit={card.suit} rank={card.rank} size="large" />
      </div>
    </div>
  );

  return (
    <div className={styles.eventCardLayer}>
      {pendingCard ? (
        <div className={styles.judgeGroup}>
          <div className={styles.judgePendingWrap}>
            <div className={styles.eventCardLabel}>待判定</div>
            <div className={styles.judgePendingBody}>
              <CardFace
                name={pendingCard.name}
                suit={pendingCard.suit}
                rank={pendingCard.rank}
                size="normal"
              />
            </div>
          </div>
          <div className={styles.judgeConnector}>判定为</div>
          {resultFlip}
        </div>
      ) : (
        resultFlip
      )}
    </div>
  );
}

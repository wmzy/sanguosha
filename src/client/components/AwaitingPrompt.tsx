// src/client/components/AwaitingPrompt.tsx
// 等待回应区:渲染 pending prompt 的回应面板(confirm / useCard / choosePlayer 三分支)。
// distribute 类 pending(遗计分配)不在本组件渲染——由 GameView 统一分配面板处理(选牌在手牌区)。
// 纯展示,所有数据与回调通过 props 传入。
// 共享数据(view/perspectiveName/canOperate/send)来自 GameViewCtx,专属数据仍走 props
// (原 skillActions/onSend props 已删除:前者本就未使用,后者由 ctx.send 取代)。
// pendingRespondInfo 由 usePendingState memo 后从父组件传入,不再在此重复 resolve。
import { useState, useEffect, memo } from 'react';
import * as styles from './gameViewStyles';
import type { Card, GameView, PendingView } from '../../engine/types';
import type { PendingRespondInfo } from '../../gameview/pendingRespond';
import type { ProcessingPickState } from '../hooks/useProcessingPicks';
import type { AutoSkipPrefs } from '../utils/autoSkip';
import { getPendingRequestType, pickTargetCardEntries } from '../../gameview/pendingRespond';
import { DEFAULT_FACTION_COLOR, fallbackFaction } from '../utils/characterVisuals';
import { FACTION_BG } from './gameViewConstants';
import { displaySkillName } from '../utils/skillDisplay';
import {
  singleTargetParams,
  choosePlayerCandidates,
  isActiveAction,
} from '../../gameview/gameViewHelpers';
import { shallowArrayEqual, rescueButtonsEqual, type RescueButton } from '../utils/memo';
import { CardBack } from './CardBack';
import { useGameView, type GameViewCtxValue } from './GameViewCtx';

export interface AwaitingPromptProps {
  pending: PendingView;
  /** 广播型 pending 已本地跳过(无懈可击等点「不回应」后避免重复弹窗):
   *  usePendingState 统一派生,经 GameView 传入,显示「已跳过」提示 */
  broadcastSkipped: boolean;
  /** 回应候选数(respondCandidateCountOf 单一口径,含装备区候选;null=未知/非卡牌
   *  回应,文案按 0 处理):GameView memo 后传入,与 CenterActionBar 同值 */
  respondCandidateCount: number | null;
  /** 已 resolve 的 respond 信息(由 usePendingState memo 后传入) */
  pendingRespondInfo: PendingRespondInfo | null;
  /** 五谷丰登选牌展示增强:被选走的牌标注选牌者并禁用 */
  processingPicks?: ProcessingPickState | null;
  /** 自动跳过用户偏好(策略跳过开关状态) */
  autoSkipPrefs?: AutoSkipPrefs;
  /** 切换策略跳过开关(requestType) */
  onToggleAutoSkip?: (requestType: string) => void;
}

/** impl props:Props + 壳投影。
 *  impl 不得直接读 GameViewCtx——context 变化会穿透 memo 强制重渲染,拦截失效
 *  (见 GameViewCtx.tsx 顶部约定)。 */
interface AwaitingPromptImplProps extends AwaitingPromptProps {
  /** 共享数据:是否可操作 */
  canOperate: boolean;
  /** 共享数据:展示视角玩家名 */
  perspectiveName: string;
  /** 共享数据:发送回应 */
  send: GameViewCtxValue['send'];
  /** 壳投影:无懈可击提示文案(壳内按 view 算好) */
  wuxieHint: string | undefined;
  /** 壳投影:choosePlayer 类 pending 的候选座次(壳内按 view 算好) */
  chooseCandidates: number[];
  /** 壳投影:座位名(按座次下标,等价 view.players[i].name) */
  playerNames: string[];
  /** 壳投影:求桃窗口的无牌型救援按钮(界醇醪 移醇当酒;壳按 view + activeWhen 求值) */
  cardlessRescue: readonly RescueButton[];
}

// ─── choosePlayer 单选/多选分支的共用渲染件(原两分支逐字重复)───

/** candidates 为空时的「无可选目标」提示 */
function NoCandidatesHint() {
  return <span className={styles.promptDescInline}>无可选目标</span>;
}

/** 候选目标按钮:label 取座次名(投影缺失回退 P{idx});多选时选中态高亮 */
function CandidateButton(props: {
  seatIdx: number;
  playerName?: string;
  selected?: boolean;
  onClick: () => void;
}) {
  const { seatIdx, playerName, selected, onClick } = props;
  return (
    <button
      className={selected ? styles.promptBtnPrimary : styles.promptBtn}
      onClick={onClick}
    >
      {playerName ?? `P${seatIdx}`}
    </button>
  );
}

/** min===0 时的「不选择」按钮:提交空 targets(与确认同为 respond) */
function SkipChoiceButton(props: { onSkip: () => void }) {
  return (
    <button className={styles.promptBtn} onClick={props.onSkip}>
      不选择
    </button>
  );
}

function AwaitingPromptImpl(props: AwaitingPromptImplProps) {
  const {
    canOperate,
    perspectiveName,
    send,
    wuxieHint,
    chooseCandidates,
    playerNames,
    cardlessRescue,
    pending,
    broadcastSkipped,
    respondCandidateCount,
    pendingRespondInfo,
    processingPicks,
    autoSkipPrefs,
    onToggleAutoSkip,
  } = props;

  // choosePlayer 多选累积状态(pending 变化时重置)
  const [multiSelect, setMultiSelect] = useState<number[]>([]);
  useEffect(() => {
    setMultiSelect([]);
  }, [pending]);

  return (
    <div className={styles.promptBoxAwaiting}>
      <div className={styles.promptTitle}>⚡ 需要回应 — {perspectiveName}</div>
      <div className={styles.promptDesc}>
        {pending.prompt.title}
        {wuxieHint && <span> — {wuxieHint}</span>}
        {!wuxieHint && pending.prompt.description && (
          <span> — {pending.prompt.description}</span>
        )}
      </div>
      {/* 自动跳过此类开关:仅可操作 + 有 requestType 时显示 */}
      {canOperate && onToggleAutoSkip && (() => {
        const reqType = getPendingRequestType(pending);
        if (!reqType) return null;
        const checked = !!autoSkipPrefs?.optInSkip[reqType];
        return (
          <label className={styles.autoSkipToggle}>
            <input
              type="checkbox"
              checked={checked}
              onChange={() => onToggleAutoSkip(reqType)}
            />
            <span>以后自动跳过此类询问</span>
          </label>
        );
      })()}
      {broadcastSkipped ? (
        <div className={styles.waitingHint}>已跳过，等待其他玩家回应...</div>
      ) : canOperate ? (
        (() => {
          // respond 信息由 usePendingState memo 后传入,不再在此重复 resolve(原先每个分支调一次)。
          const skillId = pendingRespondInfo?.skillId ?? '系统规则';
          // pickTargetCard 类 pending(过河拆桥/顺手牵羊盲选手牌位置):
          // 渲染目标手牌的牌背序列,使用者点击位置选择。
          // 可选项与 respond params 由 pickTargetCardEntries 统一构造(与无头枚举同源);
          // 浏览器不传兜底(prompt.handCount 必有,为 0 时无手牌项)。
          if (pending.prompt.type === 'pickTargetCard') {
            const entries = pickTargetCardEntries(pending.prompt);
            return (
              <div className={styles.promptActionsWrap}>
                {/* 装备区明牌 */}
                {entries.some((e) => e.zone === 'equipment') && (
                  <span className={styles.promptDescFull}>装备区:</span>
                )}
                {entries
                  .filter((e) => e.zone === 'equipment')
                  .map((e) => (
                    <button
                      key={e.cardId}
                      className={styles.promptBtn}
                      onClick={() => send(skillId, 'respond', e.params)}
                    >
                      {e.slot}:{e.cardName}
                    </button>
                  ))}
                {/* 判定区明牌 */}
                {entries.some((e) => e.zone === 'judge') && (
                  <span className={styles.promptDescFull}>判定区:</span>
                )}
                {entries
                  .filter((e) => e.zone === 'judge')
                  .map((e) => (
                    <button
                      key={e.cardId}
                      className={styles.promptBtn}
                      onClick={() => send(skillId, 'respond', e.params)}
                    >
                      {e.cardName}
                    </button>
                  ))}
                {/* 手牌盲选:渲染目标手牌的牌背序列,使用者点击位置选择(序号作角标) */}
                {entries.some((e) => e.zone === 'hand') && (
                  <>
                    <span className={styles.promptDescFull}>手牌（凭位置盲选）:</span>
                    <div className={styles.pickHandRow}>
                      {entries
                        .filter((e) => e.zone === 'hand')
                        .map((e) => {
                          const i = e.handIndex ?? 0;
                          return (
                            <button
                              key={i}
                              className={styles.pickHandCard}
                              onClick={() => send(skillId, 'respond', e.params)}
                              title={`第 ${i + 1} 张`}
                            >
                              <CardBack />
                              <span className={styles.pickHandIndex}>{i + 1}</span>
                            </button>
                          );
                        })}
                    </div>
                  </>
                )}
              </div>
            );
          }
          // pickProcessingCard 类 pending(五谷丰登:从处理区亮的明牌选一张):
          // 渲染全量候选牌(含已被选走的),被选走的牌置暗禁用并标注选牌者。
          // processingPicks 由渲染层累积公开的「处理区→手牌」移动事件得到,不改引擎契约。
          if (pending.prompt.type === 'pickProcessingCard') {
            const p = pending.prompt;
            // 有累积状态时用全量候选(含已选牌),否则回退到 pending 原始 cards
            const cards = processingPicks?.allCards ?? p.cards;
            const pickedBy = processingPicks?.pickedBy;
            return (
              <div className={styles.promptActionsWrap}>
                {cards.length > 0 && <span className={styles.promptDescFull}>处理区可选牌:</span>}
                {cards.map(({ cardId, cardName, suit, rank }) => {
                  const picker = pickedBy?.get(cardId);
                  const isPicked = !!picker;
                  return (
                    <button
                      key={cardId}
                      className={isPicked ? styles.promptBtnDisabled : styles.promptBtn}
                      disabled={isPicked}
                      onClick={() => !isPicked && send(skillId, 'respond', { cardId })}
                    >
                      {cardName} {suit}
                      {rank}
                      {isPicked && <span className={styles.pickedByTag}>已被{picker}选走</span>}
                    </button>
                  );
                })}
              </div>
            );
          }
          // confirm 类 pending(反馈/遗计确认/八卦阵/界狂骨二选一):渲染 发动/不发动 按钮
          if (pending.prompt.type === 'confirm') {
            const confirmLabel = pending.prompt.confirmLabel ?? '确认';
            const cancelLabel = pending.prompt.cancelLabel ?? '取消';
            const confirmDisabled = pending.prompt.confirmDisabled === true;
            return (
              <div className={styles.promptActions}>
                <button
                  className={confirmDisabled ? styles.promptBtnDisabled : styles.promptBtnPrimary}
                  disabled={confirmDisabled}
                  onClick={() => !confirmDisabled && send(skillId, 'respond', { choice: true })}
                >
                  {confirmLabel}
                </button>
                <button
                  className={styles.promptBtn}
                  onClick={() => send(skillId, 'respond', { choice: false })}
                >
                  {cancelLabel}
                </button>
              </div>
            );
          }
          // chooseOption 类 pending(化身:从多个选项中选一个)
          if (pending.prompt.type === 'chooseOption') {
            const p = pending.prompt;
            const characterCards = p.characterCards;
            return (
              <div className={styles.promptActionsWrap}>
                {characterCards
                  ? // 武将牌面板:每张武将牌显示势力色底+武将名+技能列表
                    p.options.map((opt) => {
                      const cardData = characterCards[opt.value];
                      // 势力/势力色回退与座位卡共享 characterVisuals 的口径
                      const faction = fallbackFaction(cardData?.faction);
                      const factionColor = FACTION_BG[faction] || DEFAULT_FACTION_COLOR;
                      return (
                        <button
                          key={opt.value}
                          className={styles.chooseOptionCard}
                          style={{
                            background: `${factionColor  }20`,
                            borderColor: factionColor,
                          }}
                          onClick={() => send(skillId, 'respond', { option: opt.value })}
                        >
                          <span className={styles.chooseOptionCardName}>
                            {opt.label}
                          </span>
                          {cardData && (
                            <span className={styles.chooseOptionCardSkills}>
                              {cardData.skills.map(displaySkillName).join(' · ')}
                            </span>
                          )}
                        </button>
                      );
                    })
                  : // 普通选项按钮
                    p.options.map((opt) => (
                      <button
                        key={opt.value}
                        className={styles.promptBtnPrimary}
                        onClick={() => send(skillId, 'respond', { option: opt.value })}
                      >
                        {opt.label}
                      </button>
                    ))}
              </div>
            );
          }
          // chooseSuit 类 pending(反间:目标猜花色):四种花色各一个按钮。
          // 此前无此分支,落到下方「选高亮牌」提示 → 玩家只能超时走默认 ♠。
          if (pending.prompt.type === 'chooseSuit') {
            const suits = ['♠', '♥', '♣', '♦'] as const;
            return (
              <div className={styles.promptActions}>
                {suits.map((suit) => (
                  <button
                    key={suit}
                    className={styles.promptBtnPrimary}
                    onClick={() => send(skillId, 'respond', { suit })}
                  >
                    {suit}
                  </button>
                ))}
              </div>
            );
          }
          // choosePlayer 类 pending(流离/奋威/突袭/激将 等):渲染候选目标按钮。
          // 单选(max===1)点击即发;多选(max>1)累积后确认。candidates 由引擎投影层注入。
          // 同时发 target(首个)与 targets(数组)以兼容各技能 respond 的 param 读取契约。
          if (pending.prompt.type === 'choosePlayer') {
            const p = pending.prompt;
            // 与无头枚举同源:优先投影 candidates,缺省按 filter 过滤存活玩家。
            // 候选与座位名由壳按当前 view 算好后投影进来(impl 不读 view)。
            const candidates = chooseCandidates;
            const names = playerNames;
            const max = p.max ?? 1;
            const min = p.min ?? 1;
            if (max <= 1) {
              return (
                <div className={styles.promptActionsWrap}>
                  {candidates.length === 0 && <NoCandidatesHint />}
                  {candidates.map((t) => (
                    <CandidateButton
                      key={t}
                      seatIdx={t}
                      playerName={names[t]}
                      onClick={() => send(skillId, 'respond', singleTargetParams(t))}
                    />
                  ))}
                  {min === 0 && (
                    <SkipChoiceButton onSkip={() => send(skillId, 'respond', { targets: [] })} />
                  )}
                </div>
              );
            }
            const toggle = (t: number) =>
              setMultiSelect((prev) =>
                prev.includes(t)
                  ? prev.filter((x) => x !== t)
                  : prev.length < max
                    ? [...prev, t]
                    : prev,
              );
            const canConfirm = multiSelect.length >= min && multiSelect.length <= max;
            return (
              <div className={styles.promptActionsWrap}>
                {candidates.length === 0 && <NoCandidatesHint />}
                {candidates.map((t) => (
                  <CandidateButton
                    key={t}
                    seatIdx={t}
                    playerName={names[t]}
                    selected={multiSelect.includes(t)}
                    onClick={() => toggle(t)}
                  />
                ))}
                <button
                  className={canConfirm ? styles.promptBtnPrimary : styles.promptBtnDisabled}
                  disabled={!canConfirm}
                  onClick={() => canConfirm && send(skillId, 'respond', { targets: multiSelect })}
                >
                  确认({multiSelect.length}/{max})
                </button>
                {min === 0 && (
                  <SkipChoiceButton onSkip={() => send(skillId, 'respond', { targets: [] })} />
                )}
              </div>
            );
          }
          // useCard / useCardAndTarget 类 pending:手牌/装备区对可回应的牌高亮。改为「先选牌再点打出」两步式
          // (避免误触直接出牌),出牌/不回应按钮在下方统一操作区(actionBar),此处仅显示文案提示。
          // useCardAndTarget(借刀杀人/出杀)还需选目标座次,提示文案区分。
          // 计数走 respondCandidateCountOf 单一口径(含装备区候选,界鬼才只持装备候选时
          // 不误报 0);null(无 filter 的非卡牌回应)按 0 处理,与 CenterActionBar 同值。
          const respondableCount = respondCandidateCount ?? 0;
          const needsTarget = pending.prompt.type === 'useCardAndTarget';
          return (
            <div className={styles.promptActions}>
              <span className={styles.promptDescInline}>
                {respondableCount > 0
                  ? needsTarget
                    ? `选择高亮的牌（共 ${respondableCount} 张可选），再选目标，点「打出」确认；或点「交出武器」跳过`
                    : `选择高亮的牌（共 ${respondableCount} 张可选），再点「打出」确认，或点「不回应」跳过`
                  : cardlessRescue.length > 0
                    ? '当前没有可出的牌回应，可使用下列技能救援，或点「不回应」跳过'
                    : '当前没有可出的牌回应，点「不回应」跳过'}
              </span>
              {/* 求桃无牌型救援(界醇醪 移醇当酒):不选牌,直接发空 params */}
              {cardlessRescue.map((b) => (
                <button
                  key={b.skillId}
                  className={styles.promptBtnPrimary}
                  onClick={() => send(b.skillId, 'respond', {})}
                >
                  {b.label}
                </button>
              ))}
            </div>
          );
        })()
      ) : (
        <div className={styles.waitingHint}>等待 {perspectiveName} 回应...</div>
      )}
    </div>
  );
}

// ─── 壳内派生(view 相关计算全部留在壳,impl 不读 view)────────────────────────

/**
 * 无懈可击提示文案。
 * 引擎构造的 prompt.title 是固定「是否打出无懈可击?」;前端补充
 * 「抵消 <对 P_n 的 锦囊名>」,让玩家清楚抵消的是谁的什么牌。
 * cancelTarget 来自 atom(广播型 请求回应 requestType='无懈可击');
 * 锦囊名从处理区查 card.name;名取自 view.players 中 index===cancelTarget 的玩家。
 */
function computeWuxieHint(view: GameView, pending: PendingView): string | undefined {
  const atom = pending.atom as { type?: string; requestType?: string; cancelTarget?: number };
  if (atom.type !== '请求回应' || atom.requestType !== '无懈可击') return undefined;
  const cancelTarget = atom.cancelTarget;
  if (typeof cancelTarget !== 'number' || cancelTarget < 0) return undefined;
  const targetName = view.players.find((p) => p.index === cancelTarget)?.name ?? `P${cancelTarget}`;
  // 处理区锦囊名(排除闪等响牌):取第一张非闪、非杀、无懈可击的牌当作锦囊。
  const procIds = view.zones?.processing ?? [];
  const candidate = procIds
    .map((id) => view.cardMap[id])
    .filter((c): c is Card => !!c)
    .find((c) => c.name !== '闪' && c.name !== '杀' && c.name !== '无懈可击');
  const trickName = candidate?.name ?? '锦囊';
  return `抵消 对 ${targetName} 的 ${trickName}`;
}

/** processingPicks 内容比较:全量候选牌(逐字段)+ 被选走映射(逐条目)。 */
function processingPicksEqual(
  a: ProcessingPickState | null | undefined,
  b: ProcessingPickState | null | undefined,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  if (a.allCards.length !== b.allCards.length) return false;
  for (let i = 0; i < a.allCards.length; i += 1) {
    const x = a.allCards[i];
    const y = b.allCards[i];
    if (x.cardId !== y.cardId || x.cardName !== y.cardName || x.suit !== y.suit || x.rank !== y.rank) {
      return false;
    }
  }
  if (a.pickedBy.size !== b.pickedBy.size) return false;
  for (const [cardId, picker] of a.pickedBy) {
    if (b.pickedBy.get(cardId) !== picker) return false;
  }
  return true;
}

/** autoSkipPrefs 内容比较:只读 optInSkip 映射(键集合 + 值)。 */
function optInSkipEqual(a: AutoSkipPrefs | undefined, b: AutoSkipPrefs | undefined): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  const aKeys = Object.keys(a.optInSkip);
  const bKeys = Object.keys(b.optInSkip);
  if (aKeys.length !== bKeys.length) return false;
  return aKeys.every((k) => a.optInSkip[k] === b.optInSkip[k]);
}

// ─── memo 化 ────────────────────────────────────────────────────────────────
// 等待回应区在「有 pending」期间常驻,期间会收到大量无关事件(他人回应、动画帧、
// 视��切换)→ 每次都重渲染 prompt 面板。comparator 按「渲染实际读取的字段」比较:
//
//   · pending:按**引用**比。引擎侧 pending 只被整体替换、从不原地改
//     (见 utils/viewMaintenance.ts),引用不变 ⇒ 内容不变 ⇒ 渲染结果不变;
//     引用变化(新 prompt)必然触发重渲染。
//   · pendingRespondInfo:只读 skillId → 比该字段。
//   · processingPicks:全量候选牌逐字段 + 被选走映射逐条目。
//   · autoSkipPrefs:只读 optInSkip 映射。
//   · chooseCandidates / playerNames:壳按当前 view 算好后投影 → 比内容(顺序敏感)。
//   · 其余:primitive / handler 引用比。
//
// 比较器不导出:正确性由 DOM 行为级守门测试保证(见 tests/client/awaiting-prompt.test.tsx)。

/** memo:等待回应区只在「面板实际会变」时重渲染。 */
function awaitingPromptPropsEqual(
  prev: AwaitingPromptImplProps,
  next: AwaitingPromptImplProps,
): boolean {
  if (
    prev.pending !== next.pending ||
    prev.broadcastSkipped !== next.broadcastSkipped ||
    prev.respondCandidateCount !== next.respondCandidateCount ||
    prev.canOperate !== next.canOperate ||
    prev.perspectiveName !== next.perspectiveName ||
    prev.send !== next.send ||
    prev.onToggleAutoSkip !== next.onToggleAutoSkip ||
    prev.wuxieHint !== next.wuxieHint
  ) {
    return false;
  }
  if (
    (prev.pendingRespondInfo?.skillId ?? null) !== (next.pendingRespondInfo?.skillId ?? null)
  ) {
    return false;
  }
  if (!processingPicksEqual(prev.processingPicks, next.processingPicks)) return false;
  if (!optInSkipEqual(prev.autoSkipPrefs, next.autoSkipPrefs)) return false;
  if (!shallowArrayEqual(prev.chooseCandidates, next.chooseCandidates)) return false;
  if (!shallowArrayEqual(prev.playerNames, next.playerNames)) return false;
  if (!rescueButtonsEqual(prev.cardlessRescue, next.cardlessRescue)) return false;
  return true;
}

const AwaitingPromptMemo = memo(AwaitingPromptImpl, awaitingPromptPropsEqual);

/** context 消费壳:从 GameViewCtx 取 canOperate/perspectiveName/send 投影给 memo impl;
 *  按当前 view 算好 wuxieHint / chooseCandidates / playerNames / cardlessRescue 一并投影。 */
export function AwaitingPrompt(props: AwaitingPromptProps) {
  const { view, perspectiveIdx, canOperate, perspectiveName, send } = useGameView();
  const { pending, pendingRespondInfo } = props;
  const wuxieHint = computeWuxieHint(view, pending);
  const chooseCandidates =
    pending.prompt.type === 'choosePlayer' ? choosePlayerCandidates(view, pending.prompt) : [];
  const playerNames = view.players.map((p) => p.name);
  // 求桃无牌型救援(界醇醪):activeWhen 读当前 view 的 marks 判醇数是否足够,
  // 壳求值后投影成内容可比的按钮列表(impl 不读 view/activeWhen)。
  const cardlessRescue: RescueButton[] =
    (pending.prompt.type === 'useCard' || pending.prompt.type === 'useCardAndTarget') &&
    pendingRespondInfo?.cardlessRescueActions?.length
      ? pendingRespondInfo.cardlessRescueActions
          .filter((a) => isActiveAction(a, { view, perspectiveIdx }))
          .map((a) => ({ skillId: a.skillId, label: a.label }))
      : [];
  return (
    <AwaitingPromptMemo
      {...props}
      canOperate={canOperate}
      perspectiveName={perspectiveName}
      send={send}
      wuxieHint={wuxieHint}
      chooseCandidates={chooseCandidates}
      playerNames={playerNames}
      cardlessRescue={cardlessRescue}
    />
  );
}

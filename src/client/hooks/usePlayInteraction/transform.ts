// src/client/hooks/usePlayInteraction/transform.ts
// 转化技交互子 hook(从 usePlayInteraction.ts 拆出,纯结构搬运)。
// 职责:
//   - 转化模式状态 transformMode(武圣/丈八蛇矛/龙胆…进入后的选牌模式)
//     + 自动取消 effect(转化条件不再满足时退出,避免玩家卡死)
//   - 转化方向派生 transformWrapperName(由**当前选中的牌**决定,多向转化技不钉死方向)
//   - 模式内点牌 / 全选 / 反选 / 取消
//   - 转化提交 handleTransformPlay(回应路径 R.respond + 自由出牌路径 R.use,
//     均带 preceding transform)与提交派生 transformSubmit
//
// 拆成两个 hook 的原因(真实交叉耦合的解法,非可选):转化方向 transformWrapperName
// 参与外壳的 selectedUseAction → playRules/selectedActive 派生(产出牌的目标语义与
// active 门),而提交逻辑又消费这两个派生量。单向数据流要求:
//   useTransformMode(状态+方向)→ 外壳派生 → useTransformSubmit(提交)。
// 两者的调用顺序由外壳保证(mode 在前、submit 在派生之后)。
//
// 模式的**进入**不在此处:入口在外壳 handleSkillAction 的 useCard/useCardAndTarget
// transform 分支(经 setTransformMode 注入,构造逻辑随 switch 分支留在外壳)。

import { useCallback, useEffect, useMemo, useState, type Dispatch, type SetStateAction } from 'react';
import type {
  Card,
  CardWrapper,
  EquipSlot,
  GameView,
  TargetFilter,
} from '../../../engine/types';
import type { SkillActionDef } from '../../skillActionRegistry';
import type { PlayRules } from '../../../gameview/gameViewHelpers';
import {
  buildTransformSubmitMessage,
  isActiveAction,
  materialPoolCardsFrom,
  materialZoneAllows,
  producedNameOf,
  resolveOwnCard,
} from '../../../gameview/gameViewHelpers';
import { useEventCallback } from '../useEventCallback';
import type { PlaySend } from './common';
import { transformEntry, type ActionIndex } from './actionIndex';
import { invertOrdered, selectAllOrdered, toggleOrderedFifo } from './orderedSelection';

/** 转化模式:点转化技能(武圣/丈八蛇矛)后进入此模式,匹配卡牌显示为转化后的牌 */
export interface TransformMode {
  skillId: string;
  actionType: string;
  cardFilter: (c: Card) => boolean;
  /** 原料区域声明(来自 prompt.cardFilter.zones,如解围 ['装备']):声明后只有这些区域的牌
   *  可作原料(候选/点选/选牌按钮与无头枚举 materialPoolCards 同判据);缺省 = 旧行为。 */
  zones?: ReadonlyArray<'手牌' | '装备'>;
  /** 多卡转化的组合约束(来自 prompt.cardFilter.comboFilter,如 乱击 两张同花色)。
   *  单卡 filter 表达不了「两张牌之间」的约束;缺了它玩家能选中非法组合并提交,
   *  引擎 validate 拒绝(点了没反应)。 */
  comboFilter?: (cards: Card[]) => boolean;
  wrapperName: string;
  /** 选牌数量范围(来自 cardFilter.min/max),单卡转化=1..1 */
  minCards: number;
  maxCards: number;
  /** 多卡模式下选中的卡 id 列表(单卡模式用 selectedCardId) */
  selectedCardIds: string[];
  /** 转化牌的目标过滤;max>=1 需选目标(丈八蛇矛→杀),max=0 为 AOE 无需选目标(乱击→万箭齐发) */
  targetFilter?: TargetFilter;
  /** 技能声明的转化回调(原卡 → 产出牌名)。方向必须由**当前选中的牌**决定:
   *  多向转化技(龙胆 杀↔闪 / 界龙胆 杀/闪/酒/桃)按进入模式时手牌里第一张匹配牌
   *  钉死方向,会让另一方向的主 action 不存在(按钮消失)或方向不符(引擎拒)。 */
  transform?: (card: Card) => CardWrapper;
}

export interface TransformModeParams {
  view: GameView;
  perspectiveIdx: number;
  perspectiveHand: Card[];
  perspectiveEquipment: Partial<Record<EquipSlot, string>>;
  /** 当前视角玩家的技能 actions(自动取消 effect 查 active 用) */
  skillActions: SkillActionDef[];
  /** 外壳单卡转化模式下选中的原料牌 id */
  selectedCardId: string | null;
  /** 外壳出牌选中态 setter(模式内点牌/取消时联动清空/切换) */
  setSelectedCardId: Dispatch<SetStateAction<string | null>>;
  setSelectedTarget: Dispatch<SetStateAction<string | null>>;
}

export interface TransformModeInteraction {
  transformMode: TransformMode | null;
  /** 模式注入(外壳 handleSkillAction 的 transform 分支构造 TransformMode 后进入) */
  setTransformMode: Dispatch<SetStateAction<TransformMode | null>>;
  /** 当前转化方向的产出牌名(由选中的牌决定;未选牌时为进入模式时的样本名)。
   *  按钮文案与主 action 查找都用它——多向转化技的方向必须跟随选牌。 */
  transformWrapperName: string | null;
  /** 转化模式内点牌(外壳 handleCardClick 的转化分支,已判 canOperate/回合或回应上下文) */
  handleModeCardClick: (card: Card) => void;
  /** 多卡转化:全选(截断到 maxCards) */
  handleTransformSelectAll: () => void;
  /** 多卡转化:反选(超 maxCards 时按 FIFO 取尾部) */
  handleTransformInvert: () => void;
  cancelTransform: () => void;
  /** 当前转化模式下可点的装备区原料 cardId(内容可比、已排序;非转化模式为 null)。
   *  EquipColumn 据此把装备区原料渲染成可点(pick 候选),判据与无头枚举
   *  materialPoolCardsFrom 同源:声明 zones=['装备'] 或旧兜底(手牌匹配不足)时命中。 */
  transformEquipCandidateIds: readonly string[] | null;
  /** 当前转化模式下已选中的装备区原料 cardId(内容可比、已排序;仅高亮用)。 */
  transformSelectedEquipIds: readonly string[];
}

export function useTransformMode(p: TransformModeParams): TransformModeInteraction {
  const {
    view,
    perspectiveIdx,
    perspectiveHand,
    perspectiveEquipment,
    skillActions,
    selectedCardId,
    setSelectedCardId,
    setSelectedTarget,
  } = p;

  const [transformMode, setTransformMode] = useState<TransformMode | null>(null);

  /** 一张原料牌所在区域(手牌/装备区);两边都不在 → undefined。 */
  const materialZoneOf = useCallback(
    (cardId: string): '手牌' | '装备' | undefined =>
      perspectiveHand.some((c) => c.id === cardId)
        ? '手牌'
        : Object.values(perspectiveEquipment ?? {}).some((id) => id === cardId)
          ? '装备'
          : undefined,
    [perspectiveHand, perspectiveEquipment],
  );
  /** 牌是否落在声明的原料区域内(未声明 zones → 恒真:旧行为;与无头枚举同一判据)。 */
  const zoneAllowsCard = useCallback(
    (zones: ReadonlyArray<'手牌' | '装备'> | undefined, cardId: string) =>
      !zones || materialZoneAllows(zones, materialZoneOf(cardId) ?? '手牌'),
    [materialZoneOf],
  );

  // 转化模式自动取消:转化条件(回合/装备/手牌)随 view 变化可能不再满足
  // (如出牌阶段超时回合结束、丈八蛇矛被卸下、手牌不足)。此时若仍停留在转化模式,
  // 玩家会卡在无法提交的 UI。监听 transformMode 对应 action 的 active 状态,
  // 不再 active(或技能已卸载/视角切换)时自动退出转化模式。
  useEffect(() => {
    if (!transformMode) return;
    const action = skillActions.find(
      (a) => a.skillId === transformMode.skillId && a.actionType === transformMode.actionType,
    );
    if (!action || !isActiveAction(action, { view, perspectiveIdx })) {
      setTransformMode(null);
      setSelectedCardId(null);
      setSelectedTarget(null);
    }
  }, [transformMode, view, perspectiveIdx, skillActions, setSelectedCardId, setSelectedTarget]);

  // 转化方向 = 当前选中牌的产出牌名(而非进入模式时手牌里第一张匹配牌的产出名)。
  // 未选牌时回退到进入模式时的样本名(仅用于按钮文案占位)。
  // 方向求值与无头枚举共享 producedNameOf;原料解析(手牌∪装备区)共享 resolveOwnCard。
  const transformWrapperName = (() => {
    if (!transformMode) return null;
    const ids =
      transformMode.minCards > 1
        ? transformMode.selectedCardIds
        : selectedCardId
          ? [selectedCardId]
          : [];
    if (ids.length === 0 || !transformMode.transform) return transformMode.wrapperName;
    const card = resolveOwnCard(perspectiveHand, perspectiveEquipment, view.cardMap, ids[0]);
    if (!card || !transformMode.cardFilter(card) || !zoneAllowsCard(transformMode.zones, card.id)) {
      return transformMode.wrapperName;
    }
    return producedNameOf(transformMode.transform, card);
  })();

  /** 转化模式内点牌(外壳 handleCardClick 的转化分支原样搬入;转化优先于回应拦截:
   *  玩家主动进入转化模式,包括被询问杀时武圣转化杀打出)。
   *  多卡模式 toggle selectedCardIds(FIFO);单卡模式切换 selectedCardId。 */
  const handleModeCardClick = useCallback(
    (card: Card) => {
      if (!transformMode) return;
      if (!transformMode.cardFilter(card)) return;
      if (!zoneAllowsCard(transformMode.zones, card.id)) return;
      if (transformMode.minCards > 1) {
        setSelectedCardId(null);
        setTransformMode(
          (prev) =>
            prev && {
              ...prev,
              selectedCardIds: toggleOrderedFifo(prev.selectedCardIds, card.id, prev.maxCards),
            },
        );
        setSelectedTarget(null);
      } else {
        if (selectedCardId === card.id) {
          setSelectedCardId(null);
          setSelectedTarget(null);
        } else {
          setSelectedCardId(card.id);
          setSelectedTarget(null);
        }
      }
    },
    [transformMode, selectedCardId, setSelectedCardId, setSelectedTarget, zoneAllowsCard],
  );

  const handleTransformSelectAllImpl = useCallback(() => {
    setTransformMode((prev) => {
      if (!prev) return prev;
      // 声明原料区域不含手牌(如解围 ['装备'])时手牌无候选:与其同源(materialZoneAllows)
      const candidates = materialZoneAllows(prev.zones, '手牌')
        ? perspectiveHand.filter(prev.cardFilter)
        : [];
      // 有组合约束(乱击:两张同花色)时选出一组**满足约束**的组合,
      // 否则「全选」会选中前 maxCards 张(可能不同花色)→ 提交被拦。
      if (prev.comboFilter) {
        for (let i = 0; i < candidates.length; i++) {
          for (let j = i + 1; j < candidates.length; j++) {
            if (prev.comboFilter([candidates[i], candidates[j]])) {
              return { ...prev, selectedCardIds: [candidates[i].id, candidates[j].id] };
            }
          }
        }
      }
      return {
        ...prev,
        selectedCardIds: selectAllOrdered(
          candidates.map((c) => c.id),
          prev.maxCards,
        ),
      };
    });
  }, [perspectiveHand]);
  const handleTransformSelectAll = useEventCallback(handleTransformSelectAllImpl);

  const handleTransformInvertImpl = useCallback(() => {
    setTransformMode((prev) => {
      if (!prev) return prev;
      const candidates = (
        materialZoneAllows(prev.zones, '手牌') ? perspectiveHand.filter(prev.cardFilter) : []
      ).map((c) => c.id);
      return {
        ...prev,
        selectedCardIds: invertOrdered(candidates, prev.selectedCardIds, prev.maxCards),
      };
    });
  }, [perspectiveHand]);
  const handleTransformInvert = useEventCallback(handleTransformInvertImpl);

  const cancelTransform = useCallback(() => {
    setTransformMode(null);
    setSelectedCardId(null);
    setSelectedTarget(null);
  }, [setSelectedCardId, setSelectedTarget]);

  // 装备区原料候选(EquipColumn 的 clickable 唯一判据):与无头枚举共享
  // materialPoolCardsFrom——声明 zones 时严格取声明区域,未声明走旧兜底(手牌匹配
  // 不足 minCards 时才并入装备区);返回的 id 数组排序后内容可比(EquipColumn memo
  // comparator 按内容比较,不依赖引用)。非转化模式返回 null,供 EquipColumn 区分
  // 「非转化模式」与「转化模式但装备区无候选(如纯手牌技)」。
  const transformEquipCandidateIds = useMemo<readonly string[] | null>(() => {
    if (!transformMode) return null;
    const equipIds = new Set(
      Object.values(perspectiveEquipment ?? {}).filter((id): id is string => typeof id === 'string'),
    );
    const ids = materialPoolCardsFrom(
      perspectiveHand,
      perspectiveEquipment,
      view.cardMap,
      transformMode.cardFilter,
      transformMode.minCards,
      transformMode.zones,
    )
      .filter((c) => equipIds.has(c.id))
      .map((c) => c.id);
    ids.sort();
    return ids;
  }, [
    transformMode,
    perspectiveHand,
    perspectiveEquipment,
    view.cardMap,
  ]);

  const transformSelectedEquipIds = useMemo<readonly string[]>(() => {
    if (!transformMode) return [];
    const equipIds = new Set(
      Object.values(perspectiveEquipment ?? {}).filter((id): id is string => typeof id === 'string'),
    );
    const selected =
      transformMode.minCards > 1
        ? transformMode.selectedCardIds
        : selectedCardId
          ? [selectedCardId]
          : [];
    const ids = selected.filter((id) => equipIds.has(id));
    ids.sort();
    return ids;
  }, [transformMode, selectedCardId, perspectiveEquipment]);

  return {
    transformMode,
    setTransformMode,
    transformWrapperName,
    handleModeCardClick,
    handleTransformSelectAll,
    handleTransformInvert,
    cancelTransform,
    transformEquipCandidateIds,
    transformSelectedEquipIds,
  };
}

/** 转化提交的产出牌是否需手选目标(handleTransformPlay 与 transformSubmit 共用,
 *  原两处逐字重复、后者多一层 !isRespondTransformContext 包装):
 *  回应路径(isRespondPath,R.respond 无目标)恒不需;产出牌 use action 的目标语义
 *  (playRules:酒无目标/桃 selfTarget/杀选目标)优先;无 playRules(产出牌无注册
 *  use action)回退 transform 自身声明的 targetFilter;再无则视为需目标。 */
function producedNeedsManualTarget(
  playRules: PlayRules | null,
  transformMode: TransformMode,
  isRespondPath = false,
): boolean {
  if (isRespondPath) return false;
  return playRules
    ? playRules.needsTarget && !playRules.selfTarget
    : transformMode.targetFilter
      ? transformMode.targetFilter.max >= 1
      : true;
}

export interface TransformSubmitParams {
  /** 动作索引(转化条目:原料集合法 / 目标候选 / 回应路径可用性唯一来源) */
  actionIndex: ActionIndex;
  transformMode: TransformMode | null;
  setTransformMode: Dispatch<SetStateAction<TransformMode | null>>;
  transformWrapperName: string | null;
  perspectiveIdx: number;
  /** 外壳按产出牌 use action 求值的派生量(目标语义) */
  playRules: PlayRules | null;
  /** 外壳单卡转化模式下选中的原料牌 id */
  selectedCardId: string | null;
  selectedTarget: string | null;
  /** distribute 激活时转化提交按钮不可用(与 CenterActionBar 同源) */
  isDistributeActive: boolean;
  /** 转化技回应上下文:pending 请求的牌名 = 转化后牌名 → 走 R.respond 路径 */
  isRespondTransformContext: boolean;
  /** 回应窗口请求的牌名(询问X → X / 请求回应 'R/...' → R) */
  pendingRequestedName: string | null;
  send: PlaySend;
  nameToIndex: (name: string) => number;
  setSelectedCardId: Dispatch<SetStateAction<string | null>>;
  setSelectedTarget: Dispatch<SetStateAction<string | null>>;
}

export interface TransformSubmitInteraction {
  handleTransformPlay: (targetName: string) => void;
  /** 转化提交派生(与 CenterActionBar「使用」按钮同源,Enter 快捷键复用) */
  transformSubmit: { needsTarget: boolean; canSubmit: boolean } | null;
}

export function useTransformSubmit(p: TransformSubmitParams): TransformSubmitInteraction {
  const {
    actionIndex,
    transformMode,
    setTransformMode,
    transformWrapperName,
    perspectiveIdx,
    playRules,
    selectedCardId,
    selectedTarget,
    isDistributeActive,
    isRespondTransformContext,
    pendingRequestedName,
    send,
    nameToIndex,
    setSelectedCardId,
    setSelectedTarget,
  } = p;

  // 原料选中集(单卡转化 = 选中牌;多卡转化 = FIFO 集合)与回应/出牌路径,
  // 提交与派生共用。合法性全部由枚举条目决定:原料数量 / 组合约束(comboFilter) /
  // 产出牌门(产出牌无 use 入口或未激活 → 无条目) / 回应路径(请求牌名 = 产出牌名
  // 时才有 respond 条目)。
  const materialIds = useMemo(
    () =>
      transformMode && transformMode.minCards > 1
        ? transformMode.selectedCardIds
        : selectedCardId
          ? [selectedCardId]
          : [],
    [transformMode, selectedCardId],
  );
  const respondPath =
    !!transformMode &&
    isRespondTransformContext &&
    transformWrapperName !== null &&
    transformWrapperName === pendingRequestedName;
  const submitEntry =
    transformMode && transformWrapperName && materialIds.length > 0
      ? transformEntry(actionIndex, transformMode, respondPath ? 'respond' : 'use', materialIds)
      : undefined;

  const handleTransformPlayImpl = useCallback(
    (targetName: string) => {
      if (!transformMode) return;
      if (!transformWrapperName) return;
      const entry = submitEntry;
      if (!entry) return; // 原料不构成合法转化条目(数量/组合/产出牌门/回应路径)
      // 目标语义由产出牌自己的 use action 决定(playRules 来自 selectedUseAction):
      // 酒(useCard,无目标)/桃(selfTarget,自动以自己为目标)/杀(攻击范围内选目标)。
      const needsManualTarget = producedNeedsManualTarget(playRules, transformMode, isRespondTransformContext);
      const idx = needsManualTarget ? nameToIndex(targetName) : -1;
      if (needsManualTarget && (idx < 0 || !entry.action.validTargets.includes(idx))) return;
      const common = {
        wrapperName: transformWrapperName,
        ownerId: perspectiveIdx,
        skillId: transformMode.skillId,
        transformActionType: transformMode.actionType,
      };
      // 主消息装配(与无头枚举共享 buildTransformSubmitMessage;目标由玩家点选,
      // 故用 targetIdx 而非枚举条目的预填 targets):
      const message = respondPath
        ? buildTransformSubmitMessage({ ...common, actionType: 'respond', materialIds })
        : buildTransformSubmitMessage({
            ...common,
            actionType: 'use',
            materialIds,
            selfTarget: !!playRules?.selfTarget,
            ...(needsManualTarget ? { targetIdx: idx } : {}),
          });
      send(message.skillId, message.actionType, message.params, message.preceding);
      // 提交成功的统一收尾:退出转化模式 + 清空选中的牌/目标
      setTransformMode(null);
      setSelectedCardId(null);
      setSelectedTarget(null);
    },
    [
      transformMode,
      transformWrapperName,
      submitEntry,
      respondPath,
      isRespondTransformContext,
      perspectiveIdx,
      materialIds,
      nameToIndex,
      playRules,
      send,
      setTransformMode,
      setSelectedCardId,
      setSelectedTarget,
    ],
  );
  /** 引用恒定 + 调用最新闭包:memo impl(CenterActionBar)按引用收下该回调。 */
  const handleTransformPlay = useEventCallback(handleTransformPlayImpl);

  // ─── 提交派生(与 CenterActionBar 按钮 enabled 同源;Enter 快捷键复用)───
  // 可提交 = 枚举条目存在(原料数量/组合约束/产出牌门/回应路径)且(若需手选目标)
  // 目标在条目的 validTargets 内。memo:同一转化状态下的重渲染不产出新对象。
  const transformSubmit = useMemo(() => {
    if (!transformMode || isDistributeActive) return null;
    // 目标语义由产出牌的 use action 决定(酒无目标 / 桃 selfTarget / 杀 选目标);
    // 判据与 handleTransformPlay 共享 producedNeedsManualTarget
    const needsTarget = producedNeedsManualTarget(playRules, transformMode, isRespondTransformContext);
    const idx = needsTarget && selectedTarget ? nameToIndex(selectedTarget) : -1;
    const canSubmit =
      !!submitEntry &&
      (!needsTarget || (idx >= 0 && submitEntry.action.validTargets.includes(idx)));
    return { needsTarget, canSubmit };
  }, [
    transformMode,
    isDistributeActive,
    playRules,
    isRespondTransformContext,
    selectedTarget,
    nameToIndex,
    submitEntry,
  ]);

  return { handleTransformPlay, transformSubmit };
}

// src/engine/flows/pick-card-panel.ts
// 选牌面板公共逻辑:过河拆桥(弃置)/顺手牵羊(获得)/反馈(获得) 等 15+ 处共用。
//
// 各处的交互同构:弹 pickTargetCard pending,使用者从目标区域(装备/判定/手牌)选一张牌。
//   - 装备/判定:明牌可见,直接选 cardId
//   - 手牌:盲选第 K 张(牌背位置博弈),面板打开时追加手牌顺序快照保证重放确定性
// 分层:
//   - askPickTargetCard(底层):弹面板并解析为选中 cardId(不执行转移),供
//     需要自定义后续动作的调用方使用(鞬出族目标自选自弃、解围选移动源牌)。
//   - runPickTargetCardPanel(薄封装):discard=弃置所选牌(过河拆桥)、
//     obtain=获得所选牌(顺手牵羊/反馈)。
//
// 装备保护(界奇才)已解耦:本模块不再 import 界奇才,面板始终展示全部装备;
// 界奇才通过 before-hook 拦截「请求回应」atom,在 toViewEvents 前过滤 prompt.equipment
// 中的受保护装备(见 skills/界奇才.ts)。askPickTargetCard 在 applyAtom 后回读
// (可能被过滤后的)prompt.equipment 重算默认选择,避免超时 fallback 命中受保护装备。
import type { GameState, Json } from '../types';
import { applyAtom } from '../core/apply';
import { discardJudgeZoneCard, obtainJudgeZoneCard } from '../core/judge-zone';
import { pickResultOf } from '../rules/vars-keys';
import { TIMEOUT_SEC } from '../util/timeouts';

/** 把目标手牌的当前顺序作为「设置手牌顺序」条目追加到 actionLog 末尾(面板打开时刻)。
 *  条目不是真实动作(从不 dispatch),只供 restore 重放时恢复目标 hand 顺序 → 后续盲选
 *  取 hand[K] 确定性正确。按时间线追加,而不是插到别的条目之前:restore 按时间戳顺序重放,
 *  这份快照恰在「面板打开」这一刻生效,之后到达的 respond(handIndex) 据此取牌。
 *  去重:日志最后一条已是同 target 且顺序相同的快照则跳过(两次面板之间没有新条目时不重复记录)。
 *  重放期间(restore 重放日志)不追加:顺序快照只来自被重放的条目,否则面板重执行会再记一份
 *  「尚未按快照重排」的顺序。 */
export function appendHandOrderEntry(state: GameState, target: number): void {
  if (state.replaying) return;
  const player = state.players[target];
  if (!player) return;
  const order = [...player.hand];
  if (order.length === 0) return;
  const log = state.actionLog;
  const last = log[log.length - 1];
  if (last?.message.actionType === '设置手牌顺序' && last.message.params.target === target) {
    const prevOrder = last.message.params.order as string[];
    if (
      Array.isArray(prevOrder) &&
      prevOrder.length === order.length &&
      prevOrder.every((id, i) => id === order[i])
    ) {
      return; // 顺序未变,跳过
    }
  }
  const baseSeq = state.seq;
  log.push({
    id: `order-${log.length}-${target}`,
    timestamp: state.clock.now() - state.startedAt,
    message: {
      skillId: '系统规则',
      actionType: '设置手牌顺序',
      ownerId: target,
      params: { target, order },
      baseSeq,
    },
    baseSeq,
  });
}

export type PickCardMode = 'discard' | 'obtain';

export interface PickTargetCardOptions {
  mode: PickCardMode;
  /** 请求回应的 requestType;前端 resolvePendingRespond 按 [/_] 分隔取首段作 skillId。
   *  需与对应技能 respond action 的 validate 检查一致。 */
  requestType: string;
  /** pickTargetCard 面板标题。 */
  title: string;
  /** 是否允许选判定区延时锦囊。过河拆桥/顺手牵羊=true(默认);
   *  反馈=false(经典规则仅手牌+装备,不含判定区)。 */
  includeJudge?: boolean;
}

/** askPickTargetCard 的选项(mode 可省略,timeoutFallback 可关)。 */
export interface AskPickTargetCardOptions {
  /** 面板 prompt.mode:'discard'(弃他人牌,过河拆桥族)会让界奇才 before-hook
   *  过滤目标的防具/宝物;省略时面板不带 mode——目标自选自弃(鞬出族:「其他角色
   *  弃置你装备区牌」不成立,保护不适用)与纯选牌(解围移动选源牌)不触发过滤。 */
  mode?: PickCardMode;
  requestType: string;
  title: string;
  includeJudge?: boolean;
  /** 超时是否兜底默认选择(明牌优先,否则手牌[0]);默认 true。
   *  解围选源牌传 false:超时视为未选(技能落空),与旧手写面板一致。 */
  timeoutFallback?: boolean;
}

/** 面板选中结果:zone + 已解析的实体 cardId(手牌盲选已按 handIndex 取到具体牌;
 *  装备/判定的 cardId 已校验在(可能被界奇才过滤后的)面板候选列表内)。 */
export interface PickTargetCardSelection {
  zone: 'equipment' | 'judge' | 'hand';
  cardId: string;
}

/** 底层选牌:弹 pickTargetCard 面板并解析选择,返回选中的牌(不执行任何转移)。
 *  含:手牌盲选 splice 顺序快照(重放确定性)、超时默认(明牌优先:装备→判定→手牌[0])、
 *  界奇才 before-hook 过滤后的默认选择重算。未选(超时无兜底)/所选无效返回 undefined。
 *  装备保护由界奇才 before-hook 在「请求回应」atom 上过滤,本函数不感知。 */
export async function askPickTargetCard(
  state: GameState,
  from: number,
  target: number,
  targetPlayer: GameState['players'][number],
  opts: AskPickTargetCardOptions,
): Promise<PickTargetCardSelection | undefined> {
  // 构建装备列表(明牌)。面板始终展示全部装备——discard 模式的装备保护
  // 由界奇才 before-hook 在请求回应 atom 上过滤(见 skills/界奇才.ts),本模块不感知。
  const equipment = Object.entries(targetPlayer.equipment)
    .filter(([, id]) => typeof id === 'string')
    .map(([slot, id]) => ({ slot, cardId: id, cardName: state.cardMap[id]?.name ?? '?' }));
  // 反馈(经典规则)仅可选手牌+装备,不含判定区;过河拆桥/顺手牵羊含判定区
  const judge =
    opts.includeJudge === false
      ? []
      : targetPlayer.pendingTricks.map((t) => ({
          cardId: t.card.id,
          cardName: t.card.name,
        }));
  const handCount = targetPlayer.hand.length;
  // 三个区域全空(例如目标在锦囊无懈窗口中被界谦逊「移出至暂存区」清空):
  // 不弹面板(否则 pickTargetCard pending 候选为空、无 skip 动作,所有客户端卡到超时),
  // 直接按「未选到牌」返回 undefined,由调用方正常收尾。
  if (equipment.length === 0 && judge.length === 0 && handCount === 0) return undefined;

  // 手牌存在时,追加顺序快照(重放确定性)
  if (handCount > 0) {
    appendHandOrderEntry(state, target);
  }

  // 超时默认选择:明牌优先(装备第一张→判定第一张),否则手牌[0]。
  // 界奇才 before-hook 可能就地过滤装备——重算兜底时以过滤后列表再走同一优先级链,
  // 故抽局部函数供「初始默认」与「过滤后重算」两处共用。
  const chooseDefaultZone = (equipList: Array<{ cardId: string }>): {
    zone: 'equipment' | 'judge' | 'hand';
    cardId?: string;
    handIndex?: number;
  } =>
    equipList.length > 0
      ? { zone: 'equipment', cardId: equipList[0].cardId }
      : judge.length > 0
        ? { zone: 'judge', cardId: judge[0].cardId }
        : { zone: 'hand', handIndex: 0 };
  const defaultZone = chooseDefaultZone(equipment);
  const hasTimeoutFallback = opts.timeoutFallback !== false;

  // 保留 atom 引用:before-hook(界奇才)会就地过滤 prompt.equipment,applyAtom 后回读
  const pickAtom = {
    type: '请求回应' as const,
    requestType: opts.requestType,
    target: from,
    prompt: {
      type: 'pickTargetCard' as const,
      ...(opts.mode === undefined ? {} : { mode: opts.mode }),
      title: opts.title,
      target,
      equipment,
      judge,
      handCount,
    },
    ...(hasTimeoutFallback
      ? { defaultChoice: defaultZone as unknown as Json }
      : {}),
    timeout: TIMEOUT_SEC.selectCardOrTarget,
  };
  const settled = await applyAtom(state, pickAtom);

  // 读取使用者选择:等待型 atom 的结果在返回值 result(respond 的 params;超时 / 跳过 /
  // execute 抛错 → null),形状不符与「未回应」同义(→ 兜底或「未选到」)。
  const result = pickResultOf(settled?.result);
  // 无兜底(解围选源牌):超时未回应 → 视为未选
  if (result === undefined && !hasTimeoutFallback) return undefined;

  // before-hook(界奇才)可能已就地过滤 prompt.equipment 中的受保护装备;
  // 若默认选择指向被过滤掉的装备,重算为过滤后列表的首项(或判定/手牌),
  // 避免超时 fallback 命中受保护装备。
  const filteredEquip = (pickAtom.prompt.equipment ?? []) as Array<{
    slot: string;
    cardId: string;
  }>;
  let fallback = defaultZone as { zone: string; cardId?: string; handIndex?: number };
  if (fallback.zone === 'equipment') {
    const stillThere = filteredEquip.some((e) => e.cardId === fallback.cardId);
    if (!stillThere) {
      fallback = chooseDefaultZone(filteredEquip);
    }
  }
  const zone = result?.zone ?? fallback.zone;

  if (zone === 'equipment') {
    const cardId = (result?.cardId ?? fallback.cardId) as string;
    // 校验:必须是被询问时(prompt,含界奇才 before-hook 过滤后)下发的候选之一。
    // 获得/弃置 atom 均不校验归属,异常客户端注入任意 cardId 会把他人手中的牌
    // 复制进自己手牌/弃牌堆,且可能绕过装备保护。
    if (!filteredEquip.some((e) => e.cardId === cardId)) return undefined;
    return { zone: 'equipment', cardId };
  }
  if (zone === 'judge') {
    const cardId = (result?.cardId ?? fallback.cardId) as string;
    // 校验:必须是面板下发的判定区候选(includeJudge=false 的面板候选为空,同 equipment 的
    // 候选校验),且仍在该角色判定区。
    if (!judge.some((j) => j.cardId === cardId)) return undefined;
    const trick = targetPlayer.pendingTricks.find((t) => t.card.id === cardId);
    if (!trick) return undefined;
    return { zone: 'judge', cardId };
  }
  // hand:盲选
  const handIndex = result?.handIndex ?? 0;
  const pickedCard = targetPlayer.hand[handIndex] ?? targetPlayer.hand[0];
  return pickedCard ? { zone: 'hand', cardId: pickedCard } : undefined;
}

/** 连续盲选多张牌的选项(界破军:选目标 1~X 张牌移出游戏)。
 *  不暴露目标手牌 cardId——面板只给手牌张数与装备/判定明牌;每次选择按面板打开时的
 *  手牌顺序快照解析 handIndex。 */
export interface AskPickTargetCardsOptions {
  requestType: string;
  title: string;
  /** 需要的张数(>0)。逐次弹 pickTargetCard,标题带 (step/count)。 */
  count: number;
  includeJudge?: boolean;
}

/** 连续盲选 count 张牌并返回按选择顺序的 cardId 列表(不执行任何转移)。
 *  - 手牌顺序快照只在第一次面板前追加一次(appendHandOrderEntry,重放确定性);
 *  - 已选中的牌从后续面板候选中剔除(handIndex 对应剩余手牌顺序);
 *  - 任一步超时/回应无效返回 undefined(整个技能放弃,不部分执行)。
 *  装备保护(界奇才)由调用方 prompt 不设 mode='discard' 避开,本函数不感知。 */
export async function askPickTargetCardMany(
  state: GameState,
  from: number,
  target: number,
  targetPlayer: GameState['players'][number],
  opts: AskPickTargetCardsOptions,
): Promise<string[] | undefined> {
  if (opts.count <= 0) return [];
  const handOrder = [...targetPlayer.hand];
  if (handOrder.length > 0) appendHandOrderEntry(state, target);
  const picked: string[] = [];
  const pickedSet = new Set<string>();
  for (let step = 0; step < opts.count; step++) {
    const equipment = Object.entries(targetPlayer.equipment)
      .filter(([, id]) => typeof id === 'string' && !pickedSet.has(id))
      .map(([slot, id]) => ({ slot, cardId: id, cardName: state.cardMap[id]?.name ?? '?' }));
    const judge =
      opts.includeJudge === true
        ? targetPlayer.pendingTricks
            .filter((t) => !pickedSet.has(t.card.id))
            .map((t) => ({ cardId: t.card.id, cardName: t.card.name }))
        : [];
    const unpickedHand = handOrder.filter((id) => !pickedSet.has(id));
    if (equipment.length === 0 && judge.length === 0 && unpickedHand.length === 0) {
      return undefined;
    }
    const response = await applyAtom(state, {
      type: '请求回应',
      requestType: opts.requestType,
      target: from,
      prompt: {
        type: 'pickTargetCard',
        title: opts.count > 1 ? `${opts.title}(${step + 1}/${opts.count})` : opts.title,
        target,
        equipment,
        judge,
        handCount: unpickedHand.length,
      },
      timeout: TIMEOUT_SEC.respondDefault,
    });
    const result = response?.result as
      | { zone?: unknown; cardId?: unknown; handIndex?: unknown }
      | null
      | undefined;
    if (!result) return undefined;
    let chosen: string | undefined;
    if (result.zone === 'equipment') {
      if (
        typeof result.cardId === 'string' &&
        !pickedSet.has(result.cardId) &&
        equipment.some((e) => e.cardId === result.cardId)
      ) {
        chosen = result.cardId;
      }
    } else if (result.zone === 'judge') {
      if (
        typeof result.cardId === 'string' &&
        !pickedSet.has(result.cardId) &&
        judge.some((j) => j.cardId === result.cardId)
      ) {
        chosen = result.cardId;
      }
    } else if (result.zone === 'hand') {
      const handIndex = result.handIndex;
      if (
        typeof handIndex === 'number' &&
        Number.isInteger(handIndex) &&
        handIndex >= 0 &&
        handIndex < unpickedHand.length
      ) {
        chosen = unpickedHand[handIndex];
      }
    }
    if (chosen === undefined) return undefined;
    picked.push(chosen);
    pickedSet.add(chosen);
  }
  return picked;
}

/** 弹 pickTargetCard 选牌面板,使用者(from)从目标区域选一张牌(弃置或获得)。
 *  - discard: 弃置选定牌(过河拆桥)
 *  - obtain:  获得选定牌(顺手牵羊/反馈)
 *  手牌盲选时 splice 手牌顺序(重放确定性);超时默认明牌优先(装备→判定)否则 hand[0]。
 *  装备保护由调用方的 before-hook(界奇才)在「请求回应」atom 上过滤,本函数不感知。 */
export async function runPickTargetCardPanel(
  state: GameState,
  from: number,
  target: number,
  targetPlayer: GameState['players'][number],
  opts: PickTargetCardOptions,
): Promise<void> {
  const obtain = opts.mode === 'obtain';
  const selection = await askPickTargetCard(state, from, target, targetPlayer, {
    mode: opts.mode,
    requestType: opts.requestType,
    title: opts.title,
    includeJudge: opts.includeJudge,
  });
  if (!selection) return;

  if (selection.zone === 'judge') {
    const trick = targetPlayer.pendingTricks.find((t) => t.card.id === selection.cardId);
    if (trick) {
      await applyAtom(state, { type: '移除延时锦囊', player: target, trickName: trick.name });
      // 判定区只持牌面快照,实体牌在使用时已入弃牌堆:按实体牌实际归属处置,
      // 不能直接 获得/弃置(会让同一张牌同时存在于弃牌堆与手牌,或弃牌堆出现两次)。
      if (obtain) {
        await obtainJudgeZoneCard(state, target, selection.cardId, from);
      } else {
        await discardJudgeZoneCard(state, target, selection.cardId);
      }
    }
    return;
  }
  // equipment 与 hand 的转移同构(两分支四行逐字相同,合并):
  //   obtain=获得(给 from);discard=弃置(由牌主 target 弃)。
  if (obtain) {
    await applyAtom(state, {
      type: '获得',
      player: from,
      cardId: selection.cardId,
      from: target,
    });
  } else {
    await applyAtom(state, { type: '弃置', player: target, cardIds: [selection.cardId] });
  }
}

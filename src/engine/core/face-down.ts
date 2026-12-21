// src/engine/core/face-down.ts — 暗置牌(面朝下)登记簿:cardId → 可见座次。
//
// 规则上「扣置 / 暂存(移出游戏)」的牌,真身只对登记的座次可见,其余视角连 cardId 都不得
// 拿到(cardId 形如「杀-♣6-92」,本身编码牌名与花色点数)。登记簿是引擎权威,存在
// state.localVars:随快照持久化、随 dispatch 回滚快照整体还原、重放时由 atom 重建。
//
// 写入方只有建立暗置状态的 atom(扣牌 / 拼点扣置 / 移出至暂存区);清除方是亮出
// (展示 / 拼点亮出)与离开暗置区的单点入口(pushToDiscardPile 重入弃牌堆 / 归还暂存牌)。
//
// 记录在「牌仍在登记区域 / 在登记可见座次的手牌里 / 是未落区的影子底牌(随 当作
// 替换成影子后暂离一切牌区)」时生效(activeFaceDown),进入非登记座次手牌或别的公开
// 牌区即失效——不必在所有出口逐一清理;重入弃牌堆的单点入口(pushToDiscardPile)与
// 归还暂存牌会清除记录,避免旧记录误伤再次面朝上进入同一区域的牌(见 isRecordActive)。
//
// 消费方:view/card-visibility.ts(isCardVisibleTo / visibleCardMap / hiddenCardIdsFor)与
// view/cardMapSync.ts(第 4 个脏来源)——同一规则;buildView 的处理区 / 帧牌区投影也按
// 同一规则过滤 cardId。
import type { Card, GameState, ZoneLoc } from '../types';

/** 登记簿的 localVars 键(引擎级键,只经本模块读写,别处不得写同值字面量)。 */
export const FACE_DOWN_RECORDS_KEY = '暗置牌/记录';

/** 暗置牌所在的区域(牌离开该区域后记录失效)。 */
export type FaceDownLocator =
  | { zone: '弃牌堆' }
  | { zone: '处理区' }
  | { zone: '暂存'; player: number; varsKey: string };

type FaceDownRecord = FaceDownLocator & { visibleTo: number[] };

type Registry = Record<string, FaceDownRecord>;

const EMPTY: ReadonlyMap<string, readonly number[]> = new Map();

const hasOwn = (obj: object, key: string): boolean =>
  Object.prototype.hasOwnProperty.call(obj, key);

function registry(state: GameState): Registry | undefined {
  return state.localVars[FACE_DOWN_RECORDS_KEY] as Registry | undefined;
}

function normalizeSeats(seats: readonly number[]): number[] {
  return [...new Set(seats)].sort((a, b) => a - b);
}

/** 登记 cardId 为暗置牌:真身只对 visibleTo 中的座次可见,直到牌离开 locator 所指区域
 *  或被亮出 / 归还。同牌旧记录被覆盖。 */
export function setFaceDown(
  state: GameState,
  cardId: string,
  visibleTo: readonly number[],
  locator: FaceDownLocator,
): void {
  let reg = registry(state);
  if (!reg) {
    reg = {};
    state.localVars[FACE_DOWN_RECORDS_KEY] = reg;
  }
  reg[cardId] = { ...locator, visibleTo: normalizeSeats(visibleTo) };
}

/** 清除 cardId 的暗置记录(亮出 / 归还 / 重入弃牌堆)。无记录时 no-op。 */
export function clearFaceDown(state: GameState, cardId: string): void {
  const reg = registry(state);
  if (!reg || !hasOwn(reg, cardId)) return;
  delete reg[cardId];
}

/** 牌是否仍在记录所指的区域。 */
function inLocator(state: GameState, cardId: string, locator: FaceDownLocator): boolean {
  if (locator.zone === '弃牌堆') return state.zones.discardPile.includes(cardId);
  if (locator.zone === '处理区') {
    if (state.zones.processing.includes(cardId)) return true;
    for (const frame of state.settlementStack) {
      if (frame.cards.includes(cardId)) return true;
    }
    return false;
  }
  const list = state.players[locator.player]?.vars[locator.varsKey];
  return Array.isArray(list) && list.includes(cardId);
}

/** 牌被哪个玩家持在手里(在任意玩家手牌里);没有则 undefined。 */
function handHolder(state: GameState, cardId: string): number | undefined {
  for (let i = 0; i < state.players.length; i++) {
    if (state.players[i].hand.includes(cardId)) return i;
  }
  return undefined;
}

/** 牌是否在任何可寻址牌区:弃牌堆 / 牌堆 / 处理区 / 结算帧 / 装备槽 / 暂存 vars 列表。
 *  都不在 = orphan(典型:转化技 当作 把原牌换成了影子卡,原牌暂不在任何牌区)。
 *  判定区延时锦囊的实体牌在弃牌堆(CLAUDE.md「判定区延时锦囊的实体牌归属」),已覆盖。 */
function inAnyZone(state: GameState, cardId: string): boolean {
  if (state.zones.discardPile.includes(cardId)) return true;
  if (state.zones.deck.includes(cardId)) return true;
  if (state.zones.processing.includes(cardId)) return true;
  for (const frame of state.settlementStack) {
    if (frame.cards.includes(cardId)) return true;
  }
  for (const player of state.players) {
    for (const equipped of Object.values(player.equipment)) {
      if (equipped === cardId) return true;
    }
    for (const value of Object.values(player.vars)) {
      if (Array.isArray(value) && value.includes(cardId)) return true;
    }
  }
  return false;
}

/** 记录是否生效:
 *  - 在登记可见座次的手牌里:生效(该座次本就看得见;如 蛊惑 扣牌回手后 当作 影子);
 *  - 在非登记座次的手牌里:失效(已获得这张牌的玩家必然看到牌面);
 *  - 仍在 locator 所指区域:生效;
 *  - 离开所有牌区的 orphan(转化影子卡的底牌):继续生效,直到 展示 / 重入弃牌堆 /
 *    归还 清除——否则底牌会以 orphan 条目出现在他人 cardMap/视图里;
 *  - 其余(进入了别的公开牌区):失效。 */
function isRecordActive(state: GameState, cardId: string, record: FaceDownRecord): boolean {
  const holder = handHolder(state, cardId);
  if (holder !== undefined) return record.visibleTo.includes(holder);
  if (inLocator(state, cardId, record)) return true;
  return !inAnyZone(state, cardId);
}

/** 当前生效的暗置记录:cardId → 可见座次(升序去重)。无生效记录时返回共享空表(零分配)。 */
export function activeFaceDown(state: GameState): ReadonlyMap<string, readonly number[]> {
  const reg = registry(state);
  if (!reg) return EMPTY;
  let out: Map<string, readonly number[]> | undefined;
  for (const [cardId, record] of Object.entries(reg)) {
    if (!isRecordActive(state, cardId, record)) continue;
    (out ??= new Map()).set(cardId, record.visibleTo);
  }
  return out ?? EMPTY;
}

/** 该牌若处于暗置状态,返回可见座次;否则 undefined。 */
export function faceDownVisibleTo(
  state: GameState,
  cardId: string,
): readonly number[] | undefined {
  const record = registry(state)?.[cardId];
  if (!record || !isRecordActive(state, cardId, record)) return undefined;
  return record.visibleTo;
}

/** 移动牌 的目标区域决定牌的暗置记录是否继续生效(与 apply 后的 activeFaceDown 同口径:
 *  - 进弃牌堆:pushToDiscardPile 清除记录 → 不再暗置;
 *  - 进手牌:仅当新持有者在记录可见座次里时记录生效(否则记录失效,按手牌规则仅持有者可见);
 *  - 进处理区:仅当记录 locator 本就是处理区时继续生效;
 *  - 进牌堆/其它:记录失效。 */
export function faceDownSeatsAfterMove(
  state: GameState,
  cardId: string,
  to: ZoneLoc,
): readonly number[] | undefined {
  const record = registry(state)?.[cardId];
  if (!record) return undefined;
  if (to.zone === '手牌') return record.visibleTo.includes(to.player) ? record.visibleTo : undefined;
  if (to.zone === '处理区') return record.zone === '处理区' ? record.visibleTo : undefined;
  return undefined;
}

/** 隐藏属性来源登记簿的 localVars 键:派生卡 id → 底牌 id。
 *  用于「牌面属性(花色/点数/颜色)继承自暗置底牌」但卡本身无 shadowOf 的派生卡
 *  (蛊惑 虚拟杀:借扣牌花色点数判仁王盾/伤害属性,但不得把底牌牌面暴露给不知情视角)。
 *  与 shadowOf 分开登记,避免给虚拟杀设 shadowOf 改变 effectiveCardId/奸雄/双雄等语义。 */
export const CONCEALED_SOURCE_KEY = '暗置牌/衍生来源';

type SourceRegistry = Record<string, string>;

function sourceRegistry(state: GameState): SourceRegistry | undefined {
  return state.localVars[CONCEALED_SOURCE_KEY] as SourceRegistry | undefined;
}

/** 登记派生卡(derivedId)的属性来源为底牌 baseId(视图投影据此在底牌暗置时脱敏)。 */
export function setConcealedSource(state: GameState, derivedId: string, baseId: string): void {
  let reg = sourceRegistry(state);
  if (!reg) {
    reg = {};
    state.localVars[CONCEALED_SOURCE_KEY] = reg;
  }
  reg[derivedId] = baseId;
}

/** 清除派生卡的隐藏属性来源登记(派生卡销毁后调用)。 */
export function clearConcealedSource(state: GameState, derivedId: string): void {
  const reg = sourceRegistry(state);
  if (!reg || !hasOwn(reg, derivedId)) return;
  delete reg[derivedId];
}

/** 派生卡登记的隐藏来源底牌 id(无则 undefined)。 */
export function concealedSourceOf(state: GameState, derivedId: string): string | undefined {
  return sourceRegistry(state)?.[derivedId];
}

/** 派生卡的底牌 id:shadowOf 优先,否则查隐藏来源登记。 */
export function derivedBaseId(state: GameState, card: Card): string | undefined {
  return card.shadowOf ?? concealedSourceOf(state, card.id);
}

/** 牌对某视角是否隐藏(事件投影用):在暗置记录里且 viewer 不在可见座次,或在他人手牌里。
 *  给定 faceDown 表时复用调用方已算好的 activeFaceDown(state),避免重复遍历。 */
export function hiddenFromViewer(
  state: GameState,
  cardId: string,
  viewer: number,
  faceDown: ReadonlyMap<string, readonly number[]> = activeFaceDown(state),
): boolean {
  const seats = faceDown.get(cardId);
  if (seats !== undefined) return !seats.includes(viewer);
  for (let i = 0; i < state.players.length; i++) {
    if (i !== viewer && state.players[i].hand.includes(cardId)) return true;
  }
  return false;
}

/** 投影一张可见牌,处理其与隐藏底牌的关系(view visibleCardMap、cardMapSync 与 atom 事件共用):
 *  - 底牌对 viewer 不可见(他人手牌 / 暗置)时剥掉 shadowOf(底牌 cardId 编码牌面,不得经影子卡泄漏);
 *  - 底牌因暗置而对 viewer 隐藏时,派生卡继承自底牌的牌面属性(suit/rank/color)一并脱敏
 *    (名/类型/伤害属性保留——蛊惑 影子「闪」/虚拟杀「杀」仍按声明公开);底牌公开后原样恢复。 */
export function projectConcealedCard(
  card: Card,
  viewer: number,
  baseId: string | undefined,
  baseHidden: boolean,
  faceDown: ReadonlyMap<string, readonly number[]>,
): Card {
  if (baseId === undefined) return card;
  const seats = faceDown.get(baseId);
  const faceHidden = seats !== undefined && !seats.includes(viewer);
  if (!baseHidden && !faceHidden) return card;
  const { shadowOf: _hiddenBase, ...rest } = card;
  if (!faceHidden) return rest;
  return { ...rest, suit: '', color: '无色', rank: '' };
}

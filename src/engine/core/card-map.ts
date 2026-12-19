// core/card-map.ts — state.cardMap 的单一写入口(增 / 删 / 原地改 / 整体替换 + 脏标记)。
//
// 为什么需要写入口:wire 端消费者(浏览器 / 无头客户端 / 录像回放)持有各自的 cardMap 副本,
// 只靠 view/cardMapSync.ts 发布的 cardMapSync 增量维护;buildView 的 cardMap 直接别名
// state.cardMap(进程内视图恒与权威一致),副本却必须被告知每一次变化——影子卡入弃牌堆后
// 删条目、红颜 card.suit / 朱雀羽扇 card.damageType 这类原地改牌。视图层无法知道 cardMap
// 「何时变过」,此前只能在每个 atom 之后对整张表逐牌重算内容签名(≈350 ns/张:160 张牌时
// 占每 atom 开销约 94%)。现在由写入口记账——每次变更把受影响的 cardId 记入脏集合,
// 发布只对脏 id 做签名比较,无脏立即返回。
//
// 脏集合是运行期数据:WeakMap 外挂,不进快照 / view(与 core/run-tracker 的 run 计数、
// view/cardMapSync 的已发布基线同一风格),随 state 对象回收。
//
// 契约(tests/engine/card-map-writers.test.ts 静态守住):src/engine 内除本模块外不得出现
//   · `cardMap[..] = …` / `delete …cardMap[..]` / `…cardMap = …` / `Object.assign(…cardMap, …)`
//   · 对 Card 字段的直接赋值(含 delete)——原地改牌必须经 mutateCard
// 绕过写入口的改动不进脏集合 = 永远不会发布 = wire 副本永久陈旧(buildView 权威 vs 增量
// 视图漂移;生产环境由 session 的稳定点审计发现,测试由 harness 的视图对比发现)。
// Card 对象入表之前的构造期字段赋值不算变更:随 upsertCard / replaceCardMap 一并置脏。
import type { Card, GameState } from '../types';

/** 一个 state 上尚待发布的 cardMap 变更。
 *  ids:逐牌脏(经写入口增 / 删 / 改过的 cardId);
 *  all:整表替换 / 回滚还原——逐 id 脏集合不足以描述差异,发布方对基线做一次全表 diff。 */
export interface CardMapDirty {
  readonly ids: ReadonlySet<string>;
  readonly all: boolean;
}

interface DirtyTracker {
  ids: Set<string>;
  all: boolean;
}

const dirtyByState = new WeakMap<GameState, DirtyTracker>();

function tracker(state: GameState): DirtyTracker {
  let t = dirtyByState.get(state);
  if (!t) {
    t = { ids: new Set(), all: false };
    dirtyByState.set(state, t);
  }
  return t;
}

/** 新增或整体覆盖一张牌(表内键 = card.id)。 */
export function upsertCard(state: GameState, card: Card): void {
  state.cardMap[card.id] = card;
  tracker(state).ids.add(card.id);
}

/** 删除一张牌的条目(影子卡还原 / 临时牌销毁 / 虚拟牌清理)。 */
export function removeCard(state: GameState, cardId: string): void {
  delete state.cardMap[cardId];
  tracker(state).ids.add(cardId);
}

/** 原地修改一张已在表中的牌(花色 / 伤害属性 / 点数等):mutate 收到权威表中的那张牌对象。
 *  牌不在表中 = 调用方 bug(改的是游离对象,永远不会生效),直接抛错。 */
export function mutateCard(state: GameState, cardId: string, mutate: (card: Card) => void): void {
  const card = state.cardMap[cardId];
  if (card === undefined) throw new Error(`mutateCard: 牌「${cardId}」不在 cardMap 中`);
  mutate(card);
  tracker(state).ids.add(cardId);
}

/** 整表替换,保持 state.cardMap 对象引用不变(视图 / 快照可能持有该引用,换对象会让它们
 *  永远指向旧表)。用于开局建表后的整副牌重建、dispatch 回滚按快照还原牌面。
 *  差异不逐 id 计算——置「全量脏」,由发布方对基线做一次全表 diff(两条路径都不在
 *  逐 atom 热路径上,一次全表扫描可接受,换来回滚正确性不依赖逐处置脏的无遗漏)。 */
export function replaceCardMap(state: GameState, next: Record<string, Card>): void {
  for (const id of Object.keys(state.cardMap)) {
    if (!Object.prototype.hasOwnProperty.call(next, id)) delete state.cardMap[id];
  }
  Object.assign(state.cardMap, next);
  tracker(state).all = true;
}

/** 由一批牌构造一张 cardMap 表(开局建表 / 选将期的整副牌重建)。
 *  纯构造,不涉及 state:表尚未挂到任何 state 上,无基线可谈;挂上去之后的变化才置脏。 */
export function indexCards(cards: readonly Card[]): Record<string, Card> {
  const cardMap: Record<string, Card> = {};
  for (const card of cards) cardMap[card.id] = card;
  return cardMap;
}

/** 取走并清空脏集合(无待发布变更返回 null)。发布方(view/cardMapSync)专用:
 *  取走即由发布方负责把差异发布出去。 */
export function consumeCardMapDirty(state: GameState): CardMapDirty | null {
  const t = dirtyByState.get(state);
  if (!t || (t.ids.size === 0 && !t.all)) return null;
  dirtyByState.delete(state);
  return t;
}

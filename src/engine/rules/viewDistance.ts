// src/engine/rules/viewDistance.ts
// 基于 GameView(前端投影视图)的距离/攻击范围计算。
//
// 设计:这些函数不依赖完整 GameState(不访问 player.vars 原始 key),
// 只用 GameView.players[].distanceVars 投影——前后端共享同一套语义。
//
// 用途:技能 onMount 的 defineAction prompt.targetFilter.filter 调用,
// 让前端 UI 能在不访问 GameState 的情况下判断距离/攻击范围(高亮/禁用)。
// 后端 validate 始终是最终权威检查(用 src/engine/distance.ts 基于 GameState)。
//
// 注:本模块是前端 UI 判断距离/攻击范围的唯一实现(高亮/禁用)。

import type { Card, GameView } from '../types';
import { aliveSeatOrdinal, applyDistanceMods, ringSeatDistance, withinAttackRange } from './distance-core';
import {
  XIANZHEN_WIN_TARGET_VIEW_KEY,
  CHENGLUE_SUITS_VIEW_KEY,
  JIANGCHI_CHOICE2_VIEW_KEY,
  GONGQI_ACTIVE_VIEW_KEY,
  DANGXIAN_NO_RANGE_VIEW_KEY,
  TIANYI_WIN_VIEW_KEY,
  JUEYAN_MOUNT_VIEW_KEY,
  WANGLIE_FIRST_VIEW_KEY,
  XIONGLUAN_TARGET_VIEW_KEY,
  slashExtraKey,
} from './vars-keys';

/** 按 p.index(座次)定位玩家条目——本文件唯一定位入口。
 *  view.players 由 projectPlayer 按座次投影(buildView 的 players.map((_p, i) => projectPlayer(...))),
 *  恒满足 players[i].index === i,故与数组下标等价(该前提由 tests/engine/distance-parity.test.ts
 *  断言锁定);仍统一按 index 查找而非裸下标,与 viewSeatDistance 同一约定——调用方传入的
 *  一律是座次号,避免「豁免表按下标、座位距离按 index」两套定位并存漂移。
 *  n ≤ 8 的 find 开销可忽略,豁免表无需再建 index→数组位映射。 */
function playerBySeat(
  players: GameView['players'],
  idx: number,
): GameView['players'][number] | undefined {
  return players.find((p) => p.index === idx);
}

/** GameView 上 from 到 to 的环形座位距离(只算存活玩家;仅本文件消费)。
 *  守卫顺序与引擎侧(distance.ts)不同:存活 ≤ 1 先返回 0,再按座次定位(未命中 → 无限远);
 *  环形公式与座次定位器共享 rules/distance-core.ts。 */
function viewSeatDistance(
  players: GameView['players'],
  fromIdx: number,
  toIdx: number,
): number {
  const alive = players.filter((p) => p.alive);
  const n = alive.length;
  if (n <= 1) return 0;
  // 座位定位按 p.index(座次),定位器与引擎侧共享(aliveSeatOrdinal)。
  // 不能按 name 匹配:昵称可重名 → 撞到第一个同名者,距离算错
  // (view 玩家条目由 projectPlayer 投影,恒携带 index)。
  const aliveFrom = aliveSeatOrdinal(alive, fromIdx);
  const aliveTo = aliveSeatOrdinal(alive, toIdx);
  if (aliveFrom < 0 || aliveTo < 0) return Infinity;
  return ringSeatDistance(n, aliveFrom, aliveTo);
}

// ─── 距离/攻击范围豁免登记表 ─────────────────────────────────
//
// 引擎侧各技能通过 registerDistanceExemptor / registerAttackRangeExemptor 注册豁免器
// (src/engine/rules/distance.ts);view 侧原先在 viewEffectiveDistance / viewCanAttack
// 各自手写 if 链,同一技能写两遍易漂移。现以单一登记表驱动两个查询函数,
// kinds 与引擎侧注册严格对应(以各技能文件的 register* 调用为准):
//   'distance'    = registerDistanceExemptor(通用距离豁免:所有 distance-based 检查。
//                   viewEffectiveDistance 视为 1;viewCanAttack 经「距离 1 ≤ 攻击范围」放行,
//                   与引擎 inAttackRange 内部调 effectiveDistance 同构)
//   'attackRange' = registerAttackRangeExemptor(仅【杀】的攻击范围豁免:
//                   viewCanAttack 直接放行,不影响 viewEffectiveDistance——
//                   引擎侧它也不缩短顺手牵羊等锦囊的距离)
//
// 两种模式:
//   - 宽松(UI 提示:不传使用牌)→ 激活即放行(per-card 豁免 成略/诈降/界武圣/界烈弓/
//     界当先 不检查牌面),与既有行为一致;
//   - 严格(传入选中的使用牌 ViewCardContext:枚举器 / 浏览器提交校验)→ 与引擎
//     register*Exemptor 的 cardId 判据逐条同式(界武圣仅方片杀 / 界烈弓按杀点数 /
//     诈降仅红杀 / 成略按本回合弃牌花色 / 界当先仅指定的那张杀)。
//     枚举器筛出的每个目标都必须能被引擎 validate 接受,故必须走严格模式。
//
// 契约(两侧必须同步):登记表的 source 技能名集合必须与 src/engine/skills/ 下所有
// registerDistanceExemptor / registerAttackRangeExemptor 调用点所在的技能文件名集合
// 完全一致——由 tests/engine/view-distance-sync.test.ts 静态源码扫描锁定。
// 新增豁免器调用点时必须同步在 VIEW_DISTANCE_EXEMPTIONS 登记(反之亦然,删调用点
// 也须删登记),否则该测试失败、view 侧漏投影(引擎放行但前端目标置灰)。

/** 已知「正在使用的牌」的牌面上下文(枚举器 / 浏览器提交校验传入选中的使用牌:
 *  杀本体或转化产出杀的原料牌)。不传 = UI 宽松提示模式,见文件头两种模式说明。 */
export interface ViewCardContext {
  id?: string;
  suit?: Card['suit'];
  color?: Card['color'];
  rank?: string;
}

type DistanceExemptKind = 'distance' | 'attackRange';

/** 传入牌上下文时的精确条件(与各技能 register*Exemptor 的 cardId 判据逐条对应):
 *  - color / suit:牌色 / 花色命中
 *  - turnUsageSuits:发起方 turnUsage[key] 的花色列表(成略:本回合弃置牌花色)含牌花色
 *  - turnUsageCardId:发起方 turnUsage[key] 指定的牌 id(界当先:额外出牌阶段获得的那张杀)
 *  - slashRank:有效距离 ≤ 牌点数(界烈弓:攻击范围为此杀点数) */
type ExemptionCardMatch =
  | { basis: 'color'; color: Card['color'] }
  | { basis: 'suit'; suit: Card['suit'] }
  | { basis: 'turnUsageSuits'; key: string }
  | { basis: 'turnUsageCardId'; key: string }
  | { basis: 'slashRank' };

/** 命中条件的通用形态(声明式;无法归一的特殊形态保留 matches lambda):
 *  - turnUsageFlag:发起方(from 座次)的 turnUsage[key] 为真值 —— 激活类豁免
 *  - turnUsageTarget:发起方的 turnUsage[key] === 目标座次 —— 指名目标豁免
 *  - skillHeld:发起方 skills 含该技能 —— 持技即生效的被动豁免 */
type ExemptionWhen =
  | { basis: 'turnUsageFlag'; key: string }
  | { basis: 'turnUsageTarget'; key: string }
  | { basis: 'skillHeld'; skill: string };

interface ViewDistanceExemption {
  /** 豁免来源技能名(排查/注释定位用) */
  source: string;
  /** 引擎侧注册的豁免器种类(与技能文件的 register* 调用一一对应) */
  kinds: readonly DistanceExemptKind[];
  /** 通用命中形态(与 matches 二选一;可归一的条目优先用 when) */
  when?: ExemptionWhen;
  /** 特殊形态兜底(与 when 二选一)。现存:天义(键值 === 发起方座次而非目标) */
  matches?: (players: GameView['players'], fromIdx: number, toIdx: number) => boolean;
  /** 传入牌上下文时的精确条件(缺省 = 与牌无关,激活即放行);与引擎豁免器 cardId 判据同式 */
  card?: ExemptionCardMatch;
}

const VIEW_DISTANCE_EXEMPTIONS: readonly ViewDistanceExemption[] = [
  {
    // 界陷阵(界高顺):拼点赢后 owner 对其用牌无距离限制。turnUsage 由 回合用量 atom 同步;
    // winTarget 存目标座次。与引擎豁免器同式:只约束发起方本人(from === ownerId,
    // 豁免器按座次注册,view 经 from 的 turnUsage 读同源投影)。
    source: '界陷阵',
    kinds: ['distance'],
    when: { basis: 'turnUsageTarget', key: XIANZHEN_WIN_TARGET_VIEW_KEY },
  },
  {
    // 成略(许攸):本阶段同花色牌无距离和次数限制。turnUsage['成略/suits'] 由回合用量 atom 同步。
    // 引擎侧同时注册 AttackRangeExemptor(杀)与 DistanceExemptor(顺手牵羊/兵粮寸断),
    // 判据均为 suitInChenglue:牌花色 ∈ 本回合弃置牌花色集合。
    source: '成略',
    kinds: ['distance', 'attackRange'],
    when: { basis: 'turnUsageFlag', key: CHENGLUE_SUITS_VIEW_KEY },
    card: { basis: 'turnUsageSuits', key: CHENGLUE_SUITS_VIEW_KEY },
  },
  {
    // 决堰(界姜维):坐骑栏效果——本回合使用牌无距离限制 → 距离视为 1。
    source: '决堰',
    kinds: ['distance'],
    when: { basis: 'turnUsageFlag', key: JUEYAN_MOUNT_VIEW_KEY },
  },
  {
    // 往烈(界朱然):本回合使用的首张牌无距离限制 → 距离视为 1。
    source: '往烈',
    kinds: ['distance'],
    when: { basis: 'turnUsageFlag', key: WANGLIE_FIRST_VIEW_KEY },
  },
  {
    // 雄乱(界吕布):本回合对其使用牌无距离限制(值=目标座次)。
    source: '雄乱',
    kinds: ['distance'],
    when: { basis: 'turnUsageTarget', key: XIONGLUAN_TARGET_VIEW_KEY },
  },
  {
    // 天义(太史慈):拼点赢后本回合攻击范围无限(值=发起者座次)。仅覆盖杀(攻击范围豁免)。
    // 特殊形态(不可归一):键值 === 发起方座次而非目标 → 保留 matches lambda。
    source: '天义',
    kinds: ['attackRange'],
    matches: (players, fromIdx) =>
      playerBySeat(players, fromIdx)?.turnUsage?.[TIANYI_WIN_VIEW_KEY] === fromIdx,
  },
  {
    // 诈降(界黄盖):失去体力后本回合【红色杀】无距离限制。turnUsage 由回合用量 atom 同步。
    // 引擎豁免器:激活 && 牌色为红。
    source: '诈降',
    kinds: ['attackRange'],
    when: { basis: 'turnUsageFlag', key: slashExtraKey('诈降') },
    card: { basis: 'color', color: '红' },
  },
  {
    // 界武圣(界关羽):你使用的方片【杀】无距离限制。
    // 引擎豁免器:cardMap[cardId].suit === '♦'。
    source: '界武圣',
    kinds: ['attackRange'],
    when: { basis: 'skillHeld', skill: '界武圣' },
    card: { basis: 'suit', suit: '♦' },
  },
  {
    // 界烈弓(界黄忠):你【杀】的攻击范围为此杀点数(max(武器范围, 杀点数))。
    // 引擎豁免器:effectiveDistance(st, from, to)(不传 cardId)≤ 杀点数。
    source: '界烈弓',
    kinds: ['attackRange'],
    when: { basis: 'skillHeld', skill: '界烈弓' },
    card: { basis: 'slashRank' },
  },
  {
    // 界将驰(界曹彰)选项②:本回合使用【杀】无距离限制。turnUsage 由回合用量 atom 同步;
    // 激活时前端宽松放行(UI 提示),后端 杀.validate 严格校验。
    source: '界将驰',
    kinds: ['attackRange'],
    when: { basis: 'turnUsageFlag', key: JIANGCHI_CHOICE2_VIEW_KEY },
  },
  {
    // 界弓骑(界韩当):弃牌后本回合攻击范围无限。turnUsage 由 回合用量 atom 同步;
    // 激活时前端宽松放行(UI 提示),后端 distance.ts inAttackRange 严格校验。
    source: '界弓骑',
    kinds: ['attackRange'],
    when: { basis: 'turnUsageFlag', key: GONGQI_ACTIVE_VIEW_KEY },
  },
  {
    // 当先(界廖化):额外出牌阶段获得的该张杀无距离限制。
    // 引擎豁免器:cardId === turn.vars[当先/noRangeKillCardId]。
    // view 投影 turnUsage[当先/noRangeActive] 须存该张杀的 cardId(见 local://waveA-GameviewSide.md:
    // 界当先.ts 现投影 boolean true,严格模式判 false → 超距目标不会列出到引擎必拒;技能侧改投影 cardId 后放行)。
    source: '界当先',
    kinds: ['attackRange'],
    when: { basis: 'turnUsageFlag', key: DANGXIAN_NO_RANGE_VIEW_KEY },
    card: { basis: 'turnUsageCardId', key: DANGXIAN_NO_RANGE_VIEW_KEY },
  },
];

/** 点数 → 数值(A=1, 2-10=面值, J=11, Q=12, K=13;缺省/非法 → 0)。
 *  与 flows/rank.ts 的 getCardValue 同式(界烈弓引擎豁免器用它;rules 层不得 import flows)。 */
function cardRankValue(rank: string | undefined): number {
  if (!rank) return 0;
  if (rank === 'A') return 1;
  if (rank === 'J') return 11;
  if (rank === 'Q') return 12;
  if (rank === 'K') return 13;
  const n = Number.parseInt(rank, 10);
  return Number.isFinite(n) ? n : 0;
}

/** 豁免的激活条件(when / matches):与是否传牌上下文无关。 */
function exemptionActive(
  e: ViewDistanceExemption,
  players: GameView['players'],
  fromIdx: number,
  toIdx: number,
): boolean {
  if (e.matches) return e.matches(players, fromIdx, toIdx);
  const from = playerBySeat(players, fromIdx);
  const w = e.when;
  if (!from || !w) return false;
  switch (w.basis) {
    case 'turnUsageFlag':
      return !!from.turnUsage?.[w.key];
    case 'turnUsageTarget':
      return from.turnUsage?.[w.key] === toIdx;
    case 'skillHeld':
      return !!from.skills?.includes(w.skill);
  }
}

/** 传入牌上下文时的精确判定(与引擎豁免器的 cardId 判据同式)。 */
function cardMatchHits(
  match: ExemptionCardMatch,
  players: GameView['players'],
  fromIdx: number,
  toIdx: number,
  card: ViewCardContext | undefined,
): boolean {
  switch (match.basis) {
    case 'color':
      return card?.color === match.color;
    case 'suit':
      return card?.suit === match.suit;
    case 'turnUsageSuits': {
      // 引擎 suitInChenglue:suits 非空且含牌花色(cardMap[cardId] 存在由调用方传入的牌保证)。
      const suits = playerBySeat(players, fromIdx)?.turnUsage?.[match.key];
      return (
        Array.isArray(suits) &&
        suits.length > 0 &&
        typeof card?.suit === 'string' &&
        card.suit !== '' &&
        suits.includes(card.suit)
      );
    }
    case 'turnUsageCardId': {
      const v = playerBySeat(players, fromIdx)?.turnUsage?.[match.key];
      return typeof card?.id === 'string' && v === card.id;
    }
    case 'slashRank': {
      const rank = cardRankValue(card?.rank);
      if (rank <= 0) return false;
      // 引擎界烈弓豁免器:effectiveDistance(st, from, to)(不传 cardId)≤ 杀点数。
      return viewEffectiveDistanceCore(players, fromIdx, toIdx, undefined, true) <= rank;
    }
  }
}

/** 单条豁免的命中判定。
 *  strict=false(未传使用牌,UI 宽松提示):when/matches 命中即放行;
 *  strict=true(已传使用牌):有牌面条件的条目须牌面命中(无牌面条件 = 与牌无关)。 */
function exemptionHits(
  e: ViewDistanceExemption,
  players: GameView['players'],
  fromIdx: number,
  toIdx: number,
  card: ViewCardContext | undefined,
  strict: boolean,
): boolean {
  if (!exemptionActive(e, players, fromIdx, toIdx)) return false;
  if (!strict || !e.card) return true;
  return cardMatchHits(e.card, players, fromIdx, toIdx, card);
}

/** 是否命中任一通用距离豁免(对应引擎 isDistanceExempted 的 view 投影)。 */
function viewDistanceExempted(
  players: GameView['players'],
  fromIdx: number,
  toIdx: number,
  card: ViewCardContext | undefined,
  strict: boolean,
): boolean {
  return VIEW_DISTANCE_EXEMPTIONS.some(
    (e) =>
      e.kinds.includes('distance') && exemptionHits(e, players, fromIdx, toIdx, card, strict),
  );
}

/** 是否命中任一【杀】攻击范围豁免(对应引擎 isAttackRangeExempted 的 view 投影)。 */
function viewAttackRangeExempted(
  players: GameView['players'],
  fromIdx: number,
  toIdx: number,
  card: ViewCardContext | undefined,
  strict: boolean,
): boolean {
  return VIEW_DISTANCE_EXEMPTIONS.some(
    (e) =>
      e.kinds.includes('attackRange') && exemptionHits(e, players, fromIdx, toIdx, card, strict),
  );
}

/** 距离计算核心:豁免命中视为距离 1;否则环形座位距离 + 马修正(公式见 distance-core)。 */
function viewEffectiveDistanceCore(
  players: GameView['players'],
  fromIdx: number,
  toIdx: number,
  card: ViewCardContext | undefined,
  strict: boolean,
): number {
  if (viewDistanceExempted(players, fromIdx, toIdx, card, strict)) return 1;
  const dist = viewSeatDistance(players, fromIdx, toIdx);
  const fromP = playerBySeat(players, fromIdx);
  const toP = playerBySeat(players, toIdx);
  // 进攻修正:缩短距离(进攻马/马术等);防御修正:增加距离(防御马等)。
  return applyDistanceMods(
    dist,
    fromP?.distanceVars?.attackMod ?? 0,
    toP?.distanceVars?.defenseMod ?? 0,
  );
}

/** GameView 上 from 到 to 的实际距离(含马修正,>= 1)。
 *  传入使用牌(枚举器/浏览器提交校验)时 per-card 距离豁免(成略 同花色牌)按牌面严格判定;
 *  不传沿用宽松放行(UI 提示)。 */
export function viewEffectiveDistance(
  players: GameView['players'],
  fromIdx: number,
  toIdx: number,
  card?: ViewCardContext,
  opts?: { strict?: boolean },
): number {
  return viewEffectiveDistanceCore(players, fromIdx, toIdx, card, opts?.strict ?? card !== undefined);
}

/** GameView 上 from 是否能对 to 出杀(基于 from 的攻击范围,徒手默认 1)。
 *  传入使用牌时与引擎 inAttackRange(state, from, to, cardId) 同判据(per-card 攻击范围
 *  豁免按牌面严格校验);不传沿用宽松放行(UI 提示)。 */
export function viewCanAttack(
  players: GameView['players'],
  fromIdx: number,
  toIdx: number,
  card?: ViewCardContext,
  opts?: { strict?: boolean },
): boolean {
  if (fromIdx === toIdx) return false;
  const strict = opts?.strict ?? card !== undefined;
  // 与引擎 inAttackRange 同构:攻击范围豁免直接放行;
  // 否则 effectiveDistance ≤ 攻击范围(比较共享 distance-core)。
  if (viewAttackRangeExempted(players, fromIdx, toIdx, card, strict)) return true;
  const range = playerBySeat(players, fromIdx)?.distanceVars?.attackRange ?? 1;
  // 引擎 inAttackRange 调 effectiveDistance 时不传 cardId:per-card 距离豁免(成略 的
  // 顺手牵羊/兵粮寸断)不对杀生效(杀的同花色豁免由 AttackRangeExemptor 覆盖)。
  return withinAttackRange(
    viewEffectiveDistanceCore(players, fromIdx, toIdx, undefined, strict),
    range,
  );
}

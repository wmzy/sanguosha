// view/cardMapSync.ts — cardMap 的 per-viewer 增量同步(发布 viewSync 历史条目)。
//
// buildView 的 cardMap 是按视角过滤的新对象(view/card-visibility.ts:剔除他人手牌里的
// 条目,自己手牌/装备/判定区/处理区/牌堆/弃牌堆/orphan/stash/虚拟条目可见;viewer=-1
// 隐藏所有手牌;debug=true 全量)。wire 端消费者(浏览器/无头客户端/录像回放)各自持有
// cardMap 副本,只能靠 ViewEvent 增量维护:
//   - 内容变化:影子卡(当作)弃置后条目被删除、技能原地改牌(红颜 card.suit、朱雀羽扇
//     card.damageType)、新增/删除条目;
//   - 可见性变化:牌进出某个玩家手牌 → 对部分视角从隐藏变可见(upsert)或反之(removed)。
//     这类变化不改 cardMap 内容,来源是手牌归属变化。
// 这里在每次 notifyStateChange 时相对每个标准 viewer(-1 与 0..n-1)各自的「已发布可见
// cardMap 内容签名基线」算差异,发布为一条 viewSync 历史条目:
//   ownerViews —— 每个标准 viewer 一个 ViewEvent;无变化为 null(显式屏蔽 othersView);
//   othersView —— 全量 cardMap 的 diff,供非标准 viewer(未知座次/调试)回落。
// eventsForViewer 对 viewSync 按 viewer 取 ownerViews.get(viewer)(null → 不发事件,
// undefined(非标准 viewer)→ othersView),atoms/展示事件.ts 的 cardMapSync.applyView
// 逐条删除 removed、整卡覆盖 upsert(含可见手牌里的同一张卡)。
//
// 脏驱动分四个来源:
//   1) cardMap 内容脏:全部变更经 core/card-map 的写入口(upsertCard/removeCard/
//      mutateCard/replaceCardMap)记账到运行期脏集合;
//   2) 手牌归属变化:每次发布重建 Map<cardId, ownerSeat>,与上次发布的索引比较,
//      归属改变的 id 按可见性规则对每个 viewer 重新判定;
//   3) 「亮出的牌」集合变化(结算帧 params.revealedIds:帧入栈/出栈/帧参数赋值后):
//      集合里的牌在帧存活期间对所有人可见,离开集合(帧弹出)后按手牌规则重新判定;
//   4) 暗置牌记录变化(core/face-down.ts 的生效记录:扣牌 / 拼点扣置 / 移出至暂存区
//      登记,展示 / 拼点亮出 / 归还 / 重入弃牌堆清除):新增、清除或可见座次改变时,
//      这些牌的可见性对每个 viewer 重新判定。
//  四个来源都为空时立即返回,不扫描整表、不重算签名;仅整体替换/回滚还原
// (replaceCardMap, dirty.all)做一次全表 diff。
// 每视角投影:影子卡的底牌(card.shadowOf)对该 viewer 不可见时,下发的卡对象剥掉
// shadowOf(底牌 cardId 编码牌面)——与 visibleCardMap 同一投影;底牌进入候选时其影子卡
// 由 shadowRefs 索引一并纳入候选重算(见 expandShadowDependents)。
import type { Card, GameState, ViewEvent } from '../types';
import { consumeCardMapDirty } from '../core/card-map';
import { activeFaceDown, projectConcealedCard } from '../core/face-down';
import { cardVisibleTo, derivedBaseOfCard, framePublicCardIds } from './card-visibility';

/** 每个 state 上的同步状态(WeakMap 外挂,不进快照/view)。 */
interface CardMapSyncState {
  /** viewer → 已发布的可见 cardMap 内容签名(id → signature)。
   *  标准 viewer = -1(旁观)与 0..n-1;ensureCardMapSyncBaseline 可按需补建。 */
  baselines: Map<number, Map<string, string>>;
  /** 全量 cardMap 基线(othersView 的全量 diff 用)。 */
  full: Map<string, string>;
  /** 上次发布时的手牌归属索引(cardId → 座次)。 */
  handOwners: Map<string, number>;
  /** 上次发布时「亮出的牌」集合(结算帧 params.revealedIds)。 */
  framePublic: ReadonlySet<string>;
  /** 上次发布时生效的暗置牌(cardId → 可见座次,core/face-down.ts)。 */
  faceDown: ReadonlyMap<string, readonly number[]>;
  /** 影子卡 → 底牌 id(card.shadowOf),用于底牌可见性变化时把影子卡纳入候选。 */
  shadowOfByCard: Map<string, string>;
  /** 底牌 id → 引用它的影子卡集合(set)。 */
  shadowRefs: Map<string, Set<string>>;
}

const syncByState = new WeakMap<GameState, CardMapSyncState>();

const hasOwn = (obj: object, key: string): boolean =>
  Object.prototype.hasOwnProperty.call(obj, key);

/** 两份暗置记录表的可见座次是否逐条相同。 */
function sameFaceDown(
  a: ReadonlyMap<string, readonly number[]>,
  b: ReadonlyMap<string, readonly number[]>,
): boolean {
  if (a.size !== b.size) return false;
  for (const [id, seats] of a) {
    const other = b.get(id);
    if (other?.length !== seats.length) return false;
    for (let i = 0; i < seats.length; i++) if (seats[i] !== other[i]) return false;
  }
  return true;
}

/** 卡牌内容签名。按内容而非对象身份比较:技能会原地改牌(红颜 card.suit、
 *  朱雀羽扇 card.damageType 等),同一张 Card 对象的内容会变。
 *  缺省字段经 join 记为空串;分隔符 | 不出现在任何字段值里。 */
export function cardContentSignature(card: Card): string {
  return [
    card.name,
    card.suit,
    card.color,
    card.rank,
    card.type,
    card.subtype,
    card.trickSubtype,
    card.damageType,
    card.range,
    card.shadowOf,
    card.ephemeral,
    card.slashUnlimited,
    card.slashTargetBonusWhenLastCard,
  ].join('|');
}

/** 手牌归属索引(cardId → 座次)。每次发布重建:Σ|hand| ≈ 20 条,远小于扫全表。 */
function handOwnerIndex(state: GameState): Map<string, number> {
  const owners = new Map<string, number>();
  for (let i = 0; i < state.players.length; i++) {
    const hand = state.players[i].hand;
    for (let j = 0; j < hand.length; j++) owners.set(hand[j], i);
  }
  return owners;
}

function fullSignatures(state: GameState): Map<string, string> {
  const signatures = new Map<string, string>();
  for (const [id, card] of Object.entries(state.cardMap)) {
    signatures.set(id, cardContentSignature(card));
  }
  return signatures;
}

/** 按 viewer 视角投影一张可见牌:底牌(shadowOf / 隐藏来源登记)对该 viewer 不可见时
 *  按 projectConcealedCard 剥 shadowOf/脱敏继承属性(底牌 cardId 编码牌面,不得经影子卡外泄);
 *  否则返回原引用。与 visibleCardMap 的投影规则一致(客户端不读 shadowOf)。 */
function projectCard(
  state: GameState,
  card: Card,
  viewer: number,
  owners: Map<string, number>,
  framePublic: ReadonlySet<string>,
  faceDown: ReadonlyMap<string, readonly number[]>,
): Card {
  const baseId = derivedBaseOfCard(state, card);
  if (baseId === undefined) return card;
  const baseHidden = !cardVisibleTo(baseId, owners.get(baseId), framePublic, faceDown, viewer);
  return projectConcealedCard(card, viewer, baseId, baseHidden, faceDown);
}

/** 从全量签名 + 手牌归属索引 + 亮出的牌 + 暗置牌派生某 viewer 的可见签名(与 visibleCardMap 同一规则:
 *  在他人手牌里的隐藏;暗置牌只对登记的可见座次可见;owner === undefined 的 orphan/stash/虚拟条目可见;
 *  亮出的牌可见;viewer = -1 或非玩家座次时所有手牌与未登记座上旁观(-1)的暗置牌都隐藏;
 *  影子卡底牌对该 viewer 不可见时取去掉 shadowOf 的投影签名)。 */
function visibleSignatures(
  state: GameState,
  full: Map<string, string>,
  owners: Map<string, number>,
  framePublic: ReadonlySet<string>,
  faceDown: ReadonlyMap<string, readonly number[]>,
  viewer: number,
): Map<string, string> {
  const out = new Map<string, string>();
  for (const [id, signature] of full) {
    if (!cardVisibleTo(id, owners.get(id), framePublic, faceDown, viewer)) continue;
    const card = state.cardMap[id];
    if (card === undefined) continue;
    const projected = projectCard(state, card, viewer, owners, framePublic, faceDown);
    out.set(id, projected === card ? signature : cardContentSignature(projected));
  }
  return out;
}

/** 重建影子卡引用索引(shadowOf 与隐藏来源登记的派生卡)。 */
function buildShadowIndex(state: GameState): Pick<CardMapSyncState, 'shadowOfByCard' | 'shadowRefs'> {
  const shadowOfByCard = new Map<string, string>();
  const shadowRefs = new Map<string, Set<string>>();
  for (const [id, card] of Object.entries(state.cardMap)) {
    const base = derivedBaseOfCard(state, card);
    if (base === undefined) continue;
    shadowOfByCard.set(id, base);
    let refs = shadowRefs.get(base);
    if (!refs) {
      refs = new Set();
      shadowRefs.set(base, refs);
    }
    refs.add(id);
  }
  return { shadowOfByCard, shadowRefs };
}

/** 用候选牌的最新内容更新影子卡引用索引(影子卡新建/删除/改 shadowOf 或隐藏来源登记)。 */
function updateShadowIndex(
  state: GameState,
  sync: CardMapSyncState,
  id: string,
  card: Card | undefined,
): void {
  const prevBase = sync.shadowOfByCard.get(id);
  const nextBase = card ? derivedBaseOfCard(state, card) : undefined;
  if (prevBase === nextBase) return;
  if (prevBase !== undefined) {
    const refs = sync.shadowRefs.get(prevBase);
    if (refs) {
      refs.delete(id);
      if (refs.size === 0) sync.shadowRefs.delete(prevBase);
    }
    sync.shadowOfByCard.delete(id);
  }
  if (nextBase !== undefined) {
    let refs = sync.shadowRefs.get(nextBase);
    if (!refs) {
      refs = new Set();
      sync.shadowRefs.set(nextBase, refs);
    }
    refs.add(id);
    sync.shadowOfByCard.set(id, nextBase);
  }
}

/** 把候选 id 集合扩展为包含「底牌在候选里」的影子卡(含影子链)——底牌可见性变化会改变
 *  影子卡对各 viewer 的投影签名(是否剥掉 shadowOf),影子卡必须一起重算。 */
function expandShadowDependents(sync: CardMapSyncState, ids: Set<string>): void {
  if (sync.shadowRefs.size === 0) return;
  const queue = [...ids];
  for (let i = 0; i < queue.length; i++) {
    const refs = sync.shadowRefs.get(queue[i]);
    if (!refs) continue;
    for (const shadowId of refs) {
      if (ids.has(shadowId)) continue;
      ids.add(shadowId);
      queue.push(shadowId);
    }
  }
}

function createSyncState(state: GameState): CardMapSyncState {
  const full = fullSignatures(state);
  const handOwners = handOwnerIndex(state);
  const framePublic = framePublicCardIds(state);
  const faceDown = activeFaceDown(state);
  const baselines = new Map<number, Map<string, string>>();
  for (let viewer = -1; viewer < state.players.length; viewer++) {
    baselines.set(
      viewer,
      visibleSignatures(state, full, handOwners, framePublic, faceDown, viewer),
    );
  }
  return { baselines, full, handOwners, framePublic, faceDown, ...buildShadowIndex(state) };
}

/** 以当前 state 建立已发布基线。不传 viewer: 仅当该 state 尚无任何同步状态时创建
 *  (所有标准 viewer + 全量 + 手牌归属 + 亮出的牌);已有状态则不动。传 viewer: 若该 viewer 尚无
 *  基线则按其当前可见 cardMap 补一份(供后建的 harness session / 非标准视角使用)。
 *  供「先建全量视图、首次发布在后」的消费者在建视图时调用(测试 harness):隐式基线由
 *  publishCardMapChanges 的首次调用建立,若其间 cardMap 已变(如首个 atom 就是 当作
 *  建影子卡),这部分差异会被基线吞掉——先建好的视图永远收不到。 */
export function ensureCardMapSyncBaseline(state: GameState, viewer?: number): void {
  const sync = syncByState.get(state);
  if (!sync) {
    syncByState.set(state, createSyncState(state));
    return;
  }
  if (viewer === undefined || sync.baselines.has(viewer)) return;
  const full = fullSignatures(state);
  const owners = handOwnerIndex(state);
  sync.baselines.set(
    viewer,
    visibleSignatures(
      state,
      full,
      owners,
      framePublicCardIds(state),
      activeFaceDown(state),
      viewer,
    ),
  );
}

/** 发布 cardMap 增量:相对各 viewer 已发布基线,把已不存在的 id(removed)与新增/内容
 *  变化/可见性变化的牌(upsert)打包成一条 viewSync 条目(每个标准 viewer 专属事件 +
 *  othersView 全量 diff)。无差异不发;返回是否发布了条目。
 *
 *  调用点有两类:每次 notifyStateChange(逐 atom),以及 run 归零的稳定点(core/run-tracker 的
 *  addIdleListener,由 notify.ts 挂接)——技能代码在最后一个 atom 之后才改 cardMap 的收尾
 *  (runVirtualSlash 删除虚拟杀、dispatch 回滚还原快照)只有稳定点发布能覆盖,漏了就是
 *  wire 视图里的幽灵条目(buildView 权威 vs 增量视图永久漂移)。
 *
 *  只处理三个变化来源(cardMap 写入口记下的脏 id + 手牌归属变化 + 亮出的牌集合变化):都为空立即返回;
 *  整体替换/回滚还原(全量脏)或首次发布建基线才扫全表。回滚后不得把已撤销的条目当幽灵
 *  发布、也不得漏发真实差异:restoreState 经 replaceCardMap 还原快照并置全量脏,下一次
 *  发布按基线做全表 diff——撤销掉且基线里有的条目发 removed,撤销掉且基线里没有的 id
 *  不产生任何条目。 */
export function publishCardMapChanges(state: GameState): boolean {
  // 历史为空(尚未应用任何 atom / 被整体回滚)时没有可承载增量的时间线:不发布也不建基线,
  // 差量留到下一次发布再算(脏集合不清,留给下一次发布)。
  if (state.atomHistory.length === 0) return false;
  const dirty = consumeCardMapDirty(state);
  const sync = syncByState.get(state);
  if (!sync) {
    // 首次发布:所有消费者都从全量 initialView/buildView 起步,当前可见/全量/手牌归属即基线,
    // 无需补发(此前记下的脏 id 已全部体现在这份基线里,随 consumeCardMapDirty 一并清空)。
    syncByState.set(state, createSyncState(state));
    return false;
  }

  const owners = handOwnerIndex(state);
  const prevOwners = sync.handOwners;
  const framePublic = framePublicCardIds(state);
  const prevFramePublic = sync.framePublic;
  const faceDown = activeFaceDown(state);
  const prevFaceDown = sync.faceDown;

  // 收集候选 id(cardMap 内容脏 ∪ 手牌归属变化 ∪ 亮出的牌集合变化);全量脏时取各基线/权威表的并集做全表 diff。
  let candidateIds: string[];
  if (dirty?.all) {
    const ids = new Set<string>();
    for (const id of Object.keys(state.cardMap)) ids.add(id);
    for (const id of sync.full.keys()) ids.add(id);
    for (const id of prevOwners.keys()) ids.add(id);
    for (const id of owners.keys()) ids.add(id);
    for (const id of prevFramePublic) ids.add(id);
    for (const id of framePublic) ids.add(id);
    for (const id of prevFaceDown.keys()) ids.add(id);
    for (const id of faceDown.keys()) ids.add(id);
    for (const baseline of sync.baselines.values()) for (const id of baseline.keys()) ids.add(id);
    candidateIds = [...ids].sort();
    // 全表 diff 已覆盖全部 id:按当前 cardMap 重建影子卡引用索引。
    const shadowIndex = buildShadowIndex(state);
    sync.shadowOfByCard = shadowIndex.shadowOfByCard;
    sync.shadowRefs = shadowIndex.shadowRefs;
  } else {
    const dirtyIds = dirty?.ids;
    if (!dirtyIds) {
      // 无 cardMap 内容脏:手牌归属索引、亮出的牌集合、暗置牌记录都完全相同时立即返回。
      let unchanged =
        owners.size === prevOwners.size &&
        framePublic.size === prevFramePublic.size &&
        sameFaceDown(faceDown, prevFaceDown);
      if (unchanged) {
        for (const [id, seat] of owners) {
          if (prevOwners.get(id) !== seat) {
            unchanged = false;
            break;
          }
        }
      }
      if (unchanged) {
        for (const id of framePublic) {
          if (!prevFramePublic.has(id)) {
            unchanged = false;
            break;
          }
        }
      }
      if (unchanged) return false;
    }
    const ids = new Set<string>(dirtyIds);
    for (const [id, seat] of prevOwners) if (owners.get(id) !== seat) ids.add(id);
    for (const [id, seat] of owners) if (prevOwners.get(id) !== seat) ids.add(id);
    for (const id of prevFramePublic) if (!framePublic.has(id)) ids.add(id);
    for (const id of framePublic) if (!prevFramePublic.has(id)) ids.add(id);
    for (const [id, seats] of prevFaceDown) {
      const now = faceDown.get(id);
      if (now?.length !== seats.length || now.some((s, i) => s !== seats[i])) ids.add(id);
    }
    for (const [id, seats] of faceDown) {
      const was = prevFaceDown.get(id);
      if (was?.length !== seats.length || was.some((s, i) => s !== seats[i])) ids.add(id);
    }
    // 影子卡索引跟上内容脏(新建/删除/改 shadowOf),再把底牌在候选里的影子卡纳入候选。
    if (dirtyIds) {
      for (const id of dirtyIds) {
        updateShadowIndex(state, sync, id, hasOwn(state.cardMap, id) ? state.cardMap[id] : undefined);
      }
    }
    expandShadowDependents(sync, ids);
    if (ids.size === 0) {
      sync.handOwners = owners;
      sync.framePublic = framePublic;
      sync.faceDown = faceDown;
      return false;
    }
    candidateIds = [...ids].sort();
  }

  // 每个候选 id 的当前权威内容只求一次签名,所有 viewer 共用。
  const candidates = candidateIds.map((id) => {
    const card = hasOwn(state.cardMap, id) ? state.cardMap[id] : undefined;
    return {
      id,
      card,
      signature: card ? cardContentSignature(card) : undefined,
      owner: owners.get(id),
    };
  });

  // 全量 diff(othersView: 非标准 viewer 回落用;同时维护全量基线)。
  const fullRemoved: string[] = [];
  const fullUpsert: Card[] = [];
  for (const c of candidates) {
    const prev = sync.full.get(c.id);
    if (c.card === undefined) {
      if (prev !== undefined) {
        sync.full.delete(c.id);
        fullRemoved.push(c.id);
      }
    } else if (prev !== c.signature) {
      sync.full.set(c.id, c.signature as string);
      fullUpsert.push(c.card);
    }
  }
  const othersView: ViewEvent | null =
    fullRemoved.length === 0 && fullUpsert.length === 0
      ? null
      : {
          type: 'cardMapSync',
          ...(fullUpsert.length ? { upsert: fullUpsert } : {}),
          ...(fullRemoved.length ? { removed: fullRemoved } : {}),
        };

  // 逐标准 viewer(-1=旁观, 0..n-1)算相对各自可见基线的差异;无变化显式写 null,
  // 阻止该 viewer 落到 othersView(全量 diff 会把他人手牌条目的变化发给它)。
  const ownerViews = new Map<number, ViewEvent | null>();
  let anyEvent = othersView !== null;
  for (let viewer = -1; viewer < state.players.length; viewer++) {
    let baseline = sync.baselines.get(viewer);
    if (!baseline) {
      // 基线缺失(玩家数变化等非常规情况):以当前可见状态补建,不补发历史差异。
      baseline = new Map<string, string>();
      for (const [id, card] of Object.entries(state.cardMap)) {
        if (!cardVisibleTo(id, owners.get(id), framePublic, faceDown, viewer)) continue;
        const projected = projectCard(state, card, viewer, owners, framePublic, faceDown);
        baseline.set(id, cardContentSignature(projected));
      }
      sync.baselines.set(viewer, baseline);
      ownerViews.set(viewer, null);
      continue;
    }
    const upsert: Card[] = [];
    const removed: string[] = [];
    for (const c of candidates) {
      const prev = baseline.get(c.id);
      const visible = cardVisibleTo(c.id, c.owner, framePublic, faceDown, viewer);
      if (!visible || c.card === undefined || c.signature === undefined) {
        if (prev !== undefined) {
          baseline.delete(c.id);
          removed.push(c.id);
        }
        continue;
      }
      const projected = projectCard(state, c.card, viewer, owners, framePublic, faceDown);
      const signature =
        projected === c.card ? c.signature : cardContentSignature(projected);
      if (prev !== signature) {
        baseline.set(c.id, signature);
        upsert.push(projected);
      }
    }
    if (upsert.length === 0 && removed.length === 0) {
      ownerViews.set(viewer, null);
    } else {
      anyEvent = true;
      ownerViews.set(viewer, {
        type: 'cardMapSync',
        ...(upsert.length ? { upsert } : {}),
        ...(removed.length ? { removed } : {}),
      });
    }
  }

  sync.handOwners = owners;
  sync.framePublic = framePublic;
  sync.faceDown = faceDown;
  if (!anyEvent) return false;
  state.seq += 1;
  state.atomHistory.push({
    kind: 'viewSync',
    seq: state.seq,
    timestamp: state.clock.now() - state.startedAt,
    viewEvents: { ownerViews, othersView },
  });
  return true;
}

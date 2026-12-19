// view/cardMapSync.ts — cardMap 增量同步(发布 viewSync 历史条目)。
//
// buildView 的 cardMap 直接别名 state.cardMap,进程内视图恒与权威一致;但 wire 端消费者
// (浏览器/无头客户端/录像回放)持有自己的 cardMap 副本,只能靠 ViewEvent 增量维护:
// 影子卡(当作)弃置后无人删除条目、技能原地改牌(红颜 card.suit、朱雀羽扇 card.damageType)
// 无人同步,副本会永久陈旧。这里在每次 notifyStateChange 时把 cardMap 的内容差异发布为
// viewSync 历史条目(不对应任何 Atom,只携带一个 ViewEvent);eventsForViewer 把它投影为
// cardMapSync 事件,由 atoms/展示事件.ts 的 applyView 落到 view.cardMap。
// cardMap 是公开数据(buildView 把整张表发给每个 viewer),故事件走 othersView、不分叉。
//
// 脏驱动:cardMap 的全部变更经 core/card-map 的写入口(upsertCard/removeCard/mutateCard/
// replaceCardMap)记账到运行期脏集合。发布时无脏立即返回,有脏只对脏 cardId 重算内容签名
// 与基线比较;只有整体替换/回滚还原(replaceCardMap)才做一次全表 diff。此前每 atom 对
// 整张表逐牌重算签名(≈350 ns/张,160 张牌时占每 atom 开销约 94%)。
import type { Card, GameState } from '../types';
import { consumeCardMapDirty } from '../core/card-map';

/** 每个 state 上「各 wire 视图已持有」的 cardMap:id → 内容签名。 */
const publishedSignatures = new WeakMap<GameState, Map<string, string>>();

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

function currentSignatures(state: GameState): Map<string, string> {
  const signatures = new Map<string, string>();
  for (const [id, card] of Object.entries(state.cardMap)) {
    signatures.set(id, cardContentSignature(card));
  }
  return signatures;
}

/** 以当前 cardMap 建立已发布基线(已有基线则不动)。
 *  供「先建全量视图、首次发布在后」的消费者在建视图时调用(测试 harness):隐式基线由
 *  publishCardMapChanges 的首次调用建立,若其间 cardMap 已变(如首个 atom 就是 当作
 *  建影子卡),这部分差异会被基线吞掉——先建好的视图永远收不到。 */
export function ensureCardMapSyncBaseline(state: GameState): void {
  if (!publishedSignatures.has(state)) publishedSignatures.set(state, currentSignatures(state));
}

/** 发布 cardMap 增量:相对已发布基线,已不存在的 id(removed)与新增/内容变化的牌(upsert)
 *  打包成一条 viewSync 条目(ownerViews 为空,othersView 是全员可见的 cardMapSync 事件)。
 *  无差异不发;返回是否发布了条目。
 *
 *  调用点有两类:每次 notifyStateChange(逐 atom),以及 run 归零的稳定点(core/run-tracker 的
 *  addIdleListener,由 notify.ts 挂接)——技能代码在最后一个 atom 之后才改 cardMap 的收尾
 *  (runVirtualSlash 删除虚拟杀、dispatch 回滚还原快照)只有稳定点发布能覆盖,漏了就是
 *  wire 视图里的幽灵条目(buildView 权威 vs 增量视图永久漂移)。
 *
 *  只处理写入口(core/card-map)记下的脏 id:无脏立即返回;整体替换/回滚还原(全量脏)或
 *  首次发布建基线才扫全表。回滚后不得把已撤销的条目当幽灵发布、也不得漏发真实差异:
 *  restoreState 经 replaceCardMap 还原快照并置全量脏,下一次发布按基线做全表 diff——
 *  撤销掉且基线里有的条目发 removed,撤销掉且基线里没有的 id 不产生任何条目。 */
export function publishCardMapChanges(state: GameState): boolean {
  // 历史为空(尚未应用任何 atom / 被整体回滚)时没有可承载增量的时间线:不发布也不建基线,
  // 差量留到下一次发布再算(脏集合不清,留给下一次发布)。
  if (state.atomHistory.length === 0) return false;
  const published = publishedSignatures.get(state);
  const dirty = consumeCardMapDirty(state);
  if (!published) {
    // 首次发布:所有消费者都从全量 initialView/buildView 起步,当前 cardMap 即基线,无需补发
    // (此前记下的脏 id 已全部体现在这份基线里,随 consumeCardMapDirty 一并清空)。
    publishedSignatures.set(state, currentSignatures(state));
    return false;
  }
  if (!dirty) return false;
  const removed: string[] = [];
  const upsert: Card[] = [];
  if (dirty.all) {
    for (const id of published.keys()) {
      if (!Object.prototype.hasOwnProperty.call(state.cardMap, id)) removed.push(id);
    }
    for (const [id, card] of Object.entries(state.cardMap)) {
      const signature = cardContentSignature(card);
      if (published.get(id) !== signature) {
        upsert.push(card);
        published.set(id, signature);
      }
    }
  } else {
    for (const id of dirty.ids) {
      if (Object.prototype.hasOwnProperty.call(state.cardMap, id)) {
        const card = state.cardMap[id];
        const signature = cardContentSignature(card);
        if (published.get(id) !== signature) {
          upsert.push(card);
          published.set(id, signature);
        }
      } else if (published.delete(id)) {
        removed.push(id);
      }
    }
  }
  for (const id of removed) published.delete(id);
  if (removed.length === 0 && upsert.length === 0) return false;
  state.seq += 1;
  state.atomHistory.push({
    kind: 'viewSync',
    seq: state.seq,
    timestamp: state.clock.now() - state.startedAt,
    viewEvents: {
      ownerViews: new Map(),
      othersView: {
        type: 'cardMapSync',
        ...(upsert.length ? { upsert } : {}),
        ...(removed.length ? { removed } : {}),
      },
    },
  });
  return true;
}

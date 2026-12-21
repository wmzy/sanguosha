// 纯展示型 atom:这些 ViewEvent.type 不是引擎 dispatch 的 Atom.type
// (AtomName 联合不含它们),而是其他 atom 的 toViewEvents othersView 使用的展示型事件
// (如选将询问的 othersView=等待选将、移动牌的 othersView=打出)。
//
// 导出为独立 map,core/atom.ts 的 getAtomDef 在 atomMap 未命中时 fallback 查此处,
// 调用空 applyView 安全跳过——避免 getAtomDef 抛错中断 events 批次处理。
import type { AtomDefinition, Card } from '../types';
import { broadcast } from './_helpers';

/** 纯展示型 atom 模板:无 validate/apply 副作用,空 applyView。
 *  toViewEvents 不会被调用(这些 type 只出现在其它 atom 的 toViewEvents 结果里,
 *  引擎不会 apply 它们),但 AtomDefinition 要求必填,给全员不可见占位。 */
function displayOnly(type: string): AtomDefinition {
  return {
    type,
    validate: () => null,
    apply: () => {},
    toViewEvents: () => broadcast(null),
    applyView: () => {},
  };
}

/** cardMap 增量同步事件(view/cardMapSync.ts 发布的 viewSync 条目的 ownerViews/othersView),
 *  同时复用于 view/pending.ts 的 hasOtherBlockingPending 翻转同步(不新增事件类型:新类型会被
 *  前端播放层当横幅事件等待 400ms;cardMapSync 已在 STRUCTURAL_TYPES / 回放零等待名单内)。
 *  wire 视图持有自己的 cardMap 副本:影子卡弃置、技能原地改牌都只经此事件同步——
 *  removed 逐条删除条目,upsert 整卡覆盖(含可见手牌里持有的同一张卡对象);
 *  hasOtherBlockingPending 为布尔时覆盖 view.hasOtherBlockingPending。
 *  纯数据同步:无动画/音效,duration 0(前端 useEventPlayback 把它归为结构事件,不进横幅队列)。 */
const cardMapSync: AtomDefinition = {
  type: 'cardMapSync',
  validate: () => null,
  apply: () => {},
  toViewEvents: () => broadcast(null),
  applyView(view, event) {
    const { removed, upsert, hasOtherBlockingPending } = event as {
      removed?: string[];
      upsert?: Card[];
      hasOtherBlockingPending?: boolean;
    };
    for (const id of removed ?? []) delete view.cardMap[id];
    for (const card of upsert ?? []) {
      view.cardMap[card.id] = card;
      // 手牌里的同一张卡一并换成整卡:当作.applyView 在本事件之前应用,只能用原牌点数
      // 合成影子(技能可改写牌面,如 界禁酒 影子 rank=K);原地改牌(红颜 改花色)同理。
      for (const p of view.players) {
        const index = p.hand?.findIndex((c) => c.id === card.id) ?? -1;
        if (index >= 0) p.hand![index] = card;
      }
    }
    if (typeof hasOtherBlockingPending === 'boolean') {
      view.hasOtherBlockingPending = hasOtherBlockingPending;
    }
  },
  effect: { duration: 0 },
};

/** 展示型 ViewEvent.type → no-op AtomDefinition。getAtomDef fallback 查此处。 */
export const 展示型atoms: Record<string, AtomDefinition> = {
  '等待选将': displayOnly('等待选将'),
  '打出': displayOnly('打出'),
  cardMapSync,
};

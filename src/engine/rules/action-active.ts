// src/engine/action-active.ts
// action 激活条件辅助(view 级谓词),供技能 onMount 声明 activeWhen 复用。
//
// 集中到 engine 层的原因:activeWhen 在技能模块(engine/skills)的 onMount 中声明,
// 而 onMount 在前端运行(skillActionRegistry import skills 触发)。若谓词放 client 层,
// 会形成 engine→client 反向依赖。故放 engine 层,与 ActionContext(engine/types)同层。
// client/utils/gameViewHelpers 的 DEFAULT_PLAY_ACTIVE 复用此处,消除重复。
import type { ActionContext } from '../types';
import type { ViewCardContext } from './viewDistance';
import {
  SLASH_USED_COUNT_KEY,
  SLASH_EXEMPT_SUIT_KEY,
  SLASH_UNLIMITED_PREFIX,
  SLASH_EXTRA_PREFIX,
  SLASH_BLOCKED_PREFIX,
  SLASH_TARGET_PREFIX,
  CHENGLUE_SUITS_VIEW_KEY,
  GONGQI_ACTIVE_VIEW_KEY,
  TRICK_BLOCKED_PREFIX,
} from './vars-keys';

type ViewPlayer = ActionContext['view']['players'][number];
type TurnUsage = NonNullable<ViewPlayer['turnUsage']>;

/** 成略的 per-card 花色豁免集合(view 投影 turnUsage['成略/suits'],镜像引擎 suitInChenglue:
 *  非空数组且含牌花色)。 */
function viewChenglueSuits(tu: TurnUsage): string[] {
  const suits = tu[CHENGLUE_SUITS_VIEW_KEY];
  return Array.isArray(suits) && suits.length > 0
    ? suits.filter((s): s is string => typeof s === 'string' && s !== '')
    : [];
}

/** 某张【杀】是否命中出杀次数豁免(镜像引擎两处 registerSlashExemptor 的 cardId 判据):
 *   · 成略:牌花色 ∈ turnUsage['成略/suits'](本阶段弃置牌花色;牌面来自所选杀/影子卡);
 *   · 界弓骑:turnUsage['界弓骑/active']===true 且牌花色 === turnUsage['杀/exemptSuit']。
 *  card 缺省(技能级 activeWhen 的无卡门):只要存在可能命中的花色即 true——
 *  具体某张杀是否合法由枚举器传 card 走严格判据。 */
function viewSlashExempted(tu: TurnUsage, card: ViewCardContext | undefined): boolean {
  const suits = viewChenglueSuits(tu);
  if (card) {
    if (typeof card.suit === 'string' && card.suit !== '' && suits.includes(card.suit)) return true;
  } else if (suits.length > 0) {
    return true;
  }
  const exemptSuit = tu[SLASH_EXEMPT_SUIT_KEY];
  if (typeof exemptSuit !== 'string' || exemptSuit === '') return false;
  return !card || (tu[GONGQI_ACTIVE_VIEW_KEY] === true && card.suit === exemptSuit);
}

/** 默认出牌激活条件:当前视角回合 + 出牌阶段 + 无阻塞型 pending。
 *  非阻塞型 pending(出牌窗口)不阻止出牌/用技;但他人/广播的阻塞型 pending 会
 *  (自己的非阻塞出牌窗口会遮住它,view.hasOtherBlockingPending 由 buildView/增量同步,
 *  与引擎 hasBlockingPending 同源)。这是绝大多数主动出牌/用技场景的
 *  激活条件;主动技若需额外约束(限一次/转化条件),在 activeWhen 中
 *  `defaultPlayActive(ctx) && <额外条件>` 叠加。 */
export function defaultPlayActive(ctx: ActionContext): boolean {
  const { view, perspectiveIdx } = ctx;
  const pending = view.pending;
  const blocked =
    (pending != null && pending.isBlocking !== false) || view.hasOtherBlockingPending === true;
  // 存活与引擎 engineCanPlayNowReason 同源:当前回合角色在自己回合内阵亡后回合立即结束,但在收尾链
  // 推进之前,死者的出牌窗口对视图仍是「自己回合 + 出牌阶段 + 无阻塞」。
  return (
    view.players[perspectiveIdx]?.alive === true &&
    view.currentPlayerIndex === perspectiveIdx &&
    view.phase === '出牌' &&
    !blocked
  );
}

/** 主公技门槛:技能拥有者是否处于主公位。
 *  项目约定「主公固定 0 号位」——各主公技的引擎 validate 一律以 `ownerId === 0` 为门槛
 *  (激将/界激将/制霸/界制霸/黄天/界黄天/救援/界救援/界血裔/回合管理…)。
 *  客户端 activeWhen 必须复用同一判据:非主公座次的武将仍带着自己的主公技
 *  (孙策带 界制霸、刘备带 激将),少了这道门槛,无头/AI 客户端会枚举出引擎必拒的
 *  action,启发式评分确定性反复挑中 → 空转。 */
export function isLordOwner(ownerId: number): boolean {
  return ownerId === 0;
}

/** 前端可计算的出杀次数上限(基于 view 装备元数据/turnUsage 前缀聚合推断)。
 *  后端采用三层模型(slash-quota.ts):额定(覆盖 max)+ 额外(叠加 Σ)+ 无限(任一 true→∞)。
 *  前端无法访问提供者集合,故用武器元数据 + turnUsage 通用前缀推断,与后端 slashMax 同源。
 *  turnUsage 前缀约定:
 *    '杀/unlimited/<来源>' — 任一真值 → 无限出杀
 *    '杀/extra/<来源>'    — 数字,叠加到出杀上限
 *    '杀/blocked/<来源>'  — 任一真值 → 禁止出杀
 *    '杀/target/<来源>'   — 数字,叠加到目标数上限
 *    '杀/exemptSuit'      — 花色字符串,同花色杀无次数限制 */
export function viewSlashMax(view: ActionContext['view'], player: number): number {
  const p = view.players[player];
  if (!p) return 1;
  // 武器元数据:无限出杀武器(slashUnlimited)
  const weaponId = p.equipment['武器'];
  const weapon = weaponId ? view.cardMap[weaponId] : undefined;
  if (weapon?.slashUnlimited) return Infinity;
  // 回合制效果:前缀聚合('杀/unlimited/' 任一 true → ∞)
  const tu = p.turnUsage ?? {};
  for (const [k, v] of Object.entries(tu)) {
    if (k.startsWith(SLASH_UNLIMITED_PREFIX) && v) return Infinity;
  }
  let max = 1;
  for (const [k, v] of Object.entries(tu)) {
    if (k.startsWith(SLASH_EXTRA_PREFIX) && typeof v === 'number') max += v;
  }
  return max;
}

/** 前端可计算的【杀】目标数上限(基于 view 装备元数据/turnUsage 前缀/tag 推断)。
 *  与后端 slashTargetMax(state,player,cardId) 同源:默认 1;武器/回合制效果/tag 放宽。
 *  供前端选目标 UI 限制可选目标数,与后端 canUseSlash 权威校验对齐
 *  (后端是权威闸门,前端仅 UX 提示,避免玩家选了却被拒)。 */
export function viewSlashTargetMax(
  view: ActionContext['view'],
  player: number,
  card?: { name: string; damageType?: string },
): number {
  const p = view.players[player];
  if (!p) return 1;
  let max = 1;
  // 武器元数据:最后一张手牌出杀时放宽目标数(slashTargetBonusWhenLastCard)
  const weaponId = p.equipment['武器'];
  const weapon = weaponId ? view.cardMap[weaponId] : undefined;
  if (weapon?.slashTargetBonusWhenLastCard && (p.hand?.length ?? 0) === 1)
    max = Math.max(max, weapon.slashTargetBonusWhenLastCard);
  // 回合制效果:额外卖目标('杀/target/' 叠加)
  const tu = p.turnUsage ?? {};
  for (const [k, v] of Object.entries(tu)) {
    if (k.startsWith(SLASH_TARGET_PREFIX) && typeof v === 'number') max += v;
  }
  // 持久技能 tag:火杀多指定一个目标(疠火 +1 目标 → 上限 2)
  if (card?.name === '杀' && card.damageType === '火焰' && p.tags?.includes('杀/火杀多目标'))
    max = Math.max(max, 2);
  return max;
}

/** 前端视角下某玩家本回合已出杀次数(从 view.turnUsage 投影读)。
 *  turnUsage 由「回合用量」atom 实时同步,与后端 slashUsed()(额定+额外 合计)一致。 */
export function viewSlashUsed(view: ActionContext['view'], player: number): number {
  const used = view.players[player]?.turnUsage?.[SLASH_USED_COUNT_KEY];
  return typeof used === 'number' ? used : 0;
}

/** 前端视角下某玩家本回合是否还能出杀(未被回合制效果阻断,且已用 < 上限)。
 *  传入具体【杀】的牌面上下文时与引擎 canSlash(state, player, cardId) 同判据:
 *  出杀豁免(成略 同花色 / 界弓骑 豁免花色)只对该牌生效,其余看 已用 < 上限;
 *  不传(技能级 activeWhen 门)为存在性宽松判据——存在可豁免花色或未达上限即 true,
 *  枚举器据此放行后逐卡传 card 严格收紧(见 availableActions buildCardPlaySkeleton)。 */
export function viewCanSlash(
  view: ActionContext['view'],
  player: number,
  card?: ViewCardContext,
): boolean {
  const p = view.players[player];
  if (!p) return false;
  const tu = p.turnUsage ?? {};
  // 回合制阻断('杀/blocked/' 任一 true → 禁杀)
  for (const [k, v] of Object.entries(tu)) {
    if (k.startsWith(SLASH_BLOCKED_PREFIX) && v) return false;
  }
  // 出杀豁免(per-card 花色豁免器):传牌严格判牌面,无卡按存在性宽松放行
  if (viewSlashExempted(tu, card)) return true;
  return viewSlashUsed(view, player) < viewSlashMax(view, player);
}

/** 前端视角下某玩家本回合是否不能使用普通锦囊牌(与引擎 isTrickBlocked 同源:
 *  view.turnUsage 中 '锦囊/blocked/<来源>' 任一真值)。 */
export function viewTrickBlocked(view: ActionContext['view'], player: number): boolean {
  const tu = view.players[player]?.turnUsage;
  if (!tu) return false;
  for (const [k, v] of Object.entries(tu)) {
    if (k.startsWith(TRICK_BLOCKED_PREFIX) && v) return true;
  }
  return false;
}

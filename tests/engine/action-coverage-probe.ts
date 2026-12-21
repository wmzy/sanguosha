// tests/engine/action-coverage-probe.ts — 测试期「反向对账」探针工具(不进入 src/,不参与 CI)。
//
// 背景:引擎的 action 注册(registerAction)带 validate 判据,而浏览器/无头/AI 的动作清单由
// enumerateAvailableActions + appendRespondActions 产出。两者是两份独立实现,存在「引擎
// validate 接受但枚举器没列出」的漏枚举(gap 的反方向:枚举→validate 已有运行期审计
// src/server/action-audit.ts,这里补 validate→枚举 方向)。
//
// 做法(与 tests/integration/selfplay.test.ts 同 harness 的随机自对弈):
//   1. 随机 5–8 名武将、随机身份、随机种子组局,按 selfplay 的确定性策略推进;
//   2. 每当处于「当前玩家的自由出牌窗口」(阶段='出牌'、当前玩家存活、无阻塞型 pending)时,
//      对该座次所有已注册的 action 穷举参数(见 buildCandidateParams),逐个调用
//      validateActionParams;通过(返回 null)但不在同一状态的
//      enumerateAvailableActions + appendRespondActions 清单里的动作记为一条漏枚举;
//   3. 只报告不修:按 skillId:actionType 聚合,附 params 样例与次数,写 JSON 供人工审阅。
//
// 参数穷举范围(按任务约定,不追全探索):
//   - 无参 `{}` 始终尝试;
//   - cardId: 座次手牌 + 装备区(卡牌 use action 只试同名手牌,否则必拒只是浪费);
//   - cardIds: 单张组合(`[牌]`;非卡牌 use action 才试);
//   - targets: 存活玩家单目标 + 双目标组合(不试空数组与三目标以上);
//   - choice / confirmed 布尔: true / false;
//   - 单维候选全部不通过时才追加交叉组合(cardId/cardIds × targets、cardId × choice),
//     避免给「只读 targets」的 validate 凭空塞无关字段造成的假阳性;
//   - respond / skip 不穷举(它们由 pending 驱动,非出牌窗口的动作);
//   - 带 paramsSchema 的 action 先按 schema 投影(pObject 丢弃未声明字段),再校验与比对,
//     与 dispatch 的形状契约一致;`target` 单数 wire 形状不在候选中生成(dispatch 入口会
//     归一到 targets,直接调用 validateActionParams 不走归一,生成它只会得到假合法)。
//
// 判定「已列出」:同 skillId+actionType 且候选参数键值是某条已列出动作规范化参数的子集
// (例:桃 候选 {cardId} ⊂ 已列出 {cardId, targets:[自己]};cardId 值仍须相等)。
//
// 已知局限:
//   - 只探当前玩家的自由出牌窗口,不探回应型 pending(respond 已排除);
//   - 只探「座次实际持有/可达」的牌与目标组合,不做全牌堆/多卡组合枚举;
//   - 枚举里的转化/替代出法主 action 用影子卡 id + preceding,本探针只直接测真实牌 id;
//   - 部分技能需要 prompt 下发的动态选项(chooseOption/allocate 等),不是出牌窗口动作;
//   - 依赖引擎 validate 路径不改 state;为此每次窗口探测前后对 digestState 做一致性核对,
//     不一致记为 anomaly 上报。
import type {
  ActionEntry,
  Card,
  ClientMessage,
  GameState,
  GameView,
  Identity,
  Json,
  PendingSlot,
} from '../../src/engine/types';
import { createGameState } from '../../src/engine/types';
import {
  buildView,
  checkGameOver,
  digestState,
  dispatch,
  registerSkillsFromState,
  whenIdle,
} from '../../src/engine/index';
import { validateActionParams } from '../../src/engine/core/dispatch';
import { findActionEntry, hasBlockingPending } from '../../src/engine/core/skill';
import { applyAtom } from '../../src/engine/core/apply';
import { runDetached } from '../../src/engine/core/run-tracker';
import { createStandardDeck } from '../../src/engine/core/deck';
import { parseParams } from '../../src/engine/util/paramSchema';
import { createRng, shuffle } from '../../src/engine/util/rng';
import { allCharacters } from '../../src/engine/data/characters';
import { getCharacterMeta } from '../../src/engine/data/character-meta';
import type { SkillActionDef } from '../../src/gameview/types';
import {
  appendRespondActions,
  enumerateAvailableActions,
} from '../../src/gameview/availableActions';
import {
  clearRegistry,
  getActionsForPlayer,
  registerSkillActions,
} from '../../src/client/skillActionRegistry';
import { pickBestAction } from '../../src/ai/heuristics';
import { projectView } from '../../src/ai/viewProjector';
import '../../src/engine/atoms';

export const MAX_PROBE_ACTIONS = 600;
export const MAX_PROBE_STEPS = 4000;

/** 不同人数的身份配置(身份局标准牌数:5 人 1 忠 2 反 1 内,6 人 1 忠 3 反 1 内,
 *  7 人 2 忠 3 反 1 内,8 人 2 忠 4 反 1 内)。 */
const IDENTITY_POOLS: Record<number, Identity[]> = {
  5: ['主公', '忠臣', '反贼', '反贼', '内奸'],
  6: ['主公', '忠臣', '反贼', '反贼', '反贼', '内奸'],
  7: ['主公', '忠臣', '忠臣', '反贼', '反贼', '反贼', '内奸'],
  8: ['主公', '忠臣', '忠臣', '反贼', '反贼', '反贼', '反贼', '内奸'],
};

export interface ProbeMissingEvent {
  seed: number;
  game: number;
  step: number;
  seat: number;
  character: string;
  skillId: string;
  actionType: string;
  action: string;
  /** action-missing=整个 (skillId,actionType) 未被枚举; params-outside-listed=动作已枚举但该参数组合不被覆盖。 */
  kind: 'action-missing' | 'params-outside-listed';
  params: Record<string, Json>;
}

export interface ProbeMissingAggregate {
  action: string;
  kinds: string[];
  count: number;
  games: number;
  characters: string[];
  samples: Array<{
    seed: number;
    game: number;
    step: number;
    seat: number;
    character: string;
    params: Record<string, Json>;
  }>;
}

export interface ProbeGameSummary {
  seed: number;
  players: Array<{ seat: number; character: string; skills: string[] }>;
  steps: number;
  actions: number;
  probeStates: number;
  candidateChecks: number;
  missingCount: number;
  ended: boolean;
  anomalies: string[];
  error?: string;
}

export interface ProbeReport {
  games: ProbeGameSummary[];
  missing: ProbeMissingAggregate[];
  totalMissingEvents: number;
  totalProbeStates: number;
  totalCandidateChecks: number;
}

export interface ProbePlayWindowResult {
  checked: number;
  missing: ProbeMissingEvent[];
  anomalies: string[];
}

/** 键值稳定序列化(对象键排序),用于参数等价比较。 */
function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`).join(',')}}`;
}

function isNumberArray(value: unknown): value is number[] {
  return Array.isArray(value) && value.every((x) => typeof x === 'number');
}

/** 参数规范化:targets/target 归一为升序座次数组,cardIds 升序,其余键保留。 */
function canonicalParams(params: Record<string, Json>): Record<string, Json> {
  const out: Record<string, Json> = {};
  let targets: number[] | undefined;
  if (isNumberArray(params['targets'])) {
    targets = params['targets'].slice().sort((a, b) => a - b);
  } else if (typeof params['target'] === 'number') {
    targets = [params['target']];
  }
  if (targets !== undefined) out['targets'] = targets;
  if (typeof params['cardId'] === 'string') out['cardId'] = params['cardId'];
  if (Array.isArray(params['cardIds'])) {
    out['cardIds'] = params['cardIds']
      .filter((x): x is string => typeof x === 'string')
      .slice()
      .sort();
  }
  for (const key of Object.keys(params).sort()) {
    if (key === 'targets' || key === 'target' || key === 'cardId' || key === 'cardIds') continue;
    const value = params[key];
    if (value === undefined || value === null) continue;
    out[key] = value;
  }
  return out;
}

function actionKeyOf(skillId: string, actionType: string): string {
  return `${skillId}\0${actionType}`;
}

function canonicalActionKey(
  skillId: string,
  actionType: string,
  params: Record<string, Json>,
): string {
  return `${skillId}\0${actionType}\0${stableStringify(canonicalParams(params))}`;
}

/** 按 action 的 paramsSchema 投影(未声明字段丢弃,与 parseParams 语义一致);
 *  无 schema 返回 null 表示「原样使用」。schema 校验失败返回 undefined(候选直接跳过)。 */
function projectBySchema(
  entry: ActionEntry,
  raw: Record<string, Json>,
): Record<string, Json> | undefined | null {
  if (!entry.paramsSchema) return null;
  const parsed = parseParams(entry.paramsSchema, raw);
  if (!parsed.ok) return undefined;
  return parsed.value as Record<string, Json>;
}

/** 一条枚举动作(主消息或 preceding)的覆盖描述。 */
interface ListedAction {
  params: Record<string, Json>;
  validTargets: number[];
  minTarget: number;
  maxTarget: number;
  /** 有序槽位目标(如 借刀杀人 的「借刀目标 → 杀的目标」):候选按槽位逐个求解(resolveTargetSelection),
   *  `validTargets` 只是各槽候选的并集,不能按笛卡尔积口径判覆盖——这类动作的目标组合一律视为已覆盖。 */
  orderedSlots: boolean;
}

/** 候选参数是否被某条已列出动作覆盖。
 *  - 非目标字段:已列出动作未声明该键 → 视为引擎忽略的多余字段(不报);
 *    双方都有该键则值必须相等(cardIds 例外:枚举只给一份默认卡集,值由 UI 自选);
 *  - targets:已列出动作未声明目标域(validTargets 空)→ 忽略;否则要求候选目标
 *    全在 validTargets 内且个数在 [minTarget, maxTarget] 内;
 *  - 候选无 targets → 视为已覆盖(如 桃 枚举预填 [自己],候选只带 cardId)。 */
function coveredByListed(candidate: Record<string, Json>, listed: ListedAction[]): boolean {
  const candTargets = isNumberArray(candidate['targets']) ? candidate['targets'] : undefined;
  for (const item of listed) {
    const lp = item.params;
    let ok = true;
    for (const key of Object.keys(candidate)) {
      if (key === 'targets' || key === 'cardIds') continue;
      const lv = lp[key];
      if (lv === undefined) continue;
      if (stableStringify(lv) !== stableStringify(candidate[key])) {
        ok = false;
        break;
      }
    }
    if (!ok) continue;
    if (candTargets === undefined) return true;
    if (item.orderedSlots) return true;
    if (item.validTargets.length === 0) return true;
    if (candTargets.length < item.minTarget || candTargets.length > item.maxTarget) continue;
    if (candTargets.every((t) => item.validTargets.includes(t))) return true;
  }
  return false;
}

interface HeldCards {
  hand: Card[];
  equipment: Card[];
  allIds: string[];
  allCardNames: Set<string>;
}

function heldCardsOf(state: GameState, seat: number): HeldCards {
  const player = state.players[seat];
  const hand: Card[] = [];
  for (const id of player?.hand ?? []) {
    const card = state.cardMap[id];
    if (card) hand.push(card);
  }
  const equipment: Card[] = [];
  for (const id of Object.values(player?.equipment ?? {})) {
    if (!id) continue;
    const card = state.cardMap[id];
    if (card) equipment.push(card);
  }
  const allCardNames = new Set<string>();
  for (const card of Object.values(state.cardMap)) allCardNames.add(card.name);
  const allIds = [...new Set([...hand.map((c) => c.id), ...equipment.map((c) => c.id)])];
  return { hand, equipment, allIds, allCardNames };
}

/** 该座次「可能存在的 action」候选集合:onMount UI 注册表 + 玩家当前技能表 + 手牌牌名 + 回合管理,
 *  再经 findActionEntry 过滤为引擎实际注册的条目。 */
export function candidateActionEntries(
  state: GameState,
  seat: number,
): Array<{ skillId: string; actionType: string }> {
  const seen = new Map<string, { skillId: string; actionType: string }>();
  const add = (skillId: string, actionType: string): void => {
    if (actionType === 'respond' || actionType === 'skip') return;
    const key = actionKeyOf(skillId, actionType);
    if (!seen.has(key)) seen.set(key, { skillId, actionType });
  };
  const player = state.players[seat];
  if (!player) return [];
  for (const def of getActionsForPlayer(seat)) add(def.skillId, def.actionType);
  for (const skillId of player.skills) {
    for (const actionType of ['use', 'transform', 'end', 'start', 'recycle', 'recast']) {
      add(skillId, actionType);
    }
  }
  const held = heldCardsOf(state, seat);
  for (const card of [...held.hand, ...held.equipment]) add(card.name, 'use');
  add('回合管理', 'end');
  return [...seen.values()].filter(
    (x) => findActionEntry(state, x.skillId, seat, x.actionType) !== undefined,
  );
}

function candidateTargetSets(state: GameState): number[][] {
  const alive = state.players.filter((p) => p.alive).map((p) => p.index);
  const sets: number[][] = [];
  for (const t of alive) sets.push([t]);
  for (let i = 0; i < alive.length; i++) {
    for (let j = i + 1; j < alive.length; j++) sets.push([alive[i], alive[j]]);
  }
  return sets;
}

/** 生成某 action 的候选参数:先单维候选,单维全败时再补交叉组合(见文件头说明)。 */
function buildCandidateParams(
  state: GameState,
  seat: number,
  skillId: string,
  actionType: string,
): Record<string, Json>[] {
  const held = heldCardsOf(state, seat);
  const isCardAction = actionType === 'use' && held.allCardNames.has(skillId);
  let pool: string[];
  if (isCardAction) {
    // 卡牌 use action(skillId=卡名):只有同名手牌可能通过 validate(require 手牌含该牌)。
    pool = [...new Set(held.hand.filter((c) => c.name === skillId).map((c) => c.id))];
  } else {
    pool = held.allIds;
  }
  const targetSets = candidateTargetSets(state);
  const single: Record<string, Json>[] = [{}];
  for (const c of pool) {
    single.push({ cardId: c });
    if (!isCardAction) single.push({ cardIds: [c] });
  }
  for (const ts of targetSets) single.push({ targets: ts });
  single.push({ choice: true }, { choice: false }, { confirmed: true }, { confirmed: false });

  const combos: Record<string, Json>[] = [];
  for (const c of pool) {
    for (const ts of targetSets) {
      combos.push({ cardId: c, targets: ts });
      if (!isCardAction) combos.push({ cardIds: [c], targets: ts });
    }
    combos.push({ cardId: c, choice: true }, { cardId: c, choice: false });
  }
  return [...single, ...combos];
}

/** 探测一个自由出牌窗口:穷举参数 validate,返回未枚举动作。纯只读(前后 digest 核对)。 */
export function probePlayWindow(
  state: GameState,
  seat: number,
  meta: { seed: number; game: number; step: number },
): ProbePlayWindowResult {
  const anomalies: string[] = [];
  const view: GameView = buildView(state, seat);
  const skillActions: SkillActionDef[] = getActionsForPlayer(seat);
  const listed = enumerateAvailableActions(view, seat, skillActions);
  appendRespondActions(view, skillActions, listed, seat);

  const listedByAction = new Map<string, ListedAction[]>();
  const addListed = (
    skillId: string,
    actionType: string,
    rawParams: Record<string, Json>,
    validTargets: number[],
    minTarget: number,
    maxTarget: number,
    orderedSlots = false,
  ): void => {
    const entry = findActionEntry(state, skillId, seat, actionType);
    let eff: Record<string, Json>;
    if (entry) {
      const projected = projectBySchema(entry, rawParams);
      if (projected === undefined) return;
      eff = projected ?? rawParams;
    } else {
      eff = rawParams;
    }
    const key = actionKeyOf(skillId, actionType);
    const arr = listedByAction.get(key) ?? [];
    arr.push({ params: canonicalParams(eff), validTargets, minTarget, maxTarget, orderedSlots });
    listedByAction.set(key, arr);
  };
  for (const action of listed) {
    const message: ClientMessage = action.message;
    const declaredTargets = isNumberArray(message.params['targets']) ? message.params['targets'].length : 1;
    const min = action.minTarget ?? 1;
    const max = action.maxTarget ?? Math.max(declaredTargets, 1);
    addListed(
      message.skillId,
      message.actionType,
      message.params,
      action.validTargets ?? [],
      min,
      max,
      (action.targetSelection?.slots?.length ?? 0) > 0,
    );
    // 转化技的 transform action 作为 preceding 子动作出现:它也属于「已枚举」的动作。
    for (const pre of message.preceding ?? []) {
      addListed(pre.skillId, pre.actionType, pre.params, [], 0, 0);
    }
  }

  const digestBefore = digestState(state);
  const missing: ProbeMissingEvent[] = [];
  let checked = 0;
  const player = state.players[seat];
  for (const { skillId, actionType } of candidateActionEntries(state, seat)) {
    const entry = findActionEntry(state, skillId, seat, actionType);
    if (!entry) continue;
    // 声明型动作(如 直谏 的通用 use 与枚举器声明的 use:<栏位> 变体)是同一能力的两种入口:
    // 引擎侧通用 actionType 没有被单独枚举,但它的 `actionType:<声明>` 变体被枚举即视为客户端已覆盖。
    let listedParams = listedByAction.get(actionKeyOf(skillId, actionType));
    if (!listedParams) {
      const variantPrefix = actionKeyOf(skillId, `${actionType}:`);
      for (const [key, val] of listedByAction) {
        if (key.startsWith(variantPrefix)) listedParams = [...(listedParams ?? []), ...val];
      }
    }
    const allCandidates = buildCandidateParams(state, seat, skillId, actionType);
    const seenKeys = new Set<string>();
    let singleDimValid = false;
    let candidateIndex = 0;
    for (const raw of allCandidates) {
      // buildCandidateParams 的布局:单维段在前、交叉段在后;第一个交叉项紧跟最后一个 choice 后。
      // 由 singleDimValid 决定是否进入交叉段(单维已有合法解则跳过,抑制无关字段假阳性)。
      const isCombo = raw['targets'] !== undefined && raw['cardId'] !== undefined;
      const isCardIdsCombo = raw['targets'] !== undefined && raw['cardIds'] !== undefined;
      const isCardChoiceCombo = raw['cardId'] !== undefined && raw['choice'] !== undefined;
      const inComboSection = isCombo || isCardIdsCombo || isCardChoiceCombo;
      if (inComboSection && singleDimValid) continue;
      candidateIndex++;
      if (candidateIndex > 2000) break;
      const projected = projectBySchema(entry, raw);
      const eff = projected === undefined ? undefined : (projected ?? raw);
      if (eff === undefined) continue;
      const canon = canonicalParams(eff);
      const key = canonicalActionKey(skillId, actionType, eff);
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      checked++;
      let reason: string | null;
      try {
        reason = validateActionParams(state, entry, eff);
      } catch (thrown) {
        anomalies.push(
          `validate 抛错 ${skillId}:${actionType} params=${JSON.stringify(canon)}: ${
            thrown instanceof Error ? thrown.message : String(thrown)
          }`,
        );
        continue;
      }
      if (reason !== null) continue;
      if (!inComboSection) singleDimValid = true;
      const kind: ProbeMissingEvent['kind'] = listedParams ? 'params-outside-listed' : 'action-missing';
      if (listedParams && coveredByListed(canon, listedParams)) continue;
      missing.push({
        seed: meta.seed,
        game: meta.game,
        step: meta.step,
        seat,
        character: player?.character ?? '',
        skillId,
        actionType,
        action: `${skillId}:${actionType}`,
        kind,
        params: canon,
      });
      // 整类缺失只需一条最小样例(该 key 下其它参数变体不再重复计数)。
      if (kind === 'action-missing') break;
    }
  }
  if (digestState(state) !== digestBefore) {
    anomalies.push(
      `validate 路径修改了 state(探针副作用): step=${meta.step} seat=${seat}`,
    );
  }
  return { checked, missing, anomalies };
}

interface ActCandidate {
  seat: number;
  actions: ReturnType<typeof enumerateAvailableActions>;
  slot?: PendingSlot;
}

/** 与 tests/integration/selfplay.test.ts 的 candidatesOf 逐字同构。 */
function candidatesOf(state: GameState): ActCandidate[] {
  const out: ActCandidate[] = [];
  const entries = [...state.pendingSlots.entries()];
  const broadcast = entries.find(([key]) => key < 0);
  if (broadcast) {
    const [, slot] = broadcast;
    const skipped = slot.skippedPlayers ?? new Set<number>();
    const seat = state.players.find((p) => p.alive && !skipped.has(p.index))?.index;
    if (seat !== undefined) {
      const view = buildView(state, seat);
      const actions = enumerateAvailableActions(view, seat, getActionsForPlayer(seat));
      appendRespondActions(view, getActionsForPlayer(seat), actions, seat);
      out.push({ seat, actions, slot });
    }
    return out;
  }
  const blocking = entries.filter(([, slot]) => slot.isBlocking);
  for (const [key, slot] of blocking.length > 0 ? blocking : entries) {
    if (key < 0) continue;
    const view = buildView(state, key);
    const actions = enumerateAvailableActions(view, key, getActionsForPlayer(key));
    appendRespondActions(view, getActionsForPlayer(key), actions, key);
    out.push({ seat: key, actions, slot });
  }
  return out;
}

/** 随机组局:5–8 名不重复武将、身份局身份配比、标准牌堆、主公起手 5 张。 */
function makeRandomGame(seed: number): {
  state: GameState;
  players: Array<{ seat: number; character: string; skills: string[] }>;
} {
  const charRng = createRng(seed);
  const n = 5 + Math.floor(charRng.next() * 4);
  const chars = shuffle([...allCharacters], charRng).slice(0, n);
  const deckRng = createRng((seed ^ 0x5bd1e995) >>> 0);
  const cards = shuffle(createStandardDeck(), deckRng);
  const cardMap: Record<string, Card> = {};
  for (const c of cards) cardMap[c.id] = c;
  const deck = cards.map((c) => c.id);
  const identities = IDENTITY_POOLS[n];

  const players = chars.map((raw, i) => {
    const meta = getCharacterMeta(raw.name);
    const maxHealth = meta?.maxHealth ?? 4;
    return {
      index: i,
      name: `P${i}`,
      character: raw.name,
      health: maxHealth,
      maxHealth,
      alive: true,
      hand: [] as string[],
      equipment: {},
      skills: [...(meta?.skills ?? []), '回合管理'],
      vars: {},
      marks: [] as never[],
      pendingTricks: [] as never[],
      tags: [] as string[],
      judgeZone: [] as string[],
      identity: identities[i],
      faction: meta?.faction ?? ('群' as const),
    };
  });
  let cursor = 0;
  players.forEach((p, i) => {
    const count = i === 0 ? 5 : 4;
    p.hand.push(...deck.slice(cursor, cursor + count));
    cursor += count;
  });

  const state = createGameState({
    players,
    cardMap,
    zones: { deck: deck.slice(cursor), discardPile: [], processing: [] },
    currentPlayerIndex: 0,
    phase: '准备',
    turn: { round: 1, phase: '准备', vars: {} },
    rngSeed: seed,
  });
  state.config = { mode: '身份局', timeoutSec: 30 };
  return {
    state,
    players: players.map((p) => ({ seat: p.index, character: p.character, skills: [...p.skills] })),
  };
}

/** 跑一局随机自对弈并在每个出牌窗口调用探针(只采集,不修)。 */
export async function runProbeGame(
  gameIndex: number,
  seed: number,
  sink: ProbeMissingEvent[],
): Promise<ProbeGameSummary> {
  const summary: ProbeGameSummary = {
    seed,
    players: [],
    steps: 0,
    actions: 0,
    probeStates: 0,
    candidateChecks: 0,
    missingCount: 0,
    ended: false,
    anomalies: [],
  };
  let state: GameState | undefined;
  try {
    const built = makeRandomGame(seed);
    const st = built.state;
    state = st;
    summary.players = built.players;
    const engineErrors: Error[] = [];
    st.onError = (e) => engineErrors.push(e);

    await registerSkillsFromState(st);
    clearRegistry();
    for (const p of st.players) await registerSkillActions(p.index, p.skills);

    // 启动第一回合:必须持有一个 run credit(runDetached,与 dispatch 的 execute 同款记账)——
    // 主公首个自动阶段若有技能询问,无 credit 的 applyAtom 会挂到 30s 真实超时并绕过该询问。
    runDetached(st, async (s) => {
      await applyAtom(s, { type: '回合开始', player: 0 });
      await applyAtom(s, { type: '阶段开始', player: 0, phase: '准备' });
      await applyAtom(s, { type: '阶段结束', player: 0, phase: '准备' });
    });
    await whenIdle(st);

    let gameOver = false;
    let actions = 0;
    for (let step = 0; step < MAX_PROBE_STEPS && actions < MAX_PROBE_ACTIONS && !gameOver; step++) {
      summary.steps = step + 1;
      const over = await checkGameOver(st);
      if (over.gameOver) {
        gameOver = true;
        summary.ended = true;
        break;
      }
      const silentSlots = [...st.pendingSlots.entries()].filter(
        ([key, slot]) =>
          slot.isBlocking && buildView(st, key).pending?.responseMode === 'silent',
      );
      if (silentSlots.length > 0) {
        for (const [, slot] of silentSlots) await slot._fireTimeoutNow?.();
        await whenIdle(st);
        continue;
      }
      const cur = st.currentPlayerIndex;
      if (st.phase === '出牌' && !hasBlockingPending(st) && st.players[cur]?.alive === true) {
        const probe = probePlayWindow(st, cur, { seed, game: gameIndex, step });
        summary.probeStates++;
        summary.candidateChecks += probe.checked;
        for (const m of probe.missing) sink.push(m);
        summary.missingCount += probe.missing.length;
        summary.anomalies.push(...probe.anomalies);
      }

      const candidates = candidatesOf(st).filter((c) => c.actions.length > 0);
      if (candidates.length === 0) {
        summary.anomalies.push(`step ${step}: 有 pending 但枚举不出任何动作`);
        break;
      }
      const cand = candidates.sort((a, b) => a.seat - b.seat)[0];
      const view = buildView(st, cand.seat);
      const chosen = pickBestAction(projectView(view), cand.actions) ?? cand.actions[0];
      if (!chosen) {
        summary.anomalies.push(`step ${step}: 无法选出一个动作`);
        break;
      }
      const isBlocking = cand.slot ? cand.slot.isBlocking : true;
      const message = {
        ...chosen.message,
        ownerId: cand.seat,
        baseSeq: st.seq,
        ...(isBlocking ? { pendingSeq: st.seq } : {}),
      };
      const result = await dispatch(st, message);
      const settleError = await result.settle;
      if (settleError) throw settleError;
      if (!result.accepted) {
        const entry = findActionEntry(st, message.skillId, cand.seat, message.actionType);
        const why = entry?.validate(st, message.params) ?? 'action entry not found';
        summary.anomalies.push(
          `step ${step}: 枚举动作被拒 ${message.skillId}:${message.actionType} seat=${cand.seat} why=${why}`,
        );
        break;
      }
      actions++;
      if (engineErrors.length > 0) {
        summary.anomalies.push(`step ${step}: 引擎抛错 ${engineErrors[0]?.message ?? '?'}`);
        engineErrors.length = 0;
        break;
      }
    }
    summary.actions = actions;
  } catch (err) {
    summary.error = err instanceof Error ? (err.stack ?? err.message) : String(err);
  } finally {
    if (state) {
      for (const slot of state.pendingSlots.values()) {
        try {
          slot.pause();
        } catch {
          // 探针收尾尽力而为:slot 已清理/已超时都无需再暂停
        }
      }
      state.onError = undefined;
    }
  }
  return summary;
}

function aggregateMissing(events: ProbeMissingEvent[]): ProbeMissingAggregate[] {
  const map = new Map<
    string,
    {
      action: string;
      kinds: Set<string>;
      count: number;
      games: Set<number>;
      seeds: Set<number>;
      characters: Set<string>;
      samples: ProbeMissingAggregate['samples'];
    }
  >();
  for (const ev of events) {
    let agg = map.get(ev.action);
    if (!agg) {
      agg = {
        action: ev.action,
        kinds: new Set(),
        count: 0,
        games: new Set(),
        seeds: new Set(),
        characters: new Set(),
        samples: [],
      };
      map.set(ev.action, agg);
    }
    agg.count++;
    agg.kinds.add(ev.kind);
    agg.games.add(ev.game);
    agg.seeds.add(ev.seed);
    agg.characters.add(ev.character);
    agg.samples.push({
      seed: ev.seed,
      game: ev.game,
      step: ev.step,
      seat: ev.seat,
      character: ev.character,
      params: ev.params,
    });
  }
  return [...map.values()]
    .map((agg) => {
      // params 样例去重,最多留 3 条
      const seen = new Set<string>();
      const samples: ProbeMissingAggregate['samples'] = [];
      for (const s of agg.samples) {
        const sig = stableStringify(s.params);
        if (seen.has(sig)) continue;
        seen.add(sig);
        samples.push(s);
        if (samples.length >= 3) break;
      }
      return {
        action: agg.action,
        kinds: [...agg.kinds].sort(),
        count: agg.count,
        games: agg.games.size,
        characters: [...agg.characters].sort(),
        samples,
      };
    })
    .sort((a, b) => b.count - a.count || a.action.localeCompare(b.action));
}

/** 跑 N 局随机自对弈并聚合漏枚举清单。seeds 缺省为 10 个固定不同种子(可重复)。 */
export async function runEnumerationCoverageProbe(
  games = 10,
  seeds?: number[],
): Promise<ProbeReport> {
  const chosenSeeds = seeds ?? Array.from({ length: games }, (_, i) => 20261201 + i * 977);
  const events: ProbeMissingEvent[] = [];
  const summaries: ProbeGameSummary[] = [];
  for (let i = 0; i < chosenSeeds.length; i++) {
    summaries.push(await runProbeGame(i, chosenSeeds[i], events));
  }
  return {
    games: summaries,
    missing: aggregateMissing(events),
    totalMissingEvents: events.length,
    totalProbeStates: summaries.reduce((n, s) => n + s.probeStates, 0),
    totalCandidateChecks: summaries.reduce((n, s) => n + s.candidateChecks, 0),
  };
}

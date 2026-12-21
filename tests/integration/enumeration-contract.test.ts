// tests/integration/enumeration-contract.test.ts — 多种子「客户端枚举 → 引擎必接受」常驻契约
//
// 目的:把本项目最高频 bug 类「浏览器 / 无头 / AI 枚举出的动作被引擎 validate 拒绝(客户端能点、
// 引擎不认)」做成多种子回归与度量。tests/integration/selfplay.test.ts 只跑固定种子 4 将 1 局;
// 本文件每局随机 5–8 名不重复武将 + 身份局身份配比,玩家用确定性贪心策略(pickBestAction,与
// selfplay / tests/engine/action-coverage-probe.ts 的 setup 同构)推进,同一种子可复现同一局。
//
// 每个稳定点(无挂起 run)对**全部**候选座次跑 src/server/action-audit.ts 的 auditActionEnumeration
// (buildView → enumerateBotActions → 逐个 validateClientMessage,与服务端运行期审计同源):
//   - 广播型 pending(target<0):全部存活且尚未 skip 的座次;
//   - 有阻塞型 pending:阻塞槽的全部座次;
//   - 否则:pendingSlots 的非广播键(出牌窗口等座次专属槽)。
// 座次集合与 GameSession.actionAuditSeat 同构——那边每个稳定点只轮转审 1 个座次,这里审全部。
//
// 断言(每局):
//   1. 零漂移:枚举出的非 skip 动作全部被 validateClientMessage 接受;失败消息打印按
//      `skillId:actionType:reason` 聚合的清单(每类带样例 params / 座次 / phase)。
//   2. 零引擎 error(state.onError 全程为空),且驱动对局的那个枚举动作 dispatch 必被接受。
//   3. 纯度:审计前后 digestState(state) 不变(审计是只读旁路)。
//   4. 无停滞:按**各座次自身的派发序列**计连续串(`__skip:skip` 是广播槽的协议性放弃,不计也不打断;
//      回合切换归零),同一座次同一回合内连续派发同一 `skillId:actionType` 不得超过
//      STAGNATION_THRESHOLD 次;对局必须在 MAX_ACTIONS / MAX_STEPS 内分出胜负。每局按座次统计
//      `skillId:actionType` 派发数、最长连续串与单回合峰值,未结束的对局另附最近若干次派发的
//      滑动窗口(报告 JSON + 失败消息),用于区分「贪心策略停滞 / 引擎限一次未记上 / 只是局长」。
//      贪心策略本身带循环记忆(与生产 bot 共用 src/ai/loopGuard.ts 的 LoopGuard):同一局面指纹
//      **连续重复**(重复之重复,见 LOOP_REPEAT_BAN_THRESHOLD)时,其间派发过的「无进展动作」
//      (如 激将 无人应答)在同局面下不再重复选(该座次还有别的候选时);每次避开记入报告
//      policyLoops(仅提示,不算失败)。只重复一次不记(如 界求援 虚拟杀重新 使用牌 使 朱雀羽扇
//      confirm 在同态再现,并非死循环)。
//   5. 负向诊断:枚举不出动作的 pending(requestType / prompt 原文 / 两份技能目录)与被 dispatch 拒绝的
//      动作(reason / player.skills 前后对照 / 目录里引擎没有的声明)都把定位信息写进异常与报告。
//
// 配置(环境变量):
//   默认开启(常驻门禁)。ENUM_CONTRACT_SKIP=1 可临时跳过——只用于「技能漂移修复正在落地、已知会红」
//                                的定向调试,提交前必须去掉。
//   ENUM_CONTRACT_GAMES=<n>      局数,默认 40(约 15–20 秒;60 局约 26 秒,覆盖约 300 人次武将);
//                                第 i 局种子 = BASE_SEED + i * SEED_STRIDE,同一种子可复现同一局。
//   ENUM_CONTRACT_ONLY=<i,j,…>  只跑指定局号(定向复现,忽略 ENUM_CONTRACT_GAMES)。
//   ENUM_CONTRACT_REPORT=<path>  聚合报告(JSON)落盘路径,默认 /tmp/enum-contract-report.json;
//                                在 afterAll 写入,断言失败时同样产出。
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Card, GameState, Identity, Json, PendingSlot } from '../../src/engine/types';
import { createGameState } from '../../src/engine/types';
import {
  buildView,
  checkGameOver,
  digestState,
  dispatch,
  registerSkillsFromState,
  whenIdle,
} from '../../src/engine/index';
import { findActionEntry } from '../../src/engine/core/skill';
import { applyAtom } from '../../src/engine/core/apply';
import { runDetached } from '../../src/engine/core/run-tracker';
import { createStandardDeck } from '../../src/engine/core/deck';
import { createRng, shuffle } from '../../src/engine/util/rng';
import { allCharacters } from '../../src/engine/data/characters';
import { getCharacterMeta } from '../../src/engine/data/character-meta';
import type { SkillActionDef } from '../../src/gameview/types';
import {
  appendRespondActions,
  enumerateAvailableActions,
} from '../../src/gameview/availableActions';
import { getPendingRequestType } from '../../src/gameview/pendingRespond';
import {
  clearRegistry,
  getActionsForPlayer,
  registerSkillActions,
} from '../../src/client/skillActionRegistry';
import { pickBestAction } from '../../src/ai/heuristics';
import {
  canonicalJson,
  createLoopGuard,
  dispatchKeyOf,
  dispatchedParamsOf,
  progressFingerprint,
} from '../../src/ai/loopGuard';
import { projectView } from '../../src/ai/viewProjector';
import { botSkillActions, enumerateBotActions } from '../../src/server/bot';
import type { ActionDrift, ActionDriftKind } from '../../src/server/action-audit';
import { auditActionEnumeration } from '../../src/server/action-audit';
import '../../src/engine/atoms';

const BASE_SEED = 20261221;
const SEED_STRIDE = 7919;
// 8 人局里广播型 pending(无懈可击窗口等)按契约要逐个存活座次 `__skip:skip` 推进,再叠加多步
// respond 提示链(界巧变 / 奇制 等),实测 600 个动作只够跑 ~3 轮(8 人局跳过占比可达 75%,
// 24 局里 2 局 600 动作未结束而最快杀完的 8 人局用了 295 动作)→ 上限按「足以收敛到分出胜负」定 1200。
// 1200 仍不足以收敛部分长局(第 82 局 round=14 存活 5/7 时耗尽动作,无停滞)→ 提到 2000。
const MAX_ACTIONS = 2000;
// 步数上限沿用原 4000/1200 ≈ 3.3 的动作/步比例同步放大。
const MAX_STEPS = 6600;
const DEFAULT_GAMES = 40;
const DEFAULT_REPORT_PATH = '/tmp/enum-contract-report.json';
/** 每类漂移在报告 / 失败消息里保留的 params 去重样例数上限。 */
const MAX_SAMPLES_PER_DRIFT = 3;
const PER_GAME_TIMEOUT_MS = 180_000;
/** 同一座次在自身派发序列里(同一回合内、不计 skip)连续派发同一 `skillId:actionType` 超过此次数
 *  即判停滞(失败)。8 人局合法多步链的实测/理论上限是 奇制 8 目标 × 3 步 = 24。 */
const STAGNATION_THRESHOLD = 30;
/** 广播槽的协议性放弃:每个存活座次对每个广播询问各发一次,不算动作也不打断连续串。 */
const SKIP_ACTION_KEY = '__skip:skip';
/** 未结束对局写入报告的「最近若干次派发」滑动窗口大小(停滞诊断用)。 */
const RECENT_ACTIONS_WINDOW = 60;
/** 派发样例 params 序列化后的截断长度。 */
const PARAMS_SAMPLE_MAX_LENGTH = 200;

const requestedGames = Number(process.env.ENUM_CONTRACT_GAMES);
const gameCount =
  Number.isFinite(requestedGames) && requestedGames >= 1 ? Math.floor(requestedGames) : DEFAULT_GAMES;
/** 实际运行的局号:ENUM_CONTRACT_ONLY 指定时只跑这些局(去重升序),否则 0..gameCount-1。 */
const gameIds: number[] = process.env.ENUM_CONTRACT_ONLY
  ? [
      ...new Set(
        process.env.ENUM_CONTRACT_ONLY.split(',')
          .map((s) => Number(s.trim()))
          .filter((n) => Number.isInteger(n) && n >= 0),
      ),
    ].sort((a, b) => a - b)
  : Array.from({ length: gameCount }, (_, i) => i);
const reportPath = process.env.ENUM_CONTRACT_REPORT ?? DEFAULT_REPORT_PATH;

// ─── 组局与推进(与 selfplay / action-coverage-probe 同构) ─────────────────────

/** 不同人数的身份配置(身份局标准牌数:5 人 1 忠 2 反 1 内,6 人 1 忠 3 反 1 内,
 *  7 人 2 忠 3 反 1 内,8 人 2 忠 4 反 1 内)。 */
const IDENTITY_POOLS: Record<number, Identity[]> = {
  5: ['主公', '忠臣', '反贼', '反贼', '内奸'],
  6: ['主公', '忠臣', '反贼', '反贼', '反贼', '内奸'],
  7: ['主公', '忠臣', '忠臣', '反贼', '反贼', '反贼', '内奸'],
  8: ['主公', '忠臣', '忠臣', '反贼', '反贼', '反贼', '反贼', '内奸'],
};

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

interface ActCandidate {
  seat: number;
  actions: ReturnType<typeof enumerateAvailableActions>;
  slot?: PendingSlot;
  /** 该候选对应的 pendingSlots key(广播槽是负数 key)。 */
  slotKey: number;
}

/** 与 tests/integration/selfplay.test.ts 的 candidatesOf 同构,并额外排除死亡座次(见下)。 */
function candidatesOf(state: GameState): ActCandidate[] {
  const out: ActCandidate[] = [];
  const entries = [...state.pendingSlots.entries()];
  // 广播型 pending(无懈可击等)优先:它阻塞一切主动操作,且是「累积 skip」语义——
  // 必须逐座次推进,不能反复让同一个座次 skip(Set 幂等,否则永远凑不齐全员)。
  const broadcast = entries.find(([key]) => key < 0);
  if (broadcast) {
    const [broadcastKey, slot] = broadcast;
    const skipped = slot.skippedPlayers ?? new Set<number>();
    const seat = state.players.find((p) => p.alive && !skipped.has(p.index))?.index;
    if (seat !== undefined) {
      const view = buildView(state, seat);
      const actions = enumerateAvailableActions(view, seat, getActionsForPlayer(seat));
      appendRespondActions(view, getActionsForPlayer(seat), actions, seat);
      out.push({ seat, actions, slot, slotKey: broadcastKey });
    }
    return out;
  }
  // 阻塞型 pending 存在时,出牌窗口不可操作(引擎 hasBlockingPending 门控),只回应阻塞槽。
  const blocking = entries.filter(([, slot]) => slot.isBlocking);
  for (const [key, slot] of blocking.length > 0 ? blocking : entries) {
    if (key < 0) continue;
    // 死亡座次不派发动作:引擎死亡流程目前不会清理死亡座次的 pending(典型=出牌阶段中
    // 死亡的 出牌窗口,key 仍为该座次),而 view.pending 对死亡视角投影为 null(visibleSlot
    // 要求存活),会在死座次上枚举出必拒(「你已死亡」)或语义错误(如 回合管理:end)的动作。
    // 残留的非阻塞槽由主循环按超时推进;审计候选集 auditSeatsOf 本就不含死亡座次。
    if (state.players[key]?.alive !== true) continue;
    const view = buildView(state, key);
    const actions = enumerateAvailableActions(view, key, getActionsForPlayer(key));
    appendRespondActions(view, getActionsForPlayer(key), actions, key);
    out.push({ seat: key, actions, slot, slotKey: key });
  }
  return out;
}

// ─── 稳定点审计:全部候选座次 ─────────────────────────────────────────────────

/** 本稳定点的候选座次全集(与 GameSession.actionAuditSeat 同构,只是不轮转、返回整个 pool)。 */
function auditSeatsOf(state: GameState): number[] {
  const entries = [...state.pendingSlots.entries()];
  const broadcast = entries.find(([key]) => key < 0);
  if (broadcast) {
    const skipped = broadcast[1].skippedPlayers ?? new Set<number>();
    return state.players.filter((p) => p.alive && !skipped.has(p.index)).map((p) => p.index);
  }
  const blocking = entries.filter(([, slot]) => slot.isBlocking);
  return (blocking.length > 0 ? blocking : entries)
    .map(([key]) => key)
    .filter((key) => key >= 0 && state.players[key]?.alive === true);
}

interface DriftEvent extends ActionDrift {
  game: number;
  seed: number;
  step: number;
  character: string;
  phase: string;
}

interface StablePointAudit {
  seats: number[];
  /** 枚举出的非 skip 动作数(skip 是槽位放弃而非动作,审计同样跳过)。 */
  auditedActions: number;
  drifts: DriftEvent[];
  purity: string[];
  /** 取技能目录期间 state 已被定时器推进:本稳定点作废,由下一轮重新审计。 */
  moved: boolean;
}

/** 审计一个稳定点的全部候选座次,纯只读。 */
async function auditStablePoint(
  state: GameState,
  meta: { game: number; seed: number; step: number },
  actionKinds: Set<string>,
): Promise<StablePointAudit> {
  const seats = auditSeatsOf(state);
  const seq = state.seq;
  // 技能目录首个 await 会动态加载技能模块:先取齐,再进入无 await 的同步段。
  const catalogs = new Map<number, SkillActionDef[]>();
  for (const seat of seats) catalogs.set(seat, await botSkillActions(state, seat));
  if (state.seq !== seq) {
    return { seats, auditedActions: 0, drifts: [], purity: [], moved: true };
  }

  // 纯度核对:两个 digest 之间不得出现 await(定时器是宏任务,同步段内无法插入)。
  const digestBefore = digestState(state);
  const drifts: DriftEvent[] = [];
  let auditedActions = 0;
  for (const seat of seats) {
    const skillActions = catalogs.get(seat) ?? [];
    for (const drift of auditActionEnumeration(state, seat, skillActions)) {
      drifts.push({
        ...drift,
        ...meta,
        character: state.players[seat]?.character ?? '',
        phase: state.phase,
      });
    }
    auditedActions += tallyEnumerated(state, seat, skillActions, actionKinds);
  }
  const purity: string[] = [];
  if (digestState(state) !== digestBefore) {
    purity.push(
      `game=${meta.game} seed=${meta.seed} step=${meta.step} seats=[${seats.join(',')}] 审计前后 state 摘要不一致(审计改动了 state)`,
    );
  }
  return { seats, auditedActions, drifts, purity, moved: false };
}

/** 本座次枚举出的非 skip 动作数,并记录出现过的 `skillId:actionType` 种类。
 *  枚举器抛错时 auditActionEnumeration 已记一条 enumerationError 漂移,这里计 0 不重复上报。 */
function tallyEnumerated(
  state: GameState,
  seat: number,
  skillActions: SkillActionDef[],
  actionKinds: Set<string>,
): number {
  let count = 0;
  for (const action of enumerateBotActions(buildView(state, seat), seat, skillActions)) {
    if (action.message.actionType === 'skip') continue;
    count++;
    actionKinds.add(`${action.message.skillId}:${action.message.actionType}`);
  }
  return count;
}

// ─── 聚合 / 报告 ───────────────────────────────────────────────────────────────

interface DriftSample {
  game: number;
  seed: number;
  step: number;
  seat: number;
  character: string;
  phase: string;
  description: string;
  params: Record<string, Json>;
}

interface DriftAggregate {
  /** `skillId:actionType:reason` */
  key: string;
  skillId: string;
  actionType: string;
  kind: ActionDriftKind;
  reason: string;
  count: number;
  games: number[];
  seats: number[];
  characters: string[];
  phases: string[];
  samples: DriftSample[];
}

interface GameResult {
  game: number;
  seed: number;
  players: Array<{ seat: number; character: string; skills: string[] }>;
  steps: number;
  actions: number;
  /** 其中 `__skip:skip` 的次数(广播型 pending 逐座次 skip 的占比,停滞诊断用)。 */
  skipActions: number;
  stablePoints: number;
  audits: number;
  auditedActions: number;
  driftEvents: number;
  movedStablePoints: number;
  ended: boolean;
  /** 结束时的轮次 / 存活人数(未结束的对局同样记录,证明游戏仍在推进)。 */
  finalRound: number;
  aliveAtEnd: number;
  durationMs: number;
  drifts: DriftAggregate[];
  engineErrors: string[];
  purity: string[];
  anomalies: string[];
  /** 停滞(同一座次连续派发同一动作超阈值)的描述;无则 null。 */
  stagnation: string | null;
  /** 每个座次按 `skillId:actionType` 的派发计数(降序)。 */
  actionTally: SeatActionCount[];
  /** 同一座次在自身派发序列里(同一回合内、不计 skip)连续派发同一 `skillId:actionType` 的最长串。 */
  longestRepeat: RepeatRun | null;
  /** 单回合内同座次同动作派发数的峰值(前 3)。 */
  turnRepeats: TurnRepeat[];
  /** 最近若干次派发(仅未结束的对局非空)。 */
  lastActions: ActionRecord[];
  /** 贪心循环记忆避开「同局面无进展动作」的记录(按 座次+动作+params 聚合)。 */
  policyLoops: PolicyLoop[];
}

interface SeatActionCount {
  seat: number;
  character: string;
  /** `skillId:actionType` */
  action: string;
  count: number;
}

interface RepeatRun {
  seat: number;
  character: string;
  action: string;
  count: number;
  firstStep: number;
  lastStep: number;
  /** 去重后的 params 样例(最多 MAX_SAMPLES_PER_DRIFT 条)。 */
  paramsSamples: string[];
}

/** 某座次当前的连续串(含其所在回合;回合切换即归零)。 */
interface SeatRun extends RepeatRun {
  /** `${round}\0${turnSeat}` */
  turnKey: string;
}

interface TurnRepeat extends SeatActionCount {
  round: number;
  /** 该回合的出牌者座次。 */
  turnSeat: number;
}

interface ActionRecord {
  step: number;
  seat: number;
  action: string;
  params: string;
}

/** 贪心循环记忆的一次避开记录(同一局面指纹下不再选的无进展动作)。 */
interface PolicyLoop {
  seat: number;
  character: string;
  /** `skillId:actionType` */
  action: string;
  params: string;
  /** 在同一局面下被避开的次数。 */
  avoided: number;
  firstStep: number;
  lastStep: number;
}

/** 「有 pending 但客户端枚举不出任何动作」现场的定位信息(哪类 prompt 缺枚举路径)。 */
interface NoActionPending {
  game: number;
  seed: number;
  step: number;
  seat: number | null;
  character: string;
  /** 该座次是否存活(已死座次的 slot 在 buildView 里投影为 null——引擎在向死人询问)。 */
  alive: boolean | null;
  initialSkills: string[];
  skills: string[];
  slotKey: number | null;
  isBlocking: boolean;
  slotAtom: Json;
  /** buildView 投影给该座次的 pending(含 requestType / prompt 原文);null = 视图里没有 pending。 */
  pendingView: Json | null;
  requestType: string;
  promptType: string;
  /** 客户端注册表路径(getActionsForPlayer)的 `skillId:actionType` 清单——驱动对局用的目录。 */
  clientCatalog: string[];
  /** 服务端 bot 路径(botSkillActions,按 skills 签名刷新)的清单——审计用的目录。 */
  botCatalog: string[];
}

interface ContractReport {
  baseSeed: number;
  seedStride: number;
  games: number;
  gameIds: number[];
  elapsedMs: number;
  totals: {
    steps: number;
    actions: number;
    skipActions: number;
    stablePoints: number;
    audits: number;
    auditedActions: number;
    auditedActionKinds: number;
    driftEvents: number;
    driftKinds: number;
    engineErrors: number;
    purityViolations: number;
    anomalies: number;
    endedGames: number;
    stagnations: number;
    policyLoopAvoidances: number;
    noActionPendings: number;
  };
  /** 全部出现过的 `skillId:actionType`(度量覆盖面)。 */
  actionKinds: string[];
  drifts: DriftAggregate[];
  engineErrors: string[];
  purity: string[];
  anomalies: string[];
  stagnations: string[];
  policyLoops: PolicyLoop[];
  noActionPendings: NoActionPending[];
  gameResults: Array<Omit<GameResult, 'drifts'>>;
}

const allDriftEvents: DriftEvent[] = [];
const allEngineErrors: string[] = [];
const allPurity: string[] = [];
const allAnomalies: string[] = [];
const allStagnations: string[] = [];
const allNoActionPendings: NoActionPending[] = [];
const actionKinds = new Set<string>();
const gameResults: GameResult[] = [];
let runStartedAt = 0;

function pushUnique<T>(list: T[], value: T): void {
  if (!list.includes(value)) list.push(value);
}

function aggregateDrifts(events: DriftEvent[]): DriftAggregate[] {
  const map = new Map<string, DriftAggregate>();
  for (const ev of events) {
    const key = `${ev.skillId}:${ev.actionType}:${ev.reason}`;
    let agg = map.get(key);
    if (!agg) {
      agg = {
        key,
        skillId: ev.skillId,
        actionType: ev.actionType,
        kind: ev.kind,
        reason: ev.reason,
        count: 0,
        games: [],
        seats: [],
        characters: [],
        phases: [],
        samples: [],
      };
      map.set(key, agg);
    }
    agg.count++;
    pushUnique(agg.games, ev.game);
    pushUnique(agg.seats, ev.seat);
    pushUnique(agg.characters, ev.character);
    pushUnique(agg.phases, ev.phase);
    if (
      agg.samples.length < MAX_SAMPLES_PER_DRIFT &&
      !agg.samples.some((s) => JSON.stringify(s.params) === JSON.stringify(ev.params))
    ) {
      agg.samples.push({
        game: ev.game,
        seed: ev.seed,
        step: ev.step,
        seat: ev.seat,
        character: ev.character,
        phase: ev.phase,
        description: ev.description,
        params: ev.params,
      });
    }
  }
  return [...map.values()].sort((a, b) => b.count - a.count || a.key.localeCompare(b.key));
}

function formatDrifts(drifts: DriftAggregate[], totalEvents: number): string {
  if (drifts.length === 0) return '';
  const lines = [
    `【枚举→引擎漂移】${drifts.length} 类 / ${totalEvents} 次(客户端枚举出的动作会被引擎拒绝)`,
  ];
  drifts.forEach((d, i) => {
    lines.push(`  [${i + 1}] ${d.key}`);
    lines.push(
      `      ×${d.count}  games=[${d.games.join(',')}] seats=[${d.seats.join(',')}] ` +
        `characters=[${d.characters.join(',')}] phases=[${d.phases.join(',')}]`,
    );
    for (const s of d.samples) {
      lines.push(
        `      样例 game=${s.game} seed=${s.seed} step=${s.step} seat=${s.seat} ${s.character} ` +
          `phase=${s.phase} params=${JSON.stringify(s.params)} | ${s.description}`,
      );
    }
  });
  return lines.join('\n');
}

function formatSection(title: string, lines: string[]): string {
  if (lines.length === 0) return '';
  return [`【${title}】${lines.length} 条`, ...lines.map((l) => `  - ${l}`)].join('\n');
}

function writeReport(): void {
  const drifts = aggregateDrifts(allDriftEvents);
  const report: ContractReport = {
    baseSeed: BASE_SEED,
    seedStride: SEED_STRIDE,
    games: gameIds.length,
    gameIds,
    elapsedMs: Date.now() - runStartedAt,
    totals: {
      steps: gameResults.reduce((n, g) => n + g.steps, 0),
      actions: gameResults.reduce((n, g) => n + g.actions, 0),
      skipActions: gameResults.reduce((n, g) => n + g.skipActions, 0),
      stablePoints: gameResults.reduce((n, g) => n + g.stablePoints, 0),
      audits: gameResults.reduce((n, g) => n + g.audits, 0),
      auditedActions: gameResults.reduce((n, g) => n + g.auditedActions, 0),
      auditedActionKinds: actionKinds.size,
      driftEvents: allDriftEvents.length,
      driftKinds: drifts.length,
      engineErrors: allEngineErrors.length,
      purityViolations: allPurity.length,
      anomalies: allAnomalies.length,
      endedGames: gameResults.filter((g) => g.ended).length,
      stagnations: allStagnations.length,
      policyLoopAvoidances: gameResults.reduce(
        (n, g) => n + g.policyLoops.reduce((m, l) => m + l.avoided, 0),
        0,
      ),
      noActionPendings: allNoActionPendings.length,
    },
    actionKinds: [...actionKinds].sort(),
    drifts,
    engineErrors: allEngineErrors,
    purity: allPurity,
    anomalies: allAnomalies,
    stagnations: allStagnations,
    policyLoops: gameResults.flatMap((g) => g.policyLoops),
    noActionPendings: allNoActionPendings,
    gameResults: gameResults.map(({ drifts: _perGame, ...rest }) => rest),
  };
  mkdirSync(dirname(reportPath), { recursive: true });
  writeFileSync(reportPath, JSON.stringify(report, null, 2));
}

// ─── 派发统计 / 停滞检测 ──────────────────────────────────────────────────────

/** 单局派发日志:按座次的 `skillId:actionType` 计数、各座次自身派发序列里(同回合、不计 skip)连续
 *  派发同一动作的最长串、单回合内同座次同动作的峰值,以及最近若干次派发的滑动窗口。只读 state
 *  (取武将名),不参与决策。 */
interface DispatchLog {
  /** 记一次派发,返回该座次当前的连续串(供停滞判定);`__skip:skip` 不计也不打断,返回 null。 */
  record(
    step: number,
    seat: number,
    action: string,
    params: Record<string, Json>,
    round: number,
    turnSeat: number,
  ): RepeatRun | null;
  /** 收尾:把未闭合的连续串 / 回合计入统计。 */
  finish(): void;
  readonly longestRepeat: RepeatRun | null;
  readonly actionTally: SeatActionCount[];
  readonly topTurnRepeats: TurnRepeat[];
  readonly recent: ActionRecord[];
}

function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

function longerRun(a: RepeatRun | null, b: RepeatRun | null): RepeatRun | null {
  if (!a) return b;
  if (!b) return a;
  return b.count > a.count ? b : a;
}

function addSample(samples: string[], text: string): void {
  if (samples.length < MAX_SAMPLES_PER_DRIFT && !samples.includes(text)) samples.push(text);
}

function createDispatchLog(state: GameState): DispatchLog {
  const characterOf = (seat: number): string => state.players[seat]?.character ?? '';
  const tally = new Map<string, SeatActionCount>();
  const runs = new Map<number, SeatRun>();
  let longest: RepeatRun | null = null;
  let turnKey = '';
  const turnTally = new Map<string, TurnRepeat>();
  const turnRepeats: TurnRepeat[] = [];
  const recent: ActionRecord[] = [];

  const closeTurn = (): void => {
    turnRepeats.push(...turnTally.values());
    turnTally.clear();
  };

  return {
    record(step, seat, action, params, round, turnSeat) {
      const text = truncate(JSON.stringify(params), PARAMS_SAMPLE_MAX_LENGTH);
      const key = `${seat}\0${action}`;
      const counted = tally.get(key);
      if (counted) counted.count++;
      else tally.set(key, { seat, character: characterOf(seat), action, count: 1 });
      const nextTurnKey = `${round}\0${turnSeat}`;
      if (nextTurnKey !== turnKey) {
        closeTurn();
        turnKey = nextTurnKey;
      }
      const turnCounted = turnTally.get(key);
      if (turnCounted) turnCounted.count++;
      else {
        turnTally.set(key, {
          seat,
          character: characterOf(seat),
          action,
          count: 1,
          round,
          turnSeat,
        });
      }
      recent.push({ step, seat, action, params: text });
      if (recent.length > RECENT_ACTIONS_WINDOW) recent.shift();
      // skip 不计入连续串,也不打断它(广播询问夹在多步链中间是常态)
      if (action === SKIP_ACTION_KEY) return null;
      const current = runs.get(seat);
      if (current?.action === action && current.turnKey === nextTurnKey) {
        current.count++;
        current.lastStep = step;
        addSample(current.paramsSamples, text);
        return current;
      }
      if (current) longest = longerRun(longest, current);
      const next: SeatRun = {
        seat,
        character: characterOf(seat),
        action,
        count: 1,
        firstStep: step,
        lastStep: step,
        paramsSamples: [text],
        turnKey: nextTurnKey,
      };
      runs.set(seat, next);
      return next;
    },
    finish() {
      for (const run of runs.values()) longest = longerRun(longest, run);
      closeTurn();
    },
    get longestRepeat() {
      return longest;
    },
    get actionTally() {
      return [...tally.values()].sort(
        (a, b) => b.count - a.count || a.seat - b.seat || a.action.localeCompare(b.action),
      );
    },
    get topTurnRepeats() {
      return turnRepeats.slice().sort((a, b) => b.count - a.count).slice(0, 3);
    },
    recent,
  };
}

/** 停滞现场:该座次的阶段/回合/武将/体力/手牌(名×n)/装备/tags。 */
function seatSnapshot(state: GameState, seat: number): string {
  const p = state.players[seat];
  const countNames = (ids: string[]): string => {
    const counts = new Map<string, number>();
    for (const id of ids) {
      const name = state.cardMap[id]?.name ?? '?';
      counts.set(name, (counts.get(name) ?? 0) + 1);
    }
    return [...counts].map(([name, n]) => `${name}×${n}`).join(',');
  };
  const equipmentIds = Object.values(p?.equipment ?? {}).filter(
    (id): id is string => typeof id === 'string',
  );
  return (
    `phase=${state.phase} cur=${state.currentPlayerIndex} round=${state.turn.round} ` +
    `seat=${seat} ${p?.character ?? '?'} hp=${p?.health}/${p?.maxHealth} ` +
    `hand=[${countNames(p?.hand ?? [])}] equip=[${countNames(equipmentIds)}] ` +
    `tags=[${(p?.tags ?? []).join(',')}]`
  );
}

/** 失败消息里的派发统计摘要:top5 计数、最长连续串、单回合峰值、最近 15 次派发。 */
function formatDispatchBrief(result: GameResult): string {
  const lines = [`【派发统计】共 ${result.actions} 次`];
  for (const t of result.actionTally.slice(0, 5)) {
    lines.push(`  - seat=${t.seat} ${t.character} ${t.action} ×${t.count}`);
  }
  const lr = result.longestRepeat;
  if (lr) {
    lines.push(
      `  最长连续: seat=${lr.seat} ${lr.character} ${lr.action} ×${lr.count} ` +
        `(step ${lr.firstStep}–${lr.lastStep}) params=${lr.paramsSamples.join(' | ')}`,
    );
  }
  for (const t of result.turnRepeats) {
    lines.push(
      `  单回合峰值: round=${t.round} 出牌者=${t.turnSeat} seat=${t.seat} ${t.character} ${t.action} ×${t.count}`,
    );
  }
  for (const l of result.policyLoops.slice(0, 5)) {
    lines.push(
      `  贪心循环已避开(同局面无进展): seat=${l.seat} ${l.character} ${l.action} ×${l.avoided} ` +
        `params=${l.params} (step ${l.firstStep}–${l.lastStep})`,
    );
  }
  if (result.lastActions.length > 0) {
    lines.push(`  最近 ${result.lastActions.length} 次派发(尾 15 条):`);
    for (const a of result.lastActions.slice(-15)) {
      lines.push(`    step=${a.step} seat=${a.seat} ${a.action} ${a.params}`);
    }
  }
  return lines.join('\n');
}

// ─── 贪心循环记忆 / 诊断信息 ───────────────────────────────────────────────────

/** 贪心策略的循环记忆:核心(指纹 / 无进展动作键 / 阈值)与生产 bot 共用 src/ai/loopGuard.ts,
 *  这里只包一层报告用的避开记录(noteAvoidance / loops)。 */
interface LoopMemory {
  observe(step: number, fingerprint: string): void;
  recordDispatched(step: number, key: string): void;
  banned(fingerprint: string): Set<string> | undefined;
  /** 记一次避开(同一指纹下该动作被排除且选了别的)。 */
  noteAvoidance(step: number, seat: number, character: string, action: string, params: string): void;
  readonly loops: PolicyLoop[];
}

function createLoopMemory(): LoopMemory {
  const guard = createLoopGuard();
  const loops = new Map<string, PolicyLoop>();
  return {
    ...guard,
    noteAvoidance(step, seat, character, action, params) {
      const id = `${seat}\0${action}\0${params}`;
      const hit = loops.get(id);
      if (hit) {
        hit.avoided++;
        hit.lastStep = step;
      } else {
        loops.set(id, {
          seat,
          character,
          action,
          params,
          avoided: 1,
          firstStep: step,
          lastStep: step,
        });
      }
    },
    get loops() {
      return [...loops.values()];
    },
  };
}

/** 浏览器 useSkillActions 的同构镜像:players 的 name+skills 组合变化(觉醒失去 / 获得技能、化身)
 *  时 clearRegistry + 全量重注册。只在开局注册一次会让已移除技能的声明(如 破势 觉醒后的 决堰)
 *  残留在客户端目录里,枚举出引擎已卸载的 action(dispatch 报 unknownAction)。
 *  返回是否做了重注册(调用方据此复核 state.seq:重注册期间定时器可能推进对局)。 */
async function syncClientCatalog(state: GameState, lastKey: { value: string }): Promise<boolean> {
  const key = state.players.map((p) => `${p.name}:${p.skills.join(',')}`).join('|');
  if (key === lastKey.value) return false;
  lastKey.value = key;
  clearRegistry();
  for (const p of state.players) await registerSkillActions(p.index, p.skills);
  return true;
}

function catalogKeys(actions: SkillActionDef[]): string[] {
  return [...new Set(actions.map((a) => `${a.skillId}:${a.actionType}`))].sort();
}

/** 「有 pending 但客户端枚举不出任何动作」现场:槽 / requestType / prompt 原文 / 两份技能目录。 */
async function describeNoActionPending(
  state: GameState,
  meta: { game: number; seed: number; step: number; initialSkills: string[][] },
  seat: number | null,
  slot: PendingSlot | undefined,
  slotKey: number | null,
): Promise<NoActionPending> {
  const player = seat === null ? undefined : state.players[seat];
  const pendingView = seat === null ? null : buildView(state, seat).pending;
  const raw = slot?.atom as Record<string, unknown> | undefined;
  const requestType = pendingView
    ? getPendingRequestType(pendingView)
    : typeof raw?.['requestType'] === 'string'
      ? raw['requestType']
      : '';
  return {
    game: meta.game,
    seed: meta.seed,
    step: meta.step,
    seat,
    character: player?.character ?? '',
    alive: player ? player.alive : null,
    initialSkills: seat === null ? [] : (meta.initialSkills[seat] ?? []),
    skills: [...(player?.skills ?? [])],
    slotKey,
    isBlocking: slot?.isBlocking ?? false,
    slotAtom: (slot?.atom ?? null) as unknown as Json,
    pendingView: (pendingView ?? null) as unknown as Json | null,
    requestType,
    promptType: pendingView?.prompt?.type ?? '',
    clientCatalog: seat === null ? [] : catalogKeys(getActionsForPlayer(seat)),
    botCatalog: seat === null ? [] : catalogKeys(await botSkillActions(state, seat)),
  };
}

function formatNoActionPending(info: NoActionPending): string {
  const prompt =
    (info.pendingView as { prompt?: unknown } | null)?.prompt ??
    (info.slotAtom as { prompt?: unknown } | null)?.prompt ??
    null;
  return (
    `step ${info.step}: 有 pending 但客户端枚举不出任何动作(客户端整类不可用) ` +
    `seat=${info.seat} ${info.character} alive=${info.alive} skills=[${info.skills.join(',')}] ` +
    `requestType=${info.requestType || '(无)'} promptType=${info.promptType || '(无)'} ` +
    `slot(key=${info.slotKey} blocking=${info.isBlocking}) ` +
    `prompt=${JSON.stringify(prompt)} atom=${truncate(canonicalJson(info.slotAtom), 600)} ` +
    `客户端目录=[${info.clientCatalog.join(',')}] bot目录=[${info.botCatalog.join(',')}]`
  );
}

/** 被 dispatch 拒绝的枚举动作现场:拒绝原因 + player.skills 前后对照 + 目录里引擎没有的声明
 *  (区分「客户端目录过期(技能已移除 / 未注册)」与「引擎确实没注册」)。 */
function describeRejectedDispatch(
  state: GameState,
  seat: number,
  skillId: string,
  actionType: string,
  reason: string | undefined,
  entryExisted: boolean,
  initialSkills: string[],
): string {
  const player = state.players[seat];
  const current = [...(player?.skills ?? [])];
  const removed = initialSkills.filter((s) => !current.includes(s));
  const gained = current.filter((s) => !initialSkills.includes(s));
  const catalog = getActionsForPlayer(seat);
  const missing = catalog
    .filter((a) => findActionEntry(state, a.skillId, seat, a.actionType) === undefined)
    .map((a) => `${a.skillId}:${a.actionType}`);
  const declared = catalog.some((a) => a.skillId === skillId && a.actionType === actionType);
  return (
    `reason=${reason ?? '(无)'} 引擎entry(派发前)=${entryExisted ? '有' : '无'} ` +
    `player.skills=[${current.join(',')}] 初始=[${initialSkills.join(',')}] ` +
    `移除=[${removed.join(',')}] 获得=[${gained.join(',')}] ` +
    `声明${declared ? '在' : '不在'}客户端目录 ` +
    `目录里引擎没有的声明=[${[...new Set(missing)].join(',')}]`
  );
}

// ─── 单局运行 ─────────────────────────────────────────────────────────────────

async function runContractGame(game: number, seed: number): Promise<GameResult> {
  const startedAt = Date.now();
  const built = makeRandomGame(seed);
  const state = built.state;
  const result: GameResult = {
    game,
    seed,
    players: built.players,
    steps: 0,
    actions: 0,
    skipActions: 0,
    stablePoints: 0,
    audits: 0,
    auditedActions: 0,
    driftEvents: 0,
    movedStablePoints: 0,
    ended: false,
    finalRound: 0,
    aliveAtEnd: 0,
    durationMs: 0,
    drifts: [],
    engineErrors: [],
    purity: [],
    anomalies: [],
    stagnation: null,
    actionTally: [],
    longestRepeat: null,
    turnRepeats: [],
    lastActions: [],
    policyLoops: [],
  };
  const driftEvents: DriftEvent[] = [];
  const engineErrors: Error[] = [];
  const dispatchLog = createDispatchLog(state);
  const loopMemory = createLoopMemory();
  const catalogKey = { value: '' };
  const initialSkills = built.players.map((p) => [...p.skills]);
  state.onError = (e) => engineErrors.push(e);

  try {
    await registerSkillsFromState(state);
    await syncClientCatalog(state, catalogKey);

    // 启动第一回合(与 开局.ts 的 start action 一致:回合开始 → 阶段开始/结束(准备))。
    // 必须持有一个 run credit(runDetached,与 dispatch 的 execute 同款记账):主公的首个自动阶段
    // 里若有技能询问(如 裸衣 的摸牌阶段 confirm),applyAtom 会挂到 PendingSlot 上——在 run 里
    // group.suspend() 释放 credit,whenIdle 正常返回,该询问由主循环的候选座次审到并回应;
    // 直接 await applyAtom(无 credit)则挂起不放、卡到 30s 真实超时(超时路径还会绕过该询问)。
    runDetached(state, async (s) => {
      await applyAtom(s, { type: '回合开始', player: 0 });
      await applyAtom(s, { type: '阶段开始', player: 0, phase: '准备' });
      await applyAtom(s, { type: '阶段结束', player: 0, phase: '准备' });
    });
    await whenIdle(state);

    let gameOver = false;
    for (let step = 0; step < MAX_STEPS && result.actions < MAX_ACTIONS && !gameOver; step++) {
      result.steps = step + 1;
      await whenIdle(state);
      const over = await checkGameOver(state);
      if (over.gameOver) {
        gameOver = true;
        result.ended = true;
        break;
      }

      const audit = await auditStablePoint(state, { game, seed, step }, actionKinds);
      if (audit.moved) {
        result.movedStablePoints++;
        continue;
      }
      result.stablePoints++;
      result.audits += audit.seats.length;
      result.auditedActions += audit.auditedActions;
      driftEvents.push(...audit.drifts);
      result.purity.push(...audit.purity);

      // silent 型卡牌回应(有手牌但无匹配牌):引擎本就不询问 target,slot 靠短延时自然超时。
      // 这里直接触发该 slot 的超时(等价延时到点),不算动作、不算客户端缺口。
      const silentSlots = [...state.pendingSlots.entries()].filter(
        ([key, slot]) =>
          slot.isBlocking && buildView(state, key).pending?.responseMode === 'silent',
      );
      if (silentSlots.length > 0) {
        for (const [, slot] of silentSlots) await slot._fireTimeoutNow?.();
        await whenIdle(state);
        continue;
      }

      // 死亡座次残留的非阻塞 pending(引擎死亡流程未清槽:典型=出牌阶段中死亡的 出牌窗口):
      // 候选座次已排除死亡座次(不向死座次派发);残留槽按超时推进(等价延时到点),让引擎
      // 走自己的收尾路径(出牌窗口超时→阶段结束→下一玩家),不算动作、不算客户端缺口。
      // 引擎侧修复方案见 local://waveA2-BlockingPendingView.md。
      const deadWindowSlots = [...state.pendingSlots.entries()].filter(
        ([key, slot]) =>
          key >= 0 && slot.isBlocking === false && state.players[key]?.alive !== true,
      );
      if (deadWindowSlots.length > 0) {
        for (const [, slot] of deadWindowSlots) await slot._fireTimeoutNow?.();
        await whenIdle(state);
        continue;
      }

      // 客户端目录跟随 player.skills 变化(觉醒 / 化身):与浏览器 useSkillActions 同构。
      // 重注册期间对局若被定时器推进,本步作废、下一轮重审。
      const seqBeforeCatalog = state.seq;
      if ((await syncClientCatalog(state, catalogKey)) && state.seq !== seqBeforeCatalog) continue;

      const fingerprint = progressFingerprint(state);
      loopMemory.observe(step, fingerprint);
      const allCandidates = candidatesOf(state);
      const candidates = allCandidates.filter((c) => c.actions.length > 0);
      if (candidates.length === 0) {
        const gaps: Array<{ seat: number | null; slot?: PendingSlot; slotKey: number | null }> =
          allCandidates.length > 0
            ? allCandidates.map((c) => ({ seat: c.seat, slot: c.slot, slotKey: c.slotKey }))
            : [...state.pendingSlots.entries()].map(([key, slot]) => ({
                seat: key >= 0 ? key : null,
                slot,
                slotKey: key,
              }));
        for (const g of gaps) {
          const info = await describeNoActionPending(
            state,
            { game, seed, step, initialSkills },
            g.seat,
            g.slot,
            g.slotKey,
          );
          allNoActionPendings.push(info);
          result.anomalies.push(formatNoActionPending(info));
        }
        break;
      }

      // 选一个座次/动作:优先当前玩家的出牌窗口,其余按座次顺序(确定性)
      const cand = candidates.sort((a, b) => a.seat - b.seat)[0];
      const view = buildView(state, cand.seat);
      // 循环记忆:同一局面下已证明无进展的动作,该座次还有别的候选时不再选
      let pool = cand.actions;
      const banned = loopMemory.banned(fingerprint);
      if (banned && banned.size > 0) {
        const kept = pool.filter((a) => !banned.has(dispatchKeyOf(cand.seat, a)));
        if (kept.length > 0 && kept.length < pool.length) {
          const character = state.players[cand.seat]?.character ?? '';
          for (const a of pool) {
            if (kept.includes(a)) continue;
            loopMemory.noteAvoidance(
              step,
              cand.seat,
              character,
              `${a.message.skillId}:${a.message.actionType}`,
              truncate(JSON.stringify(dispatchedParamsOf(a)), PARAMS_SAMPLE_MAX_LENGTH),
            );
          }
          pool = kept;
        }
      }
      const chosen = pickBestAction(projectView(view), pool) ?? pool[0];
      const isBlocking = cand.slot ? cand.slot.isBlocking : true;
      const message = {
        ...chosen.message,
        ownerId: cand.seat,
        baseSeq: state.seq,
        ...(isBlocking ? { pendingSeq: state.seq } : {}),
      };
      const turnRound = state.turn.round;
      const turnSeat = state.currentPlayerIndex;
      const entryExisted =
        findActionEntry(state, message.skillId, cand.seat, message.actionType) !== undefined;
      const dispatchResult = await dispatch(state, message);
      const settleError = await dispatchResult.settle;
      if (settleError) {
        result.anomalies.push(
          `step ${step}: dispatch settle 抛错: ${
            settleError instanceof Error ? settleError.message : String(settleError)
          }`,
        );
        break;
      }
      if (!dispatchResult.accepted) {
        result.anomalies.push(
          `step ${step}: 枚举动作被 dispatch 拒绝 ${message.skillId}:${message.actionType} ` +
            `seat=${cand.seat} phase=${state.phase} params=${JSON.stringify(message.params)} | ${describeRejectedDispatch(
              state,
              cand.seat,
              message.skillId,
              message.actionType,
              dispatchResult.reason,
              entryExisted,
              initialSkills[cand.seat] ?? [],
            )}`,
        );
        break;
      }
      result.actions++;
      const actionKey = `${message.skillId}:${message.actionType}`;
      if (actionKey === SKIP_ACTION_KEY) result.skipActions++;
      loopMemory.recordDispatched(step, dispatchKeyOf(cand.seat, chosen));
      const run = dispatchLog.record(
        step,
        cand.seat,
        actionKey,
        message.params,
        turnRound,
        turnSeat,
      );
      if (run !== null && run.count > STAGNATION_THRESHOLD) {
        result.stagnation =
          `step ${step}: 座次 ${cand.seat}(${run.character}) 连续派发 ${run.action} ${run.count} 次` +
          `(阈值 ${STAGNATION_THRESHOLD},step ${run.firstStep}–${run.lastStep}) ` +
          `params=${run.paramsSamples.join(' | ')} | ${seatSnapshot(state, cand.seat)}`;
        break;
      }
      if (engineErrors.length > 0) {
        result.engineErrors.push(
          ...engineErrors.map((e) => `step ${step}: ${e.message}`),
        );
        engineErrors.length = 0;
        break;
      }
    }
    if (!gameOver && result.anomalies.length === 0 && result.stagnation === null) {
      result.anomalies.push(
        `在 ${result.actions} 个动作 / ${result.steps} 步内未分出胜负(round=${
          state.turn.round
        } 存活=${state.players.filter((p) => p.alive).length}/${state.players.length} 跳过=${
          result.skipActions
        } 次;策略停滞或上限过小)`,
      );
    }
  } catch (err) {
    result.anomalies.push(
      `对局抛错: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`,
    );
  } finally {
    result.durationMs = Date.now() - startedAt;
    result.finalRound = state.turn.round;
    result.aliveAtEnd = state.players.filter((p) => p.alive).length;
    dispatchLog.finish();
    result.actionTally = dispatchLog.actionTally;
    result.longestRepeat = dispatchLog.longestRepeat;
    result.turnRepeats = dispatchLog.topTurnRepeats;
    result.lastActions = result.ended ? [] : dispatchLog.recent;
    result.policyLoops = loopMemory.loops;
    result.driftEvents = driftEvents.length;
    result.drifts = aggregateDrifts(driftEvents);
    allDriftEvents.push(...driftEvents);
    if (result.stagnation !== null) allStagnations.push(`game ${game}: ${result.stagnation}`);
    result.engineErrors.forEach((e) => allEngineErrors.push(`game ${game}: ${e}`));
    result.purity.forEach((p) => allPurity.push(`game ${game}: ${p}`));
    result.anomalies.forEach((a) => allAnomalies.push(`game ${game}: ${a}`));
    gameResults.push(result);
    for (const slot of state.pendingSlots.values()) {
      try {
        slot.pause();
      } catch {
        // 收尾尽力而为:slot 已清理/已超时都无需再暂停
      }
    }
    state.onError = undefined;
    clearRegistry();
  }
  return result;
}

// ─── 契约 ─────────────────────────────────────────────────────────────────────

describe.skipIf(process.env.ENUM_CONTRACT_SKIP === '1')(
  '多种子枚举契约:客户端枚举出的动作必被引擎接受',
  () => {
    beforeAll(() => {
      runStartedAt = Date.now();
    });

    afterAll(() => {
      writeReport();
    });

    for (const game of gameIds) {
      const seed = BASE_SEED + game * SEED_STRIDE;
      it(
        `第 ${game} 局(seed=${seed}):全部候选座次零漂移 + 零引擎 error + 审计纯度`,
        async () => {
          const result = await runContractGame(game, seed);
          const problems: string[] = [];
          if (result.driftEvents > 0) {
            problems.push(`枚举→引擎漂移 ${result.drifts.length} 类 / ${result.driftEvents} 次`);
          }
          if (result.engineErrors.length > 0) problems.push(`引擎 error ${result.engineErrors.length} 条`);
          if (result.purity.length > 0) problems.push(`纯度违规 ${result.purity.length} 条`);
          if (result.anomalies.length > 0) problems.push(`对局异常 ${result.anomalies.length} 条`);
          if (result.stagnation !== null) problems.push('停滞 1 条');
          const {
            drifts: _perGame,
            actionTally: _tally,
            lastActions: _lastActions,
            turnRepeats: _turnRepeats,
            longestRepeat: _longestRepeat,
            policyLoops: _policyLoops,
            ...summary
          } = result;
          expect(
            problems,
            [
              formatDrifts(result.drifts, result.driftEvents),
              formatSection('引擎 error', result.engineErrors),
              formatSection('纯度违规(审计改动了 state)', result.purity),
              formatSection('对局异常', result.anomalies),
              formatSection(
                '停滞(同一座次自身序列连续重复派发)',
                result.stagnation === null ? [] : [result.stagnation],
              ),
              formatDispatchBrief(result),
              `【局摘要】${JSON.stringify(summary)}`,
              `完整聚合报告: ${reportPath}`,
            ]
              .filter(Boolean)
              .join('\n'),
          ).toEqual([]);
        },
        PER_GAME_TIMEOUT_MS,
      );
    }
  },
);

// src/server/session.ts
// Session 只负责网络/持久化,游戏逻辑由引擎管理(顶层函数 + state: GameState)
import type {
  ActionLogEntry,
  ClientMessage as EngineClientMessage,
  GameState,
  GameView,
  GameEventEnvelope,
} from '../engine/types';
import {
  create,
  bootstrap,
  dispatch,
  buildView,
  checkGameOver,
  restore,
  switchClock,
  isIdle,
  whenIdle,
  diffRestoredState,
  type GameConfig,
  type PendingSlotProjection,
} from '../engine/index';
import { eventsForViewer } from '../engine/view/events-for-viewer';
import { ensureCardMapSyncBaseline } from '../engine/view/cardMapSync';
import { getPendingDeadline } from '../engine/view/buildView';
import { viewReducer } from '../engine/view/reducer';
import {
  diffDistanceParity,
  diffViewConsistency,
  formatViewDiffs,
} from '../engine/view/consistency';
import {
  allCharacters,
  weiCharacters,
  shuCharacters,
  wuCharacters,
  qunCharacters,
} from '../engine/data/characters';

import type { ServerMessage, DeadlineInfo } from './protocol';
import type { Room } from './room';
import { createLogger } from './logger';
import { setRoomStatus, occupiedSeatEntries, broadcastMessage } from './room';
import { sendSafe } from './connection';
import { saveRoom, deletePersistedRoom } from './persistence';
import { botSkillActions, chooseBotAction } from './bot';
import { createLoopGuard, dispatchKeyOfMessage, progressFingerprint } from '../ai/loopGuard';
import { auditActionEnumeration, type ActionDrift } from './action-audit';
import { appendEventJournal, resetEventJournal } from './eventJournal';
import { appendGameHistory, buildHistoryEntry, buildReplayFile } from './gameHistory';
import { buildGameResultRows, recordGameResults } from './gameResults';
import { createRng } from '../engine/util/rng';
import { VirtualClock, RealClock } from '../engine/core/clock';
import { addIdleListener } from '../engine/core/run-tracker';
import { randomInt } from 'node:crypto';

/** 本局随机种子:必须是不可预测的 CSPRNG 值 —— 它决定身份分配、选将候选与整副
 *  牌序(Mulberry32 完全确定)。曾用 Date.now():同一条 event 的 epoch 也是
 *  毫秒时间戳(相差 2ms),任何参赛者枚举几十个候选即可还原全部隐藏信息。
 *  范围 [1, 2^32) 对齐 Mulberry32 的 32 位种子域。 */
export function randomSessionSeed(): number {
  return randomInt(1, 2 ** 32);
}

/** 计算座次轮转偏移:物理座位 i → 游戏座次 (i + offset) % n。
 *  用 seed 派生(确定性,持久化/恢复可复现),使主公(游戏座次 0)随机分布到各物理座位——
 *  房主不再恒为主公。常数偏移避免与 抽身份 的身份洗牌(同 seed)产生相关性。 */
function computeSeatRotation(seed: number, n: number): number {
  if (n <= 1) return 0;
  return createRng(seed + 7919).nextInt(n);
}

/** viewer 座次有效性(玩家/旁观者两处循环与重连视图恢复共用)。
 *  strict=true(玩家座次):要求 0 ≤ viewer < len;
 *  strict=false(旁观者):viewer=-1(无授权公开视图)亦有效,仅拒绝
 *  「≥0 且越界」的失效授权(与原各处内联判定逐字等价)。 */
function isValidViewer(viewer: number | undefined, len: number, strict = false): boolean {
  if (viewer === undefined) return false;
  return strict ? viewer >= 0 && viewer < len : !(viewer >= 0 && viewer >= len);
}

/** 武将投影为「名字 + 技能名列表」摘要(选将池用):所有将池预设共用的单一构造,
 *  避免各预设/常量各自重复同一段 map。 */
function projectCharacters(chars: typeof allCharacters): Array<{ name: string; skills: string[] }> {
  return chars.map((c) => ({ name: c.name, skills: [...c.skills] }));
}

/** 默认武将列表:使用引擎全量武将(allCharacters),供选将池使用。
 *  skills 字段来自武将数据(供选将 UI 显示);选完后只实例化引擎默认技能(见 系统规则·选将)。 */
const CHARACTERS = projectCharacters(allCharacters);

/** 将池预设解析:按预设裁剪武将列表。
 *  - 'standard':标准经典(各势力前 8 名),约 32 人
 *  - 'extended':扩展(标准 + 剩余),约全量
 *  - 'all':全量(60 人) */
function resolveCharPool(preset: string): Array<{ name: string; skills: string[] }> {
  if (preset === 'standard') {
    // 各势力取前 8 个经典武将
    return [
      ...projectCharacters(weiCharacters.slice(0, 8)),
      ...projectCharacters(shuCharacters.slice(0, 8)),
      ...projectCharacters(wuCharacters.slice(0, 8)),
      ...projectCharacters(qunCharacters.slice(0, 8)),
    ];
  }
  // extended 暂同 all(当前数据集即全量),后续将池细化时在此分流
  return CHARACTERS;
}

/** 玩家断线后的保活宽限期(ms)。在此期间重连可恢复座位,超时后正常清理。
 *  所有玩家离线超过此时长则自动终止游戏。30s 足以覆盖常见网络抖动(路由切换/WiFi 重连/页面刷新)。 */
export const RECONNECT_GRACE_MS = 30_000;

/** 连续超时达到该次数 → 该座次转 AI 托管(防在线挂机拖住整桌)。 */
export const AFK_TIMEOUT_THRESHOLD = 2;
/** timeoutSec=0(无限)时,座次无操作超过此时长 → 转 AI 托管(否则整桌永久卡死)。 */
export const AFK_IDLE_TAKEOVER_MS = 3 * 60 * 1000;
/** 无限超时房间的挂机扫描间隔。 */
const AFK_WATCH_INTERVAL_MS = 30 * 1000;
/** bot 每步决策的节流延迟(ms):让伤害链/判定等连续 atom 先跑完一拍,
 *  同时让观战者能看清 AI 的动作节奏。 */
const BOT_TICK_DELAY_MS = 120;

/** 差量重连阈值:客户端 lastSeq 距当前 state.seq 的缺口不超过该值时,
 *  重连走 event 差量补发而非全量 initialView 快照(节省带宽/重建开销)。 */
export const DIFF_RECONNECT_THRESHOLD = 200;

/** 动作枚举审计的默认采样间隔:普通房(SGS_ACTION_AUDIT 未设置)每 N 个稳定点审计一次。 */
export const ACTION_AUDIT_SAMPLE_EVERY = 10;

/** 影子审计视图的深拷贝:JSON 往返最贴近 wire 形态,隔离影子与权威 state 共享的
 *  Card 引用(仅服务端审计影子路径,不是客户端路径)。 */
function cloneShadowData<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/** atomHistory 内存活跃窗口大小:seq 低于 state.seq - 窗口 的条目会被裁剪落盘
 *  (eventJournal)。必须 ≥ DIFF_RECONNECT_THRESHOLD——否则可服务差量重连的客户端
 *  (缺口在阈值内)会因所需条目已被裁而被迫回退全量快照,差量通道形同虚设。 */
export const EVENT_TRIM_WINDOW = 500;

export interface HandleActionResult {
  accepted: boolean;
  /** 拒绝原因(见 DispatchResult.reason)。 */
  reason?: string;
}

export class GameSession {
  private state: GameState | null = null;
  /** 逐 session 命令队列:上一条 action 到达稳定点后才处理下一条。
   *  dispatch 的 execute 是 fire-and-forget,跨动态 import 等真实异步边界时,
   *  两条命令可能交错(validate 看到半成品状态)。串行化让执行顺序可预期,
   *  也让重放日志顺序与真实处理顺序一致。 */
  private commandChain: Promise<HandleActionResult> = Promise.resolve({ accepted: true });
  private actionLog: ActionLogEntry[] = [];
  /** 稳定点快照脏标记与合并等待(见 persistAsync):非稳定点收到的持久化请求合并到下一次稳定点。 */
  private persistDirty = false;
  private persistOnIdle: Promise<void> | null = null;
  private room: Room;
  private debug: boolean;
  /** playerId → 游戏座次下标(引擎玩家下标);与 room.playerNames(playerId→昵称)同名不同义,故更名区分。 */
  private playerSeatIndex = new Map<string, number>();
  private disconnectedAt = new Map<string, number>();
  private graceTimer: ReturnType<typeof setTimeout> | null = null;
  private lastActivityAt = Date.now();

  private roomName: string;
  private maxPlayers: number;
  private destroyed = false;
  /** 游戏已结束(主公阵亡/仅剩一人):拦截后续 state 广播与新 action。
   *  避免 gameOver 广播后,杀.execute finally 的 移动牌/popFrame、父帧恢复产生的
   *  出牌窗口 等事件仍被下发,导致前端无法进入结算界面。 */
  private gameOverHandled = false;
  /** 服务端 AI 接管的游戏座次:botFill 补位 + 掉线/挂机托管(重连或手动操作即交回)。 */
  private botSeats = new Set<number>();
  /** 各座次连续超时次数(玩家一操作即清零)。达到阈值转 AI 托管。 */
  private consecutiveTimeouts = new Map<number, number>();
  /** 无限超时房间的挂机扫描定时器(有限超时由连续超时统计处理)。 */
  private afkTimer: ReturnType<typeof setInterval> | null = null;
  private botTimer: ReturnType<typeof setTimeout> | null = null;
  private botTickBusy = false;
  /** bot 循环保护(见 ai/loopGuard.ts):同一局面反复选无进展动作时,有限步内改选别的动作。
   *  与 state 实例绑定——新一局/恢复产生新 state 时自动重建,不跨局残留。 */
  private botLoopGuard = createLoopGuard();
  private botLoopGuardState: GameState | null = null;
  private botLoopStep = 0;
  /** 视图一致性影子:按 viewer 用事件流增量维护(viewReducer),与权威 buildView 对账。
   *  两档使用(见 checkViewShadow / runViewAudit):debug 档逐 atom 对比全部 viewer,仅
   *  viewCheckEnabled(debug 房或 SGS_VIEW_CHECK=1)时启用;生产档逐稳定点对账单个轮转
   *  viewer,常开。 */
  private readonly viewCheckEnabled: boolean;
  private shadowViews = new Map<number, GameView>();
  private shadowSeq = new Map<number, number>();
  /** 生产档审计的稳定点合并等待(与 persistOnIdle 同构):非稳定点收到的审计请求合并成
   *  单槽等 whenIdle 后补审一次;null = 无在途等待。 */
  private auditOnIdle: Promise<void> | null = null;
  /** 生产档审计的 viewer 轮转游标:每个稳定点只审一个已发基线的 viewer,均摊开销。 */
  private auditCursor = 0;
  /** 动作枚举审计采样:SGS_ACTION_AUDIT=0 完全关闭、=1 强制每个稳定点全量;未设置时
   *  debug 房全量审计、普通房每 ACTION_AUDIT_SAMPLE_EVERY 个稳定点采样一次(与 viewCheckEnabled 同构)。
   *  稳定点把无头枚举出的动作过一遍引擎 validate,漂移只记 error 日志。 */
  private actionAuditSampleCounter = 0;
  /** 动作审计的单槽合并等待(在途审计存在时后续稳定点不再另起)。 */
  private actionAuditOnIdle: Promise<void> | null = null;
  /** 动作审计的座次轮转游标(每个稳定点只审一个待决策座次)。 */
  private actionAuditCursor = 0;
  /** 本局已记过 error 的 `skillId:actionType:reason`(限流:同一种漂移每局只记一条)。 */
  private loggedActionDrifts = new Set<string>();
  private sessionSeed: number;
  private logger = createLogger('session');
  private lastBroadcastSeq = 0;
  /** onStateChange 合批:有通知待 flush(执行链推进中只置脏,稳定点统一排微任务)。 */
  private flushDirty = false;
  /** onStateChange 微任务合并:已排队的 flush(见 queueFlush)。 */
  private flushQueued = false;
  /** flush 撞上 preceding 缓冲期被挂起,等 runAction 的 dispatch 返回后补排。 */
  private flushDeferred = false;
  private baselineSent = new Set<string>();
  /** per-player 上次发送的 deadline 缓存,避免重复发送不变的倒计时 */
  private lastSentDeadline = new Map<string, string | null>();
  /** 录像基线:开局(选将完成)逐座次捕获的完整视图深拷贝,游戏结束组装房间历史录像用 */
  private replayBaseline: GameView[] = [];
  /** 录像基线捕获时的 state.seq(此后的 atomHistory 事件逐条进录像) */
  private replayBaselineSeq = 0;
  /** 本局开始时刻(历史条目 startedAt) */
  private gameStartedAt = 0;
  /** 事件历史可回溯下限:seq ≤ 它的 event 已从内存裁剪(落盘到 eventJournal),
 *  不可差量补发。由 trimAtomHistory 在每次广播后推进;新一局(startGame/restoreState/
 *  resetToLobby)归零。canServeDifferential 据此判定重连回退 initialView。 */
  private trimmedFloorSeq = 0;
  constructor(room: Room, debug = false, sessionSeed?: number) {
    this.room = room;
    this.roomName = room.name;
    this.maxPlayers = room.maxPlayers;
    this.debug = debug;
    this.sessionSeed = sessionSeed ?? randomSessionSeed();
    this.viewCheckEnabled = debug || process.env.SGS_VIEW_CHECK === '1';
  }

  /** 局标识:每局唯一(startGame/restoreState 各自设置的 gameStartedAt)。
   *  附在 event 消息上,SSE Last-Event-ID 用 `<epoch>:<seq>` 格式携带;
   *  重连时 epoch 不匹配(跨局/跨进程重启)则强制走 initialView 快照。 */
  get eventEpoch(): number {
    return this.gameStartedAt;
  }

  /** 是否调试房(快照权限校验用)。只读访问器,替代外部反射窃取私有字段。 */
  get isDebug(): boolean {
    return this.debug;
  }

  /** 本局随机种子(快照/录像元数据用;resetToLobby 换局后会重新生成)。 */
  getSessionSeed(): number {
    return this.sessionSeed;
  }

  /** 房间名(快照元数据用)。读实时 room.name,与快照旧行为(反射读 room.name)一致。 */
  getRoomName(): string {
    return this.room.name;
  }

  /** 引擎座次 g 的玩家显示名。第 k 个非空座位的玩家映射到游戏座次 (k + offset) % n
   *  (与 playerId↔座次映射一致),故其昵称必须写在 out[(k + offset) % count]——
   *  直接按 seats 序填写会让 offset≠0 时每个玩家顶着别人的昵称/武将打完整局。
   *  遍历语义与不变量(遍历 seats 而非 players 连接序、占座序号而非物理下标)
   *  见 room.ts occupiedSeatEntries。
   *  debug 房无 playerNames → 全 fallback。
   *  fallbackNames: 恢复路径传入旧 state 的玩家名(游戏座次序),按游戏座次 g 取值。 */
  private seatDisplayNames(count: number, offset: number, fallbackNames?: string[]): string[] {
    const out: string[] = new Array(count).fill('');
    for (const { playerId, ordinal, seat } of occupiedSeatEntries(this.room, count, offset)) {
      // 占座数超过 count(防御):超出部分不覆盖已填槽位(与旧实现的 k<count 截断一致)
      if (ordinal >= count) break;
      const fromRoom = this.room.playerNames.get(playerId);
      // fallbackNames 是游戏座次序(state.players.map(p=>p.name)),必须按游戏座次 seat
      // 取值;按物理下标取会在 offset≠0/有空洞时把别人的旧名写到本座次上。
      out[seat] = fromRoom ?? fallbackNames?.[seat] ?? '';
    }
    return out;
  }

  /** 局间簿记重置：丢弃上一局录像基线并把事件裁剪水位归零。
   *  三处「新一局」路径的公共子集：startGame / restoreState 走 beginNewRound，
   *  resetToLobby 单独调用（回大厅不切 epoch、不重开 journal，
   *  baselineSent/lastSentDeadline/lastBroadcastSeq 等会话簿记由其自行重置）。 */
  private resetRoundBookkeeping(): void {
    this.replayBaseline = [];
    this.replayBaselineSeq = 0;
    this.trimmedFloorSeq = 0;
  }

  /** 新一局起点：切换局标识 epoch（gameStartedAt）+ 重开事件 journal + 局间簿记重置。
   *  startGame（正常开局）与 restoreState（重启恢复，restoreState 只在新建 session 上
   *  调用，replayBaseline 本为空，重置为幂等）共用。 */
  private beginNewRound(): void {
    this.gameStartedAt = Date.now();
    this.resetRoundBookkeeping();
    resetEventJournal(this.room.id);
  }

  /** 用持久化数据恢复:create(config) → bootstrap → 重放 actionLog,确定性重建完整 state。
   *  config 从 state(rngSeed/playerCount)+ 全局 CHARACTERS 重构。 */
  async restoreState(
    state: GameState,
    actionLog: ActionLogEntry[] = [],
    botSeats?: number[],
    snapshot?: { atMs: number; pending: PendingSlotProjection[] },
  ): Promise<void> {
    this.lastActivityAt = Date.now();
    // 恢复 botFill 补位座次(旧快照无此字段时为空)。
    this.botSeats = new Set(botSeats ?? []);
    this.resetViewShadows();
    this.resetActionAudit();
    // config 重构:seed 来自 state,playerCount 从 state.players,characters 用全局表,
    // mode 用房间配置(与开局一致;state.config.mode 由 create 写入快照,二者一致)
    const playerCount = state.players.length;
    const offset = computeSeatRotation(state.rngSeed, playerCount);
    // 恢复对局沿用原座位显示名(旧持久化快照无 playerNames 时回退 stub 名,兼容)
    const config = this.buildGameConfig(
      playerCount,
      state.rngSeed,
      state.players.map((p) => p.name),
    );
    const fresh = create(config);
    // 本局 seed 从创建起就落在 state.rngSeed 上(与 startGame 同一不变量:洗牌前它也持有
    // 本局 seed,初始化洗牌 只是写回同值)。否则洗牌前取到的快照(选将阶段)重放时拿到
    // seed=0,抽身份/选将候选与落盘快照分叉。
    fresh.rngSeed = config.seed;
    // 注入虚拟时钟:重放期间超时按 actionLog 时间戳确定性推导,不依赖真实系统时间。
    // startedAt 归零对齐 VirtualClock(相对时间从 0 起)。
    fresh.clock = new VirtualClock();
    fresh.startedAt = fresh.clock.now();
    await bootstrap(fresh, config);
    // 新格式记录带快照元信息:重放推进到快照时刻(until),停在快照时刻仍开着的询问上,
    // 并用快照的 pending 投影校正存活 slot 的剩余时长;旧记录无 snapshot → 保持旧行为。
    await restore(
      fresh,
      config,
      actionLog,
      snapshot ? { until: snapshot.atMs, pending: snapshot.pending } : undefined,
    );
    // 恢复座次轮转偏移:与 startGame 一致(同 seed 派生),保证重连后视角不错位。
    // 须在摘要比对前赋值:seatRotation 属于被比对的状态字段。
    fresh.seatRotation = offset;
    // 快照校验:重放结果与落盘快照的首个差异字段(路径形如 players[2].hand[0] /
    // pending[0].deadline / actionLog[3].timestamp)。非严格模式只记 error(对局仍以重放
    // 结果继续,不因一次分歧丢房间);SGS_RESTORE_STRICT=1 时抛错(测试/排障用)。
    if (snapshot) {
      const diff = diffRestoredState({ state, pending: snapshot.pending, actionLog }, fresh);
      if (diff !== null) {
        const message = `房间 ${this.room.id} 重放结果与快照不一致: ${diff}`;
        if (process.env.SGS_RESTORE_STRICT === '1') throw new Error(message);
        this.logger.error(message);
      }
    }
    // 重放完成后再开不变量检查:旧快照若已带历史漂移,不应在恢复阶段把房间变成
    // 「永远恢复失败」;恢复成功后的实时对局仍受护栏保护。
    fresh.assertInvariants = true;
    // 重放完成:切回真实时钟。switchClock 重定基 startedAt(相对时间连续:日志时间戳
    // 不跳成 epoch 量纲、挂机判定不误触发)并把存活 pending slot 的定时器重挂到真实
    // 定时器(否则定时器还挂在已丢弃的 VirtualClock 上,出牌窗口无人回应永远不超时)。
    switchClock(fresh, new RealClock());
    this.state = fresh;
    this.actionLog = fresh.actionLog;
    this.attachStateListener();

    // 恢复局:若本局含服务端补位 bot,立即让 AI 接手。
    this.scheduleBotTick();

    // 从 room.seats 恢复 playerId → 座次下标映射,使重启后玩家可重连(遍历语义见 syncSeatMappings)
    this.syncSeatMappings(this.state.players.length, offset);
    // 恢复局也记录历史:基线取恢复时刻的视图(若选将已完成则立即捕获;否则等
    // onStateChange 在选将完成后捕获)。startedAt 用恢复时刻近似。
    // 恢复 = 新一局起点(epoch 变化):journal 重新开始,裁剪水位归零
    this.beginNewRound();
    // 事件/历史时间轴与 actionLog 相对时间同源:startedAt 是重定基后的 epoch
    // (恢复时刻 - 已进行时长),取它而不是 Date.now(),否则历史里的开局时刻与
    // 日志时间戳差出整局已进行的时长。
    this.gameStartedAt = this.state.startedAt;
    this.maybeCaptureReplayBaseline();
  }

  /** 从房间配置派生 GameConfig(restoreState 与 startGame 共用,仅 seed 来源与
   *  fallbackNames 不同:恢复路径 seed=state.rngSeed 且传入旧快照玩家名兜底,
   *  开局路径 seed=sessionSeed 无兜底名)。playerNames 的座次轮转偏移由 seed 派生,
   *  保证与 state.seatRotation 同源同值。 */
  private buildGameConfig(playerCount: number, seed: number, fallbackNames?: string[]): GameConfig {
    const offset = computeSeatRotation(seed, playerCount);
    return {
      characters: resolveCharPool(this.room.config.charPool),
      playerCount,
      seed,
      gameId: this.room.id,
      handSize: this.room.config.handSize,
      timeoutSec: this.room.config.timeoutSec,
      mode: this.room.config.gameMode,
      playerNames: this.seatDisplayNames(playerCount, offset, fallbackNames),
    };
  }

  /** 用权威座位表(而非 players.keys() 连接序)重建 playerId → 游戏座次 映射,
   *  startGame 正常路径与 restoreState 恢复路径共用同一遍历。
   *  应用座次轮转偏移 offset:第 k 个非空座位 → 游戏座次 (k + offset) % n;
   *  主公恒在游戏座次 0(引擎不变量),经偏移后落到随机物理座位,房主不再恒为主公。
   *  遍历语义与不变量(为何必须遍历 seats、为何用占座序号而非物理下标)
   *  见 room.ts occupiedSeatEntries。 */
  private syncSeatMappings(n: number, offset: number): void {
    for (const { playerId, seat } of occupiedSeatEntries(this.room, n, offset)) {
      this.playerSeatIndex.set(playerId, seat);
    }
  }

  async startGame(playerCount?: number): Promise<boolean> {
    if (this.destroyed) return false;
    const humanCount = this.room.players.size;
    // botFill:按房间人数上限补足座位(单人/少人也能开一局);否则只按在线人数开局。
    const count = this.debug
      ? (playerCount ?? humanCount)
      : (this.room.config.botFill ? Math.max(humanCount, this.maxPlayers) : humanCount);
    if (count < 2) return false;
    if (!this.debug && this.room.config.botFill && humanCount < 1) return false;
    this.clearBotTimer();
    this.botSeats.clear();
    this.resetViewShadows();
    this.resetActionAudit();

    // 从房间配置派生 GameConfig:将池预设 + 手牌数 + 操作倒时秒数 + 游戏模式(规则包)。
    // 座次轮转偏移由 seed 派生(见 buildGameConfig),与下方 state.seatRotation 同源
    // 同值(config.seed = sessionSeed);引擎玩家 g 的显示名 = 物理座位 (g - offset)
    // 的昵称(与 playerId↔座次映射一致)。
    const config = this.buildGameConfig(count, this.sessionSeed);
    this.state = create(config);
    // 本局 seed 从创建起就落在 state.rngSeed 上:rngSeed 是「当前 RNG 状态」,开局即持有
    // 本局 seed(初始化洗牌 随后写回同值;此前是 0)。保证洗牌前(选将阶段)落盘的快照
    // 重放时能从快照拿到正确 seed——否则 buildGameConfig 用 0 重建,抽身份/选将候选分叉,
    // 且 computeSeatRotation 也会算出与对局不同的座次偏移。
    this.state.rngSeed = config.seed;
    // 牌唯一归属不变量:服务端对局默认开启(护栏「同一张牌同时出现在多个区」)。
    // 开销 O(牌区引用数)(一局约百张),远小于一次 atom 执行的其余成本。
    this.state.assertInvariants = true;
    // 座次轮转偏移:决定主公(游戏座次 0)对应哪个物理座位。在 bootstrap 之前同步设置,
    // 供下方 playerId↔座次映射读取——房主不再恒为主公。随 seed 确定,可复现。
    this.state.seatRotation = computeSeatRotation(config.seed, config.playerCount);
    // botFill:补位座位必须在 bootstrap 前确定——名字/座次随首帧广播可见。
    this.setupBotSeats();
    for (const seat of this.botSeats) {
      const p = this.state.players[seat];
      if (p && !p.name) p.name = `AI·${seat + 1}`;
    }
    // 挂载 state 变更回调:必须在 bootstrap 之前挂载!
    // 因为交互式选将(选将询问)会在 bootstrap 中创建 pending,
    // 需要 onStateChange 回调广播给客户端才能让玩家选将。
    this.actionLog = this.state.actionLog;
    this.attachStateListener();
    setRoomStatus(this.room.id, '进行中');
    // bootstrap 可能因选将 pending 而挂起(fire-and-forget dispatch)
    // 不 await — 让 startGame 立即返回,客户端收到选将 pending 后响应
    // 新一局(epoch 变化):局标识切换,journal 重新开始,裁剪水位归零
    this.beginNewRound();
    const bootstrapState = this.state;
    void Promise.resolve()
      .then(() => bootstrap(bootstrapState, config))
      .then(() => {
        // bootstrap 完成后:所有角色/手牌/技能已就绪,强制刷新 baseline
        this.baselineSent.clear();
        this.broadcastNewState();
        // 录像基线不在此时捕获:bootstrap resolve 仅表示选将 slot 已创建(见 flushStateChanges 注释),
        // 由 maybeCaptureReplayBaseline 在选将完成后的第一次 onStateChange 通知点捕获
      })
      .catch((err) => {
        this.logger.err('bootstrap error', err);
      });

    // 建立 playerId → 座次下标 映射
    const state = this.state;
    if (this.debug) {
      // debug 模式:座次已在 joinDebugRoom 时由 assignDebugSeat 分配(配置阶段)。
      // 这里仅补充 startGame 后新加入连接(超出预期座次数);assignDebugSeat 对已
      // 分配玩家原样返回既有座次,不会覆盖已有映射。
      for (const playerId of this.room.players.keys()) {
        this.assignDebugSeat(playerId);
      }
    } else {
      // 正常模式:按权威座位表 + 座次轮转偏移建立映射(遍历语义见 syncSeatMappings)
      this.syncSeatMappings(state.players.length, state.seatRotation ?? 0);
    }

    // 检查游戏是否开局时已结束(3 人场开不了,直接结束)
    if (state.players.filter((p) => p.alive).length <= 1) {
      this.handleGameOver(undefined);
    }

    this.actionLog = state.actionLog;
    this.lastActivityAt = Date.now();

    // sendInitialViewToAll 已移除——bootstrap 的通知会触发 flush 的 broadcastNewState,
    // 此时 state 已推进(至少完成抽身份),发给前端的是有意义的状态。
    this.scheduleBotTick();
    return true;
  }

  /**
   * debug 模式:为连接的玩家分配座次(配置阶段即可调用,不依赖 state)。
   * 按连接顺序分配 player[0], player[1], ...
   * 返回分配的座次下标,超出 maxPlayers 时返回 0(观察者)。
   */
  assignDebugSeat(playerId: string): number {
    if (!this.debug) return 0;
    // 已分配过则直接返回
    const existing = this.playerSeatIndex.get(playerId);
    if (existing !== undefined) return existing;
    // 找到下一个未占用的座次(上限为房间 maxPlayers)
    const used = new Set([...this.playerSeatIndex.values()]);
    for (let i = 0; i < this.maxPlayers; i++) {
      if (!used.has(i)) {
        this.playerSeatIndex.set(playerId, i);
        return i;
      }
    }
    // 全部占用 → 观察者
    this.playerSeatIndex.set(playerId, 0);
    return 0;
  }

  /** 处理一条 client action。返回是否被接受与拒绝原因(REST 响应/SSE 共用)。
   *  命令按到达顺序逐条处理;上一条到达稳定点时下一条才开始。 */
  handleAction(playerId: string, action: EngineClientMessage): Promise<HandleActionResult> {
    const run = this.commandChain.then(() => this.runAction(playerId, action));
    // 队列自身永不 reject(单条命令失败不得阻断后续命令)
    this.commandChain = run.then(
      (r) => r,
      () => ({ accepted: false }),
    );
    return run;
  }

  private async runAction(
    playerId: string,
    action: EngineClientMessage,
  ): Promise<HandleActionResult> {
    if (this.destroyed || !this.state || this.gameOverHandled) {
      return { accepted: false, reason: 'notActive' };
    }
    // debug 模式:允许以任意角色名发 action
    // 非 debug 模式:校验 ownerId 必须匹配预期玩家
    const expectedIndex = this.playerSeatIndex.get(playerId);
    if (expectedIndex === undefined && !this.debug) {
      this.sendToPlayer(playerId, { type: 'actionRejected', reason: 'notSeated' });
      return { accepted: false, reason: 'notSeated' };
    }
    // 玩家有操作 = 在线:清零连续超时;若此前因挂机被 AI 托管,手动操作即交回。
    this.consecutiveTimeouts.delete(action.ownerId);
    if (expectedIndex === action.ownerId && this.botSeats.has(action.ownerId)) {
      this.botSeats.delete(action.ownerId);
    }
    // debug 模式不校验 ownerId——单人控制所有角色
    // 非 debug 模式:校验 ownerId
    if (!this.debug && action.ownerId !== expectedIndex) {
      this.logger.warn('ownerId mismatch', {
        actionOwner: action.ownerId,
        expected: expectedIndex,
      });
      this.sendToPlayer(playerId, { type: 'actionRejected', reason: 'ownerMismatch' });
      return { accepted: false, reason: 'ownerMismatch' };
    }
    // dispatch 返回 DispatchResult:{ accepted, settle, reason }。
    // 接受后等到稳定点再放行下一条命令(见 commandChain 注释)。
    // state 变更的广播/持久化/结束检查由 onStateChange 回调驱动(见 attachStateListener)。
    const result = await dispatch(this.state, action).catch((err) => {
      this.logger.err('dispatch error', err);
      return {
        accepted: false,
        settle: Promise.resolve<Error | undefined>(undefined),
        reason: 'internal',
      } as const;
    });
    // preceding 缓冲期挂起的 flush(见 queueFlush)在 dispatch 返回后(已回滚/已放行)补排。
    this.resumeDeferredFlush();
    if (result.accepted) await result.settle;
    else this.sendToPlayer(playerId, { type: 'actionRejected', reason: result.reason });
    return { accepted: result.accepted, ...(result.reason !== undefined ? { reason: result.reason } : {}) };
  }

  /**
   * 整理手牌:玩家拖拽重排自己的手牌顺序。
   * 这是纯显示偏好,不调 dispatch、不写 actionLog、不触发 seq 变化 ——
   * 直接 mutate hand 顺序后,仅向该玩家发送新的 initialView,并持久化最新顺序。
   *
   * 重放确定性由选牌面板打开时追加进 actionLog 的"设置手牌顺序"条目保证
   * (过河拆桥/顺手牵羊盲选时会快照顺序),state 快照也会随 persistAsync 保存最新顺序。
   * 即使重启丢失了 state 快照,下次有人盲选时顺序仍会从 actionLog 恢复。
   */
  handleReorderHand(playerId: string, order: string[]): boolean {
    if (this.destroyed || !this.state || !Array.isArray(order)) return false;
    const playerIndex = this.playerSeatIndex.get(playerId);
    if (playerIndex === undefined) return false;
    const player = this.state.players[playerIndex];
    if (order.length !== player?.hand.length) return false;
    const handSet = new Set(player.hand);
    const seen = new Set<string>();
    for (const id of order) {
      if (typeof id !== 'string' || !handSet.has(id) || seen.has(id)) return false;
      seen.add(id);
    }
    if (seen.size !== handSet.size) return false;
    // 仅完整排列通过后改动权威手牌,非法输入不广播也不持久化。
    player.hand = [...order];
    this.sendInitialViewToPlayer(playerId);
    // 整理手牌不经事件流(客户端收到的是新基线):影子同步重置为权威视图,否则该 viewer
    // 下一次影子推进仍带旧手牌顺序,稳定点审计会把它当成增量漂移。
    this.resetShadow(playerIndex, this.state);
    this.persistAsync();
    return true;
  }

  /** 终局统一收尾(正常终局与全员掉线中断共用):标记 gameOverHandled
   *  (拦截后续 onStateChange 广播与 handleAction)→ 房间置「已结束」→ 记录历史
   *  → 广播 gameOver。
   *  reason: 历史条目中断原因('正常'终局 / '中断'=全员掉线宽限超时)。
   *  skipHistoryIfHandled: 已收尾过则跳过历史记录(endDueToDisconnect 在正常
   *  终局之后触发时不重复记条目,等价于原「已在 handleGameOver 记录过的不再重复记」)。 */
  private handleGameOver(winner?: number, reason: '正常' | '中断' = '正常', skipHistoryIfHandled = false): void {
    const alreadyHandled = this.gameOverHandled;
    this.gameOverHandled = true;
    setRoomStatus(this.room.id, '已结束');
    if (!skipHistoryIfHandled || !alreadyHandled) this.recordGameHistory(winner, reason);
    // 玩家级战绩:非调试房间(quick 与 normal)+ 正常终局 + 有胜者。
    // 大厅默认是 quick 房;此前仅 normal 入库导致默认对局永不记战绩。
    // bot 无 playerId,天然不入库;bot 座次数作为上下文入库(区分 PvP / 人机)。
    if (reason === '正常' && winner !== undefined && this.state && !this.debug) {
      const rows = buildGameResultRows({
        state: this.state,
        winnerSeat: winner,
        roomId: this.room.id,
        roomName: this.roomName,
        gameStartedAt: this.gameStartedAt,
        playerSeatIndex: this.playerSeatIndex,
        now: Date.now(),
      });
      if (rows.length > 0) {
        void recordGameResults(rows).catch((err) => {
          this.logger.err('记录玩家战绩失败', err);
        });
      }
    }
    broadcastMessage(this.room, { type: 'gameOver', winner: winner !== undefined ? String(winner) : '无人' });
  }

  /** 引擎致命错误统一收口:执行链异常中断后状态可能半结算/不可信,不做推测性回滚/重放。
   *  幂等;已销毁/已终局直接忽略。记录错误日志 → 停 bot/挂机定时器 → pause 全部存活
   *  pendingSlots(取消超时定时器,避免后续再触发)→ 走既有 handleGameOver 优雅终止并
   *  广播 gameOver。handleGameOver 置 gameOverHandled 后,后续 handleAction 被拒。 */
  private handleFatalEngineError(error: Error): void {
    if (this.destroyed || this.gameOverHandled) return;
    this.logger.error('引擎致命错误:执行链异常中断,状态可能半结算不可信,对局已终止', {
      error: error.stack ?? String(error),
    });
    this.clearBotTimer();
    this.clearAfkWatcher();
    const state = this.state;
    if (state) {
      for (const slot of state.pendingSlots.values()) slot.pause();
    }
    this.handleGameOver(undefined, '中断');
  }

  /** 延迟捕获录像基线:仅在「所有玩家 character 已就绪」且「尚未捕获」时执行。
   *  由 onStateChange 每次调用。bootstrap resolve 仅表示选将 slot 已创建(玩家未 respond,
   *  character 全空),此刻捕获会得到空武将名的无效 baseline——必须等到选将完成后的
   *  第一次 onStateChange。与客户端 ReplayRecorder.record 的 initialView 捕获条件一致。
   *  深拷贝隔离后续 state 变更——buildView 结果虽是新对象,但 cardMap 等嵌套字段可能
   *  共享 state 引用,JSON 往返是最可靠的快照手段(视图本身走 SSE JSON,可序列化)。 */
  private maybeCaptureReplayBaseline(): void {
    if (!this.state) return;
    if (this.replayBaseline.length > 0) return; // 已捕获本局
    const players = this.state.players;
    if (players.length === 0 || !players.every((p) => p.character)) return;
    // 选将保密窗口(charSelecting)内不捕获:此时 buildView 对非本人/旁观者
    // 红化 character,捕到的是残缺基线(旁观座次全空),ReplayRecorder.record
    // 会因「存在 character 为空的玩家」拒绝初始化 → 录像 hasData=false。
    // 等开局.ts 清除 charSelecting + 亮将后的 onStateChange 再捕获(完整视图)。
    if (this.state.charSelecting === true) return;
    const views: GameView[] = [];
    for (let v = 0; v < players.length; v++) {
      views.push(JSON.parse(JSON.stringify(buildView(this.state, v))) as GameView);
    }
    // 旁观基线(viewer=-1,无私有手牌):对局历史重放时,未参赛者/旁观者
    // 只能以旁观视角观看(buildReplayFile 按 view.viewer 键控,座次为 -1)。
    views.push(JSON.parse(JSON.stringify(buildView(this.state, -1))) as GameView);
    this.replayBaseline = views;
    this.replayBaselineSeq = this.state.seq;
  }

  /** 游戏结束记录房间历史:结果条目 + 全座次录像,fire-and-forget 落盘。
   *  winner=胜方座次(undefined=平局);reason '中断'=全员掉线宽限超时。
   *  座次→playerId 反查自 playerSeatIndex(记录真实连接身份,而非引擎生成的 P0/P1)。 */
  private recordGameHistory(winner: number | undefined, reason: '正常' | '中断'): void {
    const state = this.state;
    if (!state || state.players.length === 0) return;
    try {
      const seatPlayerIds = state.players.map((p) => {
        for (const [pid, seat] of this.playerSeatIndex) {
          if (seat === p.index) return pid;
        }
        return p.name;
      });
      const endedAt = Date.now();
      const entry = buildHistoryEntry(state, seatPlayerIds, {
        roomId: this.room.id,
        roomName: this.roomName,
        gameMode: this.room.config.gameMode ?? '身份局',
        startedAt: this.gameStartedAt || endedAt,
        endedAt,
        winner,
        reason,
      });
      const replay =
        this.replayBaseline.length > 0
          ? buildReplayFile(state, this.replayBaseline, this.replayBaselineSeq, {
              createdAt: endedAt,
              playerCount: state.players.length,
              characters: state.players.map((p) => p.character ?? ''),
              roomName: this.roomName,
            })
          : null;
      entry.hasReplay = replay !== null;
      void appendGameHistory(this.room.id, entry, replay).catch((err) => {
        this.logger.err('记录对局历史失败', err);
      });
    } catch (err) {
      this.logger.err('组装对局历史失败', err);
    }
  }

  /** 游戏结束后重置房间到「配置+准备」阶段,供「再来一局」复用同一 session。
   *  清除 gameOverHandled/state/广播水位,房间状态回到「等待中」,清空准备记录。
   *  广播 game_reset 通知客户端清除 gameOver/gameStarted/views,回到配置面板。
   *  app 层随后调用 broadcastRoomState 同步准备状态。 */
  resetToLobby(): void {
    this.gameOverHandled = false;
    this.clearBotTimer();
    this.botSeats.clear();
    this.resetViewShadows();
    this.resetActionAudit();
    // 断开旧 state 回调并丢弃,防止残留 execute resume 后触发已重置 session 的广播/致命终止
    if (this.state) {
      this.state.onStateChange = undefined;
      this.state.onFatalError = undefined;
    }
    this.state = null;
    this.actionLog = [];
    this.baselineSent.clear();
    this.lastSentDeadline.clear();
    this.lastBroadcastSeq = 0;
    // 丢弃上一局的录像基线并归零裁剪水位(下一局 startGame 也会重置;此处先复位避免残留影响判空)
    this.resetRoundBookkeeping();
    // 重新生成 seed,新一局随机序列不同(不可预测,见 randomSessionSeed)
    this.sessionSeed = randomSessionSeed();
    setRoomStatus(this.room.id, '等待中');
    this.room.readyPlayers.clear();
    // 清除旧持久化数据,避免重启时恢复到已结束的局面
    void deletePersistedRoom(this.room.id).catch((err) => {
      this.logger.err('resetToLobby: deletePersistedRoom failed', err);
    });
    // 通知所有连接:游戏已重置,客户端清除 gameOver/gameStarted/views
    broadcastMessage(this.room, { type: 'game_reset' });
  }

  /**
   * 挂载 state.onStateChange 回调:一次 dispatch 的 execute 链会连续跑几十个 atom,
   * 期间每个 atom(或 hook)都可能触发一次 onStateChange。回调只置脏标记,在引擎稳定点
   * (active run 归零:execute 链挂起在 PendingSlot 上或整条链结束)排一个微任务 flush,
   * 由 flushStateChanges 统一执行广播/持久化/审计/bot 调度/胜负检查。dispatch
   * fire-and-forget 模型下,所有 session 副作用仍由本回调驱动。
   * 幂等:重复挂载会覆盖旧回调(每个 state 只挂一次 idle 监听,state 在 startGame/
   * restoreState 里新建)。
   * 等待型 slot 创建时 run 同步转入 suspended 并触发稳定点 → 同一微任务内即排 flush
   * 完成广播(无宏任务延迟);await handleAction 返回前(dispatch settle 在 whenIdleSince
   * 之后再让两个微任务)flush 早已执行。
   */
  private attachStateListener(): void {
    const state = this.state;
    if (!state) return;
    this.flushDirty = false;
    this.flushQueued = false;
    this.flushDeferred = false;
    state.onStateChange = () => {
      if (this.destroyed || this.state !== state) return;
      // 游戏已结束:拦截 gameOver 之后的残留广播。触发 gameOver 的 atom 已在设置
      // gameOverHandled 的上一批 flush 里广播;标记后,杀.execute finally 的 移动牌/popFrame、
      // 父帧恢复产生的 出牌窗口 等后续 atom 的通知不再排 flush,直接 return。
      if (this.gameOverHandled) return;
      // 录像基线延迟捕获必须在通知点判定(不能只等稳定点):「所有玩家 character 已就绪且
      // charSelecting 已清」发生在 execute 链中途(亮将 atom 之后,发牌/开局事件之前),稳定点
      // 已在整条开局链跑完(基线之后就没有开局事件可回放了)。首次满足时快照一次,幂等。
      this.maybeCaptureReplayBaseline();
      // debug 档的影子对账保留在每个通知点逐 atom 执行(见 debugCheckViewShadows 注释)。
      if (this.viewCheckEnabled) this.debugCheckViewShadows(state);
      this.flushDirty = true;
      // 稳定点(无 active run:直接 applyAtom / 稳定点后的补发通知)立即排微任务;
      // execute 链推进中只置脏,等 idle 监听在稳定点统一排一次(见 queueFlush)。
      if (isIdle(state)) this.queueFlush();
    };
    // 稳定点补排:execute 链推进期间的通知不排微任务(逐 await 的 atom 不会各广播一次),
    // 等 active run 归零(挂到 PendingSlot 上或整条链结束)时排一次 flush。
    addIdleListener(state, () => {
      if (this.destroyed || this.state !== state || this.gameOverHandled) return;
      if (this.flushDirty) this.queueFlush();
    });
    state.onError = (error: Error) => {
      this.logger.error('引擎 execute 抛错', { error: error.stack ?? String(error) });
    };
    state.onFatalError = (error: Error) => {
      if (this.state !== state) return;
      this.handleFatalEngineError(error);
    };
    state.onPendingTimeout = (target: number) => this.handlePendingTimeout(target);
    this.startAfkWatcher();
  }

  /** 排一个微任务 flush:同一 tick 至多排一个(调度时的 state 引用随闭包带入,
   *  flush 时 state 已被替换/销毁/终局即丢弃)。 */
  private queueFlush(): void {
    if (this.flushQueued || !this.state) return;
    const state = this.state;
    this.flushQueued = true;
    queueMicrotask(() => {
      // 先清标记:即便下面丢弃,下一批通知也能重新排。
      this.flushQueued = false;
      if (this.destroyed || this.state !== state || this.gameOverHandled) return;
      // preceding 缓冲期(dispatch 缓冲 ViewEvent、atomHistory 可能被回滚截断):
      // 不得广播半成品。缓冲结束的通知(通过路径)或 runAction 的 dispatch 返回(拒绝路径)
      // 会重新排 flush(见 resumeDeferredFlush)。
      if (state.viewBuffering) {
        this.flushDeferred = true;
        return;
      }
      // 排微任务后又有 execute 链启动(非稳定点):不在链中途广播,保持脏标记,
      // 由 idle 监听到达下一个稳定点时补排。
      if (!isIdle(state)) return;
      this.flushDirty = false;
      this.flushDeferred = false;
      this.flushStateChanges(state);
    });
  }

  /** dispatch 返回后补排被 preceding 缓冲期挂起的 flush。 */
  private resumeDeferredFlush(): void {
    if (!this.flushDeferred) return;
    this.flushDeferred = false;
    this.queueFlush();
  }

  /** 合并后的副作用体:同一稳定点之前的一批 onStateChange 只跑一次(微任务里),
   *  与旧「每次 applyAtom 结束同步执行」逐项同序、同语义:
   *  actionLog 同步 / lastActivityAt / 录像基线 / 广播 / 持久化 / 视图审计调度 /
   *  动作审计调度 / bot 调度 / checkGameOver(每批一次)。 */
  private flushStateChanges(state: GameState): void {
    this.actionLog = state.actionLog;
    this.lastActivityAt = Date.now();
    // 录像基线延迟捕获:bootstrap resolve 仅表示选将 slot 已创建(玩家未 respond,
    // character 全空)。与客户端 ReplayRecorder 一致,等「所有玩家 character 已就绪」
    // 的第一次通知再捕获——此时选将完成,武将名/势力/体力齐全,作为录像
    // 起点语义完整;选将阶段事件(抽身份/选将/发牌)的结果均已体现在此 baseline。
    // 实际在 onStateChange 通知点已按下述首次满足条件捕获(保留旧时点,基线后仍有开局
    // 事件可回放);此处兜底(幂等,已捕获即直接返回)。
    this.maybeCaptureReplayBaseline();
    this.broadcastNewState();
    this.persistAsync();
    this.scheduleViewAudit();
    this.scheduleActionAudit();
    this.scheduleBotTick();
    // checkGameOver 经规则包动态加载(异步):ES 模块缓存后近零开销;胜负检查以
    // fire-and-forget 异步执行,gameOverHandled 标记兜底竞态。
    void checkGameOver(state).then(({ gameOver, winner }) => {
      if (this.destroyed || this.gameOverHandled) return;
      if (gameOver) {
        // handleGameOver 内部设 gameOverHandled=true:本批已广播触发 gameOver 的 atom
        // (如 击杀主公),后续 atom(移动牌/popFrame/出牌窗口)的通知不再排 flush。
        this.handleGameOver(winner);
      }
    });
  }

  /** 计算 botFill 补位座次(人类占座之外的座位)。bootstrap 前调用,
   *  依赖 state.seatRotation 与 room.seats;debug 房不启用。 */
  private setupBotSeats(): void {
    this.botSeats.clear();
    if (this.debug || !this.state) return;
    const humanSeats = new Set<number>();
    const players = this.state.players.length;
    const offset = this.state.seatRotation ?? 0;
    for (const { playerId, seat } of occupiedSeatEntries(this.room, players, offset)) {
      humanSeats.add(seat);
      // 已入座但当前不在线(开局前掉线/未重连):botFill 局由 AI 托管该座次,
      // 否则他的每个窗口都只能等超时。
      if (this.room.config.botFill && !this.room.players.has(playerId)) {
        this.botSeats.add(seat);
      }
    }
    if (this.room.config.botFill) {
      for (let i = 0; i < players; i++) {
        if (!humanSeats.has(i)) this.botSeats.add(i);
      }
    }
  }

  private clearBotTimer(): void {
    if (this.botTimer !== null) {
      clearTimeout(this.botTimer);
      this.botTimer = null;
    }
  }

  private clearAfkWatcher(): void {
    if (this.afkTimer !== null) {
      clearInterval(this.afkTimer);
      this.afkTimer = null;
    }
  }

  /** 安排一次 bot 推进。每次 flush 都会调用;定时器存在时合并,避免
   *  每批都排队一次。延迟让多个连续 atom(伤害链/判定)在同一拍内先跑完。 */
  private scheduleBotTick(): void {
    if (this.botSeats.size === 0 || this.botTimer !== null || this.destroyed || this.gameOverHandled) {
      return;
    }
    this.botTimer = setTimeout(() => {
      this.botTimer = null;
      void this.runBotTick();
    }, BOT_TICK_DELAY_MS);
  }

  /** 为下一个可行动的 bot 座次决策并提交一个动作;一次 tick 只推进一步。
   *  后续推进由该动作触发的 onStateChange 重新调度。 */
  private async runBotTick(): Promise<void> {
    if (this.destroyed || !this.state || this.gameOverHandled || this.botTickBusy) return;
    this.botTickBusy = true;
    try {
      const state = this.state;
      if (this.botLoopGuardState !== state) {
        this.botLoopGuardState = state;
        this.botLoopGuard = createLoopGuard();
        this.botLoopStep = 0;
      }
      for (const seat of this.botSeats) {
        if (!state.players[seat]) continue;
        // 死亡座次不行动(与引擎 validate 的「你已死亡」同源;死亡流程已清掉死者的 pending 槽)。
        if (state.players[seat].alive !== true) continue;
        const view = buildView(state, seat);
        const pending = view.pending;
        const ownPending = pending != null && (pending.target === seat || pending.target < 0);
        const ownPlayTurn =
          view.currentPlayerIndex === seat &&
          view.phase === '出牌' &&
          !(pending?.isBlocking);
        if (!ownPending && !ownPlayTurn) continue;
        const actions = await botSkillActions(state, seat);
        if (this.destroyed || this.state !== state) return;
        // 循环保护:登记当前局面指纹;同一指纹重复后,该座次已证明无进展的动作不再选
        const step = this.botLoopStep++;
        const fingerprint = progressFingerprint(state);
        this.botLoopGuard.observe(step, fingerprint);
        const banned = this.botLoopGuard.banned(fingerprint);
        const msg = chooseBotAction(view, seat, actions, banned);
        if (!msg) {
          this.logger.warn('bot: 无可执行动作', {
            seat,
            phase: view.phase,
            pending: pending?.target,
          });
          continue;
        }
        const result = await dispatch(state, { ...msg, ownerId: seat, baseSeq: state.seq });
        if (result.accepted) {
          this.botLoopGuard.recordDispatched(step, dispatchKeyOfMessage(seat, msg));
        } else {
          this.logger.warn('bot action rejected', {
            seat,
            skillId: msg.skillId,
            actionType: msg.actionType,
          });
        }
        return;
      }
    } catch (err) {
      this.logger.err('bot tick failed', err);
    } finally {
      this.botTickBusy = false;
    }
  }

  /** 丢弃全部影子视图与在途的稳定点审计等待(新一局/回大厅:旧 state 的事件流与稳定点
   *  不再有意义;残留的 whenIdle 续体可能永不 resolve,不清会让后续各局审计被单槽卡死)。 */
  private resetViewShadows(): void {
    this.shadowViews.clear();
    this.shadowSeq.clear();
    this.auditOnIdle = null;
  }

  /** 新一局/回大厅:丢弃动作审计的在途等待、座次游标与本局限流记录(旧局漂移不应压住新局)。 */
  private resetActionAudit(): void {
    this.actionAuditOnIdle = null;
    this.actionAuditCursor = 0;
    this.actionAuditSampleCounter = 0;
    this.loggedActionDrifts.clear();
  }

  /** 调度一次动作枚举审计(每次 flush 调用,见 shouldAuditActionAtStablePoint)。与视图审计同一门控:
   *  只在稳定点(无 active run)审计,非稳定点等 whenIdle 后补审;单槽合并,已有在途审计时不再另起。
   *  纯只读旁路:只记 error 日志,不改 state、不干预流程;终局/销毁/换局后放弃。 */
  private scheduleActionAudit(): void {
    const state = this.state;
    if (!state || this.destroyed || this.gameOverHandled) return;
    if (!this.shouldAuditActionAtStablePoint()) return;
    if (this.actionAuditOnIdle) return;
    this.actionAuditOnIdle = this.auditStablePoint(state).finally(() => {
      this.actionAuditOnIdle = null;
    });
  }

  /** 当前稳定点是否执行动作审计:SGS_ACTION_AUDIT=0 完全关闭、=1 强制每个稳定点全量;
   *  未设置时 debug 房全量审计,普通房按固定间隔采样(每 ACTION_AUDIT_SAMPLE_EVERY 个稳定点一次)。
   *  环境变量在调用时读取;采样计数由 resetActionAudit 归零。 */
  private shouldAuditActionAtStablePoint(): boolean {
    const mode = process.env.SGS_ACTION_AUDIT;
    if (mode === '0') return false;
    if (mode === '1' || this.debug) return true;
    this.actionAuditSampleCounter = (this.actionAuditSampleCounter + 1) % ACTION_AUDIT_SAMPLE_EVERY;
    return this.actionAuditSampleCounter === 0;
  }

  /** 等 state 稳定后审一个待决策座次:枚举(buildView → enumerateBotActions)→ validate,漂移交给
   *  reportActionDrifts。首个 await(botSkillActions 首次调用会动态加载技能模块)期间对局推进过/
   *  state 被换掉/终局/销毁,则放弃本次(下一次 onStateChange 再调度)。 */
  private async auditStablePoint(state: GameState): Promise<void> {
    try {
      while (true) {
        await whenIdle(state);
        if (this.destroyed || this.state !== state || this.gameOverHandled) return;
        if (!isIdle(state)) continue;
        const seat = this.actionAuditSeat(state);
        if (seat === null) return;
        const seq = state.seq;
        const skillActions = await botSkillActions(state, seat);
        if (this.destroyed || this.state !== state || this.gameOverHandled) return;
        if (state.seq !== seq || !isIdle(state)) continue;
        this.reportActionDrifts(state, auditActionEnumeration(state, seat, skillActions));
        return;
      }
    } catch (err) {
      this.logger.err('动作审计失败', err);
    }
  }

  /** 本稳定点的被审座次(与自对弈 candidatesOf 同序):广播型 pending(target<0)优先——全员可回应,
   *  轮转审一个尚未 skip 的存活座次;有阻塞型 pending 时只审阻塞槽的座次(轮转);否则审出牌窗口的
   *  座次(pendingSlots 的非广播键,轮转)。无待决策座次返回 null。 */
  private actionAuditSeat(state: GameState): number | null {
    const entries = [...state.pendingSlots.entries()];
    const broadcast = entries.find(([key]) => key < 0);
    let pool: number[];
    if (broadcast) {
      const skipped = broadcast[1].skippedPlayers ?? new Set<number>();
      pool = state.players.filter((p) => p.alive && !skipped.has(p.index)).map((p) => p.index);
    } else {
      const blocking = entries.filter(([, slot]) => slot.isBlocking);
      pool = (blocking.length > 0 ? blocking : entries)
        .map(([key]) => key)
        .filter((key) => key >= 0 && state.players[key]?.alive === true);
    }
    if (pool.length === 0) return null;
    const seat = pool[this.actionAuditCursor % pool.length];
    this.actionAuditCursor = (this.actionAuditCursor + 1) % pool.length;
    return seat;
  }

  /** 漂移只记 error 日志,不影响对局:同一 `skillId:actionType:reason` 每局只记一条(限流);
   *  日志带 seat / description / params / seq 便于定位。 */
  private reportActionDrifts(state: GameState, drifts: ActionDrift[]): void {
    for (const drift of drifts) {
      const key = `${drift.action}:${drift.reason}`;
      if (this.loggedActionDrifts.has(key)) continue;
      this.loggedActionDrifts.add(key);
      this.logger.error('动作枚举漂移:客户端枚举出的动作会被引擎拒绝', {
        seat: drift.seat,
        action: drift.action,
        description: drift.description,
        params: drift.params,
        reason: drift.reason,
        kind: drift.kind,
        seq: state.seq,
      });
    }
  }

  /** 以权威 buildView(state, viewer) 重置 viewer 的影子(新一局、历史被裁剪后的重建,
   *  以及整理手牌这类不经事件流直接给客户端发新基线的路径——客户端视图已是该基线,
   *  影子必须跟上,否则下次审计把旧手牌顺序当成漂移)。 */
  private resetShadow(viewer: number, state: GameState): GameView {
    // 深拷贝隔离:buildView 的 cardMap Card 对象仍与 state.cardMap 共享引用,影子若直接
    // 持共享对象,原地改牌未发 cardMapSync 时影子与权威视图会被一起改,审计发现不了漂移。
    const shadow = cloneShadowData(buildView(state, viewer));
    // buildView 的 cardMap 已是按视角过滤的新对象(不再别名 state.cardMap);补建该 viewer
    // 的 cardMapSync 已发布基线(已有则不动),使后续增量相对这份新基线发布。
    ensureCardMapSyncBaseline(state, viewer);
    this.shadowViews.set(viewer, shadow);
    this.shadowSeq.set(viewer, state.seq);
    return shadow;
  }

  /** 把 viewer 的影子视图沿其事件流推进到 state.seq(与客户端 reducer 同一实现;pending
   *  覆盖层同客户端 applyServerMessage 的写法)。返回推进后的影子与「本次有增量可比对」:
   *  无影子(首次)或影子所需的历史条目已被裁剪(seq ≤ trimmedFloorSeq 的条目已落盘,
   *  eventsForViewer 补不齐缺口)时直接重建基线,此时影子就是权威视图,比对没有意义。 */
  private advanceShadow(viewer: number, state: GameState): { shadow: GameView; checked: boolean } {
    let shadow = this.shadowViews.get(viewer);
    if (!shadow) return { shadow: this.resetShadow(viewer, state), checked: false };
    const prevSeq = this.shadowSeq.get(viewer) ?? state.seq;
    if (prevSeq < this.trimmedFloorSeq) {
      return { shadow: this.resetShadow(viewer, state), checked: false };
    }
    for (const env of eventsForViewer(state, viewer, prevSeq)) {
      // 事件的 upsert/cards 可能引用 state.cardMap 中的 Card;先深拷贝再进 reducer,
      // 确保影子视图及其 Card 永不与 state 共享引用(env.pending 已是快照,无需再拷)。
      if (env.view) shadow = viewReducer(shadow, cloneShadowData(env.view), env.timestamp);
      if (env.pending !== undefined) {
        shadow = {
          ...shadow,
          pending: env.pending,
          deadline: env.pending?.deadline ?? null,
          deadlineTotalMs: env.pending?.totalMs ?? 0,
        };
      }
    }
    this.shadowViews.set(viewer, shadow);
    this.shadowSeq.set(viewer, state.seq);
    return { shadow, checked: true };
  }

  /** debug 档逐 atom 影子对账(viewCheckEnabled),在每次 onStateChange 通知点同步调用
   *  (不并入微任务 flush):合并后一批含多个 atom,而影子的对账目标是实时
   *  buildView(state, viewer)——批内中间 envelope 的权威视图在微任务里已不存在,没法逐
   *  envelope 拿历史权威视图立即 diff;留在通知点与旧实现逐字等价(每个 atom 推进影子 →
   *  对账一次,能定位到具体 atom,debug 房每 atom 每 viewer 的 buildView 开销不变)。
   *  覆盖的 viewer 与广播遍历一致(己方座次玩家 + 旁观者的授权视图,去重)。 */
  private debugCheckViewShadows(state: GameState): void {
    const checked = new Set<number>();
    for (const viewer of this.playerSeatIndex.values()) {
      if (!isValidViewer(viewer, state.players.length, /* strict */ true)) continue;
      if (checked.has(viewer)) continue;
      checked.add(viewer);
      this.checkViewShadow(viewer, state);
    }
    for (const [spectatorId] of this.room.spectators) {
      const viewer = this.room.viewGrants.get(spectatorId) ?? -1;
      if (!isValidViewer(viewer, state.players.length)) continue;
      if (checked.has(viewer)) continue;
      checked.add(viewer);
      this.checkViewShadow(viewer, state);
    }
  }

  /** debug 档对账(viewCheckEnabled):把每个 viewer 的影子推进一个 atom 再与权威 buildView
   *  对账,能定位到具体 atom;漂移只记日志不抛错——调试房继续可玩。
   *  生产房的自愈在 runViewAudit:逐 stable point、单 viewer 轮转、常开,漂移时记 error 并向
   *  该 viewer 的连接重发基线。分两档的理由:逐 atom 全 viewer 的 buildView 生产房承担不起,
   *  但生产房的漂移也不能等到有人重连才暴露/修复。 */
  private checkViewShadow(viewer: number, state: GameState): void {
    if (!this.viewCheckEnabled) return;
    const { shadow, checked } = this.advanceShadow(viewer, state);
    if (!checked) return;
    const diffs = diffViewConsistency(shadow, state, viewer);
    if (diffs.length > 0) {
      this.logger.error(`视图一致性漂移 [viewer=${viewer}]`, {
        error: formatViewDiffs(viewer, diffs),
      });
    }
  }

  /** 调度一次生产档稳定点审计(每次 flush 调用,生产房常开)。与 persistAsync 同一
   *  门控:只在稳定点(无 active run)审计——执行链中途的 state 连同其事件窗口随时会被
   *  preceding 回滚截断,按它对账没有意义;非稳定点合并成单槽等 whenIdle 后补审一次
   *  (届时以最新 state 为准)。游戏结束/会话销毁后不再审计。 */
  private scheduleViewAudit(): void {
    const state = this.state;
    if (!state || this.destroyed || this.gameOverHandled) return;
    if (isIdle(state)) {
      // 审计是旁路诊断:它自身出错(投影/比较抛错)绝不能顺着 onStateChange 打断广播链。
      try {
        this.runViewAudit(state);
      } catch (err) {
        this.logger.err('视图审计失败', err);
      }
      return;
    }
    this.auditOnIdle ??= whenIdle(state).then(() => {
      this.auditOnIdle = null;
      this.scheduleViewAudit();
    });
  }

  /** 已发送过基线且仍在线的连接,按 viewer 归组(玩家按座次;旁观者按授权座次,无授权为
   *  公开视图 -1)。同一 viewer 的玩家与旁观者收到同一份视图事件流,共用一个影子,
   *  自愈时一并重发。 */
  private baselinedViewers(state: GameState): Map<number, string[]> {
    const groups = new Map<number, string[]>();
    const add = (connId: string, viewer: number): void => {
      const connIds = groups.get(viewer);
      if (connIds) connIds.push(connId);
      else groups.set(viewer, [connId]);
    };
    const len = state.players.length;
    for (const [playerId, viewer] of this.playerSeatIndex) {
      if (!this.baselineSent.has(playerId) || !this.room.players.has(playerId)) continue;
      if (isValidViewer(viewer, len, /* strict */ true)) add(playerId, viewer);
    }
    for (const [spectatorId] of this.room.spectators) {
      const viewer = this.room.viewGrants.get(spectatorId) ?? -1;
      if (!this.baselineSent.has(spectatorId) || !isValidViewer(viewer, len)) continue;
      add(spectatorId, viewer);
    }
    return groups;
  }

  /** 生产档稳定点审计:增量视图(applyView)与全量视图(buildView)是两套手工维护的投影,
   *  漂移原先只在测试 harness 与 debug 档影子对账里暴露——生产房要等有人重连才现形。
   *  每个稳定点轮转审一个已发基线的 viewer(均摊开销):影子沿该 viewer 的事件流推进,
   *  再与一份权威 buildView 对账(diffViewConsistency)并核对距离判据(diffDistanceParity)。
   *  首次/重基线只建影子;有漂移 → 记 error 日志(带完整 diff),向该 viewer 的全部连接
   *  重发 initialView 基线,影子重置为权威视图(自愈)。 */
  private runViewAudit(state: GameState): void {
    const groups = [...this.baselinedViewers(state)];
    // 还没有任何连接拿到基线(如启动恢复的僵尸房):没有可比对的客户端视图,静默跳过。
    if (groups.length === 0) return;
    const [viewer, connIds] = groups[this.auditCursor % groups.length];
    this.auditCursor = (this.auditCursor + 1) % groups.length;
    const { shadow, checked } = this.advanceShadow(viewer, state);
    if (!checked) return;
    const fresh = buildView(state, viewer);
    const diffs = [
      ...diffViewConsistency(shadow, state, viewer, fresh),
      ...diffDistanceParity(state, fresh),
    ];
    if (diffs.length === 0) return;
    this.logger.error('视图漂移:已向该视角的连接重发基线', { viewer, seq: state.seq, diffs });
    for (const connId of connIds) this.sendBaseline(connId, viewer, state);
    this.shadowViews.set(viewer, cloneShadowData(fresh));
    this.shadowSeq.set(viewer, state.seq);
  }

  /** 计算某 viewer 的有效 deadline(来自 pending slot 的超时)。
   *  出牌阶段有 __出牌 询问(50s 超时),其他阶段有各自的询问(询问闪/弃牌等)。
   *  无 pending 返回 null。 */
  private effectiveDeadline(state: GameState, viewer: number): DeadlineInfo | null {
    const p = getPendingDeadline(state, viewer);
    return p ? { deadline: p.deadline, totalMs: p.totalMs } : null;
  }

  /** 从 deadline 值构建缓存 key(避免重复发送不变的倒计时) */
  private deadlineKey(dl: DeadlineInfo | null): string | null {
    return dl ? `${dl.deadline}:${dl.totalMs}` : null;
  }

  /**
   * 广播状态变更:每次 flush(引擎稳定点后合并的一批通知只触发一次)触发。
   * 逐条发送 event 消息,deadline 仅在变化时附加。
   * 首次推送 initialView 作为 baseline,后续发增量 event。
   */
  private broadcastNewState(): void {
    if (!this.state) return;
    const state = this.state;

    for (const [playerId, viewer] of this.playerSeatIndex) {
      if (!isValidViewer(viewer, state.players.length, /* strict */ true)) continue;
      this.sendViewToConn(playerId, viewer, state);
    }

    // 旁观者：viewer 来自 viewGrants（授权座次），无授权则为 -1（公开视图）
    for (const [spectatorId] of this.room.spectators) {
      const viewer = this.room.viewGrants.get(spectatorId) ?? -1;
      if (!isValidViewer(viewer, state.players.length)) continue;
      this.sendViewToConn(spectatorId, viewer, state);
    }

    this.lastBroadcastSeq = state.seq;
    // 广播完成后裁剪 atomHistory(超出活跃窗口的旧条目落盘 journal)。
    // viewBuffering 期间 dispatch 的 preceding 回滚会截断 atomHistory,与裁剪竞争;
    // 防御性判 state.viewBuffering(正常路径 onStateChange 在 buffering 时被吞,不会到这)。
    this.trimAtomHistory(state);
  }

  /** 裁剪 atomHistory:把 seq ≤ floor 的头部条目落盘 eventJournal 后从内存移除,
   *  并推进 trimmedFloorSeq(可回溯下限)。三条不变量:
   *  (a) floor = min(seq - EVENT_TRIM_WINDOW, replayBaselineSeq) ≤ replayBaselineSeq:
   *      buildReplayFile 只需要 seq > replayBaselineSeq 的存活条目,裁剪永不越过
   *      录像基线,终局录像组装不受影响;
   *  (b) EVENT_TRIM_WINDOW ≥ DIFF_RECONNECT_THRESHOLD:缺口在差量阈值内的客户端
   *      所需条目必然仍在窗口内,canServeDifferential 不会因裁剪误伤;
   *  (c) 选将未完成时 replayBaselineSeq = 0 → floor = 0 ≤ trimmedFloorSeq(初值 0)
   *      → 直接返回不裁剪,开局阶段事件全量保留。 */
  private trimAtomHistory(state: GameState): void {
    if (state.viewBuffering) return;
    const floor = Math.min(state.seq - EVENT_TRIM_WINDOW, this.replayBaselineSeq);
    if (floor <= this.trimmedFloorSeq) return;
    // atomHistory 按 seq 升序,头部扫描统计 seq ≤ floor 的条数
    let k = 0;
    while (k < state.atomHistory.length && state.atomHistory[k].seq <= floor) k++;
    if (k > 0) {
      const evicted = state.atomHistory.slice(0, k);
      appendEventJournal(this.room.id, this.eventEpoch, evicted);
      state.atomHistory.splice(0, k);
    }
    this.trimmedFloorSeq = floor;
  }

  /** 向单个连接发送 initialView 全量快照作为 baseline，并刷新其 deadline 缓存。
   *  baselineSent 标记的维护时机各调用方不同（广播路径发送后立即标记、
   *  重连路径在差量分支之外统一标记、整理手牌不标记），由调用方自理。 */
  private sendBaseline(connId: string, viewer: number, state: GameState): void {
    // 该 viewer 若还没有 cardMapSync 已发布基线,以这份 initialView 的时刻建基线,
    // 后续增量才会只发这份基线之后的 cardMap 变化(已有基线则不动)。
    ensureCardMapSyncBaseline(state, viewer);
    const view = buildView(state, viewer);
    this.sendToPlayer(connId, { type: 'initialView', state: view, lastSeq: state.seq });
    this.lastSentDeadline.set(connId, this.deadlineKey(this.effectiveDeadline(state, viewer)));
  }

  /** 向单个连接（玩家或旁观者）发送 baseline + 增量事件。 */
  private sendViewToConn(connId: string, viewer: number, state: GameState): void {
    if (!this.baselineSent.has(connId)) {
      this.sendBaseline(connId, viewer, state);
      this.baselineSent.add(connId);
    }
    this.sendEventEnvelopes(connId, viewer, state, eventsForViewer(state, viewer, this.lastBroadcastSeq));
  }

  /** 逐条发送 event 消息(统一带 epoch 局标识;deadline 仅末条且变化时附加)。
   *  常规广播与断线重连差量补发共用。 */
  private sendEventEnvelopes(
    connId: string,
    viewer: number,
    state: GameState,
    envelopes: GameEventEnvelope[],
  ): void {
    if (envelopes.length === 0) return;
    const dl = this.effectiveDeadline(state, viewer);
    const dlKey = this.deadlineKey(dl);
    const prevKey = this.lastSentDeadline.get(connId) ?? undefined;
    for (let i = 0; i < envelopes.length; i++) {
      const env = envelopes[i];
      const isLast = i === envelopes.length - 1;
      const attachDeadline = isLast && dlKey !== prevKey;
      this.sendToPlayer(connId, {
        type: 'event',
        seq: env.seq,
        epoch: this.eventEpoch,
        timestamp: env.timestamp,
        ...(env.view ? { view: env.view } : {}),
        ...(env.notify ? { notify: env.notify } : {}),
        ...(env.pending !== undefined ? { pending: env.pending } : {}),
        ...(attachDeadline ? { deadline: dl } : {}),
      });
    }
    this.lastSentDeadline.set(connId, dlKey);
  }

  /**
   * 向单个玩家发其座次的 initialView(重连/后加入用)。
   * 重连时发当前完整 state 作为 baseline。
   */
  private sendInitialViewToPlayer(playerId: string): void {
    if (!this.state) return;
    const viewer = this.playerSeatIndex.get(playerId);
    if (viewer === undefined || !isValidViewer(viewer, this.state.players.length, /* strict */ true))
      return;
    this.sendBaseline(playerId, viewer, this.state);
  }

  /** 玩家重连(reconnectPlayer)与旁观者接入(sendSpectatorInitialView)的共用
   *  视图恢复:canServeDifferential 且座次合格 → 差量补发 eventsForViewer;
   *  否则发全量 baseline;最后标记 baselineSent(后续广播走增量)。
   *  strictSeat=true(玩家):差量与 baseline 都要求座次严格有效;viewer 缺失
   *  (未入座)时不发送任何视图,仅标记 baselineSent(与既有 reconnectPlayer 行为一致)。
   *  strictSeat=false(旁观者):viewer=-1 公开视图既可差量也可全量。 */
  private resumeConnection(
    connId: string,
    viewer: number | undefined,
    lastSeq: number,
    strictSeat: boolean,
  ): void {
    const state = this.state;
    if (!state) return;
    if (viewer === undefined) {
      this.baselineSent.add(connId);
      return;
    }
    const seatOk = isValidViewer(viewer, state.players.length, /* strict */ true);
    const eligible = !strictSeat || seatOk;
    if (this.canServeDifferential(lastSeq) && eligible) {
      this.sendEventEnvelopes(connId, viewer, state, eventsForViewer(state, viewer, lastSeq));
    } else if (eligible) {
      this.sendBaseline(connId, viewer, state);
    }
    this.baselineSent.add(connId);
  }

  /** 旁观者连接 SSE：若游戏进行中则发送 initialView(或小差量补发)。 */
  sendSpectatorInitialView(spectatorId: string, lastSeq = 0): void {
    if (!this.state) return;
    const viewer = this.room.viewGrants.get(spectatorId) ?? -1;
    if (!isValidViewer(viewer, this.state.players.length)) return;
    this.resumeConnection(spectatorId, viewer, lastSeq, /* strictSeat */ false);
  }

  /** 连接簿记三元组(playerSeatIndex/baselineSent/lastSentDeadline)的 delete 组合
   *  收口:clearDebugPlayer、reconnectPlayer 旧 playerId 迁移(全清)与
   *  clearSpectatorBaseline(旁观者无座次映射,withSeat=false 只清后两项)三处共用。
   *  单点维护,防止散落的 delete 各自漏一两个字段(此类 bug 极难肉眼发现)。 */
  private clearConnBookkeeping(id: string, withSeat = true): void {
    if (withSeat) this.playerSeatIndex.delete(id);
    this.baselineSent.delete(id);
    this.lastSentDeadline.delete(id);
  }

  /** 清除旁观者 baseline，强制下次 broadcastNewState 重发 initialView。
   *  在授权变更（approve/revoke）时调用，确保旁观者获得新 viewer 的完整视图。 */
  clearSpectatorBaseline(spectatorId: string): void {
    this.clearConnBookkeeping(spectatorId, /* withSeat */ false);
  }

  handleDisconnect(playerId: string): void {
    if (this.debug) {
      this.clearDebugPlayer(playerId);
      // room.players 也由 clearDebugPlayer 内部删除
      return;
    }
    this.disconnectedAt.set(playerId, Date.now());
    if (this.graceTimer === null && this.allPlayersDisconnected()) {
      this.graceTimer = setTimeout(() => this.endDueToDisconnect(), RECONNECT_GRACE_MS);
    }
    // seatIndex = 游戏 view 的 player 下标(playerSeatIndex 语义),供前端定位离线座位
    const seatIndex = this.playerSeatIndex.get(playerId) ?? -1;
    // 掉线即托管:该座次交给服务端 AI,避免其余玩家逐个窗口等超时;
    // 玩家重连时在 reconnectPlayer 里移除接管。
    if (seatIndex >= 0) {
      this.botSeats.add(seatIndex);
      this.scheduleBotTick();
    }
    broadcastMessage(this.room, {
      type: 'player_disconnected',
      playerId,
      seatIndex,
      graceMs: RECONNECT_GRACE_MS,
    });
  }

  /** debug 模式:刷新重连复用座次时,由 app.ts 调用清理旧 playerId 的映射。
   *  与 handleDisconnect 的区别:room.players 已由 joinDebugRoom 删除,这里不重复删。 */
  evictDebugPlayer(playerId: string): void {
    this.clearDebugPlayer(playerId, /* deleteFromRoom */ false);
  }

  /** debug 模式清理 playerId 的所有映射。deleteFromRoom=false 用于刷新重连
   *  (room.players 已由调用方处理)。 */
  private clearDebugPlayer(playerId: string, deleteFromRoom = true): void {
    this.clearConnBookkeeping(playerId);
    if (deleteFromRoom) {
      this.room.players.delete(playerId);
    }
  }

/** 判断是否所有玩家都已断线。
 *  用 playerSeatIndex.size(座次总数)而非 room.players.size:因为 sse.ts 的 onAbort
 *  会先 room.players.delete(playerId) 再调 handleDisconnect,此时 room.players 已缩小,
 *  最后一人断线时 room.players.size=0 会误判为「无玩家」而非「全员断线」。 */
  private allPlayersDisconnected(): boolean {
    if (this.playerSeatIndex.size === 0) return false;
    return this.disconnectedAt.size >= this.playerSeatIndex.size;
  }

  private endDueToDisconnect(): void {
    this.graceTimer = null;
    const still = [...this.disconnectedAt.keys()];
    if (still.length === 0) return;
    const state = this.state;
    const names = still
      .map((id) => {
        const idx = this.playerSeatIndex.get(id);
        return idx !== undefined ? (state?.players[idx]?.name ?? id) : id;
      })
      .join('、');
    broadcastMessage(this.room, { type: 'error', message: `${names} 在重连宽限期内未恢复,游戏结束` });
    // 终局收尾复用 handleGameOver(置已结束+历史+gameOver);中断历史只在
    // 正常终局未记录过时补记(正常终局后全员掉线的宽限超时不重复记)。
    this.handleGameOver(undefined, '中断', /* skipHistoryIfHandled */ true);
    // 必须 destroy 以清理 idle timer，否则定时器会通过 onStateChange 自循环
    void this.destroy().catch((err) => {
      this.logger.err('destroy after disconnect failed', err);
    });
  }

  /** 差量重连判定:lastSeq 落在可回溯窗口内(未被裁剪、不超过当前 seq、
   *  缺口不超过 DIFF_RECONNECT_THRESHOLD)时可差量补发,否则回退全量快照。 */
  private canServeDifferential(lastSeq: number): boolean {
    return (
      lastSeq > 0 &&
      lastSeq > this.trimmedFloorSeq &&
      this.state !== null &&
      lastSeq <= this.state.seq &&
      this.state.seq - lastSeq <= DIFF_RECONNECT_THRESHOLD
    );
  }

  /** 玩家重连:恢复座位、注册 sink 并发送当前完整 state(或小差量补发)。
 *  multiplayer 模式:新 WS 连接的 playerId 与断线前不同(服务端 onOpen 自动生成),
 *  需通过 previousPlayerId 迁移座次映射(旧 playerId → 新 playerId)。
 *  debug 模式:不传 previousPlayerId,assignDebugSeat 已完成座次分配。
 *  lastSeq 来自 SSE Last-Event-ID(经 epoch 校验):窗口内差量补发 event,
 *  否则发 initialView 全量快照(视图恢复经 resumeConnection,与旁观者接入共用)。 */
  reconnectPlayer(
    playerId: string,
    sink: import('./connection').ConnectionSink,
    lastSeq = 0,
    previousPlayerId?: string,
  ): boolean {
    if (!this.state) return false;

    // multiplayer 模式:迁移 playerId 映射
    if (previousPlayerId && previousPlayerId !== playerId) {
      const seatIndex = this.playerSeatIndex.get(previousPlayerId);
      if (seatIndex === undefined) return false; // 旧 playerId 已不存在(可能已超时清理)
      // 连接簿记三元组随旧 playerId 一并清理,座次随后迁给新 playerId
      this.clearConnBookkeeping(previousPlayerId);
      this.playerSeatIndex.set(playerId, seatIndex);
      this.disconnectedAt.delete(previousPlayerId);
      this.room.players.delete(previousPlayerId);
    }

    this.clearGraceTimer();
    this.disconnectedAt.delete(playerId);
    // sink 注册的所有者:对局进行中的 SSE 重连由本方法统一注册
    // (sse.ts playerRole.registerSink 在该阶段让渡,避免双写);大厅阶段的
    // 连接注册仍归 registerSink。直连调用方(测试/REST)也由此获得 sink 绑定。
    this.room.players.set(playerId, sink);
    // 玩家回来:结束该座次的 AI 托管,后续窗口交回真人。
    const reconSeat = this.playerSeatIndex.get(playerId);
    if (reconSeat !== undefined) {
      this.botSeats.delete(reconSeat);
      this.consecutiveTimeouts.delete(reconSeat);
    }
    // 座次有效 + 差量窗口内 → 差量补发;否则全量 initialView(共用 resumeConnection)
    this.resumeConnection(playerId, this.playerSeatIndex.get(playerId), lastSeq, /* strictSeat */ true);
    // initialView/diff 已覆盖到当前 seq,不需要补推差量。
    // 同步水位标记,避免后续 broadcastNewState 重发已含在 initialView 中的事件。
    this.lastBroadcastSeq = Math.max(this.lastBroadcastSeq, this.state.seq);
    const reconSeatIndex = this.playerSeatIndex.get(playerId) ?? -1;
    broadcastMessage(this.room, { type: 'player_reconnected', playerId, seatIndex: reconSeatIndex });
    return true;
  }

  /** 超时统计:连续 AFK_TIMEOUT_THRESHOLD 次 → AI 托管(掉线托管与 botFill 同一通道)。
   *  只统计具体座次(广播型 target<0 忽略);已在托管中的座次不重复计数。 */
  private handlePendingTimeout(target: number): void {
    if (target < 0 || this.botSeats.has(target)) return;
    const next = (this.consecutiveTimeouts.get(target) ?? 0) + 1;
    this.consecutiveTimeouts.set(target, next);
    if (next < AFK_TIMEOUT_THRESHOLD) return;
    this.logger.info(`座位 ${target} 连续超时 ${next} 次,转 AI 托管`);
    this.botSeats.add(target);
    this.scheduleBotTick();
  }

  /** 无限超时房间的挂机扫描:timeoutSec=0 时引擎永不触发 onTimeout,
   *  在线挂机玩家会让整桌永久卡死。按 pending.startTime 判定无操作时长。 */
  private startAfkWatcher(): void {
    if (this.afkTimer !== null) return;
    this.afkTimer = setInterval(() => this.checkAfkSeats(), AFK_WATCH_INTERVAL_MS);
    (this.afkTimer as unknown as { unref?: () => void }).unref?.();
  }

  private checkAfkSeats(): void {
    const state = this.state;
    if (!state || this.destroyed) return;
    if ((state.config?.timeoutSec ?? 30) > 0) return; // 有限超时走连续超时统计
    const now = state.clock.now() - state.startedAt;
    for (const [seat, slot] of state.pendingSlots) {
      if (seat < 0 || this.botSeats.has(seat)) continue;
      if (now - slot.startTime < AFK_IDLE_TAKEOVER_MS) continue;
      this.logger.info(`座位 ${seat} 无操作超过 ${AFK_IDLE_TAKEOVER_MS / 1000}s,转 AI 托管`);
      this.botSeats.add(seat);
      this.scheduleBotTick();
    }
  }

  async destroy(): Promise<void> {
    if (this.destroyed) return;
    this.destroyed = true;
    this.clearGraceTimer();
    this.clearBotTimer();
    this.clearAfkWatcher();
    this.consecutiveTimeouts.clear();
    // 先断开 state 变更/致命回调:防止挂起的 execute resume 后触发已销毁 session 的广播/终止
    if (this.state) {
      this.state.onStateChange = undefined;
      this.state.onFatalError = undefined;
    }
    this.state = null;
    await deletePersistedRoom(this.room.id);
  }

  getLastActivityAt(): number {
    return this.lastActivityAt;
  }

  /** session 是否已销毁。闲置清理据此区分「活跃但 idle」与「已 destroy 的 zombie」:
   *  全员断线 grace 超时(endDueToDisconnect)会 destroy 但不从 gameSessions 移除,
   *  留给 cleanupIdleRooms 回收——此时必须无视 TTL 立即清理,避免泄漏。 */
  isDestroyed(): boolean {
    return this.destroyed;
  }

  /** playerId 的游戏座次下标(未入座返回 undefined)。 */
  getSeatOf(playerId: string): number | undefined {
    return this.playerSeatIndex.get(playerId);
  }

  getState(): GameState | null {
    return this.state;
  }

  private clearGraceTimer(): void {
    if (this.graceTimer !== null) {
      clearTimeout(this.graceTimer);
      this.graceTimer = null;
    }
  }

  /** 持久化快照(异步 debounce 落盘)。
   *
   *  快照只允许落在稳定点(无 active run):执行链中途的 state(某个结算做了一半、
   *  父链 await 之间)按 actionLog 重放永远到不了,落盘后重启的快照校验必然报分歧。
   *  故捕获时先判 isIdle:非稳定点只置脏标记,合并等 whenIdle 后补落盘一次
   *  (届时以最新 state 为准)。saveRoom(..., immediate=true) 直写路径不受此门控。 */
  private persistAsync(): void {
    if (!this.state) return;
    // 无在线玩家的房间(如启动恢复的僵尸房间)不持久化:
    // pending slot 定时器触发的自动操作会反复重写文件(每次更新 mtime),
    // 导致 restorePersistedRooms 的过期检查永远失效,房间删不掉。
    if (this.room.players.size === 0) return;
    const state = this.state;
    if (!isIdle(state)) {
      this.persistDirty = true;
      // 单槽合并:只有在途的 whenIdle 补写没有再排一次,归零后由它统一补一次
      this.persistOnIdle ??= whenIdle(state).then(() => {
        this.persistOnIdle = null;
        if (this.persistDirty) this.persistAsync();
      });
      return;
    }
    this.persistDirty = false;
    void saveRoom(
      this.room.id,
      {
        roomName: this.roomName,
        maxPlayers: this.maxPlayers,
        hostId: this.room.hostId,
        debug: this.debug,
        seats: this.room.seats,
        botSeats: [...this.botSeats],
      },
      state,
      this.actionLog,
    ).catch((err) => {
      this.logger.err('saveRoom failed', err);
    });
  }

  /** 内部重放日志:含 seed、手牌顺序及未公开的前置动作,不得直接返回 HTTP。 */
  getGameLog(): ActionLogEntry[] | null {
    if (!this.state) return null;
    return this.actionLog;
  }

  /** 公开战报只保留时间、操作者和操作摘要,不投影任何原始参数或 preceding。
   *  对所有玩家/旁观者相同;不能拿它重放,完整重放仍使用 getGameLog。 */
  getPublicGameLog(): GameView['log'] | null {
    if (!this.state) return null;
    const entries: GameView['log'] = [];
    for (const entry of this.actionLog) {
      const { skillId, actionType, ownerId } = entry.message;
      if (actionType === '设置手牌顺序') continue;
      const text = actionType === 'start' ? '开始游戏'
        : actionType === 'end' ? '结束回合'
          : actionType === '选将' ? '完成选将'
            : actionType === 'skip' ? '放弃回应'
              : actionType === 'respond' ? '提交回应'
                : actionType === 'use' ? `使用 ${skillId}`
                  : '提交操作';
      entries.push({ time: entry.timestamp, player: ownerId, text });
    }
    return entries;
  }

  private sendToPlayer(playerId: string, message: ServerMessage): void {
    const sink = this.room.players.get(playerId) ?? this.room.spectators.get(playerId);
    if (!sink) return;
    sendSafe(sink, message, `sendToPlayer failed for ${playerId}`);
  }
}

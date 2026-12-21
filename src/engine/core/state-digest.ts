// core/state-digest.ts — 重放校验用的状态摘要:规范化投影 + 稳定哈希 + 首个差异路径。
//
// 用途:持久化快照保存了「快照时刻的 state 副本 + actionLog 副本」;重启恢复时按
// actionLog 重放得到 fresh state。本模块把两者各自投影成与执行环境无关的规范化数据
// 并比对,第一处不一致以可定位的路径报出(如 `players[2].hand[0]`、`pending[0].deadline`、
// `actionLog[3].timestamp`)。
//
// 覆盖率原则:**默认包含 GameState 除显式排除项以外的全部字段**(新增字段自动纳入),
// 不按白名单手抄字段(漏抄 = 静默放过真实分歧)。排除项逐项在 projectState 注释里写明理由。
// 规范化过程中遇到函数/Map/Set 直接抛错,不得静默丢弃或折叠成 {}。
import type { ActionLogEntry, Atom, GameState } from '../types';

/** PendingSlot 的纯数据投影(可 JSON 序列化):持久化 wrapper 的 pending 字段与摘要的
 *  pending 部分共用。slot 实体含 resolve/pause/定时器闭包,无法序列化,故以投影代替。 */
export interface PendingSlotProjection {
  /** 被问询座次(pendingSlots 的 key;广播型为负数)。 */
  target: number;
  atom: Atom;
  isBlocking: boolean;
  resolvedTimeoutMs: number | undefined;
  /** 相对 startedAt 的毫秒(与 slot.startTime/deadline 同参照系)。 */
  startTime: number;
  deadline: number;
  /** 广播型 slot 中已放弃回应的座次(升序);非广播型无此字段。 */
  skippedPlayers?: number[];
}

/** 当前 pending slots 的纯数据投影(pendingSlots Map 的插入序)。
 *
 *  整条投影按 JSON 视图取值(JSON.parse(JSON.stringify(...))):投影同时用于持久化
 *  wrapper 与重放摘要比对,两侧必须同构——其中是「可持久化数据」。atom 的 prompt
 *  可能带函数(如 cardFilter.filter),函数不属于快照数据:JSON 序列化会丢弃它,
 *  这里提前丢弃,使内存侧与落盘侧(JSON 往返后)得到同一形状。 */
export function projectPendingSlots(state: GameState): PendingSlotProjection[] {
  const out: PendingSlotProjection[] = [];
  for (const [target, slot] of state.pendingSlots) {
    out.push(
      jsonView({
        target,
        atom: slot.atom,
        isBlocking: slot.isBlocking,
        resolvedTimeoutMs: slot.resolvedTimeoutMs,
        startTime: slot.startTime,
        deadline: slot.deadline,
        ...(slot.skippedPlayers
          ? { skippedPlayers: [...slot.skippedPlayers].sort((a, b) => a - b) }
          : {}),
      }),
    );
  }
  return out;
}

function jsonView<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/** 与执行环境无关的游戏状态投影。
 *
 *  排除项(逐项理由):
 *   · startedAt / clock —— 时间源与挂钟基准(执行环境);相对时间语义已体现在已纳入的
 *     字段里(日志时间戳另行比对,slot 的 startTime/deadline 在 pending 投影里)。
 *   · assertInvariants —— 调试开关;恢复路径在重放结束后固定置 true,与原局取值无关。
 *   · onStateChange / onPendingTimeout / onError / onFatalError —— 运行时回调(session 挂载),非状态。
 *   · atomHistory —— 不持久化(sanitizeState 清空),恢复后由 fresh state 重建。
 *   · atomStack —— 不持久化(sanitizeState 清空),快照侧无此数据;挂在栈上的 atom
 *     由 settlementStack 与 pending 投影(atom 字段)覆盖。
 *   · pendingSlots —— 实体含函数闭包,以 pending 投影(slot 计时/身份)代替。
 *   · actionLog —— 另行比对(message + timestamp 序列,见 canonicalActionLog),
 *     不混入状态哈希。
 *  其余字段全部原样纳入;settlementStack 去掉执行器回调 _executor(函数引用,sanitizeState
 *  同样剥离)。 */
/** projectState 的排除项(键名,理由见上方逐项清单)。 */
const EXCLUDED_STATE_KEYS = new Set([
  'startedAt',
  'clock',
  'assertInvariants',
  'replaying',
  'onStateChange',
  'onPendingTimeout',
  'onError',
  'onFatalError',
  'atomHistory',
  'atomStack',
  'pendingSlots',
  'actionLog',
  'settlementStack',
  // 字段已删除;旧持久化快照仍带该键(恒为 {}),不比对以免重放校验误报
  'cardWrappers',
]);

export function projectState(
  state: GameState,
  pending: PendingSlotProjection[],
): Record<string, unknown> {
  const rest: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(state)) {
    if (EXCLUDED_STATE_KEYS.has(key)) continue;
    rest[key] = value;
  }
  return {
    ...rest,
    settlementStack: state.settlementStack.map((frame) => {
      const { _executor, ...frameRest } = frame as unknown as Record<string, unknown>;
      return frameRest;
    }),
    pending,
  };
}

/** 规范化:对象键升序、丢弃 undefined 值(与 JSON 语义一致——快照经 JSON 往返后同样
 *  没有 undefined 键),数组保序;遇到函数/symbol/bigint/Map/Set 抛错(后者 JSON 会折叠
 *  成 {} 或丢弃,静默放过真实分歧)。 */
function canonical(value: unknown, path: string): unknown {
  if (value === null) return null;
  const type = typeof value;
  if (type === 'undefined') return undefined;
  if (type !== 'object') {
    if (type === 'function' || type === 'symbol' || type === 'bigint') {
      throw new Error(`state-digest: ${path || '(root)'} 含不可摘要的 ${type} 值`);
    }
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item, i) => canonical(item, `${path}[${i}]`));
  }
  if (value instanceof Map || value instanceof Set) {
    throw new Error(`state-digest: ${path || '(root)'} 含不可摘要的 ${value.constructor.name}`);
  }
  const source = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(source).sort()) {
    const v = canonical(source[key], path ? `${path}.${key}` : key);
    if (v !== undefined) out[key] = v;
  }
  return out;
}

/** cyrb53:纯 TS 的 53 位字符串哈希(引擎会被浏览器端打包,不能用 node:crypto)。 */
function hashText(text: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16);
}

function canonicalState(state: GameState, pending: PendingSlotProjection[]): unknown {
  return canonical(projectState(state, pending), '');
}

/** 状态摘要哈希(键序无关、与执行环境无关)。 */
export function digestState(
  state: GameState,
  pending: PendingSlotProjection[] = projectPendingSlots(state),
): string {
  return hashText(JSON.stringify(canonicalState(state, pending)));
}

/** actionLog 的可比对部分:跳过下标 0(开局 start 由 bootstrap 重新生成,时间戳不保证一致),
 *  其余每条只取 message + timestamp(重放会重新生成 entry,id 随下标、baseSeq 由 message 派生)。 */
/** 按时间戳稳定排序后比对(同时间戳保持原序):旧版本日志把「设置手牌顺序」插在倒数第二位,
 *  数组序与时间线不一致,而 restore 重放出的新日志是时间序。比对的是时间线,不是数组序。 */
function canonicalActionLog(log: ActionLogEntry[]): unknown {
  return canonical(
    log
      .slice(1)
      .map((entry) => ({ message: entry.message, timestamp: entry.timestamp }))
      .sort((a, b) => a.timestamp - b.timestamp),
    '',
  );
}

export function digestActionLog(log: ActionLogEntry[]): string {
  return hashText(JSON.stringify(canonicalActionLog(log)));
}

/** 两个规范化投影的首个差异路径(键升序/数组下标序);一致返回 null。 */
export function firstStateDiff(a: unknown, b: unknown, path = ''): string | null {
  if (a === b) return null;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b)) return path;
    if (a.length !== b.length) return path ? `${path}.length` : 'length';
    for (let i = 0; i < a.length; i++) {
      const d = firstStateDiff(a[i], b[i], `${path}[${i}]`);
      if (d !== null) return d;
    }
    return null;
  }
  const aObj = a !== null && typeof a === 'object';
  const bObj = b !== null && typeof b === 'object';
  if (!aObj || !bObj) return path;
  const aRec = a as Record<string, unknown>;
  const bRec = b as Record<string, unknown>;
  const keys = [...new Set([...Object.keys(aRec), ...Object.keys(bRec)])].sort();
  for (const key of keys) {
    const childPath = path ? `${path}.${key}` : key;
    if (!(key in aRec) || !(key in bRec)) return childPath;
    const d = firstStateDiff(aRec[key], bRec[key], childPath);
    if (d !== null) return d;
  }
  return null;
}

/** 两份 actionLog 的首个差异路径(下标按原始 actionLog 下标报出,便于对照落盘文件);
 *  一致返回 null。 */
export function firstActionLogDiff(a: ActionLogEntry[], b: ActionLogEntry[]): string | null {
  const d = firstStateDiff(canonicalActionLog(a), canonicalActionLog(b), '');
  if (d === null) return null;
  const indexed = withOriginalLogIndex(d);
  return indexed.startsWith('[') ? `actionLog${indexed}` : `actionLog.${indexed}`;
}

/** canonicalActionLog 跳过下标 0,路径里的数组下标是 slice(1) 后的位置:换回原始下标。 */
function withOriginalLogIndex(path: string): string {
  return path.replace(/^\[(\d+)\]/, (_m, n: string) => `[${Number(n) + 1}]`);
}

/** 快照(快照时刻的 state 副本 + 持久化的 pending 投影 + actionLog 副本)与重放得到的
 *  fresh state 的首个差异;一致返回 null。pending 投影来自快照(pendingSlots 实体不被
 *  持久化),因此快照侧必须传入快照时刻的投影。 */
export function diffRestoredState(
  snapshot: {
    state: GameState;
    pending: PendingSlotProjection[];
    actionLog: ActionLogEntry[];
  },
  fresh: GameState,
): string | null {
  const d = firstStateDiff(
    canonicalState(snapshot.state, snapshot.pending),
    canonicalState(fresh, projectPendingSlots(fresh)),
  );
  if (d !== null) return d;
  return firstActionLogDiff(snapshot.actionLog, fresh.actionLog);
}

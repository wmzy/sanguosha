// src/engine/view/consistency.ts
// 增量视图 vs 权威全量视图的一致性对比器(toViewEvents/applyView 契约的验证器)。
//
// 运行时使用方:
//   - 测试 harness:每次 processAllEvents 后自动对比(默认开启);
//   - 调试会话(session):维护每个 viewer 的影子视图,在每个状态变更后对比并记录漂移。
// 对比口径必须与客户端 reducer 的实际更新字段一致,否则会产出误报:
//   - log 由 actionLog / toViewLog 两条来源生成,不参与对比;
//   - deadline/deadlineTotalMs 读取实时时钟,不参与对比;
//   - turn.vars 是已知架构差异(buildView 投影内部用量键,applyView 只同步 turnUsage);
//   - pending 的 prompt 只对 target viewer 比,observer 的标题文案是展示装饰。
import type { ActionPrompt, GameState, GameView } from '../types';
import { buildView } from './buildView';

/** 规范化 prompt 用于对比:只留 type/title/min/max,丢弃 filter 函数(不可比) */
function normalizePrompt(prompt: ActionPrompt | undefined): unknown {
  if (!prompt) return null;
  const base: Record<string, unknown> = { type: prompt.type };
  if ('title' in prompt && prompt.title) base.title = prompt.title;
  // cardFilter:只比可序列化的约束(min/max/candidates),filter/comboFilter 是函数不可比。
  // (candidatesByCard/maxByCard 声明在 TargetFilter 上,卡面 CardFilter 没有。)
  if ('cardFilter' in prompt && prompt.cardFilter) {
    base.cardFilter = {
      min: prompt.cardFilter.min,
      max: prompt.cardFilter.max,
      ...(prompt.cardFilter.candidates ? { candidates: [...prompt.cardFilter.candidates] } : {}),
    };
  }
  // targetFilter: 只 SelectTargetPrompt / UseCardAndTargetPrompt 有 TargetFilter(含 min/max);
  // DistributePrompt.targetFilter 是函数不可比。按 type 收窄。可序列化的候选约束
  // (candidates/required/candidatesByCard/maxByCard/slots)是「可操作」信息,必须参与对比。
  if (
    (prompt.type === 'selectTarget' || prompt.type === 'useCardAndTarget') &&
    prompt.targetFilter
  ) {
    const { min, max, candidates, required, candidatesByCard, maxByCard, slots } =
      prompt.targetFilter;
    base.targetFilter = {
      min,
      max,
      ...(candidates ? { candidates: [...candidates] } : {}),
      ...(required ? { required: [...required] } : {}),
      ...(candidatesByCard ? { candidatesByCard: { ...candidatesByCard } } : {}),
      ...(maxByCard ? { maxByCard: { ...maxByCard } } : {}),
      ...(slots
        ? {
            slots: slots.map((slot) => ({
              label: slot.label,
              candidates: slot.candidates ? [...slot.candidates] : undefined,
            })),
          }
        : {}),
    };
  }
  // choosePlayer/chooseCharacter:候选列表是权威可操作数据(跨进程传递),必须参与对比。
  if (prompt.type === 'choosePlayer' && prompt.candidates) {
    base.candidates = [...prompt.candidates];
  }
  if (prompt.type === 'chooseCharacter') {
    base.candidates = prompt.candidates.map((entry) => entry.name);
  }
  return base;
}

/** 规范化 pending 用于对比:type/target/atomType 总比;prompt 仅对 target viewer
 *  (可操作)比 —— observer(非 target)的 prompt 是展示装饰,buildView(初始/重连)
 *  与 applyView(事件流)的 observer prompt 标题可能不同(如"等待回应" vs "等待出闪"),
 *  属预期差异,不纳入对比。丢弃 deadline/totalMs(Date.now() 近似值)。 */
function normalizePending(pending: GameView['pending'], viewer: number): unknown {
  if (!pending) return null;
  const isOwner = pending.target === viewer || (pending.target < 0 && viewer >= 0);
  return {
    type: pending.type,
    target: pending.target,
    atomType: pending.atom?.type,
    ...(isOwner
      ? {
          prompt: normalizePrompt(pending.prompt),
          mandatory: pending.mandatory === true,
          responseMode: pending.responseMode ?? null,
        }
      : {}),
  };
}

/** 默认比较所有视图字段;只排除来源不同的日志、实时截止时间和规范化后的 pending。 */
export function normalizeViewForCompare(view: GameView): unknown {
  const {
    log: _log,
    deadline: _deadline,
    deadlineTotalMs: _deadlineTotalMs,
    pending,
    turn,
    ...comparable
  } = view;
  return {
    ...comparable,
    // turn.vars 是已知架构差异(与 replay/replay-consistency 同约定):
    // buildView 直接投影 state.turn(含引擎内部用量键/__view 镜像),applyView 只同步
    // turnUsage,不同步 turn.vars。公开用量由 turnUsage 字段单独对比。
    turn: { round: turn.round, phase: turn.phase },
    pending: normalizePending(pending, view.viewer),
  };
}

/** 深度比较两个值,函数视为相等(不可比)。返回差异路径列表(空=一致)。 */
export function deepDiff(expected: unknown, actual: unknown, path = ''): string[] {
  // 函数不可比 —— 跳过(标记相等)
  if (typeof expected === 'function' || typeof actual === 'function') return [];
  // 严格相等(含 undefined/null/number/string/boolean)
  if (Object.is(expected, actual)) return [];
  // 类型不同
  const eType = expected === null ? 'null' : typeof expected;
  const aType = actual === null ? 'null' : typeof actual;
  if (eType !== aType)
    return [
      `${path || '<root>'}: 类型期望 ${eType},实际 ${aType} (期望 ${JSON.stringify(expected)},实际 ${JSON.stringify(actual)})`,
    ];
  // 数组
  if (Array.isArray(expected)) {
    if (!Array.isArray(actual)) return [`${path || '<root>'}: 期望数组,实际非数组`];
    const diffs: string[] = [];
    const maxLen = Math.max(expected.length, actual.length);
    for (let i = 0; i < maxLen; i++) {
      diffs.push(...deepDiff(expected[i], actual[i], `${path}[${i}]`));
    }
    return diffs;
  }
  // 对象
  if (eType === 'object') {
    const diffs: string[] = [];
    const keys = new Set([
      ...Object.keys(expected as object),
      ...Object.keys(actual as object),
    ]);
    for (const key of keys) {
      const e = (expected as Record<string, unknown>)[key];
      const a = (actual as Record<string, unknown>)[key];
      diffs.push(...deepDiff(e, a, path ? `${path}.${key}` : key));
    }
    return diffs;
  }
  // 原始值不等
  return [`${path || '<root>'}: 期望 ${JSON.stringify(expected)},实际 ${JSON.stringify(actual)}`];
}

/**
 * 对比单个 viewer 的增量视图与 buildView(state, viewer)(权威全量)。
 * 不一致时抛出含所有差异的详细错误。
 * 这是 toViewEvents/applyView 契约的自动验证器:增量视图必须收敛于全量视图。
 */
export function assertViewConsistency(view: GameView, state: GameState, viewer: number): void {
  const baseline = buildView(state, viewer);
  const expected = normalizeViewForCompare(baseline);
  const actual = normalizeViewForCompare(view);
  const diffs = deepDiff(expected, actual);
  if (diffs.length === 0) return;
  const header = `视图不一致 [viewer=${viewer}]:(buildView 权威 vs processedView 增量)
  这通常意味着某 atom 的 toViewEvents/applyView 与 apply 不对称。
  diff 基准 = buildView(state, ${viewer}),被比 = processedView`;
  const body = diffs.map((d, i) => `  ${i + 1}. ${d}`).join('\n');
  throw new Error(`${header}\n${body}`);
}

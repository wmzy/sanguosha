// core/registration-scope.ts — 技能实例的注册作用域与卸载清单(叶子模块:只依赖 types)。
//
// 注册类 API(core/skill.ts 的 action / hook / 判定改判 / 替代回应声明,rules/provider-registry.ts
// 的各 provider 注册)在「技能 onInit 作用域」内被调用时,把返回的 unloader 自动记入该实例的
// 卸载清单。放在独立的叶子模块,是因为 provider-registry 不能 import core/skill
// (core/skill → rules/trick-quota → rules/provider-registry 会形成静态循环 import)。
import type { GameState } from '../types';

interface RegistrationScope {
  state: GameState;
  skillId: string;
  ownerId: number;
}

/** 当前正在跑 onInit 的技能实例。模块级单例:instantiateSkill 串行执行,onInit 是同步调用。 */
let currentScope: RegistrationScope | null = null;

/** state → (实例 key → 卸载清单)。WeakMap 随 state 自动 GC。 */
const unloadLists = new WeakMap<GameState, Map<string, Array<() => void>>>();

function listKey(skillId: string, ownerId: number): string {
  return `${skillId}:${ownerId}`;
}

function pushUnload(state: GameState, skillId: string, ownerId: number, unload: () => void): void {
  let lists = unloadLists.get(state);
  if (!lists) {
    lists = new Map();
    unloadLists.set(state, lists);
  }
  const key = listKey(skillId, ownerId);
  const list = lists.get(key);
  if (list) list.push(unload);
  else lists.set(key, [unload]);
}

/**
 * 在 (skillId, ownerId) 实例的注册作用域内同步执行 init。
 *
 * 作用域内每个返回 unloader 的注册 API(registerAction / registerBeforeHook / registerAfterHook /
 * registerJudgeModifier / declareAlternativeResponse / provider 注册表)自动把 unloader 记入
 * 该实例的卸载清单——包括为其它座次(ownerId)注册的条目,那类条目是
 * unregisterActionsForInstance 前缀扫描够不着的。故 onInit 无需(也不应)再返回
 * 「调用各注册 API 取消函数」的 unloader。保存/恢复支持嵌套(onInit 内再触发的实例化)。
 */
export function runInRegistrationScope<T>(
  state: GameState,
  skillId: string,
  ownerId: number,
  init: () => T,
): T {
  const prev = currentScope;
  currentScope = { state, skillId, ownerId };
  try {
    return init();
  } finally {
    currentScope = prev;
  }
}

/**
 * 注册类 API 统一出口:把刚返回的 unloader 记入当前 onInit 作用域实例的卸载清单。
 * 无作用域时是空操作——运行期注册(如 hook 体内 registerAction)由
 * unregisterActionsForInstance 的前缀扫描兜底。
 */
export function trackRegistration(state: GameState, unload: () => void): void {
  const scope = currentScope;
  if (scope?.state !== state) return;
  pushUnload(state, scope.skillId, scope.ownerId, unload);
}

/** 追加实例的「非注册类清理」函数(onInit 的返回值:取消订阅、清定时器等)。 */
export function addRegistrationUnload(
  state: GameState,
  skillId: string,
  ownerId: number,
  unload: () => void,
): void {
  pushUnload(state, skillId, ownerId, unload);
}

/** 执行并清空实例的卸载清单(逆序:后注册的先注销;全部注销闭包幂等,重复调用安全)。 */
export function runRegistrationUnloads(state: GameState, skillId: string, ownerId: number): void {
  const lists = unloadLists.get(state);
  const key = listKey(skillId, ownerId);
  const list = lists?.get(key);
  if (!lists || !list) return;
  // 先摘除再执行:清理函数内部再触发同实例 unload 时不会重入同一清单。
  lists.delete(key);
  for (let i = list.length - 1; i >= 0; i--) list[i]();
}

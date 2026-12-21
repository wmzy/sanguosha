// 非锁定技失效扩展点——查询型提供者模式(与 slash-quota/hand-limit 同构)。
//
// "非锁定技失效"类效果(义绝/界铁骑/界完杀):令目标的非锁定技 hook 不触发。
// 引擎核心 index.applyAtom 在跑 before/after hooks 时,对每个 hook
// 查询 isHookSuppressed:若任一 provider 返回 true 则跳过该 hook。
//
// 优势:
//   - 引擎核心不硬编码技能名/标签白名单(SUPPRESSION_TAGS 已移除)。
//   - 各技能自行注册 predicate,predicate 内部读自己的 tag/vars 判定。
//   - 多技能天然叠加(义绝+界铁骑同时命中一个目标,各自 predicate 返回 true)。
//
// "锁定技"判定:由 Skill.isLocked 字段(skill 模块自行声明)决定。
// 引擎通过 skillModuleResolver 获取 skill 的 isLocked,不解析描述字符串。
//
// 注册表为 state-bound(WeakMap 外挂在 GameState 上),随 state 自动隔离与 GC,
// 无模块级全局状态泄漏(与 skill.ts / slash-quota.ts 的 registries 同构)。
//
// 与 slash-quota 的区别:suppression provider 不按 ownerId 桶化。
//   压制关系是"owner(界马超) → target(其他玩家)"——provider 注册者是发动压制的
//   技能 owner,但被查的是 target。若按 target 桶化,provider 必须注册到每个可能的
//   target,实例化时无人知道将来会被谁压制。故采用单一全局 provider 集合,
//   每次 isHookSuppressed 遍历所有 provider,由 provider 自行在 predicate 内
//   判定是否命中。数量极少(全局几个技能),遍历成本可忽略。

import type { GameState } from '../types';
import { createProviderRegistry } from '../rules/provider-registry';
import { isSkillLocked } from './skill';
import { DEFAULT_SKILLS } from '../rules/system-skills';

/** 出牌机制类通用技能(回合管理 / 使用牌 / 打出牌 / 装备通用 / 铁索连环):不是武将技,
 *  「非锁定技失效」对它们永不生效——否则被压制的回合角色连阶段推进钩子都被跳过,回合无法结束。 */
const UNSUPPRESSABLE_SKILLS: ReadonlySet<string> = new Set(DEFAULT_SKILLS);

/**
 * 非锁定技失效判定器:返回 true 表示该 owner 的此技能 hook 应被跳过。
 *  ownerId 为 hook 归属者(被压制的玩家),skillId 为 hook 来源技能 loader key。
 *  注册时传入的 ownerId 是发动压制的技能 owner(如界马超),仅用于生命周期管理。
 */
export type SuppressionProvider = (state: GameState, ownerId: number, skillId: string) => boolean;

// ─── state-bound 注册表(WeakMap 外挂,样板见 rules/provider-registry.ts) ───
// provider 注册到全局桶(ownerId=undefined,不按 owner 分桶,原因见文件头注释)。

const suppressionRegistry = createProviderRegistry<SuppressionProvider>();

/**
 * 注册一个非锁定技失效判定器(技能 onInit 时调用,与 registerSlashBlocker 同构)。
 * 返回取消注册函数;在技能 onInit 的注册作用域内调用时自动记入该实例的卸载清单。
 * provider 加入全局集合(不按 owner 桶化,原因见文件头注释),生命周期由技能实例卸载管理。
 */
export function registerSuppressionProvider(
  state: GameState,
  provider: SuppressionProvider,
): () => void {
  return suppressionRegistry.register(state, undefined, provider);
}

/**
 * 判定某 owner 的某技能 hook 是否被压制。
 *   - 系统级(ownerId===TARGET_SYSTEM)永不压制。
 *   - 锁定技/防具/武器(Skill.isLocked=true)永不压制——规则:锁定技不受"非锁定技失效"影响。
 *   - 其余情况查 provider 集合,任一返回 true 即压制。
 * 无法解析技能模块时保守不压制(避免误吞未知技能)。
 */
export function isHookSuppressed(state: GameState, ownerId: number, skillId: string): boolean {
  if (ownerId < 0) return false; // TARGET_SYSTEM / TARGET_BROADCAST
  if (UNSUPPRESSABLE_SKILLS.has(skillId)) return false;
  // 锁定技/防具/武器(isLocked=true)永不压制——从实例化时写入的元数据查。
  if (isSkillLocked(state, skillId)) return false;
  return suppressionRegistry.someAll(state, (fn) => fn(state, ownerId, skillId));
}

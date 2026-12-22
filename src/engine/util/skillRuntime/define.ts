// src/engine/util/skillRuntime/define.ts — 技能声明/action 注册的公共样板。
// 收敛 skills/ 下逐字复制的:
//   createSkillFactory: `createSkill(id, ownerId) { return { id, ownerId, name, description } }` 四件套;
//   registerSkillAction: `registerAction(state, skill.id, ownerId, actionType, …)` 的 skill 绑定样板。
// 业务判据、execute 逻辑与错误文案仍留在技能文件内;这里只消除无业务语义的重复注册代码。
// 命名:函数/类型英文;业务字面量保持在调用方。
import type { GameState, Json, ParamSchema, Skill } from '../../types';
import { registerAction } from '../../core/skill';

/** 技能元数据(createSkillFactory 的输入)。 */
export interface SkillDefinitionOptions {
  /** Skill.name(玩家可见技能名,可与技能 id 不同,如 界势斩 → '势斩')。 */
  name: string;
  description: string;
  /** 锁定技/装备技标记(缺省不写字段,与手写对象形状一致)。 */
  isLocked?: boolean;
}

/**
 * 技能模块 `createSkill` 样板工厂:
 *   ```ts
 *   export const createSkill = createSkillFactory({
 *     name: '国色',
 *     description: '你可以将一张方块牌当【乐不思蜀】使用',
 *   });
 *   ```
 * 返回函数仍满足 `SkillModule['createSkill']` 签名 `(id, ownerId) => Skill`。
 */
export function createSkillFactory(
  opts: SkillDefinitionOptions,
): (id: string, ownerId: number) => Skill {
  return (id, ownerId) => ({
    id,
    ownerId,
    name: opts.name,
    description: opts.description,
    ...(opts.isLocked === true ? { isLocked: true } : {}),
  });
}

/**
 * 注册绑定到当前技能实例的 action:`skill.id` / `skill.ownerId` 自动取自 `skill`,
 * 其余参数与返回值语义与 `core/skill.ts` 的 `registerAction` 完全一致
 * (validate / execute / rollback / paramsSchema 原样透传,注销闭包由注册作用域自动记账)。
 *
 * 用法:
 * ```ts
 * registerSkillAction(state, skill, 'use', validate, execute);
 * ```
 */
export function registerSkillAction(
  state: GameState,
  skill: Pick<Skill, 'id' | 'ownerId'>,
  actionType: string,
  validate: (state: GameState, params: Record<string, Json>) => string | null,
  execute: (state: GameState, params: Record<string, Json>) => Promise<void>,
  rollback?: (state: GameState, params: Record<string, Json>) => void | Promise<void>,
  paramsSchema?: ParamSchema<unknown>,
): () => void {
  return registerAction(
    state,
    skill.id,
    skill.ownerId,
    actionType,
    validate,
    execute,
    rollback,
    paramsSchema,
  );
}

// rules/system-skills.ts — 出牌机制类「通用技能」清单(每个座次都会实例化,不是武将技)。
//
// 用途:
//   - atoms/选将.ts 发牌后将它们并入每个座位的 skills;
//   - 断肠(失去所有技能)保留它们;
//   - core/skill-suppression.ts:「非锁定技失效」只压制武将技,不压制这些机制技能——
//     否则被压制的回合角色连 回合管理 的阶段推进钩子都会被跳过,回合永远结束不了
//     (多种子契约测试实测:被 界铁骑 命中的座次连续 31 次结束回合无效)。
// 放在 rules 层(叶子模块):atoms / core / skills / client 都要读,不能留在 atoms 里(core 不得 import atoms)。
export const DEFAULT_SKILLS: readonly string[] = [
  '回合管理',
  '装备通用',
  // 卡牌使用/打出统一入口（配合 CardEffect 注册表路由）。
  // 绝大多数基本牌/锦囊牌的 use 与 respond action 由这两个技能按卡名注册。
  '使用牌',
  '打出牌',
  // 铁索连环的部分逻辑无法纳入 CardEffect 注册表，仍以独立 skill 文件存在，
  // 必须实例化才能注册其 action（仅注册非 use 逻辑，use 仍由使用牌路由）:
  //   重铸(recast)替代出牌 action（实质效果复用通用 recastCard helper）
  // 连环传导（属性伤害联动）已迁至 face-down.ts，由 bootstrap/registerSkillsFromState
  //   作为伤害结算基础设施注册，不再依赖本技能实例。
  // 借刀杀人的 respond 已并入 CardEffect.respond（同火攻/顺手牵羊），无需独立 skill。
  '铁索连环',
];

// modes/bootstrap.ts — 对局组合根:规则包装载 + bootstrap/registerSkillsFromState/checkGameOver。
// 自 core/create.ts 拆出(逐字搬移,逻辑零改动):这些函数需要装配 skills/lifecycle、
// skills/开局 与 rules/registry,属于组合根(modes/);core 不再反向 import skills/*。
// bootstrap 在函数体内调用 ../core/dispatch;dispatch 不反向依赖本模块,无循环依赖。
import type { GameState } from '../types';
// 实例生命周期(含注册作用域)在 skills/lifecycle.ts（可直接访问 skillLoaders/cardEffectMap）
import { runSkillInit, unloadSkillInstance } from '../skills/lifecycle';
import { SYSTEM_OWNER } from '../core/notify';
import { dispatch } from '../core/dispatch';
import { resolveGameMode } from '../core/create';
import type { GameConfig } from '../core/create';

// CardEffect 注册触发点(显式):本模块是引擎组合根,任何走 bootstrap/registerSkillsFromState
// 的路径(服务端 session、测试 harness、restore)都在此完成 CardEffect 注册。
// 其余触发点:tests/setup.ts(测试)、src/gameview/gameViewHelpers.ts(浏览器)、
// skills/lifecycle.ts → ./cards(技能模块加载 / ai-mcp)。
import '../skills/cards';

// 规则包(游戏模式)动态加载:不静态依赖任何具体模式规则(ADR 0029)。
import { loadRuleset } from '../rules/registry';
import type { RulesetModule } from '../rules/types';

/** 装载 state 当前模式规则包并(默认)跑 onInit:resolveGameMode + loadRuleset +
 *  onInit 三连原在 checkGameOver/bootstrap/registerSkillsFromState 重复 → 收敛单点。
 *  - onInit 注册引擎级全局 hooks(系统规则:添加/移除技能/弃置/濒死检查 + 卡牌结算:
 *    酒增伤/延时锦囊判定/连环传导)+ 每座次 选将/弃牌 respond action;
 *    checkGameOver 只做只读判定,传 { onInit: false } 跳过。
 *  - bootstrap 的模式取 gameConfig 优先:调用方先把 gameConfig.mode 持久化进
 *    state.config 再调本函数(注入 使用牌/打出牌 的差异保留在各调用点)。 */
async function loadCurrentRuleset(
  state: GameState,
  opts: { onInit?: boolean } = {},
): Promise<RulesetModule> {
  const ruleset = await loadRuleset(resolveGameMode(state));
  if (opts.onInit !== false) ruleset.onInit(state);
  return ruleset;
}

/** 检查游戏是否结束。基于 state.config.mode 加载对应规则包判定(默认身份局)。
 *  异步(动态 import):session 在 onStateChange 中 await。具体判定逻辑见
 *  modes/身份局.ts(身份局与 1v1 共用)——core 层不再内嵌模式规则(ADR 0029)。 */
export async function checkGameOver(
  state: GameState,
): Promise<{ gameOver: boolean; winner?: number }> {
  const ruleset = await loadCurrentRuleset(state, { onInit: false });
  return ruleset.checkGameOver(state);
}
/**
 * 异步 bootstrap:在 state 上跑完开局流程。**不可重入**——开局一旦执行,
 * 抽身份/选将/洗牌/发牌的状态变更就开始了,无法回滚。对已开局的 state 再调
 * bootstrap 是调用方 bug,直接抛错暴露,而非"幂等"重跑。
 *
 *   1. 动态 import 开局 skill 模块
 *   2. 调 开局.onInit(skill, state) 注册 start action
 *   3. dispatch 开局 start → 跑完抽身份/选将/洗牌/发牌/启动第一回合
 *   4. registerSkillsFromState(state) 给每个 player 的 skills 注册实例
 *
 * restore 路径同样调 bootstrap —— JSON 快照无法恢复运行时内存状态(skill 实例/hooks/
 * respond actions/pending slot 函数),必须靠 bootstrap 重建,再由 restore 重放 actionLog
 * 推进到正确状态。见 ADR 0027 决策 7 修订。
 */
export async function bootstrap(state: GameState, gameConfig: GameConfig): Promise<void> {
  // 防重入:开局已执行过(玩家已发牌)→ 抛错。不是"幂等"——状态变更不可回滚。
  if (state.players.some((p) => p.hand.length > 0)) {
    throw new Error('bootstrap: state 已开局(玩家已有手牌),不可重复 bootstrap');
  }
  const 开局mod = await import('../skills/开局');
  const syntheticSkill = 开局mod.createSkill('开局', SYSTEM_OWNER);
  // state-bound 注册表幂等:先卸载旧实例(await import 之后、onInit 之前),避免
  // 重入时因微任务交织导致重复注册。
  unloadSkillInstance(state, '开局', SYSTEM_OWNER);
  // 在实例注册作用域内跑 onInit:注册类 API 自动记入 开局:系统 的卸载清单,
  // unloadSkillInstance 据此逆序清理(含 onInit 返回的非注册类清理)。
  runSkillInit(state, '开局', SYSTEM_OWNER, 开局mod, syntheticSkill);

  // 3. dispatch 开局 start(dispatch 返回 boolean:validate 拒绝返回 false,开局失败通过后续 state 检查暴露)
  // 规则包(按 gameConfig.mode 动态加载,默认身份局):注册系统规则全局 hooks
  // (添加技能/移除技能/弃置/濒死检查)+ 每座次 选将/弃牌 respond action。
  // core 不静态依赖具体规则实现(ADR 0029);开局 skill 同样经 registry 读
  // ruleset.opening 驱动选将流程。mode 同时持久化到 state.config——
  // 开局 execute/checkGameOver 均从 state.config.mode 解析(快照恢复同样依赖)。
  const mode = gameConfig.mode ?? resolveGameMode(state);
  state.config = { ...state.config, mode };
  await loadCurrentRuleset(state);
  // dispatch 后 await settle:等开局 execute 挂起(选将 slot 创建)再返回。
  // 正常对局保证 broadcastNewState 时选将 pending 已就绪;restore 保证重放前 slot 已建。
  const { settle } = await dispatch(state, {
    skillId: '开局',
    actionType: 'start',
    ownerId: SYSTEM_OWNER,
    params: { ...gameConfig },
    baseSeq: 0,
  });
  const settleError = await settle;
  if (settleError) throw settleError;
}

/** 测试/工具用:给预构造 state(未走 bootstrap)注册所有 player.skills 实例 + 选将/弃牌 respond action */
export async function registerSkillsFromState(state: GameState): Promise<void> {
  // 注入统一卡牌入口技能（使用牌/打出牌）到每个玩家的 skills 数组开头（若缺失）。
  // 放开头保证先于角色技能实例化，让 界乱击/界火计 等覆盖能生效（后注册覆盖先注册）。
  // unloadSkillInstance 已通过 hasCardEffect 跳过卡名同名技能的前缀清理，
  // 不会误删使用牌按卡名注册的 use action。
  for (const p of state.players) {
    p.skills = [
      ...(p.skills.includes('使用牌') ? [] : ['使用牌']),
      ...(p.skills.includes('打出牌') ? [] : ['打出牌']),
      ...p.skills,
    ];
  }
  const { registerSkillsFromState: registerSkills } = await import('../skills/lifecycle');
  await registerSkills(state);
  // 注册规则包全局 hooks + 为每个玩家注册选将/弃牌 respond action(与 bootstrap 一致)。
  // 模式取 state.config(测试构造的 state 未走 create 时缺省身份局)。
  // 规则包 onInit 幂等(先卸载 系统规则 实例再注册),与 registerSkills 的先后顺序无关。
  await loadCurrentRuleset(state);
}

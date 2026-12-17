// 规则包(Ruleset)类型定义:游戏模式的引擎级扩展点。
// 一个规则包 = 模式级全局规则(胜负判定) + 开局流程配置 + 全局 hooks 组合。
// core 层只认识本接口(经 registry 动态加载),不静态依赖任何具体规则实现——
// 见 ADR 0029。
import type { GameState } from '../types';

/** 游戏模式。新模式(如 国战)在此扩字面量并在 registry 注册后即可用。 */
export type GameMode = '身份局' | '1v1';

export interface GameOverResult {
  gameOver: boolean;
  /** 获胜阵营代表座次(前端按其 identity 推导获胜阵营文案) */
  winner?: number;
}

/** 开局流程配置(开局 skill 消费):选将候选数与主公开局特权。 */
export interface OpeningConfig {
  /** 各身份的选将候选数(按玩家 identity 下发)。 */
  candidatesPerIdentity: Record<string, number>;
  /** 主公是否先选(串行,常备/非常备拆分 7 候选)。
   *  false = 全员并行等额选将(1v1:无主公特权)。 */
  lordPickEnabled: boolean;
}

/** 规则包模块接口:src/engine/rules/<模式>.ts 的统一契约。 */
export interface RulesetModule {
  /** 模式标识(与 GameMode 字面量一一对应)。 */
  mode: GameMode;
  /** 开局前注册全局 hooks 与系统级 respond actions(bootstrap/registerSkillsFromState 调用)。
   *  实现在系统身份技能实例(系统规则:系统)的注册作用域内完成:注销闭包记入该实例
   *  卸载清单,先卸载旧实例再注册 → 重复调用幂等(每局恰一份全局 hook)。
   *  返回值无意义(调用方不消费),由实例卸载清单负责清理。 */
  onInit(state: GameState): void;
  /** 胜负判定。纯函数,基于 state 计算;session 在每次 onStateChange 后同步调用。 */
  checkGameOver(state: GameState): GameOverResult;
  /** 击杀奖惩(可选)。死亡流程在「系统处理牌」后调用;killer 为致死来源座次
   *  (体力致死/无来源/自杀时为 undefined)。身份局在此实现反贼/忠臣奖惩;
   *  新模式可覆写或省略(省略 = 无奖惩)。 */
  onDeath?(state: GameState, deadIndex: number, killer?: number): Promise<void>;
  /** 开局流程配置。 */
  opening: OpeningConfig;
}

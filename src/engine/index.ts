// src/engine/index.ts — 引擎对外唯一入口(纯门面 re-export)。
// session 层通过此文件访问引擎 API:import { create } from './engine'。
// 内部消费者不应从此文件 import —— 直接使用 core/ 子模块。
export {
  create,
  dispatch,
  validateClientMessage,
  restore,
  buildView,
  fireTimeout,
  whenIdle,
  isIdle,
  switchClock,
  projectPendingSlots,
  projectState,
  digestState,
  digestActionLog,
  firstStateDiff,
  firstActionLogDiff,
  diffRestoredState,
} from './core';
// 组合根(bootstrap/registerSkillsFromState/checkGameOver)住在 modes/:需装配 skills/*,
// 不属于基础层 core(core 不再 import skills/*)。
export { bootstrap, registerSkillsFromState, checkGameOver } from './modes/bootstrap';
export type {
  GameConfig,
  RestoreOptions,
  PendingSlotProjection,
  ActionRejection,
  ActionRejectionKind,
} from './core';

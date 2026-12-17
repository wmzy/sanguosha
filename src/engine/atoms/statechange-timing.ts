// src/engine/atoms/statechange-timing.ts
// 状态变更编排时机 atom 定义(对齐 出牌流程重设计.md 模块 E):
//   - 翻面后
//   事件标记型:validate 恒通过、apply 无副作用,只提供 before/after hook 注册点,
//   四件套样板由 _timing.makeTimingAtom 统一产出。
//
// 触发方:
//   翻面后 —— src/engine/flows/face-down.ts 的 flipFaceDown/flipFaceUp(加标签/去标签 后)
//
// 噪声抑制:无 before hook 时标记型 atom 的 toViewEvents 返回 null(整个 atom 视图上 no-op)。
// atom 本身仍走完整 pipeline(apply + after hooks),编排函数/测试可从 state.atomHistory 观察时序。
import type { AtomDefinition, GameState } from '../types';
import { makeTimingAtom } from './_timing';
import { requirePlayer } from './_helpers';

/** 校验 player 存在(纯标记,不校验存活——编排函数前置保证)。 */
function validatePlayer(state: GameState, player: number): string | null {
  return requirePlayer(state, player, 'player');
}

// ── 翻面后(解围 after-hook:faceDown=true 翻成背面时触发) ──────
export const 翻面后: AtomDefinition<{ player: number; faceDown: boolean }> = makeTimingAtom(
  '翻面后',
  (state, atom) => validatePlayer(state, atom.player),
  (type, atom) => ({ type, player: atom.player, faceDown: atom.faceDown }),
);

// src/engine/flows/life.ts
// 体力扣减编排函数(对齐 出牌流程重设计.md 模块 M + decreaselife.md)。
//
// 将单 atom 模式升级为「编排函数 + 时机标记 atom」模式(与 runUseFlow 一致):
//   applyAtom(实质扣减 扣减体力) → applyAtom(时机标记 扣减体力后)
import type { GameState } from '../types';
import { applyAtom } from '../core/apply';
import { DEATH_KILLER_KEY } from '../rules/vars-keys';

/** 扣减体力编排函数(decreaselife.md 扣减体力后时机,被 runDamageFlow 调用)。
 *
 *  实质扣减:底层 扣减体力 atom(只扣 health,无伤害 hook)
 *  时机 扣减体力后:伤逝
 *
 *  濒死检查不在此处直接调 runDyingFlow——保持现有 系统规则 after-hook 触发逻辑。
 *
 *  source 供模块 A 的 runDamageFlow 透传(记录伤害来源),当前扣减 atom 不消费它。 */
export async function runDecreaseLifeFlow(
  state: GameState,
  target: number,
  amount: number,
  source?: number,
): Promise<void> {
  // 记录致死来源供死亡奖惩:伤害有来源(runDamageFlow 透传),失去体力/减上限无来源。
  // 扣减体力 after-hook(系统规则)据此触发濒死——与 扣减体力/失去体力 after-hook 语义一致。
  if (source === undefined) {
    delete state.localVars[DEATH_KILLER_KEY];
  } else {
    state.localVars[DEATH_KILLER_KEY] = source;
  }
  // 实质扣减:底层 atom,不触发伤害 hook
  await applyAtom(state, { type: '扣减体力', target, amount });
  // 时机:扣减体力后(伤逝)
  await applyAtom(state, { type: '扣减体力后', target, amount });
}

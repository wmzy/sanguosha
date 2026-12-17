// src/engine/atoms/life-timing.ts
// 体力原子与扣减后时机(对齐 出牌流程重设计.md 模块 M / decreaselife.md):
//   - 扣减体力:runDecreaseLifeFlow/runDamageFlow 的底层体力扣减 atom(实质副作用:扣 health)。
//   - 扣减体力后:事件标记型,validate 恒通过、apply 无副作用,只提供 before/after hook 注册点,
//     由 flows/life.ts 的 runDecreaseLifeFlow 在 扣减体力 之后发出。
//
// 噪声抑制:无 before hook 时标记型 atom 的 toViewEvents 返回 null(整个 atom 视图上 no-op)。
// atom 本身仍走完整 pipeline(apply + after hooks),编排函数/测试可从 state.atomHistory 观察时序。
import type { AtomDefinition, GameView, GameState, ViewEventSplit, ViewEvent } from '../types';
import { broadcast, requirePlayer, viewPlayer } from './_helpers';
import { makeTimingAtom } from './_timing';

// ── 扣减体力:底层实质 atom ──────────────────────────────────
// 扣减体力(可负——濒死时 health ≤ 0),不在此处触发濒死/死亡——由编排函数或系统规则现有 after-hook 决定。
// 注意:这是"扣减"语义,不做 alive 清理(由 death-flow 的 系统处理牌 负责)。
export const 扣减体力: AtomDefinition<{ target: number; amount: number }> = {
  type: '扣减体力',
  validate(state, atom) {
    if (atom.amount < 0) return 'amount must be >= 0';
    const err = requirePlayer(state, atom.target, 'target');
    if (err) return err;
    if (!state.players[atom.target].alive) return `target ${atom.target} is dead`;
    return null;
  },
  apply(state, atom) {
    const target = state.players[atom.target];
    target.health = target.health - atom.amount;
    // 不在此处置 alive——由 death-flow 的 系统处理牌 atom 负责清理。
  },
  effect: { sound: 'injure_1', animation: 'shake', particles: 'blood', duration: 800 },
  toViewEvents(state, atom): ViewEventSplit {
    // 受伤惨叫:按伤害点数选音效(对齐 QSanguosha roomscene.cpp:2874)。
    // 1点→injure_1, 2点→injure_2, 3点及以上→injure_3。
    const view: ViewEvent = {
      type: '扣减体力',
      target: atom.target,
      amount: atom.amount,
      effect: { sound: `injure_${Math.min(Math.max(atom.amount, 1), 3)}`, vfx: 'card/damage' } as const,
    };
    return broadcast(view);
  },
  applyView(view: GameView, event) {
    const p = viewPlayer(view, event.target as number);
    if (!p) return;
    p.health = p.health - (event.amount as number);
    // alive 由 death-flow 的 系统处理牌 atom applyView 更新,这里不提前设。
  },
  toViewLog(event) {
    return { player: event.target as number, text: `扣减 ${event.amount ?? 0} 点体力` };
  },
};


// ── 扣减体力后(伤逝) ────────────────────────────────────────
/** 扣减体力后 的 payload。 */
type LifeTimingAtom = { target: number; amount: number };

/** 校验 target 玩家存在(纯标记,不校验存活/amount——编排函数前置保证)。 */
function validateLifeTiming(state: GameState, atom: LifeTimingAtom): string | null {
  return requirePlayer(state, atom.target, 'target');
}

/** 通知事件 payload(target/amount;有 before-hook 时广播)。 */
function lifeTimingView(type: string, atom: LifeTimingAtom): ViewEvent {
  return { type, target: atom.target, amount: atom.amount };
}

// 扣减体力后:伤逝。纯标记。
export const 扣减体力后: AtomDefinition<LifeTimingAtom> = makeTimingAtom(
  '扣减体力后',
  validateLifeTiming,
  lifeTimingView,
);

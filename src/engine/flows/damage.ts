// src/engine/flows/damage.ts
// 伤害结算编排函数(对齐 出牌流程重设计.md 模块 A / damage.md)。
//
// 将单 atom 模式升级为「编排函数 + 时机标记 atom」模式(与 runUseFlow 一致):
//   applyAtom(时机标记A) → applyAtom(时机标记B) → … → runDecreaseLifeFlow(实质扣减) → …
//
// before-hook modify amount 的传递:applyAtom 返回折叠后真正应用的 atom,编排函数直接从
//   返回值读 amount/source(伤害结算开始时/造成伤害时/受到伤害时 三者的 amount 可被 hook modify)。
//   cancel 语义:伤害结算开始时 cancel(返回 null)→ 跳过整个伤害流程;受到伤害时 cancel → 防止伤害,
//   跳到伤害结算结束后(仍发 结束后 时机,amount=0)。
import type { GameState } from '../types';
import type { DamageType } from '../types';
import { applyAtom } from '../core/apply';
import { runDecreaseLifeFlow } from './life';

/** 伤害结算编排函数——对齐 damage.md 时机。
 *
 *  时机1 伤害结算开始时:绝情(cancel 整个结算)/ 狂风大雾(修正伤害值或类型)
 *  时机2 造成伤害时:来源方加伤(裸衣/古锭刀/暗箭/酒)——modify amount
 *  时机3 受到伤害时:目标方减伤/防止(藤甲/白银狮子/天香/名士)——modify amount 或 cancel
 *  时机4 扣减体力:模块 M 的 runDecreaseLifeFlow(含扣减/扣减体力后)
 *  时机5 造成伤害后:来源方(狂骨/破军)
 *  时机6 受到伤害后:目标方(奸雄/反馈/遗计/刚烈)
 *  时机7 伤害结算结束后:酒诗②/连环传导——可能触发新伤害(嵌套 runDamageFlow)
 *
 *  cardId 为伤害来源牌(杀/决斗等),透传到各时机 atom(供 奸雄等 hook 读取伤害牌)。 */
export async function runDamageFlow(
  state: GameState,
  source: number,
  target: number,
  baseAmount: number,
  cardId?: string,
  damageType?: DamageType,
): Promise<void> {
  let amount = baseAmount;

  // 时机1:伤害结算开始时(绝情 cancel / 狂风大雾修正)
  const start = await applyAtom(state, {
    type: '伤害结算开始时', source, target, amount, cardId, damageType,
  });
  if (!start) return; // 被 cancel(绝情)→ 跳过整个伤害流程
  amount = start.amount;
  source = start.source;

  // 时机2:造成伤害时(来源方加伤:裸衣/古锭刀/暗箭/酒)。本时机被 cancel 时沿用进入时的 amount。
  const caused = await applyAtom(state, {
    type: '造成伤害时', source, target, amount, cardId, damageType,
  });
  if (caused) amount = caused.amount;

  // 时机3:受到伤害时(目标方减伤/防止:藤甲/白银狮子/天香/名士);被 cancel 同样沿用进入时的 amount
  const suffered = await applyAtom(state, {
    type: '受到伤害时', source, target, amount, cardId, damageType,
  });
  if (suffered) amount = suffered.amount;
  if (!suffered || amount <= 0) {
    // cancel(完全防止)或 amount 经 modify 折叠为 0(伤害减为0即防止全部伤害):
    // 视为来源未造成过伤害、目标角色也未受到过伤害,
    // 跳过 造成/受到伤害后 与扣减,直接进入 伤害结算结束后(amount=0)。
    await applyAtom(state, {
      type: '伤害结算结束后', source, target, amount: 0, cardId, damageType,
    });
    return;
  }
  // 时机4:扣减体力(模块 M 的子流程:扣减体力 → 扣减体力后)
  // 扣减体力的 after-hook 中,系统规则会检查濒死(若体力≤0 → runDyingFlow)。
  // 对齐 decreaselife.md:扣减 → 若0则濒死结算,濒死在 造成伤害后/受到伤害后 之前触发。
  if (amount > 0) {
    await runDecreaseLifeFlow(state, target, amount, source);
  }

  // 时机5:造成伤害后(来源方:狂骨/破军)
  await applyAtom(state, {
    type: '造成伤害后', source, target, amount, cardId, damageType,
  });

  // 时机6:受到伤害后(目标方:奸雄/反馈/遗计/刚烈)
  // 目标已在濒死结算中阵亡则不触发:阵亡角色的技能失效;且死亡座次的 pending 不投影给任何客户端
  // (view/pending.ts 对 !alive 的槽不投影),向其询问只会卡到超时(多种子契约测试实测:
  // 界恩怨 / 界奸雄 向已死座次询问 → 全客户端 0 动作)。
  if (state.players[target]?.alive === true) {
    await applyAtom(state, {
      type: '受到伤害后', source, target, amount, cardId, damageType,
    });
  }

  // 时机7:伤害结算结束后(酒诗②/连环传导——可能触发新伤害)
  await applyAtom(state, {
    type: '伤害结算结束后', source, target, amount, cardId, damageType,
  });
}

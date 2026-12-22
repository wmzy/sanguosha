// src/engine/util/skillRuntime.ts — 技能运行期共享小助手(桶文件)。
// 原 922 行单文件按内聚拆至 skillRuntime/ 子目录,本文件只 re-export:
// 所有 `from '../util/skillRuntime'`(及 cards/ 的 '../../util/skillRuntime')导入
// 路径不变、零调用方改动。SkillMicro + SkillRespond 共享本模块(改导出名前先协调)。
// 已迁出的同类样板:runVirtualSlash → skills/cards/_virtualSlash.ts(util 不得反向
// 依赖 skills 层);slotOf → util/equip-slot.ts;玩家状态判定族 → util/player-query.ts。
//
// 分组(见各子文件头部注释):
//   transform.ts — 转化技五件套工厂(registerTransformAction/mountTransformAction)+
//                  影子卡 id 构造/还原(shadowCardId/effectiveCardId);
//   define.ts    — 技能声明/动作注册样板(createSkillFactory/registerSkillAction);
//   respond.ts   — pending 询问与 respond 样板(requireRequestType/registerSkillRespond/
//                  registerConfirmRespond/registerChoiceRespond/askConfirm/
//                  askActivationConfirm/askResponse/askMandatoryCardChoice/
//                  currentRequestType/hasNullifyWindow/registerRespondForAllSeats);
//   hooks.ts     — hook 守卫工厂(registerOnOwnSlashDodged/registerOnDamagedAsTarget/
//                  registerPhaseStartHook/registerDamageBonusHook);
//   misc.ts      — 出牌时机判定(engineCanPlayNow/engineCanPlayNowReason)、被询问杀/闪窗口
//                  (isAskedKillSlot/viewAskedKill/viewAskedDodge)、params 选牌/目标归一
//                  (normalizeCardIds/firstCardId/firstTarget)、摸牌阶段守卫(isOwnDrawPhaseDraw)、
//                  prompt 卡牌列表映射(toPromptCards)、confirm 型
//                  defineAction(defineConfirmAction);
//   poll.ts      — 逆时针轮询 helper(pollSeats:逐座次询问的等待型编排样板)。
export * from './skillRuntime/transform';
export * from './skillRuntime/define';
export * from './skillRuntime/respond';
export * from './skillRuntime/hooks';
export * from './skillRuntime/misc';
export * from './skillRuntime/poll';

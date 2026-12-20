// src/server/action-audit.ts — 动作枚举审计:把「客户端枚举出的动作必须被引擎接受」这条测试期契约
// 搬到运行期。服务端在稳定点(无挂起 run)对当前待决策座次跑一遍无头枚举(与 bot / 浏览器同源:
// buildView → enumerateBotActions),再逐个过引擎 validateClientMessage;枚举出但必被 dispatch 拒绝
// 的动作记为一条漂移。纯只读旁路:不修改 state/cardMap,不驱动任何流程,不抛错;只报告不修正。
import type { GameState, Json } from '../engine/types';
import type { SkillActionDef } from '../gameview/types';
import { buildView, validateClientMessage } from '../engine/index';
import { enumerateBotActions } from './bot';

/** 漂移分类:与引擎拒绝原因同源(unknownAction / rejected / precedingRejected),
 *  enumerationError = 枚举或校验自身抛错(旁路故障,同样需要暴露)。 */
export type ActionDriftKind = 'unknownAction' | 'rejected' | 'precedingRejected' | 'enumerationError';

export interface ActionDrift {
  /** 被审计的座次 */
  seat: number;
  /** 动作的 skillId */
  skillId: string;
  /** 动作的 actionType */
  actionType: string;
  /** `${skillId}:${actionType}`(日志与限流键的拼接形式) */
  action: string;
  description: string;
  params: Record<string, Json>;
  /** 引擎拒绝原因(validateClientMessage 的 reason)或枚举器异常信息 */
  reason: string;
  kind: ActionDriftKind;
}

/** 纯函数、无副作用、不抛错。
 *
 *  `buildView(state, seat)` 建该座次视角 → `enumerateBotActions` 枚举(出牌/转化/替代出牌/分配/
 *  技能按钮/回应/弃牌/选将/skip)→ 对每个动作的 message 调 `validateClientMessage`(与 dispatch 同一
 *  判据;含 preceding 的消息逐项完整校验 preceding,主 action 只查 params 形状——dispatch 里它的业务
 *  validate 读的是 preceding 执行后的状态,只读校验不执行 preceding)。`skip` 跳过:它是槽位放弃而非动作,其可用性由 dispatch 的槽位解析
 *  单独判定,不属于「枚举出的动作被 validate 拒绝」。
 *
 *  枚举器/校验自身抛错时返回一条 kind='enumerationError' 的漂移(不吞错、不向上抛)。
 */
export function auditActionEnumeration(
  state: GameState,
  seat: number,
  skillActions: SkillActionDef[],
): ActionDrift[] {
  const drifts: ActionDrift[] = [];
  try {
    const view = buildView(state, seat);
    const actions = enumerateBotActions(view, seat, skillActions);
    for (const action of actions) {
      const message = action.message;
      if (message.actionType === 'skip') continue;
      // ownerId 归正为被审座次(提交方的实际身份)。
      const rejection = validateClientMessage(state, { ...message, ownerId: seat });
      if (!rejection) continue;
      drifts.push({
        seat,
        skillId: message.skillId,
        actionType: message.actionType,
        action: `${message.skillId}:${message.actionType}`,
        description: action.description,
        params: message.params,
        reason: rejection.reason,
        kind: rejection.kind,
      });
    }
  } catch (err) {
    drifts.push({
      seat,
      skillId: '',
      actionType: '',
      action: '枚举器',
      description: '动作枚举审计自身抛错',
      params: {},
      reason: err instanceof Error ? err.message : String(err),
      kind: 'enumerationError',
    });
  }
  return drifts;
}

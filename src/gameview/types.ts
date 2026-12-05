// src/gameview/types.ts — 动作层(枚举/提交)的公共类型。
// 这些类型同时被浏览器、无头客户端(AI/MCP)与服务端 bot 使用,
// 放在中立模块以避免 server/ai → client 的反向依赖。
import type { ActionPrompt, Card, CardWrapper, ClientMessage } from '../engine/types';
import type { TargetSelection } from '../engine/rules/target-selection';

/** 前端技能 action 定义(由技能 onMount.defineAction 声明 / bot 自行收集)。 */
export interface SkillActionDef {
  skillId: string;
  /** 玩家座次下标 */
  ownerId: number;
  actionType: string;
  label: string;
  style?: 'primary' | 'danger' | 'default' | 'passive';
  prompt: ActionPrompt;
  transform?: (card: Card) => CardWrapper;
  /** 激活谓词(undefined = 用前端默认出牌激活条件) */
  activeWhen?: (ctx: { view: import('../engine/types').GameView; perspectiveIdx: number }) => boolean;
  /** respond action 服务的 pending requestType(如 '桃/求桃'),来自 defineAction opts */
  respondFor?: string;
}

/** AI/无头/浏览器共用的「一个可直接执行的操作」。 */
export interface AvailableAction {
  /** 人类可读描述，如 "使用【杀】(♠5) 攻击 P2" / "出【闪】响应杀" / "进入弃牌阶段(选 X 张)" */
  description: string;
  /** 完整的最小合法消息；可直接提交。改变目标时必须遵守 targetSelection。 */
  message: ClientMessage;
  /** 可序列化的目标约束；有序槽位候选只适用于各自 after 前缀。 */
  targetSelection?: TargetSelection;
  /** 合法目标座次列表（无目标操作为空）；cardFilter/targetFilter 已跑过 */
  validTargets: number[];
  /** 目标数下限(见原 headless/types 注释):AI 必选 minTarget..maxTarget 个。 */
  minTarget?: number;
  /** 目标数上限(默认 1;杀受方天画戟等放宽)。 */
  maxTarget?: number;
  /** 操作类别，便于 agent 分流：主动出牌 / 回应 / 弃牌 / 选将 / 转化 / 分配 */
  category: 'play' | 'respond' | 'discard' | 'selectChar' | 'transform' | 'distribute' | 'skip';
}

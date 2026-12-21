// src/server/bot.ts — 服务端 AI 座位决策。
//
// 定位:补位/AFK 托管共用的「进程内 bot」——不是 MCP agent,不走网络。
// 决策链完全复用无头/AI 的既有单源:
//   技能 onMount 声明的 action 目录 → enumerateAvailableActions + appendRespondActions
//   → heuristics.pickBestAction → 返回可直接 dispatch 的 ClientMessage。
// 纯函数部分(enumerateBotActions/chooseBotAction)不依赖会话;技能目录按 skills 签名缓存。
import { enumerateAvailableActions, appendRespondActions } from '../gameview/availableActions';
import type { SkillActionDef, AvailableAction } from '../gameview/types';
import { pickBestAction } from '../ai/heuristics';
import { projectView } from '../ai/viewProjector';
import { getSkillModule } from '../engine/skills/lifecycle';
import type { ClientMessage, FrontendAPI, GameState, GameView } from '../engine/types';

interface SkillActionCacheEntry {
  signature: string;
  actions: SkillActionDef[];
}

/** 每座次的技能 action 目录缓存。skills 数组变化(化身/觉醒等)时按签名重收。 */
const skillActionCache = new Map<number, SkillActionCacheEntry>();

/** 清空缓存(测试/新一局用;正常对局按 skills 签名自动失效)。 */
export function resetBotActionCache(): void {
  skillActionCache.clear();
}

/**
 * 收集某座次技能 onMount 声明的浏览器 action。
 * 与 client/skillActionRegistry.registerSkillActions 逻辑一致,但写本地数组而非全局
 * 模块注册表——服务端可能同时跑多个房间,不能共享按座次键控的全局状态。
 */
async function collectSkillActions(seat: number, skillIds: string[]): Promise<SkillActionDef[]> {
  const out: SkillActionDef[] = [];
  for (const skillId of skillIds) {
    let mod: Awaited<ReturnType<typeof getSkillModule>>;
    try {
      mod = await getSkillModule(skillId);
    } catch {
      continue; // stub 技能(path 为空)与客户端行为一致:静默跳过
    }
    if (!mod.onMount) continue;
    const api: FrontendAPI = {
      viewer: seat,
      onEvent: () => () => {},
      playEffect: () => {},
      defineAction(actionType, opts, override) {
        out.push({
          skillId: override ?? skillId,
          ownerId: seat,
          actionType,
          label: opts.label,
          style: opts.style,
          prompt: opts.prompt,
          transform: opts.transform,
          activeWhen: opts.activeWhen,
          respondFor: opts.respondFor,
        });
      },
    };
    mod.onMount(mod.createSkill(skillId, seat), api);
  }
  return out;
}

/** 取(必要时重建)某座次的技能 action 目录。 */
export async function botSkillActions(
  state: GameState,
  seat: number,
): Promise<SkillActionDef[]> {
  const skillIds = state.players[seat]?.skills ?? [];
  const signature = `${seat}|${skillIds.join(',')}`;
  const cached = skillActionCache.get(seat);
  if (cached?.signature === signature) return cached.actions;
  const actions = await collectSkillActions(seat, skillIds);
  skillActionCache.set(seat, { signature, actions });
  return actions;
}

/** 枚举 bot 当前可执行动作(出牌/转化/替代出牌/技能/回应/弃牌/选将/skip)。 */
export function enumerateBotActions(
  view: GameView,
  seat: number,
  skillActions: SkillActionDef[],
): AvailableAction[] {
  const actions = enumerateAvailableActions(view, seat, skillActions);
  appendRespondActions(view, skillActions, actions, seat);
  return actions;
}

/**
 * 选一个可直接提交的 bot 动作;无可行动作返回 null。
 * 决策 = heuristics 评分(pickBestAction),纯函数、确定性(同分保持枚举顺序)。
 * bannedKeys(可选,来自 ai/loopGuard.ts):同一局面已证明无进展的动作键;该座次还有别的
 * 候选时排除它们,避免贪心在同一局面无限重选(如 激将 无人应答)。
 */
export function chooseBotAction(
  view: GameView,
  seat: number,
  skillActions: SkillActionDef[],
  bannedKeys?: ReadonlySet<string>,
): ClientMessage | null {
  const actions = enumerateBotActions(view, seat, skillActions);
  const best = pickBestAction(
    projectView(view),
    actions,
    bannedKeys ? { seat, bannedKeys } : undefined,
  );
  return best?.message ?? null;
}

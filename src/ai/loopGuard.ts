// src/ai/loopGuard.ts — 贪心决策的循环保护(纯策略层,只读 state,不推进对局)。
//
// 背景:决策在每个稳定点独立做贪心评分。若某一动作不改变局面(如 刘备 激将:use 无人
// 应答 → 请求回应被跳过 → 回到同一出牌窗口),贪心会在同一局面反复选它:生产 bot
// 每 120ms 一次 tick、每次出牌都是新的 出牌窗口 atom(超时重新计时),会无限原地打转;
// 多种子枚举契约测试同样会停滞。
//
// 机制:
//   1. progressFingerprint(state) 只投影「影响后续合法动作集合」的状态(回合/阶段/turn.vars/
//      三区/pending 槽/各玩家 手牌·装备·vars·tags·marks·判定区),剔除 seq、日志、localVars、
//      定时器等每次派发都会变的字段。两个稳定点指纹相同 ⇒ 其间派发没有改变局面。
//   2. 同一指纹连续重复达 LOOP_REPEAT_BAN_THRESHOLD 次后,把上一次出现到本次之间实际派发过
//      的动作键(座次\0skillId:actionType\0canonicalParams)记为该指纹下的「无进展动作」。
//   3. 再次处于同一指纹时,排除该座次的无进展动作;若该座次已无其它候选则不过滤(返回原
//      数组),交给出牌窗口超时 / 停滞检测兜底。
//   4. 阈值取 2(重复之重复):只重复一次可能是合法的同态再询问(如 界求援 成为额外目标
//      后用虚拟杀重新使用牌,令 朱雀羽扇 confirm 在同一状态再问一次),不应据此改选。
//
// 生产 bot(src/server/session.ts runBotTick + bot.ts chooseBotAction)与多种子枚举契约测试
// (tests/integration/enumeration-contract.test.ts)共用本模块。

import type { GameState, Json } from '../engine/types';
import type { AvailableAction } from '../gameview/types';

/** 同一局面指纹连续重复多少次后,才把其间派发的动作记为无进展(见文件头第 4 点)。 */
export const LOOP_REPEAT_BAN_THRESHOLD = 2;

/** 键升序的稳定 JSON(对象键序无关);函数 / undefined 字段按 JSON 语义丢弃。 */
export function canonicalJson(value: unknown): string {
  return (
    JSON.stringify(value, (_key, v: unknown) =>
      v !== null && typeof v === 'object' && !Array.isArray(v)
        ? Object.fromEntries(
            Object.keys(v)
              .sort()
              .map((k) => [k, (v as Record<string, unknown>)[k]]),
          )
        : v,
    ) ?? 'null'
  );
}

/** 局面指纹(只读投影):只保留影响后续合法动作集合的状态。两个稳定点指纹相同 ⇒ 其间
 *  的派发没有改变局面(典型:激将:use 无人应答 → 回到原状)。 */
export function progressFingerprint(state: GameState): string {
  const slots = [...state.pendingSlots.entries()]
    .map(([key, slot]) => ({
      key,
      blocking: slot.isBlocking,
      atom: canonicalJson(slot.atom),
      skipped: [...(slot.skippedPlayers ?? [])].sort((a, b) => a - b),
    }))
    .sort((a, b) => a.key - b.key);
  const players = state.players.map((p) => [
    p.alive,
    p.health,
    p.maxHealth,
    p.hand,
    Object.values(p.equipment).filter((id): id is string => typeof id === 'string'),
    canonicalJson(p.vars),
    [...p.tags].sort(),
    canonicalJson(p.marks),
    canonicalJson(p.pendingTricks),
    p.judgeZone ?? [],
  ]);
  return canonicalJson([
    state.turn.round,
    state.currentPlayerIndex,
    state.phase,
    canonicalJson(state.turn.vars),
    state.zones.deck,
    state.zones.discardPile,
    state.zones.processing,
    slots,
    players,
  ]);
}

/** 循环记忆(按指纹 → 无进展动作键)。step 由调用方递增;observe 与 recordDispatched 用同一步号。 */
export interface LoopGuard {
  /** 在稳定点登记指纹;若与上次出现之间实际派发过动作,累加重复计数,达阈值时把其间
   *  派发过的动作键记为该指纹的无进展动作。没有派发的重复观察(同一状态多座次轮询)不计。 */
  observe(step: number, fingerprint: string): void;
  /** 登记本步实际被引擎接受的动作键(observe 之后、dispatch 之后调用)。 */
  recordDispatched(step: number, key: string): void;
  /** 该指纹下已确认的无进展动作键集合(尚无则 undefined)。 */
  banned(fingerprint: string): Set<string> | undefined;
}

export function createLoopGuard(): LoopGuard {
  const lastSeen = new Map<string, number>();
  const repeatCounts = new Map<string, number>();
  const trail: Array<string | null> = [];
  const bannedKeys = new Map<string, Set<string>>();
  return {
    observe(step, fingerprint) {
      const previous = lastSeen.get(fingerprint);
      if (previous !== undefined) {
        // 收集上次出现到本次之间实际派发过的动作(无派发 = 只是同状态再次观察,不算重复)
        const keys: string[] = [];
        for (let i = previous; i < step; i++) {
          const key = trail[i];
          if (key) keys.push(key);
        }
        if (keys.length > 0) {
          const repeats = (repeatCounts.get(fingerprint) ?? 0) + 1;
          repeatCounts.set(fingerprint, repeats);
          if (repeats >= LOOP_REPEAT_BAN_THRESHOLD) {
            let set = bannedKeys.get(fingerprint);
            for (const key of keys) {
              set ??= new Set<string>();
              set.add(key);
            }
            if (set) bannedKeys.set(fingerprint, set);
          }
        }
      }
      lastSeen.set(fingerprint, step);
      if (trail[step] === undefined) trail[step] = null;
    },
    recordDispatched(step, key) {
      trail[step] = key;
    },
    banned: (fingerprint) => bannedKeys.get(fingerprint),
  };
}

/** pickBestAction 的 withDefaultTargets 镜像:多目标动作会在派发前预填前 minTarget 个合法
 *  目标,枚举出的 params 里 targets 可能是空的——动作键必须按「实际会发出的 params」算。 */
export function dispatchedParamsOf(action: AvailableAction): Record<string, Json> {
  const params = action.message.params;
  const min = action.minTarget ?? 0;
  const current = Array.isArray(params['targets']) ? params['targets'] : [];
  if (min < 1 || current.length >= min || action.validTargets.length < min) return params;
  return { ...params, targets: action.validTargets.slice(0, min) };
}

/** 循环记忆的动作键:`座次\0skillId:actionType\0canonicalParams`(params 按实际派发形状)。 */
export function dispatchKeyOf(seat: number, action: AvailableAction): string {
  return `${seat}\0${action.message.skillId}:${action.message.actionType}\0${canonicalJson(
    dispatchedParamsOf(action),
  )}`;
}

/** 已构造好的消息(如 chooseBotAction 返回的 ClientMessage)的动作键:与 dispatchKeyOf 同口径。 */
export function dispatchKeyOfMessage(
  seat: number,
  message: { skillId: string; actionType: string; params: Record<string, Json> },
): string {
  return `${seat}\0${message.skillId}:${message.actionType}\0${canonicalJson(message.params)}`;
}

/** 按无进展动作键过滤候选;若全部候选都被排除则返回原数组(不过滤,交出牌窗口超时)。 */
export function excludeBannedActions(
  actions: AvailableAction[],
  seat: number,
  banned: ReadonlySet<string> | undefined,
): AvailableAction[] {
  if (!banned || banned.size === 0) return actions;
  const kept = actions.filter((a) => !banned.has(dispatchKeyOf(seat, a)));
  return kept.length > 0 && kept.length < actions.length ? kept : actions;
}

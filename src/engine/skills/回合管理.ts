// 回合管理(系统级):
//   每玩家一个实例,负责回合/阶段的自动推进:
//   1) 监听上家 回合结束 → 若我是下家则启动我的回合
//   2) 监听 阶段结束 → 推进到下一阶段;自动阶段(准备/判定/摸牌)直接结束
//   3) 主动 end action:玩家在出牌阶段点"结束回合"
//   4) 主动 start action:仅主公位首次开局触发
import type { GameState, Json, Skill } from '../types';
import { applyAtom } from '../core/apply';
import { runDetached } from '../core/run-tracker';
import { registerAfterHook, hasBlockingPending } from '../core/skill';
import { handLimit } from '../rules/hand-limit';
import { isFaceDown, flipFaceUpAll } from '../flows/face-down';
import { findNextAlive } from '../util/player-query';
import { TIMEOUT_SEC } from '../util/timeouts';
import { registerSkillAction, createSkillFactory } from '../util/skillRuntime';

const PHASE_ORDER = ['准备', '判定', '摸牌', '出牌', '弃牌', '回合结束'] as const;

function nextPhase(current: string): string | null {
  const idx = PHASE_ORDER.indexOf(current as (typeof PHASE_ORDER)[number]);
  if (idx < 0 || idx >= PHASE_ORDER.length - 1) return null;
  return PHASE_ORDER[idx + 1];
}

/** 启动 player 的回合：回合开始 → 阶段开始/结束(准备)，触发阶段推进链。
 *  翻面检查集中在此（对齐 rules/flow/game.md「回合开始前」：武将牌背面朝上则翻面后
 *  跳过此回合，直接进入下回合的「回合开始前」）：
 *    若 player 背面朝上，先翻回正面（发「翻面后」时机），不 fire 回合开始/回合结束
 *    atom，直接推进到下家并重复检查——故翻面角色整回合被跳过，不触发
 *    「回合开始时 / 回合结束时 / 回合结束后」技能。
 *    连续跳过所有背面朝上的玩家，直到遇到正面朝上的玩家；存活玩家数兜底保证终止。 */
async function beginTurn(state: GameState, player: number): Promise<void> {
  const aliveCount = state.players.filter((p) => p.alive).length;
  let cur = player;
  let guard = 0;
  while (isFaceDown(state, cur) && guard < aliveCount) {
    // 翻回正面（清除所有 /翻面 标签 + 发「翻面后」时机）
    await flipFaceUpAll(state, cur);
    // 推进到下家（不 fire 回合结束 atom，故不触发该被跳过玩家的回合结束技能）
    await applyAtom(state, { type: '下一玩家' });
    cur = state.currentPlayerIndex;
    guard++;
  }

  await applyAtom(state, { type: '回合开始', player: cur });
  await applyAtom(state, { type: '阶段开始', player: cur, phase: '准备' });
  // 触发阶段结束,让该玩家的阶段推进钩子接着跑(准备→判定→摸牌→出牌)
  await applyAtom(state, { type: '阶段结束', player: cur, phase: '准备' });
}

export const createSkill = createSkillFactory({
  name: '回合管理',
  description: '监听上家回合结束,自动开始自己的回合',
});

export function onInit(skill: Skill, state: GameState) {
  const ownerId = skill.ownerId;
  const me = skill.ownerId;

  // ─── 阶段结束 → 自动推进到下一阶段(自己回合内) ───
  registerAfterHook(state, skill.id, ownerId, '阶段结束', async (ctx) => {
    const { player, phase } = ctx.atom;
    // 只让本回合所属玩家实例处理,避免和其他玩家的实例重复
    if (player !== me) return;

    const next = nextPhase(phase);
    if (!next) return;

    await applyAtom(ctx.state, { type: '阶段开始', player, phase: next });

    // 若 阶段开始 被 before hook cancel/改写(如兵粮寸断判定生效后跳过摸牌阶段,
    // 其 hook 内部已把阶段推进到出牌),state.phase 已偏离 next —— 该阶段被跳过,
    // 不再执行其自动动作(摸牌/弃牌检查/自动结束),否则会让本应跳过的阶段仍摸牌。
    if (ctx.state.phase !== next) return;

    // 摸牌阶段自动摸 2 张(摸牌 atom 内部处理牌堆不足时的洗牌补充)。
    // 牌堆+弃牌堆都空 = 牌局已无法推进(测试夹具常见);此时跳过摸牌而不是让
    // 摸牌 atom 抛错——异常会从 fire-and-forget 的超时/回合链里冒成 unhandled
    // rejection,并让出牌窗口循环在测试结束后继续空转。
    if (next === '摸牌' && ctx.state.zones.deck.length + ctx.state.zones.discardPile.length >= 2) {
      await applyAtom(ctx.state, { type: '摸牌', player, count: 2 });
    }

    // 弃牌阶段:手牌上限统一经 hand-limit 计算(支持覆盖型提供者,如界英姿「手牌上限=体力上限」)
    if (next === '弃牌') {
      const playerState = ctx.state.players[player];
      const handCount = playerState.hand.length;
      const limit = handLimit(ctx.state, player);
      if (handCount > limit) {
        const excess = handCount - limit;
        // 创建弃牌 pending,等玩家选择弃哪些牌
        await applyAtom(ctx.state, {
          type: '请求回应',
          requestType: '__弃牌',
          target: player,
          prompt: {
            type: 'useCard',
            title: `弃牌阶段:需弃 ${excess} 张牌`,
            cardFilter: { filter: () => true, min: excess, max: excess },
          },
          timeout: TIMEOUT_SEC.respondDefault,
        });
      }
    }

    // 出牌阶段:启动 出牌窗口 循环(fire-and-forget,不阻塞 hook)
    // 循环创建 出牌窗口 atom(非阻塞型 pending)。仅当当前出牌玩家为本玩家时运行。
    // 循环在以下任一条件满足时退出:
    //   1) phase 不再是 '出牌'(本回合推进到弃牌)
    //   2) currentPlayerIndex 不再是本玩家(本回合结束,轮到下家)
    //   3) 当前回合角色已阵亡(在自己的出牌阶段死亡,如 强袭 失去体力致死无人救)
    // 条件 2 防止旧 IIFE 在下家出牌阶段因 phase 相同而持续为旧玩家创建出牌窗口。
    if (next === '出牌') {
      // 独立 run:该循环脱离当前 execute 链,由 run-tracker 记账(suspend/resume 平衡)。
      runDetached(ctx.state, async () => {
        const stillMyPlayPhase = () =>
          ctx.state.phase === '出牌' && ctx.state.currentPlayerIndex === player;
        while (stillMyPlayPhase() && ctx.state.players[player]?.alive === true) {
          // 同座次同阶段复用窗口的并发循环防护:额外回合技能(放权/博图/凿险等)会在旧回合
          // end action 的 execute 里直接 startTurn 同座次的新回合并同步创建新出牌窗口,
          // 旧循环等旧窗口 resolve 后才醒,此时新回合的同座次窗口已在 pendingSlots 中。
          // 若继续创建出牌窗口会覆盖活跃槽(旧实现静默覆盖 → 新循环的 await 永久挂死)。
          // 已有非 paused / 非 timeout 的同座次槽 = 新回合的循环已接管,本循环直接退出。
          const existing = ctx.state.pendingSlots.get(player);
          if (existing && !existing.isPaused && !existing.isTimeout) break;
          await applyAtom(ctx.state, {
            type: '出牌窗口',
            player,
            timeout: TIMEOUT_SEC.playWindow,
          });
        }
        // 当前回合角色在自己的出牌阶段阵亡:回合立即结束。不能再给死者重建出牌窗口——死亡座次的
        // pending 不投影给任何客户端,只能等到超时;引擎对死者的动作也一律拒绝。
        if (stillMyPlayPhase() && ctx.state.players[player]?.alive !== true) {
          await applyAtom(ctx.state, { type: '阶段结束', player, phase: '出牌' });
        }
      });
      return;
    }

    // 回合结束阶段:执行回合收尾(清过期标记 + 下一玩家 + 回合结束 atom)。
    // 集中在此:无论经 end action / 出牌窗口超时 / 跳过出牌(乐不思蜀·放权·巧变 等)
    // 哪种路径到达回合结束阶段,都统一触发回合切换。此前 turn-end 只由 end/超时
    // 显式调用,出牌被跳过时无人结束回合 → 弃牌后死锁。
    if (next === '回合结束') {
      await applyAtom(ctx.state, { type: '清过期标记', player });
      await applyAtom(ctx.state, { type: '下一玩家' });
      // 回合结束后时机(game.md「回合结束后」,已离开回合内):仅当 回合结束 未被 cancel 时发出。
      // 放权等额外回合技能在 回合结束 的 before-hook cancel,阻止到达此处;
      // 博图等额外回合技能在 回合结束后 的 before-hook cancel。下一家 beginTurn 挂在
      // 回合结束后 的 after-hook(见下),故此处必须发出 回合结束后 否则下一家不启动。
      const turnEnded = await applyAtom(ctx.state, { type: '回合结束', player });
      if (turnEnded) {
        await applyAtom(ctx.state, { type: '回合结束后', player });
      }
      return;
    }

    // 自动阶段(准备/判定/摸牌/弃牌)立即结束,推进到下一阶段。
    // 弃牌:弃牌逻辑(弃牌 pending 或手牌未超限)完成后自动推进到回合结束阶段;
    //   此前依赖 end/超时显式调 阶段结束(弃牌),但出牌被跳过时无出牌窗口、
    //   无人点 end → 弃牌后回合卡死。
    if (next === '准备' || next === '判定' || next === '摸牌' || next === '弃牌') {
      await applyAtom(ctx.state, { type: '阶段结束', player, phase: next });
    }
  }, {  });

  // ─── 上家回合结束后 → 如果我是下一家,启动自己的回合 ───
  // 回合推进挂在 回合结束后 的 after-hook(而非 回合结束):回合结束后 是"已离开回合内"
  // 的最后时机,博图/连破等额外回合技能在其 before-hook cancel 本 atom 阻止正常推进;
  // 回合结束 的 after-hook 仅留回合结束时的清理型/触发型技能(义绝等)。
  registerAfterHook(state, skill.id, ownerId, '回合结束后', async (ctx) => {
    const finishedIndex = ctx.atom.player;
    const state = ctx.state;

    const nextIndex = findNextAlive(state, finishedIndex);
    // 不是我就跳过——只有轮到的玩家启动自己的回合
    if (nextIndex !== me) return;

    // 启动本玩家回合（含翻面跳过检查）：翻面角色整回合被跳过，
    // 不 fire 回合开始/回合结束 atom（对齐 rules/flow/game.md「回合开始前」）。
    await beginTurn(ctx.state, me);
  }, {  });

  // ─── 主动结束回合 ───
  // 合法条件:自己的出牌或弃牌阶段,且无 pending 挂起(须先回应询问)
  registerSkillAction(
    state,
    skill,
    'end',
    (state: GameState, _params: Record<string, Json>) => {
      const myTurn = state.currentPlayerIndex === ownerId;
      const inActPhase = state.phase === '出牌' || state.phase === '弃牌';
      const free = !hasBlockingPending(state);
      // 存活:当前回合角色在自己回合内阵亡后回合立即结束(出牌窗口循环的存活条件),
      // 但在回合收尾链推进之前,死者的出牌窗口可能仍被客户端拿到——与其它主动动作同口径拒绝。
      if (myTurn && inActPhase && free && state.players[ownerId]?.alive === true) return null;
      return '现在不能结束回合';
    },
    async (state: GameState, _params: Record<string, Json>) => {
      // 结束当前阶段(出牌/弃牌)→ 回合管理 hook 自动链到 弃牌→回合结束→回合结束 atom。
      // 回合收尾(清过期标记/下一玩家/回合结束 atom)已集中在 hook 的「回合结束阶段」处理,
      // 这里只需推进当前阶段即可触发整条链。
      await applyAtom(state, { type: '阶段结束', player: ownerId, phase: state.phase });
    },
  );

  // ─── 首次开局(由主公位玩家触发)───
  // 合法条件:主公位(ownerId===0 且 currentPlayerIndex===0),处于初始准备阶段,且无 pending
  registerSkillAction(
    state,
    skill,
    'start',
    (state: GameState, _params: Record<string, Json>) => {
      const isLordSeat = ownerId === 0 && state.currentPlayerIndex === 0;
      const atInitial = state.phase === '准备' && state.pendingSlots.size === 0;
      if (isLordSeat && atInitial) return null;
      return '现在不能开局';
    },
    async (state: GameState, _params: Record<string, Json>) => {
      const player = ownerId;
      await applyAtom(state, { type: '回合开始', player });
      await applyAtom(state, { type: '阶段开始', player, phase: '准备' });
      // 触发阶段结束,让阶段推进钩子跑(准备→判定→摸牌→出牌)
      await applyAtom(state, { type: '阶段结束', player, phase: '准备' });
    },
  );

}

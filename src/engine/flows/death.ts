// src/engine/flows/death.ts — 死亡结算 + 濒死求桃编排函数。
// 死亡结算编排(对齐 出牌流程重设计.md 模块 B / death.md 时机);
// 濒死求桃流程 runDyingFlow / canRescueWith 与具体技能无关(桃/酒判定 + 求桃询问循环),
// 编排归 flows;skills/系统规则.ts 只注册触发它的 after hook 与每座次 respond action。
//
// 将单 atom(击杀)模式升级为「编排函数 + 时机标记 atom」模式(与 runUseFlow /
// runDamageFlow / runDecreaseLifeFlow 一致):
//   applyAtom(亮身份牌) → applyAtom(死亡时)
//   → applyAtom(系统处理牌) → 规则包 onDeath 奖惩 → applyAtom(死亡后)
//
// 关键修复(模块 B 核心目标):断肠(移除死者凶手技能)从「系统处理牌之后」提前到
// 「死亡时」(系统处理牌之前)。原实现断肠挂在 击杀 before-hook,本就先于 apply,
// 但与系统奖惩耦合在单 atom 层级;拆分后 死亡时 为独立时机,断肠/行殇/界节命 在
// 系统处理牌弃牌前触发,语义对齐 death.md。
//
// 奖惩(反贼死→凶手摸3;忠臣被主公杀→主公弃牌)由规则包 onDeath 提供
// (身份局实现见 modes/身份局.ts;新模式可覆写/省略)。
//
// killer 传递:runDyingFlow 调用前,runDecreaseLifeFlow 已把致死来源写入
// state.localVars['死亡/killer'](伤害有来源;失去体力/减上限无来源→undefined)。
// runDyingFlow 读取该值并作为参数传入,runDeathFlow 不再读写 localVars。
import type { Card, GameState } from '../types';
import { applyAtom } from '../core/apply';
import { removePendingSlot } from '../core/notify';
import { loadRuleset } from '../rules/registry';
import { BUQU_ALIVE_KEY, DEATH_KILLER_KEY, QIUTAO_SAVED_KEY } from '../rules/vars-keys';
import { pollSeats } from '../util/skillRuntime';
import { TIMEOUT_SEC } from '../util/timeouts';

/** 死亡结算编排函数——对齐 death.md 时机。
 *
 *  时机1 亮身份牌:揭示身份(view 层;所有视角可见)
 *  时机2 死亡时:行殇(摸牌)/断肠(移除凶手技能)/界节命(临终摸弃)——系统处理牌之前
 *  时机3 系统处理牌:弃手牌+装备入弃牌堆 + alive=false(原 击杀.apply 逻辑)
 *  奖惩:反贼死→凶手摸3;忠臣被主公杀→主公弃所有牌
 *  时机4 死亡后:功獒(摸牌)/界完杀 cleanup
 *
 *  killer 为致死来源(伤害路径透传;体力致死/自杀为 undefined)。 */
export async function runDeathFlow(
  state: GameState,
  player: number,
  killer?: number,
): Promise<void> {
  // 时机1:亮身份牌(揭示身份)
  await applyAtom(state, { type: '亮身份牌', player });

  // 时机2:死亡时(行殇/断肠/界节命——在系统处理牌之前)
  await applyAtom(state, { type: '死亡时', player, killer });

  // 时机3:系统处理牌(弃手牌+装备、alive=false)
  await applyAtom(state, { type: '系统处理牌', player });

  // 时机3 之后立即清掉死亡座次的 pending 槽:alive=false 已定,死者不能再回应任何询问
  // (旧实现不清槽,契约测试/自对弈候选集只能跳过死亡座次绕开;残留阻塞槽会卡死等待方)。
  await clearDeadSeatPendingSlots(state, player);

  // 奖惩由当前模式规则包提供(身份局:反贼死→凶手摸3;忠臣被主公杀→主公弃所有牌)
  const ruleset = await loadRuleset(state.config?.mode ?? '身份局');
  await ruleset.onDeath?.(state, player, killer);

  // 时机4:死亡后(功獒/界完杀 cleanup)
  await applyAtom(state, { type: '死亡后', player, killer });
}

/** 清除死亡座次的 pending 槽(死亡流程内、alive=false 之后调用)。
 *   - 进行中的操作(slot 已被 dispatch 暂停/认领:死者自己动作的 execute 尚未结束,典型=出牌
 *     阶段的出牌窗口槽):只从 pendingSlots 摘除、不 resolve——该次 dispatch 的 cleanupSlot
 *     在 execute 结束时 resolve 等待方(出牌窗口循环醒来按存活判据收尾);提前 resolve 会在
 *     死亡流程中途重入回合推进。
 *   - 仍在等待回应的槽(未被认领):立即触发其超时路径,让等待方按「无人回应」继续。 */
async function clearDeadSeatPendingSlots(state: GameState, player: number): Promise<void> {
  for (const [key, slot] of [...state.pendingSlots.entries()]) {
    if (key !== player) continue;
    if (slot.isPaused || slot.isClaimed) {
      removePendingSlot(state, slot, key);
    } else {
      await slot._fireTimeoutNow?.();
    }
  }
}

/** 求桃救援牌判定(字面牌):桃任何人可用;酒仅自救(dyingIdx===playerIdx)。
 *
 *  仅判定手牌中的字面 桃/酒。转化型救援技能(急救/蛊惑/界龙胆 等)不在此判定——
 *  它们在 onInit 经 declareAlternativeResponse 声明替代回应能力,由 hasAlternativeResponse
 *  在 preResolve 阶段门控(确保持转化牌的玩家也能看到求桃窗口,不被误判 silent/skip)。
 *
 *  engine 侧 cardFilter;前端通过 respondFor='桃/求桃' 的 respond action 重建同等语义。 */
export function canRescueWith(
  state: GameState,
  playerIdx: number,
  dyingIdx: number,
): (card: Card) => boolean {
  const isSelf = playerIdx === dyingIdx;
  return (card) => {
    if (card.name === '桃') return true; // 桃:任何人可用救援
    if (card.name === '酒' && isSelf) return true; // 酒:仅自救(濒死时酒当桃)
    return false;
  };
}

/**
 * 濒死求桃流程(模块 C 修正,对齐 neardeath.md):
 *   1. applyAtom(陷入濒死)——系统通知,触发不屈/涅槃/伏枥/仁心等救援技 after-hook。
 *   2. 不屈存活检查——命中则濒死已化解,跳过求桃与死亡。
 *   3. applyAtom(进入濒死状态时)——补益/随势① 独立时机(先于求桃,可能直接回血化解)。
 *   4. 求桃循环:从当前回合角色起,逆时针询问每个存活玩家(pollSeats);被救仍濒死则重置
 *      起点为当前响应者并重新逆时针。是否有人出桃读 请求回应 的返回值 result;救援是否
 *      生效仍以 localVars[QIUTAO_SAVED_KEY] 为准(理由见循环内注释)。
 *   5. 仍濒死 → runDeathFlow(target, killer)。
 *
 * 关键修正(对比旧实现):
 *   - 起点:从濒死玩家 → 当前回合角色(state.currentPlayerIndex)。
 *   - 方向:顺时针(targetIdx+i) → 逆时针(startIdx-i+n)。
 *   - 新增时机:进入濒死状态时(补益/随势①)。
 */
export async function runDyingFlow(state: GameState, targetIdx: number): Promise<void> {
  await applyAtom(state, { type: '陷入濒死', target: targetIdx });

  // 不屈(周泰·锁定技):陷入濒死 after-hook 翻创牌判定,点数不重复时回复至1体力并设存活标记。
  // 命中则濒死已化解——跳过求桃循环与击杀。
  if (state.localVars[BUQU_ALIVE_KEY] === targetIdx) {
    delete state.localVars[BUQU_ALIVE_KEY];
    return;
  }

  // 新增时机:进入濒死状态时(补益/随势①)。先于求桃,补益等技能可能直接回血化解。
  await applyAtom(state, { type: '进入濒死状态时', target: targetIdx });
  // 进入濒死状态时 的 after-hook(如补益)可能已把 target 救活——检查后提前退出。
  if (state.players[targetIdx].health > 0) return;

  // 求桃循环:从当前回合角色起逆时针询问每个存活玩家(一轮内每人至多问一次);
  // 有人出桃但仍濒死 → 以该响应者为新起点重开一轮(pollSeats 的 number 返回值)。
  // 「有人出桃」判据 = 请求回应 的返回值 result 非 null(respond execute 成功:
  // 桃/酒/急救/界醇醪 等 respond action 经 dispatch 回应路径都会带回 params)。
  // 但救援是否生效仍须看 localVars[QIUTAO_SAVED_KEY]:蛊惑 声明桃救援被质疑证伪时
  // respond 同样成功却不置该键(且该键由 桃/酒/急救/界醇醪/蛊惑 的 respond 写入,
  // 救援 的 回复体力 hook 也靠它识别「处于求桃场景」,那些文件不在本轮迁移范围)。
  await pollSeats(state, {
    canAsk: (playerIdx) => state.players[playerIdx].alive,
    ask: async (playerIdx) => {
      // 对应原 while(health <= 0):询问间隙若已被非回应路径救活(如技能直接回血)则不再问。
      if (state.players[targetIdx].health > 0) return 'stop';

      const response = await applyAtom(state, {
        type: '请求回应',
        requestType: '桃/求桃',
        target: playerIdx,
        prompt: {
          type: 'useCard',
          title: `${state.players[targetIdx].name} 濒死,使用桃/酒救援`,
          cardFilter: { filter: canRescueWith(state, playerIdx, targetIdx), min: 1, max: 1 },
        },
        timeout: TIMEOUT_SEC.cardResponse,
      });

      if (response?.result == null) return 'next'; // 无人回应(超时/跳过)→ 问下一位
      if (state.localVars[QIUTAO_SAVED_KEY] !== true) return 'next'; // 回应了但救援未生效

      await applyAtom(state, {
        type: '回复体力',
        target: targetIdx,
        amount: 1,
        source: playerIdx,
      });
      delete state.localVars[QIUTAO_SAVED_KEY];

      if (state.players[targetIdx].health > 0) return 'stop'; // 救活了
      // 仍濒死 → 重置起点为当前响应者,重新逆时针(当前响应者本身不再被问,下一轮从
      // 其逆时针下一位开始)。
      return playerIdx;
    },
  });

  if (state.players[targetIdx].health <= 0) {
    // 死亡流程拆分(模块 B):runDeathFlow 编排 4 时机(亮身份牌/死亡时/
    // 系统处理牌/死亡后),奖惩内联其中。killer 来自 runDecreaseLifeFlow 写入的
    // localVars(伤害有来源;体力致死无来源→undefined),消费后清除避免残留。
    const killer = state.localVars[DEATH_KILLER_KEY] as number | undefined;
    delete state.localVars[DEATH_KILLER_KEY];
    await runDeathFlow(state, targetIdx, killer);
  }
}

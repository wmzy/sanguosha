// src/engine/flows/use-card.ts — 使用事件的结算编排(对齐 use.md)。
//
// runUseFlow / runSettlementPhase / resumeDelayedSettlement / chargeOnSettle 是与具体技能
// 无关的流程:武将技能(逼杀/视为使用)、卡牌层都要复用它,留在 skills 层会迫使其它层反向
// 依赖技能模块,故归 flows。「使用牌」技能模块(skills/cards/use-card.ts)只保留逐卡名
// use action 注册与卡牌全局钩子,并从这里 import 流程。
// CardEffect 定义在 types/card-effect.ts,注册表容器在 flows/card-effect-registry.ts(注册入口在 skills/cards/index.ts)。

import type { CardEffect, CancellableBy, GameState, SettlementFrame } from '../types';
import { applyAtom } from '../core/apply';
import { discardProcessingCard } from '../core/processing-zone';
import { frameCards, isCancelled, popFrame, pushFrame, setFrameCancelled, topFrame } from '../core/frame';
import { promptCancel } from './cancel';
import { getCardEffect, requireCardEffect } from './card-effect-registry';

/**
 * 使用结算中：逐目标执行（use.md 使用结算中）。
 *
 *   检测有效性 → 询问抵消（闪/无懈）→ 检查标记 → 生效时 → 生效后[resolve]
 *
 * 完全通用，不区分牌类型。闪/无懈的抵消通过「已抵消」标记实现：
 *   响应牌在询问抵消的回应处理中设置标记（见闪/无懈 skill）。
 *   此处只检查标记 → 已抵消则发出被抵消 atom（武器技介入）→ 跳过 resolve。
 */
async function runSettlementPhase(
  state: GameState,
  effect: CardEffect,
  source: number,
  target: number,
  cardId: string,
  targetIndex: number,
  skipWuxie = false,
): Promise<void> {
  // (1) 使用结算开始时：检测有效性（仁器/享乐 before-hook 可 cancel → 跳过）
  const valid = await applyAtom(state, { type: '检测有效性', source, target, cardId });
  if (!valid) return;

  // 无效效果目标（如桃园结义对满血角色）：不询问抵消，不结算
  if (effect.hasEffect && !effect.hasEffect(state, target)) return;

  // 重置栈顶帧的抵消状态（多目标锦囊每个目标独立结算）
  const settleFrame = topFrame(state);
  await setFrameCancelled(state, settleFrame, false);

  // 统一询问抵消（闪/无懈可击）。
  // cancelledBy 声明始终生效（杀={闪}, 延时锦囊={无懈}）；
  // 未声明时锦囊牌自动推导为 { 无懈可击, broadcast }，但虚拟使用（virtual）跳过（无实体牌）。
  {
    const card = state.cardMap[cardId];
    const autoCancellable: CancellableBy | undefined =
      !skipWuxie && card?.type === '锦囊牌'
        ? { cardName: '无懈可击', broadcast: true }
        : undefined;
    const cancellable = effect.cancelledBy ?? autoCancellable;
    if (cancellable) {
      await promptCancel(state, cancellable, source, target);
    }
  }

  // 检查栈顶帧是否被抵消
  if (isCancelled(state, cardId, target)) {
    // 被抵消 atom：触发武器技（贯石斧强命 / 青龙追杀）
    await applyAtom(state, { type: '被抵消', source, target, cardId });
    // 武器技可能逆转（贯石斧弃牌强命 → 清除帧 cancelled）→ 重新检查
    if (isCancelled(state, cardId, target)) return; // 仍被抵消，跳过 resolve
  }

  // (2) 生效时：若此牌未被抵消，确定将会生效（谦逊等）
  await applyAtom(state, { type: '生效时', source, target, cardId });

  // (3) 生效后：执行此牌的效果
  await applyAtom(state, { type: '生效后', source, target, cardId });
  await effect.resolve({ state, source, target, cardId, targetIndex });
}

/** runUseFlow 的选项。 */
export interface RunUseFlowOpts {
  /** 虚拟使用（视为使用，无实体牌）：
   *  跳过"手牌→处理区"和"处理区→弃牌堆"的牌移动。
   *  其余时机 atom（选择目标时/使用时/指定目标/成为目标/...）全部正常触发，
   *  保证事件一致。调用方负责创建/清理虚拟卡 cardMap 条目。 */
  virtual?: boolean;
  /** 跳过抵消询问（如界看破转化的无懈不可被响应）。 */
  skipCancelQuery?: boolean;
  /** 结算后、popFrame 前的回调（保持帧作用域，五谷丰登.onSettle 的清理依赖 frameCards）。
   *  调用方按需传入：需计费时用 chargeOnSettle 构造。 */
  onSettle?: () => Promise<void>;
}

/** 声明/结算阶段逐目标循环的公共守卫迭代器：每轮迭代重读帧参数
 *  （resolvedTargets/skippedTargets——「成为目标」before-hook 如流离可能经
 *  帧参数赋值 中途改写，不能在循环外预展开），逐座次过 存活/skipped 过滤。
 *  yield { index, target }：index 为 targets 数组原始序号（结算的 targetIndex 取它）。
 *  skipSkipped=true 对应 指定目标后/成为目标后/结算 循环跳过被取消目标；
 *  「成为目标」循环自身不做 skipped 过滤（它正是 skippedTargets 的生产者）。 */
function* eachActiveTarget(
  state: GameState,
  frame: SettlementFrame,
  targets: number[],
  opts: { skipSkipped?: boolean } = {},
): Generator<{ index: number; target: number }> {
  for (let i = 0; i < targets.length; i++) {
    const resolved = (frame.params.resolvedTargets as number[]) ?? targets;
    const target = resolved[i];
    if (!state.players[target]?.alive) continue;
    if (opts.skipSkipped && (frame.params.skippedTargets as number[]).includes(target)) continue;
    yield { index: i, target };
  }
}

/**
 * runUseFlow：编排使用事件的完整结算流程（文档 use.md）。
 *
 * 整个流程包裹在 pushFrame / popFrame 中（popFrame 在 finally 块调用，异常安全）。
 * 目标列表从帧 params.resolvedTargets 读取（流离等技能可能修改），fallback 到传入 targets。
 *
 * @param state     游戏状态
 * @param source    使用者
 * @param cardId    实体牌 id（须在手牌中）；虚拟使用时为虚拟卡 id（须已写入 cardMap）
 * @param targets   目标列表
 * @param cardName  牌名（查 CardEffect 注册表）
 * @param opts      可选：virtual=true 虚拟使用模式
 */
export async function runUseFlow(
  state: GameState,
  source: number,
  cardId: string,
  targets: number[],
  cardName: string,
  opts?: RunUseFlowOpts,
): Promise<void> {
  const effect = requireCardEffect(cardName);

  // ── 使用结算前（声明阶段）──
  // skippedTargets：声明阶段「成为目标」被 cancel（空城/帷幕）的目标集合。
  // 后续变更必须经帧参数赋值同步,不能依赖入栈事件共享数组引用。
  const frame = await pushFrame(state, cardName, source, {
    cardId,
    targets: [...targets], // 保持与旧 pushFrame({ ...params }) 的兼容性（界谦逊等读 frame.params.targets）
    resolvedTargets: [...targets],
    skippedTargets: [],
  });

  try {
    // 时机1：选择目标时（转化技 before-hook 可替换牌）
    await applyAtom(state, { type: '选择目标时', source, cardId, targets });

    // 声明前置牌移动：手牌 → 处理区（effect/delayed/普通三分支同一移动，统一前置；
    //   虚拟使用无实体牌，跳过。延迟类锦囊的「添加延时锦囊（置入判定区）」仍推迟到
    //   「成为目标」之后，使帷幕/空城等 before-hook 有机会先取消非法目标）。
    if (!opts?.virtual) {
      await applyAtom(state, {
        type: '移动牌',
        cardId,
        from: { zone: '手牌', player: source },
        to: { zone: '处理区' },
      });
    }

    // effect kind（闪/无懈）：目标是当前生效中的效果，无玩家目标。
    // 跳过目标声明循环，但保留牌移动（手牌→处理区→弃牌堆）和完整 settlement phase。
    // resolve 中设下层帧 cancelled=true。skipWuxie=opts.virtual（虚拟使用不询问抵消）。
    if (effect.target.kind === 'effect') {
      await applyAtom(state, { type: '使用时', source, cardId });
      // eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing -- 布尔 OR 语义:false || true 必须为 true,?? 会误返回 false
      await runSettlementPhase(state, effect, source, source, cardId, 0, opts?.virtual || opts?.skipCancelQuery);
      // ── 使用结算后：使用结算结束后时机（use.md 使用结算后）──
      // Ⅰ. 若使用的不是装备牌，将处理区里此牌置入弃牌堆
      if (!opts?.virtual && frameCards(state).includes(cardId)) {
        await discardProcessingCard(state, cardId);
      }
      // Ⅱ. 使用结算结束后时机（奔袭① after-hook）
      await applyAtom(state, { type: '使用结算结束后', source, cardId });
      return;
    }

    // 时机2：使用时（集智/强识 after-hook 摸牌）
    await applyAtom(state, { type: '使用时', source, cardId });

    // 声明阶段：逐目标 指定目标
    for (const target of targets) {
      await applyAtom(state, { type: '指定目标', source, target, cardId });
    }

    // 声明阶段：逐目标 成为目标（空城/帷幕 before-hook 可 cancel → false = 标记跳过该目标）
    //   cancel 的目标记录到 frame.params.skippedTargets，后续 指定目标后/成为目标后/结算 循环统一跳过。
    //   逐时机跨所有目标：所有目标的「成为目标」先全部完成，再进入下一时机。
    for (const { target } of eachActiveTarget(state, frame, targets)) {
      const becameTarget = await applyAtom(state, {
        type: '成为目标',
        source,
        target,
        cardId,
      });
      if (!becameTarget) {
        await applyAtom(state, {
          type: '帧参数赋值',
          frameIndex: state.settlementStack.indexOf(frame),
          key: 'skippedTargets',
          value: [...(frame.params.skippedTargets as number[]), target],
        });
      }
    }

    // 延迟类锦囊：「成为目标」判定通过后，置入未被取消目标的判定区（处理区→判定区→弃牌堆）。
    //   添加延时锦囊 必须在「成为目标」之后，使帷幕/空城 before-hook 已有机会取消非法目标；
    //   被取消的目标（skippedTargets）跳过——其判定区不会被放入延时锦囊。
    if (effect.delayed) {
      const resolved = (frame.params.resolvedTargets as number[]) ?? targets;
      const trickCard = state.cardMap[cardId];
      for (const target of resolved) {
        if ((frame.params.skippedTargets as number[]).includes(target)) continue;
        await applyAtom(state, {
          type: '添加延时锦囊',
          player: target,
          trick: { name: cardName, source, card: trickCard },
        });
      }
      // 虚拟使用无实体牌，跳过牌移动
      if (!opts?.virtual) {
        await discardProcessingCard(state, cardId);
      }
    }

    // 声明阶段：逐目标 指定目标后（铁骑/烈弓/无双①/肉林① after-hook）
    for (const { target } of eachActiveTarget(state, frame, targets, { skipSkipped: true })) {
      await applyAtom(state, { type: '指定目标后', source, target, cardId });
    }

    // 声明阶段：逐目标 成为目标后（贞烈/啖酪/无双②/肉林② after-hook）
    for (const { target } of eachActiveTarget(state, frame, targets, { skipSkipped: true })) {
      await applyAtom(state, { type: '成为目标后', source, target, cardId });
    }

    // ── 使用结算中：逐目标完整结算 ──
    //   延迟类锦囊不走结算循环（延迟到判定阶段 resumeDelayedSettlement 恢复），
    //   但上方声明阶段的 4 个时机已对延时锦囊执行（对齐 use.md 声明阶段）。
    //   被取消的目标（skippedTargets）跳过结算。
    if (!effect.delayed) {
      for (const { index, target } of eachActiveTarget(state, frame, targets, {
        skipSkipped: true,
      })) {
        // 使用结算中：检测有效性 → 询问抵消 → 生效时 → 生效后[resolve]
        await runSettlementPhase(state, effect, source, target, cardId, index, opts?.virtual);
      }
    }

    // ── 使用结算后：使用结算结束后时机（use.md 使用结算后）──
    // Ⅰ. 若使用的不是装备牌，将处理区里此牌置入弃牌堆（装备牌已装备不在处理区；虚拟使用无实体牌）
    if (!opts?.virtual && frameCards(state).includes(cardId)) {
      await discardProcessingCard(state, cardId);
    }
    // Ⅱ. 使用结算结束后时机（奔袭① after-hook）
    //   延时锦囊的结算中延迟到判定阶段（resumeDelayedSettlement），其使用结算尚未结束，
    //   故使用时不触发本时机。
    if (!effect.delayed) {
      await applyAtom(state, { type: '使用结算结束后', source, cardId });
    }
    // onSettle 回调：在 popFrame 前执行，保持帧作用域（五谷丰登.onSettle 的清理依赖
    // frameCards）。是否执行由调用方 useCard 通过 opts.onSettle 决定（runUseFlow 自身不再
    // 绑定 effect.onSettle）。
    if (opts?.onSettle) {
      await opts.onSettle();
    }
  } finally {
    // 异常安全：保证牌不滞留处理区 + 帧弹出（虚拟牌不在处理区，includes 为 false 自动跳过）
    if (frameCards(state).includes(cardId)) {
      await discardProcessingCard(state, cardId);
    }
    await popFrame(state);
  }
}

/**
 * 恢复延迟类锦囊的使用结算中（判定阶段触发）。
 *
 * 延迟类锦囊的 runUseFlow 在使用结算前（成为目标后）暂停，
 * 牌已置入判定区。判定阶段恢复时调用此函数走完使用结算中：
 *   检测有效性 → 询问抵消（无懈）→ 生效时 → 生效后[resolve:判定+效果]
 *
 * 被无懈抵消 → frame.cancelled=true → 跳过 resolve → 调用方移除延时锦囊。
 */
export async function resumeDelayedSettlement(
  state: GameState,
  source: number,
  target: number,
  cardName: string,
  cardId: string,
): Promise<boolean> {
  const effect = requireCardEffect(cardName);
  const frame = await pushFrame(state, cardName, source, {
    cardId,
    targets: [target],
    resolvedTargets: [target],
  });
  try {
    // skipWuxie=false：延时锦囊是锦囊牌，runSettlementPhase 自动推导 cancelledBy={无懈可击}
    await runSettlementPhase(state, effect, source, target, cardId, 0, false);
    return frame.cancelled;
  } finally {
    await popFrame(state);
  }
}

/** 构造 runUseFlow 的 onSettle 回调：使用结算完成后计费（杀的出杀次数累加等）。
 *  仅当 CardEffect 声明了 onSettle 且非延时锦囊时才计费；无可计费项时返回 undefined。
 *
 *  合法性校验不在本助手职责内——由各调用方自行负责：
 *    - 主动使用：use action 的 validate（validateCardUse mode='play'）
 *    - 逼杀/代杀：各 skill 的 respond.validate（攻击范围/必含目标/禁出牌等）
 *  调用方校验通过后直接调 runUseFlow，需要计费时传入本助手构造的回调。 */
export function chargeOnSettle(
  state: GameState,
  source: number,
  cardId: string,
): (() => Promise<void>) | undefined {
  const cardName = state.cardMap[cardId]?.name;
  if (!cardName) return undefined;
  const eff = getCardEffect(cardName);
  if (!eff?.onSettle || eff.delayed) return undefined;
  return () => eff.onSettle!(state, source, cardId);
}

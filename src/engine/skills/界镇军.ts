// 界镇军(界于禁·魏·主动技,OL 界限突破 hero/756 逐字):
//   准备阶段,你可以弃置一名角色X张牌(X为其手牌数减体力值且至少为1),
//   然后选择一项:
//     1.你弃置与其中非装备牌数等量张牌;
//     2.结束阶段,其摸与其中非装备牌数等量张牌。
//
// 与标版镇军差异:
//   - 标版选项2:"其摸与其中非装备牌数等量张牌"(立即摸牌)
//   - 界版选项2:"结束阶段,其摸..."(延迟到自己结束阶段才摸)
//   其余完全一致。由于标版镇军尚未实现,直接独立创建界版文件。
//
// 流程(主动技,准备阶段触发,每回合一次):
//   阶段开始(准备) after-hook → 询问发动 → 选目标 → 逐张盲选X张目标牌弃置
//     → 数其中非装备牌数N → 选1或2:
//       1. 选N张自己手牌弃置
//       2. 记录延迟摸牌条目 → 阶段开始(回合结束) after-hook 消费,目标摸N张
//
// 选牌信息分级:目标手牌是暗牌,盲选只下发手牌张数(handIndex 按顺序快照解析);
//   目标装备为明牌(下发 cardId)。不向使用者下发目标手牌 cardId——经
//   flows/pick-card-panel 的 askPickTargetCardMany 逐张弹 pickTargetCard 面板。
//
// 限制与边界:
//   - X = max(target.hand.length - target.health, 1)
//   - 目标总牌数(手牌+装备)须 ≥ X 才能被选(否则无法弃置X张)
//   - 选项1须 ownerId 手牌数 ≥ N(否则只能选选项2)
//   - 选项2延迟到 ownerId 结束阶段(同一回合内,turn.vars 天然在「回合结束」清空)
//   - N=0 时两选项都"等量0张",无副作用;选项1允许 owner 跳过弃牌,选项2目标摸0张
//
// 跨 atom 通信:
//   - turn.vars['界镇军/usedThisTurn']:本回合是否已发动(由「回合结束」atom 自动清空)
//   - turn.vars['界镇军/deferDraw']:延迟摸牌条目 {target, count},由结束阶段 hook 消费
//   - 各询问结果全部读取等待型 atom 返回值 result,respond validate 按 pending prompt
//     形状(选项/剩余装备/手牌数)校验,不经 state.localVars 中继
//
// 命名:文件名/loader key/character skill name 均为 '界镇军'(避开标镇军冲突);
//   内部 Skill.name = '镇军'(OL 官方技能名,玩家可见)。
import type {
  FrontendAPI,
  GameState,
  GameView,
  Json,
  Skill,
} from '../types';
import { getHealthValue } from '../types';
import { applyAtom } from '../core/apply'
import { popFrame, pushFrame } from '../core/frame';
import { registerAction, registerAfterHook } from '../core/skill';
import type { SkillModule } from '../types';
import { askConfirm, defineConfirmAction, optionOf, requireRequestType } from '../util/skillRuntime';
import { totalCardCount, equipmentCardIds } from '../util/player-query';
import { TIMEOUT_SEC } from '../util/timeouts';
import { askPickTargetCardMany } from '../flows/pick-card-panel';

const SKILL_ID = '界镇军';
const DISPLAY_NAME = '镇军';

/** 本回合是否已发动界镇军(后缀 /usedThisTurn → 「回合结束」atom 自动清空) */
const USED_KEY = `${SKILL_ID}/usedThisTurn`;
/** 延迟摸牌条目 {target, count},结束阶段消费(随 turn.vars 清空) */
const DEFER_KEY = `${SKILL_ID}/deferDraw`;

/** 询问 requestTypes */
const RT_ASK_USE = `${SKILL_ID}/askUse`; // 发动?
const RT_ASK_TARGET = `${SKILL_ID}/askTarget`; // 选目标
const RT_ASK_CARDS = `${SKILL_ID}/askCards`; // 逐张盲选目标 X 张牌
const RT_ASK_OPTION = `${SKILL_ID}/askOption`; // 选选项 1 或 2
const RT_ASK_OWN = `${SKILL_ID}/askOwn`; // 选自己 N 张手牌弃置(选项1)

/** 响应参数里的目标座次:{target:number} 或 {targets:[number]} */
function parseTargetParam(params: Record<string, Json> | null | undefined): number | undefined {
  if (!params) return undefined;
  if (typeof params.target === 'number') return params.target;
  const targets = params.targets;
  if (Array.isArray(targets) && typeof targets[0] === 'number') return targets[0];
  return undefined;
}

/** respond validate 读取的 pending prompt 形状 */
interface ZhunPendingPrompt {
  type?: string;
  options?: Array<{ value?: string }>;
  equipment?: Array<{ cardId?: string }>;
  handCount?: number;
  minTotal?: number;
  maxTotal?: number;
}

export function createSkill(id: string, ownerId: number): Skill {
  return {
    id,
    ownerId,
    name: DISPLAY_NAME,
    description:
      '准备阶段,弃置一名角色X张牌(X为其手牌数减体力值且至少为1),然后选择:1.你弃置等量非装备牌数的牌;2.结束阶段其摸等量非装备牌数的牌',
  };
}

/** 计算镇军 X 值:target.hand.length - target.health,最小 1 */
function computeX(target: { hand: string[]; health: number }): number {
  return Math.max(1, target.hand.length - getHealthValue(target));
}

/** 目标牌中非装备牌数(即手牌数,因为目标牌来源只能是手牌或装备区) */
function countNonEquipment(state: GameState, target: number, cardIds: string[]): number {
  const equipSet = new Set(equipmentCardIds(state.players[target]));
  return cardIds.filter((id) => !equipSet.has(id)).length;
}

export function onInit(skill: Skill, state: GameState) {
  const ownerId = skill.ownerId;

  // ── respond:统一处理四种询问(发动/选目标/选牌/选项/选自己牌) ──
  registerAction(
    state,
    skill.id,
    ownerId,
    'respond',
    (st: GameState, params: Record<string, Json>): string | null => {
      const check = requireRequestType(
        st,
        ownerId,
        [RT_ASK_USE, RT_ASK_TARGET, RT_ASK_CARDS, RT_ASK_OPTION, RT_ASK_OWN],
        { mismatchError: '当前不是界镇军回应' },
      );
      if (check.error) return check.error;
      const rt = check.requestType;

      if (rt === RT_ASK_USE) {
        // choice=true/false
        return null;
      }
      const slot = st.pendingSlots.get(ownerId);
      const prompt = (slot?.atom as { prompt?: ZhunPendingPrompt } | undefined)?.prompt;

      if (rt === RT_ASK_TARGET) {
        // {target: number} 或 {targets: [number]};目标须合法(非自己、存活、总牌数≥X)
        if (prompt?.type !== 'choosePlayer') return '询问上下文异常';
        const t = parseTargetParam(params);
        if (t === undefined) return '需要选择目标';
        if (t === ownerId) return '不能选择自己';
        const targetPlayer = st.players[t];
        if (!targetPlayer?.alive) return '目标不存在或已阵亡';
        const x = computeX(targetPlayer);
        if (totalCardCount(targetPlayer) < x) return `目标牌数不足 ${x} 张`;
        return null;
      }
      if (rt === RT_ASK_CARDS) {
        // 单张盲选:装备 {zone:'equipment',cardId} / 手牌 {zone:'hand',handIndex}
        if (prompt?.type !== 'pickTargetCard') return '询问上下文异常';
        if (params.zone === 'equipment') {
          if (typeof params.cardId !== 'string') return '需要选择一张装备牌';
          if (!(prompt.equipment ?? []).some((e) => e.cardId === params.cardId)) {
            return '牌不在目标装备区';
          }
          return null;
        }
        if (params.zone === 'hand') {
          const handIndex = params.handIndex;
          if (typeof handIndex !== 'number' || !Number.isInteger(handIndex) || handIndex < 0) {
            return '手牌位置不合法';
          }
          if (handIndex >= (prompt.handCount ?? 0)) return '手牌位置超出范围';
          return null;
        }
        return '需要选择手牌或装备牌';
      }
      if (rt === RT_ASK_OPTION) {
        // 选项 1 self / 选项 2 defer(选项列表由 pending prompt 限定合法性)
        if (prompt?.type !== 'chooseOption') return '询问上下文异常';
        const opt = params.option;
        if (typeof opt !== 'string') return '需要选择一项';
        if (!(prompt.options ?? []).some((o) => o.value === opt)) return '无效的选项';
        return null;
      }
      // RT_ASK_OWN: {cardIds: string[]},长度=N,均在自己手牌
      if (prompt?.type !== 'distribute') return '询问上下文异常';
      const cardIds = params.cardIds;
      if (!Array.isArray(cardIds)) return '需要选择牌';
      const need = typeof prompt.minTotal === 'number' ? prompt.minTotal : prompt.maxTotal;
      if (typeof need !== 'number') return '询问上下文异常';
      const self = st.players[ownerId];
      if (!self) return '玩家不存在';
      for (const id of cardIds) {
        if (typeof id !== 'string') return 'cardIds 必须为字符串数组';
        if (!self.hand.includes(id)) return '牌不在自己手牌中';
      }
      if (cardIds.length !== need) return `需要选择 ${need} 张牌`;
      if (new Set(cardIds).size !== cardIds.length) return '不能重复选牌';
      return null;
    },
    async () => {},
  );

  // ── 准备阶段 after-hook:界镇军主流程 ──
  registerAfterHook(state, skill.id, ownerId, '阶段开始', async (ctx) => {
    const atom = ctx.atom;
    if (atom.phase !== '准备') return;
    if (atom.player !== ownerId) return;
    if (ctx.state.currentPlayerIndex !== ownerId) return;
    const self = ctx.state.players[ownerId];
    if (!self?.alive) return;
    // 本回合已用过 → 跳过
    if (ctx.state.turn.vars[USED_KEY]) return;

    // 至少一名其他角色有牌(手牌+装备)才能发动
    const hasValidTarget = ctx.state.players.some(
      (p, i) => i !== ownerId && p.alive && totalCardCount(p) > 0,
    );
    if (!hasValidTarget) return;

    await pushFrame(ctx.state, SKILL_ID, ownerId, {});

    // 标记本回合已用(防 dispatch 重入)
    ctx.state.turn.vars[USED_KEY] = true;

    try {
      // ── 1. 询问发动 ──
      const useConfirmed = await askConfirm(ctx.state, RT_ASK_USE, ownerId, {
        title: '是否发动镇军?(弃置一名角色X张牌,X为其手牌数减体力值且至少为1)',
        confirmLabel: '发动',
        cancelLabel: '不发动',
        defaultChoice: false,
        timeout: TIMEOUT_SEC.skillDecision,
      });
      if (useConfirmed !== true) {
        // 不发动 → 撤销 USED 标记,允许后续触发(虽然准备阶段不会再触发)
        delete ctx.state.turn.vars[USED_KEY];
        return;
      }

      // ── 2. 询问选目标(有牌且总牌数≥X 才合法)──
      const targetResponse = await applyAtom(ctx.state, {
        type: '请求回应',
        requestType: RT_ASK_TARGET,
        target: ownerId,
        prompt: {
          type: 'choosePlayer',
          title: '镇军:选择一名角色(弃置其X张牌,X为其手牌数减体力值且至少为1)',
          min: 1,
          max: 1,
          filter: (_view: GameView, target: number) => {
            if (target === ownerId) return false;
            const p = ctx.state.players[target];
            if (!p?.alive) return false;
            const x = computeX(p);
            return totalCardCount(p) >= x;
          },
        },
        timeout: TIMEOUT_SEC.selectCardOrTarget,
      });

      const target = parseTargetParam(targetResponse?.result);
      if (target === undefined || target === ownerId) {
        // 未选到有效目标 → 撤销 USED
        delete ctx.state.turn.vars[USED_KEY];
        return;
      }
      const targetPlayer = ctx.state.players[target];
      if (!targetPlayer?.alive) {
        delete ctx.state.turn.vars[USED_KEY];
        return;
      }
      const X = computeX(targetPlayer);
      if (totalCardCount(targetPlayer) < X) {
        delete ctx.state.turn.vars[USED_KEY];
        return;
      }

      // ── 3. 逐张盲选 X 张目标牌(手牌只给位置,装备明牌)──
      const picked = await askPickTargetCardMany(ctx.state, ownerId, target, targetPlayer, {
        requestType: RT_ASK_CARDS,
        title: `镇军:选择 ${targetPlayer.name} 的牌弃置(可从手牌或装备区)`,
        count: X,
      });
      if (picked?.length !== X) {
        // 超时/退出/中途无效 → 整技能放弃,不部分弃牌
        delete ctx.state.turn.vars[USED_KEY];
        return;
      }

      // 数其中非装备牌数 N
      const N = countNonEquipment(ctx.state, target, picked);

      // 弃置目标的 X 张牌
      await applyAtom(ctx.state, { type: '弃置', player: target, cardIds: picked });

      // ── 4. 询问选选项 ──
      const myHandCount = ctx.state.players[ownerId].hand.length;
      const canOption1 = myHandCount >= N;
      const optionResponse = await applyAtom(ctx.state, {
        type: '请求回应',
        requestType: RT_ASK_OPTION,
        target: ownerId,
        prompt: {
          type: 'chooseOption',
          title:
            N === 0
              ? '镇军:其中无非装备牌,两选项均无额外效果'
              : canOption1
                ? `镇军:选项1(你弃置 ${N} 张手牌) 还是 选项2(结束阶段 ${targetPlayer.name} 摸 ${N} 张)?`
                : `镇军:手牌不足 ${N} 张,只能选选项2(结束阶段 ${targetPlayer.name} 摸 ${N} 张)`,
          options: canOption1
            ? [
                { value: 'self', label: `选项1:弃置 ${N} 张手牌` },
                { value: 'defer', label: `选项2:结束阶段 ${targetPlayer.name} 摸 ${N} 张` },
              ]
            : [{ value: 'defer', label: `选项2:结束阶段 ${targetPlayer.name} 摸 ${N} 张` }],
        },
        timeout: TIMEOUT_SEC.selectCardOrTarget,
      });

      const option = optionOf(optionResponse?.result ?? undefined);
      // 手牌不足/超时无回应时走选项2(保持原 confirm 超时默认 defer 的语义)
      const useOption: 'self' | 'defer' =
        option === 'self' && canOption1 ? 'self' : 'defer';

      if (useOption === 'self') {
        // ── 选项1:你弃置 N 张手牌 ──
        if (N > 0) {
          const ownResponse = await applyAtom(ctx.state, {
            type: '请求回应',
            requestType: RT_ASK_OWN,
            target: ownerId,
            prompt: {
              type: 'distribute',
              mode: 'select',
              title: `镇军:选择你自己的 ${N} 张手牌弃置`,
              source: 'hand',
              minTotal: N,
              maxTotal: N,
            },
            timeout: TIMEOUT_SEC.respondDefault,
          });
          const ownRaw = ownResponse?.result?.cardIds;
          const ownIds = Array.isArray(ownRaw)
            ? ownRaw.filter((id): id is string => typeof id === 'string')
            : [];
          // 超时/无回应时 ownIds 为空 → 不额外弃牌(与原行为一致)
          if (ownIds.length > 0) {
            await applyAtom(ctx.state, { type: '弃置', player: ownerId, cardIds: ownIds });
          }
        }
      } else {
        // ── 选项2:记录延迟摸牌条目 ──
        if (N > 0) {
          ctx.state.turn.vars[DEFER_KEY] = { target, count: N };
        }
      }
    } finally {
      await popFrame(ctx.state);
    }
  }, {  });

  // ── 回合结束阶段 after-hook:消费延迟摸牌 ──
  registerAfterHook(state, skill.id, ownerId, '阶段开始', async (ctx) => {
    const atom = ctx.atom;
    if (atom.phase !== '回合结束') return;
    if (atom.player !== ownerId) return;

    const defer = ctx.state.turn.vars[DEFER_KEY] as { target: number; count: number } | undefined;
    if (!defer) return;
    // 消费条目(防重复触发)
    delete ctx.state.turn.vars[DEFER_KEY];

    const target = ctx.state.players[defer.target];
    if (target?.alive) {
      await applyAtom(ctx.state, {
        type: '摸牌',
        player: defer.target,
        count: defer.count,
      });
    }
  }, {  });

}

export function onMount(_skill: Skill, api: FrontendAPI) {
  defineConfirmAction(api, 'respond', { label: DISPLAY_NAME, title: '镇军' });
}

export default { createSkill, onInit, onMount } satisfies SkillModule;

// 双雄(颜良文丑·群雄):摸牌阶段,你可以改为进行一次判定,
// 你获得判定牌且本回合可以将一张与之颜色不同的手牌当【决斗】使用。
//
// 三部分组合:
//   A) 摸牌阶段触发(before-hook on 阶段开始,镜像再起/突袭):
//        询问发动 → 进行一次判定(判定 atom, judgeType='双雄')
//        → 跳过默认摸牌(applyAtom(阶段结束, 摸牌) + return {kind:'cancel'})
//   B) 判定牌生效后 hook(judgeType='双雄'):判定牌生效后(可能经鬼才/鬼道改判),
//        玩家获得判定牌(进手牌) + 记 turn.vars['双雄/color']=判定牌颜色
//   C) 转化 action(transform,preceding 决斗.use,镜像武圣单卡转化):
//        把一张与判定牌颜色不同的手牌当【决斗】(影子卡 outputName='决斗')
//        ——五件套由 skillRuntime 转化技工厂统一实现(颜色谓词维度)
//
// 跳过默认摸牌的手法同再起/突袭/兵粮寸断:applyAtom(阶段结束, 摸牌) 把阶段
// 推进到出牌,再 return {kind:'cancel'} 取消本次 阶段开始(摸牌),使 回合管理
// 的 after-hook(自动摸2张)不再执行。
//
// 判定机制:runJudgeFlow 从牌堆顶翻一张到 frameCards 顶,经 鬼才/鬼道 改判后,
// 本技能的 判定牌生效后 hook 读到最终判定牌(仍在 frameCards 顶,runJudgeFlow 收尾
// 入弃牌堆之前)。直接读 frameCards 顶并 移动牌 到手牌(同天妒/八卦阵模式),
// 拿走后 frame 空,runJudgeFlow 收尾 splice 变 no-op。
//
// 颜色状态同步:turn.vars['双雄/color'] 由 after-hook 写入 state(后端 transform
// validate 读)。view 侧经「回合用量」atom 同步到 players[me].turnUsage['双雄/color'],
// 供前端 transform 的 activeWhen 读取(processedView 不增量维护 turn.vars);
// cardFilter 只按 actionType 声明色过滤,不依赖状态。
import type {
  Card,
  FrontendAPI,
  GameState,
  HookResult,
  Skill,
  SkillModule,
} from '../types';
import { applyAtom } from '../core/apply'
import { runJudgeFlow } from '../flows/judge';
import { skipPhase } from '../rules/skip-phase';
import { defaultPlayActive } from '../rules/action-active';
import { setTurnVarUsage } from '../rules/turn-usage';
import { SHUANGXIONG_COLOR_VIEW_KEY } from '../rules/vars-keys';
import { TRANSFORM_ACTION_PREFIX } from '../util/declaredActionType';
import { askConfirm, defineConfirmAction, mountTransformAction, registerConfirmRespond, registerJudgeCardHook, registerPhaseStartHook, registerTransformAction, type TransformActionOptions } from '../util/skillRuntime';
import { TIMEOUT_SEC } from '../util/timeouts';

const CONFIRM_RT = '双雄/confirm';
const DISPLAY_NAME = '双雄';
/** turn.vars + view.turnUsage:拼点判定牌颜色(红/黑),供后端 transform validate + 前端 activeWhen 读 */
const COLOR_KEY = SHUANGXIONG_COLOR_VIEW_KEY;
type DeclaredColor = Card['color'];
/** 声明维度 = 原料牌颜色(红/黑):每个声明色一个 `transform:<颜色>` action,
 *  客户端选牌即声明,与后端 validate 的 cardPredicate 同源。 */
const DECLARED_COLORS: readonly DeclaredColor[] = ['红', '黑'];

/** 按声明色构造转化配置:原料牌颜色 === 声明色,且与本回合判定牌颜色不同。
 *  activeWhen 同时要求「手牌存在声明色」——与枚举器 transformMaterialPool「手牌无匹配才
 *  回退装备区」的语义对齐(否则装备区同色牌会被枚举/渲染出来但 validate 只认手牌)。
 *  requireProducedUsable:产出【决斗】此刻需有合法目标(与枚举器 resolveProducedAction 同源)。 */
function transformOptionsFor(declaredColor: DeclaredColor): TransformActionOptions {
  return {
    outputName: '决斗',
    actionType: `${TRANSFORM_ACTION_PREFIX}${declaredColor}`,
    requireProducedUsable: true,
    // 核心:本回合已发动双雄(判定牌颜色已记)且原料牌颜色 === 声明色 ≠ 判定牌颜色
    cardPredicate: (s, _ownerId, cardIds) => {
      const judgeColor = s.turn.vars[COLOR_KEY] as string | undefined;
      const card = s.cardMap[cardIds[0]];
      return (
        typeof judgeColor === 'string' &&
        judgeColor !== '' &&
        judgeColor !== declaredColor &&
        !!card &&
        card.color === declaredColor
      );
    },
    invalidError: '双雄:需要一张与本回合判定牌颜色不同的手牌',
    mount: {
      label: `${DISPLAY_NAME}·${declaredColor}`,
      style: 'danger',
      prompt: {
        type: 'useCardAndTarget',
        title: `选择一张${declaredColor}色手牌当决斗使用(需与本回合判定牌颜色不同)`,
        cardFilter: { filter: (c: Card) => c.color === declaredColor, min: 1, max: 1 },
        targetFilter: { min: 1, max: 1 },
      },
      activeWhen: (ctx) => {
        if (!defaultPlayActive(ctx)) return false;
        const p = ctx.view.players[ctx.perspectiveIdx];
        if (!p?.hand) return false;
        const judgeColor = p.turnUsage?.[COLOR_KEY];
        if (typeof judgeColor !== 'string' || judgeColor === '') return false;
        if (judgeColor === declaredColor) return false;
        // 存在声明色的手牌时激活
        return p.hand.some((c) => c.color === declaredColor);
      },
    },
  };
}

export function createSkill(id: string, ownerId: number): Skill {
  return {
    id,
    ownerId,
    name: '双雄',
    description: '摸牌阶段,改为进行一次判定,获得判定牌,本回合可将与之颜色不同的手牌当决斗使用',
  };
}

export function onInit(skill: Skill, state: GameState) {
  const ownerId = skill.ownerId;

  // respond:处理 confirm(是否发动)询问
  registerConfirmRespond(state, skill.id, ownerId, CONFIRM_RT, {
    mismatchError: '当前不是双雄询问',
  });

  // 阶段开始(摸牌) before:询问发动 → 进行一次判定 → 跳过默认摸牌
  registerPhaseStartHook(
    state,
    skill.id,
    ownerId,
    '摸牌',
    async (ctx): Promise<HookResult | void> => {
      const self = ctx.state.players[ownerId];
      if (!self?.alive) return;

      // 发动前置条件:牌堆至少 1 张可判定。不足则放弃发动,走默认摸牌
      if (ctx.state.zones.deck.length < 1) return;

      // 询问是否发动双雄
      const triggered = await askConfirm(ctx.state, CONFIRM_RT, ownerId, {
        title: '是否发动双雄?(放弃摸牌,进行判定,获得判定牌,本回合异色手牌当决斗)',
        confirmLabel: '发动',
        cancelLabel: '不发动',
        defaultChoice: false,
        timeout: TIMEOUT_SEC.triggerConfirm,
      });
      if (!triggered) return; // 不发动 → 默认摸牌

      // 进行一次判定(judgeType='双雄'):从牌堆翻一张,鬼才/鬼道可在 afterApply 阶段改判,
      // 本技能的 after hook 在判定牌生效后获得判定牌并记颜色
      await runJudgeFlow(ctx.state, ownerId, '双雄');

      // 跳过默认摸牌(直接型):阶段结束(摸牌)+ cancel
      return skipPhase(ctx.state, { player: ownerId, phase: '摸牌' });
    },
    { requireCurrentPlayer: true },
  );

  // 判定牌生效后 hook(judgeType='双雄'):玩家获得判定牌 + 记颜色
  registerJudgeCardHook(state, skill.id, ownerId, '双雄', async (ctx, judgeCard) => {
    // 记录本回合决斗异色(后端 transform validate 读)
    const judgeColor = judgeCard.color;
    // 同步到 view 侧(经「回合用量」atom),供前端 activeWhen/cardFilter 读取
    await setTurnVarUsage(ctx.state, ownerId, COLOR_KEY, judgeColor);

    // 获得判定牌(处理区→手牌);拿走后判定 atom 的 afterHooks 清理为 no-op
    await applyAtom(ctx.state, {
      type: '移动牌',
      cardId: judgeCard.id,
      from: { zone: '处理区' },
      to: { zone: '手牌', player: ownerId },
    });
  });

  // transform action:把一张与判定牌颜色不同的手牌转化为影子"决斗"(新建 Card 实体,
  // shadowOf 指向原卡)。作为 preceding 在 决斗.use 之前执行。
  // 决斗.use validate 读 cardMap[影子id] 看到"决斗"通过。决斗技能零感知双雄。
  // 每个声明色一个 action(actionType=`transform:<红|黑>`),与前端按钮一一对应。
  for (const declaredColor of DECLARED_COLORS) {
    registerTransformAction(state, skill.id, ownerId, transformOptionsFor(declaredColor));
  }

}

export function onMount(skill: Skill, api: FrontendAPI) {
  defineConfirmAction(api, 'respond', {
    label: DISPLAY_NAME,
    title: '是否发动双雄?',
  });

  // 转化技 transform:把一张异色手牌当【决斗】。前端两步 UI(选牌+目标),
  // 提交时 preceding=[双雄.transform:<颜色>] + 主 action=决斗.use。
  // 每个声明色一个按钮;cardFilter 按声明色过滤,activeWhen 要求已发动双雄、
  // 声明色 ≠ 判定牌颜色且手牌存在声明色。
  for (const declaredColor of DECLARED_COLORS) {
    mountTransformAction(api, skill.id, transformOptionsFor(declaredColor));
  }
}

export default { createSkill, onInit, onMount } satisfies SkillModule;

// 界双雄(界颜良文丑·群雄·转化技,OL 界限突破官方逐字):
//   摸牌阶段结束时,你可以弃置一张牌,然后你本回合可以将一张与之颜色不同的牌
//   当【决斗】使用。结束阶段,你获得本回合对你造成伤害的牌。
//
// 与标版双雄( src/engine/skills/双雄.ts )区别(本界版独立实现):
//   1. 触发时机+动作:标版"摸牌阶段开始 → 改为进行一次判定 → 获得判定牌 + 记判定牌颜色";
//      界版"摸牌阶段结束 → 弃置一张手牌 + 记弃置牌颜色"(不跳过默认摸牌,不判定,
//      不获得额外牌)。故触发点完全不同:before-hook on 阶段结束(摸牌),而非 before-hook
//      on 阶段开始(摸牌)。(界版用 before-hook 而非 after-hook 的原因见 A 注释)
//   2. 转化条件:标版/界版措辞都是"与之颜色不同"——标版"判定牌颜色",界版"弃置牌颜色"。
//   3. 界版新增:结束阶段,获得本回合对界颜良文丑造成伤害的牌(标版无此效果)。
//
// 四部分组合:
//   A) 摸牌阶段结束(before-hook on 阶段结束, phase='摸牌'):
//        询问发动 → 选一张手牌弃置 → 记 turn.vars['界双雄/color']=弃置牌颜色
//        (用 before-hook 而非 after-hook:回合管理的 阶段结束(摸牌) after-hook 会推进到
//        出牌阶段并以 fire-and-forget 启动出牌窗口循环,其 slot 与本技能阻塞型 pending
//        同 target 冲突(互相覆盖→孤立→卡死)。before-hook 先于回合管理结算,避免冲突。
//        镜像 截辎 的同款手法)
//        (NORMAL_KEY 区分被跳过的摸牌阶段——兵粮寸断/神速/巧变/再起 在 before-hook
//        cancel 阶段开始,阶段开始 after-hook 不执行 → NORMAL_KEY 不设置 → 本 hook 不触发)
//   B) 转化 action(transform,preceding 决斗.use,镜像标版双雄/武圣单卡转化):
//        把一张与弃置牌颜色不同的手牌当【决斗】(影子卡 outputName='决斗')
//   C) 造成伤害 after-hook:target=ownerId 且 amount>0 时,记 cardId 到
//      turn.vars['界双雄/damageCards'](若为影子卡,记录 shadowOf 原卡 id——
//      影子卡入弃牌堆时引擎用原卡替换,记原卡 id 才能在结束时正确找到)
//   D) 结束阶段(after-hook on 阶段开始, phase='回合结束'):
//        把 turn.vars['界双雄/damageCards'] 中的牌从弃牌堆移到界颜良文丑手牌
//        (此时所有伤害结算已完成、伤害牌均已入弃牌堆,直接 移动牌 弃牌堆→手牌 即可)
//
// 颜色状态同步:turn.vars['界双雄/color'] 由 after-hook 写入 state(后端 transform
// validate 读)。view 侧经「回合用量」atom 同步到 players[me].turnUsage['界双雄/color'],
// 供前端 transform 的 activeWhen 读取(processedView 不增量维护 turn.vars);
// cardFilter 只按 actionType 声明色过滤,不依赖状态。
//
// 伤害牌时序:造成伤害 atom 触发时 cardId 在 frame.cards(处理区),父 execute 收尾会
// applyAtom(移动牌, 处理区→弃牌堆) 将其入弃牌堆。本技能不在造成伤害时拿取(可能有多张,
// 且父 execute 尚未完成),而是在结束阶段一次性批量拿取——此时所有伤害牌均已在弃牌堆。
// 若中途有其他技能(反馈/奸雄等)已拿走,该 cardId 不在弃牌堆 → 跳过(不重复获取)。
//
// 命名:文件名/loader key/character skill name 均为 '界双雄'(避开标双雄冲突);
//   内部 Skill.name = '双雄'(OL 官方技能名,玩家可见)。
import type {
  Card,
  FrontendAPI,
  GameState,
  Json,
  Skill,
} from '../types';
import { applyAtom } from '../core/apply';
import {
  registerAction,
  registerAfterHook,
  registerBeforeHook,
} from '../core/skill';
import { defaultPlayActive } from '../rules/action-active';
import { setTurnVarUsage } from '../rules/turn-usage';
import { JIESHUANGXIONG_COLOR_VIEW_KEY } from '../rules/vars-keys';
import type { SkillModule } from '../types';
import { TRANSFORM_ACTION_PREFIX } from '../util/declaredActionType';
import { askConfirm, currentRequestType, defineConfirmAction, effectiveCardId, mountTransformAction, registerTransformAction, requireRequestType, type TransformActionOptions } from '../util/skillRuntime';
import { TIMEOUT_SEC } from '../util/timeouts';

const _SKILL_ID = '界双雄';
const DISPLAY_NAME = '双雄';
type DeclaredColor = Card['color'];
const DECLARED_COLORS: readonly DeclaredColor[] = ['红', '黑'];

/** localVars key:正常开始的摸牌阶段所属玩家(被跳过时不设,镜像 界将驰/截辎) */
const NORMAL_KEY = '界双雄/normalDrawPhase';
/** localVars key:玩家选择弃置的手牌 cardId */
const DISCARD_KEY = '界双雄/discardCard';
/** turn.vars key:弃置牌的颜色(红/黑),供后端 transform validate + 前端 activeWhen 读 */
const COLOR_KEY = JIESHUANGXIONG_COLOR_VIEW_KEY;
/** turn.vars key:本回合对界颜良文丑造成伤害的牌 cardId 数组 */
const DAMAGE_KEY = '界双雄/damageCards';

/** 询问 requestType(独立前缀避免与标版双雄 RT 冲突) */
const ACTIVATE_RT = '界双雄/activate';
const PICK_RT = '界双雄/pick';

export function createSkill(id: string, ownerId: number): Skill {
  return {
    id,
    ownerId,
    name: DISPLAY_NAME,
    description:
      '摸牌阶段结束时弃置一张牌,本回合可将与之颜色不同的牌当决斗使用;结束阶段获得本回合对你造成伤害的牌',
  };
}

/** 影子卡 id 由工厂统一构造:${原id}#界双雄('界双雄' 后缀 = 技能 id,避免与标版影子卡冲突)。
 *  每个声明色(原料牌颜色)一个 `transform:<红|黑>` action,与前端按钮一一对应。
 *  activeWhen 同时要求「手牌存在声明色」——与枚举器 transformMaterialPool「手牌无匹配才
 *  回退装备区」的语义对齐(否则装备区同色牌会被枚举/渲染出来但 validate 只认手牌)。
 *  requireProducedUsable:产出【决斗】此刻需有合法目标(与枚举器 resolveProducedAction 同源)。 */
function transformOptionsFor(declaredColor: DeclaredColor): TransformActionOptions {
  return {
    outputName: '决斗',
    actionType: `${TRANSFORM_ACTION_PREFIX}${declaredColor}`,
    requireProducedUsable: true,
    // 核心:本回合已发动过双雄(弃置牌颜色已记)且原料牌颜色 === 声明色 ≠ 弃置牌颜色
    cardPredicate: (s, _ownerId, cardIds) => {
      const discardColor = s.turn.vars[COLOR_KEY] as string | undefined;
      const card = s.cardMap[cardIds[0]];
      return (
        typeof discardColor === 'string' &&
        discardColor !== '' &&
        discardColor !== declaredColor &&
        !!card &&
        card.color === declaredColor
      );
    },
    invalidError: '双雄:需要一张与本回合弃置牌颜色不同的手牌',
    mount: {
      label: `${DISPLAY_NAME}·${declaredColor}`,
      style: 'danger',
      prompt: {
        type: 'useCardAndTarget',
        title: `选择一张${declaredColor}色手牌当决斗使用(需与本回合弃置牌颜色不同)`,
        cardFilter: { filter: (c: Card) => c.color === declaredColor, min: 1, max: 1 },
        targetFilter: { min: 1, max: 1 },
      },
      activeWhen: (ctx) => {
        if (!defaultPlayActive(ctx)) return false;
        const p = ctx.view.players[ctx.perspectiveIdx];
        if (!p?.hand) return false;
        const discardColor = p.turnUsage?.[COLOR_KEY];
        if (typeof discardColor !== 'string' || discardColor === '') return false;
        if (discardColor === declaredColor) return false;
        // 存在声明色的手牌时激活
        return p.hand.some((c) => c.color === declaredColor);
      },
    },
  };
}

export function onInit(skill: Skill, state: GameState) {
  const ownerId = skill.ownerId;

  // ── respond:处理发动确认(ACTIVATE_RT)+ 选弃牌(PICK_RT)两类询问 ──
  registerAction(
    state,
    skill.id,
    ownerId,
    'respond',
    (st: GameState, params: Record<string, Json>): string | null => {
      const check = requireRequestType(st, ownerId, [ACTIVATE_RT, PICK_RT], {
        mismatchError: '当前不是双雄询问',
      });
      if (check.error) return check.error;
      const rt = check.requestType;
      // PICK_RT:必须提供合法手牌 cardId
      if (rt === PICK_RT) {
        const cardId = params.cardId as string | undefined;
        if (typeof cardId !== 'string') return '请选择一张手牌';
        if (!st.players[ownerId].hand.includes(cardId)) return '牌不在手牌中';
      }
      return null;
    },
    async (st: GameState, params: Record<string, Json>): Promise<void> => {
      const rt = currentRequestType(st, ownerId);
      if (rt === PICK_RT) {
        if (typeof params.cardId === 'string') {
          st.localVars[DISCARD_KEY] = params.cardId;
        }
      }
    },
  );

  // ── 阶段开始(摸牌) after-hook:标记正常开始的摸牌阶段 ──
  //   skipPhase 在 before-hook cancel 阶段开始 → 本 after-hook 不执行 → 标记不设置
  registerAfterHook(state, skill.id, ownerId, '阶段开始', async (ctx) => {
    const atom = ctx.atom;
    if (atom.phase !== '摸牌') return;
    if (atom.player !== ownerId) return;
    ctx.state.localVars[NORMAL_KEY] = ownerId;
  }, {  });

  // ── 阶段结束(摸牌) before-hook:核心触发 A —— 询问发动 → 弃牌 → 记色 ──
  //   必须用 before-hook(非 after-hook):回合管理 的 阶段结束(摸牌) after-hook 会把
  //   state.phase 推进到"出牌"并以 fire-and-forget 启动出牌窗口循环(创建非阻塞 slot)。
  //   回合管理 注册早于角色技能(DEFAULT_SKILLS 排在前),after-hook 中本技能晚于它执行,
  //   其阻塞型 pending(ACTIVATE_RT/PICK_RT)会与出牌窗口 slot 冲突——pendingSlots 按
  //   target 索引,两者同 target 互相覆盖,被覆盖方 slot 孤立、超时 fireTimeoutNow 因
  //   pendingSlots.get(target)!==slot 而 bail → 永不 resolve → 游戏卡死。
  //   改用 before-hook:本技能先于 atom apply 与回合管理 after-hook 结算,pending 在出牌
  //   窗口创建前已全部 resolve,无 slot 冲突。(镜像 截辎 的同款 before-hook 手法)
  registerBeforeHook(state, skill.id, ownerId, '阶段结束', async (ctx) => {
    const atom = ctx.atom;
    if (atom.phase !== '摸牌') return;
    if (atom.player !== ownerId) return;
    // 跳过情形:阶段开始 after-hook 未执行 → 标记缺失 → 不触发
    if (ctx.state.localVars[NORMAL_KEY] !== ownerId) return;
    delete ctx.state.localVars[NORMAL_KEY];

    const self = ctx.state.players[ownerId];
    if (!self?.alive) return;
    // 无手牌不可弃,跳过发动
    if (self.hand.length === 0) return;

    // 询问是否发动双雄
    const activated = await askConfirm(ctx.state, ACTIVATE_RT, ownerId, {
      title: '是否发动双雄?(弃置一张牌,本回合可将与之颜色不同的牌当决斗使用)',
      confirmLabel: '发动',
      cancelLabel: '不发动',
      defaultChoice: false,
      timeout: TIMEOUT_SEC.triggerConfirm,
    });
    if (!activated) return;

    // 询问选一张手牌弃置
    delete ctx.state.localVars[DISCARD_KEY];
    await applyAtom(ctx.state, {
      type: '请求回应',
      requestType: PICK_RT,
      target: ownerId,
      prompt: {
        type: 'useCard',
        title: '双雄:选择一张手牌弃置(本回合与之颜色不同的牌当决斗)',
        cardFilter: { filter: () => true, min: 1, max: 1 },
      },
      timeout: TIMEOUT_SEC.skillDecision,
    });
    const cardId = ctx.state.localVars[DISCARD_KEY] as string | undefined;
    delete ctx.state.localVars[DISCARD_KEY];
    if (!cardId || !self.hand.includes(cardId)) return; // 超时/无效 → 不发动

    const card = ctx.state.cardMap[cardId];
    if (!card) return;

    // 弃置代价(手牌→弃牌堆)
    await applyAtom(ctx.state, { type: '弃置', player: ownerId, cardIds: [cardId], voluntary: true });

    // 记录弃置牌颜色(后端 transform validate 读)
    const color = card.color;
    // 投影到 view.turnUsage,供前端 activeWhen 读取
    await setTurnVarUsage(ctx.state, ownerId, COLOR_KEY, color);
  }, {  });

  // ── 造成伤害 after-hook:target=ownerId 且 amount>0 → 记伤害牌 id ──
  // 注:不用 registerOnDamagedAsTarget——双雄记牌不限伤害来源(任何带 cardId 的伤害,
  // 含系统来源/自伤都要记,结束阶段才能正确获得),该 helper 的
  // `source===undefined||source===ownerId` 前导守卫会漏记,故保留手写两行守卫。
  registerAfterHook(state, skill.id, ownerId, '受到伤害后', async (ctx) => {
    const atom = ctx.atom;
    if ((atom.amount ?? 0) <= 0) return;
    const cardId = atom.cardId;
    if (!cardId) return; // 无来源伤害(闪电等)无牌可获得
    if (!ctx.state.cardMap[cardId]) return;
    // 转化影子卡(武圣红牌当杀等):记录 shadowOf 原卡 id——
    // 影子卡入弃牌堆时引擎用原卡替换,记原卡 id 才能在结束时找到
    const effectiveId = effectiveCardId(ctx.state, cardId);

    const list = (ctx.state.turn.vars[DAMAGE_KEY] as string[] | undefined) ?? [];
    if (!list.includes(effectiveId)) {
      list.push(effectiveId);
      ctx.state.turn.vars[DAMAGE_KEY] = list;
    }
  }, { ownerIs: 'target' });

  // ── 阶段开始(回合结束) after-hook:核心触发 D —— 获得本回合伤害牌 ──
  registerAfterHook(state, skill.id, ownerId, '阶段开始', async (ctx) => {
    const atom = ctx.atom;
    if (atom.phase !== '回合结束') return;
    if (atom.player !== ownerId) return;
    const self = ctx.state.players[ownerId];
    if (!self?.alive) return;

    const list = (ctx.state.turn.vars[DAMAGE_KEY] as string[] | undefined) ?? [];
    if (list.length === 0) return;

    // 逐张从弃牌堆移到界颜良文丑手牌
    // (有些牌可能已被其他技能拿走 → 不在弃牌堆 → 跳过,不强行获取避免状态损坏)
    for (const cardId of list) {
      if (!ctx.state.zones.discardPile.includes(cardId)) continue;
      if (!ctx.state.cardMap[cardId]) continue;
      await applyAtom(ctx.state, {
        type: '移动牌',
        cardId,
        from: { zone: '弃牌堆' },
        to: { zone: '手牌', player: ownerId },
      });
    }
    // 清空伤害牌记录(已处理完毕)
    delete ctx.state.turn.vars[DAMAGE_KEY];
  }, {  });

  // ── transform action:把一张与弃置牌颜色不同的手牌转化为影子"决斗" ──
  // 作为 preceding 在 决斗.use 之前执行。决斗.use validate 读 cardMap[影子id] 看到"决斗"通过。
  // 决斗技能零感知双雄——它看到的永远是 cardMap 里的一张"决斗"。
  // 五件套由 skillRuntime 转化技工厂统一实现(弃置牌颜色谓词维度)。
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
  // 提交时 preceding=[界双雄.transform:<颜色>] + 主 action=决斗.use。
  // 每个声明色一个按钮;cardFilter 按声明色过滤,activeWhen 要求已发动双雄、
  // 声明色 ≠ 弃置牌颜色且手牌存在声明色。
  for (const declaredColor of DECLARED_COLORS) {
    mountTransformAction(api, skill.id, transformOptionsFor(declaredColor));
  }
}

export default { createSkill, onInit, onMount } satisfies SkillModule;

// 界醇醪(界程普·吴·被动技,OL 界限突破官方逐字):
//   你或你相邻角色的【杀】因弃置置入弃牌堆后,将之置于我的武将牌上,称为"醇"。
//   当一名角色处于濒死状态时,你可以移去X张"醇"视为其使用一张【酒】
//   (X为本轮以此法使用【酒】的次数,首次 X=1,第二次 X=2,依此类推)。
//
// 与标版醇醪(程普)区别:
//   1. 标版:结束阶段主动将任意张杀置于武将牌上为"醇"(若你无醇)。
//      界版:改为被动——你或相邻角色弃置置入弃牌堆的杀自动变为"醇"。
//   2. 标版:濒死时移去一张醇视为一张酒(固定 1:1)。
//      界版:移去 X 张醇视为一张酒,X=本轮以此法使用酒的次数(递增代价)。
//
// 实现:
//   ① 弃置 after-hook:
//      若 atom.cardIds 中存在杀 + atom.player 是 owner 或 owner 的相邻角色 →
//      为每张杀加一枚"醇"标记(mark id `醇醪/醇:<cardId>`,payload.cardId;经「加标记」atom
//      自动投影到 view.players[].marks)。
//      杀物理上仍在弃牌堆(discardPile),"醇"仅是武将牌上的标记(同 怀橘/明任 earmark 约定)。
//   ② respond action(respondFor='桃/求桃'):owner 在濒死求桃循环中可选移醇当酒。
//      本轮已用次数存单枚 mark `醇醪/本轮已用`(payload { round, used });
//      X = 本轮已用 + 1(轮次切换时 payload.round 与当前 round 不同 → 视为 0);
//      若醇数 >= X:移去前 X 枚醇 mark + 设 localVars['求桃/已救']=true +
//      更新 '醇醪/本轮已用' 为 { round: 当前轮, used: X }。runDyingFlow 据已救标志回复 1 体力。
//   ③ 判据同源:醇数/本轮已用全在 marks(已投影到 view),导出纯谓词
//      `canRescueWithChun(marks, round)` 供引擎 validate 与 mount activeWhen 共用。
//   ④ 轮次切换:state.turn.round 由「下一玩家」atom 在新轮次开始时自增;
//      比较 payload.round 与新 round 即自动重置,无需额外清理。
//
//   相邻角色:n 人局,owner 在位置 i 的相邻 = ((i-1+n)%n, (i+1)%n)。双人局互为相邻。
//
// 命名:文件名/loader key/character skill name 均为 '界醇醪'(避开标醇醪冲突);
//   内部 Skill.name = '醇醪'(OL 官方技能名,玩家可见)。
import type { GameState, Mark, Skill, SkillModule } from '../types';
import { applyAtom } from '../core/apply';
import { registerAction, registerAfterHook, declareAlternativeResponse } from '../core/skill';
import { makeConfirmMount, requireRequestType } from '../util/skillRuntime';
import { QIUTAO_SAVED_KEY } from '../rules/vars-keys';

const DISPLAY_NAME = '醇醪';
/** 每枚"醇"= 1 个 mark,id 形如 `醇醪/醇:<cardId>`(payload.cardId 记原牌 id)。 */
export const CHUN_MARK_PREFIX = '醇醪/醇:';
/** 本轮以此法用酒次数(单枚 mark,payload { round, used })。 */
export const CHUN_USED_MARK_ID = '醇醪/本轮已用';

export function createSkill(id: string, ownerId: number): Skill {
  return {
    id,
    ownerId,
    name: DISPLAY_NAME,
    description:
      '你或相邻角色的【杀】因弃置置入弃牌堆后,将之置于你的武将牌上为"醇";濒死时你可移去X张"醇"视为一张【酒】(X为本轮以此法使用酒的次数)',
  };
}

/** 数 marks 中的"醇"数量(引擎 validate 与 view activeWhen 共用)。 */
export function chunCountOfMarks(marks: readonly Mark[]): number {
  return marks.filter((m) => m.id.startsWith(CHUN_MARK_PREFIX)).length;
}

/** 本轮以此法使用【酒】的次数(payload.round 与当前轮次不同 → 视为 0)。 */
export function chunUsedThisRoundOfMarks(marks: readonly Mark[], round: number): number {
  const usage = marks.find((m) => m.id === CHUN_USED_MARK_ID);
  const payload = usage?.payload as { round?: number; used?: number } | undefined;
  if (payload?.round !== round) return 0;
  return typeof payload.used === 'number' ? payload.used : 0;
}

/** 本次移醇当酒的 X 值 = 本轮已用次数 + 1。 */
export function chunCostX(marks: readonly Mark[], round: number): number {
  return chunUsedThisRoundOfMarks(marks, round) + 1;
}

/** 同源判据:醇数是否足够发动(validate 与 mount activeWhen 共用同一纯函数)。 */
export function canRescueWithChun(marks: readonly Mark[], round: number): boolean {
  return chunCountOfMarks(marks) >= chunCostX(marks, round);
}

/** 取 owner 当前的醇标记(按加入顺序)。 */
function getChunMarks(state: GameState, ownerId: number): Mark[] {
  return (state.players[ownerId]?.marks ?? []).filter((m) => m.id.startsWith(CHUN_MARK_PREFIX));
}

/** 取 owner 的相邻角色座次列表(存活) */
function getNeighbors(state: GameState, ownerId: number): number[] {
  const n = state.players.length;
  if (n <= 1) return [];
  // 索引递减 = 逆时针下家;索引递增 = 顺时针上家。二者都算"相邻"。
  const nextSeat = (ownerId - 1 + n) % n;
  const prevSeat = (ownerId + 1) % n;
  const result: number[] = [];
  if (nextSeat !== ownerId && state.players[nextSeat]?.alive) result.push(nextSeat);
  if (prevSeat !== ownerId && prevSeat !== nextSeat && state.players[prevSeat]?.alive)
    result.push(prevSeat);
  return result;
}

/** 计算本次使用的 X 值(纯函数:validate 与 execute 共用,不改 state):
 *  X = 本轮已以此法用酒的次数 + 1;上一轮的计数在新一轮不生效(payload.round 不同即视为 0)。 */
function computeX(state: GameState, ownerId: number): number {
  return chunCostX(state.players[ownerId]?.marks ?? [], state.turn.round);
}

export function onInit(skill: Skill, state: GameState) {
  const ownerId = skill.ownerId;

  // ─── 弃置 after-hook:拦截 owner / 相邻角色弃置的杀,加为醇 ──────
  registerAfterHook(state, skill.id, ownerId, '弃置', async (ctx) => {
    const atom = ctx.atom;
    const discardPlayer = atom.player;
    if (discardPlayer === ownerId) {
      // owner 自己弃置:符合
    } else {
      // 相邻角色弃置:符合
      const neighbors = getNeighbors(ctx.state, ownerId);
      if (!neighbors.includes(discardPlayer)) return;
    }
    // 找出被弃的杀 cardId
    const slashIds = atom.cardIds.filter((id) => {
      const c = ctx.state.cardMap[id];
      return !!c && c.name === '杀';
    });
    if (slashIds.length === 0) return;
    // 为每张杀加一枚醇标记(去重,避免同一 id 重复入库)
    const existing = new Set((ctx.state.players[ownerId]?.marks ?? []).map((m) => m.id));
    for (const id of slashIds) {
      const markId = `${CHUN_MARK_PREFIX}${id}`;
      if (existing.has(markId)) continue;
      existing.add(markId);
      await applyAtom(ctx.state, {
        type: '加标记',
        player: ownerId,
        mark: { id: markId, scope: ownerId, payload: { cardId: id } },
      });
    }
  });

  // ─── respond:求桃循环中,owner 可移去 X 张醇视为一张酒 ──────────
  registerAction(
    state,
    skill.id,
    ownerId,
    'respond',
    (s) => {
      // 必须有针对 owner 的 桃/求桃 pending(求桃循环轮到 owner 时)
      const slot = s.pendingSlots.get(ownerId);
      if (!slot) return '当前不需要回应';
      if ((slot.atom as { target?: number }).target !== ownerId) return '不是问你的';
      const check = requireRequestType(s, ownerId, ['桃/求桃'], {
        wrongTypeError: '当前不是求桃',
        mismatchError: '当前不是求桃',
      });
      if (check.error) return check.error;
      // 计算 X 并校验醇数(与 mount activeWhen 共用 canRescueWithChun)
      if (!canRescueWithChun(s.players[ownerId]?.marks ?? [], s.turn.round)) return '醇数不足';
      return null;
    },
    async (s) => {
      const x = computeX(s, ownerId);
      const tokens = getChunMarks(s, ownerId).slice(0, x);
      // 移去前 X 枚醇标记(物理牌仍留弃牌堆,"移去"= 去标记)
      for (const token of tokens) {
        await applyAtom(s, { type: '去标记', player: ownerId, markId: token.id });
      }
      // 更新本轮已用次数 mark(先移旧再写新,不原地改 payload)
      if ((s.players[ownerId]?.marks ?? []).some((m) => m.id === CHUN_USED_MARK_ID)) {
        await applyAtom(s, { type: '去标记', player: ownerId, markId: CHUN_USED_MARK_ID });
      }
      await applyAtom(s, {
        type: '加标记',
        player: ownerId,
        mark: {
          id: CHUN_USED_MARK_ID,
          scope: ownerId,
          payload: { round: s.turn.round, used: x },
        },
      });
      // 标记已救援(求桃循环据此判定救援生效)
      s.localVars[QIUTAO_SAVED_KEY] = true;
    },
  );

  declareAlternativeResponse(state, ownerId, '请求回应', '桃/求桃');
}

export const onMount = makeConfirmMount('respond', {
  label: '醇醪',
  title: '醇醪:移去 X 张"醇"视为一张【酒】救援?',
  confirmLabel: '移醇当酒',
  respondFor: '桃/求桃',
  // 与引擎 validate 同源:读投影的 marks(醇数)与 view.turn.round 判定能否发动
  activeWhen: (ctx) => {
    const p = ctx.view.players[ctx.perspectiveIdx];
    if (!p) return false;
    return canRescueWithChun(p.marks, ctx.view.turn.round);
  },
});

export default { createSkill, onInit, onMount } satisfies SkillModule;

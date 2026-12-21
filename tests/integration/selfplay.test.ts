// tests/integration/selfplay.test.ts — 种子自对弈回归(安全网)
//
// 目的:用固定种子跑一整局真实对弈,每一步都做契约断言。这是本项目最高频 bug 类
// (客户端枚举与引擎 validate 漂移 / toViewEvents 与 buildView 漂移 / 隐藏信息泄漏)
// 的自动化回归,取代「agent 临时写 tmp/selfplay.ts」的口头流程。
//
// 每步断言:
//   1. 枚举→dispatch:用浏览器/无头同源的 enumerateAvailableActions + appendRespondActions
//      产出的动作原样提交,必须被引擎接受。被拒即说明客户端能点出引擎不认的动作。
//   2. 视图收敛:每个 viewer 的增量视图(eventsForViewer + applyView)必须等于 buildView。
//   3. 泄漏不变量:viewer 的视图(除 cardMap 外)不得引用该 viewer 从未在事件流里见过、
//      也不在自己手牌里的 cardId —— 覆盖 turn.vars / 帧参数 / 标记等所有「随手把内部
//       cardId 塞进公开字段」的通道;另:他人当前手牌 id 与暗置牌(扣牌 / 拼点扣置 /
//      移出至暂存区)对不可见座次的 id 不得出现在视图任何位置(含 cardMap 的键与牌面,
//      cardMap 按视角过滤)。
//   4. 引擎 onError 全程为空。
//
// 策略:AI 启发式(pickBestAction)选动作,确定性;无真实等待,用 dispatch 返回的
// settle(稳定点)代替轮询,整局在数百毫秒级完成。
import { describe, it, expect } from 'vitest';
import { createGameState } from '../../src/engine/types';
import type { GameState, GameView, PendingSlot } from '../../src/engine/types';
import {
  buildView,
  checkGameOver,
  dispatch,
  registerSkillsFromState,
  whenIdle,
} from '../../src/engine/index';
import { applyAtom } from '../../src/engine/core/apply';
import { runDetached } from '../../src/engine/core/run-tracker';
import { findActionEntry } from '../../src/engine/core/skill';
import { getAtomDef } from '../../src/engine/core/atom';
import { createStandardDeck } from '../../src/engine/core/deck';
import { eventsForViewer } from '../../src/engine/view/events-for-viewer';
import { framePublicCardIds } from '../../src/engine/view/card-visibility';
import { activeFaceDown } from '../../src/engine/core/face-down';
import {
  deepDiff,
  normalizeViewForCompare,
} from '../../src/engine/view/consistency';
import { createRng, shuffle } from '../../src/engine/util/rng';
import {
  appendRespondActions,
  enumerateAvailableActions,
} from '../../src/gameview/availableActions';
import {
  clearRegistry,
  getActionsForPlayer,
  registerSkillActions,
} from '../../src/client/skillActionRegistry';
import { pickBestAction } from '../../src/ai/heuristics';
import { projectView } from '../../src/ai/viewProjector';
import '../../src/engine/atoms';

const SEED = 20261205;
const MAX_ACTIONS = 600;
const MAX_STEPS = 4000;

/** 4 人身份局:主公/忠臣/反贼/内奸,技能覆盖出牌、转化、额外杀、换牌。 */
const SEATS = [
  { name: 'P0', character: '刘备', identity: '主公' as const, skills: ['仁德', '回合管理'] },
  { name: 'P1', character: '关羽', identity: '忠臣' as const, skills: ['武圣', '回合管理'] },
  { name: 'P2', character: '张飞', identity: '反贼' as const, skills: ['咆哮', '回合管理'] },
  { name: 'P3', character: '孙权', identity: '内奸' as const, skills: ['制衡', '回合管理'] },
];

function makeSelfPlayState(seed: number): GameState {
  const rng = createRng(seed);
  const cards = shuffle(createStandardDeck(), rng);
  const cardMap: Record<string, (typeof cards)[number]> = {};
  for (const c of cards) cardMap[c.id] = c;
  const deck = cards.map((c) => c.id);

  const players = SEATS.map((s, i) => ({
    index: i,
    name: s.name,
    character: s.character,
    health: 4,
    maxHealth: 4,
    alive: true,
    hand: [] as string[],
    equipment: {},
    skills: [...s.skills],
    vars: {},
    marks: [],
    pendingTricks: [],
    tags: [],
    judgeZone: [] as string[],
    identity: s.identity,
    faction: '蜀' as const,
  }));
  // 发牌(与 发牌 atom 同向:牌堆开头连片切出),主公 +1(基础规则 1.1.4)。
  let cursor = 0;
  players.forEach((p, i) => {
    const n = i === 0 ? 5 : 4;
    p.hand.push(...deck.slice(cursor, cursor + n));
    cursor += n;
  });

  const state = createGameState({
    players,
    cardMap,
    zones: { deck: deck.slice(cursor), discardPile: [], processing: [] },
    currentPlayerIndex: 0,
    phase: '准备',
    turn: { round: 1, phase: '准备', vars: {} },
    rngSeed: seed,
  });
  state.config = { mode: '身份局', timeoutSec: 30 };
  return state;
}

/** 收集对象里所有「是 cardMap key」的字符串。 */
function collectCardIds(
  value: unknown,
  universe: ReadonlySet<string>,
  out: Set<string>,
  depth = 0,
): void {
  if (value == null || depth > 10) return;
  if (typeof value === 'string') {
    if (universe.has(value)) out.add(value);
    return;
  }
  if (Array.isArray(value)) {
    for (const v of value) collectCardIds(v, universe, out, depth + 1);
    return;
  }
  if (typeof value === 'object') {
    for (const v of Object.values(value as Record<string, unknown>)) {
      collectCardIds(v, universe, out, depth + 1);
    }
  }
}

interface ViewerState {
  view: GameView;
  /** 已通过该 viewer 事件流见过 / 初始公开的 cardId */
  known: Set<string>;
  cursor: number;
}

function initViewers(state: GameState): ViewerState[] {
  const universe = new Set(Object.keys(state.cardMap));
  return SEATS.map((_, seat) => {
    const view = buildView(state, seat);
    const known = new Set<string>();
    // 初始公开信息:自己的手牌、所有人装备区/判定区/处理区(牌面公开)
    for (const c of view.players[seat]?.hand ?? []) known.add(c.id);
    for (const p of view.players) {
      for (const id of Object.values(p.equipment ?? {})) if (id) known.add(id);
      for (const id of p.pendingTricks ?? []) known.add(id);
    }
    for (const id of view.zones?.processing ?? []) known.add(id);
    // 初始手牌是测试直接摆放的(无发牌事件):只有自己知道自己的
    void universe;
    return { view, known, cursor: state.atomHistory.at(-1)?.seq ?? 0 };
  });
}

function pumpViewers(state: GameState, viewers: ViewerState[]): void {
  const universe = new Set(Object.keys(state.cardMap));
  viewers.forEach((vs, seat) => {
    for (const env of eventsForViewer(state, seat, vs.cursor)) {
      if (env.pending !== undefined) {
        vs.view.pending = env.pending;
        vs.view.deadline = env.pending?.deadline ?? null;
        vs.view.deadlineTotalMs = env.pending?.totalMs ?? 0;
      }
      if (env.view) {
        const evt = env.view;
        const type = evt.atomType ?? evt.type;
        getAtomDef(type).applyView?.(vs.view, evt);
        collectCardIds(evt, universe, vs.known);
      }
      if (env.notify) {
        if (env.notify.eventType === 'pendingResolved') {
          const target = (env.notify.data as { target?: number } | undefined)?.target;
          if (target !== undefined && (target < 0 || vs.view.pending?.target === target)) {
            vs.view.pending = null;
          }
        }
        collectCardIds(env.notify, universe, vs.known);
      }
    }
    const last = state.atomHistory.at(-1)?.seq;
    if (last !== undefined) vs.cursor = last;
  });
}

/** 泄漏不变量:
 *  1) 该 viewer 视图(除 cardMap 外)里出现的 cardId 必须已知(事件流 / 初始公开信息 / 自己手牌);
 *  2) 其他玩家当前手牌 id 对该 viewer 完全隐藏——不得出现在该 viewer 视图的任何地方
 *     (含 cardMap 的键与牌面、prompt 候选、帧参数、标记等)。 */
function assertNoHiddenLeak(
  state: GameState,
  viewers: ViewerState[],
  step: number,
  seat: number,
): void {
  const universe = new Set(Object.keys(state.cardMap));
  const vs = viewers[seat];
  const allowed = new Set(vs.known);
  for (const c of vs.view.players[seat]?.hand ?? []) allowed.add(c.id);

  const found = new Set<string>();
  const { cardMap: _cardMap, log: _log, ...rest } = vs.view;
  collectCardIds(rest, universe, found);
  const leaks = [...found].filter((id) => !allowed.has(id));
  expect(
    leaks,
    `step ${step}: viewer ${seat} 的视图泄漏了未公开的 cardId: ${leaks
      .map((id) => `${id}(${state.cardMap[id]?.name ?? '?'})`)
      .join(', ')}`,
  ).toEqual([]);

  // 2) 他人当前手牌 id 与暗置牌(扣牌 / 拼点扣置 / 移出至暂存区,core/face-down.ts)
  //    对其不可见的 id 不得出现在该 viewer 视图的任何位置(含 cardMap 键/牌面、处理区
  //    投影、帧参数、prompt 候选、标记等;cardId 本身编码牌面)。
  //    例外「亮出的牌」(结算帧 params.revealedIds,如五谷丰登的候选):亮出即公开,
  //    帧存活期间被选走后牌面与归属仍是公开信息,不算泄漏。
  const framePublic = framePublicCardIds(state);
  const hidden = new Set<string>();
  for (const p of state.players) {
    if (p.index === seat) continue;
    for (const id of p.hand) {
      if (!framePublic.has(id)) hidden.add(id);
    }
  }
  for (const [id, seats] of activeFaceDown(state)) {
    if (!seats.includes(seat)) hidden.add(id);
  }
  if (hidden.size === 0) return;
  const allFound = new Set<string>();
  collectCardIds(vs.view, universe, allFound);
  for (const id of Object.keys(vs.view.cardMap)) allFound.add(id);
  const hiddenLeaks = [...allFound].filter((id) => hidden.has(id));
  expect(
    hiddenLeaks,
    `step ${step}: viewer ${seat} 的视图泄漏了隐藏牌 cardId: ${hiddenLeaks
      .map((id) => `${id}(${state.cardMap[id]?.name ?? '?'})`)
      .join(', ')}`,
  ).toEqual([]);
}

interface ActCandidate {
  seat: number;
  actions: ReturnType<typeof enumerateAvailableActions>;
  slot?: PendingSlot;
}

function candidatesOf(state: GameState): ActCandidate[] {
  const out: ActCandidate[] = [];
  const entries = [...state.pendingSlots.entries()];
  // 广播型 pending(无懈可击等)优先:它阻塞一切主动操作,且是「累积 skip」语义——
  // 必须逐座次推进,不能反复让同一个座次 skip(Set 幂等,否则永远凑不齐全员)。
  const broadcast = entries.find(([key]) => key < 0);
  if (broadcast) {
    const [, slot] = broadcast;
    const skipped = slot.skippedPlayers ?? new Set<number>();
    const seat = state.players.find((p) => p.alive && !skipped.has(p.index))?.index;
    if (seat !== undefined) {
      const view = buildView(state, seat);
      const actions = enumerateAvailableActions(view, seat, getActionsForPlayer(seat));
      appendRespondActions(view, getActionsForPlayer(seat), actions, seat);
      out.push({ seat, actions, slot });
    }
    return out;
  }
  // 阻塞型 pending 存在时,出牌窗口不可操作(引擎 hasBlockingPending 门控),只回应阻塞槽。
  const blocking = entries.filter(([, slot]) => slot.isBlocking);
  for (const [key, slot] of blocking.length > 0 ? blocking : entries) {
    if (key < 0) continue;
    const view = buildView(state, key);
    const actions = enumerateAvailableActions(view, key, getActionsForPlayer(key));
    appendRespondActions(view, getActionsForPlayer(key), actions, key);
    out.push({ seat: key, actions, slot });
  }
  return out;
}

describe('种子自对弈回归', () => {
  it('固定种子整局:枚举动作必被接受 + 视图收敛 + 无隐藏信息泄漏', async () => {
    const state = makeSelfPlayState(SEED);
    const engineErrors: Error[] = [];
    state.onError = (e) => engineErrors.push(e);

    await registerSkillsFromState(state);
    clearRegistry();
    for (const p of state.players) await registerSkillActions(p.index, p.skills);

    // 启动第一回合(与 开局.ts 的收尾一致:回合开始 → 阶段开始/结束(准备))。
    // 必须持有一个 run credit(runDetached,与 dispatch 的 execute 同款记账):主公的首个自动阶段里
    // 若有技能询问(如 裸衣 的摸牌阶段 confirm),applyAtom 会挂到 PendingSlot 上——在 run 里
    // group.suspend() 释放 credit,whenIdle 正常返回,询问由主循环回应;直接 await applyAtom
    // (无 credit)则挂起不放、卡到 30s 真实超时(超时路径还会绕过该询问、丢覆盖)。
    runDetached(state, async (s) => {
      await applyAtom(s, { type: '回合开始', player: 0 });
      await applyAtom(s, { type: '阶段开始', player: 0, phase: '准备' });
      await applyAtom(s, { type: '阶段结束', player: 0, phase: '准备' });
    });
    await whenIdle(state);

    const viewers = initViewers(state);
    let gameOver = false;
    let actions = 0;
    let silentWaits = 0;

    for (let step = 0; step < MAX_STEPS && actions < MAX_ACTIONS && !gameOver; step++) {
      pumpViewers(state, viewers);

      // 1) 视图收敛 + 2) 泄漏不变量(每步都查,失败点即第一个漂移 atom)
      for (let seat = 0; seat < state.players.length; seat++) {
        const authoritative = normalizeViewForCompare(buildView(state, seat));
        const incremental = normalizeViewForCompare(viewers[seat].view);
        const diffs = deepDiff(authoritative, incremental);
        expect(
          diffs,
          `step ${step}: viewer ${seat} 增量视图与 buildView 漂移:\n${diffs.join('\n')}`,
        ).toEqual([]);
        assertNoHiddenLeak(state, viewers, step, seat);
      }

      const over = await checkGameOver(state);
      if (over.gameOver) {
        gameOver = true;
        break;
      }

      // 死亡座次不得残留 pending 槽:死亡流程(runDeathFlow)在 alive=false 之后清理死者的槽位。
      const deadSeatSlots = [...state.pendingSlots.entries()].filter(
        ([key]) => key >= 0 && state.players[key] && state.players[key].alive !== true,
      );
      expect(
        deadSeatSlots.map(([key, slot]) => `${key}:${slot.atom.type}`),
        `step ${step}: 死亡座次残留 pending 槽`,
      ).toEqual([]);

      // silent 型卡牌回应(有手牌但无匹配牌):引擎本就不询问 target,slot 靠短延时自然超时。
      // 测试里直接触发该 slot 的超时(等价延时到点),不算动作、不算客户端缺口。
      const silentSlots = [...state.pendingSlots.entries()].filter(
        ([key, slot]) =>
          slot.isBlocking && buildView(state, key).pending?.responseMode === 'silent',
      );
      if (silentSlots.length > 0) {
        for (const [, slot] of silentSlots) await slot._fireTimeoutNow?.();
        await whenIdle(state);
        silentWaits++;
        continue;
      }

      const candidates = candidatesOf(state).filter((c) => c.actions.length > 0);
      expect(
        candidates.length,
        `step ${step}: 有 pending 但客户端枚举不出任何动作(客户端整类不可用)` +
          ` pending=[${[...state.pendingSlots.values()]
            .map((s) => {
              const raw = s.atom as Record<string, unknown>;
              return `${s.atom.type}(target=${raw['target'] ?? raw['player'] ?? '?'})`;
            })
            .join(',')}]`,
      ).toBeGreaterThan(0);

      // 选一个座次/动作:优先当前玩家的出牌窗口,其余按座次顺序(确定性)
      const cand = candidates.sort((a, b) => a.seat - b.seat)[0];
      const view = buildView(state, cand.seat);
      const chosen =
        pickBestAction(projectView(view), cand.actions) ??
        cand.actions[0];
      expect(chosen, `step ${step}: 无法选出一个动作`).toBeTruthy();

      const isBlocking = cand.slot ? cand.slot.isBlocking : true;
      const message = {
        ...chosen.message,
        ownerId: cand.seat,
        baseSeq: state.seq,
        ...(isBlocking ? { pendingSeq: state.seq } : {}),
      };

      const result = await dispatch(state, message);
      const settleError = await result.settle;
      if (settleError) throw settleError;
      const why =
        findActionEntry(state, message.skillId, cand.seat, message.actionType)?.validate(
          state,
          message.params,
        ) ?? 'action entry not found';
      expect(
        result.accepted,
        `step ${step}: 客户端枚举动作被引擎拒绝: ${chosen.description} ` +
          `(${message.skillId}:${message.actionType}) seat=${cand.seat} ` +
          `cur=${state.currentPlayerIndex} phase=${state.phase} ` +
          `params=${JSON.stringify(message.params)} why=${why}`,
      ).toBe(true);

      actions++;
      expect(engineErrors, `step ${step}: 引擎 execute 抛错`).toEqual([]);
    }

    expect(actions, '至少应推进若干动作').toBeGreaterThan(20);
    expect(silentWaits, 'silent 等待不应占主导(否则说明大量询问没有候选人)').toBeLessThan(
      MAX_ACTIONS,
    );
    expect(gameOver, `自对弈在 ${actions} 个动作内未分出胜负(策略可能陷入停滞)`).toBe(true);
  }, 60_000);
});

// tests/integration/opening-deal.test.ts
// 开局发牌契约:身份局主公额外 1 张(基础规则 1.1.4「主公额外摸 1 张(共 5 张)」),
// 1v1 无主公特权(全员 handSize)。
//
// 不在「出牌窗口」时断言手牌数:首回合摸牌阶段会再 +2。这里在「发牌」atom 的
// onStateChange 时刻抓快照,直接锁初始手牌数。
import { describe, it, expect } from 'vitest';
import { bootstrap, dispatch } from '../../src/engine/index';
import { createGameState } from '../../src/engine/types';
import type { GameState, PlayerState } from '../../src/engine/types';
import { allCharacters } from '../../src/engine/data/characters';
import { waitForStable } from '../engine-harness';
import { hasBlockingPending } from '../../src/engine/core/skill';
import '../../src/engine/atoms';

function makePlayer(index: number, name: string): PlayerState {
  return {
    index,
    name,
    character: '',
    health: 4,
    maxHealth: 4,
    alive: true,
    hand: [],
    equipment: {},
    skills: [],
    vars: {},
    marks: [],
    pendingTricks: [],
    tags: [],
    judgeZone: [],
  };
}

function makeState(playerCount: number): GameState {
  return createGameState({
    players: Array.from({ length: playerCount }, (_, i) => makePlayer(i, `P${i}`)),
    cardMap: {},
  });
}

async function waitForSlots(state: GameState, want: number): Promise<void> {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline && state.pendingSlots.size < want) {
    await new Promise((r) => setTimeout(r, 10));
  }
  await waitForStable(state);
}

interface CharCandidate {
  name: string;
  skills: string[];
}

async function selectCharacter(state: GameState, seat: number, character: string): Promise<void> {
  void dispatch(state, {
    skillId: '系统规则',
    actionType: '选将',
    ownerId: seat,
    params: { character },
    baseSeq: 0,
  });
  await waitForStable(state);
}

/** 依次应答所有选将 slot(等候新 slot 出现),直到没有选将 pending。 */
async function answerAllCharSelections(state: GameState): Promise<void> {
  const taken = new Set<string>();
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline && hasBlockingPending(state)) {
    const entry = [...state.pendingSlots.entries()].find(
      ([, slot]) => slot.atom.type === '选将询问',
    );
    if (!entry) break;
    const [seat, slot] = entry;
    const candidates = (slot.atom as unknown as { candidates?: CharCandidate[] }).candidates;
    const choice = candidates?.find((c) => !taken.has(c.name)) ?? candidates?.[0];
    if (!choice) break;
    taken.add(choice.name);
    await selectCharacter(state, seat, choice.name);
  }
}

function captureDealSizes(state: GameState): { sizes: number[] | null } {
  const out: { sizes: number[] | null } = { sizes: null };
  const prev = state.onStateChange;
  state.onStateChange = () => {
    prev?.();
    if (out.sizes) return;
    // onStateChange 触发时 atom 条目之后可能紧跟 cardMapSync 的 viewSync 条目
    // (发牌把牌从牌堆移进手牌会改变各视角可见性),故取最后一条 atom 条目。
    for (let i = state.atomHistory.length - 1; i >= 0; i--) {
      const entry = state.atomHistory[i];
      if (entry.kind !== 'atom') continue;
      if (entry.atom.type === '发牌') {
        out.sizes = state.players.map((p) => p.hand.length);
      }
      break;
    }
  };
  return out;
}

async function waitForDeal(capture: { sizes: number[] | null }): Promise<number[]> {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline && !capture.sizes) {
    await new Promise((r) => setTimeout(r, 10));
  }
  expect(capture.sizes, '未观察到「发牌」atom').toBeTruthy();
  return capture.sizes!;
}

describe('开局发牌:主公先手补偿', () => {
  it('身份局:主公 5 张、其余 4 张', async () => {
    const state = makeState(4);
    const capture = captureDealSizes(state);
    void bootstrap(state, {
      characters: allCharacters.map((c) => ({ name: c.name, skills: [...c.skills] })),
      playerCount: 4,
      seed: 7,
      gameId: 'opening-identity',
    });
    await waitForSlots(state, 1);
    await answerAllCharSelections(state);
    const sizes = await waitForDeal(capture);
    const lord = state.players.findIndex((p) => p.identity === '主公');
    expect(lord).toBeGreaterThanOrEqual(0);
    expect(sizes[lord]).toBe(5);
    for (const p of state.players) {
      if (p.index !== lord) expect(sizes[p.index]).toBe(4);
    }
  }, 20_000);

  it('1v1:无主公特权,双方各 4 张', async () => {
    const state = makeState(2);
    const capture = captureDealSizes(state);
    void bootstrap(state, {
      characters: allCharacters.map((c) => ({ name: c.name, skills: [...c.skills] })),
      playerCount: 2,
      seed: 11,
      gameId: 'opening-duel',
      mode: '1v1',
    });
    await waitForSlots(state, 2);
    await answerAllCharSelections(state);
    const sizes = await waitForDeal(capture);
    expect(sizes).toEqual([4, 4]);
  }, 20_000);
});

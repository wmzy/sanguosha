// core/create.ts — 对局构造:create() + GameConfig + resolveGameMode。
// 开局组合根(bootstrap/registerSkillsFromState/checkGameOver/规则包装载)在
// modes/bootstrap.ts(core 不感知 skills/*):本文件只保留纯 state 构造与零依赖查询。
import type { GameState } from '../types';
import { createGameState, PRE_SELECT_HEALTH } from '../types';
import { createStandardDeck } from './deck';
import { indexCards } from './card-map';
import type { GameMode } from '../rules/types';

export interface GameConfig {
  characters: Array<{ name: string; skills: string[] }>;
  playerCount: number;
  seed: number;
  gameId: string;
  handSize?: number;
  /** 操作倒计时秒数(房间配置,绝对值)。正值=秒数; 0=无限。未设置时各 atom 用自身默认秒数。 */
  timeoutSec?: number;
  /** 游戏模式(规则包)。默认 身份局。restore 时用于从快照恢复模式。 */
  mode?: GameMode;
  /** 玩家显示名(座次 i → 昵称)。缺省回退 player-{i}。 */
  playerNames?: string[];
}

/** 解析 state.config 中持久化的模式,缺省回退 身份局(兼容旧快照)。 */
export function resolveGameMode(state: GameState): GameMode {
  return state.config?.mode ?? '身份局';
}

export function create(gameConfig: GameConfig): GameState {
  const playerCount = Math.max(2, Math.min(8, gameConfig.playerCount));
  const stubPlayers = Array.from({ length: playerCount }, (_, i) => ({
    index: i,
    name: gameConfig.playerNames?.[i]?.trim() ?? `player-${i}`,
    character: '',
    health: PRE_SELECT_HEALTH,
    maxHealth: PRE_SELECT_HEALTH,
    alive: true,
    hand: [] as string[],
    equipment: {},
    skills: [] as string[],
    vars: {},
    marks: [],
    pendingTricks: [],
    tags: [],
  }));

  // 预填充 cardMap(所有标准牌),确保 initialView 在 bootstrap execute 之前发出时
  // cardMap 不为空。applyView 的 移动牌 通用 fallback 依赖 cardMap 查卡牌对象,
  // 若 cardMap 为空且后续被 state.cardMap = {} 替换引用,视图的 cardMap 引用就永远空了。
  const allCards = createStandardDeck();
  const cardMap = indexCards(allCards);

  const state = createGameState({ players: stubPlayers, cardMap });
  state.startedAt = state.clock.now();
  // config 持久化到 state(随快照序列化):mode 供 checkGameOver/开局 ruleset 解析,
  // timeoutSec 供各 atom 读取。timeoutSec 未设置时仍写入 config(仅含 mode)。
  state.config = {
    ...(gameConfig.timeoutSec !== undefined ? { timeoutSec: gameConfig.timeoutSec } : {}),
    ...(gameConfig.mode !== undefined ? { mode: gameConfig.mode } : {}),
  };
  return state;
}

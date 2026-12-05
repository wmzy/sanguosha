// src/ai/types.ts — AI 层公共类型(GameView 的 token 精简投影)。
import type { Card, GameView } from '../engine/types';

export interface AiViewSnapshot {
  viewer: number;
  currentPlayerIndex: number;
  phase: GameView['phase'];
  turn: { round: number };
  players: Array<{
    index: number;
    name: string;
    character: string;
    health: number;
    maxHealth: number;
    alive: boolean;
    handCount: number;
    hand?: Card[];
    equipment: GameView['players'][number]['equipment'];
    skills: string[];
    /** 玩家标记(横置/连环等)。横置状态以 'chained' 标记代表,
     *  AI 据此判断铁索连环应横置还是重置(toggle)。 */
    marks: Array<{ id: string; scope: number }>;
    identity?: string;
  }>;
  pending: {
    target: number;
    isBlocking: boolean;
    promptTitle: string;
    requestType: string;
    /** 选将询问时的候选武将列表（仅选将 pending 非空） */
    candidates?: Array<{ name: string; skills: string[]; baseId?: string }>;
    /** choosePlayer 类(突袭/激将/奋威/界再起 等)的合法目标列表(可能含自己)。
     *  引擎投影层(请求回应.toViewEvents/buildView)已把 filter 结果注入
     *  prompt.candidates(number[]),filter 本身无法跨进程序列化,故此处映射成
     *  index+name 供 AI 可读。bug 回归:此前只透传 选将询问 的 candidates,
     *  choosePlayer 候选丢失 → AI 经 MCP 看不到可选目标。 */
    playerCandidates?: Array<{ index: number; name: string }>;
  } | null;
  zones: { deckCount: number; discardPileCount: number };
  log: { time: number; player: number; text: string }[];
}

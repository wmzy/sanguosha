// src/client/headless/types.ts
// HeadlessGameClient 公开类型。框架无关（零 React 依赖）。
import type { GameView, ViewEvent } from '../../engine/types';
export type { AvailableAction } from '../../gameview/types';
import type { RoomConfig, ServerMessage } from '../../server/protocol';

/** 配置阶段房间准备状态（由 room_state 消息驱动）。 */
export interface RoomState {
  readyPlayers: string[];
  playerIds: string[];
  hostId: string | null;
  maxPlayers: number;
  config: RoomConfig;
  spectatorIds: string[];
  viewGrants: Record<string, number>;
  pendingViewRequests: Record<string, number>;
  /** 房间类型: normal=持久化; quick=纯内存 */
  roomType?: 'normal' | 'quick';
  /** 座位表: seats[i] = 座次 i 的 playerId, null=空座 */
  seats?: (string | null)[];
  /** 待处理座位交换: requesterId → { targetSeat, expiresAt } */
  pendingSeatSwaps?: Record<string, { targetSeat: number; expiresAt: number }>;
  /** 成员显示名: playerId(userId) → 昵称 */
  playerNames?: Record<string, string>;
}

export type ClientPhase = 'connecting' | 'lobby' | 'playing' | 'ended';

/** 重连状态(内部跟踪,供 hooks 映射为 ConnectionState)。
 *  - idle: 正常连接(或未连接),未在重连
 *  - reconnecting: 正在重连(等待退避或已发起重连 WS)
 *  - failed: 达到最大重试次数,放弃重连 */
export type ReconnectState = 'idle' | 'reconnecting' | 'failed';

export interface ChatMessage {
  playerId: string;
  seatIndex: number;
  text: string;
  timestamp: number;
}

export interface HeadlessCallbacks {
  onView?: (view: GameView, newEvents: ViewEvent[]) => void;
  onRoomState?: (state: RoomState | null) => void;
  onPhaseChange?: (phase: ClientPhase) => void;
  onGameOver?: (winner: string) => void;
  /** SSE actionRejected:协议 code 或引擎 validate 的人类可读文案,每条拒绝必报。
   *  HTTP 失败不走这里(只走 onError)——两条通道互斥,UI 才能对两类失败都提示而不重复。 */
  onActionRejected?: (reason?: string) => void;
  /** REST 请求失败(HTTP 非 2xx / 网络错误);action 的失败同时置位 rejected 标记。 */
  onError?: (err: Error) => void;
  /** 每条原始 ServerMessage 到达后调用（供宿主做展示层增强：telemetry/判定牌延迟等）。在 view 更新之后。 */
  onMessage?: (msg: ServerMessage) => void;
  /** 重连状态变化时调用。 */
  onReconnectStateChange?: (state: ReconnectState) => void;
  /** 本轮断线以来的重连尝试次数变化时调用(0=已恢复/未断线)。
   *  浏览器 EventSource 不暴露尝试次数,服务端也没有重连状态接口,这是 HGC 本地计数:
   *  每次连接失败(onerror)与每次手动重试(retryConnect)各记一次。 */
  onReconnectAttemptChange?: (attempt: number) => void;
  /** 收到聊天消息时调用。source 区分单条增量('chat')与全量历史('history')——
   *  历史批量必须整体替换本地状态,靠消息数量启发式会在「历史恰为 1 条」时
   *  被误判为增量,重连场景产生重复消息。 */
  onChat?: (messages: ChatMessage[], source: 'chat' | 'history') => void;
  /** 连接身份(roomId/playerId/isSpectator)变化时调用。
   *  触发点:REST 建房/加房/旁观响应返回、SSE room_joined、SSE role_changed。
   *  可选回调,不传则行为与之前完全一致(getter 轮询方不受影响)。 */
  onIdentityChange?: (identity: ConnectionIdentity) => void;
}

/** HGC 连接身份快照(onIdentityChange 回调载荷)。 */
export interface ConnectionIdentity {
  roomId: string | null;
  playerId: string | null;
  isSpectator: boolean;
}

/** AI 决策的核心输入：一个可直接执行的操作。 */

/** AI 友好的 view 投影（MCP 层用，精简 token）。见 spec §4.4 */
export type { AiViewSnapshot } from '../../ai/types';

// src/client/pages/multiplayer/LobbyStage.tsx
// lobby 阶段:顶栏 + 创建/加入/旁观三表单 + 房间列表(RoomListPanel)。
// 表单 state、房间列表拉取/删除、创建/加入/旁观 handler 全部收在本组件;房间数据走 MultiplayerRoomCtx。
import { useState } from 'react';
import type { KeyboardEvent, SubmitEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { css, cx } from '@linaria/core';
import { RoomListPanel } from '../../components/RoomListPanel';
import { pillShape } from '../../components/pillStyles';
import { useRoomList } from '../../hooks/useRoomList';
import { inputStyle } from '../../theme';
import { useMultiplayerRoomCtx } from './MultiplayerRoomCtx';
import { PasswordPromptDialog } from './PasswordPromptDialog';
import { StageErrorToast } from './StageScaffold';
import {
  title,
  subtitle,
  card,
  sectionTitle,
  formRow,
  label,
  divider,
  lobbyPage,
  topBar,
  topBarBtn,
  topBarTag,
  lobbyLayout,
  lobbyMain,
  lobbySide,
  GAME_MODE_OPTIONS,
} from './multiplayerStyles';
import type { RoomConfig } from '../../../server/protocol';
import type { GameMode } from '../../../engine/rules/types';

/* ── 表单主按钮:与全站幽灵药丸体系同语言(形状基类见 components/pillStyles)──
   实心金渐变主操作面;formBtnGhost 为其蓝系幽灵变体。 */
const formBtnLook = css`
  border-color: rgba(217, 180, 92, 0.55);
  padding: 10px 18px;
  background: linear-gradient(rgba(240, 178, 60, 0.94), rgba(206, 138, 30, 0.94));
  color: #2b1c05;
  font-size: 14px;
  font-weight: bold;
  letter-spacing: 1px;
  width: 100%;
  box-shadow:
    inset 0 1px 0 rgba(255, 240, 200, 0.3),
    0 4px 14px rgba(206, 138, 30, 0.32);
  &:hover {
    filter: brightness(1.07);
    transform: translateY(-1px);
  }
  &:disabled {
    opacity: 0.55;
    cursor: wait;
    transform: none;
  }
`;
const formBtn = `${pillShape} ${formBtnLook}`;
const formBtnGhost = css`
  border-color: rgba(82, 150, 220, 0.55);
  background: rgba(52, 120, 200, 0.12);
  color: #7db8e8;
  font-weight: normal;
  letter-spacing: 0.5px;
  box-shadow: none;
  &:hover {
    border-color: rgba(120, 180, 240, 0.8);
    background: rgba(52, 120, 200, 0.22);
    filter: none;
    transform: translateY(-1px);
  }
`;

/** 表单提交包装:阻止默认导航后执行动作(Enter 隐式提交 / 按钮点击共用一条路径)。 */
function submitWith(run: () => void) {
  return (e: SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    run();
  };
}

/** 输入框内回车提交所在表单:走 requestSubmit(与点击提交按钮同一条 submit 事件路径),
 *  并 preventDefault 抑制原生隐式提交,避免浏览器里触发两次;按住 Enter 的重复事件忽略。
 *  jsdom 不做隐式提交但实现了 requestSubmit;更老的环境缺失 requestSubmit 时不拦截,
 *  回落原生隐式提交。 */
function submitOnEnter(e: KeyboardEvent<HTMLInputElement>) {
  if (e.key !== 'Enter' || e.repeat) return;
  const form = e.currentTarget.form;
  if (!form || typeof form.requestSubmit !== 'function') return;
  e.preventDefault();
  form.requestSubmit();
}

export function LobbyStage() {
  const mp = useMultiplayerRoomCtx();
  const navigate = useNavigate();

  // lobby 阶段表单状态
  const [createName, setCreateName] = useState('');
  const [createMax, setCreateMax] = useState(2);
  const [createRoomType, setCreateRoomType] = useState<'quick' | 'normal'>('quick');
  const [createGameMode, setCreateGameMode] = useState<GameMode>('身份局');
  const [createPassword, setCreatePassword] = useState('');
  const [joinCode, setJoinCode] = useState('');
  const [spectateCode, setSpectateCode] = useState('');

  // lobby 阶段房间列表:拉取/删除共用 useRoomList,每 5s 自动刷新——
  // 演示时 AI 房间往往在页面打开之后才创建,只能手刷会让观众错过开局。
  // 失败静默 warn(缺省语义),不干扰用户主流程。
  const { rooms, refresh: fetchRooms, removeRoom: handleDeleteRoom } = useRoomList('multiplayer', {
    pollIntervalMs: 5000,
  });

  const handleCreate = () => {
    // 建房在途时忽略重复提交(回车/请求提交路径不经过禁用按钮的点击拦截)
    if (mp.isCreating) return;
    // 1v1 固定两人;身份局沿用所选人数。config 传部分字段,服务端 normalizeRoomConfig 补全。
    const max = createGameMode === '1v1' ? 2 : createMax;
    const password = createPassword.trim();
    mp.createRoom(createName.trim(), max, { gameMode: createGameMode } as unknown as RoomConfig, createRoomType, password || undefined);
  };

  const handleJoin = () => {
    if (mp.joiningMode !== null) return;
    const code = joinCode.trim().toUpperCase();
    if (code.length < 1) return;
    mp.joinRoom(code);
  };

  const handleSpectate = () => {
    if (mp.joiningMode !== null) return;
    const code = spectateCode.trim().toUpperCase();
    if (code.length < 1) return;
    mp.joinAsSpectator(code);
  };

  // 加入/旁观共用同一在途态:任一在途时两个按钮都禁用,按钮文案标明进行中的动作
  const joining = mp.joiningMode !== null;

  return (
    <div className={lobbyPage}>
      {/* 顶栏:返回首页常驻页面顶部(滚动跟随) */}
      <header className={topBar}>
        <button className={topBarBtn} onClick={() => navigate('/')}>
          ← 返回首页
        </button>
        <span className={topBarTag}>多人对战</span>
      </header>
      <div className={lobbyLayout}>
        <div className={lobbyMain}>
          <h1 className={title}>多人游戏</h1>
          <p className={subtitle}>创建房间或选择房间加入</p>
          <div className={card}>
          <div className={sectionTitle}>创建房间</div>
          <form className={formRow} onSubmit={submitWith(handleCreate)}>
            <label className={label} htmlFor="lobby-create-name">房间名（可选）</label>
            <input
              id="lobby-create-name"
              className={inputStyle}
              value={createName}
              onChange={(e) => setCreateName(e.target.value)}
              onKeyDown={submitOnEnter}
              placeholder="自动生成房间名"
            />
            <label className={label} htmlFor="lobby-create-type">房间类型</label>
            <select
              id="lobby-create-type"
              className={inputStyle}
              value={createRoomType}
              onChange={(e) => setCreateRoomType(e.target.value as 'quick' | 'normal')}
            >
              <option value="quick">快速房间（人走自动销毁）</option>
              <option value="normal">普通房间（持久保留）</option>
            </select>
            <label className={label} htmlFor="lobby-create-mode">游戏模式</label>
            <select
              id="lobby-create-mode"
              className={inputStyle}
              value={createGameMode}
              onChange={(e) => setCreateGameMode(e.target.value as GameMode)}
            >
              {GAME_MODE_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
            {createGameMode === '身份局' && (
              <>
                <label className={label} htmlFor="lobby-create-max">玩家人数（2-8）</label>
                <input
                  id="lobby-create-max"
                  className={inputStyle}
                  type="number"
                  min={2}
                  max={8}
                  value={createMax}
                  onChange={(e) => setCreateMax(Number(e.target.value) || 0)}
                  onBlur={() => setCreateMax(Math.min(Math.max(createMax || 2, 2), 8))}
                  onKeyDown={submitOnEnter}
                />
              </>
            )}
            <label className={label} htmlFor="lobby-create-password">房间密码（可选，留空不设密码）</label>
            <input
              id="lobby-create-password"
              className={inputStyle}
              type="password"
              value={createPassword}
              onChange={(e) => setCreatePassword(e.target.value)}
              onKeyDown={submitOnEnter}
              placeholder="最多 32 位"
              maxLength={32}
            />
            <button type="submit" className={formBtn} disabled={mp.isCreating}>
              {mp.isCreating ? '创建中…' : '创建房间'}
            </button>
          </form>
          <div className={divider} />
          <div className={sectionTitle}>加入房间</div>
          <form className={formRow} onSubmit={submitWith(handleJoin)}>
            <label className={label} htmlFor="lobby-join-code">房间码</label>
            <input
              id="lobby-join-code"
              className={inputStyle}
              value={joinCode}
              onChange={(e) => setJoinCode(e.target.value.toUpperCase())}
              onKeyDown={submitOnEnter}
              placeholder="输入6位房间码"
              maxLength={8}
            />
            <button type="submit" className={cx(formBtn, formBtnGhost)} disabled={joining}>
              {mp.joiningMode === 'join' ? '加入中…' : '加入房间'}
            </button>
          </form>
          <div className={divider} />
          <div className={sectionTitle}>旁观房间</div>
          <form className={formRow} onSubmit={submitWith(handleSpectate)}>
            <label className={label} htmlFor="lobby-spectate-code">房间码（以旁观者身份加入）</label>
            <input
              id="lobby-spectate-code"
              className={inputStyle}
              value={spectateCode}
              onChange={(e) => setSpectateCode(e.target.value.toUpperCase())}
              onKeyDown={submitOnEnter}
              placeholder="输入6位房间码"
              maxLength={8}
            />
            <button type="submit" className={cx(formBtn, formBtnGhost)} disabled={joining}>
              {mp.joiningMode === 'spectate' ? '旁观中…' : '👁 旁观加入'}
            </button>
          </form>
          </div>
        </div>
        <aside className={lobbySide}>
          <RoomListPanel
            rooms={rooms}
            onRefresh={fetchRooms}
            onJoin={mp.joinRoom}
            onDelete={handleDeleteRoom}
            onSpectate={mp.joinAsSpectator}
            emptyText="暂无公开房间"
            currentPlayerId={mp.playerId}
          />
        </aside>
      </div>
      <StageErrorToast />
      {mp.passwordPrompt && (
        <PasswordPromptDialog
          roomId={mp.passwordPrompt.roomId}
          mode={mp.passwordPrompt.mode}
          error={mp.passwordPrompt.error ?? null}
          onSubmit={mp.submitRoomPassword}
          onCancel={mp.cancelRoomPassword}
        />
      )}
    </div>
  );
}

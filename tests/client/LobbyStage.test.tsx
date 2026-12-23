// @vitest-environment jsdom
// tests/client/LobbyStage.test.tsx
// LobbyStage 组件测试:label 与输入控件关联、回车提交表单、加入/旁观在途态禁用与文案。
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { LobbyStage } from '../../src/client/pages/multiplayer/LobbyStage';
import { MultiplayerRoomProvider } from '../../src/client/pages/multiplayer/MultiplayerRoomCtx';
import type { MultiplayerRoom } from '../../src/client/hooks/useMultiplayerRoom';

/** 仅提供 LobbyStage 会读取的字段;其余用断言绕过完整接口。 */
function makeMp(overrides: Partial<MultiplayerRoom> = {}): MultiplayerRoom {
  return {
    createRoom: vi.fn(),
    joinRoom: vi.fn(),
    joinAsSpectator: vi.fn(),
    playerId: 'pid-0',
    isCreating: false,
    joiningMode: null,
    passwordPrompt: null,
    errors: [],
    dismissError: vi.fn(),
    ...overrides,
  } as unknown as MultiplayerRoom;
}

async function renderLobby(mp: MultiplayerRoom) {
  const utils = render(
    <MemoryRouter>
      <MultiplayerRoomProvider value={mp}>
        <LobbyStage />
      </MultiplayerRoomProvider>
    </MemoryRouter>,
  );
  // 刷新 useRoomList 的挂载拉取,避免 act 警告
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
  return utils;
}

describe('LobbyStage 表单可访问性与回车提交', () => {
  beforeEach(() => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(JSON.stringify([]), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      ),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('每个输入控件都通过 htmlFor/id 关联到 label', async () => {
    await renderLobby(makeMp());
    expect(screen.getByLabelText('房间名（可选）')).toBeInTheDocument();
    expect(screen.getByLabelText('房间类型')).toBeInTheDocument();
    expect(screen.getByLabelText('游戏模式')).toBeInTheDocument();
    expect(screen.getByLabelText('玩家人数（2-8）')).toBeInTheDocument();
    expect(screen.getByLabelText('房间密码（可选，留空不设密码）')).toBeInTheDocument();
    expect(screen.getByLabelText('房间码')).toBeInTheDocument();
    expect(screen.getByLabelText('房间码（以旁观者身份加入）')).toBeInTheDocument();
  });

  it('在房间名输入框按 Enter 提交建房表单;按住重复的 Enter(e.repeat)忽略', async () => {
    const mp = makeMp();
    await renderLobby(mp);
    const nameInput = screen.getByLabelText('房间名（可选）');

    fireEvent.change(nameInput, { target: { value: '我的房' } });
    fireEvent.keyDown(nameInput, { key: 'Enter' });

    expect(mp.createRoom).toHaveBeenCalledTimes(1);
    expect(mp.createRoom).toHaveBeenCalledWith('我的房', 2, { gameMode: '身份局' }, 'quick', undefined);

    fireEvent.keyDown(nameInput, { key: 'Enter', repeat: true });
    expect(mp.createRoom).toHaveBeenCalledTimes(1);
  });

  it('点击创建按钮同样提交(与 Enter 走同一条表单链路)', async () => {
    const mp = makeMp();
    await renderLobby(mp);
    fireEvent.click(screen.getByRole('button', { name: '创建房间' }));
    expect(mp.createRoom).toHaveBeenCalledTimes(1);
  });

  it('在房间码输入框按 Enter 提交加入房间(大写规范化)', async () => {
    const mp = makeMp();
    await renderLobby(mp);
    const joinInput = screen.getByLabelText('房间码');
    fireEvent.change(joinInput, { target: { value: 'abc123' } });
    fireEvent.keyDown(joinInput, { key: 'Enter' });
    expect(mp.joinRoom).toHaveBeenCalledTimes(1);
    expect(mp.joinRoom).toHaveBeenCalledWith('ABC123');
  });

  it('旁观房间表单提交调用 joinAsSpectator', async () => {
    const mp = makeMp();
    await renderLobby(mp);
    const spectateInput = screen.getByLabelText('房间码（以旁观者身份加入）');
    fireEvent.change(spectateInput, { target: { value: 'xyz789' } });
    fireEvent.click(screen.getByRole('button', { name: /旁观加入/ }));
    expect(mp.joinAsSpectator).toHaveBeenCalledTimes(1);
    expect(mp.joinAsSpectator).toHaveBeenCalledWith('XYZ789');
  });

  it('加入在途时加入/旁观按钮禁用,加入按钮显示「加入中…」', async () => {
    await renderLobby(makeMp({ joiningMode: 'join' }));
    const joinBtn = screen.getByRole('button', { name: '加入中…' });
    expect(joinBtn).toBeDisabled();
    expect(screen.getByRole('button', { name: /旁观加入/ })).toBeDisabled();
    // 创建不受加入在途影响
    expect(screen.getByRole('button', { name: '创建房间' })).toBeEnabled();
  });

  it('旁观在途时旁观按钮显示「旁观中…」,两按钮均禁用', async () => {
    await renderLobby(makeMp({ joiningMode: 'spectate' }));
    expect(screen.getByRole('button', { name: '旁观中…' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '加入房间' })).toBeDisabled();
  });

  it('在途时表单回车不再重复提交(建房/加入/旁观)', async () => {
    const creating = makeMp({ isCreating: true });
    const { unmount } = await renderLobby(creating);
    const nameInput = screen.getByLabelText('房间名（可选）');
    fireEvent.change(nameInput, { target: { value: '我的房' } });
    fireEvent.keyDown(nameInput, { key: 'Enter' });
    expect(creating.createRoom).not.toHaveBeenCalled();
    unmount();

    const joining = makeMp({ joiningMode: 'join' });
    await renderLobby(joining);
    const joinInput = screen.getByLabelText('房间码');
    fireEvent.change(joinInput, { target: { value: 'abc123' } });
    fireEvent.keyDown(joinInput, { key: 'Enter' });
    const spectateInput = screen.getByLabelText('房间码（以旁观者身份加入）');
    fireEvent.change(spectateInput, { target: { value: 'xyz789' } });
    fireEvent.keyDown(spectateInput, { key: 'Enter' });
    expect(joining.joinRoom).not.toHaveBeenCalled();
    expect(joining.joinAsSpectator).not.toHaveBeenCalled();
  });
});

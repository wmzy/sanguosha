// @vitest-environment jsdom
// tests/client/multiplayer-banners.test.tsx
// 重连横幅(重连时长/尝试次数/失败重试)与错误 toast 堆叠(role="alert"、多条同时可见、单条关闭)测试。
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { ReconnectBanner } from '../../src/client/pages/multiplayer/ReconnectBanner';
import { ErrorToast } from '../../src/client/pages/multiplayer/ErrorToast';
import { StageErrorToast, StageScaffold } from '../../src/client/pages/multiplayer/StageScaffold';
import { MultiplayerRoomProvider } from '../../src/client/pages/multiplayer/MultiplayerRoomCtx';
import type { MultiplayerRoom, RoomErrorToast } from '../../src/client/hooks/useMultiplayerRoom';

const BASE_TIME = 1_700_000_000_000;

function makeMp(overrides: Partial<MultiplayerRoom> = {}): MultiplayerRoom {
  return {
    connectionState: 'connected',
    reconnectAttempt: 0,
    reconnectSince: null,
    retryConnect: vi.fn(),
    leaveRoom: vi.fn(),
    errors: [],
    dismissError: vi.fn(),
    ...overrides,
  } as unknown as MultiplayerRoom;
}

function toast(id: number, message: string, persistent = false): RoomErrorToast {
  return { id, message, persistent };
}

describe('ReconnectBanner', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(BASE_TIME);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('重连中显示真实尝试次数与已重连时长,每秒刷新', () => {
    render(
      <ReconnectBanner
        connectionState="reconnecting"
        reconnectAttempt={3}
        reconnectSince={BASE_TIME - 12_000}
        onRetry={vi.fn()}
        onLeave={vi.fn()}
      />,
    );
    expect(screen.getByText('正在重连… 12s · 第 3 次')).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(screen.getByText('正在重连… 13s · 第 3 次')).toBeInTheDocument();
  });

  it('重连失败时提供「重试」与「返回大厅」两个按钮', () => {
    const onRetry = vi.fn();
    const onLeave = vi.fn();
    render(
      <ReconnectBanner
        connectionState="failed"
        reconnectAttempt={2}
        reconnectSince={BASE_TIME - 5000}
        onRetry={onRetry}
        onLeave={onLeave}
      />,
    );
    expect(screen.getByText('重连失败,请检查网络')).toBeInTheDocument();
    expect(screen.queryByText(/正在重连/)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    expect(onRetry).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: '返回大厅' }));
    expect(onLeave).toHaveBeenCalledTimes(1);
  });

  it('已连接时不渲染横幅', () => {
    const { container } = render(
      <ReconnectBanner
        connectionState="connected"
        reconnectAttempt={0}
        reconnectSince={null}
        onRetry={vi.fn()}
        onLeave={vi.fn()}
      />,
    );
    expect(container).toBeEmptyDOMElement();
  });
});

describe('错误 toast 堆叠', () => {
  it('ErrorToast 带 role="alert";不传 onClose 时为静态提示', () => {
    render(<ErrorToast message="录像生成中，请稍后再试" />);
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('录像生成中，请稍后再试');
    expect(alert).not.toHaveAttribute('title');
  });

  it('两条错误同时可见(role="alert"),点击其中一条只关闭该条', () => {
    const dismissError = vi.fn();
    const mp = makeMp({
      errors: [toast(1, '目标不在攻击范围内'), toast(2, '操作过于频繁')],
      dismissError,
    });
    render(
      <MultiplayerRoomProvider value={mp}>
        <StageErrorToast />
      </MultiplayerRoomProvider>,
    );
    const alerts = screen.getAllByRole('alert');
    expect(alerts).toHaveLength(2);
    expect(alerts[0]).toHaveTextContent('目标不在攻击范围内');
    expect(alerts[1]).toHaveTextContent('操作过于频繁');

    fireEvent.click(alerts[1]);
    expect(dismissError).toHaveBeenCalledTimes(1);
    expect(dismissError).toHaveBeenCalledWith(2);
  });

  it('无错误时不渲染任何 alert', () => {
    render(
      <MultiplayerRoomProvider value={makeMp()}>
        <StageErrorToast />
      </MultiplayerRoomProvider>,
    );
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});

describe('StageScaffold 接线', () => {
  it('重连横幅使用 hook 的重连数据与重试回调,并渲染错误 toast 堆叠', () => {
    const retryConnect = vi.fn();
    const leaveRoom = vi.fn();
    const mp = makeMp({
      connectionState: 'failed',
      reconnectAttempt: 4,
      reconnectSince: BASE_TIME - 3000,
      retryConnect,
      leaveRoom,
      errors: [toast(7, '你已被房主移出房间', true)],
    });
    render(
      <MemoryRouter>
        <MultiplayerRoomProvider value={mp}>
          <StageScaffold>
            <div>舞台内容</div>
          </StageScaffold>
        </MultiplayerRoomProvider>
      </MemoryRouter>,
    );
    expect(screen.getByText('舞台内容')).toBeInTheDocument();
    expect(screen.getByText('重连失败,请检查网络')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('你已被房主移出房间');

    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    expect(retryConnect).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: '返回大厅' }));
    expect(leaveRoom).toHaveBeenCalledTimes(1);
  });

  it('errorToast=false 时不渲染错误 toast(EndedStage 无 view 分支保持原状)', () => {
    const mp = makeMp({ errors: [toast(1, '不该出现')] });
    render(
      <MemoryRouter>
        <MultiplayerRoomProvider value={mp}>
          <StageScaffold errorToast={false}>
            <div>舞台内容</div>
          </StageScaffold>
        </MultiplayerRoomProvider>
      </MemoryRouter>,
    );
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});

// 重连提示横幅:固定顶部,非阻塞(下方内容照常渲染,不阻止交互)。
// 两个分支都只给「返回大厅」:EventSource 的重连由浏览器接管,本连接没有可用的本地恢复
// 动作——流一旦断开,留在房间里只会看到冻结的画面,离开是唯一有意义的操作。
// reconnecting 显示进行中提示;failed 是浏览器放弃重连后的提示。
import { btnStyle, colors } from '../../theme';
import type { ConnectionState } from '../../hooks/useMultiplayerRoom';
import {
  btnVars,
  reconnectOverlay,
  reconnectFailedOverlay,
  reconnectSpinner,
} from './multiplayerStyles';

interface ReconnectBannerProps {
  connectionState: ConnectionState;
  /** 当前重连尝试次数 */
  reconnectAttempt: number;
  /** 离开房间并返回大厅 */
  onLeave: () => void;
}

export function ReconnectBanner({
  connectionState,
  reconnectAttempt,
  onLeave,
}: ReconnectBannerProps) {
  if (connectionState !== 'reconnecting' && connectionState !== 'failed') return null;
  const failed = connectionState === 'failed';
  return (
    <div className={failed ? reconnectFailedOverlay : reconnectOverlay}>
      {failed ? (
        <span>重连失败,请检查网络</span>
      ) : (
        <>
          <span className={reconnectSpinner} />
          <span>正在重连… (第 {reconnectAttempt} 次)</span>
        </>
      )}
      <button
        className={btnStyle}
        style={btnVars(colors.accent.darkRed, { padding: '4px 12px', fontSize: '12px' })}
        onClick={onLeave}
      >
        返回大厅
      </button>
    </div>
  );
}

// 重连提示横幅:固定顶部(z-index 9999),非阻塞(下方内容照常渲染,不阻止交互)。
// - reconnecting:浏览器 EventSource 自动重连进行中,显示已重连时长与本地累计的尝试次数。
// - failed:浏览器放弃自动重连,给「重试」(HGC.retryConnect 重新申请票据并开流,期间回到
//   reconnecting,再失败可继续重试)与「返回大厅」两个出口。
import { useEffect, useState } from 'react';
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
  /** 本轮断线以来第几次重连尝试(本地计数:每次连接失败/手动重试 +1) */
  reconnectAttempt: number;
  /** 本轮断线开始时间戳(ms);null=未断线 */
  reconnectSince: number | null;
  /** 重试:重新申请票据并开流(failed 态) */
  onRetry: () => void;
  /** 离开房间并返回大厅 */
  onLeave: () => void;
}

/** 自 since 起已过的整秒数,每秒重算;since 为 null 或变化(新一轮断线)时从 0 重新计。 */
function useElapsedSeconds(since: number | null): number {
  // 快照带 since:since 变化后旧快照作废,不用在 effect 里 setState 重置
  const [clock, setClock] = useState<{ since: number | null; now: number }>({ since: null, now: 0 });
  useEffect(() => {
    if (since === null) return;
    const timer = setInterval(() => setClock({ since, now: Date.now() }), 1000);
    return () => clearInterval(timer);
  }, [since]);
  if (since === null) return 0;
  // 尚未到首个 tick 或 since 刚变化时按当前时间直接算,挂载/重试后立即显示正确时长
  const now = clock.since === since ? clock.now : Date.now();
  return Math.max(0, Math.floor((now - since) / 1000));
}

export function ReconnectBanner({
  connectionState,
  reconnectAttempt,
  reconnectSince,
  onRetry,
  onLeave,
}: ReconnectBannerProps) {
  const elapsed = useElapsedSeconds(reconnectSince);
  if (connectionState !== 'reconnecting' && connectionState !== 'failed') return null;
  const failed = connectionState === 'failed';
  return (
    <div className={failed ? reconnectFailedOverlay : reconnectOverlay} role="status" aria-live="polite">
      {failed ? (
        <span>重连失败,请检查网络</span>
      ) : (
        <>
          <span className={reconnectSpinner} />
          <span>
            正在重连… {elapsed}s · 第 {reconnectAttempt} 次
          </span>
        </>
      )}
      {failed && (
        <button
          className={btnStyle}
          style={btnVars(colors.accent.gold, { padding: '4px 12px', fontSize: '12px' })}
          onClick={onRetry}
        >
          重试
        </button>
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

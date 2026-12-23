// src/client/pages/multiplayer/ErrorToast.tsx
// 错误提示 toast(role="alert"):统一各 stage 分支的错误反馈展示,样式/定位来自 theme 的
// errorToastStyle(右侧、距底 32vh、z-index 10200,见 theme.ts 注释)。
// stacked:作为错误堆叠容器里的条目渲染(固定定位交给容器);默认单条固定定位。
// 传 onClose 时可点击关闭(cursor + title);不传则为纯静态提示(如"录像生成中")。
import { errorToastStackItemStyle, errorToastStyle } from '../../theme';

export function ErrorToast({
  message,
  onClose,
  stacked = false,
}: {
  message: string;
  onClose?: () => void;
  stacked?: boolean;
}) {
  return (
    <div
      role="alert"
      className={stacked ? errorToastStackItemStyle : errorToastStyle}
      style={onClose ? { cursor: 'pointer' } : undefined}
      title={onClose ? '点击关闭' : undefined}
      onClick={onClose}
    >
      {message}
    </div>
  );
}

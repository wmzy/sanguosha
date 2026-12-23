// src/client/components/ConfirmDialog.tsx
// 应用内确认 / 提示对话框(入口 hook 见 hooks/useConfirm),替代 window.confirm / alert。
// 行为:打开时焦点落在「取消」(提示模式落在唯一按钮);Tab / Shift+Tab 焦点圈在对话框内;
// Esc = 取消;点击遮罩 = 取消;关闭后焦点回到触发元素。
// portal 到 document.body:挂载处可能有 transform 祖先(GameViewScaler)改变 fixed 的定位语义。
import {
  useEffect,
  useId,
  useRef,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type CSSProperties,
} from 'react';
import { createPortal } from 'react-dom';
import { css } from '@linaria/core';
import { btnStyle, colors } from '../theme';
import type { ConfirmOptions } from '../hooks/useConfirm';

/** 层级:高于错误提示(toast 10200)与游戏内遮罩(≤10110) */
const DIALOG_Z_INDEX = 10300;

/** 当前打开的对话框(useConfirm 持有并传入) */
export interface OpenDialog {
  mode: 'confirm' | 'alert';
  options: ConfirmOptions;
  resolve: (ok: boolean) => void;
  /** 打开时的焦点元素:关闭后焦点回到这里 */
  trigger: HTMLElement | null;
}

const overlay = css`
  position: fixed;
  inset: 0;
  z-index: ${DIALOG_Z_INDEX};
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(0, 0, 0, 0.62);
`;

const dialog = css`
  min-width: 300px;
  max-width: min(420px, 86vw);
  padding: 20px 22px 16px;
  border-radius: 12px;
  border: 1px solid rgba(241, 196, 15, 0.35);
  background: ${colors.bg.panel};
  color: ${colors.text.primary};
  box-shadow: 0 12px 40px rgba(0, 0, 0, 0.55);
`;

const dialogTitle = css`
  margin: 0 0 8px;
  font-size: 17px;
  font-weight: bold;
`;

const dialogMessage = css`
  margin: 0 0 16px;
  font-size: 14px;
  line-height: 1.6;
  color: ${colors.text.secondary};
  white-space: pre-wrap;
`;

const dialogButtons = css`
  display: flex;
  justify-content: flex-end;
  gap: 10px;
`;

const btnBg = (bg: string): CSSProperties => ({ '--btn-bg': bg } as CSSProperties);

/** 对话框内可获得焦点的元素(焦点圈的范围) */
const FOCUSABLE = 'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])';

interface ConfirmDialogProps {
  open: OpenDialog;
  /** 关闭并结算:ok = true 视为确认 / 已知晓 */
  onClose: (ok: boolean) => void;
}

export function ConfirmDialog({ open, onClose }: ConfirmDialogProps) {
  const { mode, options } = open;
  const isAlert = mode === 'alert';
  const titleId = useId();
  const messageId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);

  // Esc = 取消。监听在 document 并阻止继续冒泡到 window:大厅里的全局快捷键
  // (useHotkeys 挂在 window)不应在对话框打开时被触发。
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      onClose(isAlert);
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [isAlert, onClose]);

  // Tab / Shift+Tab 焦点圈在对话框内
  const trapFocus = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'Tab' || !dialogRef.current) return;
    const nodes = Array.from(dialogRef.current.querySelectorAll<HTMLElement>(FOCUSABLE));
    if (nodes.length === 0) return;
    const first = nodes[0];
    const last = nodes[nodes.length - 1];
    const active = document.activeElement;
    if (e.shiftKey && (active === first || active === dialogRef.current)) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && active === last) {
      e.preventDefault();
      first.focus();
    }
  };

  // 点击遮罩(事件目标是遮罩本身而非对话框内容)= 关闭
  const onBackdropMouseDown = (e: ReactMouseEvent<HTMLDivElement>) => {
    if (e.target === e.currentTarget) onClose(isAlert);
  };

  return createPortal(
    <div className={overlay} onMouseDown={onBackdropMouseDown}>
      <div
        ref={dialogRef}
        className={dialog}
        role={isAlert ? 'alertdialog' : 'dialog'}
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={options.message ? messageId : undefined}
        onKeyDown={trapFocus}
      >
        <h2 id={titleId} className={dialogTitle}>
          {options.title}
        </h2>
        {options.message && (
          <p id={messageId} className={dialogMessage}>
            {options.message}
          </p>
        )}
        <div className={dialogButtons}>
          {isAlert ? (
            <button
              type="button"
              className={btnStyle}
              style={btnBg(colors.accent.gold)}
              autoFocus
              onClick={() => onClose(true)}
            >
              知道了
            </button>
          ) : (
            <>
              <button
                type="button"
                className={btnStyle}
                style={btnBg(colors.bg.input)}
                autoFocus
                onClick={() => onClose(false)}
              >
                {options.cancelLabel ?? '取消'}
              </button>
              <button
                type="button"
                className={btnStyle}
                style={btnBg(options.danger ? colors.accent.darkRed : colors.accent.green)}
                onClick={() => onClose(true)}
              >
                {options.confirmLabel ?? '确认'}
              </button>
            </>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}

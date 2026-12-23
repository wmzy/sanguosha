// @vitest-environment jsdom
// tests/client/confirm-dialog.test.tsx
// ConfirmDialog / useConfirm:应用内确认与提示对话框的行为
// (焦点落点、焦点圈、Esc / 遮罩取消、关闭后焦点回到触发元素)。
import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { useConfirm } from '@/hooks/useConfirm';

function Harness({ onResult }: { onResult: (ok: boolean) => void }) {
  const { confirm, alert, dialog } = useConfirm();
  return (
    <>
      <button
        onClick={() =>
          void confirm({ title: '删除这条对局记录?', message: '录像将一并删除', danger: true }).then(
            (ok) => onResult(ok),
          )
        }
      >
        删除
      </button>
      <button onClick={() => void alert({ title: '加载录像失败' }).then(() => onResult(true))}>
        加载
      </button>
      {dialog}
    </>
  );
}

/** 聚焦触发按钮并点击(对话框关闭后焦点应回到它) */
function pressButton(name: string): HTMLButtonElement {
  const button = screen.getByRole<HTMLButtonElement>('button', { name });
  button.focus();
  fireEvent.click(button);
  return button;
}

describe('ConfirmDialog', () => {
  it('打开后焦点落在「取消」,标题与正文经 aria 关联', () => {
    render(<Harness onResult={vi.fn()} />);
    pressButton('删除');

    const dialog = screen.getByRole('dialog');
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(document.getElementById(dialog.getAttribute('aria-labelledby')!)?.textContent).toBe(
      '删除这条对局记录?',
    );
    expect(document.getElementById(dialog.getAttribute('aria-describedby')!)?.textContent).toBe(
      '录像将一并删除',
    );
    expect(document.activeElement).toBe(screen.getByRole('button', { name: '取消' }));
  });

  it('点「确认」resolve true 并关闭,焦点回到触发按钮', async () => {
    const onResult = vi.fn();
    render(<Harness onResult={onResult} />);
    const trigger = pressButton('删除');

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '确认' }));
    });

    expect(onResult).toHaveBeenCalledWith(true);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('Esc 与点击遮罩都取消(resolve false)', async () => {
    const onResult = vi.fn();
    render(<Harness onResult={onResult} />);

    pressButton('删除');
    await act(async () => {
      fireEvent.keyDown(document, { key: 'Escape' });
    });
    expect(onResult).toHaveBeenCalledWith(false);
    expect(screen.queryByRole('dialog')).toBeNull();

    pressButton('删除');
    await act(async () => {
      fireEvent.mouseDown(screen.getByRole('dialog').parentElement!);
    });
    expect(onResult).toHaveBeenCalledWith(false);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('Tab / Shift+Tab 焦点圈在对话框内', () => {
    render(<Harness onResult={vi.fn()} />);
    pressButton('删除');
    const cancel = screen.getByRole('button', { name: '取消' });
    const ok = screen.getByRole('button', { name: '确认' });

    fireEvent.keyDown(cancel, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(ok);

    fireEvent.keyDown(ok, { key: 'Tab' });
    expect(document.activeElement).toBe(cancel);
  });

  it('提示模式:单按钮「知道了」,点击后关闭', async () => {
    const onResult = vi.fn();
    render(<Harness onResult={onResult} />);
    pressButton('加载');

    expect(screen.getByRole('alertdialog')).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: '知道了' }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '知道了' }));
    });
    expect(onResult).toHaveBeenCalledWith(true);
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });
});

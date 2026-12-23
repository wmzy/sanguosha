// src/client/hooks/useConfirm.ts
// 应用内确认 / 提示对话框的入口 hook(对话框组件见 components/ConfirmDialog),
// 替代 window.confirm / alert:原生弹窗阻塞整个页面、样式与游戏不一致、也无法自动化测试。
import { useCallback, useRef, useState, type ReactNode } from 'react';
import { ConfirmDialog, type OpenDialog } from '../components/ConfirmDialog';

export interface ConfirmOptions {
  title: string;
  /** 正文(可选) */
  message?: string;
  /** 确认按钮文案,默认「确认」 */
  confirmLabel?: string;
  /** 取消按钮文案,默认「取消」 */
  cancelLabel?: string;
  /** 危险操作(删除 / 踢出):确认按钮用危险色 */
  danger?: boolean;
}

/** 提示模式(单按钮「知道了」)的选项 */
export interface AlertOptions {
  title: string;
  message?: string;
}

export interface UseConfirmResult {
  /** 确认对话框:resolve true = 确认;false = 取消 / Esc / 点击遮罩 */
  confirm: (options: ConfirmOptions) => Promise<boolean>;
  /** 提示对话框(单按钮) */
  alert: (options: AlertOptions) => Promise<void>;
  /** 要渲染在组件树里的对话框节点 */
  dialog: ReactNode;
}

/**
 * 确认 / 提示对话框入口。用法:
 *   const { confirm, dialog } = useConfirm();
 *   if (await confirm({ title: '确定删除吗?', danger: true })) { ... }
 *   return <>{content}{dialog}</>
 */
export function useConfirm(): UseConfirmResult {
  const [open, setOpen] = useState<OpenDialog | null>(null);
  // 当前对话框用 ref 持有:关闭时同步 resolve,不经 setState 更新函数做副作用
  const openRef = useRef<OpenDialog | null>(null);

  const show = useCallback((mode: 'confirm' | 'alert', options: ConfirmOptions) => {
    // 同一时刻只保留一个对话框:后开的顶掉先开的,先开的按取消结算
    openRef.current?.resolve(false);
    return new Promise<boolean>((resolve) => {
      const next: OpenDialog = {
        mode,
        options,
        resolve,
        trigger: document.activeElement instanceof HTMLElement ? document.activeElement : null,
      };
      openRef.current = next;
      setOpen(next);
    });
  }, []);

  const close = useCallback((ok: boolean) => {
    const current = openRef.current;
    openRef.current = null;
    setOpen(null);
    current?.resolve(ok);
    // 焦点回到触发元素:在关闭时做,而不是放进对话框的卸载清理——开发态 StrictMode
    // 会在挂载后模拟一次卸载,卸载清理会把刚落到「取消」上的焦点立刻抢回触发元素。
    // 触发元素已不在文档里时 focus() 无效果。
    current?.trigger?.focus();
  }, []);

  const confirm = useCallback((options: ConfirmOptions) => show('confirm', options), [show]);
  const alert = useCallback(
    async (options: AlertOptions) => {
      await show('alert', options);
    },
    [show],
  );

  return {
    confirm,
    alert,
    dialog: open ? <ConfirmDialog open={open} onClose={close} /> : null,
  };
}

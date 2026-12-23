// @vitest-environment jsdom
// tests/client/narrow-screen-hint.test.tsx
// NarrowScreenHint:触屏手机竖屏 → 全屏「请横屏游玩」遮罩;非触屏窄窗口 → 顶部提示条。
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NarrowScreenHint } from '@/components/NarrowScreenHint';

type Listener = (e: { matches: boolean }) => void;

/** 替换 window.matchMedia:按查询串返回是否匹配,并支持测试里触发 change。 */
function stubMedia(matchesOf: (query: string) => boolean): { change: (query: string, matches: boolean) => void } {
  const listeners = new Map<string, Set<Listener>>();
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: vi.fn((query: string) => ({
      matches: matchesOf(query),
      media: query,
      addEventListener: (_: 'change', l: Listener) => {
        if (!listeners.has(query)) listeners.set(query, new Set());
        listeners.get(query)!.add(l);
      },
      removeEventListener: (_: 'change', l: Listener) => listeners.get(query)?.delete(l),
    })),
  });
  return {
    change: (query, matches) => {
      for (const l of listeners.get(query) ?? []) l({ matches });
    },
  };
}

const PORTRAIT_PHONE = '(pointer: coarse) and (orientation: portrait) and (max-width: 600px)';
const NARROW = '(max-width: 900px) and (pointer: fine)';

afterEach(() => {
  Object.defineProperty(window, 'matchMedia', { configurable: true, writable: true, value: undefined });
});

describe('NarrowScreenHint', () => {
  it('触屏手机竖屏:全屏「请横屏游玩」遮罩,「仍然继续」可关闭且不显示窄窗口提示条', () => {
    stubMedia((q) => q === PORTRAIT_PHONE);
    render(<NarrowScreenHint />);

    const dialog = screen.getByRole('dialog');
    expect(dialog.textContent).toContain('请横屏游玩');
    expect(screen.queryByText(/建议桌面浏览器游玩/)).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '仍然继续' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('转回横屏后遮罩消失;再次竖屏重新提示', () => {
    let portrait = true;
    const media = stubMedia((q) => (q === PORTRAIT_PHONE ? portrait : false));
    render(<NarrowScreenHint />);
    expect(screen.getByRole('dialog')).toBeTruthy();

    act(() => {
      portrait = false;
      media.change(PORTRAIT_PHONE, false);
    });
    expect(screen.queryByRole('dialog')).toBeNull();

    act(() => {
      portrait = true;
      media.change(PORTRAIT_PHONE, true);
    });
    expect(screen.getByRole('dialog')).toBeTruthy();
  });

  it('手机横屏:不显示任何提示', () => {
    stubMedia(() => false);
    render(<NarrowScreenHint />);
    expect(document.body.textContent).not.toContain('请横屏游玩');
    expect(document.body.textContent).not.toContain('建议桌面浏览器游玩');
  });

  it('非触屏窄窗口:顶部提示条,可关闭', () => {
    stubMedia((q) => q === NARROW);
    render(<NarrowScreenHint />);
    expect(screen.getByRole('status').textContent).toContain('建议桌面浏览器游玩');

    fireEvent.click(screen.getByRole('button', { name: '关闭提示' }));
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('没有 matchMedia 时什么都不渲染、不抛错', () => {
    render(<NarrowScreenHint />);
    expect(document.body.textContent).toBe('');
  });
});

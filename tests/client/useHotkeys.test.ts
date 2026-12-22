// @vitest-environment jsdom
// tests/client/useHotkeys.test.ts
// useHotkeys:按住不放的自动重复不得把同一条命令连发;普通 keydown 照常派发。
import { describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { useHotkeys } from '../../src/client/hooks/useHotkeys';

function press(key: string, repeat = false): void {
  act(() => {
    window.dispatchEvent(
      new KeyboardEvent('keydown', { key, repeat, bubbles: true, cancelable: true }),
    );
  });
}

describe('useHotkeys', () => {
  it('按住不放(keydown repeat)只派发第一次按下', () => {
    const space = vi.fn();
    renderHook(() => useHotkeys({ space }));

    press(' ');
    press(' ', true);
    press(' ', true);

    expect(space).toHaveBeenCalledTimes(1);
  });

  it('松开后再次按下照常派发', () => {
    const e = vi.fn();
    renderHook(() => useHotkeys({ e }));

    press('e');
    press('e');

    expect(e).toHaveBeenCalledTimes(2);
  });
});

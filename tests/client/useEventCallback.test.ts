// @vitest-environment jsdom
// useEventCallback:稳定引用 + 始终执行最新闭包。
// 这是 memo comparator 命中的前置机制:PlayerCardLarge/EquipColumn/HandCard/PlayerSeatView
// 逐项比较 handler 引用,handler 随 view 重建则 comparator 恒失配。
import { renderHook } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import { useEventCallback } from '@/hooks/useEventCallback';

describe('useEventCallback', () => {
  it('引用跨重渲染恒定(每次渲染传入新函数也不变)', () => {
    const { result, rerender } = renderHook(({ fn }: { fn: () => void }) => useEventCallback(fn), {
      initialProps: { fn: () => {} },
    });
    const first = result.current;
    rerender({ fn: () => {} });
    expect(result.current).toBe(first);
    rerender({ fn: () => {} });
    expect(result.current).toBe(first);
  });

  it('调用时执行最新一次渲染的闭包,不是首次渲染的陈旧闭包', () => {
    const seen: string[] = [];
    const { result, rerender } = renderHook(
      ({ tag }: { tag: string }) => useEventCallback(() => seen.push(tag)),
      { initialProps: { tag: 'first' } },
    );
    // 用「首次渲染拿到」的引用调用,必须看到第二次渲染的 tag
    const stable = result.current;
    rerender({ tag: 'second' });
    stable();
    expect(seen).toEqual(['second']);
    rerender({ tag: 'third' });
    stable();
    expect(seen).toEqual(['second', 'third']);
  });

  it('参数与返回值原样透传', () => {
    const { result } = renderHook(() =>
      useEventCallback((a: number, b: string) => `${a}:${b}`),
    );
    expect(result.current(7, 'x')).toBe('7:x');
  });

  it('同一渲染内多次调用各自取用当时的闭包(渲染期写入语义)', () => {
    const calls: number[] = [];
    const { result, rerender } = renderHook(
      ({ n }: { n: number }) => useEventCallback(() => calls.push(n)),
      { initialProps: { n: 1 } },
    );
    result.current();
    rerender({ n: 2 });
    result.current();
    expect(calls).toEqual([1, 2]);
    expect(vi.isMockFunction(result.current)).toBe(false);
  });
});

// @vitest-environment jsdom
// HotkeyHelp(顶栏 ⌨ 快捷键说明)守门测试:点按式说明面板(disclosure)。
// 背景:原先是原生多行 title,触屏看不到;现在按钮 aria-expanded / aria-controls,
// 面板列出全部快捷键,Esc 与点击面板外关闭。
import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HotkeyHelp } from '@/components/HotkeyHelp';

const trigger = () => screen.getByRole('button', { name: '键盘快捷键说明' });
const panel = () => screen.queryByRole('region', { name: '快捷键说明' });

/** 面板必须列出的快捷键(人工核对 GameView.tsx 里 useHotkeys 的绑定 + 座位键盘操作) */
const EXPECTED_KEYS: Array<[key: string, descFragment: string]> = [
  ['Enter', '出牌'],
  ['Esc', '取消'],
  ['Space', '不回应'],
  ['E', '结束回合'],
  ['1-9, 0', '第 n 张手牌'],
  ['← / →', '移动焦点'],
  ['Shift+Enter', '双击'],
];

afterEach(() => {
  document.body.innerHTML = '';
});

describe('HotkeyHelp · 快捷键说明面板', () => {
  it('初始收起:aria-expanded=false,无面板', () => {
    render(<HotkeyHelp />);
    expect(trigger()).toHaveAttribute('aria-expanded', 'false');
    expect(panel()).toBeNull();
  });

  it('点击按钮打开:面板出现并列出全部快捷键,aria-controls 指向面板', () => {
    render(<HotkeyHelp />);
    fireEvent.click(trigger());
    expect(trigger()).toHaveAttribute('aria-expanded', 'true');
    const p = panel();
    expect(p).not.toBeNull();
    expect(trigger()).toHaveAttribute('aria-controls', p!.id);
    for (const [key, desc] of EXPECTED_KEYS) {
      expect(p!.textContent).toContain(key);
      expect(p!.textContent).toContain(desc);
    }
  });

  it('Esc 关闭面板、焦点回到按钮,且不再冒泡到 window(不触发全局 Esc 取消选择)', () => {
    const onWindowKey = vi.fn();
    window.addEventListener('keydown', onWindowKey);
    try {
      render(<HotkeyHelp />);
      fireEvent.click(trigger());
      expect(panel()).not.toBeNull();
      fireEvent.keyDown(document.body, { key: 'Escape' });
      expect(panel()).toBeNull();
      expect(trigger()).toHaveAttribute('aria-expanded', 'false');
      expect(document.activeElement).toBe(trigger());
      expect(onWindowKey).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener('keydown', onWindowKey);
    }
  });

  it('点击面板内部不关闭,点击面板外关闭', () => {
    render(<HotkeyHelp />);
    fireEvent.click(trigger());
    fireEvent.mouseDown(panel()!);
    expect(panel()).not.toBeNull();
    fireEvent.mouseDown(document.body);
    expect(panel()).toBeNull();
    expect(trigger()).toHaveAttribute('aria-expanded', 'false');
  });

  it('再次点击按钮关闭', () => {
    render(<HotkeyHelp />);
    fireEvent.click(trigger());
    expect(panel()).not.toBeNull();
    fireEvent.click(trigger());
    expect(panel()).toBeNull();
  });
});

// src/client/components/HotkeyHelp.tsx
// 顶栏 ⌨ 快捷键说明:点按式说明面板(disclosure 模式),替代原先只能在鼠标悬停时看到的原生多行 title。
//
// 交互:
//   · 按钮 aria-expanded / aria-controls 关联面板;面板 role="region" 列出全部快捷键。
//   · Esc 关闭并把焦点还给按钮,且不冒泡到 window(避免同一次 Esc 再触发全局「取消选择」)。
//   · 点击面板外(mousedown;触屏点按会先合成 mousedown)关闭。
//
// 快捷键清单来源:src/client/hooks/useHotkeys.ts 的键位归一化 + GameView.tsx 里 useHotkeys 的
// 实际绑定(enter / escape / space / e / 1-9 与 0)+ 座位卡键盘操作(PlayerSeatView:Enter/Space 选目标,
// ←/→ 切换座位,Shift+Enter 等价双击)。改绑定时同步更新 HOTKEY_HELP_SECTIONS。
import { useEffect, useId, useRef, useState } from 'react';
import * as styles from './gameViewStyles';

interface HotkeyHelpItem {
  keys: string;
  desc: string;
}

interface HotkeyHelpSection {
  title: string;
  items: readonly HotkeyHelpItem[];
}

/** 快捷键说明条目(改绑定时与 GameView.tsx 的 useHotkeys / PlayerSeatView 同步) */
const HOTKEY_HELP_SECTIONS: readonly HotkeyHelpSection[] = [
  {
    title: '全局',
    items: [
      { keys: 'Enter', desc: '出牌 / 打出回应牌 / 确认弃牌 / 转化·分配提交' },
      { keys: 'Esc', desc: '取消转化 / 撤销回应选牌 / 取消选择;本说明打开时先关闭说明' },
      { keys: 'Space', desc: '不回应' },
      { keys: 'E', desc: '结束回合' },
      { keys: '1-9, 0', desc: '选中第 n 张手牌(0=第 10 张;自由出牌 / 回应 / 弃牌时)' },
    ],
  },
  {
    title: '选目标(焦点在座位上时)',
    items: [
      { keys: 'Tab', desc: '进入座位圈(整圈只有一个 Tab 停靠点,选目标时落在第一个可选目标)' },
      { keys: '← / →', desc: '在座位间移动焦点' },
      { keys: 'Enter / Space', desc: '选定 / 取消该目标;不可选座位显示原因' },
      { keys: 'Shift+Enter', desc: '与双击座位卡相同(切换视角)' },
    ],
  },
  {
    title: '鼠标 / 触屏',
    items: [
      { keys: '双击手牌', desc: '回应时直接打出;无目标牌直接出' },
      { keys: '双击座位卡', desc: '切换视角(键盘等价:Shift+Enter)' },
    ],
  },
];

interface HotkeyHelpProps {
  /** 面板打开时通知外层(如收起顶栏同时打开的其它浮层) */
  onOpen?: () => void;
}

/** 顶栏 ⌨ 快捷键说明按钮 + 说明面板 */
export function HotkeyHelp({ onOpen }: HotkeyHelpProps) {
  const panelId = useId();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLSpanElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      // 说明面板是当前最上层:Esc 只关闭面板,不再传到 window 上的全局快捷键(取消选择)
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
      buttonRef.current?.focus();
    };
    const onMouseDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('mousedown', onMouseDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('mousedown', onMouseDown);
    };
  }, [open]);

  return (
    <span ref={rootRef} className={styles.hotkeyHelp}>
      <button
        ref={buttonRef}
        type="button"
        className={styles.toolbarBtn}
        title="键盘快捷键说明"
        aria-label="键盘快捷键说明"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => {
          if (!open) onOpen?.();
          setOpen(!open);
        }}
      >
        ⌨
      </button>
      {open && (
        <div id={panelId} className={styles.hotkeyHelpPanel} role="region" aria-label="快捷键说明">
          {HOTKEY_HELP_SECTIONS.map((section) => (
            <div key={section.title} className={styles.hotkeyHelpSection}>
              <div className={styles.hotkeyHelpSectionTitle}>{section.title}</div>
              {section.items.map((item) => (
                <div key={item.keys} className={styles.hotkeyHelpRow}>
                  <kbd className={styles.hotkeyHelpKey}>{item.keys}</kbd>
                  <span>{item.desc}</span>
                </div>
              ))}
            </div>
          ))}
          <div className={styles.hotkeyHelpFoot}>Esc 或点击面板外关闭</div>
        </div>
      )}
    </span>
  );
}

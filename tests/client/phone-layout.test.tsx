// @vitest-environment jsdom
// 手机横屏紧凑档(参照官方《三国杀》移动版横屏对局布局)的守门测试:
//   · 档位判定(layoutTierOf)与紧凑档座次位表(phoneSeatLayout)的环序 / 锚点;
//   · GameViewScaler 在紧凑档下的画布尺寸与 data-tier 钩子(全部紧凑档样式覆盖的入口);
//   · 座位在紧凑档渲染为头像位:点按查看详情 / 选目标 / 不可选原因三条路径;
//   · 座位详情弹层:焦点进入面板、Esc 与 ✕ 关闭并把焦点还给座位。
import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GameViewProvider, type GameViewCtxValue } from '@/components/GameViewCtx';
import { SeatArcLayout } from '@/components/SeatArcLayout';
import { SeatInspectPopover } from '@/components/SeatInspectPopover';
import { GameViewScaler } from '@/components/GameViewScaler';
import { layoutTierOf, PHONE_MAX_VIEWPORT_H } from '@/components/layoutTier';
import { phoneSeatLayout } from '../../src/gameview/gameViewHelpers';
import * as styles from '@/components/gameViewStyles';
import type { Card, GameView } from '@engine/types';

/** 元素是否带某个 linaria 类(测试环境下类名被 mock 成编号,不能按名字片段匹配) */
function hasClass(el: Element, cls: string): boolean {
  return el.className.toString().split(/\s+/).includes(cls);
}

const noop = () => {};

function makePlayer(index: number, name: string, over: Partial<GameView['players'][number]> = {}) {
  return {
    index,
    name,
    character: '',
    health: 4,
    maxHealth: 4,
    alive: true,
    equipment: {},
    skills: [],
    handCount: 0,
    hand: [],
    marks: [],
    distanceVars: {},
    ...over,
  } as GameView['players'][number];
}

function makeView(players: GameView['players']): GameView {
  return {
    viewer: 0,
    currentPlayerIndex: 0,
    phase: '出牌',
    turn: { round: 1, phase: '出牌', vars: {} },
    players,
    cardMap: {},
    pending: null,
    deadline: null,
    deadlineTotalMs: 0,
    log: [],
    settlementStack: [],
  };
}

function makeCtx(view: GameView, tier: 'desktop' | 'phone' = 'phone'): GameViewCtxValue {
  return {
    view,
    perspectiveIdx: 0,
    perspectiveName: 'P0',
    isSpectating: false,
    canOperate: true,
    currentPlayerName: 'P0',
    skillActions: [],
    send: noop,
    layoutTier: tier,
  };
}

type ArcProps = Parameters<typeof SeatArcLayout>[0];

function makeProps(over: Partial<ArcProps> = {}): ArcProps {
  return {
    orderedPlayers: [],
    currentPlayerName: 'P0',
    selectedNeedsTarget: false,
    selectedTargetNames: [],
    isTargetable: () => false,
    onTargetClick: noop,
    damageFlashIndices: new Map(),
    healFlashIndices: new Map(),
    hpChangeNumbers: new Map(),
    turnVersion: 0,
    ...over,
  };
}

/** 8 人局:自己 P0 + 七个对手 P1…P7 */
function eightPlayers(): GameView['players'] {
  return Array.from({ length: 8 }, (_, i) => makePlayer(i, `P${i}`));
}

afterEach(() => {
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

describe('布局档位', () => {
  it('手机横屏视口进入紧凑档,桌面 / 零尺寸保持桌面档', () => {
    expect(layoutTierOf(844, 390)).toBe('phone');
    expect(layoutTierOf(667, 320)).toBe('phone');
    expect(layoutTierOf(1366, 768)).toBe('desktop');
    expect(layoutTierOf(844, PHONE_MAX_VIEWPORT_H)).toBe('desktop');
    expect(layoutTierOf(0, 0)).toBe('desktop');
  });
});

describe('紧凑档座次位表', () => {
  it('1–7 个对手:位置互不重叠,环序从右侧下家起 → 顶排(自右向左)→ 左侧', () => {
    for (let n = 1; n <= 7; n += 1) {
      const positions = Array.from({ length: n }, (_, i) => phoneSeatLayout(n, i));
      const keys = positions.map((p) => `${p.anchor}:${p.x}:${p.y}`);
      expect(new Set(keys).size).toBe(n);
      for (const p of positions) expect([2, 76, 146]).toContain(p.y);
      if (n >= 2) {
        expect(positions[0].anchor).toBe('right');
        expect(positions[n - 1].anchor).toBe('left');
      }
      const topXs = positions.filter((p) => p.anchor === 'center').map((p) => p.x);
      for (let i = 1; i < topXs.length; i += 1) expect(topXs[i]).toBeLessThan(topXs[i - 1]);
    }
  });

  it('超出预设表的人数回退为顶排等距', () => {
    const xs = Array.from({ length: 9 }, (_, i) => phoneSeatLayout(9, i).x);
    expect(new Set(xs).size).toBe(9);
  });
});

describe('GameViewScaler · 紧凑档画布', () => {
  it('tier=phone:画布高 400、写入 data-tier(紧凑档样式覆盖的钩子)', () => {
    const { container } = render(
      <GameViewScaler tier="phone">
        <div>x</div>
      </GameViewScaler>,
    );
    const canvas = container.firstElementChild?.firstElementChild as HTMLElement;
    expect(canvas.dataset.tier).toBe('phone');
    expect(canvas.style.height).toBe('400px');
    expect(canvas.style.width).toBe('700px');
  });

  it('缺省桌面档:画布高 900、data-tier=desktop', () => {
    const { container } = render(
      <GameViewScaler>
        <div>x</div>
      </GameViewScaler>,
    );
    const canvas = container.firstElementChild?.firstElementChild as HTMLElement;
    expect(canvas.dataset.tier).toBe('desktop');
    expect(canvas.style.height).toBe('900px');
  });
});

describe('紧凑档座位头像位', () => {
  function renderCompactArc(propsOver: Partial<ArcProps> = {}, tier: 'desktop' | 'phone' = 'phone') {
    const view = makeView(
      eightPlayers().map((p, i) =>
        i === 1
          ? {
              ...p,
              character: '黄月英',
              health: 2,
              maxHealth: 3,
              handCount: 5,
              equipment: { 武器: 'card-1' },
            }
          : p,
      ),
    );
    view.cardMap['card-1'] = {
      id: 'card-1',
      name: '诸葛连弩',
      suit: '♣',
      rank: 'A',
    } as Card;
    const utils = render(
      <GameViewProvider value={makeCtx(view, tier)}>
        <SeatArcLayout {...makeProps({ orderedPlayers: view.players, ...propsOver })} />
      </GameViewProvider>,
    );
    const slots = () => Array.from(utils.container.querySelectorAll<HTMLElement>('[data-seat-arc-slot]'));
    const seats = () =>
      Array.from(utils.container.querySelectorAll<HTMLElement>('[data-seat-arc-slot] > [data-seat-index]'));
    return { ...utils, view, slots, seats };
  }

  it('座位渲染为头像位:武将名 / 体力 / 手牌数 / 装备槽都在,定位用紧凑档位表', () => {
    const { slots, seats } = renderCompactArc();
    expect(seats()).toHaveLength(7);
    for (const seat of seats()) {
      expect(hasClass(seat, styles.seatChip)).toBe(true);
      expect(hasClass(seat, styles.seatRoot)).toBe(false);
      expect(seat.getAttribute('role')).toBe('button');
    }
    expect(seats()[0].textContent).toContain('黄月英');
    expect(seats()[0].textContent).toContain('2/3');
    expect(seats()[0].textContent).toContain('5');
    // 装备只显示槽位图标,牌名进 title(完整牌面在详情弹层)
    expect(seats()[0].querySelector('[title="诸葛连弩（武器）"]')).not.toBeNull();

    // i=0 右侧下位 / i=1 右侧上位 / i=2 顶排右 …(与 phoneSeatLayout 同源)
    expect(slots()[0].style.getPropertyValue('--seat-top')).toBe('146px');
    expect(hasClass(slots()[0], styles.seatSlotAnchorRight)).toBe(true);
    expect(slots()[1].style.getPropertyValue('--seat-top')).toBe('76px');
    expect(slots()[2].style.getPropertyValue('--seat-left')).toBe('74%');
    expect(slots()[2].style.getPropertyValue('--seat-top')).toBe('2px');
    expect(hasClass(slots()[6], styles.seatSlotAnchorLeft)).toBe(true);
  });

  it('不在选目标模式:点按头像位 = 查看详情(不触发选目标)', () => {
    const inspect = vi.fn();
    const target = vi.fn();
    const { seats } = renderCompactArc({ onSeatInspect: inspect, onTargetClick: target });
    fireEvent.click(seats()[2]);
    expect(inspect).toHaveBeenCalledWith(3);
    expect(target).not.toHaveBeenCalled();
  });

  it('选目标模式:可选座位点按 = 选目标,不可选座位给出原因且不打开详情', () => {
    const inspect = vi.fn();
    const target = vi.fn();
    const { seats } = renderCompactArc({
      selectedNeedsTarget: true,
      isTargetable: (i) => i === 1,
      onSeatInspect: inspect,
      onTargetClick: target,
    });
    fireEvent.click(seats()[0]); // P1:可选
    expect(target).toHaveBeenCalledWith('P1');
    expect(inspect).not.toHaveBeenCalled();

    fireEvent.click(seats()[1]); // P2:不可选
    expect(target).toHaveBeenCalledTimes(1);
    expect(inspect).not.toHaveBeenCalled();
    expect(seats()[1].getAttribute('aria-disabled')).toBe('true');
    expect(document.getElementById(seats()[1].getAttribute('aria-describedby')!)?.textContent).toContain(
      '不可选择',
    );
  });

  it('键盘 Enter 在头像位上同样走查看详情', () => {
    const inspect = vi.fn();
    const { seats } = renderCompactArc({ onSeatInspect: inspect });
    fireEvent.keyDown(seats()[3], { key: 'Enter' });
    expect(inspect).toHaveBeenCalledWith(4);
  });

  it('桌面档不受影响:仍是完整座位卡', () => {
    const { seats } = renderCompactArc({}, 'desktop');
    expect(hasClass(seats()[0], styles.seatRoot)).toBe(true);
    expect(hasClass(seats()[0], styles.seatChip)).toBe(false);
  });
});

describe('座位详情弹层', () => {
  const weapon = {
    id: 'card-1',
    name: '诸葛连弩',
    suit: '♣',
    rank: 'A',
    description: '出牌阶段你可以无限出杀',
  } as Card;

  function mountPopover(props: { index: number | null; onClose: () => void }) {
    // 触发弹层的座位:弹层关闭后焦点应回到它
    const trigger = document.createElement('div');
    trigger.dataset.playerName = 'P1';
    trigger.dataset.seatIndex = '1';
    trigger.tabIndex = -1;
    document.body.appendChild(trigger);
    const view = makeView([
      makePlayer(0, 'P0'),
      makePlayer(1, 'P1', {
        character: '黄月英',
        skills: ['集智'],
        equipment: { 武器: 'card-1' },
      }),
    ]);
    view.cardMap['card-1'] = weapon;
    const utils = render(
      <GameViewProvider value={makeCtx(view)}>
        <SeatInspectPopover {...props} />
      </GameViewProvider>,
    );
    return { ...utils, trigger };
  }

  it('展示完整座位卡 + 技能 / 装备明细,焦点进入面板', () => {
    const onClose = vi.fn();
    const { container } = mountPopover({ index: 1, onClose });
    const dialog = screen.getByRole('dialog', { name: 'P1 的座位详情' });
    expect(dialog.textContent).toContain('集智');
    expect(dialog.textContent).toContain('诸葛连弩');
    expect(dialog.textContent).toContain('出牌阶段你可以无限出杀');
    // 左侧仍是桌面档的完整座位卡(不受紧凑档 --hero-card-h 缩小影响)
    expect(container.querySelector('[data-inspect-card]')).not.toBeNull();
    expect(hasClass(container.querySelector('[data-inspect-card]')!, styles.inspectCard)).toBe(true);
    expect(document.activeElement).toBe(dialog);
  });

  it('Esc 关闭并把焦点还给触发的座位', () => {
    const onClose = vi.fn();
    const { trigger } = mountPopover({ index: 1, onClose });
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(trigger);
  });

  it('✕ 按钮关闭', () => {
    const onClose = vi.fn();
    mountPopover({ index: 1, onClose });
    fireEvent.click(screen.getByRole('button', { name: '关闭' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('index 为 null 时不渲染', () => {
    const { container } = mountPopover({ index: null, onClose: noop });
    expect(container.textContent).toBe('');
  });
});

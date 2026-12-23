// @vitest-environment jsdom
// 手牌键盘可达 + Pointer Events 拖拽重排守门测试。
//
// 键盘:每张手牌 role=button + 漫游 tabIndex(焦点牌 / 首个选中牌 / 第一张为 0,其余 -1),
// Enter/Space 等同单击,左右方向键在相邻手牌间移动焦点(边界不循环)——数字键只覆盖前 10 张,
// 第 11 张起全靠方向键到达。
//
// 触控:拖拽重排从 HTML5 DnD(触屏无效)改为 Pointer Events——按下后移动超过阈值才算拖拽,
// 没过阈值的按下就是普通点击(单击选中 / 双击快出不受影响)。
//
// jsdom 29 自带 PointerEvent(fireEvent.pointerDown/Move/Up/Cancel 直接可用,init 里的
// pointerId/clientX/buttons 都能读到);但 jsdom 没有 setPointerCapture /
// hasPointerCapture / releasePointerCapture,且 getBoundingClientRect 恒为 0 ——
// 拖拽用例里对 Element.prototype 打桩记录捕获调用,并对牌元素 mock 矩形(每张宽 92、间距 50)。
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ComponentProps } from 'react';
import { HandArea } from '@/components/HandArea';
import { HandCard } from '@/components/HandCard';
import { GameViewProvider, type GameViewCtxValue } from '@/components/GameViewCtx';
import type { Card, GameView } from '@engine/types';
import type { PlayInteractionResult } from '@/hooks/usePlayInteraction';
import { makePlay } from './playFixture';

const noop = () => {};

function makeCard(id: string, name = '杀', rank = '7', suit: Card['suit'] = '♠'): Card {
  return { id, name, suit, color: '黑', rank, type: '基本牌' };
}

function makeHand(n: number): Card[] {
  return Array.from({ length: n }, (_, i) => makeCard(`c-${i + 1}`));
}

function makeView(): GameView {
  const player = (index: number): GameView['players'][number] => ({
    index,
    name: `P${index}`,
    character: '',
    health: 4,
    maxHealth: 4,
    alive: true,
    equipment: {},
    skills: [],
    handCount: 0,
    hand: [],
    marks: [],
  });
  return {
    viewer: 0,
    currentPlayerIndex: 0,
    phase: '出牌',
    turn: { round: 1, phase: '出牌', vars: {} },
    players: [player(0), player(1)],
    cardMap: {},
    pending: null,
    deadline: null,
    deadlineTotalMs: 0,
    log: [],
    settlementStack: [],
  };
}

function makeCtx(): GameViewCtxValue {
  return {
    view: makeView(),
    perspectiveIdx: 0,
    perspectiveName: 'P0',
    isSpectating: false,
    canOperate: true,
    currentPlayerName: 'P0',
    skillActions: [],
    send: noop,
  };
}

type AreaProps = ComponentProps<typeof HandArea>;

function makeProps(
  hand: Card[],
  playOver: Partial<PlayInteractionResult> = {},
  propsOver: Partial<AreaProps> = {},
): AreaProps {
  return {
    play: makePlay(playOver),
    phase: '出牌',
    isSpectating: false,
    perspectiveHand: hand,
    spectatorHandCount: 0,
    handListRef: { current: null },
    orderedHand: hand,
    handleDragStart: noop,
    handleDrop: noop,
    canPlayHandCard: () => true,
    isRespondableCard: () => false,
    canDiscardClick: false,
    disabledReason: () => null,
    isMyAwaiting: false,
    isMyTurn: false,
    ...propsOver,
  };
}

function renderArea(props: AreaProps) {
  return render(
    <GameViewProvider value={makeCtx()}>
      <HandArea {...props} />
    </GameViewProvider>,
  );
}

function cardEl(container: HTMLElement, id: string): HTMLElement {
  const el = container.querySelector<HTMLElement>(`[data-card-id="${id}"]`);
  if (!el) throw new Error(`找不到手牌 ${id}`);
  return el;
}

function cardIds(container: HTMLElement): string[] {
  return Array.from(container.querySelectorAll('[data-hand-index]')).map((el) =>
    el.getAttribute('data-card-id'),
  ) as string[];
}

function tabIndexes(container: HTMLElement): Record<string, number> {
  const out: Record<string, number> = {};
  container.querySelectorAll<HTMLElement>('[data-hand-index]').forEach((el) => {
    out[el.dataset.cardId!] = el.tabIndex;
  });
  return out;
}

// ─── Pointer Events 测试基建(jsdom 缺失 API 打桩 + 布局矩形 mock)──────────
type CaptureProto = Element & {
  setPointerCapture?: (id: number) => void;
  hasPointerCapture?: (id: number) => boolean;
  releasePointerCapture?: (id: number) => void;
};
const captureProto = Element.prototype as CaptureProto;
let setPointerCaptureSpy: ReturnType<typeof vi.fn<(id: number) => void>>;

beforeEach(() => {
  // jsdom 没有 Pointer Capture:打桩只为让组件的捕获调用落地并可断言
  setPointerCaptureSpy = vi.fn<(id: number) => void>();
  captureProto.setPointerCapture = setPointerCaptureSpy;
  captureProto.hasPointerCapture = () => true;
  captureProto.releasePointerCapture = vi.fn<(id: number) => void>();
});

afterEach(() => {
  // Element.prototype 上的真实声明是必选成员,只能用 Reflect 删除打桩
  Reflect.deleteProperty(captureProto, 'setPointerCapture');
  Reflect.deleteProperty(captureProto, 'hasPointerCapture');
  Reflect.deleteProperty(captureProto, 'releasePointerCapture');
  cleanup();
});

/** 给每张手牌一个确定的位置:第 i 张 left = 50i、宽 92 → x 中点 50i + 46。 */
function layoutCards(container: HTMLElement): HTMLElement[] {
  const els = Array.from(container.querySelectorAll<HTMLElement>('[data-hand-index]'));
  els.forEach((el, i) => {
    el.getBoundingClientRect = () =>
      ({
        left: i * 50,
        right: i * 50 + 92,
        top: 0,
        bottom: 134,
        width: 92,
        height: 134,
        x: i * 50,
        y: 0,
        toJSON: () => ({}),
      });
  });
  return els;
}

type PointerType = 'pointerDown' | 'pointerMove' | 'pointerUp' | 'pointerCancel';

/** 发指针事件(真实浏览器里捕获后事件派发给牌元素,再冒泡到手牌列表容器)。 */
function pointer(el: Element, type: PointerType, x: number): void {
  const pressed = type === 'pointerDown' || type === 'pointerMove';
  fireEvent[type](el, {
    pointerId: 1,
    pointerType: 'mouse',
    button: 0,
    buttons: pressed ? 1 : 0,
    clientX: x,
    clientY: 100,
    bubbles: true,
    cancelable: true,
  });
}

/** 一次普通点击的完整事件序列:按下 → 抬起 → click。 */
function tap(el: HTMLElement, x: number): void {
  pointer(el, 'pointerDown', x);
  pointer(el, 'pointerUp', x);
  fireEvent.click(el);
}

// ─── 单张手牌:语义属性 + 键盘激活 ─────────────────────────────────────────
describe('HandCard · 无障碍语义与键盘激活', () => {
  type CardProps = ComponentProps<typeof HandCard>;

  function makeCardProps(over: Partial<CardProps> = {}): CardProps {
    return {
      card: makeCard('k-1', '杀', '7'),
      index: 0,
      totalHand: 1,
      tabIndex: 0,
      isSelected: false,
      isDiscardSelected: false,
      isRespondSelected: false,
      canPlay: true,
      isAwaiting: false,
      canDiscardClick: false,
      isTransformMatch: false,
      isTransformActive: false,
      isTransformDisabled: false,
      onCardClick: noop,
      ...over,
    };
  }

  it('role=button,aria-label = 牌名 + 花色点数 + 状态(可出 / 不可出原因)', () => {
    const { container, rerender } = render(<HandCard {...makeCardProps()} />);
    const el = container.firstElementChild as HTMLElement;
    expect(el.getAttribute('role')).toBe('button');
    expect(el.getAttribute('aria-pressed')).toBe('false');
    expect(el.getAttribute('aria-label')).toBe('杀 ♠7,可出');

    rerender(
      <HandCard
        {...makeCardProps({ canPlay: false, hint: '本回合杀次数已用完' })}
      />,
    );
    expect(el.getAttribute('aria-label')).toBe('杀 ♠7,当前不可出 · 本回合杀次数已用完');
  });

  it('任一选中态(出牌/弃牌/回应/分配)→ aria-pressed=true 且状态文案标注来源', () => {
    const cases: [Partial<CardProps>, string][] = [
      [{ isSelected: true }, '出牌已选中'],
      [{ isDiscardSelected: true, canDiscardClick: true, canPlay: false }, '弃牌已选中'],
      [{ isRespondSelected: true, isAwaiting: true, canPlay: false }, '回应已选中'],
      [
        {
          isDistributeSelected: true,
          isDistributeActive: true,
          isDistributeCandidate: true,
          canPlay: false,
        },
        '分配已选中',
      ],
    ];
    for (const [over, status] of cases) {
      const { container, unmount } = render(<HandCard {...makeCardProps(over)} />);
      const el = container.firstElementChild as HTMLElement;
      expect(el.getAttribute('aria-pressed')).toBe('true');
      expect(el.getAttribute('aria-label')).toContain(status);
      unmount();
    }
  });

  it('Enter / Space 等同单击(调用 onCardClick),且阻止默认行为(空格不滚页)', () => {
    const onCardClick = vi.fn();
    const { container } = render(<HandCard {...makeCardProps({ onCardClick })} />);
    const el = container.firstElementChild as HTMLElement;
    const card = makeCard('k-1', '杀', '7');

    expect(fireEvent.keyDown(el, { key: 'Enter' })).toBe(false);
    expect(onCardClick).toHaveBeenCalledTimes(1);
    expect(onCardClick).toHaveBeenLastCalledWith(card);

    expect(fireEvent.keyDown(el, { key: ' ' })).toBe(false);
    expect(onCardClick).toHaveBeenCalledTimes(2);
    expect(onCardClick).toHaveBeenLastCalledWith(card);

    expect(fireEvent.click(el)).toBe(true);
    expect(onCardClick).toHaveBeenCalledTimes(3);
  });

  it('长按 Enter(重复键)不连续触发选中', () => {
    const onCardClick = vi.fn();
    const { container } = render(<HandCard {...makeCardProps({ onCardClick })} />);
    const el = container.firstElementChild as HTMLElement;
    fireEvent.keyDown(el, { key: 'Enter' });
    fireEvent.keyDown(el, { key: 'Enter', repeat: true });
    expect(onCardClick).toHaveBeenCalledTimes(1);
  });

  it('置灰/不可点的牌:Enter 与单击一致,不触发 onCardClick', () => {
    const onCardClick = vi.fn();
    const { container } = render(
      <HandCard {...makeCardProps({ onCardClick, canPlay: false })} />,
    );
    const el = container.firstElementChild as HTMLElement;
    fireEvent.keyDown(el, { key: 'Enter' });
    fireEvent.click(el);
    expect(onCardClick).not.toHaveBeenCalled();
  });

  it('ArrowLeft / ArrowRight 交给 onArrowKey(下标 ±1)并阻止默认行为;其它键不拦', () => {
    const onArrowKey = vi.fn();
    const { container } = render(
      <HandCard {...makeCardProps({ index: 2, totalHand: 4, onArrowKey })} />,
    );
    const el = container.firstElementChild as HTMLElement;

    expect(fireEvent.keyDown(el, { key: 'ArrowRight' })).toBe(false);
    expect(onArrowKey).toHaveBeenLastCalledWith(2, 1);
    expect(fireEvent.keyDown(el, { key: 'ArrowLeft' })).toBe(false);
    expect(onArrowKey).toHaveBeenLastCalledWith(2, -1);
    expect(onArrowKey).toHaveBeenCalledTimes(2);

    expect(fireEvent.keyDown(el, { key: 'a' })).toBe(true);
    expect(onArrowKey).toHaveBeenCalledTimes(2);
  });
});

// ─── 手牌区:漫游 tabIndex + 方向键移动焦点 ────────────────────────────────
describe('HandArea · 键盘漫游', () => {
  it('没有选中牌:第一张 tabIndex=0,其余 -1', () => {
    const { container } = renderArea(makeProps(makeHand(3)));
    expect(tabIndexes(container)).toEqual({ 'c-1': 0, 'c-2': -1, 'c-3': -1 });
  });

  it('有选中牌(出牌/弃牌/回应/分配):选中牌 tabIndex=0', () => {
    const cases: [Partial<PlayInteractionResult>, Partial<AreaProps>][] = [
      [{ selectedCardId: 'c-2' }, {}],
      [{ selectedForDiscard: ['c-2'] }, {}],
      // 回应窗口:isMyAwaiting 是 HandArea 的 props(窗口级判定),选中牌在 play 里
      [{ selectedRespondCardId: 'c-2' }, { isMyAwaiting: true }],
      [{ isDistributeActive: true, distSelected: new Set(['c-2']) }, {}],
    ];
    for (const [playOver, propsOver] of cases) {
      const { container, unmount } = renderArea(makeProps(makeHand(3), playOver, propsOver));
      expect(tabIndexes(container)).toEqual({ 'c-1': -1, 'c-2': 0, 'c-3': -1 });
      unmount();
    }
  });

  it('ArrowRight 把焦点移到下一张牌,漫游下标随之更新;ArrowLeft 回到上一张', () => {
    const { container } = renderArea(makeProps(makeHand(3)));
    const first = cardEl(container, 'c-1');
    first.focus();
    expect(document.activeElement).toBe(first);

    expect(fireEvent.keyDown(first, { key: 'ArrowRight' })).toBe(false);
    const second = cardEl(container, 'c-2');
    expect(document.activeElement).toBe(second);
    expect(tabIndexes(container)).toEqual({ 'c-1': -1, 'c-2': 0, 'c-3': -1 });

    fireEvent.keyDown(second, { key: 'ArrowLeft' });
    expect(document.activeElement).toBe(first);
    expect(tabIndexes(container)).toEqual({ 'c-1': 0, 'c-2': -1, 'c-3': -1 });
  });

  it('边界不循环:第一张按 ArrowLeft / 最后一张按 ArrowRight 焦点不动', () => {
    const { container } = renderArea(makeProps(makeHand(3)));
    const first = cardEl(container, 'c-1');
    first.focus();
    fireEvent.keyDown(first, { key: 'ArrowLeft' });
    expect(document.activeElement).toBe(first);

    const last = cardEl(container, 'c-3');
    last.focus();
    fireEvent.keyDown(last, { key: 'ArrowRight' });
    expect(document.activeElement).toBe(last);
  });

  it('焦点落在哪张牌,哪张牌成为 Tab 停靠点(鼠标点击聚焦同样生效)', () => {
    const { container } = renderArea(makeProps(makeHand(4)));
    act(() => cardEl(container, 'c-3').focus()); // focusin → setRovingId(聚焦事件在 act 内刷新)
    expect(tabIndexes(container)).toEqual({ 'c-1': -1, 'c-2': -1, 'c-3': 0, 'c-4': -1 });
  });

  it('漫游焦点牌离开手牌后,Tab 停靠点回到默认规则', () => {
    const hand = makeHand(3);
    const { container, rerender } = renderArea(makeProps(hand));
    act(() => cardEl(container, 'c-3').focus());
    expect(tabIndexes(container)['c-3']).toBe(0);

    // c-3 被打出:焦点牌不存在 → 默认规则(无选中 → 第一张)
    rerender(
      <GameViewProvider value={makeCtx()}>
        <HandArea {...makeProps(hand.slice(0, 2))} />
      </GameViewProvider>,
    );
    expect(tabIndexes(container)).toEqual({ 'c-1': 0, 'c-2': -1 });
  });

  it('15 张手牌:第 15 张可经方向键获得焦点,并可用 Enter 触发点击', () => {
    const hand = makeHand(15);
    const handleCardClick = vi.fn();
    const { container } = renderArea(makeProps(hand, { handleCardClick }));
    const first = cardEl(container, 'c-1');
    expect(first.tabIndex).toBe(0);
    first.focus();

    for (let i = 0; i < 14; i++) {
      fireEvent.keyDown(document.activeElement as Element, { key: 'ArrowRight' });
    }
    const last = cardEl(container, 'c-15');
    expect(document.activeElement).toBe(last);
    expect(last.tabIndex).toBe(0);

    fireEvent.keyDown(last, { key: 'Enter' });
    expect(handleCardClick).toHaveBeenCalledTimes(1);
    expect(handleCardClick).toHaveBeenCalledWith(hand[14]);
  });
});

// ─── 手牌区:Pointer Events 拖拽重排 ────────────────────────────────────────
describe('HandArea · Pointer 拖拽重排', () => {
  it('拖过阈值后松开 → handleDragStart(源) + handleDrop(目标);拖拽中实时预览插入位置', () => {
    const handleDragStart = vi.fn();
    const handleDrop = vi.fn();
    const { container } = renderArea(
      makeProps(makeHand(4), {}, { onReorderHand: noop, handleDragStart, handleDrop }),
    );
    const cards = layoutCards(container);
    const idleClass = cards[0].className;

    pointer(cards[0], 'pointerDown', 20);
    expect(setPointerCaptureSpy).toHaveBeenCalledWith(1);
    expect(setPointerCaptureSpy.mock.instances[0]).toBe(cards[0]);

    pointer(cards[0], 'pointerMove', 30); // 移动 10px > 阈值 6px → 激活
    expect(handleDragStart).toHaveBeenCalledWith(0);
    // 指针仍在第 1 张中点右侧不远处:还没跨过第 2 张中点 → 顺序不变
    expect(cardIds(container)).toEqual(['c-1', 'c-2', 'c-3', 'c-4']);

    pointer(cards[0], 'pointerMove', 160); // 越过 c-2、c-3 的中点 → 预览插到第 3 位
    expect(cardIds(container)).toEqual(['c-2', 'c-3', 'c-1', 'c-4']);
    // 拖拽中的牌带抬升高亮样式(linaria 类名是哈希,只能和静止态比较)
    expect(cardEl(container, 'c-1').className).not.toBe(idleClass);

    pointer(cards[0], 'pointerUp', 160);
    expect(handleDrop).toHaveBeenCalledTimes(1);
    expect(handleDrop).toHaveBeenCalledWith(2);
    // 松开后预览清除:显示顺序回到 orderedHand(真实顺序由 useHandReorder 驱动)
    expect(cardIds(container)).toEqual(['c-1', 'c-2', 'c-3', 'c-4']);
  });

  it('向左拖:目标下标 = 插入槽位', () => {
    const handleDrop = vi.fn();
    const { container } = renderArea(
      makeProps(makeHand(4), {}, { onReorderHand: noop, handleDrop }),
    );
    const cards = layoutCards(container);
    pointer(cards[3], 'pointerDown', 170);
    pointer(cards[3], 'pointerMove', 160); // 激活
    pointer(cards[3], 'pointerMove', 20); // 第 1 张中点左侧 → 槽位 0
    expect(cardIds(container)).toEqual(['c-4', 'c-1', 'c-2', 'c-3']);
    pointer(cards[3], 'pointerUp', 20);
    expect(handleDrop).toHaveBeenCalledWith(0);
  });

  it('没过阈值的按下:不重排,仍是一次普通点击', () => {
    const handleDragStart = vi.fn();
    const handleDrop = vi.fn();
    const handleCardClick = vi.fn();
    const hand = makeHand(3);
    const { container } = renderArea(
      makeProps(hand, { handleCardClick }, { onReorderHand: noop, handleDragStart, handleDrop }),
    );
    const cards = layoutCards(container);

    pointer(cards[1], 'pointerDown', 60);
    pointer(cards[1], 'pointerMove', 64); // 4px,未过阈值
    pointer(cards[1], 'pointerUp', 64);
    fireEvent.click(cards[1]);

    expect(handleDragStart).not.toHaveBeenCalled();
    expect(handleDrop).not.toHaveBeenCalled();
    expect(handleCardClick).toHaveBeenCalledTimes(1);
    expect(handleCardClick).toHaveBeenCalledWith(hand[1]);
  });

  it('双击快出不受指针事件影响', () => {
    const onCardDoubleClick = vi.fn();
    const hand = makeHand(3);
    const { container } = renderArea(
      makeProps(hand, {}, { onReorderHand: noop, onCardDoubleClick }),
    );
    const el = layoutCards(container)[1];
    tap(el, 60);
    fireEvent.click(el); // 第二次 click 紧随其后 → 浏览器派发 dblclick
    fireEvent.dblClick(el);
    expect(onCardDoubleClick).toHaveBeenCalledTimes(1);
    expect(onCardDoubleClick).toHaveBeenCalledWith(hand[1]);
  });

  it('拖拽结束后的 click / dblclick 被吞掉,不当作点击;之后的再次点击正常', () => {
    const handleCardClick = vi.fn();
    const onCardDoubleClick = vi.fn();
    const hand = makeHand(3);
    const { container } = renderArea(
      makeProps(hand, { handleCardClick }, { onReorderHand: noop, onCardDoubleClick }),
    );
    const cards = layoutCards(container);

    pointer(cards[0], 'pointerDown', 20);
    pointer(cards[0], 'pointerMove', 40);
    pointer(cards[0], 'pointerUp', 40);
    // 真实浏览器:同一元素上按下并抬起 → 紧随 pointerup 派发 click(快速拖拽时还有 dblclick)
    fireEvent.click(cards[0]);
    fireEvent.dblClick(cards[0]);
    expect(handleCardClick).not.toHaveBeenCalled();
    expect(onCardDoubleClick).not.toHaveBeenCalled();

    // 下一次按下会解除吞点击(新的交互)
    tap(cards[0], 20);
    expect(handleCardClick).toHaveBeenCalledTimes(1);
  });

  it('拖拽期间手牌变化 → 本次拖拽作废(不提交、预览撤回)', () => {
    const handleDrop = vi.fn();
    const hand = makeHand(3);
    const { container, rerender } = renderArea(
      makeProps(hand, {}, { onReorderHand: noop, handleDrop }),
    );
    const cards = layoutCards(container);
    pointer(cards[0], 'pointerDown', 20);
    pointer(cards[0], 'pointerMove', 120); // 在中点 96(c-2)与 146(c-3)之间 → 插槽 2 → 插到 c-2 后
    expect(cardIds(container)).toEqual(['c-2', 'c-1', 'c-3']);

    // 服务端推送:c-3 被弃置
    const nextHand = [hand[0], hand[1]];
    rerender(
      <GameViewProvider value={makeCtx()}>
        <HandArea {...makeProps(nextHand, {}, { onReorderHand: noop, handleDrop })} />
      </GameViewProvider>,
    );
    expect(cardIds(container)).toEqual(['c-1', 'c-2']);

    pointer(cards[0], 'pointerUp', 120);
    expect(handleDrop).not.toHaveBeenCalled();
  });

  it('pointercancel 清理拖拽状态(不提交),之后的点击正常', () => {
    const handleDrop = vi.fn();
    const handleCardClick = vi.fn();
    const hand = makeHand(3);
    const { container } = renderArea(
      makeProps(hand, { handleCardClick }, { onReorderHand: noop, handleDrop }),
    );
    const cards = layoutCards(container);
    pointer(cards[0], 'pointerDown', 20);
    const idleClass = cards[0].className;
    pointer(cards[0], 'pointerMove', 120);
    expect(cardEl(container, 'c-1').className).not.toBe(idleClass);
    pointer(cards[0], 'pointerCancel', 120);
    expect(cardIds(container)).toEqual(['c-1', 'c-2', 'c-3']);
    expect(cardEl(container, 'c-1').className).toBe(idleClass);

    tap(cards[0], 20);
    expect(handleDrop).not.toHaveBeenCalled();
    expect(handleCardClick).toHaveBeenCalledTimes(1);
  });

  it('窗口失焦清理拖拽状态', () => {
    const handleDrop = vi.fn();
    const { container } = renderArea(
      makeProps(makeHand(3), {}, { onReorderHand: noop, handleDrop }),
    );
    const cards = layoutCards(container);
    pointer(cards[0], 'pointerDown', 20);
    pointer(cards[0], 'pointerMove', 120);
    act(() => {
      window.dispatchEvent(new Event('blur'));
    });
    expect(cardIds(container)).toEqual(['c-1', 'c-2', 'c-3']);

    pointer(cards[0], 'pointerUp', 120);
    expect(handleDrop).not.toHaveBeenCalled();
  });

  it('选中态的牌 / 未提供 onReorderHand:不进入拖拽', () => {
    const selectedDrop = vi.fn();
    const selected = renderArea(
      makeProps(makeHand(3), { selectedCardId: 'c-1' }, { onReorderHand: noop, handleDrop: selectedDrop }),
    );
    const selCards = layoutCards(selected.container);
    pointer(selCards[0], 'pointerDown', 20);
    pointer(selCards[0], 'pointerMove', 120);
    pointer(selCards[0], 'pointerUp', 120);
    expect(selectedDrop).not.toHaveBeenCalled();
    selected.unmount();

    const noReorderDrop = vi.fn();
    const plain = renderArea(makeProps(makeHand(3), {}, { handleDrop: noReorderDrop }));
    const plainCards = layoutCards(plain.container);
    pointer(plainCards[0], 'pointerDown', 20);
    pointer(plainCards[0], 'pointerMove', 120);
    pointer(plainCards[0], 'pointerUp', 120);
    expect(noReorderDrop).not.toHaveBeenCalled();
  });

  it('不再声明 HTML5 draggable,并拦掉列表内的原生 dragstart(触屏长按不触发系统拖拽)', () => {
    const { container } = renderArea(
      makeProps(makeHand(3), {}, { onReorderHand: noop }),
    );
    expect(container.querySelector('[draggable]')).toBeNull();
    expect(fireEvent.dragStart(cardEl(container, 'c-1'), {})).toBe(false);
  });
});

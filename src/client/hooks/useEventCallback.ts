// src/client/hooks/useEventCallback.ts
// 稳定引用的事件回调:对外引用跨渲染恒定,调用时执行「最近一次渲染」的闭包。
//
// 为什么需要:PlayerCardLarge / EquipColumn / HandCard / PlayerSeatView 的 memo comparator
// 逐项比较 handler 引用。这些 handler 的 useCallback 依赖里有 view(每条 WS 消息都是新
// 对象),引用每次都变 → comparator 恒失配 → memo 形同虚设。稳定引用后才开始命中。
//
// 语义:
// - `ref.current = fn` 在**渲染期**写入(与 GameView.tsx 的 viewRef、ActionOverlay 的
//   viewRef 同一约定),因此渲染期调用拿到的是本次渲染的闭包,事件期调用拿到的是最近一次
//   渲染的闭包 —— 两种时序都读不到上一次提交的陈旧闭包。
// - 依赖「本子树不被并发渲染打断」:src/client 没有 startTransition / useTransition /
//   useDeferredValue,Suspense 只包 lazy 路由(在 GameView 子树之外),所以不存在
//   「渲染被丢弃后 ref 停在被丢弃的闭包」的窗口。
//
// 为什么不用 React 19 的 useEffectEvent:它在渲染期调用会抛错(SeatArcLayout 在渲染期
// 调用 isTargetable(realIdx)),且 React 明文不建议把 Effect Event 作为 prop 传给子组件
// —— 本 hook 的用途恰恰是传给 memo 子组件。
//
// 用法:内层保留 useCallback + 显式依赖数组(维持 react-hooks/exhaustive-deps 对闭包体
// 的校验能力,漏依赖仍会报错),外层包本 hook 换取恒定引用:
//   const handleXImpl = useCallback(fn, [deps]);
//   const handleX = useEventCallback(handleXImpl);

import { useCallback, useRef } from 'react';

export function useEventCallback<A extends unknown[], R>(
  fn: (...args: A) => R,
): (...args: A) => R {
  const ref = useRef(fn);
  ref.current = fn;
  return useCallback((...args: A): R => ref.current(...args), []);
}

// src/client/components/layoutTier.ts
// 游戏画布的布局分档:桌面档(desktop)/ 手机横屏紧凑档(phone)。
//
// 桌面档:设计高 900、画布宽 1280–2240,整体等比缩放(GameViewScaler)。
// 手机横屏紧凑档:参照官方《三国杀》移动版横屏对局布局(一圈头像位围着牌桌、手牌压在最下、
// 自己的武将位在底栏一端)。手机横屏视口高只有 320–430 CSS px,套用 900 设计高会把画布
// 缩到 0.33–0.48 倍(92px 宽的手牌只剩 30–44px、座位卡上的 9px 标注只剩 3–4px),
// 所以紧凑档换一套贴着手机原生像素密度的设计尺寸:设计高 400,缩放系数≈1,文字保持
// 11–14px 的真实可读字号;信息密度靠布局重排(座位收成头像位)而不是整体缩小。
//
// 分档的生效方式:
//   · 画布尺寸:GameViewScaler 按档位取设计高与画布宽范围,并在画布根节点写 data-tier;
//   · 样式:各样式文件内用 `[data-tier='phone'] & { … }` 写紧凑档覆盖,组件 JSX 不动;
//   · 结构:座位(头像位)/ 底栏技能区 / 日志抽屉等需要不同 DOM 的地方,组件经
//     GameViewCtx.layoutTier(或 useLayoutTier)分支。

import { useEffect, useState } from 'react';

export type LayoutTier = 'desktop' | 'phone';

/** 档位对应的设计尺寸(px) */
export const TIER_DESIGN = {
  desktop: { height: 900, minW: 1280, maxW: 2240 },
  phone: { height: 400, minW: 700, maxW: 1000 },
} as const;

/** 视口高低于此值即进入紧凑档:覆盖手机横屏(320–430)与被拖得很矮的桌面窗口
 *  (900 设计高在 560px 高时缩放已低于 0.63,桌面布局同样读不清)。 */
export const PHONE_MAX_VIEWPORT_H = 560;

/** 按视口尺寸判定布局档位。 */
export function layoutTierOf(width: number, height: number): LayoutTier {
  return height > 0 && height < PHONE_MAX_VIEWPORT_H ? 'phone' : 'desktop';
}

/** 当前布局档位(随窗口尺寸变化更新)。GameView 是唯一消费者:它把档位同时交给
 *  GameViewScaler(定画布尺寸)与 GameViewCtx(子组件分支)。
 *  同时把档位写到 <html data-tier>:画布之外的固定定位遮罩(如 DebugLobby / EndedStage
 *  的结算遮罩,渲染在 GameViewScaler 之外)也要吃到 `[data-tier='phone'] &` 的紧凑档覆盖。 */
export function useLayoutTier(): LayoutTier {
  const [tier, setTier] = useState(() => layoutTierOf(window.innerWidth, window.innerHeight));
  useEffect(() => {
    const update = () => setTier(layoutTierOf(window.innerWidth, window.innerHeight));
    update();
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, []);
  useEffect(() => {
    document.documentElement.dataset.tier = tier;
    return () => {
      delete document.documentElement.dataset.tier;
    };
  }, [tier]);
  return tier;
}

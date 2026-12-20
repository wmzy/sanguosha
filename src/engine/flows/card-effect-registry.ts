// flows/card-effect-registry.ts — CardEffect 注册表容器(纯容器,零静态依赖)。
// 类型定义在 types/card-effect.ts;注册入口在 skills/cards/index.ts(静态 import 全部效果后
// 逐个 registerCardEffect)。非 skills 层(flows/rules/util/view/... 与 src/gameview)只能依赖
// 本容器——容器本身不触发注册,注册时机由显式触发点保证(modes/bootstrap.ts、tests/setup.ts、
// src/gameview/gameViewHelpers.ts、skills/lifecycle.ts → ./cards),见 skills/cards/index.ts 头注。
import type { CardEffect } from '../types';

export const cardEffectMap: Record<string, CardEffect> = {};

export function registerCardEffect(cardName: string, effect: CardEffect): void {
  cardEffectMap[cardName] = effect;
}

export function getCardEffect(cardName: string): CardEffect | undefined {
  return cardEffectMap[cardName];
}

export function requireCardEffect(cardName: string): CardEffect {
  const effect = cardEffectMap[cardName];
  if (!effect) throw new Error(`CardEffect 未注册: ${cardName}`);
  return effect;
}

export function hasCardEffect(cardName: string): boolean {
  return cardName in cardEffectMap;
}

export function getAllCardEffects(): [string, CardEffect][] {
  return Object.entries(cardEffectMap);
}

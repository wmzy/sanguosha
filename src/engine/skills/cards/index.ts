// skills/cards/index.ts — CardEffect 注册入口(静态注册表)。
//
// 容器与查表函数在 flows/card-effect-registry.ts(零静态依赖;非 skills 层只能 import 容器)。
// 本文件只做一件事:静态 import 全部效果模块并逐个 registerCardEffect——注册顺序 = 原
// cardEffectMap 字面量顺序(getAllCardEffects 的迭代顺序依赖它)。类型定义在
// types/card-effect.ts,使用结算编排在 flows/use-card.ts。
//
// 注册触发点(显式,缺一则查表为空):
//   1. modes/bootstrap.ts             — 引擎组合根(bootstrap/registerSkillsFromState)
//   2. tests/setup.ts                 — 全部 vitest project(静态 import)
//   3. src/gameview/gameViewHelpers.ts — 浏览器端副作用 import
//   4. skills/lifecycle.ts → ./cards  — 技能模块装载 / ai-mcp(经 lifecycle 间接触发)
//
// 容器函数在此 re-export,供 skills 层(cards 内部技能模块、lifecycle、武将技能)使用;
// 在 skills/cards/ 下新增效果文件时记得在此 registerCardEffect。
import { registerCardEffect } from '../../flows/card-effect-registry';
import { arrowVolleyEffect } from './万箭齐发';
import { indulgenceEffect } from './乐不思蜀';
import { bountifulHarvestEffect } from './五谷丰登';
import { borrowedSwordEffect } from './借刀杀人';
import { supplyShortageEffect } from './兵粮寸断';
import { duelEffect } from './决斗';
import { barbarianInvasionEffect } from './南蛮入侵';
import { exNihiloEffect } from './无中生有';
import { nullificationEffect } from './无懈可击';
import { slashEffect } from './杀';
import { peachEffect } from './桃';
import { peachGardenEffect } from './桃园结义';
import { fireAttackEffect } from './火攻';
import { dismantleEffect } from './过河拆桥';
import { wineEffect } from './酒';
import { chainEffect } from './铁索连环';
import { dodgeEffect } from './闪';
import { lightningEffect } from './闪电';
import { snatchEffect } from './顺手牵羊';

export {
  cardEffectMap,
  registerCardEffect,
  getCardEffect,
  requireCardEffect,
  hasCardEffect,
  getAllCardEffects,
} from '../../flows/card-effect-registry';

registerCardEffect('万箭齐发', arrowVolleyEffect);
registerCardEffect('乐不思蜀', indulgenceEffect);
registerCardEffect('五谷丰登', bountifulHarvestEffect);
registerCardEffect('借刀杀人', borrowedSwordEffect);
registerCardEffect('兵粮寸断', supplyShortageEffect);
registerCardEffect('决斗', duelEffect);
registerCardEffect('南蛮入侵', barbarianInvasionEffect);
registerCardEffect('无中生有', exNihiloEffect);
registerCardEffect('无懈可击', nullificationEffect);
registerCardEffect('杀', slashEffect);
registerCardEffect('桃', peachEffect);
registerCardEffect('桃园结义', peachGardenEffect);
registerCardEffect('火攻', fireAttackEffect);
registerCardEffect('过河拆桥', dismantleEffect);
registerCardEffect('酒', wineEffect);
registerCardEffect('铁索连环', chainEffect);
registerCardEffect('闪', dodgeEffect);
registerCardEffect('闪电', lightningEffect);
registerCardEffect('顺手牵羊', snatchEffect);

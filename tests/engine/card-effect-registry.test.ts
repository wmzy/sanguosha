// CardEffect 注册表容器(flows/card-effect-registry)与注册入口(skills/cards)分离后,
// 查表与注册的时序必须显式:
//   - 容器零静态依赖:只 import 容器时注册表为空,不得悄悄触发任何效果模块;
//   - 注册入口 skills/cards 静态注册全部效果,且顺序 = 原 cardEffectMap 字面量顺序;
//   - skills/cards/non-delay-tricks 的顶层推导依赖注册表已填充(import 它自身即经 '.' 触发注册)。
import { describe, it, expect, vi } from 'vitest';

// 懒加载依赖声明:让 --changed 把被本文件间接覆盖的引擎源码纳入模块图
// (先例:tests/engine/card-map-writers.test.ts)。
void import.meta.glob('../../src/engine/**/*.ts');

describe('CardEffect 注册表 · 容器与注册入口分离', () => {
  it('只 import 容器时为空;import skills/cards 后已注册;non-delay-tricks 名单排除延时锦囊', async () => {
    vi.resetModules();
    const container = await import('../../src/engine/flows/card-effect-registry');
    expect(container.hasCardEffect('杀')).toBe(false);
    expect(container.getAllCardEffects()).toEqual([]);
    expect(() => container.requireCardEffect('杀')).toThrow('CardEffect 未注册: 杀');

    await import('../../src/engine/skills/cards');
    expect(container.hasCardEffect('杀')).toBe(true);
    expect(container.hasCardEffect('乐不思蜀')).toBe(true);
    expect(container.requireCardEffect('杀')).toBe(container.getCardEffect('杀'));
    // 注册顺序 = 原 cardEffectMap 字面量顺序(开头三项),且全部 19 张均已注册
    expect(container.getAllCardEffects().slice(0, 3).map(([name]) => name)).toEqual([
      '万箭齐发',
      '乐不思蜀',
      '五谷丰登',
    ]);
    expect(container.getAllCardEffects().length).toBeGreaterThanOrEqual(19);

    const { NON_DELAY_TRICK_NAMES, NORMAL_TRICK_NAMES } = await import(
      '../../src/engine/skills/cards/non-delay-tricks'
    );
    for (const delayed of ['乐不思蜀', '兵粮寸断', '闪电']) {
      expect(NON_DELAY_TRICK_NAMES.has(delayed)).toBe(false);
    }
    expect(NON_DELAY_TRICK_NAMES.has('决斗')).toBe(true);
    expect(NON_DELAY_TRICK_NAMES.has('无懈可击')).toBe(true);
    expect(NON_DELAY_TRICK_NAMES.has('杀')).toBe(false);
    expect(NORMAL_TRICK_NAMES.has('决斗')).toBe(true);
    expect(NORMAL_TRICK_NAMES.has('无懈可击')).toBe(false);
  });

  it('先 import non-delay-tricks 也不缺注册(其内部经注册入口 "." 取查表函数)', async () => {
    vi.resetModules();
    const { NON_DELAY_TRICK_NAMES, NORMAL_TRICK_NAMES } = await import(
      '../../src/engine/skills/cards/non-delay-tricks'
    );
    for (const delayed of ['乐不思蜀', '兵粮寸断', '闪电']) {
      expect(NON_DELAY_TRICK_NAMES.has(delayed)).toBe(false);
    }
    expect(NON_DELAY_TRICK_NAMES.has('决斗')).toBe(true);
    expect(NORMAL_TRICK_NAMES.has('决斗')).toBe(true);
    expect(NORMAL_TRICK_NAMES.has('无懈可击')).toBe(false);
  });
});

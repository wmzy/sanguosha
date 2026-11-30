// atom 注册表必须与「模块导入顺序」无关。
//
// src/engine/atoms/index.ts ⇄ src/engine/atoms/*.ts ⇄ src/engine/core/apply.ts ⇄ src/engine/core/atom.ts
// 构成循环依赖。若注册表在模块求值期构造,当某个 atom 模块先于 atoms/index.ts 被求值时
// (例:src/ai-mcp/heuristics.ts 直接 import atoms/请求回应;
//     src/engine/skills/系统规则.ts 直接 import atoms/选将),
// 循环中的绑定尚未初始化 → 注册表缺项 → 运行期 getAtomDef 抛 "Atom ... not found"。
// 缺失会污染同一 worker 内的后续测试文件(engine 用例随机失败),也会让
// MCP server(其入口经 ai-mcp/heuristics 直接进 atom 模块)带上残缺注册表。
import { describe, it, expect, vi } from 'vitest';

/** 取注册表:兼容「const 导出」(旧实现)与「懒 accessor」(新实现)两种形态。 */
async function loadAtomMap(): Promise<Record<string, unknown>> {
  const atoms = (await import('../../src/engine/atoms')) as {
    atomMap?: Record<string, unknown>;
    getAtomMap?: () => Record<string, unknown>;
  };
  const map = atoms.getAtomMap?.() ?? atoms.atomMap;
  if (!map) throw new Error('atoms/index.ts 既无 atomMap 也无 getAtomMap');
  return map;
}

const assertRegistryComplete = (map: Record<string, unknown>) => {
  const missing = Object.entries(map)
    .filter(([, def]) => def === undefined)
    .map(([type]) => type);
  expect(missing).toEqual([]);
};

describe('atom 注册表 · 导入顺序无关', () => {
  it('先直接 import atoms/请求回应(模拟 ai-mcp/heuristics 的导入路径)后,注册表仍完整', async () => {
    vi.resetModules();
    await import('../../src/engine/atoms/请求回应');
    const map = await loadAtomMap();
    assertRegistryComplete(map);
    expect(map['请求回应']).toBeDefined();
  });

  it('先直接 import atoms/选将(模拟 skills/系统规则 的导入路径)后,注册表仍完整', async () => {
    vi.resetModules();
    await import('../../src/engine/atoms/选将');
    const map = await loadAtomMap();
    assertRegistryComplete(map);
    expect(map['选将询问']).toBeDefined();
  });

  it('先直接 import core/apply 后,注册表同样完整(对照组)', async () => {
    vi.resetModules();
    await import('../../src/engine/core/apply');
    const map = await loadAtomMap();
    assertRegistryComplete(map);
    expect(map['请求回应']).toBeDefined();
  });
});

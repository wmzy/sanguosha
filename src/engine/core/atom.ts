// src/engine/core/atom.ts
// atom 定义查表:getAtomDef / applyAtom / resolveViewEvents。
// atom 定义聚合于 atoms/index.ts 的注册表(Record<AtomName, AtomDefinition>
// 编译期完整性保证)——新增 atom 必须同时加 Atom 联合成员和注册表条目,否则 tsc 报错,
// 消灭"atom 未注册"运行时错误。注册表由 getAtomMap() 懒构建(与模块导入顺序无关,
// 见 atoms/index.ts 的循环依赖说明)。展示型 ViewEvent.type(非 Atom.type)由展示型atoms fallback。
// 完整 apply pipeline(before/after 钩子 + awaits 等待)由 core/apply.ts 接管。

import type { Atom, AtomDefinition, GameState, ViewEvent, ViewEventSplit } from '../types';
import { getAtomMap, 展示型atoms } from '../atoms';

/** 按 type 查 atom 定义。优先 atomMap(引擎 Atom),fallback 展示型atoms(ViewEvent-only type)。 */
export function getAtomDef(type: string): AtomDefinition {
  // atomMap 声明为 Record<AtomName,…>(编译期保证 AtomName 全覆盖);
  // 此处用 string 索引以允许运行时查 ViewEvent.type,未命中走 fallback。
  // 注册表是懒构建的(见 atoms/index.ts):与模块导入顺序无关。
  const lookup = getAtomMap() as Record<string, AtomDefinition>;
  return lookup[type] ?? 展示型atoms[type] ?? throwMissing(type);
}

function throwMissing(type: string): never {
  throw new Error(`Atom "${type}" not found`);
}

/** 同步应用一个 atom 的 apply(不走 hook pipeline)。完整管线见 core/apply.ts:applyAtom。 */
export function applyAtom(state: GameState, atom: Atom): void {
  getAtomDef(atom.type).apply(state, atom);
}

/**
 * 解析 atom 的前端视图事件。
 * 每个 AtomDefinition 必须显式实现 toViewEvents(类型强制)——彻底移除「未实现即广播
 * 原始 atom」的兜底:该兜底会把 seed(prompt/内部字段)原样下发给所有 viewer。
 * 当 ViewEvent.type 与 atom.type 不同时，自动设置 atomType 供前端查找 applyView。
 */
export function resolveViewEvents(state: GameState, atom: Atom): ViewEventSplit {
  const def = getAtomDef(atom.type);
  const explicit = def.toViewEvents(state, atom);

  /** ViewEvent.type != atom.type 时补 atomType */
  const ensureAtomType = (event: ViewEvent): ViewEvent =>
    event.type === atom.type ? event : { ...event, atomType: atom.type };

  const ownerViews = new Map<number, ViewEvent | null>();
  for (const [player, evt] of explicit.ownerViews) {
    ownerViews.set(player, evt ? ensureAtomType(evt) : null);
  }
  return {
    ownerViews,
    othersView: explicit.othersView ? ensureAtomType(explicit.othersView) : null,
  };
}

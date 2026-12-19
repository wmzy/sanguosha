// util/paramSchema.ts — action params 的声明式形状校验(组合子)。
//
// ActionEntry.paramsSchema 在 dispatch 里先于 entry.validate 运行:形状不对直接拒绝并给出
// 字段级原因,validate/execute 里的字段断言(params.cardId as string 等)从此有运行时依据。
// 只校验「形状」:牌是否在手牌、目标是否在射程等业务判据仍归 validate(错误文案也由技能掌握)。
// 未知字段一律忽略——客户端/无头枚举会在同一动作上附带 target+targets 双形状、_origSlot 等
// 内部字段,形状校验不做白名单。
import type { ParamParseResult, ParamSchema } from '../types';

type SchemaValue<S> = S extends ParamSchema<infer V> ? V : never;
type SchemaFields = Record<string, ParamSchema<unknown>>;

function fail(reason: string): ParamParseResult<never> {
  return { ok: false, reason };
}

function pass<T>(value: T): ParamParseResult<T> {
  return { ok: true, value };
}

function describe(path: string, key: string): string {
  return path ? `${path}.${key}` : key;
}

/** 非空字符串(牌 id / 技能名 / 声明牌名等)。 */
export function pString(noun: string = '非空字符串'): ParamSchema<string> {
  return {
    parse: (value, path) =>
      typeof value === 'string' && value.length > 0
        ? pass(value)
        : fail(`${path} 应为${noun}`),
  };
}

/** 有限数值。 */
export const pNumber: ParamSchema<number> = {
  parse: (value, path) =>
    typeof value === 'number' && Number.isFinite(value)
      ? pass(value)
      : fail(`${path} 应为数字`),
};

export const pBoolean: ParamSchema<boolean> = {
  parse: (value, path) =>
    typeof value === 'boolean' ? pass(value) : fail(`${path} 应为布尔值`),
};

/** 座次下标:非负整数(是否小于当前人数、是否存活由 validate 判定)。 */
export const pSeat: ParamSchema<number> = {
  parse: (value, path) =>
    typeof value === 'number' && Number.isInteger(value) && value >= 0
      ? pass(value)
      : fail(`${path} 应为座次`),
};

/** 固定取值之一(声明型转化技的 outputName、choice 枚举等)。 */
export function pLiteral<T extends string | number>(...values: readonly T[]): ParamSchema<T> {
  return {
    parse: (value, path) =>
      values.some((v) => v === value)
        ? pass(value as T)
        : fail(`${path} 应为 ${values.join(' / ')}`),
  };
}

/** 数组;元素逐个按 item 校验,可为空。 */
export function pArray<T>(item: ParamSchema<T>): ParamSchema<T[]> {
  return {
    parse: (value, path) => {
      if (!Array.isArray(value)) return fail(`${path} 应为数组`);
      const out: T[] = [];
      for (let i = 0; i < value.length; i++) {
        const result = item.parse(value[i], `${path}[${i}]`);
        if (!result.ok) return result;
        out.push(result.value);
      }
      return pass(out);
    },
  };
}

/** 座次数组(出牌目标)。 */
export function pSeats(): ParamSchema<number[]> {
  return pArray(pSeat);
}

/** 可缺省:undefined / null / 缺失都通过并得到 undefined,否则按 schema 校验。 */
export function optional<T>(schema: ParamSchema<T>): ParamSchema<T | undefined> {
  return {
    parse: (value, path) => (value === undefined || value === null ? pass(undefined) : schema.parse(value, path)),
  };
}

/** 二选一形状(如 cardId 或 cardIds)。两个形状都不命中时原因取最后一个分支。 */
export function pUnion<T, U>(first: ParamSchema<T>, second: ParamSchema<U>): ParamSchema<T | U> {
  return {
    parse: (value, path) => {
      const a = first.parse(value, path);
      if (a.ok) return a;
      return second.parse(value, path);
    },
  };
}

/** 对象:逐字段校验,未知字段忽略;值必须是普通对象(非 null / 非数组)。
 *  可缺省字段缺失时不产出键,与「客户端没发」保持一致。 */
export function pObject<S extends SchemaFields>(
  fields: S,
): ParamSchema<{ [K in keyof S]: SchemaValue<S[K]> }> {
  return {
    parse: (value, path) => {
      if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        return fail(`${path || 'params'} 应为对象`);
      }
      const input = value as Record<string, unknown>;
      const out: Record<string, unknown> = {};
      for (const [key, schema] of Object.entries(fields)) {
        const result = schema.parse(input[key], describe(path, key));
        if (!result.ok) return result;
        if (result.value !== undefined) out[key] = result.value;
      }
      return pass(out as { [K in keyof S]: SchemaValue<S[K]> });
    },
  };
}

/** 顶层入口:校验 action params 整体。根 schema 应是 pObject(...)。 */
export function parseParams(
  schema: ParamSchema<unknown>,
  params: unknown,
): ParamParseResult<unknown> {
  return schema.parse(params, '');
}

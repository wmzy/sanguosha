// tests/engine/timing-atom-consumers.test.ts
// 契约测试:「时机标记 atom」必须至少有一个 hook 消费者。
//
// 时机标记 atom 的定义形状 = 纯标记(apply 无副作用,toViewEvents 走 hookSilentView,
// 无 hook 时整个 atom 在视图上 no-op),只为 before/after hook 提供注册点。若无人注册,
// 它只会在每次结算的 atomHistory 里留下一条无人消费的噪声标记 —— 不得新增这种 atom。
//
// 本测试静态扫描:
//   1. src/engine/atoms/** 中由 makeTimingAtom / makeEventMarkerAtom(viewMode:
//      'silentWithoutHook') 产出、或手写「空 apply + hookSilentView」形状的 atom;
//   2. src/engine/** 中(排除 atoms/ 与 types/)对 registerBeforeHook /
//      registerAfterHook 的调用:第 4 参数经字面量 / const 数组 / for-of 数组 / 对象数组
//      属性(point.atomType)解析;registerJudgeModifier 视为 判定牌生效前 的消费者。
//
// 每个标记 atom 类型必须出现在解析出的消费者集合中。无法静态解析的注册点会让本测试
// 失败——新增注册点时请使用字面量,或扩展下方解析器。
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

// 模块图依赖声明(不执行任何模块):本测试用 fs + TS AST 扫描源码,`vitest --changed` 只按 import 图
// 选测试,没有这行时只改 atom / hook 消费方文件本契约不会被选中。
void import.meta.glob('../../src/engine/**/*.ts');

const ENGINE_DIR = path.resolve(fileURLToPath(new URL('.', import.meta.url)), '../../src/engine');
const ATOMS_DIR = path.join(ENGINE_DIR, 'atoms');

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(p, out);
    else if (/\.ts$/.test(entry.name) && !/\.d\.ts$/.test(entry.name)) out.push(p);
  }
  return out;
}

function parse(file: string): ts.SourceFile {
  return ts.createSourceFile(
    file,
    readFileSync(file, 'utf8'),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
}

function loc(file: string, sf: ts.SourceFile, node: ts.Node): string {
  const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
  return `${path.relative(ENGINE_DIR, file)}:${line}`;
}

function unwrap(expr: ts.Expression): ts.Expression {
  let cur = expr;
  while (
    ts.isParenthesizedExpression(cur) ||
    ts.isAsExpression(cur) ||
    ts.isSatisfiesExpression?.(cur) ||
    ts.isTypeAssertionExpression(cur)
  ) {
    cur = cur.expression;
  }
  return cur;
}

interface Marker {
  type: string;
  where: string;
}

/** 收集 src/engine/atoms/** 中的纯时机标记 atom 类型。 */
function collectTimingMarkers(): Marker[] {
  const markers: Marker[] = [];
  for (const file of walk(ATOMS_DIR)) {
    const sf = parse(file);
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
        const callee = node.expression.text;
        const first = node.arguments[0];
        if ((callee === 'makeTimingAtom' || callee === 'makeEventMarkerAtom') && first && ts.isStringLiteralLike(first)) {
          if (callee === 'makeTimingAtom') {
            markers.push({ type: first.text, where: loc(file, sf, node) });
          } else {
            const opts = node.arguments[1];
            const silent =
              !!opts &&
              ts.isObjectLiteralExpression(opts) &&
              opts.properties.some(
                (p) =>
                  ts.isPropertyAssignment(p) &&
                  p.name.getText(sf) === 'viewMode' &&
                  ts.isStringLiteralLike(p.initializer) &&
                  p.initializer.text === 'silentWithoutHook',
              );
            if (silent) markers.push({ type: first.text, where: loc(file, sf, node) });
          }
        }
      }
      // 手写形状:对象字面量同时具备 type 字符串、空 apply 方法、含 hookSilentView 的 toViewEvents。
      if (ts.isObjectLiteralExpression(node)) {
        const props = new Map<string, ts.ObjectLiteralElementLike>();
        for (const p of node.properties) if (p.name) props.set(p.name.getText(sf), p);
        const typeProp = props.get('type');
        const applyProp = props.get('apply');
        const viewProp = props.get('toViewEvents');
        if (
          typeProp &&
          ts.isPropertyAssignment(typeProp) &&
          ts.isStringLiteralLike(unwrap(typeProp.initializer)) &&
          applyProp &&
          ts.isMethodDeclaration(applyProp) &&
          applyProp.body?.statements.length === 0 &&
          viewProp?.getText(sf).includes('hookSilentView')
        ) {
          markers.push({
            type: (unwrap(typeProp.initializer) as ts.StringLiteralLike).text,
            where: loc(file, sf, node),
          });
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  return markers;
}

/** 解析 for-of 声明的可迭代表达式(标识符绑定的 for-of v 变量)。 */
function findForOfIterable(sf: ts.SourceFile, name: string): ts.Expression | undefined {
  let found: ts.Expression | undefined;
  const visit = (node: ts.Node): void => {
    if (found) return;
    if (ts.isForOfStatement(node) && ts.isVariableDeclarationList(node.initializer)) {
      const decl = node.initializer.declarations[0];
      if (decl && ts.isIdentifier(decl.name) && decl.name.text === name) {
        found = node.expression;
        return;
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return found;
}

/** 文件内按名字找变量声明(取第一个带初始化器的)。 */
function findVariableInit(sf: ts.SourceFile, name: string): ts.Expression | undefined {
  let found: ts.Expression | undefined;
  const visit = (node: ts.Node): void => {
    if (found) return;
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === name && node.initializer) {
      found = node.initializer;
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return found;
}

/** 数组字面量解析:字符串元素 → { strings },对象元素 → { objects }(字符串属性表)。 */
function resolveArrayLiteral(
  expr: ts.Expression,
  sf: ts.SourceFile,
  depth = 0,
): { strings: string[]; objects: Record<string, string>[] } | undefined {
  if (depth > 4) return undefined;
  const cur = unwrap(expr);
  if (ts.isIdentifier(cur)) {
    const init = findVariableInit(sf, cur.text);
    return init ? resolveArrayLiteral(init, sf, depth + 1) : undefined;
  }
  if (!ts.isArrayLiteralExpression(cur)) return undefined;
  const strings: string[] = [];
  const objects: Record<string, string>[] = [];
  for (const el of cur.elements) {
    const item = unwrap(el);
    if (ts.isStringLiteralLike(item)) {
      strings.push(item.text);
    } else if (ts.isObjectLiteralExpression(item)) {
      const props: Record<string, string> = {};
      for (const p of item.properties) {
        if (ts.isPropertyAssignment(p) && p.name && ts.isStringLiteralLike(unwrap(p.initializer))) {
          props[p.name.getText(sf)] = (unwrap(p.initializer) as ts.StringLiteralLike).text;
        }
      }
      objects.push(props);
    }
  }
  return { strings, objects };
}

/** 解析 register*Hook 第 4 参数为可能的 atomType 字符串集合。 */
function resolveHookAtomTypes(arg: ts.Expression, sf: ts.SourceFile): string[] | undefined {
  const lit = unwrap(arg);
  if (ts.isStringLiteralLike(lit)) return [lit.text];

  if (ts.isPropertyAccessExpression(lit) && ts.isIdentifier(lit.expression)) {
    // point.atomType —— point 来自 for-of 对象数组
    const iterable = findForOfIterable(sf, lit.expression.text);
    if (!iterable) return undefined;
    const arr = resolveArrayLiteral(iterable, sf);
    if (!arr || arr.objects.length === 0) return undefined;
    const prop = lit.name.text;
    return arr.objects.map((o) => o[prop]).filter((v): v is string => typeof v === 'string');
  }

  if (ts.isIdentifier(lit)) {
    // for-of 字符串数组
    const iterable = findForOfIterable(sf, lit.text);
    if (iterable) {
      const arr = resolveArrayLiteral(iterable, sf);
      if (arr && arr.strings.length > 0) return arr.strings;
    }
    // const 声明(字符串或对象数组)
    const init = findVariableInit(sf, lit.text);
    if (init) {
      const arr = resolveArrayLiteral(init, sf);
      if (arr) {
        if (arr.strings.length > 0) return arr.strings;
        if (arr.objects.length > 0) {
          return arr.objects.map((o) => o['atomType'] ?? o['type']).filter((v): v is string => typeof v === 'string');
        }
      }
    }
  }
  return undefined;
}

/** 扫描 src/engine(排除 atoms/ 与 types/)得到 hook 消费者集合 + 无法解析的注册点。 */
function collectConsumers(): { consumers: Set<string>; unresolved: string[] } {
  const consumers = new Set<string>();
  const unresolved: string[] = [];
  for (const file of walk(ENGINE_DIR)) {
    if (file.startsWith(ATOMS_DIR + path.sep)) continue;
    if (file.startsWith(path.join(ENGINE_DIR, 'types') + path.sep)) continue;
    const sf = parse(file);
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
        const callee = node.expression.text;
        if (callee === 'registerBeforeHook' || callee === 'registerAfterHook') {
          const arg = node.arguments[3];
          const types = arg ? resolveHookAtomTypes(arg, sf) : undefined;
          if (types && types.length > 0) {
            for (const t of types) consumers.add(t);
          } else {
            unresolved.push(loc(file, sf, node));
          }
        } else if (callee === 'registerJudgeModifier') {
          // 判定改判钩子由 判定牌生效前 的 afterApply 消费
          consumers.add('判定牌生效前');
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  return { consumers, unresolved };
}

describe('时机标记 atom 契约', () => {
  it('每个纯时机标记 atom 都至少有一个 hook 消费者', () => {
    const markers = collectTimingMarkers();
    // 扫描器自检:当前 atoms/ 下有 15 个标记(14 个 makeTimingAtom:6 伤害 + 2 判定
    // + 1 扣减体力后 + 1 拼点后 + 1 翻面后 + 3 死亡族;1 个 silentWithoutHook:生效时)。
    // 数量骤降说明标记检测失效,先修扫描器。
    expect(markers.length).toBeGreaterThanOrEqual(10);

    const { consumers, unresolved } = collectConsumers();
    const missing = markers.filter((m) => !consumers.has(m.type));
    const detail = missing.map((m) => `${m.type} @ ${m.where}`).join('\n');
    const unresolvedDetail = unresolved.length > 0 ? `\n无法解析的注册点:\n  ${unresolved.join('\n  ')}` : '';
    expect(missing.length, `以下时机标记 atom 没有 hook 消费者(纯噪声,应删除):\n${detail}${unresolvedDetail}`).toBe(0);
  });

  it('hook 注册点都能被静态解析', () => {
    const { unresolved } = collectConsumers();
    expect(unresolved, 'register*Hook 的 atomType 必须可静态解析(字面量/const 数组/for-of 数组)').toEqual([]);
  });
});

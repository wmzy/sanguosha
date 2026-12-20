// tests/engine/timeout-literals.test.ts
// 静态契约:src/engine 内等待型 atom 的超时基数不得写数字字面量。
//
// 超时基数(秒)只在房间未配置 config.timeoutSec 时生效(core/timeout.ts 的 resolveTimeoutMs),
// 散落在各技能里的 `timeout: 30` 含义靠猜、也无法集中调整。基数统一取 util/timeouts.ts 的
// TIMEOUT_SEC.<按用途命名的键>。本测试用 TS AST 扫描 src/engine(注释 / 字符串不命中),禁止:
//
//   1. 对象字面量属性 `timeout: <数字>`(含 `'timeout': <数字>`)与 timeout 初值表达式里的数字字面量
//      (`timeout: opts.timeout ?? 30` 这类兜底同样要换成常量;元素下标如 hand[0] 除外);
//   2. 换个写法绕开第 1 条:`const timeout = 15`、参数默认值 `timeout = 15`、赋值 `timeout = 15`。
//
// 允许:`timeout: TIMEOUT_SEC.<key>`、标识符、变量、不含超时常数数字的表达式。
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { TIMEOUT_SEC } from '../../src/engine/util/timeouts';

// 模块图依赖声明(不执行任何模块):本测试用 fs + TS AST 静态扫描源码,不 import 被守护的文件,
// `vitest --changed` 只按 import 图选测试——没有这一行,只改技能文件时本契约永远不会被选中。
void import.meta.glob('../../src/engine/**/*.ts');

const ENGINE_DIR = path.resolve(fileURLToPath(new URL('.', import.meta.url)), '../../src/engine');

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(p));
    else if (p.endsWith('.ts')) out.push(p);
  }
  return out;
}

/** timeout 初值表达式里的数字字面量(跳过 `x[...]` 下标与属性访问名:`hand[0]` 的 0 不是超时基数)。 */
function numericLiteralsOfTimeout(expr: ts.Expression): ts.NumericLiteral[] {
  const out: ts.NumericLiteral[] = [];
  const visit = (n: ts.Node): void => {
    if (ts.isNumericLiteral(n)) {
      out.push(n);
      return;
    }
    if (ts.isElementAccessExpression(n)) {
      visit(n.expression);
      return;
    }
    if (ts.isPropertyAccessExpression(n)) {
      visit(n.expression);
      return;
    }
    ts.forEachChild(n, visit);
  };
  visit(expr);
  return out;
}

function isIdentifierNamed(name: ts.BindingName, text: string): boolean {
  return ts.isIdentifier(name) && name.text === text;
}

function isPropertyNamed(name: ts.PropertyName, text: string): boolean {
  return (ts.isIdentifier(name) || ts.isStringLiteral(name)) && name.text === text;
}

describe('timeout 字面量契约', () => {
  it('src/engine 内 timeout 不写数字字面量,统一取 TIMEOUT_SEC', () => {
    const violations: string[] = [];
    for (const file of walk(ENGINE_DIR)) {
      const sf = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
      const rel = path.relative(ENGINE_DIR, file);
      const report = (node: ts.Node, lit: ts.NumericLiteral): void => {
        const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
        violations.push(`src/engine/${rel}:${line + 1} timeout 含数字字面量 ${lit.text}(改用 util/timeouts.ts 的 TIMEOUT_SEC.<用途>)`);
      };
      const visit = (n: ts.Node): void => {
        let expr: ts.Expression | undefined;
        if (ts.isPropertyAssignment(n) && isPropertyNamed(n.name, 'timeout')) expr = n.initializer;
        else if (ts.isVariableDeclaration(n) && isIdentifierNamed(n.name, 'timeout')) expr = n.initializer;
        else if (ts.isParameter(n) && isIdentifierNamed(n.name, 'timeout')) expr = n.initializer;
        else if (
          ts.isBinaryExpression(n)
          && n.operatorToken.kind >= ts.SyntaxKind.FirstAssignment
          && n.operatorToken.kind <= ts.SyntaxKind.LastAssignment
          && ts.isIdentifier(n.left)
          && n.left.text === 'timeout'
        ) expr = n.right;
        if (expr) for (const lit of numericLiteralsOfTimeout(expr)) report(n, lit);
        ts.forEachChild(n, visit);
      };
      visit(sf);
    }
    expect(violations, violations.join('\n')).toEqual([]);
  });

  it('TIMEOUT_SEC 各键值为正整数秒', () => {
    for (const [key, seconds] of Object.entries(TIMEOUT_SEC)) {
      expect(Number.isInteger(seconds) && seconds > 0, `${key}=${seconds}`).toBe(true);
    }
  });
});

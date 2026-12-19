// tests/engine/card-map-writers.test.ts
// 静态契约:state.cardMap 的写入口唯一性(core/card-map.ts)。
//
// cardMap 是 wire 端视图副本的同步源(view/cardMapSync.ts 按写入口记下的脏 id 发布
// cardMapSync 增量)。任何绕过写入口的直接写入都不进脏集合 → 永远不会发布 → wire 副本
// 永久陈旧(buildView 权威 vs 增量视图漂移)。本测试用 TS AST 扫描 src/engine,
// 写入口模块自身除外,禁止两类直接写入(注释/字符串不命中):
//
//   1. cardMap 表写入:
//        X.cardMap[..] = …   delete X.cardMap[..]   X.cardMap = …
//        Object.assign(X.cardMap, …) / Object.defineProperty / Reflect.set(X.cardMap, …)
//      必须改走 upsertCard / removeCard / mutateCard / replaceCardMap / indexCards。
//      豁免:接收者标识符为 view 的写入 —— GameView.cardMap 是 wire 副本,
//      由 applyView(展示事件 / 当作)按 cardMapSync 事件投影,不属于 state 表。
//
//   2. Card 字段直接赋值(含复合赋值 / ++ / -- / delete,含 X['suit'] 形式):
//      必须改走 mutateCard(state, cardId, (card) => { … })(mutateCard 回调体内的赋值
//      豁免:回调参数就是权威表里的牌对象,写入口已置脏);或者留在对象字面量构造期
//      (随 upsertCard / replaceCardMap 一次置脏)。
//      同名但非 Card 的合法赋值见 ALLOWED_FIELD_WRITES(PlayerState.name)。
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import type { Card } from '../../src/engine/types';
import { cardContentSignature } from '../../src/engine/view/cardMapSync';

// 模块图依赖声明(不执行任何模块):本测试用 fs + TS AST 静态扫描源码,不 import 被守护的文件,
// `vitest --changed` 只按 import 图选测试——没有这一行,只改技能文件时本契约永远不会被选中。
// 懒加载 glob 把全部引擎源文件登记为本测试的依赖,任一引擎源文件变更都会带上它。
void import.meta.glob('../../src/engine/**/*.ts');

const ENGINE_DIR = path.resolve(fileURLToPath(new URL('.', import.meta.url)), '../../src/engine');
const WRITER_MODULE = path.join(ENGINE_DIR, 'core/card-map.ts');

/** Card 的全部字段(写入口之外禁止直接赋值)。exhaustive 断言:Card 类型新增字段时
 *  此处编译报错(TS 的 Exclude 检查见下),倒逼同步更新契约与内容签名。 */
const CARD_FIELDS = [
  'id',
  'name',
  'suit',
  'color',
  'rank',
  'type',
  'subtype',
  'description',
  'trickSubtype',
  'range',
  'damageType',
  'shadowOf',
  'ephemeral',
  'slashUnlimited',
  'slashTargetBonusWhenLastCard',
] as const satisfies readonly (keyof Card)[];
type UnlistedCardField = Exclude<keyof Card, (typeof CARD_FIELDS)[number]>;
const _exhaustiveCardFields: UnlistedCardField extends never ? true : never = true;
void _exhaustiveCardFields;
const CARD_FIELD_SET: ReadonlySet<string> = new Set(CARD_FIELDS);

/** 同名但接收者不是 Card 的合法赋值(人工核对;过期条目会被下方测试判红)。 */
const ALLOWED_FIELD_WRITES: ReadonlyArray<{ file: string; receiver: string; field: string; reason: string }> = [
  { file: 'atoms/分配武将.ts', receiver: 'p', field: 'name', reason: 'PlayerState.name = 武将名' },
  { file: 'atoms/选将.ts', receiver: 'p', field: 'name', reason: 'PlayerState.name = 所选武将名' },
];

/** 接收者标识符为 view 的 cardMap 写入豁免(GameView.cardMap 是 wire 副本,applyView 投影)。 */
const EXEMPT_CARDMAP_RECEIVERS: ReadonlySet<string> = new Set(['view']);

const ASSIGNMENT_OPERATORS: ReadonlySet<ts.SyntaxKind> = new Set([
  ts.SyntaxKind.EqualsToken,
  ts.SyntaxKind.PlusEqualsToken,
  ts.SyntaxKind.MinusEqualsToken,
  ts.SyntaxKind.AsteriskAsteriskEqualsToken,
  ts.SyntaxKind.AsteriskEqualsToken,
  ts.SyntaxKind.SlashEqualsToken,
  ts.SyntaxKind.PercentEqualsToken,
  ts.SyntaxKind.LessThanLessThanEqualsToken,
  ts.SyntaxKind.GreaterThanGreaterThanEqualsToken,
  ts.SyntaxKind.GreaterThanGreaterThanGreaterThanEqualsToken,
  ts.SyntaxKind.AmpersandEqualsToken,
  ts.SyntaxKind.BarEqualsToken,
  ts.SyntaxKind.CaretEqualsToken,
  ts.SyntaxKind.BarBarEqualsToken,
  ts.SyntaxKind.AmpersandAmpersandEqualsToken,
  ts.SyntaxKind.QuestionQuestionEqualsToken,
]);

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(p, out);
    else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.d.ts')) out.push(p);
  }
  return out;
}

function parse(file: string): ts.SourceFile {
  // 第 4 参 setParentNodes 必须为 true:下方祖先遍历(insideMutateCardCallback)依赖 parent 链。
  return ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
}

function unwrap(node: ts.Expression): ts.Expression {
  let cur = node;
  while (
    ts.isParenthesizedExpression(cur) ||
    ts.isAsExpression(cur) ||
    ts.isNonNullExpression(cur) ||
    ts.isTypeAssertionExpression(cur) ||
    ts.isSatisfiesExpression(cur)
  ) {
    cur = cur.expression;
  }
  return cur;
}

function receiverName(expr: ts.Expression): string {
  const inner = unwrap(expr);
  if (ts.isIdentifier(inner)) return inner.text;
  if (ts.isPropertyAccessExpression(inner)) return inner.name.text;
  return inner.getText();
}

/** 被赋值的表达式是否为 cardMap 表本身(或表内条目):返回接收者名。
 *  X.cardMap[..] / X.cardMap / delete X.cardMap[..] / 裸 cardMap[..](建表局部变量)都算。 */
function cardMapWriteReceiver(expr: ts.Expression): string | null {
  const inner = unwrap(expr);
  if (ts.isElementAccessExpression(inner)) return cardMapWriteReceiver(inner.expression);
  if (ts.isPropertyAccessExpression(inner) && inner.name.text === 'cardMap') {
    return receiverName(inner.expression);
  }
  if (ts.isIdentifier(inner) && inner.text === 'cardMap') return '';
  return null;
}

/** 被赋值的表达式是否为某个对象的 Card 字段访问:返回 { receiver, field }。 */
function fieldWriteTarget(expr: ts.Expression): { receiver: string; field: string } | null {
  const inner = unwrap(expr);
  if (ts.isPropertyAccessExpression(inner) && CARD_FIELD_SET.has(inner.name.text)) {
    return { receiver: inner.expression.getText(), field: inner.name.text };
  }
  if (
    ts.isElementAccessExpression(inner) &&
    ts.isStringLiteralLike(inner.argumentExpression) &&
    CARD_FIELD_SET.has(inner.argumentExpression.text)
  ) {
    return { receiver: inner.expression.getText(), field: inner.argumentExpression.text };
  }
  return null;
}

/** 赋值点是否位于 mutateCard(state, cardId, (card) => { … }) 的回调体内
 *  (最近一层函数必须是 mutateCard 调用的实参)。 */
function insideMutateCardCallback(node: ts.Node): boolean {
  let cur: ts.Node | undefined = node.parent;
  let fn: ts.Node | undefined;
  while (cur) {
    if (ts.isFunctionLike(cur)) {
      fn = cur;
      break;
    }
    cur = cur.parent;
  }
  if (!fn || (!ts.isArrowFunction(fn) && !ts.isFunctionExpression(fn))) return false;
  const call = fn.parent;
  if (!call || !ts.isCallExpression(call)) return false;
  if (!call.arguments.includes(fn)) return false;
  const callee = unwrap(call.expression);
  if (ts.isIdentifier(callee)) return callee.text === 'mutateCard';
  if (ts.isPropertyAccessExpression(callee)) return callee.name.text === 'mutateCard';
  return false;
}

/** Object.assign / Object.defineProperty / Reflect.set 等「按对象改内容」的调用:
 *  首个实参是 cardMap 表或表内 Card 时返回它,否则 null。 */
function objectMutationTarget(node: ts.CallExpression): ts.Expression | null {
  const callee = unwrap(node.expression);
  if (!ts.isPropertyAccessExpression(callee) || !ts.isIdentifier(callee.expression)) return null;
  const host = callee.expression.text;
  const method = callee.name.text;
  const mutating =
    (host === 'Object' && (method === 'assign' || method === 'defineProperty' || method === 'defineProperties')) ||
    (host === 'Reflect' && (method === 'set' || method === 'defineProperty'));
  if (!mutating) return null;
  return node.arguments[0] ?? null;
}

interface Violation {
  kind: string;
  where: string;
  text: string;
}

function scanEngine(): { violations: Violation[]; usedAllowlist: Set<string>; files: number } {
  const violations: Violation[] = [];
  const usedAllowlist = new Set<string>();
  const files = walk(ENGINE_DIR).filter((f) => path.resolve(f) !== path.resolve(WRITER_MODULE));
  const allowedKey = (file: string, receiver: string, field: string) => `${file}|${receiver}|${field}`;

  for (const file of files) {
    const rel = path.relative(ENGINE_DIR, file).split(path.sep).join('/');
    const sf = parse(file);
    const report = (kind: string, node: ts.Node, detail: string) => {
      const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
      violations.push({
        kind,
        where: `${rel}:${line + 1}`,
        text: `${detail} :: ${node.getText(sf).replace(/\s+/g, ' ').slice(0, 120)}`,
      });
    };

    const checkTarget = (targetNode: ts.Expression, site: ts.Node, action: string) => {
      const mapReceiver = cardMapWriteReceiver(targetNode);
      if (mapReceiver !== null && !(mapReceiver !== '' && EXEMPT_CARDMAP_RECEIVERS.has(mapReceiver))) {
        report('cardMap 写入', site, `${action} 直接写入 cardMap(改走 core/card-map 写入口)`);
        return;
      }
      const field = fieldWriteTarget(targetNode);
      if (!field) return;
      const key = allowedKey(rel, field.receiver, field.field);
      if (ALLOWED_FIELD_WRITES.some((a) => allowedKey(a.file, a.receiver, a.field) === key)) {
        usedAllowlist.add(key);
        return;
      }
      if (insideMutateCardCallback(site)) return;
      report('Card 字段直接赋值', site, `${action} 直接改 Card.${field.field}(改走 mutateCard 或构造期字面量)`);
    };

    const visit = (node: ts.Node): void => {
      if (ts.isBinaryExpression(node) && ASSIGNMENT_OPERATORS.has(node.operatorToken.kind)) {
        checkTarget(node.left, node, '赋值');
      } else if (
        (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) &&
        (node.operator === ts.SyntaxKind.PlusPlusToken || node.operator === ts.SyntaxKind.MinusMinusToken)
      ) {
        checkTarget(node.operand, node, '自增/自减');
      } else if (ts.isDeleteExpression(node)) {
        checkTarget(node.expression, node, 'delete');
      } else if (ts.isCallExpression(node)) {
        const target = objectMutationTarget(node);
        if (target) checkTarget(target, node, '对象批量改写');
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  return { violations, usedAllowlist, files: files.length };
}

describe('cardMap 写入口契约(静态)', () => {
  it('src/engine 除 core/card-map.ts 外不存在 cardMap / Card 字段的直接写入', () => {
    const { violations, files } = scanEngine();
    // 防呆:扫描目录必须真的扫到了引擎源码
    expect(files).toBeGreaterThan(100);
    expect(
      violations.map((v) => `[${v.kind}] ${v.where}\n    ${v.text}`),
      '绕过 core/card-map 写入口的直接写入不会被 cardMapSync 发布(wire 副本永久陈旧)',
    ).toEqual([]);
  });

  it('豁免清单无过期条目(每条都仍被源码命中)', () => {
    const { usedAllowlist } = scanEngine();
    const stale = ALLOWED_FIELD_WRITES.map((a) => `${a.file}|${a.receiver}|${a.field}`).filter(
      (k) => !usedAllowlist.has(k),
    );
    expect(stale, '豁免条目已无对应赋值,请删除').toEqual([]);
  });

  it('cardContentSignature 覆盖 Card 除 id/description 外的全部字段(原地改它必须改变签名)', () => {
    const base: Card = { id: 'x', name: '杀', suit: '♠', color: '黑', rank: '7', type: '基本牌' };
    const baseSig = cardContentSignature(base);
    for (const field of CARD_FIELDS) {
      if (field === 'id' || field === 'description') continue;
      const changed: Card = { ...base, [field]: 'changed' };
      expect(cardContentSignature(changed), `Card.${field} 未参与内容签名`).not.toBe(baseSig);
    }
  });
});

#!/usr/bin/env node
// 断言等价检查：抽取每个测试文件里的 `expect(...)` 调用（含链式调用），
// 抹平空白与尾逗号后与基线版本比对，多重集必须完全一致。
//
// 比对对象是「断言的逻辑内容」，因此格式化（prettier reflow）、缩进、换行都不算改动；
// 增删或改写断言会被报出来。这是夹具重构（§2「不改断言」）的守卫。
//
// 用法：
//   node scripts/check-assertions.mjs                       # 基线 HEAD
//   node scripts/check-assertions.mjs --base origin/main
//   node scripts/check-assertions.mjs --root tests/skill-tests
//
// 退出码：0 = 一致；1 = 有差异；2 = 参数/环境错误。
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const argv = process.argv.slice(2);
let base = 'HEAD';
let root = 'tests/skill-tests';
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === '--base') base = argv[++i];
  else if (argv[i] === '--root') root = argv[++i];
  else {
    console.error(`unknown argument: ${argv[i]}`);
    process.exit(2);
  }
}

function listTests(dir) {
  const out = [];
  const walk = (d) => {
    for (const n of readdirSync(d).sort()) {
      const p = join(d, n);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.test\.tsx?$/.test(n)) out.push(p);
    }
  };
  walk(dir);
  return out;
}

/** 注释替换成等长空格（保留换行），使结构下标与原文一致。 */
function blankComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/\/\/[^\n]*/g, (m) => ' '.repeat(m.length));
}

function matchParen(s, open) {
  let d = 0;
  for (let i = open; i < s.length; i++) {
    const c = s[i];
    if (c === '"' || c === "'" || c === '`') {
      const q = c;
      i++;
      while (i < s.length && s[i] !== q) {
        if (s[i] === '\\') i++;
        i++;
      }
      continue;
    }
    if (c === '(') d++;
    else if (c === ')') {
      d--;
      if (d === 0) return i;
    }
  }
  return -1;
}

/** 归一化：去掉所有空白，再消掉「尾逗号 + 右括号」的排版差异。 */
function normalize(text) {
  return text.replace(/\s+/g, '').replace(/,\)/g, ')');
}

function extractExpects(src) {
  const code = blankComments(src);
  const out = [];
  const re = /\bexpect\s*\(/g;
  let m;
  while ((m = re.exec(code))) {
    const open = code.indexOf('(', m.index);
    const close = matchParen(code, open);
    if (close === -1) continue;
    let end = close + 1;
    // 吃掉链式 .toBe(...) / .not.toContain(...) 等
    for (;;) {
      const mm = /^\s*\.\s*[A-Za-z_$][\w$]*\s*\(/.exec(code.slice(end));
      if (!mm) break;
      const o = code.indexOf('(', end + mm[0].length - 1);
      const c2 = matchParen(code, o);
      if (c2 === -1) break;
      end = c2 + 1;
    }
    out.push(normalize(src.slice(m.index, end)));
    re.lastIndex = end;
  }
  return out;
}

const files = listTests(root);
let totalBase = 0;
let totalNow = 0;
let differing = 0;

for (const file of files) {
  let baseSrc;
  try {
    baseSrc = execFileSync('git', ['show', `${base}:${file}`], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  } catch {
    // 新增文件：基线为空
    baseSrc = '';
  }
  const nowSrc = readFileSync(file, 'utf8');
  const a = extractExpects(baseSrc).sort();
  const b = extractExpects(nowSrc).sort();
  totalBase += a.length;
  totalNow += b.length;
  if (a.length === b.length && a.join('\n') === b.join('\n')) continue;

  differing++;
  const pool = new Map();
  for (const x of a) pool.set(x, (pool.get(x) ?? 0) + 1);
  for (const x of b) pool.set(x, (pool.get(x) ?? 0) - 1);
  const missing = [...pool].filter(([, n]) => n > 0);
  const added = [...pool].filter(([, n]) => n < 0);
  console.log(`\n✗ ${file}  base=${a.length} now=${b.length}`);
  for (const [x, n] of missing) console.log(`  - [${n}] ${x.slice(0, 140)}`);
  for (const [x, n] of added) console.log(`  + [${-n}] ${x.slice(0, 140)}`);
}

console.log(
  `\nassertions: base(${base})=${totalBase} now=${totalNow}  files differing: ${differing}/${files.length}`,
);
if (differing) {
  console.error('断言内容发生变化——夹具重构不应改动断言（计划 §2）。');
  process.exit(1);
}

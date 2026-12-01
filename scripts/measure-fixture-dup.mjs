#!/usr/bin/env node
// tests/skill-tests 夹具重复度测量（Wave 0–4 共用，口径固定，勿随手改）
//
// 用法：
//   node scripts/measure-fixture-dup.mjs            # 人读摘要 + JSON
//   node scripts/measure-fixture-dup.mjs --json     # 纯 JSON（供 CI/记录）
//   node scripts/measure-fixture-dup.mjs --root tests/skill-tests
//
// 口径（两种都输出，禁止只报一个——实测同一份代码不同口径可从 6.5% 到 78.3%）：
//   comments-only : 只去注释；8 行窗口；跨文件覆盖行数 / 总行数
//                   （这是能复现历史基线 28.3% 的口径）
//   normalized    : 去注释 + 去空行 + 字符串→'S' + 数字→N + 折叠空白；同上
//                   （这是 2026-11-29 计划 §3.4 散文描述的口径）
//
// 分段：夹具区 = 文件首个 `describe(` / `it(` / `test(` 之前的行；其余为测试体。
// 窗口出现在 ≥2 个文件即计为跨文件重复；覆盖行按「所在窗口跨文件」标记。

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const WIN = 8;

function parseArgs(argv) {
  const out = { json: false, root: 'tests/skill-tests' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') out.json = true;
    else if (a === '--root') out.root = argv[++i];
    else if (a === '--help' || a === '-h') {
      console.log('usage: node scripts/measure-fixture-dup.mjs [--json] [--root <dir>]');
      process.exit(0);
    }
  }
  return out;
}

/** 去掉块注释与行注释（保留换行，便于按行切分后行号对齐）。 */
function stripComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/\/\/[^\n]*/g, '');
}

/** comments-only 口径的规范化：仅去注释。 */
function normalizeCommentsOnly(src) {
  return stripComments(src).split('\n');
}

/** normalized 口径：去注释 + 去空行 + 字符串→'S' + 数字→N + 折叠空白。 */
function normalizeFull(src) {
  let s = stripComments(src);
  s = s
    .replace(/'(?:\\.|[^'\\])*'/g, "'S'")
    .replace(/"(?:\\.|[^"\\])*"/g, '"S"')
    .replace(/`(?:\\.|[^`\\])*`/g, '`S`');
  s = s.replace(/\b\d+(?:\.\d+)?\b/g, 'N');
  return s
    .split('\n')
    .map((l) => l.trim().replace(/\s+/g, ' '))
    .filter((l) => l.length > 0);
}

/** 夹具区行数（原始行，按首个 describe/it/test 切）。 */
function fixtureLineCount(lines) {
  for (let i = 0; i < lines.length; i++) {
    if (/^\s*(?:describe|it|test)\s*\(/.test(lines[i])) return i;
  }
  return lines.length;
}

/**
 * 判断一个工厂声明是否仍为「手写」。
 * 一行路由判定：`= playerMaker(...)` / `= playerMakerStrict(...)` / `= cardMaker(...)` /
 * `= (opts) => <base>(...)`（两段合成）/ `= makeCard` / `= sharedMakeCard`（纯转发）。
 */
function isHandWritten(src, identEnd, kind, isCard = false) {
  if (kind === 'function') return true;
  const tail = src.slice(identEnd, identEnd + 200);
  if (isCard) {
    if (/^\s*=\s*(?:cardMaker|makeCard|sharedMakeCard)\b/.test(tail)) return false;
    return true;
  }
  if (/^\s*=\s*(?:playerMaker|playerMakerStrict|makePlayer|sharedMakePlayer)\b/.test(tail))
    return false;
  // 两段合成：= (opts: X) => base({...})，且 base 本身由 playerMaker 生成
  const m = /^\s*=\s*\([^)]*\)\s*=>\s*([A-Za-z_$][\w$]*)\s*\(/.exec(tail);
  if (m) {
    const base = m[1];
    const re = new RegExp(
      `(?:^|\\s)(?:const|let)\\s+${base}\\s*=\\s*(?:playerMaker|playerMakerStrict)\\s*\\(`,
    );
    if (re.test(src)) return false;
  }
  return true;
}

function listTests(dir) {
  const out = [];
  for (const name of readdirSync(dir).sort()) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...listTests(p));
    else if (/\.test\.tsx?$/.test(name)) out.push(p);
  }
  return out;
}

function countMatches(files, test) {
  let n = 0;
  for (const f of files) if (test(readFileSync(f, 'utf8'))) n++;
  return n;
}

function countOccurrences(files, re) {
  let n = 0;
  for (const f of files) {
    const m = readFileSync(f, 'utf8').match(re);
    if (m) n += m.length;
  }
  return n;
}

/**
 * 计算一个口径下的重复度。
 * normalize(src) → { norm: string[], fixtureLines: number }
 */
function measure(files, normalize) {
  const perFile = new Map();
  let totalLines = 0;
  for (const f of files) {
    const src = readFileSync(f, 'utf8');
    const fixtureLines = fixtureLineCount(stripComments(src).split('\n'));
    // 规范化后回到「原始行序」不可行，因此夹具/测试体分段按比例近似是不允许的：
    // 改为分别规范化夹具区与测试体，再拼接——两段各自的行数就是分段边界。
    const raw = stripComments(src);
    const all = raw.split('\n');
    const head = all.slice(0, fixtureLines).join('\n');
    const tail = all.slice(fixtureLines).join('\n');
    const normHead = normalize(head);
    const normTail = normalize(tail);
    const norm = [...normHead, ...normTail];
    perFile.set(f, { norm, fixtureCount: normHead.length });
    totalLines += norm.length;
  }

  // 每个窗口的跨文件归属
  const owners = new Map();
  for (const [f, { norm }] of perFile) {
    const seen = new Set();
    for (let i = 0; i + WIN <= norm.length; i++) {
      const h = norm.slice(i, i + WIN).join('\n');
      if (seen.has(h)) continue;
      seen.add(h);
      let set = owners.get(h);
      if (!set) owners.set(h, (set = new Set()));
      set.add(f);
    }
  }

  let covered = 0;
  let coveredFixture = 0;
  let coveredBody = 0;
  for (const [, { norm, fixtureCount }] of perFile) {
    const starts = new Map();
    for (let i = 0; i + WIN <= norm.length; i++) {
      const h = norm.slice(i, i + WIN).join('\n');
      let arr = starts.get(h);
      if (!arr) starts.set(h, (arr = []));
      arr.push(i);
    }
    const marked = new Uint8Array(norm.length);
    for (const [h, arr] of starts) {
      if ((owners.get(h)?.size ?? 0) < 2) continue;
      for (const s of arr) marked.fill(1, s, s + WIN);
    }
    for (let k = 0; k < norm.length; k++) {
      if (!marked[k]) continue;
      covered++;
      if (k < fixtureCount) coveredFixture++;
      else coveredBody++;
    }
  }

  const pct = (n) => (totalLines === 0 ? 0 : (100 * n) / totalLines);
  return {
    window: WIN,
    totalLines,
    coveredLines: covered,
    pct: +pct(covered).toFixed(1),
    fixtureCoveredLines: coveredFixture,
    bodyCoveredLines: coveredBody,
    fixtureSharePct: covered === 0 ? 0 : +((100 * coveredFixture) / covered).toFixed(1),
    // 删光夹具区重复后的下限（测试体重复无法通过夹具收敛消除）
    floorPct: +pct(coveredBody).toFixed(1),
  };
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const files = listTests(args.root);

  const counts = {
    files: files.length,
    // wc -l 语义：以换行符数量计行
    rawLines: files.reduce((n, f) => n + (readFileSync(f, 'utf8').match(/\n/g)?.length ?? 0), 0),
    playerFactoryFiles: countMatches(files, (s) =>
      /(?:^|\s)(?:function|const|let)\s+(?:mk|make)Player\b/m.test(s),
    ),
    playerFactoryFilesFunctionForm: countMatches(files, (s) =>
      /^(?:export )?function (?:mk|make)Player\b/m.test(s),
    ),
    // 仍然自己写夹具逻辑的文件：声明不是「一行路由到共享工厂」
    playerFactoryFilesHandWritten: countMatches(files, (s) =>
      [...s.matchAll(/(?:^|\s)(function|const|let)\s+(?:mk|make)Player\b/g)].some((m) =>
        isHandWritten(s, m.index + m[0].length, m[1]),
      ),
    ),
    playerFactoryFilesViaMaker: countMatches(files, (s) =>
      /(?:^|\s)(?:const|let)\s+(?:mk|make)Player(?:Base)?\s*=\s*playerMaker(?:Strict)?\s*\(/m.test(
        s,
      ),
    ),
    cardFactoryFiles: countMatches(files, (s) =>
      /(?:^|\s)(?:function|const|let)\s+(?:mk|make)Card\b/m.test(s),
    ),
    cardFactoryFilesFunctionForm: countMatches(files, (s) =>
      /^(?:export )?function (?:mk|make)Card\b/m.test(s),
    ),
    cardFactoryFilesHandWritten: countMatches(files, (s) =>
      [...s.matchAll(/(?:^|\s)(function|const|let)\s+(?:mk|make)Card\b/g)].some((m) =>
        isHandWritten(s, m.index + m[0].length, m[1], true),
      ),
    ),
    createGameStateCalls: countOccurrences(files, /createGameState\(/g),
    verbatimTurnLiterals: countOccurrences(
      files,
      /turn: \{ round: 1, phase: '出牌', vars: \{\} \}/g,
    ),
    turnLiteralsAnyPhase: countOccurrences(
      files,
      /turn: \{ round: 1, phase: '[^']*', vars: \{\} \}/g,
    ),
  };

  const dup = {
    'comments-only': measure(files, normalizeCommentsOnly),
    normalized: measure(files, normalizeFull),
  };

  const report = {
    generatedAt: new Date().toISOString(),
    root: args.root,
    counts,
    dup,
  };

  if (args.json) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }

  console.log(`root: ${args.root}   files: ${counts.files}   raw lines: ${counts.rawLines}`);
  console.log('');
  console.log('夹具计数');
  console.log(`  玩家工厂文件（全形态）      ${counts.playerFactoryFiles}`);
  console.log(`  ├ function 形态             ${counts.playerFactoryFilesFunctionForm}`);
  console.log(`  ├ 手写（非 playerMaker）    ${counts.playerFactoryFilesHandWritten}`);
  console.log(`  └ 经 playerMaker 生成      ${counts.playerFactoryFilesViaMaker}`);
  console.log(`  卡片工厂文件（全形态）      ${counts.cardFactoryFiles}`);
  console.log(`  ├ function 形态             ${counts.cardFactoryFilesFunctionForm}`);
  console.log(`  ├ 手写（非 cardMaker）      ${counts.cardFactoryFilesHandWritten}`);
  console.log(
    `  └ 其余（const/let）         ${counts.cardFactoryFiles - counts.cardFactoryFilesFunctionForm}`,
  );
  console.log(`  createGameState( 调用点     ${counts.createGameStateCalls}`);
  console.log(`  turn 字面量（phase='出牌'） ${counts.verbatimTurnLiterals}`);
  console.log(`  turn 字面量（任意 phase）   ${counts.turnLiteralsAnyPhase}`);
  console.log('');
  console.log('跨文件重复率（8 行窗口）');
  for (const [name, r] of Object.entries(dup)) {
    console.log(
      `  ${name.padEnd(14)} ${String(r.pct).padStart(5)}%  ` +
        `(${r.coveredLines}/${r.totalLines})  夹具区 ${r.fixtureSharePct}%  删光夹具后下限 ${r.floorPct}%`,
    );
  }
  console.log('');
  console.log('--- JSON ---');
  console.log(JSON.stringify(report, null, 2));
}

main();

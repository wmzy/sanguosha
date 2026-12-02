#!/usr/bin/env node
// scripts/check-assets.mjs — 报告卡面/武将立绘/音效的资源缺口。
//
// 仓库不跟踪美术资源(版权原因)。干净 clone 构建出的客户端会回退到 HTML 牌面/势力色,
// 该脚本用于部署前自检:列出各资源包与本地覆盖目录里实际存在的文件,以及
// asset-manifest.json 声明的卡牌中缺图的条目。
//
// 用法: node scripts/check-assets.mjs [--strict]
//   --strict: 存在缺口时以退出码 1 结束(默认只报告,不阻断 CI)。
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const strict = process.argv.includes('--strict');

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
}

function listDir(path) {
  try {
    return readdirSync(path);
  } catch {
    return [];
  }
}

const manifest = readJson(join(root, 'public', 'asset-manifest.json'));
if (!manifest) {
  console.log('未找到 public/asset-manifest.json（无法核对卡牌清单）。');
}

// 卡牌清单:asset-manifest.json 按 basic/equipment/trick 分组列出卡名。
const expectedCards = [];
for (const [group, names] of Object.entries(manifest?.cards ?? {})) {
  if (Array.isArray(names)) for (const name of names) expectedCards.push({ group, name });
}

// 资源包目录:public/packs/<pack>/manifest.json
const packsRoot = join(root, 'public', 'packs');
const packs = listDir(packsRoot).filter((p) => {
  try {
    return statSync(join(packsRoot, p)).isDirectory();
  } catch {
    return false;
  }
});
console.log(`资源包目录: ${packs.length ? packs.join(', ') : '(无)'}`);

// 本地覆盖目录:c陆 cards-local / cards-ai(均不入 git)
const localRoots = [join(root, 'public', 'cards-local'), join(root, 'public', 'cards-ai')];
for (const dir of localRoots.filter((d) => existsSync(d))) {
  const cards = join(dir, 'card');
  const chars = existsSync(join(dir, 'characters')) ? join(dir, 'characters') : join(dir, 'character');
  console.log(
    `${dir.replace(root + '/', '')}: 卡面 ${existsSync(cards) ? listDir(cards).length : 0} 个目录/文件, 立绘 ${existsSync(chars) ? listDir(chars).length : 0} 张`,
  );
}

// 每个资源包的卡面覆盖:manifest 存在时按 card/ 下的文件名判断(卡图文件名含点数花色,按前缀匹配)
let missing = 0;
for (const pack of packs) {
  const packDir = join(packsRoot, pack);
  const cardDir = join(packDir, 'card');
  const charDir = join(packDir, 'character');
  const cardFiles = listDir(cardDir);
  const charFiles = listDir(charDir).filter((f) => /\.(png|jpg|jpeg|webp)$/i.test(f));
  const packManifest = readJson(join(packDir, 'manifest.json'));
  const packCards = expectedCards.length ? expectedCards : [];
  const packMissing = packCards.filter(
    ({ name }) => !cardFiles.some((f) => f.startsWith(`${name}-`) || f === name || f.startsWith(`${name}.`)),
  );
  missing += packMissing.length;
  console.log(
    `\n[${pack}] 卡面 ${cardFiles.length} 项, 立绘 ${charFiles.length} 张, 清单缺口 ${packMissing.length}/${packCards.length}`,
  );
  if (packMissing.length) console.log('  缺卡面: ' + packMissing.map((c) => c.name).join('、'));
  if (packManifest) console.log('  manifest: 存在');
}

if (!packs.length) {
  console.log('\n未发现 public/packs/* 资源包。部署前需自备资源(见 README「卡面/音效资源」)。');
}
console.log(`\n合计清单缺口: ${missing} 项${strict && missing > 0 ? '（--strict：以 1 退出）' : ''}`);
if (strict && missing > 0) process.exitCode = 1;

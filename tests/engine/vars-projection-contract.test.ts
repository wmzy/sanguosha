// tests/engine/vars-projection-contract.test.ts
// 静态契约:引擎判据读取的 vars 键必须「对视图可见」。
//
// 目标症状(CLAUDE.md 记为高发 bug 类):引擎 validate / 判据 helper 读了某个 vars 键并据此
// 放行动作,但该键从未投影到 GameView —— 客户端 / 无头枚举器(src/gameview/availableActions.ts)
// 的成对判据读不到 → 引擎放行但客户端发不出动作。技能直接写 `player.vars[…] =` /
// `turn.vars[…] =` 不产生任何视图事件;视图能看到的状态只有四条通道:
//   1. 「回合用量」atom / rules/turn-usage.ts 的 setPlayerVarUsage / setTurnVarUsage /
//      projectTurnUsage → view.players[].turnUsage(经 turn.vars['__view/<seat>/<key>'] 镜像);
//   2. view/projectPlayer.ts 直接投影的 distanceVars(距离三键)与 tags;
//   3. 加/去标记 atom 携带的 distanceVars 增量。
// 既有 tests/engine/turnUsage-projection-meta.test.ts 只约束「回合用量写入点的 key 表达式形态」
// 与「view 消费端无字面量」,不检查「引擎判据读了某键而该键没进视图」。本测试补这个洞。
//
// 三项检查(TS AST 静态扫描 src/engine/** 与 src/gameview/**,不 import 被守护的技能模块):
//   a. 判据读取 JUDGE_KEYS:
//        - rules/**、core/card-response-availability.ts、core/skill-suppression.ts、
//          util/skillRuntime/** 内的全部 vars 读取(这些模块本身就是判据 helper);
//        - 其它层里位于判据回调内的读取:属性回调 validate / extraValidate / activeWhen、
//          registerAction 的第 5 个实参、名字族 can* / is* / has* / used* / uses*,以及它们
//          经具名调用可达的函数(闭包,深度 ≤ 6)。
//      键表达式符号求值:字面量 / 常量定义(含 import 的 vars-keys 注册表)/ 模板与 `+` 拼接 /
//      返回字符串的工厂函数(usedThisTurnKey、slashExtraKey …)/ defineTurnScopedViewKey(a, b)。
//      以函数参数为键的泛型读取(isAwakened(vars, key)、usedThisTurn(state, seat, 技能名))在
//      调用点绑定实参,并归属到调用点所在文件(判据的主人)。求不出具体键的读取列进 UNRESOLVED。
//   b. 每个判据读取须满足其一:
//        (1) view 侧有同模式读取(…turnUsage[KEY] / projectPlayer 的直接投影 /
//            viewDistance 豁免登记表的 key / turnUsage 前缀聚合的 startsWith);
//        (2) 在投影通道中(TURN_SCOPED_VIEW_KEYS 成员,或某处经「回合用量」通道写入同模式键);
//        (3) 在 ENGINE_ONLY_KEYS 白名单里(每条必须带理由;过期条目报错)。
//      三者都不满足 = 违约。真正的客户端盲区(引擎按该键拒绝/取消,客户端却无从得知)登记在
//      KNOWN_GAPS:允许通过但必须显式上报(每条带理由,过期同样报错)——它不是修复,是欠账清单。
//      键参数在调用点绑定不到具体值时得到「具体前缀 + *」的模式(如 手牌上限/bonus:*),按模式
//      参与覆盖;完全求不出的键(整表遍历、atom 携带的动态键)只列进报告,不参与判定。
//   c. 反向检查:skills/** 对判据键的直接写入(`vars[…] =`、复合赋值、++/--、delete)必须
//      由**本文件**投影或被本文件的 view 侧判据读取(同文件调用投影通道 / 同文件读 turnUsage),
//      或属于 projectPlayer 直接投影的键,或在白名单 / 盲区表里 —— 否则「直接写而未投影的判据键」。
//      (投影按文件归属:markOncePerTurn / setPlayerVarUsage 等带参数键的通道调用,归属到
//      调用它的技能文件;工厂内的读写归属到调用工厂的文件。)
//
// 可观测报告:设置 VARS_PROJECTION_REPORT=<路径> 时把判据读取 / view 读取 / 投影通道 / 技能写入 /
// 违约 / 白名单命中 / 未解析项全文写成 JSON(vitest 4 对通过的测试隐藏 console)。
//
// 已知局限(不在本契约覆盖范围):
//   - 经对象传递的回调(targetFilter.filter / cardFilter)无法按名解析,不计入判据;
//   - 整表遍历(Object.keys(vars) 等)与求不出具体键的读取逐个列进报告,不参与判定;
//   - view 侧只扫 src/engine/** 与 src/gameview/**,不含 src/client/**;
//   - TURN_SCOPED_VIEW_KEYS 只是「声明即注册」的清单,src 内没有运行时消费方——成员资格
//     不等于真的投影过,(2) 的另一半(通道写入)才是实证。
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import * as varsKeys from '../../src/engine/rules/vars-keys';

// 模块图依赖声明(不执行任何模块):本测试用 fs + TS AST 静态扫描源码,不 import 被守护的技能文件,
// `vitest --changed` 只按 import 图选测试——没有这两行,只改技能 / 判据 / 投影文件时本契约
// 永远不会被选中。懒加载 glob 把全部引擎与枚举器源文件登记为本测试的依赖。
void import.meta.glob('../../src/engine/**/*.ts');
void import.meta.glob('../../src/gameview/**/*.ts');

const SRC_DIR = path.resolve(fileURLToPath(new URL('.', import.meta.url)), '../../src');

/** 判据 helper 文件(整文件读取都算判据)。路径相对 src/。 */
const ROOT_FILES: ReadonlySet<string> = new Set([
  'engine/core/card-response-availability.ts',
  'engine/core/skill-suppression.ts',
]);
const isRootFile = (rel: string): boolean =>
  ROOT_FILES.has(rel) || rel.startsWith('engine/rules/') || rel.startsWith('engine/util/skillRuntime/');
const isSkillFile = (rel: string): boolean => rel.startsWith('engine/skills/');
const VIEW_PROJECTION_FILE = 'engine/view/projectPlayer.ts';
/** 投影通道的实现模块:其中的 vars 写入就是通道本身,不算「技能直接写」。 */
const CHANNEL_MODULE = 'engine/rules/turn-usage.ts';
/** 判据回调的属性名(engine ActionEntry.validate / 转化技 extraValidate / 前端 activeWhen)。 */
const JUDGE_PROP_NAMES: ReadonlySet<string> = new Set(['validate', 'extraValidate', 'activeWhen']);
const JUDGE_NAME_RE = /^(can|is|has|used|uses)[A-Z]/;
/** 投影通道 helper:第 3 个实参(下标 2)是 key;createYinYangState 的第 1 个实参是 state 键。 */
const CHANNEL_KEY_ARG = new Map<string, number>([
  ['setTurnUsage', 2],
  ['projectTurnUsage', 2],
  ['setPlayerVarUsage', 2],
  ['setTurnVarUsage', 2],
  ['createYinYangState', 0],
]);
const MAX_CLOSURE_DEPTH = 6;
const MAX_BIND_DEPTH = 5;

/** 显式白名单:判据读取 / 直接写入都不进视图,且**不影响任何 action 的合法性 / 激活判定**
 *  (或只会让引擎多拒、不会让引擎放行而客户端发不出)。每条必须带理由;源码中已无该读取的
 *  条目会让下方测试失败。key 为 glob(`*` 通配,如 `*\/usedThisTurn` 匹配任意技能的限一次键)。 */
const ENGINE_ONLY_KEYS: ReadonlyArray<{ key: string; reason: string }> = [
  {
    key: '手牌上限/bonus:*',
    reason:
      '弃牌阶段手牌上限加成：仅被 handLimit() 算出超出张数，超出数随「请求回应 __弃牌」prompt 的 title 与 cardFilter min/max 下发；不参与出牌动作的 validate / activeWhen。',
  },
  {
    key: '魂姿/awakened',
    reason:
      '孙策觉醒标记：仅制霸 execute 读取以决定是否询问接受拼点，只在结算内部使用，不进入任何 action 的 validate / activeWhen。',
  },
  {
    key: '凿险/awakened',
    reason:
      '觉醒标记：仅凿险 hook 入口防重入早退，属于结算内部状态；整局一次的觉醒启动由锁定技自行触发，不依赖客户端主动提交动作。',
  },
  {
    key: '勤学/awakened',
    reason:
      '觉醒标记：仅勤学 hook 入口防重入早退，属于结算内部状态；不进入任何 action 的 validate / activeWhen。',
  },
  {
    key: '志继/awakened',
    reason:
      '觉醒标记：仅志继 hook 入口防重入早退（准备/结束两阶段），属于结算内部状态；不进入任何 action 的 validate / activeWhen。',
  },
  {
    key: '界潜心/awakened',
    reason:
      '觉醒标记：仅界潜心 hook 入口防重入早退，属于结算内部状态；不进入任何 action 的 validate / activeWhen。',
  },
  {
    key: '破势/awakened',
    reason:
      '觉醒标记：仅破势 hook 入口防重入早退，属于结算内部状态；不进入任何 action 的 validate / activeWhen。',
  },
  {
    key: '鸿举/awakened',
    reason:
      '觉醒标记：仅鸿举 hook 入口防重入早退，属于结算内部状态；不进入任何 action 的 validate / activeWhen。',
  },
  {
    key: '化身/牌池',
    reason:
      '化身牌池：选化身牌/选技能的候选由引擎按牌池生成并经 chooseOption prompt options 下发；respond validate 只兜底校验提交的 option 属于已下发选项，无主动 action 激活依赖。',
  },
  {
    key: '兵略/已飞军目标',
    reason:
      '锁定技兵略的已飞军目标列表：只在飞军 execute 内记录首次目标并触发摸两张牌，属于结算内部状态；不进入任何 action 的 validate / activeWhen。',
  },
  {
    key: '秘计/pendingFrom贞烈/*',
    reason:
      '界贞烈挂起秘计的强制发动开关：只在界秘计「阶段开始(回合结束)」after-hook 内部读取，属于结算内部触发状态；不进入任何 action 的 validate / activeWhen。',
  },
  {
    key: '奇制/count',
    reason:
      '奇制本回合发动次数 X：仅进趋计算弃至 X 张的 excess；X 随进趋确认 prompt 文案与强制弃牌 prompt 的 count/title 下发，客户端按 prompt 的 min/max 选牌，validate 只是同数校验。',
  },
  {
    key: '杀/quotaUsed',
    reason:
      'getSlashQuotaUsed 省略 player 时的兜底键：全仓库无写入方，恒 undefined(0)；按座次的 杀/quotaUsed/<seat> 已通过回合用量通道投影到 view.turnUsage。',
  },
  {
    key: '杀/extraUsed',
    reason:
      'getSlashExtraUsed 省略 player 时的兜底键：全仓库无写入方，恒 undefined(0)；按座次的 杀/extraUsed/<seat> 已通过回合用量通道投影到 view.turnUsage。',
  },
  {
    key: '当先/active',
    reason:
      '额外出牌阶段状态：与投影键 当先/extraPhase(DANGXIAN_EXTRA_PHASE_VIEW_KEY) 同步读写并 projectTurnUsage；客户端 end action 的 activeWhen 读投影键，validate 读 state 键只是引擎侧同源镜像。',
  },
  {
    key: '智迟/active',
    reason:
      '智迟激活标记：只被 registerCardInvalidation 谓词在费用/结算管线读取（本回合杀与普通锦囊对拥有者无效），不进入 validate / activeWhen，引擎不拒绝动作提交，客户端枚举与引擎无分歧。',
  },
  {
    key: '父魂/granted',
    reason:
      "界父魂获得武圣/咆哮的标记：写入时同步 projectSlashUnlimited('父魂') 投影为 杀/unlimited/父魂，客户端 activeWhen 读该投影键；validate/提供者读 state 键是引擎侧权威判据。",
  },
  {
    key: '界精策/usedSuits:*',
    reason:
      '界精策本回合已用花色集合：只用于同步 手牌上限/bonus:<seat>（弃牌张数经 prompt 下发）与内部处理；函数名 usedSuits 命中判据命名扫描规则才会出现在判据键清单，实际只在 hook/helper 读取。',
  },
  {
    key: '界精策/usedTypes:*',
    reason:
      '界精策本回合已用牌类型集合：只决定出牌阶段结束确认 prompt 标题中的 X（是否摸 X 张）与 execute 摸牌数，客户端只需确认布尔，不读取 X 判定动作合法性。',
  },
  {
    key: '界窃听/usedCardOnOther',
    reason:
      '界窃听本回合是否对他人用过牌的跟踪标记：只在回合结束 before-hook 读取以决定触发与可选牌项数，选项随 confirm prompt 文案/描述下发；不进入任何 action 的 validate / activeWhen。',
  },
];

/** 真实客户端盲区登记表：引擎判据读取但未投影到 GameView，客户端无法同步禁用/提示
 *  (客户端枚举器会产出引擎必拒或无效的动作)。它们允许测试通过，但必须显式上报；每条同样
 *  带理由且不得过期。修复(投影到 view 或移动判据)属于后续工作。 */
const KNOWN_GAPS: ReadonlyArray<{ key: string; reason: string }> = [
  {
    key: '往烈/禁出牌',
    reason:
      '往烈发动「不可响应」后本阶段禁出牌；isCardBanned 在 validateUseCard / 借刀杀人 validate 拒绝后续出牌，但 view 只投影了首张无距离键，未投影禁出牌状态 → 客户端仍显示可用牌、提交被拒。',
  },
  {
    key: '决堰/废除:*',
    reason:
      '决堰废除装备栏的永久标记未投影；onMount chooseOption 恒列出武器/防具/坐骑/宝物 4 个选项，validate canAbolishGroup 拒绝「该装备栏已全部废除」→ 客户端/无头枚举仍会提交已全废的栏位。',
  },
  {
    key: '仁德/givenTargets',
    reason:
      '界仁德本回合已给过牌的目标列表未投影；distribute prompt 不携带「仅一名目标 + 每名角色每回合限一次」约束，extraValidate 拒绝重复目标或多目标 → 客户端可在 distribute 面板选出必拒组合。',
  },
  {
    key: '拒战/禁对',
    reason:
      '拒战禁制对列表未投影；引擎在 成为目标 before-hook cancel 被禁目标的结算，客户端/无头枚举仍可选被禁目标并出牌（牌结算被跳过），目标过滤与引擎判定不一致。',
  },
  {
    key: '乱武/used',
    reason:
      '限定技已使用标记存于 player.vars 未投影（view.turnUsage 每回合清空，无法承载整局一次标记）；乱武 onMount 的 activeWhen 恒为 defaultPlayActive，已用后按钮仍在，validate 拒绝「乱武已使用过」。',
  },
  {
    key: '奇谋/used',
    reason:
      '限定技已使用标记存于 player.vars 未投影；奇谋 onMount 的 activeWhen 恒为 defaultPlayActive，已用后按钮仍在，validate 拒绝「奇谋已使用过(限定技)」。',
  },
  {
    key: '界焚城/used',
    reason:
      '限定技已使用标记存于 player.vars 未投影；界焚城 onMount 的 activeWhen 恒为 defaultPlayActive，已用后按钮仍在，validate 拒绝「焚城已使用过(限定技)」。',
  },
  {
    key: '界献州/used',
    reason:
      '限定技已使用标记存于 player.vars 未投影；界献州 onMount 只检查装备区非空，注释明确「已使用由后端 validate 兜底」→ 已用后按钮仍在，validate 拒绝。',
  },
  {
    key: '界解烦/used',
    reason:
      '限定技已使用标记存于 player.vars 未投影；界解烦 onMount 的 activeWhen 恒为 defaultPlayActive，注释明确「已使用由后端 validate 兜底拦截」→ 已用后按钮仍在，validate 拒绝。',
  },
  {
    key: '雄乱/used',
    reason:
      '限定技已使用标记存于 player.vars 未投影；雄乱 onMount 的 activeWhen 恒为 defaultPlayActive，已用后按钮仍在，validate 拒绝「雄乱已使用过(限定技)」。',
  },
  {
    key: '醇醪/醇',
    reason:
      '界醇醪「醇」牌数量(player.vars)未投影；求桃 respond 按钮由 declareAlternativeResponse / makeConfirmMount(respondFor 桃/求桃) 随 pending 显示，validate 检查醇数 ≥ X 拒绝「醇数不足」→ 醇不够时按钮仍可提交被拒。',
  },
  {
    key: '醇醪/usedThisRound',
    reason:
      '界醇醪本轮以此法用酒次数未投影，X=usedThisRound+1 同时参与 respond validate 与 execute；客户端看不到 X 与是否有足够醇，无法判断本次救援能否发动。',
  },
  {
    key: '醇醪/lastRound',
    reason:
      '界醇醪轮次重置标记未投影，与 usedThisRound 共同决定 X；客户端看不到 X 与是否有足够醇，无法判断本次救援能否发动。',
  },
];

// ─── 通用 AST 工具 ─────────────────────────────────────────

type FnNode =
  | ts.ArrowFunction
  | ts.FunctionExpression
  | ts.FunctionDeclaration
  | ts.MethodDeclaration
  | ts.GetAccessorDeclaration
  | ts.SetAccessorDeclaration;

function isFn(node: ts.Node): node is FnNode {
  return (
    ts.isArrowFunction(node) ||
    ts.isFunctionExpression(node) ||
    ts.isFunctionDeclaration(node) ||
    ts.isMethodDeclaration(node) ||
    ts.isGetAccessorDeclaration(node) ||
    ts.isSetAccessorDeclaration(node)
  );
}

function isStatementHolder(node: ts.Node): node is ts.Block | ts.SourceFile | ts.CaseClause | ts.ModuleBlock {
  return ts.isBlock(node) || ts.isSourceFile(node) || ts.isCaseClause(node) || ts.isModuleBlock(node);
}

function unwrap(node: ts.Node): ts.Node {
  let cur = node;
  for (;;) {
    if (
      ts.isParenthesizedExpression(cur) ||
      ts.isAsExpression(cur) ||
      ts.isNonNullExpression(cur) ||
      ts.isTypeAssertionExpression(cur) ||
      ts.isSatisfiesExpression(cur)
    ) {
      cur = cur.expression;
    } else if (ts.isVariableDeclaration(cur) && cur.initializer) {
      cur = cur.initializer;
    } else {
      return cur;
    }
  }
}

function climb(from: ts.Node, visit: (cur: ts.Node) => boolean | void): void {
  for (let cur: ts.Node | undefined = from.parent; cur; cur = cur.parent) {
    if (visit(cur)) return;
  }
}

function fnChain(node: ts.Node): FnNode[] {
  const out: FnNode[] = [];
  climb(node, (cur) => {
    if (isFn(cur)) out.push(cur);
  });
  return out;
}

const nearestFn = (node: ts.Node): FnNode | undefined => fnChain(node)[0];

function isAssignOperator(kind: ts.SyntaxKind): boolean {
  return kind >= ts.SyntaxKind.FirstAssignment && kind <= ts.SyntaxKind.LastAssignment;
}

function propertyOf(obj: ts.ObjectLiteralExpression, name: string): ts.Expression | undefined {
  for (const p of obj.properties) {
    if (ts.isPropertyAssignment(p) && ts.isIdentifier(p.name) && p.name.text === name) return p.initializer;
    if (ts.isShorthandPropertyAssignment(p) && p.name.text === name) return p.name;
  }
  return undefined;
}

function collectTsFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) collectTsFiles(p, out);
    else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.d.ts')) out.push(p);
  }
  return out;
}

// ─── 符号求值的值域 ─────────────────────────────────────────

type Ev =
  /** 已求值的键(glob,`*` 为通配)。 */
  | { kind: 'str'; value: string }
  /** 动态字符串(循环变量 / 解构变量等),只能收敛为 `*`。 */
  | { kind: 'unknown' }
  /** 某函数的参数(可带成员路径 opts.skillId 与字面量前后缀),在调用点绑定。 */
  | { kind: 'param'; fn: FnNode; name: string; path: string[]; pre: string; post: string }
  /** 多分支取值(三元 / ?? / 多个 return):每个分支都必须被覆盖。 */
  | { kind: 'union'; items: Ev[] };

const UNKNOWN: Ev = { kind: 'unknown' };
const str = (value: string): Ev => ({ kind: 'str', value });

interface Ctx {
  file: FileInfo;
  fn?: FnNode;
  /** 函数体求值时的参数绑定(参数名 → 实参的 Ev)。 */
  bindings?: Map<string, Ev>;
}

interface FileInfo {
  file: string;
  rel: string;
  sf: ts.SourceFile;
  imports: Map<string, { module: string | null; imported: string | null }>;
  exports: Map<string, ts.Node>;
}

const ALL_FILES = [...collectTsFiles(path.join(SRC_DIR, 'engine')), ...collectTsFiles(path.join(SRC_DIR, 'gameview'))];
const ALL_FILE_SET = new Set(ALL_FILES);
const FILE_INFO = new Map<string, FileInfo>();
const BY_ABS = new Map<string, FileInfo>();
const SF_TO_FILE = new Map<ts.SourceFile, FileInfo>();

function resolveModule(fromFile: string, spec: string): string | null {
  if (!spec.startsWith('.')) return null;
  const base = path.resolve(path.dirname(fromFile), spec);
  for (const cand of [base, `${base}.ts`, path.join(base, 'index.ts')]) {
    if (ALL_FILE_SET.has(cand)) return cand;
  }
  return null;
}

function isExported(node: ts.Node): boolean {
  return ts.canHaveModifiers(node) && !!ts.getModifiers(node)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
}

function fnDefInStatement(st: ts.Node, name: string): FnNode | undefined {
  if (ts.isFunctionDeclaration(st) && st.name?.text === name) return st;
  if (ts.isVariableStatement(st)) {
    for (const d of st.declarationList.declarations) {
      if (ts.isIdentifier(d.name) && d.name.text === name) {
        const init = d.initializer ? unwrap(d.initializer) : undefined;
        if (init && isFn(init)) return init;
      }
    }
  }
  return undefined;
}

function buildFileInfo(file: string): FileInfo {
  const sf = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
  const info: FileInfo = {
    file,
    rel: path.relative(SRC_DIR, file).split(path.sep).join('/'),
    sf,
    imports: new Map(),
    exports: new Map(),
  };
  const localDecl = (name: string): ts.Node | undefined => {
    for (const st of sf.statements) {
      if (ts.isFunctionDeclaration(st) && st.name?.text === name) return st;
      if (ts.isVariableStatement(st)) {
        for (const d of st.declarationList.declarations) {
          if (ts.isIdentifier(d.name) && d.name.text === name) return d.initializer ?? d;
        }
      }
    }
    return undefined;
  };
  for (const st of sf.statements) {
    if (ts.isImportDeclaration(st) && ts.isStringLiteralLike(st.moduleSpecifier)) {
      const spec = st.moduleSpecifier.text;
      const bindings = st.importClause?.namedBindings;
      if (bindings && ts.isNamedImports(bindings)) {
        for (const sp of bindings.elements) {
          info.imports.set(sp.name.text, {
            module: resolveModule(file, spec),
            imported: (sp.propertyName ?? sp.name).text,
          });
        }
      } else if (bindings && ts.isNamespaceImport(bindings)) {
        info.imports.set(bindings.name.text, { module: resolveModule(file, spec), imported: null });
      }
      continue;
    }
    if (ts.isFunctionDeclaration(st) && st.name && isExported(st)) {
      info.exports.set(st.name.text, st);
      continue;
    }
    if (ts.isVariableStatement(st) && isExported(st)) {
      for (const d of st.declarationList.declarations) {
        if (ts.isIdentifier(d.name)) info.exports.set(d.name.text, d.initializer ?? d);
      }
      continue;
    }
    if (ts.isExportDeclaration(st) && st.exportClause && ts.isNamedExports(st.exportClause) && !st.moduleSpecifier) {
      for (const sp of st.exportClause.elements) {
        const node = localDecl((sp.propertyName ?? sp.name).text);
        if (node) info.exports.set(sp.name.text, node);
      }
    }
  }
  return info;
}

for (const file of ALL_FILES) {
  const info = buildFileInfo(file);
  FILE_INFO.set(file, info);
  BY_ABS.set(file, info);
  SF_TO_FILE.set(info.sf, info);
}

/** 顶层函数(声明或 const 箭头)按名索引:跨文件按名调用的兜底解析(要求全局唯一)。 */
const GLOBAL_FNS = new Map<string, FnNode[]>();
for (const info of FILE_INFO.values()) {
  for (const st of info.sf.statements) {
    if (ts.isFunctionDeclaration(st) && st.name) {
      GLOBAL_FNS.set(st.name.text, [...(GLOBAL_FNS.get(st.name.text) ?? []), st]);
    } else if (ts.isVariableStatement(st)) {
      for (const d of st.declarationList.declarations) {
        const init = d.initializer ? unwrap(d.initializer) : undefined;
        if (ts.isIdentifier(d.name) && init && isFn(init)) {
          GLOBAL_FNS.set(d.name.text, [...(GLOBAL_FNS.get(d.name.text) ?? []), init]);
        }
      }
    }
  }
}

// ─── 词法声明 / 参数查找 ───────────────────────────────────

function declWithName(pattern: ts.BindingName, name: string): ts.VariableDeclaration | ts.BindingElement | undefined {
  if (ts.isIdentifier(pattern)) {
    const parent = pattern.parent;
    return pattern.text === name && (ts.isVariableDeclaration(parent) || ts.isBindingElement(parent))
      ? parent
      : undefined;
  }
  for (const el of pattern.elements) {
    if (!ts.isBindingElement(el)) continue;
    const propName = el.propertyName && ts.isIdentifier(el.propertyName) ? el.propertyName.text : undefined;
    if (propName ? propName === name : ts.isIdentifier(el.name) && el.name.text === name) return el;
    const nested = declWithName(el.name, name);
    if (nested) return nested;
  }
  return undefined;
}

type LocalFound =
  | { kind: 'param'; fn: FnNode }
  | { kind: 'decl'; node: ts.VariableDeclaration | ts.BindingElement };

/** 由内向外逐作用域查找:命中同名的 const / let / var / 循环变量即止(遮蔽外层),
 *  穿过函数边界时命中同名参数即返回(闭包捕获)。 */
function lookupLocal(name: string, from: ts.Node): LocalFound | undefined {
  for (let cur: ts.Node | undefined = from.parent; cur; cur = cur.parent) {
    if (ts.isForOfStatement(cur) || ts.isForInStatement(cur) || ts.isForStatement(cur)) {
      const init = cur.initializer;
      if (init && ts.isVariableDeclarationList(init)) {
        for (const d of init.declarations) {
          const hit = declWithName(d.name, name);
          if (hit) return { kind: 'decl', node: hit };
        }
      }
    }
    if (isStatementHolder(cur)) {
      for (const st of cur.statements) {
        if (!ts.isVariableStatement(st)) continue;
        for (const d of st.declarationList.declarations) {
          const hit = declWithName(d.name, name);
          if (hit) return { kind: 'decl', node: hit };
        }
      }
    }
    if (isFn(cur) && paramNames(cur).has(name)) return { kind: 'param', fn: cur };
  }
  return undefined;
}

function paramNames(fn: FnNode): Set<string> {
  const out = new Set<string>();
  const walk = (n: ts.Node): void => {
    if (ts.isIdentifier(n)) out.add(n.text);
    else ts.forEachChild(n, walk);
  };
  for (const p of fn.parameters) {
    if (ts.isIdentifier(p.name)) out.add(p.name.text);
    else walk(p.name);
  }
  return out;
}

function paramIndex(fn: FnNode, name: string): number {
  return fn.parameters.findIndex((p) => ts.isIdentifier(p.name) && p.name.text === name);
}

// ─── 键表达式符号求值 ───────────────────────────────────────

const EVAL_STACK = new Set<ts.Node>();

const starOf = (ev: Ev): string | null =>
  ev.kind === 'str' ? ev.value : ev.kind === 'unknown' ? '*' : null;

function unionOf(items: Ev[]): Ev {
  const flat: Ev[] = [];
  for (const it of items) {
    if (it.kind === 'union') flat.push(...it.items);
    else if (!flat.some((f) => sameEv(f, it))) flat.push(it);
  }
  return flat.length === 1 ? flat[0] : { kind: 'union', items: flat };
}

function concat2(a: Ev, b: Ev): Ev | null {
  if (a.kind === 'union' || b.kind === 'union') {
    const as = a.kind === 'union' ? a.items : [a];
    const bs = b.kind === 'union' ? b.items : [b];
    const out: Ev[] = [];
    for (const x of as) {
      for (const y of bs) {
        const r = concat2(x, y);
        if (r === null) return null;
        out.push(r);
      }
    }
    return unionOf(out);
  }
  if (a.kind === 'str' && b.kind === 'str') return str(a.value + b.value);
  if (a.kind === 'param' && b.kind !== 'param') return { ...a, post: a.post + (starOf(b) ?? '') };
  if (b.kind === 'param' && a.kind !== 'param') return { ...b, pre: (starOf(a) ?? '') + b.pre };
  if (a.kind === 'unknown' || b.kind === 'unknown') return UNKNOWN;
  return null;
}

/** 拼接片段:exprs[i] 的求值结果后紧跟 literals[i](缺省 = 无字面量)。 */
function concatParts(exprs: ts.Node[], literals: Array<string | undefined>, ctx: Ctx): Ev | null {
  let out: Ev = str('');
  for (let i = 0; i < exprs.length; i++) {
    const piece = evalNode(exprs[i], ctx);
    if (piece === null) return null;
    const next = concat2(out, piece);
    if (next === null) return null;
    out = next;
    const lit = literals[i];
    if (lit !== undefined) {
      const withLit = concat2(out, str(lit));
      if (withLit === null) return null;
      out = withLit;
    }
  }
  return out;
}

/** 沿局部常量 / 导入常量追溯到一个对象字面量(OPTIONS / const opts = {...})。 */
function objectLiteralOf(
  expr: ts.Expression | undefined,
  file: FileInfo,
): { obj: ts.ObjectLiteralExpression; file: FileInfo } | null {
  let cur: ts.Node | undefined = expr;
  let curFile = file;
  for (let i = 0; i < 8 && cur; i++) {
    const inner = unwrap(cur);
    if (ts.isObjectLiteralExpression(inner)) return { obj: inner, file: curFile };
    if (!ts.isIdentifier(inner)) return null;
    const found = lookupLocal(inner.text, inner);
    if (found?.kind === 'decl' && ts.isVariableDeclaration(found.node) && found.node.initializer) {
      cur = found.node.initializer;
      continue;
    }
    const imp = curFile.imports.get(inner.text);
    const target = imp?.module && imp.imported ? BY_ABS.get(imp.module) : undefined;
    const decl = target && imp?.imported ? target.exports.get(imp.imported) : undefined;
    if (decl && target) {
      cur = decl;
      curFile = target;
      continue;
    }
    return null;
  }
  return null;
}

function evalDecl(decl: ts.Node, file: FileInfo): Ev | null {
  if (ts.isVariableDeclaration(decl)) {
    if (EVAL_STACK.has(decl)) return null;
    EVAL_STACK.add(decl);
    try {
      return evalNode(decl.initializer, { file, fn: nearestFn(decl) });
    } finally {
      EVAL_STACK.delete(decl);
    }
  }
  if (ts.isBindingElement(decl)) {
    // const { prefix } = opts → 参数 opts 的 prefix 成员路径,在调用点绑定实参。
    const propName = decl.propertyName
      ? ts.isIdentifier(decl.propertyName) || ts.isStringLiteralLike(decl.propertyName)
        ? decl.propertyName.text
        : undefined
      : ts.isIdentifier(decl.name)
        ? decl.name.text
        : undefined;
    if (!propName) return UNKNOWN;
    const pattern = decl.parent;
    if (ts.isObjectBindingPattern(pattern)) {
      const holder = pattern.parent;
      if (ts.isVariableDeclaration(holder) && holder.initializer) {
        if (EVAL_STACK.has(decl)) return null;
        EVAL_STACK.add(decl);
        try {
          const base = evalNode(holder.initializer, { file, fn: nearestFn(holder) });
          if (base?.kind === 'param' && base.pre === '' && base.post === '') {
            return { ...base, path: [...base.path, propName] };
          }
          const lit = objectLiteralOf(holder.initializer, file);
          const prop = lit ? propertyOf(lit.obj, propName) : undefined;
          return prop ? evalNode(prop, { file: lit!.file, fn: nearestFn(prop) }) : UNKNOWN;
        } finally {
          EVAL_STACK.delete(decl);
        }
      }
    }
    return UNKNOWN;
  }
  if (isFn(decl) || ts.isClassDeclaration(decl)) return null;
  // export 表里存的是 initializer 表达式节点
  if (EVAL_STACK.has(decl)) return null;
  EVAL_STACK.add(decl);
  try {
    return evalNode(decl, { file, fn: nearestFn(decl) });
  } finally {
    EVAL_STACK.delete(decl);
  }
}

function evalIdentifier(ident: ts.Identifier, ctx: Ctx): Ev | null {
  const name = ident.text;
  const bound = ctx.bindings?.get(name);
  if (bound) return bound;
  const found = lookupLocal(name, ident);
  if (found?.kind === 'param') return { kind: 'param', fn: found.fn, name, path: [], pre: '', post: '' };
  if (found?.kind === 'decl') {
    if (ts.isVariableDeclaration(found.node)) {
      const list = found.node.parent;
      // for (const slot of EQUIP_SLOTS) → 循环变量 = 被迭代集合的元素候选并集
      if (
        ts.isVariableDeclarationList(list) &&
        list.parent &&
        ts.isForOfStatement(list.parent) &&
        list.parent.expression
      ) {
        const iter = evalNode(list.parent.expression, {
          file: ctx.file,
          fn: nearestFn(list.parent),
        });
        if (iter) return iter;
      }
    }
    return evalDecl(found.node, ctx.file);
  }
  const imp = ctx.file.imports.get(name);
  if (!imp?.module || !imp.imported) return null;
  const target = BY_ABS.get(imp.module);
  const decl = target?.exports.get(imp.imported);
  return target && decl ? evalDecl(decl, target) : null;
}

function evalProperty(pa: ts.PropertyAccessExpression, ctx: Ctx): Ev | null {
  const obj = unwrap(pa.expression);
  const propName = pa.name.text;
  // defineTurnScopedViewKey(a, b).viewKey / .stateKey(两者恒同值)
  if (ts.isCallExpression(obj) && (propName === 'viewKey' || propName === 'stateKey')) {
    const val = evalCall(obj, ctx);
    return val?.kind === 'str' ? val : null;
  }
  if (ts.isIdentifier(obj)) {
    // 命名空间导入:varsKeys.FOO_KEY
    const imp = ctx.file.imports.get(obj.text);
    if (imp?.module && imp.imported === null) {
      const target = BY_ABS.get(imp.module);
      const decl = target?.exports.get(propName);
      return target && decl ? evalDecl(decl, target) : null;
    }
    // 局部常量对象:K.FOO
    const found = lookupLocal(obj.text, pa);
    if (found?.kind === 'decl' && ts.isVariableDeclaration(found.node) && found.node.initializer) {
      const init = unwrap(found.node.initializer);
      if (ts.isObjectLiteralExpression(init)) {
        const prop = propertyOf(init, propName);
        return prop ? evalNode(prop, { file: ctx.file, fn: nearestFn(found.node) }) : null;
      }
    }
  }
  // 直接技能模块的 onInit(skill) 里 skill.id 恒等于技能 id(= 模块文件名,loader 按此约定加载)。
  if (propName === 'id' && ts.isIdentifier(obj) && obj.text === 'skill') {
    const found = lookupLocal(obj.text, pa);
    if (found?.kind === 'param' && ts.isFunctionDeclaration(found.fn) && found.fn.name?.text === 'onInit') {
      const stem = path.basename(ctx.file.rel, '.ts');
      if (
        ctx.file.rel.startsWith('engine/skills/') &&
        !ctx.file.rel.startsWith('engine/skills/cards/') &&
        !stem.startsWith('_')
      ) {
        return str(stem);
      }
    }
  }
  const base = evalNode(obj, ctx);
  if (base?.kind === 'param') {
    return base.pre === '' && base.post === '' ? { ...base, path: [...base.path, propName] } : null;
  }
  return null;
}

function asFnDef(node: ts.Node | undefined): FnNode | undefined {
  if (!node) return undefined;
  const inner = unwrap(node);
  return isFn(inner) ? inner : undefined;
}

function calleeName(call: ts.CallExpression): string | undefined {
  const callee = unwrap(call.expression);
  if (ts.isIdentifier(callee)) return callee.text;
  if (ts.isPropertyAccessExpression(callee)) return callee.name.text;
  if (ts.isElementAccessExpression(callee) && ts.isStringLiteralLike(callee.argumentExpression)) {
    return callee.argumentExpression.text;
  }
  return undefined;
}

/** 把调用解析到函数定义(同文件词法可见 → import → 全局唯一顶层函数;对象方法调用不解析)。 */
function resolveCallee(call: ts.CallExpression): FnNode | undefined {
  const callee = unwrap(call.expression);
  const name = calleeName(call);
  if (!name) return undefined;
  const file = SF_TO_FILE.get(call.getSourceFile())!;
  if (ts.isPropertyAccessExpression(callee) || ts.isElementAccessExpression(callee)) {
    const owner = unwrap(callee.expression);
    if (!ts.isIdentifier(owner)) return undefined;
    const imp = file.imports.get(owner.text);
    if (!(imp?.module && imp.imported === null)) return undefined;
    return asFnDef(BY_ABS.get(imp.module)?.exports.get(name));
  }
  const imp = file.imports.get(name);
  if (imp) {
    if (!imp.module || !imp.imported) return undefined;
    return asFnDef(BY_ABS.get(imp.module)?.exports.get(imp.imported));
  }
  let found: FnNode | undefined;
  climb(call, (cur) => {
    if (!isStatementHolder(cur)) return;
    for (const st of cur.statements) {
      const def = fnDefInStatement(st, name);
      if (def) {
        found = def;
        return true;
      }
    }
    return;
  });
  if (found) return found;
  const globals = GLOBAL_FNS.get(name);
  return globals?.length === 1 ? globals[0] : undefined;
}

/** 标识符引用解析到函数定义(属性回调 validate: validateFoo / registerAction 第 5 参传名)。 */
function resolveIdentToFn(ident: ts.Identifier, file: FileInfo): FnNode | undefined {
  const found = lookupLocal(ident.text, ident);
  if (found?.kind === 'decl') {
    if (ts.isVariableDeclaration(found.node)) return asFnDef(found.node);
    return undefined;
  }
  const imp = file.imports.get(ident.text);
  if (imp) {
    if (!imp.module || !imp.imported) return undefined;
    return asFnDef(BY_ABS.get(imp.module)?.exports.get(imp.imported));
  }
  const globals = GLOBAL_FNS.get(ident.text);
  return globals?.length === 1 ? globals[0] : undefined;
}

function collectReturnExprs(body: ts.Node, out: ts.Expression[]): void {
  ts.forEachChild(body, (child) => {
    if (isFn(child)) return;
    if (ts.isReturnStatement(child) && child.expression) out.push(child.expression);
    collectReturnExprs(child, out);
  });
}

function sameEv(a: Ev, b: Ev): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === 'str') return a.value === (b as typeof a).value;
  if (a.kind === 'unknown') return true;
  if (a.kind === 'union') {
    if (b.kind !== 'union' || a.items.length !== b.items.length) return false;
    return a.items.every((it, i) => sameEv(it, b.items[i]));
  }
  if (b.kind !== 'param') return false;
  return (
    a.fn === b.fn &&
    a.name === b.name &&
    a.pre === b.pre &&
    a.post === b.post &&
    a.path.join('.') === b.path.join('.')
  );
}

function evalFunctionBody(def: FnNode, call: ts.CallExpression, ctx: Ctx): Ev | null {
  const file = SF_TO_FILE.get(def.getSourceFile())!;
  if (!def.body || EVAL_STACK.has(def)) return null;
  EVAL_STACK.add(def);
  try {
    const bindings = new Map<string, Ev>();
    def.parameters.forEach((p, i) => {
      if (!ts.isIdentifier(p.name)) return;
      const arg = call.arguments[i];
      bindings.set(p.name.text, arg ? (evalNode(arg, ctx) ?? UNKNOWN) : UNKNOWN);
    });
    const exprs: ts.Expression[] = [];
    if (ts.isBlock(def.body)) collectReturnExprs(def.body, exprs);
    else exprs.push(def.body);
    const results: Ev[] = [];
    for (const e of exprs) {
      const v = evalNode(e, { file, fn: def, bindings });
      if (v === null) return null;
      if (!results.some((r) => sameEv(r, v))) results.push(v);
    }
    return results.length === 1 ? results[0] : unionOf(results);
  } finally {
    EVAL_STACK.delete(def);
  }
}

function evalNode(node: ts.Node | undefined, ctx: Ctx): Ev | null {
  if (!node) return null;
  const inner = unwrap(node);
  if (ts.isStringLiteral(inner) || ts.isNoSubstitutionTemplateLiteral(inner)) return str(inner.text);
  if (ts.isTemplateExpression(inner)) {
    let out: Ev | null = str(inner.head.text);
    for (const span of inner.templateSpans) {
      if (out === null) return null;
      const piece = evalNode(span.expression, ctx);
      if (piece === null) return null;
      const joined = concat2(out, piece);
      if (joined === null) return null;
      out = concat2(joined, str(span.literal.text));
    }
    return out;
  }
  if (ts.isBinaryExpression(inner) && inner.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    return concatParts([inner.left, inner.right], [undefined], ctx);
  }
  if (
    ts.isBinaryExpression(inner) &&
    (inner.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken ||
      inner.operatorToken.kind === ts.SyntaxKind.BarBarToken)
  ) {
    const l = evalNode(inner.left, ctx);
    const r = evalNode(inner.right, ctx);
    if (l !== null && r !== null) return unionOf([l, r]);
    if (l?.kind === 'str' && r === null) return l;
    return null;
  }
  if (ts.isIdentifier(inner)) return evalIdentifier(inner, ctx);
  if (ts.isShorthandPropertyAssignment(inner)) return evalIdentifier(inner.name, ctx);
  if (ts.isPropertyAccessExpression(inner)) return evalProperty(inner, ctx);
  if (ts.isArrayLiteralExpression(inner)) {
    // 数组字面量:元素候选并集(供 for-of 循环变量 / 下标查询展开)
    const vals: Ev[] = [];
    for (const el of inner.elements) {
      const v = evalNode(el, ctx);
      if (v === null) return null;
      vals.push(v);
    }
    return vals.length ? unionOf(vals) : null;
  }
  if (ts.isElementAccessExpression(inner)) {
    // obj[keyVar] 且 obj(或标识符追溯到的常量)是对象字面量:枚举全部属性值(保守并集)
    let obj = unwrap(inner.expression);
    let objCtx = ctx;
    if (!ts.isObjectLiteralExpression(obj)) {
      const lit = objectLiteralOf(obj as ts.Expression, ctx.file);
      if (lit) {
        obj = lit.obj;
        objCtx = { ...ctx, file: lit.file };
      }
    }
    if (ts.isObjectLiteralExpression(obj)) {
      const arg = inner.argumentExpression ? unwrap(inner.argumentExpression) : undefined;
      if (arg && ts.isStringLiteralLike(arg)) {
        const prop = propertyOf(obj, arg.text);
        return prop ? evalNode(prop, objCtx) : null;
      }
      const vals: Ev[] = [];
      for (const p of obj.properties) {
        if (ts.isPropertyAssignment(p)) {
          const v = evalNode(p.initializer, { ...objCtx, fn: nearestFn(p) });
          if (v === null) return null;
          vals.push(v);
        }
      }
      return vals.length ? unionOf(vals) : null;
    }
    return null;
  }
  if (ts.isCallExpression(inner)) return evalCall(inner, ctx);
  if (ts.isConditionalExpression(inner)) {
    const a = evalNode(inner.whenTrue, ctx);
    const b = evalNode(inner.whenFalse, ctx);
    return a !== null && b !== null ? unionOf([a, b]) : null;
  }
  return null;
}

function evalCall(call: ts.CallExpression, ctx: Ctx): Ev | null {
  const callee = unwrap(call.expression);
  // defineTurnScopedViewKey(a, b).viewKey / .stateKey —— 两者恒同值。
  if (ts.isIdentifier(callee) && callee.text === 'defineTurnScopedViewKey' && ts.isPropertyAccessExpression(call.parent)) {
    const a = evalNode(call.arguments[0], ctx);
    const b = evalNode(call.arguments[1], ctx);
    return a?.kind === 'str' && b?.kind === 'str' ? str(`${a.value}/${b.value}`) : null;
  }
  if (ts.isIdentifier(callee) && callee.text === 'String') return evalNode(call.arguments[0], ctx);
  const def = resolveCallee(call);
  return def ? evalFunctionBody(def, call, ctx) : null;
}

// ─── 一次遍历:调用点 / vars 访问 / 通道 / view 读取 ────────────

interface CallRecord {
  call: ts.CallExpression;
  file: FileInfo;
  chain: FnNode[];
  def?: FnNode;
}
const CALLS: CallRecord[] = [];
const CALLS_BY_FN = new Map<FnNode, CallRecord[]>();
const FN_SEEDS = new Set<FnNode>();

interface RawAccess {
  kind: 'read' | 'write';
  node: ts.Expression;
  key: ts.Expression;
  file: FileInfo;
}
const VARS_ACCESSES: RawAccess[] = [];
const ITERATIONS: Array<{ site: string; text: string }> = [];
const TURNUAGE_READS: RawAccess[] = [];
const VIEW_DISTANCE_EXEMPTION_KEYS: Array<{ key: ts.Expression; file: FileInfo }> = [];
const VIEW_PREFIX_READS: Array<{ pattern: string; file: FileInfo; site: string }> = [];

interface RawChannel {
  key: ts.Expression;
  file: FileInfo;
}
const CHANNELS: RawChannel[] = [];

function siteOf(file: FileInfo, node: ts.Node): string {
  const { line } = file.sf.getLineAndCharacterOfPosition(node.getStart(file.sf));
  return `${file.rel}:${line + 1}`;
}

function textOf(file: FileInfo, node: ts.Node): string {
  return node.getText(file.sf).replace(/\s+/g, ' ').slice(0, 140);
}

function classifyAccess(node: ts.Expression): 'read' | 'write' {
  let cur: ts.Node = node;
  while (
    cur.parent &&
    (ts.isParenthesizedExpression(cur.parent) ||
      ts.isAsExpression(cur.parent) ||
      ts.isNonNullExpression(cur.parent) ||
      ts.isTypeAssertionExpression(cur.parent) ||
      ts.isSatisfiesExpression(cur.parent)) &&
    cur.parent.expression === cur
  ) {
    cur = cur.parent;
  }
  const p = cur.parent;
  if (!p) return 'read';
  if (ts.isBinaryExpression(p) && p.left === cur && isAssignOperator(p.operatorToken.kind)) return 'write';
  if (
    (ts.isPrefixUnaryExpression(p) || ts.isPostfixUnaryExpression(p)) &&
    (p.operator === ts.SyntaxKind.PlusPlusToken || p.operator === ts.SyntaxKind.MinusMinusToken) &&
    p.operand === cur
  ) {
    return 'write';
  }
  if (ts.isDeleteExpression(p)) return 'write';
  return 'read';
}

/** 表达式是否为 vars 字典(state.turn.vars / p.vars / 局部别名 / 名为 *Vars 的参数)。 */
function isVarsContainer(expr: ts.Node, depth = 0): boolean {
  const inner = unwrap(expr);
  if (ts.isPropertyAccessExpression(inner)) return inner.name.text === 'vars';
  if (!ts.isIdentifier(inner)) return false;
  const name = inner.text;
  if (name === 'localVars' || name === 'distanceVars') return false;
  const found = lookupLocal(name, inner);
  if (found?.kind === 'decl' && ts.isVariableDeclaration(found.node) && found.node.initializer && depth < 4) {
    return isVarsContainer(found.node.initializer, depth + 1);
  }
  return /[vV]ars$/.test(name);
}

function isTurnUsageContainer(expr: ts.Node, depth = 0): boolean {
  const inner = unwrap(expr);
  if (ts.isPropertyAccessExpression(inner)) return inner.name.text === 'turnUsage';
  if (!ts.isIdentifier(inner)) return false;
  const found = lookupLocal(inner.text, inner);
  const init = found?.kind === 'decl' && ts.isVariableDeclaration(found.node) ? found.node.initializer : undefined;
  if (!init || depth >= 3) return inner.text === 'turnUsage';
  const u = unwrap(init);
  if (ts.isBinaryExpression(u)) return isTurnUsageContainer(u.left, depth + 1) || isTurnUsageContainer(u.right, depth + 1);
  return isTurnUsageContainer(u, depth + 1);
}

/** 标识符是否绑定自「对 turnUsage 键集合的遍历」(Object.entries(tu) / Object.keys(tu))。 */
function isTurnUsageKeyBinding(ident: ts.Identifier): boolean {
  const found = lookupLocal(ident.text, ident);
  if (found?.kind !== 'decl') return false;
  const decl = found.node;
  // for (const [k, v] of Object.entries(tu))  → BindingElement → ArrayBindingPattern → VariableDeclaration → list → ForOf
  // for (const k of Object.keys(tu))       → VariableDeclaration → list → ForOf
  let forOf: ts.Node | undefined;
  if (ts.isBindingElement(decl)) {
    let cur: ts.Node | undefined = decl.parent;
    while (cur && !ts.isForOfStatement(cur) && !ts.isForStatement(cur)) cur = cur.parent;
    forOf = cur;
  } else if (ts.isVariableDeclaration(decl)) {
    let cur: ts.Node | undefined = decl.parent;
    while (cur && !ts.isForOfStatement(cur)) cur = cur.parent;
    forOf = cur;
  }
  if (!forOf || !ts.isForOfStatement(forOf)) return false;
  const iter = unwrap(forOf.expression);
  if (!ts.isCallExpression(iter)) return false;
  const name = calleeName(iter);
  if (name !== 'entries' && name !== 'keys') return false;
  return !!iter.arguments[0] && isTurnUsageContainer(iter.arguments[0]);
}

/** 收集 setTurnUsage 的 authority 参数里显式 key(authority 写入就是 state 权威键的提交点)。 */
function collectAuthorityKeys(expr: ts.Expression, info: FileInfo): void {
  const inner = unwrap(expr);
  if (ts.isArrayLiteralExpression(inner)) {
    for (const el of inner.elements) collectAuthorityKeys(el, info);
    return;
  }
  if (ts.isObjectLiteralExpression(inner)) {
    const keyProp = propertyOf(inner, 'key');
    if (keyProp) CHANNELS.push({ key: keyProp, file: info });
  }
}

function scanFile(info: FileInfo): void {
  const { sf } = info;
  const visit = (node: ts.Node): void => {
    if (isFn(node)) {
      const parent = node.parent;
      const propName =
        parent && ts.isPropertyAssignment(parent) && ts.isIdentifier(parent.name) ? parent.name.text : undefined;
      if (propName && JUDGE_PROP_NAMES.has(propName)) FN_SEEDS.add(node);
      if (ts.isMethodDeclaration(node) && JUDGE_PROP_NAMES.has(node.name.getText(sf))) FN_SEEDS.add(node);
      let declaredName: string | undefined;
      if (ts.isFunctionDeclaration(node) && node.name) declaredName = node.name.text;
      if (parent && ts.isVariableDeclaration(parent) && ts.isIdentifier(parent.name)) declaredName = parent.name.text;
      if (declaredName && JUDGE_NAME_RE.test(declaredName)) FN_SEEDS.add(node);
    }

    if (ts.isPropertyAssignment(node) && ts.isIdentifier(node.name) && JUDGE_PROP_NAMES.has(node.name.text)) {
      const init = unwrap(node.initializer);
      if (ts.isIdentifier(init)) {
        const def = resolveIdentToFn(init, info);
        if (def) FN_SEEDS.add(def);
      }
    }

    if (ts.isCallExpression(node)) {
      const chain = fnChain(node);
      const record: CallRecord = { call: node, file: info, chain };
      CALLS.push(record);
      for (const fn of chain) CALLS_BY_FN.set(fn, [...(CALLS_BY_FN.get(fn) ?? []), record]);
      const name = calleeName(node);
      // registerAction(…, validate, execute, …):第 5 个实参是 validate。
      if (name === 'registerAction') {
        const arg = node.arguments[4];
        if (arg) {
          const inner = unwrap(arg);
          const fnDef = asFnDef(inner) ?? (ts.isIdentifier(inner) ? resolveIdentToFn(inner, info) : undefined);
          if (fnDef) FN_SEEDS.add(fnDef);
        }
      }
      // 投影通道
      if (info.rel !== CHANNEL_MODULE && !info.rel.startsWith('engine/types/') && name) {
        const idx = CHANNEL_KEY_ARG.get(name);
        if (idx !== undefined && node.arguments[idx]) CHANNELS.push({ key: node.arguments[idx], file: info });
        if (name === 'setTurnUsages' && node.arguments[2]) {
          const arr = unwrap(node.arguments[2]);
          if (ts.isArrayLiteralExpression(arr)) {
            for (const el of arr.elements) {
              const u = unwrap(el);
              if (ts.isObjectLiteralExpression(u)) {
                const keyProp = propertyOf(u, 'key');
                if (keyProp) CHANNELS.push({ key: keyProp, file: info });
                const auth = propertyOf(u, 'authority');
                if (auth) collectAuthorityKeys(auth, info);
              }
            }
          }
        }
        if (name === 'setTurnUsage' && node.arguments[4]) collectAuthorityKeys(node.arguments[4], info);
      }
      // Object.hasOwn(vars, k) / Reflect.has(vars, k)
      if (name === 'hasOwn' || name === 'has') {
        const target = node.arguments[0];
        if (target && isVarsContainer(target) && node.arguments[1]) pushAccess('read', target, node.arguments[1], info);
      }
      // 整表遍历:Object.keys / entries / values(vars)
      if ((name === 'keys' || name === 'entries' || name === 'values') && node.arguments[0]) {
        if (isVarsContainer(node.arguments[0])) ITERATIONS.push({ site: siteOf(info, node), text: textOf(info, node) });
      }
      // view 侧 turnUsage 前缀聚合:for (const [k, v] of Object.entries(tu)) if (k.startsWith(PREFIX))
      if (name === 'startsWith' && ts.isPropertyAccessExpression(unwrap(node.expression)) && node.arguments[0]) {
        const recv = unwrap((unwrap(node.expression) as ts.PropertyAccessExpression).expression);
        if (ts.isIdentifier(recv) && isTurnUsageKeyBinding(recv)) {
          const prefix = evalNode(node.arguments[0], { file: info, fn: nearestFn(node.arguments[0]) });
          if (prefix?.kind === 'str') {
            VIEW_PREFIX_READS.push({ pattern: `${prefix.value  }*`, file: info, site: siteOf(info, node) });
          }
        }
      }
    }

    if (ts.isObjectLiteralExpression(node)) {
      const typeProp = propertyOf(node, 'type');
      if (
        info.rel !== CHANNEL_MODULE &&
        !info.rel.startsWith('engine/types/') &&
        typeProp &&
        ts.isStringLiteralLike(unwrap(typeProp)) &&
        (unwrap(typeProp) as ts.StringLiteralLike).text === '回合用量'
      ) {
        const keyProp = propertyOf(node, 'key');
        if (keyProp) CHANNELS.push({ key: keyProp, file: info });
      }
      const basis = propertyOf(node, 'basis');
      if (basis && ts.isStringLiteralLike(unwrap(basis))) {
        const text = (unwrap(basis) as ts.StringLiteralLike).text;
        if (text === 'turnUsageFlag' || text === 'turnUsageTarget') {
          const keyProp = propertyOf(node, 'key');
          if (keyProp) VIEW_DISTANCE_EXEMPTION_KEYS.push({ key: keyProp, file: info });
        }
      }
    }

    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.InKeyword && isVarsContainer(node.right)) {
      pushAccess('read', node.right, node.left, info);
    }

    if (ts.isSpreadAssignment(node) || ts.isSpreadElement(node)) {
      if (isVarsContainer(node.expression)) ITERATIONS.push({ site: siteOf(info, node), text: textOf(info, node) });
    }

    if (ts.isElementAccessExpression(node) && node.argumentExpression) {
      if (isVarsContainer(node.expression)) {
        pushAccess(classifyAccess(node), node, node.argumentExpression, info);
      } else if (isTurnUsageContainer(node.expression)) {
        TURNUAGE_READS.push({ kind: 'read', node, key: node.argumentExpression, file: info });
      }
    } else if (ts.isPropertyAccessExpression(node) && node.name.text !== 'vars') {
      if (isVarsContainer(node.expression)) {
        pushAccess(classifyAccess(node), node, node.name, info);
      } else if (isTurnUsageContainer(node.expression)) {
        TURNUAGE_READS.push({ kind: 'read', node, key: node.name, file: info });
      }
    }

    ts.forEachChild(node, visit);
  };
  visit(sf);
}

function pushAccess(kind: 'read' | 'write', node: ts.Expression, key: ts.Expression, file: FileInfo): void {
  VARS_ACCESSES.push({ kind, node, key, file });
}

for (const info of FILE_INFO.values()) scanFile(info);

// ─── 调用点索引 ───────────────────────────────────────────

const SITES_BY_DEF = new Map<FnNode, Array<{ call: ts.CallExpression; file: FileInfo }>>();
for (const record of CALLS) {
  const def = resolveCallee(record.call);
  record.def = def;
  if (def) SITES_BY_DEF.set(def, [...(SITES_BY_DEF.get(def) ?? []), { call: record.call, file: record.file }]);
}

// ─── 判据函数集合(种子 + 具名调用闭包) ──────────────────────

const JUDGE_FNS = new Set<FnNode>();
{
  const queue: Array<{ fn: FnNode; depth: number }> = [...FN_SEEDS].map((fn) => ({ fn, depth: 0 }));
  while (queue.length) {
    const { fn, depth } = queue.shift()!;
    if (JUDGE_FNS.has(fn)) continue;
    JUDGE_FNS.add(fn);
    if (depth >= MAX_CLOSURE_DEPTH) continue;
    for (const record of CALLS_BY_FN.get(fn) ?? []) {
      if (record.def && !JUDGE_FNS.has(record.def)) queue.push({ fn: record.def, depth: depth + 1 });
    }
  }
}

// ─── 结果收集与调用点绑定 ───────────────────────────────────

interface BoundRef {
  pattern: string;
  /** 归属文件(经参数绑定后 = 调用点所在文件;未绑定时 = 物理文件)。 */
  file: FileInfo;
  /** 物理读取/写入点(file:line)。 */
  site: string;
  /** 绑定链上的调用点(file:line),排查用。 */
  via?: string;
  unbound?: boolean;
}

interface Unresolved {
  what: string;
  site: string;
  text: string;
  note: string;
}
const UNRESOLVED: Unresolved[] = [];

function bindEv(ev: Ev, attributed: FileInfo, site: string, depth: number, out: BoundRef[], via?: string): void {
  if (ev.kind === 'union') {
    for (const it of ev.items) bindEv(it, attributed, site, depth, out, via);
    return;
  }
  if (ev.kind === 'str') {
    out.push({ pattern: ev.value, file: attributed, site, via });
    return;
  }
  if (ev.kind === 'unknown') {
    out.push({ pattern: '*', file: attributed, site, via, unbound: true });
    return;
  }
  const sites = SITES_BY_DEF.get(ev.fn) ?? [];
  if (sites.length === 0 || depth >= MAX_BIND_DEPTH) {
    out.push({ pattern: `${ev.pre  }*${  ev.post}`, file: attributed, site, via, unbound: true });
    return;
  }
  const index = paramIndex(ev.fn, ev.name);
  for (const s of sites) {
    const arg = index >= 0 ? s.call.arguments[index] : undefined;
    const sVia = siteOf(s.file, s.call);
    let sub: Ev | null = UNKNOWN;
    if (arg) {
      sub = ev.path.length === 0 ? evalNode(arg, { file: s.file, fn: nearestFn(arg) }) : memberEv(arg, ev.path, s);
    }
    if (sub === null) {
      out.push({ pattern: `${ev.pre  }*${  ev.post}`, file: s.file, site, via: `${sVia}(arg 未解析)`, unbound: true });
      continue;
    }
    if (sub.kind === 'str') {
      out.push({ pattern: ev.pre + sub.value + ev.post, file: s.file, site, via: sVia });
      continue;
    }
    if (sub.kind === 'unknown') {
      out.push({ pattern: `${ev.pre  }*${  ev.post}`, file: s.file, site, via: sVia, unbound: true });
      continue;
    }
    bindEv(prependEv(sub, ev.pre, ev.post), s.file, site, depth + 1, out, sVia);
  }
}

/** 给参数键(含 union 分支)追加字面量前后缀。 */
function prependEv(ev: Ev, pre: string, post: string): Ev {
  if (ev.kind === 'union') return { kind: 'union', items: ev.items.map((it) => prependEv(it, pre, post)) };
  if (ev.kind === 'param') return { ...ev, pre: pre + ev.pre, post: ev.post + post };
  return ev;
}

function memberEv(
  arg: ts.Expression,
  pathParts: string[],
  s: { call: ts.CallExpression; file: FileInfo },
): Ev | null {
  const lit = objectLiteralOf(arg, s.file);
  if (lit) {
    const prop = propertyOf(lit.obj, pathParts[0]);
    if (!prop) return null;
    if (pathParts.length === 1) return evalNode(prop, { file: lit.file, fn: nearestFn(prop) });
    return memberEv(prop, pathParts.slice(1), { call: s.call, file: lit.file });
  }
  const inner = unwrap(arg);
  const base = evalNode(inner, { file: s.file, fn: nearestFn(s.call) });
  if (base?.kind === 'param' && base.pre === '' && base.post === '') {
    return { ...base, path: [...base.path, ...pathParts] };
  }
  return null;
}

interface ResolvedRead extends BoundRef {
  origin: 'root' | 'judge';
}
const JUDGE_READS: ResolvedRead[] = [];

for (const acc of VARS_ACCESSES) {
  if (acc.kind !== 'read') continue;
  const chain = fnChain(acc.node);
  const fromRoot = isRootFile(acc.file.rel);
  if (!fromRoot && !chain.some((fn) => JUDGE_FNS.has(fn))) continue;
  const site = siteOf(acc.file, acc.node);
  const ev = evalNode(acc.key, { file: acc.file, fn: nearestFn(acc.key) ?? chain[0] });
  if (!ev) {
    UNRESOLVED.push({ what: 'judge-read', site, text: textOf(acc.file, acc.node), note: 'key 表达式无法求值' });
    continue;
  }
  const bound: BoundRef[] = [];
  bindEv(ev, acc.file, site, 0, bound);
  for (const b of bound) {
    if (b.unbound && b.pattern === '*') {
      UNRESOLVED.push({
        what: 'judge-read',
        site: b.site,
        text: textOf(acc.file, acc.node),
        note: `动态键(归属 ${b.file.rel},via ${b.via ?? '?'})`,
      });
      continue;
    }
    JUDGE_READS.push({ ...b, origin: fromRoot ? 'root' : 'judge' });
    if (b.unbound) {
      UNRESOLVED.push({
        what: 'judge-read-unbound',
        site: b.site,
        text: textOf(acc.file, acc.node),
        note: `参数未绑定,模式 ${b.pattern}(归属 ${b.file.rel},via ${b.via ?? '?'})`,
      });
    }
  }
}

interface ResolvedWrite extends BoundRef {
  physical: string;
}
const SKILL_WRITES: ResolvedWrite[] = [];
for (const acc of VARS_ACCESSES) {
  if (acc.kind !== 'write') continue;
  if (acc.file.rel === CHANNEL_MODULE) continue;
  const chain = fnChain(acc.node);
  const site = siteOf(acc.file, acc.node);
  const ev = evalNode(acc.key, { file: acc.file, fn: nearestFn(acc.key) ?? chain[0] });
  if (!ev) {
    if (isSkillFile(acc.file.rel)) {
      UNRESOLVED.push({ what: 'skill-write', site, text: textOf(acc.file, acc.node), note: 'key 表达式无法求值' });
    }
    continue;
  }
  const bound: BoundRef[] = [];
  bindEv(ev, acc.file, site, 0, bound);
  for (const b of bound) {
    if (b.unbound && b.pattern === '*') {
      if (isSkillFile(b.file.rel)) {
        UNRESOLVED.push({ what: 'skill-write', site, text: textOf(acc.file, acc.node), note: '动态键' });
      }
      continue;
    }
    if (isSkillFile(b.file.rel)) SKILL_WRITES.push({ ...b, physical: site });
  }
}

const VIEW_READS: BoundRef[] = [];
function addViewRead(expr: ts.Expression, file: FileInfo, siteNode: ts.Node): void {
  const site = siteOf(file, siteNode);
  const ev = evalNode(expr, { file, fn: nearestFn(expr) });
  if (!ev) {
    UNRESOLVED.push({ what: 'view-read', site, text: textOf(file, siteNode), note: 'view key 无法求值' });
    return;
  }
  const bound: BoundRef[] = [];
  bindEv(ev, file, site, 0, bound);
  for (const b of bound) {
    if (b.unbound && b.pattern === '*') {
      UNRESOLVED.push({ what: 'view-read', site, text: textOf(file, siteNode), note: '动态 view key' });
      continue;
    }
    VIEW_READS.push(b);
  }
}
// projectPlayer.ts 的直接投影:其自身 vars 读取 + 它(经 helper 闭包)调用的 vars 读取
// (距离三键由 getDistance* 的 typed accessor 读 vars,投影点仍在 projectPlayer)。
const DIRECT_FNS = new Set<FnNode>();
{
  const queue: FnNode[] = [];
  for (const c of CALLS) if (c.file.rel === VIEW_PROJECTION_FILE && c.def) queue.push(c.def);
  while (queue.length) {
    const fn = queue.pop()!;
    if (DIRECT_FNS.has(fn)) continue;
    DIRECT_FNS.add(fn);
    for (const r of CALLS_BY_FN.get(fn) ?? []) if (r.def && !DIRECT_FNS.has(r.def)) queue.push(r.def);
  }
}
for (const acc of TURNUAGE_READS) addViewRead(acc.key, acc.file, acc.node);
for (const item of VIEW_DISTANCE_EXEMPTION_KEYS) addViewRead(item.key, item.file, item.key);
for (const acc of VARS_ACCESSES) {
  if (acc.kind !== 'read') continue;
  const chain = fnChain(acc.node);
  if (acc.file.rel === VIEW_PROJECTION_FILE || chain.some((fn) => DIRECT_FNS.has(fn))) {
    addViewRead(acc.key, acc.file, acc.node);
  }
}
for (const p of VIEW_PREFIX_READS) VIEW_READS.push({ pattern: p.pattern, file: p.file, site: p.site });

const CHANNEL_REFS: BoundRef[] = [];
for (const ch of CHANNELS) {
  const site = siteOf(ch.file, ch.key);
  const ev = evalNode(ch.key, { file: ch.file, fn: nearestFn(ch.key) });
  if (!ev) {
    UNRESOLVED.push({ what: 'channel-key', site, text: textOf(ch.file, ch.key), note: '通道 key 无法求值' });
    continue;
  }
  const bound: BoundRef[] = [];
  bindEv(ev, ch.file, site, 0, bound);
  for (const b of bound) {
    if (b.unbound && b.pattern === '*') {
      UNRESOLVED.push({ what: 'channel-key', site, text: textOf(ch.file, ch.key), note: '动态通道 key' });
      continue;
    }
    CHANNEL_REFS.push(b);
  }
}

// ─── 模式匹配 ──────────────────────────────────────────────

const REGEXP_CACHE = new Map<string, RegExp>();
function globToRegExp(glob: string): RegExp {
  let re = REGEXP_CACHE.get(glob);
  if (!re) {
    const escaped = glob
      .split('*')
      .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
      .join('.*');
    re = new RegExp(`^${escaped}$`);
    REGEXP_CACHE.set(glob, re);
  }
  return re;
}

/** outer 是否覆盖 inner(in 匹配的每个具体键都被 outer 匹配)。 */
function covers(outer: string, inner: string): boolean {
  if (outer === inner) return true;
  const re = globToRegExp(outer);
  if (!inner.includes('*')) return re.test(inner);
  const parts = inner.split('*');
  const wildcards = parts.length - 1;
  if (wildcards > 3) return false;
  const tokens = ['', '\u0001', '\u0001/\u0001'];
  const test = (i: number, acc: string): boolean => {
    if (i === wildcards) return re.test(acc + parts[wildcards]);
    for (const tok of tokens) {
      if (!test(i + 1, acc + parts[i] + tok)) return false;
    }
    return true;
  };
  return test(0, '');
}

// ─── 覆盖判定 ──────────────────────────────────────────────

const TURN_SCOPED: ReadonlySet<string> = new Set(varsKeys.TURN_SCOPED_VIEW_KEYS);

function groupByFile(refs: BoundRef[]): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const r of refs) out.set(r.file.rel, [...(out.get(r.file.rel) ?? []), r.pattern]);
  return out;
}
const VIEW_BY_FILE = groupByFile(VIEW_READS);
const CHANNEL_BY_FILE = groupByFile(CHANNEL_REFS);
const ALL_VIEW_PATTERNS = VIEW_READS.map((r) => r.pattern);
const ALL_CHANNEL_PATTERNS = [...CHANNEL_REFS.map((r) => r.pattern), ...TURN_SCOPED];
const DIRECT_PROJECTED = [
  ...new Set(
    VARS_ACCESSES.filter((acc) => {
      if (acc.kind !== 'read') return false;
      return acc.file.rel === VIEW_PROJECTION_FILE || fnChain(acc.node).some((fn) => DIRECT_FNS.has(fn));
    }).map((acc) => {
      const ev = evalNode(acc.key, { file: acc.file, fn: nearestFn(acc.key) });
      return ev?.kind === 'str' ? ev.value : null;
    }).filter((x): x is string => x !== null),
  ),
];

const whitelistHits = new Map<string, number>();
const gapHits = new Map<string, number>();

interface JudgeViolation {
  kind: 'judge-read';
  pattern: string;
  site: string;
  file: string;
  origin: string;
}
const JUDGE_VIOLATIONS: JudgeViolation[] = [];

for (const read of JUDGE_READS) {
  const byView = ALL_VIEW_PATTERNS.filter((p) => covers(p, read.pattern));
  const byChannel = ALL_CHANNEL_PATTERNS.filter((p) => covers(p, read.pattern));
  const byWhitelist = ENGINE_ONLY_KEYS.filter((w) => covers(w.key, read.pattern));
  if (byView.length) continue;
  if (byChannel.length) continue;
  if (byWhitelist.length) {
    for (const w of byWhitelist) whitelistHits.set(w.key, (whitelistHits.get(w.key) ?? 0) + 1);
    continue;
  }
  const byGap = KNOWN_GAPS.filter((g) => covers(g.key, read.pattern));
  if (byGap.length) {
    for (const g of byGap) gapHits.set(g.key, (gapHits.get(g.key) ?? 0) + 1);
    continue;
  }
  JUDGE_VIOLATIONS.push({
    kind: 'judge-read',
    pattern: read.pattern,
    site: read.site,
    file: read.file.rel,
    origin: read.origin,
  });
}

const JUDGE_PATTERNS = [...new Set(JUDGE_READS.map((r) => r.pattern))];

interface WriteViolation {
  pattern: string;
  site: string;
  file: string;
  judgeKeys: string[];
}
const WRITE_VIOLATIONS: WriteViolation[] = [];
for (const w of SKILL_WRITES) {
  const judgeKeys = JUDGE_PATTERNS.filter((j) => covers(j, w.pattern));
  if (judgeKeys.length === 0) continue;
  const localView = (VIEW_BY_FILE.get(w.file.rel) ?? []).some((p) => covers(p, w.pattern));
  const localChannel = (CHANNEL_BY_FILE.get(w.file.rel) ?? []).some((p) => covers(p, w.pattern));
  const direct = DIRECT_PROJECTED.some((p) => covers(p, w.pattern));
  const byWhitelist = ENGINE_ONLY_KEYS.filter((e) => covers(e.key, w.pattern));
  if (localView || localChannel || direct) continue;
  if (byWhitelist.length) {
    for (const e of byWhitelist) whitelistHits.set(e.key, (whitelistHits.get(e.key) ?? 0) + 1);
    continue;
  }
  const byGap = KNOWN_GAPS.filter((g) => covers(g.key, w.pattern));
  if (byGap.length) {
    for (const g of byGap) gapHits.set(g.key, (gapHits.get(g.key) ?? 0) + 1);
    continue;
  }
  WRITE_VIOLATIONS.push({ pattern: w.pattern, site: w.site, file: w.file.rel, judgeKeys });
}

const STALE_WHITELIST = ENGINE_ONLY_KEYS.filter((w) => {
  const hasRead = JUDGE_READS.some((r) => covers(w.key, r.pattern));
  return !hasRead;
});
const STALE_KNOWN_GAPS = KNOWN_GAPS.filter((g) => {
  const hasRead = JUDGE_READS.some((r) => covers(g.key, r.pattern));
  return !hasRead;
});

// ─── 可观测报告(失败消息 / 环境变量 dump) ────────────────────

const REPORT = {
  judgeReads: JUDGE_READS.map((r) => ({
    pattern: r.pattern,
    origin: r.origin,
    file: r.file.rel,
    site: r.site,
    via: r.via,
    unbound: r.unbound ?? false,
    view: ALL_VIEW_PATTERNS.some((p) => covers(p, r.pattern)),
    viewLocal: (VIEW_BY_FILE.get(r.file.rel) ?? []).some((p) => covers(p, r.pattern)),
    channel: ALL_CHANNEL_PATTERNS.some((p) => covers(p, r.pattern)),
    channelLocal: (CHANNEL_BY_FILE.get(r.file.rel) ?? []).some((p) => covers(p, r.pattern)),
    whitelist: ENGINE_ONLY_KEYS.some((w) => covers(w.key, r.pattern)),
    gap: KNOWN_GAPS.some((g) => covers(g.key, r.pattern)),
  })),
  viewReads: VIEW_READS.map((r) => ({
    pattern: r.pattern,
    file: r.file.rel,
    site: r.site,
    unbound: r.unbound ?? false,
  })),
  channels: CHANNEL_REFS.map((r) => ({
    pattern: r.pattern,
    file: r.file.rel,
    site: r.site,
    unbound: r.unbound ?? false,
  })),
  turnScoped: [...TURN_SCOPED],
  directProjected: DIRECT_PROJECTED,
  skillWrites: SKILL_WRITES.map((w) => ({
    pattern: w.pattern,
    file: w.file.rel,
    site: w.site,
    physical: w.physical,
    judge: JUDGE_PATTERNS.some((j) => covers(j, w.pattern)),
    judgeKeys: JUDGE_PATTERNS.filter((j) => covers(j, w.pattern)),
    viewLocal: (VIEW_BY_FILE.get(w.file.rel) ?? []).some((p) => covers(p, w.pattern)),
    channelLocal: (CHANNEL_BY_FILE.get(w.file.rel) ?? []).some((p) => covers(p, w.pattern)),
    direct: DIRECT_PROJECTED.some((p) => covers(p, w.pattern)),
    whitelist: ENGINE_ONLY_KEYS.some((e) => covers(e.key, w.pattern)),
    gap: KNOWN_GAPS.some((g) => covers(g.key, w.pattern)),
    unbound: w.unbound ?? false,
  })),
  iterations: ITERATIONS,
  unresolved: UNRESOLVED,
  judgeViolations: JUDGE_VIOLATIONS,
  writeViolations: WRITE_VIOLATIONS,
  staleWhitelist: STALE_WHITELIST,
  knownGaps: KNOWN_GAPS.map((g) => ({ ...g, hits: gapHits.get(g.key) ?? 0 })),
  staleKnownGaps: STALE_KNOWN_GAPS,
  counts: {
    files: FILE_INFO.size,
    judgeFns: JUDGE_FNS.size,
    judgeReads: JUDGE_READS.length,
    judgePatterns: JUDGE_PATTERNS.length,
    viewReads: VIEW_READS.length,
    channels: CHANNEL_REFS.length,
    skillWrites: SKILL_WRITES.length,
    unresolved: UNRESOLVED.length,
    whitelist: ENGINE_ONLY_KEYS.length,
    knownGaps: KNOWN_GAPS.length,
    judgeUnbound: JUDGE_READS.filter((r) => r.unbound).length,
  },
};

describe('vars 判据键投影契约(静态)', () => {
  it('b. 引擎判据读取的每个 vars 键都对视图可见(投影 / view 侧读取 / 白名单)', () => {
    const report = process.env.VARS_PROJECTION_REPORT;
    if (report) writeFileSync(report, JSON.stringify(REPORT, null, 2));
    const lines = JUDGE_VIOLATIONS.map(
      (v) => `  [${v.origin}] ${v.pattern}  @ ${v.site}(归属 ${v.file})`,
    );
    expect(
      lines,
      `引擎判据读取了未投影、view 侧也读不到的 vars 键(客户端/无头枚举器的成对判据读不到):\n` +
        `${lines.join('\n')}\n` +
        `修复:走投影通道(setTurnVarUsage / setPlayerVarUsage / projectTurnUsage / 「回合用量」atom),` +
        `或确认不影响任何 action 的合法性 / 激活判定后登记进 ENGINE_ONLY_KEYS(带理由)。`,
    ).toEqual([]);
  });

  it('c. 技能对判据键的直接写入必须经投影通道或同文件 view 判据', () => {
    const lines = WRITE_VIOLATIONS.map(
      (v) => `  ${v.pattern}  @ ${v.site}(归属 ${v.file}) ← 判据键 ${v.judgeKeys.slice(0, 4).join(', ')}`,
    );
    expect(
      lines,
      `技能直接写判据键却没有投影(应改走 setPlayerVarUsage / setTurnVarUsage / projectTurnUsage / 回合用量 atom,\n` +
        `或在 ENGINE_ONLY_KEYS 说明该键不影响任何 action 的合法性 / 激活判定):\n${lines.join('\n')}`,
    ).toEqual([]);
  });

  it('白名单与盲区登记表条目每条带理由,且不过期(源码中仍有对应读取)', () => {
    const noReason = [...ENGINE_ONLY_KEYS, ...KNOWN_GAPS].filter((e) => e.reason.trim().length < 8).map((e) => e.key);
    expect(noReason).toEqual([]);
    const stale = STALE_WHITELIST.map((e) => `  ${e.key}: ${e.reason}`);
    expect(stale, `ENGINE_ONLY_KEYS 过期条目(源码中已无该判据读取,请删除):\n${stale.join('\n')}`).toEqual([]);
    const staleGaps = STALE_KNOWN_GAPS.map((e) => `  ${e.key}: ${e.reason}`);
    expect(
      staleGaps,
      `KNOWN_GAPS 过期条目(源码中已无该判据读取,请删除):\n${staleGaps.join('\n')}`,
    ).toEqual([]);
  });
});

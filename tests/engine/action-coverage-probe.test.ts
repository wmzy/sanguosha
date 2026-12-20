// 反向对账探针的手工运行入口:RUN_ENUM_PROBE=1 才执行(CI 默认 skip,不进入常规门禁)。
// 用途:随机 5–8 将自对弈,在每个自由出牌窗口穷举参数调用 validateActionParams,
// 找出 enumerateAvailableActions/appendRespondActions 未列出的引擎可接受动作,只报告不修。
// 报告写到 PROBE_REPORT_PATH(默认 /tmp/enum-probe-report.json)。
import { describe, it, expect } from 'vitest';
import { writeFileSync } from 'node:fs';
import { runEnumerationCoverageProbe } from './action-coverage-probe';

const run = process.env['RUN_ENUM_PROBE'] === '1';
const games = Number(process.env['PROBE_GAMES'] ?? 10);
const outPath = process.env['PROBE_REPORT_PATH'] ?? '/tmp/enum-probe-report.json';

describe.skipIf(!run)('动作枚举反向对账探针(手工运行)', () => {
  it('随机 5–8 将自对弈:穷举参数 validate 反查未枚举动作,报告写文件', async () => {
    const report = await runEnumerationCoverageProbe(games);
    writeFileSync(outPath, JSON.stringify(report, null, 2));
    expect(report.games.length).toBe(games);
  }, 3_600_000);
});

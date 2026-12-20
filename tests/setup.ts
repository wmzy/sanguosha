import '@testing-library/jest-dom';
// CardEffect 注册触发点(显式):setupFiles 先于测试文件模块求值,静态 import 注册入口,
// 使任何测试(含只 import flows/容器/use 流程的测试)都能查到 CardEffect。
import '../src/engine/skills/cards';
import { afterEach, beforeAll } from 'vitest';
import { cleanup } from '@testing-library/react';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// 测试沙箱:对局历史存储重定向到临时目录。必须在任何 src/server 模块导入前设置
// (setupFiles 先于测试文件的模块导入执行)。否则 gameHistory 测试的
// sweepOrphanHistory/清空等用例会写/删真实 dev server 的 data/history,
// 已发生过跑测试清掉线上房间孤儿录像的事故(sweep 只认测试进程内存里的房间表)。
process.env.SGS_HISTORY_DIR = join(
  mkdtempSync(join(tmpdir(), 'sanguosha-history-test-')),
  'history',
);

// 全局预载技能模块:技能模块是懒动态 import(engine/skills/vite-glob.ts 的 import.meta.glob),
// 而 isolate:false 下模块缓存跨文件共享、环境逐文件销毁。若某文件触发冷加载后没有等它完成
// 就结束,vitest 会销毁该文件的环境 → 在途的动态 import 以
// "Cannot load '.../flows/recast.ts' ... after the environment was torn down" 失败;
// 下一个文件复用同一模块实例时会捕获这个错误(表现为随机失败)。
// 预先把全部技能模块装进共享缓存后,任何文件都只命中缓存,不再有跨文件的在途 import。
beforeAll(async () => {
  const [{ buildSkillModuleSpecs }, { getSkillModule }] = await Promise.all([
    import('../src/engine/skills/registry'),
    import('../src/engine/skills/lifecycle'),
  ]);
  const ids = [...buildSkillModuleSpecs().keys()];
  // 单个技能加载失败不应拖垮整个 setup(与运行期行为一致:失败时按需重试)。
  await Promise.allSettled(ids.map((id) => getSkillModule(id)));
}, 120_000);

// 全局注册 cleanup:每个测试结束后卸载所有通过 render() 挂载的 React 组件。
// @testing-library/react 默认在模块加载时自动注册 afterEach(cleanup),
// 但 isolate:false 下模块只加载一次(第一个 import 它的文件),后续文件不再注册,
// 导致前一个文件的 DOM 残留污染当前文件的 screen 查询。
// 在全局 setup 中显式注册,保证所有测试文件都有 cleanup 钩子。
// node 环境下 mountedContainers 为空,cleanup 是 no-op,安全。
afterEach(() => {
  cleanup();
  // 清理由 cardFlyAnimation/cardMoveAnimation 直接 document.body.appendChild 的瞬时
  // 飞牌动画元素。这些元素不走 React,@testing-library 的 cleanup 不会管理它们;
  // jsdom 不触发 CSS animation 的 animationend,即便有 setTimeout 兜底也存在
  // ~1.2s 窗口。isolate:false 下它们会跨文件残留到 document.body,污染后续测试的
  // screen.queryByText 查询(如 replay-equip-ui-repro 的装备文本断言)。
  // 用 data-fly-card 标记精确定位并移除,避免误删 React 容器。
  if (typeof document !== 'undefined' && document.body) {
    document.body.querySelectorAll('[data-fly-card]').forEach((el) => el.remove());
  }
  // isolate:false 下所有文件共享 worker context。unstubGlobals:true 只在每个 test
  // 之前(onBeforeTryTask)调用 vi.unstubAllGlobals(),不在 test 之后。文件 A 最后一个
  // test 结束后 stub 仍残留(如 logFile/replay-file 的 URL stub),文件 B 的模块导入
  // 在 B 的第一个 beforeEach 之前执行,撞上被替换为普通对象的 URL →
  // "TypeError: URL is not a constructor"。在全局 afterEach(注册最早 → 最后执行,
  // 不影响测试文件自己的 afterEach)中显式恢复,消除跨文件泄漏窗口。
  vi.unstubAllGlobals();
});

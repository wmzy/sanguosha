// server/version.ts — 运行时读取 package.json 版本号。
// 服务端模块(snapshot.ts 等)直接 import 即可,不依赖 Vite 的编译期 define
// (define 只作用于客户端 bundle,服务端走 Node 直接执行)。
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

// 从本文件(src/server/version.ts)向上两级到项目根目录读 package.json。
// 用 fileURLToPath + resolve 而非 new URL(),兼容 vitest 与生产环境。
const __filename = fileURLToPath(import.meta.url);
const rootDir = resolve(dirname(__filename), '..', '..');

const pkg = JSON.parse(readFileSync(resolve(rootDir, 'package.json'), 'utf-8')) as {
  version: string;
};

export const ENGINE_VERSION: string = pkg.version;

/**
 * 引擎构建标识:持久化对局跨部署恢复的版本守卫。
 *
 * 恢复 = 用**当前代码**重放 actionLog;若部署后引擎语义已变(技能/atom/随机消费
 * 顺序),重放会发散或直接抛错。保存房间时写入本标识,恢复时不一致就放弃恢复
 * (普通房间降级回大厅、quick 房丢弃),而不是冒险重放。
 *
 * 部署侧必须让「构建产物」与「运行进程」拿到同一个值(CI 通常注入 commit SHA):
 *   build: SGS_BUILD_ID=$(git rev-parse --short HEAD) pnpm build
 *   run:   SGS_BUILD_ID=<同一值> pnpm server
 * 未设置时回退 GITHUB_SHA / package.json 版本,保证本地/dev 自洽(但跨环境不构成守卫)。
 */
export const BUILD_ID: string = (
  process.env.SGS_BUILD_ID ??
  process.env.GITHUB_SHA ??
  ENGINE_VERSION
).trim() || ENGINE_VERSION;

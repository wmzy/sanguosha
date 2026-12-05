// src/server/debugApi.ts — 调试接口环境开关。
//
// 调试房/快照端点无鉴权(设计如此:单机热座调试),不能默认暴露在公网生产进程。
// 规则:
//   - SGS_DEBUG_API=1/true  → 开启(显式)
//   - SGS_DEBUG_API=0/false → 关闭(显式)
//   - 未设置 → NODE_ENV !== 'production' 时开启(vite dev / vitest / 本地 pnpm server 默认)
// 生产部署(pnpm server 未设 NODE_ENV)按 production 语义关闭——如需在线调试,
// 显式设置 SGS_DEBUG_API=1 并自行承担风险。
export function debugApiEnabled(): boolean {
  const v = process.env.SGS_DEBUG_API?.trim().toLowerCase();
  if (v === '1' || v === 'true') return true;
  if (v === '0' || v === 'false') return false;
  return process.env.NODE_ENV !== 'production';
}

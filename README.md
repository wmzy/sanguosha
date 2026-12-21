# 三国杀

基于 Web 的三国杀多人在线卡牌游戏。

## 技术栈

- **前端:** React 19 + TypeScript + Vite 8
- **后端:** Hono REST + SSE
- **样式:** Linaria CSS-in-JS
- **测试:** Vitest + Playwright
- **包管理:** pnpm

## 快速开始

```bash
pnpm install
pnpm dev          # 启动开发服务器 (http://localhost:3930)
```

## 命令

```bash
pnpm dev          # 开发服务器（前端 + REST API + SSE 共享端口）
pnpm build        # 构建生产版本
pnpm test         # 运行 core 测试项目
pnpm test:skills  # 运行技能测试项目
pnpm test:all     # 运行全部 Vitest 测试
pnpm test:watch   # 监听模式运行 core 测试
pnpm typecheck    # TypeScript 类型检查
pnpm lint         # ESLint 检查
pnpm format       # Prettier 格式化
pnpm server       # 独立运行后端服务器
```

日常只跑变更相关测试：`pnpm test --changed --maxWorkers=2`（core）或 `pnpm test:all --changed --maxWorkers=2`（含技能）。运行前用 `free -h` 和 `nproc` 检查资源；确需全量时显式限制 worker 数。

CI 包含类型检查、lint、构建、限并发全量覆盖率、普通认证房间的 HGC/Chromium 流程与插件验证。`main` 的发布工作流调用同一提交的 CI，成功后才构建并验证发布产物；其他分支与 PR 直接运行 CI。

## 生产部署

```bash
pnpm build                 # 产出 dist/（前端静态资源 + dist/packs/index.json）
pnpm server                # 单进程：/api 走 Hono，其余走 dist/ 静态资源 + SPA fallback
```

`pnpm server` 只托管 `dist/`（不跑 Vite dev server），推荐由反向代理终结 TLS。
若线上直接跑 `pnpm dev`，Vite 的 `resource` 插件也会工作，但 dev server 不应作为生产入口。

### 卡面/音效资源

仓库**不包含**卡面、武将立绘与音效（版权原因，`public/packs`、`public/cards-local`、
`public/cards-ai` 均在 `.gitignore` 中）。干净 clone 构建出的客户端会回退到 HTML 牌面/势力色。
部署前需自行提供资源包：把资源放到 `public/packs/base/`（结构见
`src/client/resources/types.ts` 的 manifest 约定），或由用户通过「资源包」面板安装；
`node scripts/check-assets.mjs` 可列出当前缺失的卡面/立绘数量。

## 游戏功能

- **165 名武将**：标准版 76 名 + 界限突破 89 名，覆盖魏蜀吴群四势力
- **基本牌**：杀、闪、桃、酒（军争篇）
- **锦囊牌**：过河拆桥、顺手牵羊、无中生有、决斗、万箭齐发、南蛮入侵、桃园结义、五谷丰登、乐不思蜀、兵粮寸断、闪电、无懈可击、铁索连环、火攻、借刀杀人（标准版 + 军争篇）
- **装备牌**：11 种武器、4 种防具、7 种马（标准版 + 军争篇）
- **身份局**：主公/忠臣/反贼/内奸；**1v1** 两人对决
- **AI 补位**：房主可开启「空位 AI 补位」，人数不足时由服务端 AI 补满到房间人数上限
  （单人也能开局）；已入座玩家掉线后该座次自动由 AI 托管，重连即交回
- 游戏日志与重放
- 多人联机（REST + SSE）

## 环境变量

| 变量 | 默认值 | 说明 |
|------|--------|------|
| `PORT` | `3930` | 服务器端口 |
| `HOST` | `true` | 绑定地址（`true` = 所有网卡） |
| `SGS_TRUSTED_PROXIES` | 空 | 逗号分隔的可信代理 IP；仅这些 peer 的转发头用于限流。代理必须覆盖 `X-Real-IP` 或追加真实来源到 `X-Forwarded-For`；修改后重启。 |
| `SGS_COOKIE_SECURE` | 自动 | 会话 Cookie 的 `Secure`。反代终结 TLS 时设 `true`；`false` 强制关闭。缺省按直连 https 或**可信代理**的 `X-Forwarded-Proto: https` 判定。 |
| `SGS_BUILD_ID` | 空（回退 `GITHUB_SHA` / 版本号）| 引擎构建标识。**部署时让构建与运行进程使用同一值**（通常为 commit SHA）；持久化对局跨构建恢复会被拒绝（普通房降级回大厅），避免用新代码重放旧对局导致发散。未设置时守卫不生效。 |
| `SGS_ALLOWED_ORIGINS` | 空（回显请求 Origin）| 逗号分隔的 CORS 白名单。设置后只允许这些 Origin（同源请求无 Origin 头，不受影响）。建议生产设置。 |
| `SGS_VIEW_CHECK` | `0` | 设为 `1` 时在调试房之外也对每个 viewer 的增量视图与 `buildView` 做对账（发现漂移只记日志）；调试房默认开启。 |
| `SGS_ACTION_AUDIT` | 自动 | 动作枚举审计：`0` 完全关闭；`1` 每个稳定点强制全量审计；未设置时调试房每个稳定点全量审计、普通房每 10 个稳定点采样一次（漂移只记日志，不干预流程）。 |

## AI agent 接入

让 AI agent（Claude Code / Cursor / Codex / Windsurf 等）通过 MCP server 接管三国杀对局。

### Claude Code（plugin 一键安装）

```
/plugin marketplace add wmzy/sanguosha
/plugin install sanguosha-play@sanguosha
```

Plugin 包 `sanguosha-agent-plugin` 自包含玩家向 skill + sanguosha MCP server，一次安装全到位。安装后直接对 Claude 说「开一局三国杀」即可。

### 其他 agent（Cursor / Codex / Windsurf）

这些 agent 不支持 Claude Code plugin，需单独配置 MCP server：

1. 从 npm 安装 MCP server：`npm i -g sanguosha-agent-plugin`（同一包，plugin 内容对它们无影响）
2. 配置 stdio 命令指向包内 MCP：

```json
{
  "mcpServers": {
    "sanguosha": {
      "command": "node",
      "args": ["<全局 node_modules>/sanguosha-agent-plugin/mcp/sanguosha-mcp.mjs"],
      "env": { "SGS_SERVER_URL": "https://<服务器>" }
    }
  }
}
```

- **Cursor** — 写入 `~/.cursor/mcp.json`
- **Windsurf** — 写入 `~/.codeium/windsurf/mcp_config.json`
- **Codex** — 按其 MCP 配置文件写入

### 环境变量

| 变量 | 默认 | 说明 |
|------|------|------|
| `SGS_SERVER_URL` | build 时注入值 | 游戏服务器 HTTP 地址（REST + SSE，无 `/ws` 路径） |
| `SGS_ROOM_ID` | 自动建房 | 加入指定房间 |
| `SGS_SEAT` | `0` | 座次下标 |
| `SGS_PLAYER_COUNT` | `2` | 建房人数 |

### 本仓库开发

本仓库自身开发用源码直跑（`pnpm mcp:serve`，连 `http://localhost:3930`），配置见仓库根 `.mcp.json`。发布 plugin npm 包用 `pnpm build:plugin` 打包 skill + MCP 为单文件。

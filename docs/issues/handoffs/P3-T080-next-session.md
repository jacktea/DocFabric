# P3-T080 交接 — 管理端一条命令安装指引、未签名首次运行指引与文档同步

Date: 2026-12-14
Branch: `codex/agent-skill-install`（自 `main@d9a1c3e5` 切出；仅本地，未 push）
前置状态: [P3-T078](../phase-3/P3-T078.md)、[P3-T079](../phase-3/P3-T079.md) 均 **Done / `self_review_passed`**（[证据 T078](../evidence/P3-T078.md) · [证据 T079](../evidence/P3-T079.md)）

## 1. 当前进度摘要

- `docfabric agent install / doctor / uninstall` 已实现并有 16 个测试覆盖规格 AS-03～AS-10；真实二进制在隔离 `HOME` 下对 dev 栈冒烟通过。
- 页面要展示的命令已定稿：`docfabric agent install --base-url <部署地址>`（令牌按提示粘贴；也可用 `--token-stdin` / `--token-file`）。安装后的默认接入方式是 **stdio 桥接**：skill 落 `~/.agents/skills/docfabric/`，令牌存本机 `0600` 文件，不进入 Agent 客户端配置。
- 自动注册的客户端：Claude Code、Codex、Gemini CLI、pi（命令在 `PATH` 时）。只装 skill 链接、需手工粘贴 `mcpServers` 片段的客户端：ZCode、Cursor、GitHub Copilot CLI、OpenCode、Windsurf、Goose。

## 2. 代码与契约锚点

| 锚点 | 说明 |
| --- | --- |
| `apps/admin-web/src/components/identity/ApiTokensView.tsx` | `AdminMcpGuideSection`（第 95 行起）：现有「接入方式」选择器、stdio 区块、端点地址、`mcpServers` JSON 区块；只读工具数文案在第 150 行附近（现为 `11`，应为 `14`） |
| `apps/admin-web/src/components/common/McpTransportSelector.tsx` | 传输选择器，本任务不改其语义 |
| `apps/admin-web/src/services/mcpClientConfig.ts` | `buildMcpServerEntry` / `formatMcpServersJson` / `MCP_STDIO_PARITY_NOTE` |
| `apps/admin-web/src/services/apiTokenService.ts` | `resolveAdminMcpEndpoint(origin)`：`<origin>/mcp/v1`；页面用的部署源与它同源 |
| `apps/admin-web/src/services/cliDownloadService.ts` | `cliInstallHint(file)`：本任务在其后追加按平台的首次运行指引 |
| `apps/admin-web/src/components/common/CliDownloadPanel.tsx` | `CliDownloadsAvailable` / `CliDownloadRow`（下载行）；`variant: inline` 被 stdio 区块复用 |
| `apps/admin-web/src/tests/p3-t075-mcp-stdio.test.ts` | SSR + 卫生守卫的既有写法（Vite `ssrLoadModule`、`renderToStaticMarkup`、`analyzeSourceHygiene` / `scanUiHygiene`） |
| `docs/development/cli-and-ci.md` | living 文档；头部版本与命令章节存在存量漂移 |
| `backend/cmd/docfabric/agent_install.go` | `agentInstallUsage`：命令与 flag 的权威说明 |
| 规格 §4、ADR-077 D3 / D6 | 页面内容、默认传输与未签名指引 |

## 3. 非目标边界

- 不改站点「读者侧 MCP 接入配置」（`SiteSettingsDistributionSection.tsx` 的读者侧卡片）。
- 不回填令牌；页面任何文本不得含真实令牌或新的占位符。
- 不改 `McpTransportSelector` 的传输语义，也不改手动配置的 `mcpServers` 模板；手动配置默认传输保持 `http`。
- 不做代码签名，不提供自动绕过；只给出首次运行指引。
- 不新增或修改 OpenAPI 操作、迁移与服务端行为。

## 4. 可直接复制使用的下一会话启动提示词

```text
你在 /Users/xiaogang/github/jacktea/DocFabric 工作，当前分支 codex/agent-skill-install。先按 docs/README.md 的分层阅读协议读 AGENTS.md、docs/README.md、docs/issues/registry.json 中 P3-T080 条目、docs/issues/phase-3/P3-T080.md、docs/issues/handoffs/P3-T080-next-session.md，再读 docs/design/agent-skill-install-spec.md §4 与 docs/adr/ADR-077；涉及界面时按规则读 docs/design/decisions.md 的冻结基线章节。

任务：实现 P3-T080 —— 管理端「管理侧 MCP 接入指引」置顶「一条命令安装（推荐）」，并同步 living 文档。
- AdminMcpGuideSection（apps/admin-web/src/components/identity/ApiTokensView.tsx）：面板展开后置顶新卡片，依次为前置说明（会安装 Agent Skill、写本机配置并注册 MCP stdio 桥接；令牌只存本机 0600 文件，不进 Agent 客户端配置）、步骤一「下载并安装 docfabric CLI」（内嵌现有 CliDownloadPanel inline 并带首次运行指引）、步骤二「运行安装命令」（可复制的 docfabric agent install --base-url <部署地址>，由 resolveAdminMcpEndpoint 的同源部署地址推导，不含令牌）、步骤三「重启或新开 Agent 会话」并列出自动注册与需手工粘贴的客户端范围。现有接入方式选择器与 mcpServers JSON 区块保留，标题改为「手动配置（备用）」。
- 修正存量文案：只读令牌可见的只读工具数由 11 改为 14（注册表 mcp.AdminMCPReadToolNames 的实际数量）。
- cliDownloadService.ts 的 cliInstallHint 之后新增按平台的首次运行指引（macOS：xattr -d com.apple.quarantine；Windows：SmartScreen「更多信息 → 仍要运行」；Linux：无），并在 CliDownloadPanel 的下载行展示。
- 新增纯函数服务 apps/admin-web/src/services/agentInstallService.ts 生成安装命令文本；测试 apps/admin-web/src/tests/p3-t080-agent-install-guide.test.ts（沿用 p3-t075 的 SSR + 卫生守卫写法）。
- docs/development/cli-and-ci.md：头部版本改为与 api/openapi.yaml 一致（0.104.0 / 295 操作），命令章节补 asset upload 与 agent，加入首次运行指引与 skill 目录说明。

验证：pnpm --dir apps/admin-web lint；pnpm --dir apps/admin-web test（或按该目录既有方式运行 node --test，须包含 p3-t080、p3-t075-mcp-stdio、p3-t077-cli-downloads）；pnpm lint。界面改动实测加载 / 空 / 错状态与键盘可达（复制按钮、tabIndex=0 的代码块）。

提交（硬性要求）：任务验收通过并更新 registry/evidence 后，先 git status 与 git diff --check，按任务范围 git add（绝不 git add -A / -u）并本地提交本次任务的全部代码与文档，保持干净工作树，不 push；随后把 P3-T081 的交接文件 docs/issues/handoffs/P3-T081-next-session.md 单独一笔提交，并在那份交接的启动提示词里同样写入本条提交要求（逐任务传播）。最后报告两个 commit SHA。

边界：不改读者侧接入配置；不回填令牌；不改传输选择器语义；不做代码签名；零契约变更；不 push、不合并 main。
```

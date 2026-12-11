# Next Session Handoff — `P3-E12` 批次收口（下一候选：`v1.1` 批次 C Go CLI 与 CI/CD 集成）

- 交接生成时间：2026-12-11
- 当前分支：`codex/p3-e12-dual-mcp`（本地提交，**未 push、未合并 `main`**）
- 批次状态：`P3-E12` 六项（`P3-T050`～`P3-T055`）全部 `Done` / `self_review_passed`（自审）
- 当前候选：**`v1.1` 批次 C（DocFabric Go CLI 与 CI/CD 推送集成）**，尚未拆解登记为 Issue，等待用户明确调度；不得自动开工

## 1. 当前进度摘要

- `P3-T055` 已完成真实隔离全栈两轮验收（`round-1` + `round-2`，每轮 `48` checks），`0` fail / `0` unverified / `0` pageerror，`@axe-core/playwright` `0` critical·serious；机读报告 `passed=true` / `rounds=2` / `totalChecks=96`。
- `0003 → 0004` 存量升级演练：空库 `0001..0004`（142 表 / 42 `z_core_change` 触发器 / 幂等 / 新列默认与约束）与存量全部 **142** 张既有表零漂移（139 表完整 `md5(row_to_json)` + 2 张新增列表按 0003 列投影 + `schema_migrations` ≤3 前缀）；存量站点 `mcp_enabled=true`、存量令牌 `access_scope='read_write'`、零伪造 outbox/审计。
- 真实全栈覆盖：公开/受限读者侧 `/_mcp`（协议矩阵、6 工具、2 类资源、搜索、开关即时 404、401/403 零泄露、撤权即时 403）、管理侧 `/mcp/v1`（Cookie-only 401、`read_only` 11 工具与全局 REST 403、跨组织 NOT_FOUND、17 工具红线、受控写/412/批注不改 ETag/提审/KdocDiffView/富块覆写/ARCHIVED/审计）、管理端双视口明暗 UI 与无障碍矩阵。
- 全仓根级门禁全部退出码 `0`：`toolchain:check`、`validate-contracts`、`codegen:check`、`db:smoke`、`db:constraints`、`core:integration`（`272/272` 零豁免）、`worker:smoke`、`lint`、`test`、`build`。
- 证据：[`P3-T055.md`](../evidence/P3-T055.md) · [`P3-T055-report.json`](../evidence/P3-T055-report.json) · [`P3-T055-acceptance.mjs`](../evidence/P3-T055-acceptance.mjs)；截图 [`screenshots/P3-T055`](../evidence/screenshots/P3-T055)。

## 2. 关键代码与契约锚点

- **契约与迁移**：
  - [`api/openapi.yaml`](../../../api/openapi.yaml)（`0.97.0` / 272 操作，`ApiTokenAccessScope`、`accessScope`、`mcpEnabled`）
  - [`api/fixtures/mcp-protocol.json`](../../../api/fixtures/mcp-protocol.json)（双端 MCP 协议共享固件）
  - [`backend/migrations/0004_mcp_and_token_scopes.sql`](../../../backend/migrations/0004_mcp_and_token_scopes.sql)（142 表 / 42 触发器不变）
- **管理侧 MCP**：
  - [`backend/internal/mcp/server.go`](../../../backend/internal/mcp/server.go)（无状态 Streamable HTTP + JSON-RPC 2.0 内核）
  - [`backend/internal/core/mcp_admin.go`](../../../backend/internal/core/mcp_admin.go)（Bearer-only、11 只读 + 6 受控写、强 ETag、富块保护、`mcp.<tool>` 审计）
  - [`backend/internal/core/auth_identity.go`](../../../backend/internal/core/auth_identity.go)（`read_only` Bearer 在 `/api/v1/*` 写操作全局 `403`）
- **读者侧 MCP**：
  - [`apps/site-renderer/src/lib/readerMcp.ts`](../../../apps/site-renderer/src/lib/readerMcp.ts)（6 工具 + 2 资源）
  - [`apps/site-renderer/src/middleware.ts`](../../../apps/site-renderer/src/middleware.ts)（`/{mountPrefix}/_mcp` 挂载、受限站鉴权先于 `mcpEnabled`）
  - [`apps/site-renderer/src/lib/seo.ts`](../../../apps/site-renderer/src/lib/seo.ts)（`Disallow: /_mcp`）
- **管理端 UI**：
  - [`apps/admin-web/src/components/sites/SiteSettingsDistributionSection.tsx`](../../../apps/admin-web/src/components/sites/SiteSettingsDistributionSection.tsx)
  - [`apps/admin-web/src/components/identity/ApiTokensView.tsx`](../../../apps/admin-web/src/components/identity/ApiTokensView.tsx)
- **验收剧本惯例**：[`P3-T055-acceptance.mjs`](../evidence/P3-T055-acceptance.mjs) · [`P3-T049-acceptance.mjs`](../evidence/P3-T049-acceptance.mjs) · [`scripts/acceptance-harness.mjs`](../../../scripts/acceptance-harness.mjs)
- **路线与规格**：[`ROADMAP.md`](../../plans/ROADMAP.md)（批次 C）· [`mcp-server-plan.md`](../../plans/mcp-server-plan.md) · [`mcp-server-spec.md`](../../design/mcp-server-spec.md) · [ADR-069](../../adr/ADR-069-dual-mcp-server.md)

## 3. 非目标与重要约束

- **不得自动开始批次 C**：批次 C 尚未完成范围拍板、ADR/Spec/Plan 冻结与 Issue 拆解登记；必须先由用户明确调度并按 AGENTS.md 走立项流程。
- **不得 push / 合并 `main`**：当前分支提交仅本地留存，等待用户明确授权后再处理推送、合并或发布。
- **不得重开历史门禁**：`P0-EXIT`～`P8-EXIT` 与 `P3-EXIT` 均保持已收口状态，`P3-E12` 是阶段退出后的扩展批次。
- **批次 C 边界（路线图口径，开工前须重新确认）**：单文件 Go CLI（`api push` / `doc sync` / `site build`）与 `docfabric mcp --endpoint ...` HTTP→stdio 桥接；严格复用 OpenAPI 契约与现有 API Token，不把 Git/PR 变成核心领域概念。
- **Go 工具链前置**：执行 Go/全仓命令前设置 `PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH" GOTOOLCHAIN=local`。

## 4. 下一会话启动提示词（可直接复制）

```text
请严格遵守 AGENTS.md 与 docs/README.md 的分层阅读协议，先行读取：
1. docs/issues/registry.json（确认 P3-E12 的 P3-T050～P3-T055 均为 Done）
2. docs/issues/handoffs/P3-E12-closeout-next-session.md 与 docs/issues/evidence/P3-T055.md
3. docs/plans/ROADMAP.md（v1.1 批次 C：Go CLI 与 CI/CD 集成）与 docs/plans/mcp-server-plan.md

目标：在用户明确调度之前不要开工。若用户授权启动 `v1.1` 批次 C，则先完成范围拍板、冻结 ADR/Spec/Plan、拆解并登记 registry.json 与 phase README，再逐项实现与验收：
- 单文件 Go CLI `docfabric`：`api push`（同步 OpenAPI）、`doc sync`（Markdown/ZIP → 指定 Space 草稿）、`site build`（受控触发候选构建并轮询）；
- `docfabric mcp --endpoint ...` 将远端 HTTP MCP 桥接为本地 stdio，兼容主流 IDE/桌面 Agent；
- 严格复用 OpenAPI 0.97.0 与现有 API Token/read_only 守卫，不引入 Git/PR 领域概念；
- 完成后运行全仓根级门禁（PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH" GOTOOLCHAIN=local）：pnpm toolchain:check && pnpm validate-contracts && pnpm codegen:check && pnpm db:smoke && pnpm db:constraints && pnpm core:integration && pnpm worker:smoke && pnpm lint && pnpm test && pnpm build，并编写证据与交接后仅在当前分支本地提交（不要 push 或自动合并 main）。
```

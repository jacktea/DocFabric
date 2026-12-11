# Next Session Handoff — P3-T051（Go 无状态 MCP 协议内核与管理侧 `/mcp/v1` 只读工具集）

- 交接生成时间：2026-12-11
- 当前分支：`codex/p3-e12-dual-mcp`
- 前置完成任务：[`P3-T050`](../phase-3/P3-T050.md)（已于 2026-12-11 标记 `Done` / `self_review_passed`，证据见 [`P3-T050.md`](../evidence/P3-T050.md)）
- 当前候选任务：[`P3-T051`](../phase-3/P3-T051.md)（当前状态 `Ready`，可与 [`P3-T053`](../phase-3/P3-T053.md)、[`P3-T054`](../phase-3/P3-T054.md) 并行开发，等待用户授权启动）

## 1. 当前进度摘要

- `P3-T050` 已完成 OpenAPI `0.97.0`（272 操作不变）、共享协议固件 `api/fixtures/mcp-protocol.json`（`18` 条 Streamable HTTP 用例 + `4` 条 `isError` 封套）、前向迁移 `0004_mcp_and_token_scopes.sql`（142 表 / 42 `z_core_change`），并在 Core 中完成 `authPrincipal.AccessScope` 解析、API 令牌 `accessScope` 持久化与 `/api/v1/*` 全局 `read_only` 写阻断（`403 FORBIDDEN`）。
- 现可在不改动数据库迁移与 OpenAPI 的前提下直接构建 `backend/internal/mcp/` 与管理侧 `/mcp/v1` 只读服务。

## 2. 关键代码与契约锚点

- **设计依据**：
  - [ADR-069](../../adr/ADR-069-dual-mcp-server.md) §D3、§D5
  - [mcp-server-spec.md](../../design/mcp-server-spec.md) §1、§2.2、§4.1
  - [P3-T051 Issue 规格](../phase-3/P3-T051.md)
- **共享协议固件**：
  - [`api/fixtures/mcp-protocol.json`](../../../api/fixtures/mcp-protocol.json)（必须在 Go 单测中直接读取校验全量 `surface: "both" | "admin"` 用例与 `toolErrorEnvelopes`）
- **后端复用锚点**：
  - [`backend/internal/server/server.go`](../../../backend/internal/server/server.go)（挂载精确路径 `/mcp/v1`，不经过 `publicReaderCORS`）
  - [`backend/internal/core/auth_identity.go`](../../../backend/internal/core/auth_identity.go)（注意 `/mcp/v1` **仅解析 `Authorization: Bearer`** 并明确拒收 `docfabric_session` Cookie；复用 `identity_credentials` 校验与 `AccessScope` 字段，同时拦截 `must_change_password = true`）
  - Core 只读数据/领域模块：`backend/internal/core/{projects,space_tree,documents,search,document_annotations,faqs,project_governance,api_definitions}.go` 与 `backend/internal/transfer/markdown/export.go`（用于 `get_document` / `get_faq` Markdown 导出及富块 `lossyBlocks` 扫描）

## 3. 非目标与重要约束

- **不实现 6 个管理侧写工具**（归 [`P3-T052`](../phase-3/P3-T052.md)）；`read_only` 写工具列表隐藏与拒写由框架接口隔离并在 `P3-T052` 补齐写工具接入。
- **不引入新第三方 Go 依赖**（保持 `backend/go.mod` 零新增依赖），不修改 `apps/site-renderer`、`apps/admin-web`、`api/openapi.yaml` 或 `backend/migrations/*`。
- **安全红线**：
  - 仅凭 Cookie 调用 `/mcp/v1` 必须返回 `401` + `WWW-Authenticate: Bearer`；
  - 跨组织目标、非成员或无 `read` 权限的 Space/Document 统一返回 `isError: true` + `code: "NOT_FOUND"` 掩码；
  - `search_admin` 严格按 Space/Document 实时 `read` 权限裁剪，禁止泄露标题或计数；
  - 所有响应携带 `Cache-Control: no-store`、`X-Content-Type-Options: nosniff`。

## 4. 下一会话启动提示词（可直接复制）

```text
请严格遵守 AGENTS.md 与 docs/README.md 的分层阅读协议，先行读取：
1. docs/issues/registry.json（确认 P3-T050 为 Done，P3-T051 为 Ready）
2. docs/issues/phase-3/P3-T051.md 与 docs/issues/handoffs/P3-T051-next-session.md
3. docs/adr/ADR-069-dual-mcp-server.md（§D3、§D5）与 docs/design/mcp-server-spec.md（§1、§2.2、§4.1）

目标：在当前分支 `codex/p3-e12-dual-mcp` 认领并完成 P3-T051（Go 无状态 MCP 协议内核与管理侧 `/mcp/v1` 只读工具集）：
1. 新建零新外部依赖的 `backend/internal/mcp/` 无状态 Streamable HTTP + JSON-RPC 2.0 内核（仅放行 POST、`Content-Type: application/json` 415、1 MiB 上限 413、通知 202、批量 -32600、协议版本协商 `2025-06-18`/`2025-03-26`、`initialize`/`ping`/`tools/list`/`tools/call`、管理侧 `resources/*` 返回 -32601、三层错误模型与 `isError: true` 结构化封套），编写单元测试直接消费 `api/fixtures/mcp-protocol.json` 校验一致。
2. 在 `backend/internal/server/server.go` 挂载 `/mcp/v1`（不开启 `publicReaderCORS`），强制 Bearer-only 鉴权（拒收 `docfabric_session` Cookie 返回 401 + `WWW-Authenticate: Bearer`），透传 `AccessScope` 与 `OrganizationScope`。
3. 实现全部 11 个只读管理工具（`list_projects`、`list_spaces`、`get_space_tree`、`search_admin`、`get_document`、`list_document_annotations`、`list_faqs`、`get_faq`、`get_project_governance`、`list_api_definitions`、`get_api_contract`），落实实时 RBAC、组织范围隔离、`NOT_FOUND` 掩码、`get_document`/`get_faq` Markdown 导出与 `lossyBlocks` 扫描。
4. 约束：不实现写工具（归 P3-T052），不改 `site-renderer`/`admin-web`/OpenAPI/迁移；Go 命令前置 `PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH" GOTOOLCHAIN=local`。跑通 `go test ./internal/mcp/... ./internal/core/... ./internal/server/...`、`pnpm core:integration`、`pnpm lint`、`pnpm test`、`pnpm build`，更新 Execution Record / evidence / registry 与 `P3-T052` 交接提示词后本地提交本任务代码（不要 push）。
```

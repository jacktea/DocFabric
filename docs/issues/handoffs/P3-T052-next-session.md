# Next Session Handoff — P3-T052（管理侧 `/mcp/v1` 受控写工具集、富块覆写保护与审计红线回归）

- 交接生成时间：2026-12-11
- 当前分支：`codex/p3-e12-dual-mcp`
- 前置完成任务：[`P3-T051`](../phase-3/P3-T051.md)（已于 2026-12-11 标记 `Done` / `self_review_passed`，证据见 [`P3-T051.md`](../evidence/P3-T051.md)）
- 当前候选任务：[`P3-T052`](../phase-3/P3-T052.md)（当前状态 `Ready`，等待用户授权启动）

## 1. 当前进度摘要

- `P3-T051` 已交付零外部依赖的 Go 无状态 MCP 协议内核（`backend/internal/mcp/`）、`/mcp/v1` 精确路由挂载与 Bearer-only 鉴权（拒收 `docfabric_session` Cookie、拦截 `must_change_password`、透传 `AccessScope` 与 `OrganizationScope`）以及全部 11 个只读管理工具，并已通过 `mcp-protocol.json` 一致性测试与 `pnpm core:integration`。
- `mcp.Server` 已内置 `ReadOnly: false` 工具的 `read_only` 隐藏（`tools/list`）与拒写封套（`isError: true` + `TOKEN_SCOPE_READ_ONLY`），`core.ScanLossyKDocBlocks` 也已就绪，可在 `backend/internal/core/mcp_admin.go` 直接扩展 6 个受控写工具。

## 2. 关键代码与契约锚点

- **设计依据**：
  - [ADR-069](../../adr/ADR-069-dual-mcp-server.md) §D5
  - [mcp-server-spec.md](../../design/mcp-server-spec.md) §2.2、§4.2
  - [P3-T052 Issue 规格](../phase-3/P3-T052.md)
- **已有 MCP 内核与管理侧只读实现**：
  - [`backend/internal/mcp/types.go`](../../../backend/internal/mcp/types.go) 与 [`backend/internal/mcp/server.go`](../../../backend/internal/mcp/server.go)（含 `ReadOnly: false` 工具作用域隔离、`ToolErrPreconditionFailed`、`ToolErrLossyOverwrite`、`ToolErrArchived`）
  - [`backend/internal/core/mcp_admin.go`](../../../backend/internal/core/mcp_admin.go)（`newAdminMCPServer`、`lookupBearerCaller`、`ScanLossyKDocBlocks`）
- **待复用的 Core 写事务与 Markdown 解析锚点**：
  - Markdown 解析与 KDoc V1 转换：[`backend/internal/transfer/markdown/parse.go`](../../../backend/internal/transfer/markdown/parse.go)
  - Document 草稿/修订提审/批注：[`backend/internal/core/documents.go`](../../../backend/internal/core/documents.go)、[`working_copies.go`](../../../backend/internal/core/working_copies.go)、[`revisions.go`](../../../backend/internal/core/revisions.go)、[`document_annotations.go`](../../../backend/internal/core/document_annotations.go)
  - FAQ 草稿与修订提审：[`backend/internal/core/faqs.go`](../../../backend/internal/core/faqs.go)、[`faq_working_copies.go`](../../../backend/internal/core/faq_working_copies.go)、[`faq_revisions.go`](../../../backend/internal/core/faq_revisions.go)
- **共享错误封套固件**：
  - [`api/fixtures/mcp-protocol.json`](../../../api/fixtures/mcp-protocol.json) 中的 `tool-error-token-scope-read-only`、`tool-error-precondition-failed`、`tool-error-lossy-overwrite`

## 3. 非目标与重要约束

- **红线禁令**：`/mcp/v1` 绝不注册任何包含 `approve`、`reject`、`activate`、`rollback`、`deactivate`、`purge`、`delete`、`permission`、`role`、`member`、`token`、`oidc`、`secret` 的工具；`submit_document_for_review` / `submit_faq_for_review` 只推进至 `in_review`，绝不自动批准或影响线上站点。
- **事务级审计**：所有写工具必须复用 Core 事务模型，在事务内写入 `set_config('docfabric.actor_id', principal.UserID, true)`、`set_config('docfabric.operation', 'mcp.<tool_name>', true)` 与随机 `mutation_id`（并在集成测试断言 `core_change_audit` 与 Outbox 触发）。注意检查 `scripts/core-integration.mjs` 中 `core-events-contract` 对 `events.operations` 的校验：若写工具写出的 `docfabric.operation` 为 `mcp.<tool>` 且触发 `outbox_events` / `core_change_audit`，须核对 `packages/core-events/` 或 `scripts/core-integration.mjs` 契约口径是否允许 `mcp.*` 操作名！
- **禁止修改无关模块**：不修改 `apps/site-renderer`、`apps/admin-web`、`api/openapi.yaml` 或 `backend/migrations/*`。

## 4. 下一会话启动提示词（可直接复制）

```text
请严格遵守 AGENTS.md 与 docs/README.md 的分层阅读协议，先行读取：
1. docs/issues/registry.json（确认 P3-T051 为 Done，P3-T052 为 Ready）
2. docs/issues/phase-3/P3-T052.md 与 docs/issues/handoffs/P3-T052-next-session.md
3. docs/adr/ADR-069-dual-mcp-server.md（§D5）与 docs/design/mcp-server-spec.md（§2.2、§4.2）

目标：在当前分支 `codex/p3-e12-dual-mcp` 认领并完成 P3-T052（管理侧 `/mcp/v1` 受控写工具集、富块覆写保护与审计红线回归）：
1. 在 `backend/internal/core/mcp_admin.go` 注册并实现 6 个受控写工具（`create_document_draft`、`update_document_draft`、`submit_document_for_review`、`add_document_annotation`、`upsert_faq_draft`、`submit_faq_for_review`，`ReadOnly: false`），确保 `read_only` Bearer 令牌在 `tools/list` 隐藏写工具并在直接 `tools/call` 时返回 `isError: true` + `TOKEN_SCOPE_READ_ONLY`。
2. 落实 `transfer/markdown.Parse` 校验转 KDoc V1、强 `etag` 乐观锁（失配返回 `PRECONDITION_FAILED` 附 `details.currentEtag`）、基于 `ScanLossyKDocBlocks` 的富块覆写保护（未传 `confirmLossyOverwrite: true` 返回 `LOSSY_OVERWRITE_REQUIRES_CONFIRMATION` 附 `details.lossyBlocks`）、归档冻结（`ARCHIVED`）、`add_document_annotation` `viewer`+ 放行且不改 `WorkingCopy` ETag，以及事务内 `docfabric.actor_id` / `docfabric.operation = 'mcp.<tool>'` 审计写入（核对 `core_change_audit` 与 `core-events` 契约一致性）。
3. 编写完整单元测试与集成测试（覆盖 `read_only` 拒写、强 `etag`、富块拦截与显式确认、归档冻结、`viewer` 越权拒写与批注放行、`core_change_audit` 真实记录以及静态/运行期红线工具零暴露），不修改 `apps/site-renderer`、`apps/admin-web`、`api/openapi.yaml` 与数据库迁移。
4. Go 命令前置 `PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH" GOTOOLCHAIN=local`。跑通 `go test ./internal/mcp/... ./internal/core/... ./internal/server/...`、`pnpm validate-contracts`、`pnpm core:integration`、`pnpm lint`、`pnpm test`、`pnpm build`，更新 Execution Record / evidence / registry 与下一候选任务交接提示词后本地提交（不要 push）。
```

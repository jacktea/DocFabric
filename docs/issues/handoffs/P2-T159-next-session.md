# P2-T159 下一会话交接提示词（文档模板库 Core API、内置种子模板与 `.dfpkg` 导入导出复用）

## 进度摘要

- `P2-T158` 已 **Done / `self_review_passed`（自审）**：OpenAPI `0.106.0`、Go/TS codegen、前向迁移 `0018_editorial_productivity.sql`、manifest 与断言脚本、fixtures/协议文档全部完成并本地验证通过（`validate-contracts`、`codegen:check`、`db-migrate.test.mjs`、`db:smoke`、`db:constraints`、`lint` 均 exit `0`）；未 push、未合并、未打 tag。
- `P2-T159` 当前为 **`Planned`**，依赖 `P2-T158` 已完成；本任务尚未开工。

## 代码与契约锚点

- 分支：`codex/v1.2c-editorial-productivity`（基于 `main@35d05c03`，保留工作区已有改动）。
- 契约：`api/openapi.yaml`（`0.106.0`，313 操作）已冻结模板 9 操作与 Schema：
  - 路径：`/projects/{projectId}/document-templates`（GET/POST）、`/projects/{projectId}/document-templates/{templateId}`（GET/PUT/DELETE）、`/projects/{projectId}/document-templates/{templateId}/create-document`（POST）、`/projects/{projectId}/document-templates/import`（POST multipart）、`/projects/{projectId}/document-templates/{templateId}/export`（GET 返回 `application/vnd.docfabric.package+zip`）、`/documents/{documentId}/save-as-template`（POST）。
  - Schema：`DocumentTemplateCategory`、`DocumentTemplateSource`、`DocumentTemplateWarning`、`DocumentTemplateSummary`、`DocumentTemplate`（详情含 `body`、`warnings[]` 可选）、`DocumentTemplateList`、`CreateDocumentTemplate`、`ReplaceDocumentTemplate`、`CreateDocumentFromTemplate`（`targetSpaceId`/`title` 必填，可选 `locale`/`audience`/`slug`/`ownerUserId`/`parentNodeId`/`position`）、`SaveDocumentAsTemplate`（`name`/`locale` 必填）、`ImportDocumentTemplatePackage`（multipart `file`/`fileName` 及可选 `locale`/`spaceId`/`name`/`description`/`category`/`defaultAudience`/`titlePattern`/`inlineMissingSnippets`）、`TemplateNameConflictProblem`（`409 TEMPLATE_NAME_CONFLICT`）、`BuiltinTemplateReadOnlyProblem`（`409 BUILTIN_TEMPLATE_READ_ONLY`）、`TemplateOperationProblem`。
  - 生成代码：`backend/internal/coreapi/api.gen.go`、`packages/core-client/src/schema.gen.ts`、`backend/internal/codegenspike/replay.gen.go`、`tools/codegen/manifest.json`。任何 OpenAPI 变更后必须重跑 `pnpm codegen` 并过 `pnpm codegen:check`。
- 当前 14 个新操作在 `backend/internal/core/editorial_productivity_stubs.go` 为 `ErrNotImplemented`（501）存根；P2-T159 实现并替换其中 9 个模板方法（`ListDocumentTemplates`、`CreateDocumentTemplate`、`GetDocumentTemplate`、`UpdateDocumentTemplate`、`DeleteDocumentTemplate`、`CreateDocumentFromTemplate`、`SaveDocumentAsTemplate`、`ExportDocumentTemplatePackage`、`ImportDocumentTemplatePackage`），不要动 `P2-T160` 的 5 个方法（可拆分清理存根文件）。
- 迁移：`backend/migrations/0018_editorial_productivity.sql`（18 迁移 / 134 表 / 44 `z_core_change`）已创建 `document_templates`（复合外键、不可变触发器 `document_templates_identity_guard`、同 scope `lower(name)` 唯一索引、`asset_references`/`drawing_references` 触发器、`z_core_change`），并提供 `project_editorial_settings` 等表；`0001..0017` 不可改。
- 既有锚点：`backend/internal/transfer/nativepkg/`（`.dfpkg` V1 编解码/安全防线）、`backend/internal/kdoc/`、`backend/internal/core/http_routes.go`（路由注册、`allowedQueryByOp`、multipart/raw handler 方式参见 `native_import_http.go` / `document_import.go`）、`backend/internal/core/projects_http.go`（`ProjectHandler` 自定义路由包装）、`backend/internal/core/domain_documents.go`（`document_create_requests` 幂等）、`docs/issues/phase-2/P2-T159.md`、`docs/design/editorial-productivity-spec.md` §2.1/§3.1、`ADR-079` D1 与 Addendum。
- 证据基线：`docs/issues/evidence/P2-T158.md`；契约夹具 `api/fixtures/cases.json`（1012）、`api/fixtures/protocol.json`（2299/55）。P2-T159 新增业务行为测试与 `core:integration` 时需保持全部已声明操作（313）最终有真实 HTTP 抓包（本次因存根尚未跑 `core:integration`）。

## 非目标边界

- 不实现批量操作、审阅指派/候选、项目编校策略或 `ProjectCounts`/列表过滤后端（归 `P2-T160`）。
- 不改动前端 UI（归 `P2-T161`/`P2-T162`）。
- 不新增 `.dftpl` 格式、不升级 `.dfpkg` `formatVersion`；`templateMeta` 只作为 `manifest.json` 可选向前兼容字段。
- 不修改历史迁移 `0001..0017`；未经授权不 push、合并 `main`、打 tag 或发布；不新增第 5 类角色，不扩展 ADR-071 8 类 Webhook 枚举。
- 模板建文只落 `draft` `WorkingCopy`，绝不自动提审、批准或发布。

## 必须同步处理的契约/运维事项

1. 迁移的 `z_core_change` 触发器目标 kind 为 `document_template` 与 `project_editorial_settings`；P2-T158 未改 `api/events/change.schema.json` 封闭枚举。实现写入审计 GUC/操作名时，请同步更新 Core Events Schema/fixtures（包括模板操作名与 `document_template` kind）并核验所有 Worker `core.change.v1` 消费者安全 noop ack。
2. 新模板 GET 当前返回强 `ETag` 但未声明 `304`/`If-None-Match`；如实现条件 GET，须同步更新 `backend/internal/core/testdata/conditional_get.json`、`conditional_get.go` 与契约测试。
3. 模板端点统一挂在 `/projects/{projectId}/document-templates/...`，内置 ID 使用 `builtin_prd` / `builtin_sop` / `builtin_postmortem` / `builtin_release_notes`；`saveDocumentAsTemplate` 从源文档解析 `projectId`。

## 可直接复制的下一会话启动提示词

```text
请认领并执行 DocFabric 本地 Issue P2-T159（P2-E34 / v1.2-C 文档模板库 Core API、内置种子模板与 .dfpkg 导入导出复用）。

开始前按 docs/README.md 分层加载：
- AGENTS.md
- docs/issues/registry.json（确认 P2-T159 为 Planned，依赖 P2-T158 已 Done，等用户调度后再认领）
- docs/issues/phase-2/P2-T159.md
- docs/issues/evidence/P2-T158.md
- docs/issues/handoffs/P2-T159-next-session.md
- docs/adr/ADR-079-editorial-productivity-templates-bulk-review-command.md（D1 与 2026-12-20 Addendum）
- docs/design/editorial-productivity-spec.md（§2.1、§3.1）

目标与边界：
- 当前分支 codex/v1.2c-editorial-productivity（基于 main@35d05c03）；保留工作区已有修改，不 reset 他人工作。
- 基于已冻结的 OpenAPI 0.106.0 与迁移 0018 实现 9 个模板操作（/projects/{projectId}/document-templates/... + save-as-template）、4 套 builtin_* 内置 KDoc 模板、blockId/occurrenceId 重生成、.dfpkg V1 导入导出 templateMeta/多语种 locale/ADR-078 D6、引用保护、审计与 Keyset/If-Match；替换 backend/internal/core/editorial_productivity_stubs.go 中对应的 9 个 501 存根，并接入 http_routes.go/query 校验/路由。
- 不得实现 P2-T160 的批量操作、审阅指派/候选、项目编校策略，也不改前端或历史迁移 0001..0017，不升级 .dfpkg formatVersion，不 push/合并/tag。
- 同步补齐 Core Events/Worker noop ack 等交接提示中列出的后续事项；运行 Go/集成命令前设置 PATH="$HOME/.go/go1.25.5/bin:$PATH" GOTOOLCHAIN=local。
- 完成后按 P2-T159 验收跑对应测试与 pnpm core:integration，记录 Execution Record、证据文件与自审状态，并更新 registry/STATUS/交接，不 push、不合并 main、不打 tag。
```

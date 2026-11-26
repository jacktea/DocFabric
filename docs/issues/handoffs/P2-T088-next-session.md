# Next Session Handoff — P2-T088

- 生成时间：2026-11-26（由 `P2-T087` Done 收尾时创建）
- 目标任务：[P2-T088](../phase-2/P2-T088.md) — Core FAQ（含单语种）与 API 文档两级删除服务及 Worker 搜索/AI 联动
- 当前状态：**Planned**（待下一会话人工粘贴授权启动；本交接文档不构成执行授权）
- 前置分支基线：`codex/content-deletion-trash`（紧接 `P2-T087` 本地提交）
- 前置环境约定：所有 Go / `core:integration` / `validate-contracts` / 根级 `lint-test-build` 命令均需前置 `PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH" GOTOOLCHAIN=local`

## 1. 当前进度与上下文摘要

1. **已完成（`P2-T086` + `P2-T087`，均 Done / `self_review_passed`，本地未 push）**：
   - `P2-T086` 已交付 OpenAPI `0.84.0`（225 操作）、Core Events V1（84 操作）、`AdminClassification`、Go/TS codegen 及前向迁移 `0063_content_deletion_and_trash.sql`（含部分唯一索引 `api_definitions_project_slug_active_key`、FAQ/API 软删除列、`core_faq_revision_immutable`/`immutable_faq_editorial_decision`/`core_api_definition_revision_immutable` 触发器 `docfabric.purge_confirmed='true'` 豁免、`publication_api_payloads` FK 解耦与 `AFTER DELETE` 资产引用触发器）。
   - `P2-T087` 已完成 Document（含单语种）与空间回收站全部 9 个操作，并从 [content_deletion_stubs.go](../../../backend/internal/core/content_deletion_stubs.go) 移除对应 9 个占位；[content_deletion_stubs.go](../../../backend/internal/core/content_deletion_stubs.go) 目前仅剩 `P2-T088` 的 15 个 FAQ / API 占位方法：
     - FAQ：`/projects/{projectId}/faqs/trash`（`GET`）、`/projects/{projectId}/faqs/trash/empty`（`POST`）、`DELETE /faqs/{faqId}`、`POST /faqs/{faqId}/restore`、`DELETE /faqs/{faqId}/purge`、`POST /faqs/{faqId}/variants`、`DELETE /faqs/{faqId}/variants/{locale}`、`POST /faqs/{faqId}/variants/{locale}/restore`、`DELETE /faqs/{faqId}/variants/{locale}/purge`；
     - API：`GET /api-definitions/{apiDefinitionId}/delete-preflight`、`DELETE /api-definitions/{apiDefinitionId}`（新两级删除+强制解绑）、`POST /api-definitions/{apiDefinitionId}/restore`、`DELETE /api-definitions/{apiDefinitionId}/purge`、`GET /projects/{projectId}/api-definitions/trash`、`POST /projects/{projectId}/api-definitions/trash/empty`。

## 2. 关键代码与契约锚点

1. **Core 复用锚点**：
   - 可直接复用 [document_deletion.go](../../../backend/internal/core/document_deletion.go) 中的 `parseConfirmBody`、`userDisplayName`、`core_change_audit`（注意清空回收站需将 `docfabric.operation` 切换为 `'faq-purge'` / `'faq-variant-purge'` / `'api-definition-purge'` 以严格匹配 `change.schema.json`）；
   - [projects_http.go](../../../backend/internal/core/projects_http.go) 已注册 `LAST_ACTIVE_VARIANT`、`NOT_IN_TRASH`、`ALREADY_IN_TRASH` problem 映射，且对已挂载占位有参考模式；注意核对 `api/openapi.yaml` 中 `getFaq` 200 响应新增的强 `ETag` 与 `ApiDefinition.slugReallocated`、`Faq.deletedVariants`、`SiteDeletionBindingKind = "site_source_api_definition"`；
   - FAQ / API 模块文件：`backend/internal/core/faqs.go`、`faq_working_copies.go`、`faq_revisions.go`、`faq_categories.go`、`faq_publications.go`、`api_definitions.go`、`api_publications.go`、`document_health.go`（`apiRef` 健康检查）、`publications.go`（API/FAQ 来源隔离）；注意 `api_definitions_integration_test.go` 中的旧 `deleteApiDefinition`（`204` / `409 API_DEFINITION_HAS_REVISIONS`）断言需按 `0.84.0` 契约改造。
2. **Search Projection & Worker AI 联动锚点**：
   - `backend/internal/search/`、`backend/cmd/admin-search-rebuild/`、`backend/cmd/reader-search-rebuild/`：管理端索引加载与增量查询需双过滤 `deleted_at IS NULL`（实体与变体）。
   - `backend/internal/worker/search_projection.go`（`AdminSearchProjectionHandler`）：消费软删、单语种删除（重投影活跃语种并清理已删语种残留索引文档 ID）、还原与彻底删除事件。
   - `backend/internal/worker/ai_jobs.go`：翻译任务执行读写前再次校验 `documents.deleted_at IS NULL` 与源/目标 `document_variants.deleted_at IS NULL`，被删则取消/失败，绝不复活已删语种。
3. **全量 `core:integration` 脚本注意点**：
   - 将 `TestDocumentDeletionIntegration` 与 `P2-T088` 新增集成测试名一并加入 [scripts/core-integration.mjs](../../../scripts/core-integration.mjs) L289 `-run` 正则，使 `coveredOperations`（225 个 OpenAPI 操作）与 `events.operations`（84 个事件）达到 100% 覆盖；
   - **重要提示**：[scripts/core-integration.mjs](../../../scripts/core-integration.mjs) L661-L666 会校验所有 `target.kind='document_revision'` / `'api_definition_revision'` 事件均能在 `document_revisions` / `api_definition_revisions` 中查到源行，但两级彻底删除触发 `DELETE` 时会产生 `change="deleted"` 的事件且源行已物理删除；`P2-T088` 接入全量 `core:integration` 时需为 `change='deleted'` 分支放行或核对审计存在性，避免误报错。

## 3. 非目标边界

- 不修改 `apps/admin-web` UI（归 [P2-T089](../phase-2/P2-T089.md)）。
- 不实现 Phase 9 阶段 B 的 `admin_chunks` / `reader_chunks` 向量索引（归 `P9-T007`）。
- 不回改已冻结的 `0001..0063_*.sql` 迁移（仅实现运行态逻辑与测试）。

## 4. 下一会话可直接复制的启动提示词

```text
请执行 P2-T088（Core FAQ 含单语种与 API 文档两级删除服务及 Worker 搜索/AI 联动 / 依赖 P2-T086 已 Done，前置文档与单语种服务 P2-T087 已 Done）。粘贴本提示词即授权将 P2-T088 从 Planned 转入 In Progress，在分支 codex/content-deletion-trash 本地推进并本地提交（不 push）。

按 AGENTS.md 分层阅读协议加载：docs/issues/registry.json（P2-T088 条目）→ docs/issues/phase-2/P2-T088.md → docs/issues/handoffs/P2-T088-next-session.md → docs/adr/ADR-060-content-deletion-trash-and-force-unbind.md → docs/design/content-deletion-and-trash-spec.md → docs/plans/content-deletion-and-trash-plan.md §3 & §4。先在 registry.json 与 P2-T088.md Execution Record 登记认领（Owner、In Progress、基线 codex/content-deletion-trash）。

环境前置要求：所有 Go / core:integration / validate-contracts / 根级 lint-test-build 命令均须显式前置 PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH" GOTOOLCHAIN=local。

核心实施范围：
1. 在 backend/internal/core/ 替换 content_deletion_stubs.go 剩余全部 FAQ（含单语种）与 API 文档（含 getApiDefinitionDeletePreflight、deleteApiDefinition force:true 原子解绑站点、site_source_api_definition、restore/purge/trash/empty）共 15 个 OpenAPI 0.84.0 操作，并补齐 getFaq 200 ETag、Faq.deletedVariants、ApiDefinition.slugReallocated 及全部读写/分类/发布来源/apiRef 健康检查 deleted_at IS NULL 隔离（保留历史 publication_api_payloads 与 publication_faq_payloads 零破坏）。
2. 在 backend/internal/search/、backend/cmd/admin-search-rebuild/ 与 backend/internal/worker/ 完成管理搜索双过滤（deleted_at IS NULL）、AdminSearchProjectionHandler 增量删除/单语种清理/还原与重投影、以及 ai_jobs 翻译前对已删 Document/Variant 的防复活校验。
3. 同步改造 backend/internal/server/api_definitions_integration_test.go 并补充 FAQ 与 API 两级删除、搜索投影与 AI 防复活集成测试；更新 scripts/core-integration.mjs 纳入 Document/FAQ/API 全部删除套件并处理 change='deleted' 历史修订校验规则。
4. 运行全量门禁：cd backend && go test -count=1 ./...、pnpm core:integration、pnpm validate-contracts && pnpm codegen:check && pnpm lint && pnpm test && pnpm build（全部退出码 0）。完成后写 docs/issues/evidence/P2-T088.md、自审置 Done、为下一候选任务 P2-T089 生成交接文件并在本地提交。
```

# P9-T013 下一会话交接 — Core 跨实体生成入队/提交 API 与 Worker `ai.job.v1` 异步消费

- 生成时间：2026-12-02
- 当前分支 / 基线：`codex/ai-phase2-cross-entity`（基于 `P9-T012` 本地完成态，未 push）
- 当前契约事实：OpenAPI **0.93.0 / 261 操作**；cases **848**；protocol **1921 / 51 序列**；数据库迁移 **68 份 / 137 表 / 42 `z_core_change` 触发器**（零新迁移）
- 批次状态：`P9-E05` 中 `P9-T011` 与 `P9-T012` 均已 **Done / `self_review_passed`（自审）**；**`P9-T013`～`P9-T016` 保持 `Planned` 待用户授权**

## 1. 当前进度摘要

1. `P9-T011` 已交付 OpenAPI `0.93.0`（4 新操作、封闭 Schema、`422 AI_SOURCE_SCOPE_INVALID` / `409 AI_JOB_ALREADY_APPLIED`、fixtures 与 codegen），`backend/internal/core/ai_cross_entity.go` 当前仍为 4 个 `ErrNotImplemented`（`501`）存根。
2. `P9-T012` 已在 `backend/internal/ai/cross_entity.go`（及 `kdoc_conv.go` 白名单扩展、`cross_entity_test.go`）交付纯 Go 跨实体引擎：
   - 多文档（1..5 篇）KDoc 纯文本抽取 + 48,000 字符按篇均分截断（`source_truncated`）；
   - `GenerateFaqDraftsWithChat` / `BuildFaqDraftsChatRequest` / `ParseFaqDraftsLLMOutput`（围栏剥离、问题 1..300、KDoc V1 转换校验）；
   - `AppendDocumentLinksToFaqKdoc(body, linkedDocs)`（幂等追加合法 `documentLink` 尾段并通过 `kdoc.Validate` + `kdoc.InspectDocumentLinks`）；
   - `SummarizeOpenAPIContract`（消费 `*coreapi.ApiDefinitionContract`，按操作边界 48,000 字符裁剪 + `contract_truncated`）；
   - `GenerateApiGuideWithChat` / `ConvertApiGuideOutputToKDoc` / `SanitizeApiGuideKDoc`（`apiRef` 严格核验目标 `apiDefinitionId` + 当前 Revision `operationId` 白名单，伪造引用降级为行内代码并记 `invalid_api_ref_stripped`）。
3. 证据：[P9-T012](../evidence/P9-T012.md)。

## 2. `P9-T013` 关键代码与契约锚点

- **待替换存根与路由**：
  - `backend/internal/core/ai_cross_entity.go`（`GenerateProjectFaqDrafts`、`CommitAiFaqDraftsJob`、`GenerateApiDefinitionGuide`、`CommitAiApiGuideJob`）；
  - `backend/internal/core/ai_translate.go`、`backend/internal/core/ai.go`（参考 `ai_jobs` 入队、`Idempotency-Key` 24h 重放、组织/项目 AI 开关校验、零正文计量与 `applyAiJob` 返回 `409 APPLY_AI_JOB_CONFLICT`）；
  - `backend/internal/core/faqs.go`、`backend/internal/core/faq_related_documents.go`、`backend/internal/core/document_links.go`（事务建 FAQ 草稿与 `validateFaqAnswerRefs`）；
  - `backend/internal/core/documents.go`、`backend/internal/core/api_definitions.go`（新建 `Document` + `DocumentVariant(draft)` + `DocumentWorkingCopy` + `space_nodes` 与 `openapiimport.Contract(document)` 读取）；
  - `backend/internal/server/server_test.go`（记得更新或替换 `TestAiCrossEntityRoutesReportBusinessGap` 中对 501 存根的断言！）。
- **Worker 与纯 Go 引擎**：
  - `backend/internal/worker/ai_jobs.go`（在 `AIJobScheduler` 扩展 `generate_faq_drafts` 与 `generate_api_guide` 分派，写零正文 `ai_usage_events` 并尊重 `cancelled` 状态）；
  - `backend/internal/ai/cross_entity.go`（直接调用 `GenerateFaqDraftsWithChat`、`AppendDocumentLinksToFaqKdoc`、`GenerateApiGuideWithChat`、`SanitizeApiGuideKDoc`、`SummarizeOpenAPIContract`）；
  - `backend/internal/openapiimport/normalized.go`（注意：数据库 `api_definition_revisions` 表列为 `document` 文本，而非持久化列 `normalized_contract`，需先查询 `document` 再调用 `openapiimport.Contract(document)` 派生 `*coreapi.ApiDefinitionContract`）。
- **集成与烟雾测试**：
  - `scripts/core-integration/`（补齐 4 个新操作真实 HTTP 抓包，`0` runtime-pending 豁免）；
  - `backend/internal/worker/ai_jobs_test.go` / `pnpm worker:smoke`。

## 3. 非目标边界（`P9-T013`）

- 不修改 `apps/admin-web`（归 `P9-T014` / `P9-T015`）；
- 不新增数据库迁移（保持 68 迁移 / 137 表）；
- 不读取 `document_annotation_threads` / `document_annotation_comments` 等批注表；
- 不自动提交审核、批准、创建正式 Revision、索引或激活站点发布；
- 不实现 Vision / Embedding 依赖。

## 4. 启动前必核对的已知口径差异

延续 `P9-T011` 记录的口径差异：`docs/design/ai-phase2-cross-entity-spec.md §4` 将 `AI_FEATURE_DISABLED` 写作 `409`，而既有 AI 契约（`translateDocumentVariant`、`askProjectAi`、`askPublicSiteAi`）与 OpenAPI `0.93.0` 4 个新操作均使用 `403`（`ForbiddenProblem`）。实现 `P9-T013` 前须按既有 AI 契约与 `api/openapi.yaml` 一致性确认该状态码（除非用户要求统一修订规格与全部 AI 契约，不要让新端点偏离 `0.93.0` 契约）。

## 5. 可直接复制使用的下一会话启动提示词

```text
请严格遵守 AGENTS.md 与 docs/README.md 的分层阅读协议，按 L0→L2 顺序加载：
1. docs/issues/registry.json（确认 P9-T011、P9-T012 为 Done，P9-T013～P9-T016 为 Planned）
2. docs/issues/phase-9/P9-T013.md 与 docs/issues/phase-9/README.md#p9-e05
3. docs/adr/ADR-063-ai-phase2-cross-entity-generation.md、docs/design/ai-phase2-cross-entity-spec.md、docs/plans/ai-phase2-cross-entity-plan.md
4. 当前实现事实：backend/internal/ai/cross_entity.go、backend/internal/core/ai_cross_entity.go、backend/internal/core/ai_translate.go、backend/internal/core/faqs.go、backend/internal/core/documents.go、backend/internal/core/api_definitions.go、backend/internal/worker/ai_jobs.go
5. docs/issues/evidence/P9-T012.md 与 docs/issues/handoffs/P9-T013-next-session.md（本文件）

请开始执行 P9-T013（Core 跨实体生成入队/提交 API 与 Worker ai.job.v1 异步消费）：

1. 保持零数据库迁移与零前端改动；先核对 P9-T011/P9-T012 交接中记录的 `AI_FEATURE_DISABLED`（403 vs 409）口径，严格对齐 OpenAPI 0.93.0。
2. 在 backend/internal/core/ai_cross_entity.go 实现 4 个真实 Core 操作（替换 501 存根），并确保 `applyAiJob` 对二期任务返回 `409 APPLY_AI_JOB_CONFLICT`：
   - `generateProjectFaqDrafts`：校验 AI 开关、未归档、FAQ edit 与全选源文档实时 read/locale/approved_revision（失败统一 `422 AI_SOURCE_SCOPE_INVALID` 不泄露标题）、校验 `defaultCategoryIds`、支持 `Idempotency-Key` 24h 回放，写入 `ai_jobs` + `outbox_events(ai.job.v1)` 返回 `202`；
   - `commitAiFaqDraftsJob`：`FOR UPDATE` 锁 `ai_jobs` 防重入（`409 AI_JOB_ALREADY_APPLIED`）、`Idempotency-Key` 回放、复核源文档 read 权限与分类、调用 `ai.AppendDocumentLinksToFaqKdoc` 与 `validateFaqAnswerRefs`，同事务批量建 `faqs` + `faq_variants(draft)` + `faq_working_copies` + `faq_category_assignments`，置 `applied_at` 返回 `201`；
   - `generateApiDefinitionGuide`：校验 API/revision 有效、目标 Space 实时 edit 且未归档、`parentNodeId` 归属与 `operationIds` 真实存在（无效 `422 AI_SOURCE_SCOPE_INVALID`），入队 `ai_jobs(target_kind='api_definition_revision')` 返回 `202`；
   - `commitAiApiGuideJob`：`FOR UPDATE` 锁 `ai_jobs` 防重入（`409 AI_JOB_ALREADY_APPLIED`），调用 `ai.SanitizeApiGuideKDoc` 复核 `apiRef` 白名单，同事务按 ADR-056 创建 `Document` + `DocumentVariant(draft)` + `DocumentWorkingCopy` + `space_nodes`，置 `applied_at` 返回 `201`。
3. 在 backend/internal/worker/ai_jobs.go 扩展 `generate_faq_drafts` 与 `generate_api_guide` 分派执行：严格零批注表读取，通过 `openapiimport.Contract` + `backend/internal/ai/cross_entity.go` 生成并校验后落盘 `result_payload`，写零正文 `ai_usage_events` 并尊重 `cancelled`。
4. 补全 `scripts/core-integration` 261/261 全操作真实 HTTP 抓包（0 runtime-pending 豁免）与 `backend/internal/worker/ai_jobs_test.go` / `pnpm worker:smoke` Mock Chat 真实库测试；运行 `go test -v ./internal/core/... ./internal/worker/...`、`pnpm core:integration`、`pnpm worker:smoke`、`pnpm validate-contracts && pnpm codegen:check && pnpm lint && pnpm test && pnpm build` 全 exit 0。
5. 留存 `docs/issues/evidence/P9-T013.md` 与 `docs/issues/handoffs/P9-T014-next-session.md`（含 P9-T014/P9-T015 可并行提示），同步更新 registry/Issue/Phase README/STATUS，自审收口 P9-T013；保持后续任务为 Planned 待授权。
```

# P9-T004 下一会话交接与启动提示词

> 用法：在新会话中直接粘贴下方「下一会话启动提示词」代码块即可授权并启动 `P9-T004`（当前 `status: Ready`）。

## 当前进度摘要

- **分支与基线**：`codex/phase-9-ai`（已包含 `P9-T001`～`P9-T003` 本地交付，未 push）。
- **前置任务状态**：
  - `P9-T001`（**Done / `self_review_passed`**，[证据](../evidence/P9-T001.md)）：OpenAPI `0.82.0`、`0062_ai_foundation.sql`（62 迁移 / 130 表，含 `ai_jobs` 与 `ai_usage_events`）。
  - `P9-T002`（**Done / `self_review_passed`**，[证据](../evidence/P9-T002.md)）：`backend/internal/ai/` OpenAI-Compatible 客户端、Provider/SSRF/密文、`ai_usage_events` 零正文计量、Admin 设置 UI 与 Core 12 项基础操作。
  - `P9-T003`（**Done / `self_review_passed`**，[证据](../evidence/P9-T003.md)）：OpenAPI `0.83.0`（201 操作；新增 `streamProjectAiAuthoring`、`translateDocumentVariant`、`applyAiJob` 及 `AiVariantTranslationPreview` / `TranslateDocumentVariantRequest` / `ApplyAiJobRequest`）、[kdoc_conv.go](../../../backend/internal/ai/kdoc_conv.go)（KDoc V1 受控转换器 + `kdoc.NewFormal().Validate` 校验）、[authoring_context.go](../../../backend/internal/ai/authoring_context.go)（`AuthoringContextProvider` 插槽）、SSE 流式写作引擎（[ai_authoring.go](../../../backend/internal/core/ai_authoring.go)）以及 `translateDocumentVariant` / `applyAiJob` 权限/归档/`If-Match`(`428`) 预检 `501` 骨架（[permissions_guard.go](../../../backend/internal/core/permissions_guard.go)）。

## 下一任务（P9-T004）代码锚点与实施提醒

- **目标文档**：按 `AGENTS.md` 分层阅读协议加载 `docs/issues/registry.json`（`P9-T004`）→ `docs/issues/phase-9/P9-T004.md` → `docs/issues/handoffs/P9-T004-next-session.md` → `docs/adr/ADR-059-ai-authoring-translation-and-rag-knowledge-assistant.md`（D5）→ `docs/design/ai-capabilities-spec.md` §4.2。
- **关键契约与代码锚点**：
  - **OpenAPI `0.83.0` 既定契约**：
    - `POST /documents/{documentId}/ai/translate-variant`（`translateDocumentVariant`）：请求体 `TranslateDocumentVariantRequest`（`sourceLocale`, `targetLocale`, `basis?: "working_copy" | "approved_revision"`），必填 `Idempotency-Key`（24h 重放/`409 IDEMPOTENCY_KEY_REUSED`/`IDEMPOTENCY_IN_PROGRESS`），响应 `202 AiJob`、`409`（归档/幂等）、`429 AiTooManyRequests`；
    - `POST /ai/jobs/{jobId}/apply`（`applyAiJob`）：必填强 `If-Match`（缺省 `428`，失效 `412 DocumentPrecondition`），请求体 `ApplyAiJobRequest`（可选 `expectedApprovedRevision`），响应 `200 WorkingCopy` + 强 `ETag`、`409`（归档/`AI_JOB_NOT_APPLICABLE`）。
    - 暂存预览数据结构：`AiVariantTranslationPreview`（`sourceLocale`, `targetLocale`, `sourceBasis`, `sourceBaseVersion`, `sourceRevision`, `title`, `body: EditorialKDoc`）。
  - **Core 迁移挂载点**：从 [permissions_guard.go](../../../backend/internal/core/permissions_guard.go) 与 [ai_authoring.go](../../../backend/internal/core/ai_authoring.go) 中的 `pendingTranslateVariant` / `pendingApplyAiJob` 接管 `translateDocumentVariant` 与 `applyAiJob` 到真实 Core 事务实现（复用 [document_authoring.go](../../../backend/internal/core/document_authoring.go) 的语言变体与 slug 规范，复用 [working_copies.go](../../../backend/internal/core/working_copies.go) 的乐观锁保存逻辑，**禁止自动生成 Revision、提审或发布**）。
  - **KDoc 结构化翻译器**：新建 `backend/internal/ai/kdoc_translate.go`，严格保护 `codeBlock`、`image.assetId`/尺寸/对齐、`attachment`、`snippetRef`、`documentRef`、`apiRef`、`embed`、`mention`、链接 `href`、`documentLink` attrs、全部 `id` 与颜色/边框/表格合并属性，仅翻译文本与显式非空 `image.altText`/`tab.label`/`details.summary`，回填后必须 100% 通过 `kdoc.NewFormal().Validate`。
  - **Worker 消费者**：在 `backend/internal/worker/` 消费 Outbox 事件认领 `ai_jobs`（`translate_variant`），支持分批进度更新、取消检查、指数退避重试与 `ai_usage_events` 零正文计量；目标语言不存在时直接建 `draft WorkingCopy`，已存在时绝不覆写原草稿、暂存到 `ai_jobs.result_payload`。
- **Go 工具链提示**：所有 Go / `core:integration` / `worker:smoke` / `validate-contracts` 命令均须显式前置 `PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH" GOTOOLCHAIN=local`。
- **非目标**：不修改前端 `@docfabric/kdoc-editor` 或 `apps/admin-web`（留待 `P9-T005`，`P9-T005` 须等 `P9-T003` 与 `P9-T004` 均 Done 后才能启动）；不实现 Chunk 向量投影或 RAG 问答（归 `P9-E04`）。

---

## 下一会话启动提示词（可直接复制使用）

```markdown
请执行 P9-T004（Worker 异步整篇 DocumentVariant 结构化翻译与乐观锁预览应用，P9-E03 / 依赖 P9-T002 与 P9-T003 均已 Done）。粘贴本提示词即授权将 P9-T004 从 Ready 转入 In Progress，继续在当前分支 codex/phase-9-ai 本地推进并本地提交（不 push）。

按 AGENTS.md 分层阅读协议加载：docs/issues/registry.json（P9-T004 条目）→ docs/issues/phase-9/P9-T004.md → docs/issues/handoffs/P9-T004-next-session.md → docs/adr/ADR-059-ai-authoring-translation-and-rag-knowledge-assistant.md → docs/design/ai-capabilities-spec.md（§4.2）。先在 registry.json 与 P9-T004.md Execution Record 登记认领（Owner、In Progress、基线 codex/phase-9-ai@<HEAD>）。

环境前置要求：所有 Go / core:integration / worker:smoke / validate-contracts / 根级 lint-test-build 命令均须显式前置 PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH" GOTOOLCHAIN=local。

核心实施范围：
1. 在 backend/internal/ai/kdoc_translate.go 实现 KDoc V1 结构化翻译提取与回填器（覆盖全部 19 类 KDoc 块与行内 marks，逐字节保护 codeBlock、image.assetId/尺寸对齐、attachment、snippetRef、documentRef、apiRef、embed、mention、documentLink、link href、块 id 与样式/表格合并属性，仅翻译文本与显式非空 image.altText/tab.label/details.summary，回填后 100% 通过 kdoc.NewFormal().Validate），并编写覆盖全部 19 类块的保真单元测试矩阵。
2. 将 backend/internal/core/permissions_guard.go 中的 translateDocumentVariant 与 applyAiJob 预检接管为真实 PostgreSQL 运行时实现：enqueue 入队 ai_jobs（Editor+、非归档、开关开启、Idempotency-Key 24h 重放、429 限流、源 WorkingCopy/approved Revision 可读）与 Outbox 投递；apply 严格校验项目/空间/变体非归档（409）、作业适用态（409 AI_JOB_NOT_APPLICABLE）与目标 WorkingCopy 强 If-Match（412 DOCUMENT_CONFLICT / 428），仅写入草稿与 ai_jobs.applied_at（普通保存语义，绝不生成 Revision、不提审、不发布）。
3. 在 backend/internal/worker/ 实现 translate_variant 异步消费者（支持 Outbox 触发认领、分批进度 progress_current/progress_total 更新、取消检查终止保留原草稿、可重试故障退避、零正文 ai_usage_events 计量；目标语言不存在时在事务内创建 draft 变体与 WorkingCopy，已存在时只写入 result_payload 等待人工 apply）。
4. 在 backend/internal/server/ 与 internal/worker/ 补充真实 PG + Mock Chat LLM 集成测试并接入 pnpm core:integration 与 pnpm worker:smoke，严禁修改 @docfabric/kdoc-editor 与 apps/admin-web（留待 P9-T005）。完成后更新 docs/issues/evidence/P9-T004.md、自审置 Done、为 P9-T005 生成交接文件并在本地提交。
```

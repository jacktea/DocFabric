# Phase 9 AI 能力（写作、结构化翻译与双端知识问答体系）— 实施计划

- 日期：2026-11-27（2026-11-26 排期修订：阶段 A `P9-T001`～`P9-T006` 已全部 Done；阶段 B `P9-E04` 推后至 [`P2-E20`](content-deletion-and-trash-plan.md) 完成并合并回 `codex/phase-9-ai` 后启动，迁移号顺延至 `0064`、OpenAPI 顺延至 `0.85.0`；2026-11-27 阶段 B 与联合验收 `P9-T010` 一并收口）
- 状态：**Batch delivered — Stage A `P9-T001`～`P9-T006` Done；Stage B `P9-T007`～`P9-T010` Done；联合验收 [P9-T010](../issues/evidence/P9-T010.md) 连续两轮全绿并完成根级全量门禁。剩余仅为 Deferred 的 `P9-E01`（Yjs）与未立项的二期跨实体知识生成。**
- 关联文档：[ADR-059](../adr/ADR-059-ai-authoring-translation-and-rag-knowledge-assistant.md) · [功能规格](../design/ai-capabilities-spec.md) · [Phase 9 目录](../issues/phase-9/README.md)
- 拟定批次：`P9-E02`（AI 统一底座与治理：`P9-T001`～`P9-T002`）、`P9-E03`（AI 写作与整篇变体翻译：`P9-T003`～`P9-T006`）、`P9-E04`（双端语义检索与 RAG 知识问答：`P9-T007`～`P9-T010`）。注：既有 `P9-E01` 保留为「实时协同（Yjs）— Deferred」，不重开 Phase 0～8 历史 Gate，不改写 V1 发布就绪独立评估口径。

---

## 1. 两阶段交付拓扑与依赖顺序

严格按 **「先交付 AI 写作与整篇变体翻译（不强依赖 Embedding），后交付双端语义检索与 RAG 知识问答」** 顺序推进：

```text
[阶段 A：底座 + AI 写作与整篇变体翻译]
P9-T001（底座契约：OpenAPI 0.82.0 + 迁移 0062 + Codegen）
  └──▶ P9-T002（Core AI Provider 客户端/密文/SSRF/限流审计 + 组织/项目/站点 AI 设置 UI）
         ├──▶ P9-T003（AI 写作 SSE 引擎 OpenAPI 0.83.0 + 受控 KDoc 转换器 + AuthoringContextProvider）
         └──▶ P9-T004（Worker 异步整篇 DocumentVariant 结构化翻译 + 已有草稿 If-Match 预览应用）
                └──▶ P9-T005（共享 kdoc-editor 行内预览浮层 [Doc + FAQ] + 变体翻译 UI）
                       └──▶ P9-T006（作者侧真实栈里程碑验收：仅配 Chat、零 Embedding 独立闭环）

[阶段 B：双端语义检索与 RAG 知识问答体系（推后至 P2-E20 合并回 codex/phase-9-ai 后启动）]
P9-T002 + P9-T006 + P2-T090
  └──▶ P9-T007（双 Chunk 向量投影契约 + 迁移 0064 + Meilisearch v1.55 投递与重建 CLI）
         └──▶ P9-T008（混合检索 + 双端 RAG SSE 引擎 OpenAPI 0.85.0 + 点亮写作知识库上下文）
                （同时依赖 P9-T003 + P9-T007）
                └──▶ P9-T009（读者端/管理端右侧问答抽屉 + Cmd+K 融合 + 同源 /_gateway/ai/*）
                       └──▶ P9-T010（Phase 9 AI 全栈联合验收 + 0061→0064 无损升级演练）
                              （同时依赖 P9-T006 + P9-T009）
```

> **分支建议**：后续授权启动 `P9-T001` 时，建议基于合入 `P3-E10`（含 `0061` / OpenAPI `0.81.0`）的干净基线新建 `codex/phase-9-ai` 分支，按阶段顺序推进；阶段 A 全部完成并通过 `P9-T006` 验收后，可独立合入或继续在同一特性分支推进阶段 B。

---

## 2. 数据库前向迁移草案（`0062` & `0064`，原 `0063` 由优先批次 `P2-E20` 使用）

> 历史迁移 `0001`～`0061` 保持逐字节不变。正式 SQL 分别在 `P9-T001` 与 `P9-T007` 落地，并通过 `pnpm db:smoke`（空库与存量升级库）及 `pnpm db:constraints` 核验。

### 2.1 `0062_ai_foundation.sql`（归 `P9-T001`）

1. **`organization_ai_settings`**：
   - 列：`organization_id`（PK, FK → `organizations.id`）、`enabled`（boolean NOT NULL DEFAULT false）、`chat_config`（jsonb NOT NULL DEFAULT `'{}'::jsonb`）、`chat_api_key_encrypted`（bytea）、`embedding_config`（jsonb NOT NULL DEFAULT `'{}'::jsonb`）、`embedding_api_key_encrypted`（bytea）、`vision_config`（jsonb NOT NULL DEFAULT `'{}'::jsonb`）、`vision_api_key_encrypted`（bytea）、`metadata_version`（text NOT NULL）、`created_at` / `updated_at`（timestamptz）。
   - 触发器校验 `chat_config` / `embedding_config` / `vision_config` 顶层键闭合性与数值域（如 `embedding.dimensions > 0`、`temperature ∈ [0, 2]`），防止非法脏配置入库。
2. **`project_ai_settings`**：
   - 列：`project_id`（PK, FK → `projects.id`）、`authoring_enabled`（boolean NOT NULL DEFAULT false）、`knowledge_assistant_enabled`（boolean NOT NULL DEFAULT false）、`metadata_version`（text NOT NULL）、`updated_at`（timestamptz）。
3. **`site_ai_settings`**：
   - 列：`site_id`（PK, FK → `sites.id`）、`hybrid_search_enabled`（boolean NOT NULL DEFAULT false）、`reader_qa_enabled`（boolean NOT NULL DEFAULT false）、`rate_limit_rpm`（integer NOT NULL DEFAULT 20 CHECK (`rate_limit_rpm BETWEEN 1 AND 120`)）、`metadata_version`（text NOT NULL）、`updated_at`（timestamptz）。
4. **`ai_jobs`**：
   - 列：`id`（PK）、`organization_id`、`project_id`（可空以兼容未来组织级任务）、`created_by_user_id`、`job_type`（CHECK 枚举：`translate_variant` 及二期预留 `generate_faq_drafts` / `generate_api_guide` / `generate_asset_alt_text`）、`status`（CHECK：`queued` / `running` / `succeeded` / `failed` / `cancelled`）、`target_kind`、`target_id`、`input_payload`（jsonb）、`result_payload`（jsonb）、`applied_at`（timestamptz）、`progress_current` / `progress_total`（integer）、`attempts` / `max_attempts`、`available_at`、`error_code` / `error_message`、`created_at` / `updated_at`。
   - 索引：`(status, available_at)`（Worker claim）、`(project_id, created_at DESC)`（管理端查询）。
5. **`ai_usage_events`**：
   - 列：`id`（PK）、`organization_id`、`project_id`、`site_id`、`actor_user_id`、`session_hash`、`feature`、`model`、`prompt_tokens`、`completion_tokens`、`latency_ms`、`status`、`error_code`、`created_at`。
   - 约束：严禁存储正文或提问原文列；按 `(organization_id, created_at)` 建索引供用量聚合与 90 天清理任务使用。

### 2.2 `0064_ai_embedding_chunks.sql`（归 `P9-T007`，顺延自原 `0063`）

1. **`ai_chunk_embedding_cache`**：
   - 列：`organization_id`、`embedding_model_key`、`content_hash`（sha256 hex）、`dimensions`（integer）、`vector`（float4[] / bytea 紧凑编码）、`created_at`、`last_used_at`；主键 `(organization_id, embedding_model_key, content_hash)`，避免编辑高频保存重复调用 Embedding API。
2. **`ai_chunk_projection_inbox`**：
   - 沿用 `search_projection_inbox` 幂等模式（[ADR-030](../adr/ADR-030-search-projection-isolation.md)），主键 `(consumer, event_id)`，**不建 `outbox_events` 外键防 `FOR UPDATE` 自锁死**，记录 `attempts`/`last_error`/`available_at`/`processed_at`。

---

## 3. 契约演进规划（OpenAPI & Search Projection）

### 3.1 OpenAPI 增量演进路线（基线 `0.81.0`）

| 版本 | 归属 Issue | 增量范围（均向后兼容） |
| --- | --- | --- |
| **`0.82.0`** | `P9-T001` | 组织/项目/站点 AI 配置读取与替换（强 ETag `If-Match`、只写 `apiKey` + 只读 `hasApiKey`）、`testOrganizationAiConnection` 探活、AI 任务列表/详情/取消、组织与项目 AI 用量聚合查询 |
| **`0.83.0`** | `P9-T003` | `POST /projects/{projectId}/ai/authoring/stream`（行内写作/改写/优化/选区翻译 SSE 流式接口）、`POST /documents/{documentId}/ai/translate-variant`（触发整篇异步变体翻译 `202`）、`POST /ai/jobs/{jobId}/apply`（携带 `If-Match` 应用暂存译文到草稿） |
| **`0.85.0`** | `P9-T008` | 扩展 `searchProject` / `searchSite` 可选 `searchMode` 元数据（`hybrid` / `keyword_fallback`）；新增 `POST /projects/{projectId}/ai/ask`（管理端知识助手 SSE）与 `POST /public/sites/{siteId}/ai/ask`（读者端 RAG SSE，匿名限流 / 受限站实时鉴权 + 401/403 零泄露）（原预占 `0.84.0` 由 `P2-E20` 使用） |

### 3.2 SSE 协议规范（写入 `api/PROTOCOL.md`）

流式端点统一返回 `Content-Type: text/event-stream; charset=utf-8`，`Cache-Control: no-store`，事件载荷均封闭 JSON：
- `event: delta` → `{ "text": "...", "kdocPreview"?: { ... } }`
- `event: citations` → `{ "citations": [{ "index": 1, "kind": "document|faq|api_contract", "id": "...", "title": "...", "headingPath": [...], "blockId"?: "...", "route"?: "...", "snippet": "..." }] }`
- `event: done` → `{ "finishReason": "stop|grounded_refusal|cancelled", "usage": { "promptTokens", "completionTokens" } }`
- `event: error` → 标准 Problem 结构 `{ "code", "message", "status" }`（用于流建立后上游中断/超限提示）

### 3.3 Chunk 投影契约扩展（`packages/search-projection-schema/`，归 `P9-T007`）

- 在保持 `admin-document` / `reader-document` 等既有 6 份文档 Schema 逐字节兼容的基础上，新增 `admin-chunk.schema.json`（`projection: "admin_chunk"`）与 `reader-chunk.schema.json`（`projection: "reader_chunk"`）及共享正反 fixtures；
- 更新 `manifest.json` 注册 `admin_chunks` / `reader_chunks` 的 `neverReads` 互斥断言、重建单元（`projectId` / `siteId+publicationId`）与触发事件分类，接入 `pnpm validate-contracts`。

---

## 4. Issue 拆解汇总（`P9-E02`～`P9-E04`）

| Epic | Issue ID | 标题 | 核心交付物 | 主要验证门禁 |
| --- | --- | --- | --- | --- |
| `P9-E02` | **`P9-T001`** | AI 底座契约与前向迁移收口 | OpenAPI `0.82.0` + Codegen、`0062_ai_foundation.sql`、协议 fixtures | `validate-contracts`、`codegen:check`、`db:smoke`、`db:constraints` |
| `P9-E02` | **`P9-T002`** | AI 统一底座服务层与管理端配置 UI | `backend/internal/ai/` 客户端/密文/SSRF/env 兜底/限流审计、Core 设置 API、Admin 组织/项目/站点 AI 设置页 | Go 集成测试、`admin-web` lint/test/build |
| `P9-E03` | **`P9-T003`** | AI 写作 SSE 引擎、受控 KDoc 转换与上下文插槽 | OpenAPI `0.83.0`、`POST .../ai/authoring/stream`、安全块→KDoc V1 转换器、`AuthoringContextProvider` 插槽 | `validate-contracts`、`codegen:check`、Core 集成 + Mock LLM SSE 测试 |
| `P9-E03` | **`P9-T004`** | Worker 异步整篇 `DocumentVariant` 结构化翻译 | `ai_jobs` Worker 消费者、KDoc 树保真提取与回填（护代码块与实体引用）、新建直落草稿 / 已有暂存 + `If-Match` 应用 | `go test ./internal/worker/...`、`core:integration`（含 412 冲突与归档 409） |
| `P9-E03` | **`P9-T005`** | 共享编辑器行内 AI 写作浮层与变体翻译 UI | `@docfabric/kdoc-editor` Bubble/`/ai`/块菜单 + Diff 流式预览采纳（Doc + FAQ）、`admin-web` 变体翻译与对比应用 UI | `kdoc-editor`、`admin-web` lint/test/build |
| `P9-E03` | **`P9-T006`** | 作者侧 AI 写作与变体翻译真实栈里程碑验收 | 隔离 PG + Mock OpenAI Server + Core/Worker/Admin + Chromium（仅配 Chat、零 Embedding 独立闭环） | 真实栈 E2E + axe 0 + 根全项校验 |
| `P9-E04` | **`P9-T007`** | 双端 Chunk 向量投影契约、迁移 `0064` 与 Worker 投递 | `admin-chunk`/`reader-chunk` 契约、`0064_ai_embedding_chunks.sql`、KDoc 分块器（过滤 `deleted_at IS NULL`）、Meilisearch 多维度投递与重建 CLI | `validate-contracts`、`db:smoke`、`db:constraints`、真实 Meilisearch 重建脚本 |
| `P9-E04` | **`P9-T008`** | 双端混合检索、RAG 问答后端与点亮写作知识库 | OpenAPI `0.85.0`、Hybrid + 降级检索、管理端/读者端 RAG SSE（实时鉴权零泄露）、点亮写作知识库上下文 | `validate-contracts`、`codegen:check`、`core:integration`（401/403/429/降级） |
| `P9-E04` | **`P9-T009`** | 双端右侧问答抽屉、`Cmd+K` 融合与同源网关 | `admin-web` 知识助手抽屉、`site-renderer` `/{mountPrefix}/_gateway/ai/*`、5 模板问答抽屉与 `#blockId` 引用跳转 | `admin-web`、`site-renderer` lint/test/build + 受限站隔离测试 |
| `P9-E04` | **`P9-T010`** | Phase 9 AI 全栈联合验收与 `0061→0064` 升级演练 | 空库 `0001..0064` + `0061→0064` 无损升级、写作/翻译/检索/RAG/多维度/限流/故障降级全链路 Chromium E2E | 全栈 E2E + 1440/390 & axe 0 + 根全项校验 |

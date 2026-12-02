# Phase 9 AI 二期（跨实体知识生成）— 实施计划

- 日期：2026-12-02
- 状态：**Delivered & Closed（2026-12-02）** — 四项产品边界拍板后，`P9-E05` 六项 `P9-T011`～`P9-T016` 全部 **Done / `self_review_passed`（自审）**：OpenAPI `0.93.0` / 261 操作 / 零迁移变更、纯 Go 跨实体生成引擎、Core 4 操作 + Worker `ai.job.v1` 异步消费、Admin-Web 两套向导，以及零 Embedding / 零 Vision 真实隔离栈连续两轮联合验收与批次收口；不重开既有历史 Gate，后续方向由用户调度（交接 [P9-E05-closeout-next-session.md](../issues/handoffs/P9-E05-closeout-next-session.md)）。**
- 关联文档：[ADR-063](../adr/ADR-063-ai-phase2-cross-entity-generation.md) · [功能规格](../design/ai-phase2-cross-entity-spec.md) · [Phase 9 目录](../issues/phase-9/README.md#p9-e05) · [批次收口交接](../issues/handoffs/P9-E05-closeout-next-session.md)
- 拟定批次：**`P9-E05`（`P9-T011`～`P9-T016`，共 6 个 Issue）**

---

## 1. 交付拓扑与依赖 DAG

```text
P9-T010（Done） + P2-T120（Done）
  └──▶ P9-T011（Done：契约收口 OpenAPI 0.93.0 + 4 新操作 + Codegen + Go 501 存根，零新迁移）
         └──▶ P9-T012（纯 Go 跨实体生成引擎、OpenAPI 契约裁剪器与受控 KDoc 转换器）
                └──▶ P9-T013（Core 4 操作运行时 + Worker ai.job.v1 异步消费与零正文审计）
                       ├──▶ P9-T014（Done：Admin-Web「文档 → FAQ 草稿」多入口向导与批量预览提交）
                       └──▶ P9-T015（Done：Admin-Web「OpenAPI → 入门指南」向导与新建草稿预览）
                              └──▶ P9-T016（Done：零 Embedding / 零 Vision 真实隔离栈联合验收与 P9-E05 收口）
```

> **分支建议**：正式授权开工 `P9-T011` 前，建议基于合入 `main` 的最新干净基线（或用户明确指定的开发基线）新建独立特性分支 `codex/ai-phase2-cross-entity`；全批次通过 `P9-T016` 联合验收后统一收口。

---

## 2. 数据库零迁移核验说明

历史迁移 `0001`～`0068` 保持逐字节不变（维持 **68 迁移 / 137 表 / 42 `z_core_change` 触发器**）。二期直接复用 `0062_ai_foundation.sql` 既有表结构：

1. **`public.ai_jobs`**：
   - `job_type`：原生 CHECK 约束已允许 `'generate_faq_drafts'` 与 `'generate_api_guide'`（`'generate_asset_alt_text'` 继续预留暂不使用）；
   - `target_kind` / `target_id`：
     - 文档 → FAQ：`target_kind = 'project'`、`target_id = projectId`（`sourceDocumentIds[]` 存 `input_payload`）；
     - OpenAPI → 指南：`target_kind = 'api_definition_revision'`、`target_id = apiDefinitionId`（精确 `revision` 存 `input_payload`）；
   - `input_payload` / `result_payload`：分别存储请求参数+幂等指纹，以及生成结果+告警；
   - `applied_at`：提交事务内以 `FOR UPDATE` 锁行置位，防止重复提交；
   - `progress_current` / `progress_total`：汇报分步/分批进度（`0..total`）。
2. **`public.ai_usage_events`**：
   - `feature` 记录 `'generate_faq_drafts'` 与 `'generate_api_guide'`，严禁落盘文档正文、FAQ 文本或契约内容。

---

## 3. OpenAPI `0.93.0` 契约规划（基线 `0.92.0`，归 `P9-T011`）

全部新增端点向后兼容，统一使用既有 `AI` Tag，**不破坏既有 `applyAiJob`（继续专用于 `translate_variant`）**：

| 操作 ID | 方法与路径 | 说明与关键规则 |
| --- | --- | --- |
| `generateProjectFaqDrafts` | `POST /api/v1/projects/{projectId}/ai/generate-faq-drafts` | 必填 `Idempotency-Key`；传入 `sourceDocumentIds`（1..5）、`locale`、`basis`、`maxItems`、`defaultCategoryIds?`、`guidance?`；校验项目未归档、AI 开启、FAQ `edit` 权限及全部源文档实时 `read` 权限（缺权/软删统一 `422 AI_SOURCE_SCOPE_INVALID`）；返回 `202` + `AiJob` |
| `commitAiFaqDraftsJob` | `POST /api/v1/ai/jobs/{jobId}/commit-faq-drafts` | 必填 `Idempotency-Key`；传入作者确认的 `items[]`（`question`, `answerParagraphs`/`answerKdoc`, `categoryIds?`, `audience`）与 `linkSourceDocuments`（布尔，默认 `true`）；事务内锁任务校验未提交（已提交返回 `409 AI_JOB_ALREADY_APPLIED`），批量建 FAQ 草稿并按需附着 `documentLink`，返回 `201` + 新建 FAQ 列表 |
| `generateApiDefinitionGuide` | `POST /api/v1/api-definitions/{apiDefinitionId}/revisions/{revision}/ai/generate-guide` | 必填 `Idempotency-Key`；锁定精确 `ApiDefinitionRevision`，传入 `targetSpaceId`、`parentNodeId?`、`locale`、`operationIds?`（1..30）、`guideStyle`、`guidance?`；校验 API 存在/有效、目标 Space `edit` 权限及非归档、全部 `operationIds` 存在；返回 `202` + `AiJob` |
| `commitAiApiGuideJob` | `POST /api/v1/ai/jobs/{jobId}/commit-api-guide` | 必填 `Idempotency-Key`；传入确认后的 `title`、`slug?`、`audience`、`targetSpaceId?`、`parentNodeId?`、`body?`；事务锁防重入（`409 AI_JOB_ALREADY_APPLIED`），校验 `apiRef` 白名单并按统一树新建 `Document` + `DocumentWorkingCopy` + `space_nodes`，返回 `201` |

- **既有 `AiJobType` 枚举对齐**：在 `api/openapi.yaml` 保持向后兼容扩展 `AiJobType` 包含 `translate_variant`、`generate_faq_drafts`、`generate_api_guide`。
- **新增 Problem 错误码（写入 `api/PROTOCOL.md`）**：
  - `AI_JOB_ALREADY_APPLIED`（409）：该 AI 任务成果已提交过，不可重复落盘；
  - `AI_SOURCE_SCOPE_INVALID`（422）：所选源文档或 OpenAPI 操作范围无效、缺失目标语种/修订或无权限（掩码防探测）。

---

## 4. Issue 拆解汇总（`P9-E05`）

| Issue ID | 标题 | 核心交付物 | 主要验证门禁 |
| --- | --- | --- | --- |
| **`P9-T011`** | AI 二期跨实体知识生成契约收口（OpenAPI `0.93.0`，零迁移变更） | OpenAPI `0.93.0`（4 新操作 + `AiJobType` + Problem）、`PROTOCOL.md`、fixtures、`codegen`、Go `501` 路由存根 | `validate-contracts`、`codegen:check`、`lint`、`test`、`build` |
| **`P9-T012`** | 纯 Go 跨实体生成引擎、OpenAPI 契约裁剪器与受控 KDoc 转换器 | `backend/internal/ai/cross_entity.go`（文档纯文本预算抽取、FAQ 结构化提取与 `documentLink` 尾段附着、OpenAPI 契约摘要裁剪、指南 KDoc 转换与 `apiRef` 白名单） | `go test -v ./internal/ai/...`、恶意/幻觉降级单测 |
| **`P9-T013`** | Core 跨实体生成入队/提交 API 与 Worker `ai.job.v1` 异步消费 | `backend/internal/core/ai_cross_entity.go`、扩展 `backend/internal/worker/ai_jobs.go`、批注零读取、防探测校验与重复提交锁 | `core:integration`（全操作抓包）、`worker:smoke`、`go test ./...` |
| **`P9-T014`** | Admin-Web「文档 → FAQ 草稿」生成向导与批量预览提交 UI | `aiCrossEntityService.ts`、编辑器/文档台账多选/FAQ 页三入口、预览勾选编辑与关联开关 Modal | `admin-web` lint / test / build |
| **`P9-T015`** | Admin-Web「OpenAPI → 入门指南」向导与结构化预览新建文档 UI | `ApiDefinitionDetailView` 入口、操作多选器、Space/父节点选择、结构化预览与直达新建草稿编辑器 | `admin-web` lint / test / build |
| **`P9-T016`** | AI 二期跨实体知识生成真实隔离栈联合验收（零 Embedding / 零 Vision 闭环） | `docs/issues/evidence/P9-T016{-acceptance.mjs,-report.json,.md}`、Mock Chat 真实栈两轮全绿验收、a11y/响应式矩阵、零批注/零正文证明 | 连续两轮真实栈 E2E + `1440/390` × 明暗双主题 + `axe 0` + 根全量门禁 |

---

## 5. 风险与缓解清单

| 风险 | 影响 | 缓解措施 |
| --- | --- | --- |
| LLM 输出非预期 Markdown/JSON 包裹或缺失必填字段 | Worker 解析失败率上升 | 在 `backend/internal/ai/cross_entity.go` 实现带 fenced-code 剥离、容错 JSON 提取与结构化重试提示，并要求最终输出必须过 `kdoc.Validate` |
| LLM 在入门指南中捏造不存在的 `operationId` 或非法引用块 | 文档提交失败或页面渲染报错 | 转换阶段用目标 `ApiDefinitionRevision` 的真实 `operationIds` 白名单做严格过滤，未命中操作自动降级为纯文本行内代码并写入 `warnings[]` |
| 大型 OpenAPI（上百个接口）或 5 篇长文档超出模型上下文上限 | 上游 400 超长失败 | Core/Worker 对齐 48,000 字符硬预算按文档/操作边界截断，优先保留核心路径与请求/响应要点，并显式写入 `source_truncated` / `contract_truncated` 告警 |
| 多用户或前端重试同时提交同一个已成功的 AI 任务 | 生成重复 FAQ 或重复文档 | Core 提交端点同时校验 `Idempotency-Key` 24h 回放，并用 `SELECT ... FROM ai_jobs WHERE id=$1 FOR UPDATE` 检查 `applied_at IS NULL` |

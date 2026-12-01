# ADR-063 — Phase 9 AI 二期：跨实体知识生成（文档 → FAQ 草稿与 OpenAPI → 入门指南）

- Status: **Accepted**（2026-12-02 用户拍板四项产品边界并批准立项 `P9-E05`）
- Date: 2026-12-02
- Scope: 基于 Phase 9 AI 底座的纯文本 Chat 跨实体知识生成能力，包含「文档 → FAQ 草稿（单篇与多选 ≤5 篇批量提取，预览勾选与关联源文档落盘）」与「OpenAPI 精确修订 → 入门指南（预览确认并在指定 Space 新建文档草稿）」，继续延后 Vision 素材自动生成 AltText，保持零数据库迁移、零 Embedding 依赖、零批注/发布污染与零正文计量
- Amends: [ADR-059](ADR-059-ai-authoring-translation-and-rag-knowledge-assistant.md)
- Upstream: [ADR-001](ADR-001-kdoc-stable-contract.md)、[ADR-004](ADR-004-working-copy-revision.md)、[ADR-010](ADR-010-effective-permissions.md)、[ADR-011](ADR-011-space-lifecycle.md)、[ADR-037](ADR-037-api-definition-revisions.md)、[ADR-038](ADR-038-api-publication-payload.md)、[ADR-048](ADR-048-inline-document-links.md)、[ADR-055](ADR-055-author-centric-document-links-and-excerpts.md)、[ADR-056](ADR-056-space-unified-tree-and-authoring.md)、[ADR-059](ADR-059-ai-authoring-translation-and-rag-knowledge-assistant.md)、[ADR-060](ADR-060-content-deletion-trash-and-force-unbind.md)、[ADR-062](ADR-062-document-inline-annotations-and-comments.md)

---

## Context

Phase 9 一期（`P9-E02`～`P9-E04`：`P9-T001`～`P9-T010`）已完成组织级 AI 底座、行内 AI 写作、整篇 `DocumentVariant` 结构化翻译与双端混合检索/RAG 问答；同时 `P2-E26`（文档划词批注，`P2-T115`～`P2-T120`）已收口，当前仓库契约基线为 OpenAPI `0.92.0`、迁移 `0068`（68 迁移 / 137 表）。

在迁移 [0062_ai_foundation.sql](../../backend/migrations/0062_ai_foundation.sql) 中，`ai_jobs` 表已原生预留 `generate_faq_drafts`、`generate_api_guide` 与 `generate_asset_alt_text` 三个二期枚举值及通用载荷字段。结合本轮用户明确的优先级与产品裁剪：

1. 二期聚焦**纯文本 Chat 模型的两项高杠杆跨实体生成**（「文档 → FAQ 草稿」与「OpenAPI → 入门指南」），**继续延后 Vision 多模态素材自动生成 AltText**（`generate_asset_alt_text` 与 `vision_config` 前端配置入口本期均不启用），降低自托管多模态门槛与企业图片外发审查风险；
2. 严守既有平台不变量：KDoc V1 封闭契约、只生成草稿并人工确认、绝不自动提交审核或改写既有 `Revision`/`Publication`、严防跨权限信息探测、绝不读取文档批注评论（[ADR-062](ADR-062-document-inline-annotations-and-comments.md)）。

---

## Decision

### D1. 零新增数据库迁移 & 仅依赖 Chat LLM

1. **零新迁移（保持 68 迁移 / 137 表）**：完全复用 [0062_ai_foundation.sql](../../backend/migrations/0062_ai_foundation.sql) 已落地的 `ai_jobs`（`job_type`、`target_kind`、`target_id`、`input_payload`、`result_payload`、`applied_at`、`progress_current`/`progress_total`）、`outbox_events`（`ai.job.v1`）与 `ai_usage_events`（`feature` 字段记 `generate_faq_drafts` / `generate_api_guide`，零正文落盘）。
2. **模型依赖**：两项能力仅要求组织开启 `organization_ai_settings.enabled`、配置有效 Chat 模型（或部署环境变量 `DOCFABRIC_AI_CHAT_*` 兜底）并开启项目级 `project_ai_settings.authoring_enabled`；**完全不依赖 Embedding 模型、不依赖 Meilisearch 向量索引、不依赖 Vision 模型**。
3. **继续延后范围**：`generate_asset_alt_text` 与管理端 `vision` 模型配置入口保持延后（不暴露前端启用开关）；`P9-E01`（Yjs 实时协同）继续维持 `Deferred`。

### D2. 「文档 → FAQ 草稿（`generate_faq_drafts`）」生成与安全落盘规则

1. **输入范围与前置校验**：
   - 支持单篇（编辑器内）与多选（文档台账 / FAQ 管理页，**1..5 篇**去重 `sourceDocumentIds`）触发；
   - 调用者须具备所属 Project 的 FAQ `edit` 权限（`editor` / `reviewer` / `administrator`），Project 非 `archived`，且对**全部 `sourceDocumentIds`** 具备实时 Document `read` 权限、非软删、目标 `locale` 存在且（当 `basis = "approved_revision"` 时）存在已批准修订；任一不满足统一返回 `422 AI_SOURCE_SCOPE_INVALID`（掩码，绝不泄露无权文档标题或存在性）；
   - `ai_jobs` 记录 `target_kind = 'project'`、`target_id = projectId`（多文档共同归属 Project 作用域）。
2. **上下文抽取与零批注污染**：
   - 仅从目标文档指定基线（`working_copy` 或 `approved_revision`）的合法 KDoc V1 正文抽取标题、章节与纯文本，**严禁读取 `document_annotation_threads` / `comments` 等批注数据**；
   - 对超长源文档按总字符预算（48,000 字符）按文档均分截断并在 `result_payload.warnings[]` 诚实记录 `source_truncated`。
3. **预览编辑与真实模型落盘（KDoc `documentLink` 关联）**：
   - Worker 产出候选问答列表并校验每条候选的 KDoc 答案合法性，暂存于 `ai_jobs.result_payload`（含建议问题、KDoc 答案、纯文本摘要、匹配来源 `sourceDocumentIds` 与告警）；
   - 作者在弹窗预览、勾选待采纳项、修改问题/答案文本、选择 FAQ 分类（0..N 个，延续 FAQ 无 Primary 分类规则）、`audience`（`public`/`internal`/`partner`）以及「关联源文档」开关（默认 `true`）；
   - **真实代码关联模型对齐**：DocFabric 不存在独立的关系表，FAQ 关联文档通过答案 KDoc V1 正文中的 `documentLink` inline mark 表达并经 `validateFaqAnswerRefs` 实时权限校验（见 [faq_related_documents.go](../../backend/internal/core/faq_related_documents.go) 与 [document_links.go](../../backend/internal/core/document_links.go)）。提交开启关联时，Core 为每条 FAQ 答案 KDoc 末尾附加受控参考段落（携带合法 `occurrenceId` + 已校验 `documentId` 的 `documentLink` mark），并在同一事务内批量创建 `Faq` + `FaqVariant(draft)` + `FaqWorkingCopy`，置 `ai_jobs.applied_at = clock_timestamp()`（防重复提交 `409 AI_JOB_ALREADY_APPLIED`）。

### D3. 「OpenAPI → 入门指南（`generate_api_guide`）」契约 Grounding 与建文规则

1. **输入范围与精确修订锁定**：
   - 基于指定 Project 级 `ApiDefinition` 的某个**精确有效 `ApiDefinitionRevision`**（非软删、未归档、状态合法）；
   - 允许作者指定目标 `targetSpaceId`（调用者须对该 Space 具备实时 `edit` 权限且 Space 非归档）、可选 `parentNodeId`（须属于同一 Space 且未软删）、目标 `locale`、可选 `operationIds` 子集（1..30 个，须全部真实存在于该 `Revision`）、`guideStyle`（`quickstart` | `integration` | `reference_overview`）与可选 `guidance`（≤500 字符）；
   - `ai_jobs` 记录 `target_kind = 'api_definition_revision'`、`target_id = apiDefinitionId`（精确 `revision` 存入 `input_payload`）。
2. **契约 Grounding 与受控 KDoc / `apiRef` 白名单**：
   - Worker 仅从该精确 `Revision` 的 `normalized_contract` 提取标题、版本、Servers、SecuritySchemes 与目标 Operations 摘要（超出上下文字符预算时按操作边界裁剪并在 `warnings[]` 标明 `contract_truncated`）；
   - 生成正文经受控转换器落为合法 KDoc V1：允许 [ADR-059](ADR-059-ai-authoring-translation-and-rag-knowledge-assistant.md) 写作允许块集外加经过白名单强校验的 `apiRef` 节点（仅当 `apiDefinitionId` 等于当前实体且 `operationId` 精确存在于本 `Revision` 时保留；任何未声明的 `operationId` 或其他伪造引用节点一律安全剔除/降级并写入 `warnings[]`），并通过 `kdoc.Validate` 校验。
3. **预览确认与新建草稿（不做旧稿覆盖）**：
   - 作者在预览模态中查看结构化 KDoc 渲染、告警条，可调整文档标题、可选 `slug`、`audience` 与目标 `targetSpaceId` / `parentNodeId`；
   - 点击确认提交后，在指定 Space 内按 [ADR-056](ADR-056-space-unified-tree-and-authoring.md) 创建全新 `Document` + `DocumentVariant(draft)` + `DocumentWorkingCopy` + `space_nodes` 树节点，并置 `ai_jobs.applied_at`（重复提交返回 `409 AI_JOB_ALREADY_APPLIED`）。本期不支持覆盖已有文档草稿，保持简单可控。

### D4. OpenAPI `0.93.0` 正交契约扩展（基线 `0.92.0`）

1. 保持既有 `POST /api/v1/ai/jobs/{jobId}/apply` 仅用于 `translate_variant`（若误传二期任务返回 `409 APPLY_AI_JOB_CONFLICT`），避免打破既有 `WorkingCopy` 强类型响应契约。
2. 新增 4 个正交操作（统一挂载 `AI` Tag，均支持强并发防重复与 `Idempotency-Key` 24h 幂等回放）：
   - `POST /api/v1/projects/{projectId}/ai/generate-faq-drafts`（`202 Accepted` → `AiJob`）
   - `POST /api/v1/ai/jobs/{jobId}/commit-faq-drafts`（`201 Created` → 批量创建的新 `Faq` 摘要列表）
   - `POST /api/v1/api-definitions/{apiDefinitionId}/revisions/{revision}/ai/generate-guide`（`202 Accepted` → `AiJob`）
   - `POST /api/v1/ai/jobs/{jobId}/commit-api-guide`（`201 Created` → 新建 `Document` 摘要与树节点信息）
3. `AiJob.jobType` 枚举对齐数据库约束包含 `generate_faq_drafts`、`generate_api_guide`（保留既有值向后兼容）。

### D5. 六任务交付顺序（`P9-E05`：`P9-T011`～`P9-T016`）

- `P9-T011`（契约 `0.93.0` + `codegen` + Go `501` 路由存根，零迁移变更）→ `P9-T012`（纯 Go 跨实体生成/契约裁剪/受控 KDoc 转换引擎）→ `P9-T013`（Core 4 操作运行时 + Worker `ai.job.v1` 消费者）→ 并行 `P9-T014`（Admin-Web「文档→FAQ」向导）& `P9-T015`（Admin-Web「OpenAPI→指南」向导）→ `P9-T016`（零 Embedding / 零 Vision 真实隔离栈联合验收）。

---

## Consequences

- **正面收益**：零数据库迁移即可释放跨实体知识生成生产力；严格复用既有 `ai_jobs`、SSRF 防护、密文管理、零正文计量与 KDoc 安全校验体系；通过白名单 `apiRef` 与 KDoc `documentLink` 让生成内容原生融入 DocFabric 知识图谱。
- **代价与约束**：FAQ 来源文档关联依赖答案中的 `documentLink` mark，需在 Core 端保证 `s.api.inlineDocumentLinks` 兼容与 `validateFaqAnswerRefs` 全通；多文档/大契约截断时必须诚实展示 `warnings[]` 以免作者误以为覆盖了全量源内容。

---

## Alternatives Considered

1. **一期预留的 3 项（含 Vision 素材 AltText）一次性全做**：被用户裁剪否决。Vision 多模态配置成本与企业图片外发顾虑高于纯文本能力，继续延后。
2. **「OpenAPI → 入门指南」同时支持覆盖已有文档草稿**：被用户裁剪否决。一期聚焦「新建 Space 文档草稿」已能完整闭环且避免额外 `If-Match` Diff 复杂度。
3. **新建独立的 `faq_source_documents` 关系表表达关联文档**：被否决。与仓库既有 [faq_related_documents.go](../../backend/internal/core/faq_related_documents.go) 基于 KDoc `documentLink` / `documentRef` 的统一关联体系重复，复用现有模型可无缝兼容站点渲染与权限裁剪。
4. **复用 `POST /ai/jobs/{jobId}/apply` 返回多种不同结构**：被否决。`applyAiJob` 契约强绑定返回单个 `WorkingCopy` 且强制 `If-Match`，二期两类动作分别是“批量创建 FAQ”与“新建 Space 文档”，拆分独立 `commit-*` 端点更正交安全。

---

## Follow-ups

- 功能规格：[ai-phase2-cross-entity-spec.md](../design/ai-phase2-cross-entity-spec.md)
- 实施计划：[ai-phase2-cross-entity-plan.md](../plans/ai-phase2-cross-entity-plan.md)
- 任务拆解：`P9-E05`（[P9-T011](../issues/phase-9/P9-T011.md)～[P9-T016](../issues/phase-9/P9-T016.md)）

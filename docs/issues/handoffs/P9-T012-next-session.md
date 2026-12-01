# P9-T012 下一会话交接 — AI 二期纯 Go 跨实体生成引擎

- 生成时间：2026-12-02
- 当前分支 / 基线：`codex/ai-phase2-cross-entity`，任务基线 `7cb50e56`（`P9-T011` 产物本地提交未 push）
- 当前契约事实：OpenAPI **0.93.0 / 261 操作**；cases **848**；protocol **1921 / 51 序列**；数据库迁移 **68 份 / 137 表 / 42 `z_core_change` 触发器**（`P9-T011` 零迁移变更，`db:smoke` 已复验）
- 批次状态：`P9-E05` 中 **`P9-T011` 已 Done / `self_review_passed`（自审）**；`P9-T012`～`P9-T016` 为 `Planned`，等待用户调度

## 1. 当前进度摘要

1. `P9-T011` 已完成 OpenAPI `0.93.0` 契约收口：4 个操作（`generateProjectFaqDrafts`、`commitAiFaqDraftsJob`、`generateApiDefinitionGuide`、`commitAiApiGuideJob`）、封闭请求/响应 Schema、`422 AI_SOURCE_SCOPE_INVALID` 与 `409 AI_JOB_ALREADY_APPLIED`、fixtures/协议夹具、Go/TS codegen 全部落地。
2. `backend/internal/core/ai_cross_entity.go` 只有 4 个 `ErrNotImplemented` 存根，`server_test.go` 已证明 4 条真实路由均绑定并返回诚实 `501`；**没有任何业务运行时、Worker 消费或前端实现**。
3. 证据：[P9-T011](../evidence/P9-T011.md)；`P9-T012` 的纯 Go 引擎将直接消费本任务新增的 `coreapi` 生成类型，但**不应**修改契约或迁移。

## 2. 关键代码与契约锚点

- **契约与生成物**：
  - `api/openapi.yaml`（`0.93.0`，操作块从 `generateProjectFaqDrafts` / `commitAiFaqDraftsJob` / `generateApiDefinitionGuide` / `commitAiApiGuideJob` 检索；Schema 从 `GenerateFaqDraftsRequest` / `CommitAiFaqDraftItem` / `CommitAiApiGuideResult` 检索）；
  - `backend/internal/coreapi/api.gen.go`（4 个 request/response object 与 `StrictServerInterface` 方法）；
  - `packages/core-client/src/schema.gen.ts`（TS 侧同名类型）；
  - `api/PROTOCOL.md#p9-t011--ai-二期跨实体知识生成契约0930`。
- **AI 纯函数先例**：
  - `backend/internal/ai/kdoc_conv.go`（受控 KDoc 转换与校验）；
  - `backend/internal/ai/client.go`（Chat provider 调用）；
  - `backend/internal/ai/kdoc_translate.go`、`backend/internal/ai/rag.go`（结构化 JSON/围栏剥离与预算模式）；
  - `backend/internal/ai/kdoc_stream.go`。
- **KDoc / 链接校验**：
  - `backend/internal/kdoc/kdoc.go`（`Validate`）；
  - `backend/internal/kdoc/document_links.go`（`InspectDocumentLinks` / `documentLink` 规则）；
  - FAQ 关联文档先例 `backend/internal/core/faq_related_documents.go`、`document_links.go`。
- **数据与契约字段**：`backend/migrations/0062_ai_foundation.sql` 的 `ai_jobs`（`generate_faq_drafts` / `generate_api_guide` CHECK、`input_payload` / `result_payload` / `applied_at`）；`ApiDefinitionRevision.normalized_contract` 的读取先例见 `backend/internal/core/api_definitions.go`。

## 3. 非目标边界（`P9-T012`）

- 不接入数据库事务、Core HTTP 端点或 Worker 轮询（归 `P9-T013`）；
- 不新增/修改 `backend/migrations/*.sql`，不修改 `api/openapi.yaml` 或任何生成物；
- 不实现 Admin-Web UI（`P9-T014` / `P9-T015`）；
- 不实现 Vision / Embedding / 批注读取；
- 不把 `ErrNotImplemented` 存根替换成半成品运行时；生成引擎保持与 DB/HTTP 解耦的纯 Go 函数。

## 4. 已记录的口径差异（`P9-T013` 需处理）

冻结规格 `docs/design/ai-phase2-cross-entity-spec.md §4` 把 `AI_FEATURE_DISABLED` 写成 `409`，但既有 AI 契约（`translateDocumentVariant`、`askProjectAi`、`askPublicSiteAi`）使用 `403` 通用拒绝。`P9-T011` 的 4 个新操作沿用 `403`，未新增 `409` 变体。`P9-T013` 实现运行时前必须确认最终状态码；若产品要求 `409`，应统一修订规格与既有 AI 契约，不要只让新端点返回 `409`。另：`AiJobType` 的两项二期枚举自 `P9-T001` 起已预置，`P9-T011` 只补说明，未产生枚举 diff。

## 5. 可直接复制使用的下一会话启动提示词

```text
请严格遵守 AGENTS.md 与 docs/README.md 的分层阅读协议，按 L0→L2 顺序加载：
1. docs/issues/registry.json（确认 P9-T011 为 Done、P9-T012 为 Planned，P9-T013～P9-T016 为 Planned）
2. docs/issues/phase-9/P9-T012.md 与 docs/issues/phase-9/README.md#p9-e05
3. docs/adr/ADR-063-ai-phase2-cross-entity-generation.md、docs/design/ai-phase2-cross-entity-spec.md §2.2/§3.2、docs/plans/ai-phase2-cross-entity-plan.md §4～§5
4. 当前实现事实：api/openapi.yaml（0.93.0 / 261 操作）、backend/internal/core/ai_cross_entity.go（4 个 501 存根）、backend/internal/ai/kdoc_conv.go、backend/internal/kdoc/document_links.go、backend/migrations/0062_ai_foundation.sql
5. docs/issues/evidence/P9-T011.md 与 docs/issues/handoffs/P9-T012-next-session.md（本文件）

请开始执行 P9-T012（纯 Go 跨实体生成引擎、OpenAPI 契约裁剪器与受控 KDoc 转换器）：

1. 严格保持零数据库迁移、零 OpenAPI/生成物变更；只实现与 DB/HTTP 解耦的纯 Go 函数。
2. 在 backend/internal/ai/ 新增 cross_entity.go 与 cross_entity_test.go：
   - 多文档（1..5 篇）KDoc 纯文本抽取、48,000 字符按文档均分预算裁剪与 source_truncated 告警；
   - 文档 → FAQ 的 prompt 构建、围栏剥离/容错 JSON 解析、问题 1..300 校验、受控 KDoc 答案转换与 kdoc.Validate；
   - AppendDocumentLinksToFaqKdoc：在答案 KDoc 末尾安全追加合法 occurrenceId + documentId 的 documentLink 段落，并用 kdoc.Validate 与 kdoc.InspectDocumentLinks 复核；
   - 从 ApiDefinitionRevision.normalized_contract 提取 API 元数据/Servers/SecuritySchemes/Operations 摘要，48,000 字符按操作边界裁剪与 contract_truncated 告警；
   - 受控 KDoc + apiRef 白名单：仅允许目标 apiDefinitionId 且本 Revision 真实存在的 operationId；伪造操作一律剔除/降级为行内代码并记 invalid_api_ref_stripped，最终 100% 过 kdoc.Validate；
   - 覆盖畸形/带围栏 JSON、预算截断、documentLink 幂等、apiRef 幻觉剥离等单测。
3. 不接入 Core HTTP/DB/Worker，不修改前端、api/openapi.yaml、fixtures、迁移或生成物；不实现 Vision/Embedding。
4. 运行 go test -v ./internal/ai/...（Go 1.25.5：PATH="$HOME/sdk/go1.25.5/bin:$PATH" GOTOOLCHAIN=local），以及根级 pnpm validate-contracts、pnpm codegen:check、pnpm lint、pnpm test、pnpm build 全部 exit 0。
5. 留存 docs/issues/evidence/P9-T012.md 与 docs/issues/handoffs/P9-T013-next-session.md，更新 registry/Issue/STATUS 快照，自审收口 P9-T012；保持 P9-T013 为 Planned 待授权，不得自动开始下一任务。
```

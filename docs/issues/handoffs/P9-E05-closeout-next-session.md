# P9-E05 批次收口交接 — AI 二期跨实体知识生成（P9-T011～P9-T016）

- 生成时间：2026-12-02
- 当前分支 / 基线：`codex/ai-phase2-cross-entity`（基线 `40b8ce17`；本批次交付本地提交，未 push、未合并）
- 当前契约事实：OpenAPI **0.93.0 / 261 操作**；数据库迁移 **68 份 / 137 表 / 42 `z_core_change`**（零新迁移）
- 批次状态：`P9-E05` 六项 **全部 Done / `self_review_passed`（自审）**；**registry 当前无 `Planned` / `Ready` / `In Progress`**

## 1. 当前进度摘要

1. `P9-T011` 交付 OpenAPI `0.93.0` 的 4 个跨实体操作（`generateProjectFaqDrafts`、`commitAiFaqDraftsJob`、`generateApiDefinitionGuide`、`commitAiApiGuideJob`）、`AiJobType` 与 2 个 Problem 错误码，零迁移变更。
2. `P9-T012` 交付纯 Go 跨实体引擎：多文档 48,000 字符均分裁剪与 `source_truncated`、OpenAPI 48,000 字符操作边界裁剪与 `contract_truncated`、串行/嵌套 JSON 容错解析、受控 KDoc 转换与 `apiRef` 白名单（非法引用安全降级 + `invalid_api_ref_stripped`）。
3. `P9-T013` 交付 Core 4 操作运行时与真实 Worker `ai.job.v1` 消费：权限门控、`422 AI_SOURCE_SCOPE_INVALID` 掩码防探测、`Idempotency-Key` 24h 回放、`FOR UPDATE + applied_at` 防重、FAQ `documentLink` 关联、指南 `apiRef` 二次复核、零批注读取、零正文 `ai_usage_events`。
4. `P9-T014` / `P9-T015` 交付 Admin-Web 两套向导：编辑器单篇 / 台账多选 ≤5 / FAQ 页三入口；OpenAPI 精确修订操作子集、结构化只读 KDoc 预览与真实 `.kdoc-ref-card`、`slug_taken` 内联、成功建文直接跳转编辑器。
5. `P9-T016` 收口：真实隔离栈连续两轮各 **37 checks / 0 fail / 0 unverified / 0 pageerror / axe 0 critical·serious**（PostgreSQL 17.2 `0001..0068` / 137 表 + RustFS + Meilisearch 1.55.0 + 仅 Chat Mock OpenAI（零 Embedding / 零 Vision）+ 真实 Core/Worker + 生产 admin-web + Chromium/axe）；根级九项门禁全 exit `0`。验收暴露并修复 3 处真实缺陷（FAQ 内联 `documentLink` 解析、代码块语言徽章 AA、深色语法 token 桥接），均有回归测试。

## 2. 关键锚点

- **验收资产**：
  - [脚本](../evidence/P9-T016-acceptance.mjs) · [机读报告](../evidence/P9-T016-report.json) · [证据](../evidence/P9-T016.md)
  - 截图（本地、gitignored）：`docs/issues/evidence/screenshots/P9-T016/`
- **合同 / 设计**：[ADR-063](../../adr/ADR-063-ai-phase2-cross-entity-generation.md) · [Spec](../../design/ai-phase2-cross-entity-spec.md) · [Plan](../../plans/ai-phase2-cross-entity-plan.md)
- **运行时**：[`backend/internal/ai/cross_entity.go`](../../../backend/internal/ai/cross_entity.go) · [`backend/internal/core/ai_cross_entity.go`](../../../backend/internal/core/ai_cross_entity.go) · [`backend/internal/worker/ai_cross_entity_jobs.go`](../../../backend/internal/worker/ai_cross_entity_jobs.go)
- **UI**：`apps/admin-web/src/components/ai/GenerateFaqDraftsModal.tsx` · `GenerateApiGuideModal.tsx` · `FaqAiJobsBanner.tsx` · `ApiGuideAiJobsBanner.tsx` · `apps/admin-web/src/services/aiCrossEntityService.ts`
- **本次缺陷修复**：
  - [`backend/internal/core/faq_related_documents.go`](../../../backend/internal/core/faq_related_documents.go) + [`faq_related_documents_test.go`](../../../backend/internal/core/faq_related_documents_test.go)
  - [`packages/kdoc-renderer/src/styles.css`](../../../packages/kdoc-renderer/src/styles.css) + [`code-badge-contrast.test.ts`](../../../packages/kdoc-renderer/tests/code-badge-contrast.test.ts)
  - [`packages/kdoc-editor/src/core/theme.css`](../../../packages/kdoc-editor/src/core/theme.css) + [`theme.test.ts`](../../../packages/kdoc-editor/tests/core/theme.test.ts)
- **已冻结口径**：
  - 归档 Project → `409 ARCHIVED`；归档源 Space / 指南目标 Space → 掩码 `422 AI_SOURCE_SCOPE_INVALID`。
  - FAQ `viewer` 入队/提交 → `403 FORBIDDEN`；指南入队因目标 Space 无 `edit` → 掩码 422。UI 三处入口对 viewer 全部隐藏。不要按 outline 简写改回 409/403。

## 3. 非目标 / 边界

- 不实现 Vision 素材 AltText（`generate_asset_alt_text`）或 Yjs 实时协同。
- 不新增数据库迁移、不修改 OpenAPI `0.93.0`（除非后续任务另有授权与契约收口）。
- 不自动合并或 `git push` 当前分支；由用户调度。
- 不自动开始任何新批次/新方向：当前 registry 无 `Planned` / `Ready`，后续必须先由用户明确选择任务或方向。

## 4. 建议的用户后续选题（均需用户授权）

| 方向 | 入口 | 说明 |
| --- | --- | --- |
| V1 发布准备复核 | [P8-EXIT 复核证据](../evidence/P8-EXIT-release-readiness-r2.md) · [GATES](../GATES.md) | 当前 V1 评估仍为 `not_ready`；可作为独立评估重新判读，不重开历史 Gate。 |
| Vision 素材 AltText | [ADR-063](../../adr/ADR-063-ai-phase2-cross-entity-generation.md) Follow-ups | 二期明确延后；需新增契约/模型/安全范围后立项。 |
| 书籍/手册模板、脚注等 | [P3-E10](../phase-3/README.md#p3-e10) 后续 | 按产品优先级另立 Issue/批次。 |
| 其他用户指定方向 | — | 先登记 registry Issue/Epic 与规格，再授权执行。 |

## 5. 可直接复制使用的下一会话启动提示词

### 5.1 只做后续选题评估（推荐，不改代码）

```text
请严格遵守 AGENTS.md 与 docs/README.md 的分层阅读协议，先只读加载：
1. docs/issues/registry.json（确认 P9-T011～P9-T016 为 Done、当前无 Planned/Ready/In Progress）
2. STATUS.md 的 Current Stage / Phase Status / Immediate Next Steps / Risks
3. docs/issues/handoffs/P9-E05-closeout-next-session.md 与 docs/issues/evidence/P9-T016.md

P9-E05 已由用户验收收口。现在请不要实现任何代码或修改仓库；先向用户汇报当前可选的下一方向（V1 发布准备复核 / Vision AltText / 书籍模板与脚注 / 其他），说明每个方向的依赖、契约与迁移影响、验收门禁和风险，并等待用户明确选择。若用户尚未指定方向，不要自动开始任何任务。
```

### 5.2 用户已明确选择「V1 发布准备复核」时

```text
请严格遵守 AGENTS.md 与 docs/README.md 的分层阅读协议，按 L0→L2 加载 registry.json、STATUS.md、docs/issues/GATES.md、P8-EXIT 复核证据与 docs/issues/handoffs/P9-E05-closeout-next-session.md。

用户已明确授权：对当前代码基线做一次只读的 V1 发布准备复核（不是重开 P0-EXIT～P8-EXIT 历史 Gate，也不是自动发布）。请先确认 P9-E05 收口后的契约/迁移/门禁事实（OpenAPI 0.93.0 / 261 操作、68 迁移 / 137 表），再按 P8-EXIT 的评估口径复跑可复现门禁与发布前检查，输出复核报告与证据路径；不修改业务代码、不新建迁移、不 push/合并，若发现阻断项先报告再等用户决定。
```

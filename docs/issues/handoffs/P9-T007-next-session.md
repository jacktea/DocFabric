# P9-T007 下一会话交接文档 — 双端 Chunk 向量投影契约（Meilisearch v1.55）、迁移 0064 与 Worker 投递

> **2026-11-26 排期顺延提示**：经用户确认，批次 [`P2-E20`](../../plans/content-deletion-and-trash-plan.md)（内容两级删除与回收站，`P2-T086`～`P2-T090`）优先实施并占用迁移 `0063` 与 OpenAPI `0.84.0`。本任务 **`P9-T007` 推后至 `P2-E20` 完成并合并回 `codex/phase-9-ai` 之后启动**，届时请将下文中原预占的 `0063_ai_embedding_chunks.sql` 顺延为 **`0064_ai_embedding_chunks.sql`**，且 Chunk 分块与重建查询须过滤 `deleted_at IS NULL` 的未删除实体与语种。

- 生成时间：2026-11-25（2026-11-26 追加顺延备注）
- 前置完成任务：**P9-T006**（`Done` / `self_review_passed`，分支 `codex/phase-9-ai`，见 [P9-T006](../phase-9/P9-T006.md) 与 [证据](../evidence/P9-T006.md)）
- 阶段 A（`P9-E02` + `P9-E03`）已于 `P9-T006` 里程碑收口：仅配置 Chat、零 Embedding 下作者侧 AI 写作/结构化生成/整篇变体翻译真实栈联合验收 20/20 PASS，连续两轮可复现。
- 下一任务 **P9-T007** 维持 `Planned`（需用户授权转入 `In Progress` 后启动）。

---

## 1. 当前基线锚点（P9-T006 收口后）

- 契约与迁移：`api/openapi.yaml`（`0.83.0` / `201` 操作）· `backend/migrations/0062_ai_foundation.sql`（62 迁移 / 130 表）
- 关键实现：
  - AI 底座：[backend/internal/ai/](../../../backend/internal/ai/)（client / provider / ssrf / secrets / usage / ratelimit / retention / kdoc_conv / kdoc_translate / authoring_context）
  - 作者写作 SSE：[backend/internal/core/ai_authoring.go](../../../backend/internal/core/ai_authoring.go)（`delta`/`citations`/`done`/`error`；客户端断连 → usage `cancelled`/`CLIENT_CANCELLED`）
  - 变体翻译：[backend/internal/core/ai_translate.go](../../../backend/internal/core/ai_translate.go) + [backend/internal/worker/ai_jobs.go](../../../backend/internal/worker/ai_jobs.go)（`ai.job.v1`；usage 按任务累计，取消时累计 Token 一并落库）
  - 编辑器 AI：[packages/kdoc-editor/src/core/aiAuthoring.ts](../../../packages/kdoc-editor/src/core/aiAuthoring.ts) · [AiAuthoringPanel.tsx](../../../packages/kdoc-editor/src/react/chrome/AiAuthoringPanel.tsx)
  - 管理端：[apps/admin-web/src/components/organizations/OrganizationAiSettingsTab.tsx](../../../apps/admin-web/src/components/organizations/OrganizationAiSettingsTab.tsx) · [ProjectAiSettingsSection.tsx](../../../apps/admin-web/src/components/settings/ProjectAiSettingsSection.tsx) · [SiteAiSettingsSection.tsx](../../../apps/admin-web/src/components/sites/SiteAiSettingsSection.tsx) · [VariantTranslationModal.tsx](../../../apps/admin-web/src/components/editor/VariantTranslationModal.tsx)
- 里程碑验收脚本：[scripts/p9-t006-ai-authoring-e2e.mjs](../../../scripts/p9-t006-ai-authoring-e2e.mjs)（内嵌 Mock OpenAI-Compatible Server；PG 0001..0062 + RustFS + Meilisearch v1.55 + server/worker + Built admin-web + Chromium + axe）
- P9-T006 期间修复的真实缺陷（务必保留回归）：
  1. `ProjectAiSettingsSection` / `SiteAiSettingsSection` 的 FormActions 未包裹 `<form>` 且缺 `submitType="button"` → 保存按钮静默无效（已修 + `apps/admin-web/src/tests/p9-t006-ai-settings-save.test.ts`）；
  2. KDoc callout 标题文本对比度（amber/emerald/red-600 在浅底 3.07/3.58/4.41:1）→ 下沉 -700（`packages/kdoc-renderer/src/styles.css` + `packages/kdoc-renderer/tests/callout-contrast.test.ts`）；
  3. 编辑器销毁后 `commands.focus()` 抛 tiptap 未捕获异常（locale 切换/回填竞态）→ `applyAiPreviewToEditor` / `closeAiSession` / handle `focus()` 全部加 `isDestroyed` 守卫（`packages/kdoc-editor` + 回归用例）。

## 2. P9-T007 核心目标（阶段 B 底座，零新增基础设施）

按 [P9-T007](../phase-9/P9-T007.md) Scope/Acceptance 执行：

1. **Chunk 投影契约**：`packages/search-projection-schema/` 新增 `admin-chunk.schema.json`（`projection: "admin_chunk"`，键前缀 `admc:`）与 `reader-chunk.schema.json`（`rdrc:`），含 `headingPath`、`startBlockId`、`blockIds[]`、`embeddingModelKey`、`chunkIndex`；`manifest.json` 登记双索引 + `neverReads` 互斥 + 正反 fixtures；`scripts/search-projection-contract.mjs` 校验器同步（既有整篇索引契约逐字节不动）。
2. **迁移 0063**：`ai_chunk_embedding_cache`（PK `(organization_id, embedding_model_key, content_hash)`）+ `ai_chunk_projection_inbox`（PK `(consumer, event_id)`，**不加 outbox_events 外键**防锁死）；同步 `backend/migrations/manifest.json`、`db-smoke`（含 `0062→0063`、`0061→0063` 升级演练）与 `db-constraints`。
3. **分块器 + Worker 投递**：KDoc heading 树切章（保护 `codeBlock`/`table`/`callout`/`steps` 原子性，携带 `startBlockId`/`blockIds`）、FAQ 单问答切块、API 摘要；Meilisearch v1.55 多维度 `userProvided` embedder（`vec_d384/512/768/1024/1536/3072`）；Worker Outbox 消费 + 重建 CLI（`admin-chunk-rebuild --project`、`reader-chunk-rebuild --site`）；未配置 Embedding 时优雅跳过，绝不阻塞 P4 既有投影与站点激活。
4. **验收**：真实 Meilisearch 下双索引互斥/隔离、缓存去重不重复计费、双组织不同维度不碰撞、模型切换重建收敛；`pnpm validate-contracts && pnpm db:smoke && pnpm db:constraints` 全绿。

契约扩展配方与 QA 陷阱参见历史记忆（[P9-T002](../evidence/P9-T002.md) 的 codegen/manifest 哈希、`pnpm --dir` 不存在、迁移 manifest 计数 63/表数、`userProvided` embedder 命名一致性）。

## 3. 非目标边界

- 不实现混合检索查询、RAG 问答接口与抽屉（归 [P9-T008](../phase-9/P9-T008.md)、[P9-T009](../phase-9/P9-T009.md)）。
- 不修改 `admin_document` / `reader_document` 既有索引结构与查询契约；不重开 Phase 0～8 Gate。
- 阶段 A 冻结的 OpenAPI `0.83.0` / 迁移 `0062` 除本任务必需的增量外不动。

## 4. 已知待跟进项（来自 P9-T006，非本任务阻塞）

1. **编辑器 Enter 内容丢失观察（高优先，待立案）**：在 `P9-T006` 富文档（含 documentRef/image NodeView）中，光标位于段内时按 Enter 出现整段正文消失（DOM 探针实证：Enter 后源段为空且全文不含该句）。P9-T005 简单文档未复现，根因未定位；建议单独建任务用最小文档矩阵做 Tiptap/PM 拆行回归，勿与阶段 B 混做。
2. **Worker vs API 的 snippetRef 校验不对称**：`translate-variant` 可生成目标语种缺 snippet 已批准修订的草稿，编辑器保存会 422（`validateSnippetRefs` 按消费 locale 精确匹配）。P9-T006 已按运营形态 seed 双语批准修订完成验收；建议后续评估「翻译时告警/阻断」或「写入侧 fallback」产品口径。
3. AI 写作 SSE 的 `X-RateLimit-*` 与前端 429 提示已由 P9-T005 覆盖；上游 429 与网关限流分离，阶段 B 限流复用 `ai/ratelimit.go`。

## 5. 下一会话启动提示词（可直接复制）

```text
请执行 P9-T007（双端 Chunk 向量投影契约（Meilisearch v1.55）、迁移 0063 与 Worker 投递 / 依赖 P9-T002、P9-T006 已 Done）。粘贴本提示词即授权将 P9-T007 从 Planned 转入 In Progress，在当前分支 codex/phase-9-ai 本地推进并本地提交（不 push）。

按 AGENTS.md 分层阅读协议加载：docs/issues/registry.json（P9-T007 条目）→ docs/issues/phase-9/P9-T007.md → docs/issues/handoffs/P9-T007-next-session.md → docs/adr/ADR-059-ai-authoring-translation-and-rag-knowledge-assistant.md（D6）→ docs/design/ai-capabilities-spec.md §5.1 → docs/plans/ai-capabilities-plan.md §2.2 & §3.3。先在 registry.json 与 P9-T007.md Execution Record 登记认领（Owner、In Progress、基线 codex/phase-9-ai@<HEAD>）。

环境前置要求：所有 Go / core:integration / db:smoke / db:constraints / validate-contracts / 根级 lint-test-build 与真实栈 E2E 命令均须显式前置 PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH" GOTOOLCHAIN=local。

核心实施范围：
1. 扩展 packages/search-projection-schema 双 Chunk 契约（admin-chunk / reader-chunk）、manifest 双索引与 neverReads 互斥断言、共享 fixtures 与 scripts/search-projection-contract.mjs 校验器；既有 admin-document/reader-document 契约逐字节不变。
2. 新增 backend/migrations/0063_ai_embedding_chunks.sql（ai_chunk_embedding_cache + ai_chunk_projection_inbox 无 outbox 外键），更新迁移 manifest、db-smoke（空库 0001..0063 与 0061→0063/0062→0063 升级）与 db-constraints。
3. backend/internal/search 新增 KDoc 语义分块器（heading 树/blockIds/startBlockId、codeBlock/table/callout/steps 原子保护、FAQ 单问答、API 摘要），backend/internal/worker 实现 Chunk Outbox 消费与多维度 userProvided 向量投递（vec_d384..vec_d3072，未配置 Embedding 优雅跳过），cmd/ 新增 admin-chunk-rebuild / reader-chunk-rebuild 幂等重建 CLI。
4. 真实 Meilisearch v1.55 + Mock Embedding Server 验收：双索引键空间/数据源互斥、缓存去重（未改动段落不重复 Embedding）、双组织 1024/1536 维并行不碰撞、切换模型重建收敛、未配置 Embedding 时既有编辑/发布/搜索 100% 不受阻。
5. 运行全量门禁：pnpm validate-contracts && pnpm db:smoke && pnpm db:constraints && 相关 Go 测试 && pnpm lint && pnpm test && pnpm build（全部退出码 0）。完成后更新 docs/issues/evidence/P9-T007.md、自审置 Done、为下一候选任务 P9-T008 生成交接文件并在本地提交。
```

# P9-T010 Next Session Handoff — Phase 9 AI 全栈真实环境联合验收与 `0061→0064` 无损升级演练

> **已消费（2026-11-27）**：本交接是 `P9-T009` 收口时为 `P9-T010` 生成的启动交接，任务已执行完毕并置 `Done / self_review_passed`。
> 当前批次后续候选见 [P9-T010-closeout-next-session.md](./P9-T010-closeout-next-session.md)。

- 生成时间：2026-11-27
- 上一任务：[P9-T009](../phase-9/P9-T009.md)（已在 [registry.json](../registry.json) 中标记 **Done / self_review_passed**，证据见 [P9-T009.md](../evidence/P9-T009.md)）
- 下一待授权候选任务：[P9-T010](../phase-9/P9-T010.md)（当前在 [registry.json](../registry.json) 中保持 **Planned**，须用户明确授权后再认领进入 `In Progress`）

## 1. 当前进度摘要

- **Phase 9 AI 阶段 A（`P9-E02`～`P9-E03`：`P9-T001`～`P9-T006`）与阶段 B 研发/单测交付（`P9-T007`～`P9-T009`）均已完成（`Done / self_review_passed`）**：
  - OpenAPI `0.85.0`（227 operations / 722 cases）与迁移 `0064`（132 tables）已收口并通过 `validate-contracts` 与 `codegen:check`；
  - `P9-T007`：双端 Chunk 向量投影契约与 Worker 投递/缓存去重已落地并完成真实栈 6 场景 E2E；
  - `P9-T008`：双端混合检索（`hybrid` / `keyword_fallback`）、Grounded RAG SSE、受限站 `401/403` 零泄露、`429 Retry-After`、写作知识库注入与 `pnpm core:integration`（exit `0`，3843 HTTP responses / 227 operations）已收口；
  - `P9-T009`：`site-renderer` 同源 `/{mountPrefix}/_gateway/ai/ask`、`readerQaEnabled` 运行时开关感知、5 模板顶栏/`Cmd+K`/独立搜索页/右侧多轮问答抽屉，以及 `admin-web` 顶栏「知识助手」抽屉、混合检索展示与写作「参考项目知识库」联动均已通过 package & root `lint`/`test`/`build`（`site-renderer` 189 pass、`admin-web` 621 pass、`search-projection` `browser.violations: 0`）。

## 2. 关键代码、脚本与契约锚点

- **真实栈脚本参考（按既有全栈模式编写 `scripts/p9-t010-ai-fullstack-e2e.mjs`）**：
  - `scripts/p3-t043-site-templates-e2e.mjs`（5 模板 × 明暗 × 1440/390 + `@axe-core/playwright` + 单一多站点 `site-renderer`）
  - `scripts/p9-t006-ai-authoring-e2e.mjs` / `scripts/p9-t007-chunk-vector-e2e.mjs`（隔离 PG、RustFS、Meilisearch `v1.55`、Mock OpenAI Server、`docfabric-server`/`docfabric-worker`）
  - `scripts/core-integration.mjs`（一次性隔离栈启动与环境管理）
- **核心代码与迁移入口**：
  - 迁移演练：`backend/migrations/0001..0064`（`manifest.json` 64 迁移 / 132 表）—— `P9-T010` 须覆盖**空库 `0001..0064`** 与 **存量内容/历史 V3 快照 `0061→0064` 无损升级**（注意 [P9-T010.md](../phase-9/P9-T010.md) 中历史上曾残留 `0063` 字样，实际契约已随 `P2-E20` 顺延并实际落地至 **`0064`**，演练请按真实存在的 `0001..0064` 与 `0061→0064` 执行）。
  - 后端 Core / AI / Search：`backend/internal/core/ai.go`、`backend/internal/core/ai_rag.go`、`backend/internal/core/ai_authoring.go`、`backend/internal/core/search.go`、`backend/internal/core/reader_search.go`、`backend/internal/core/runtime_resolve.go`、`backend/internal/ai/rag.go`、`backend/internal/search/meili_chunks.go`
  - 前端双端：`apps/site-renderer/src/lib/sameOriginGateway.ts`、`apps/site-renderer/src/lib/readerQa.ts`、`apps/site-renderer/src/lib/readerInteractions.ts`、`apps/site-renderer/src/layouts/ReaderLayout.astro`、`apps/admin-web/src/components/ai/ProjectKnowledgeDrawer.tsx`、`apps/admin-web/src/components/shell/ProjectAppShell.tsx`、`apps/admin-web/src/components/search/`、`apps/admin-web/src/components/editor/DocumentEditor.tsx`
- **批次收口需更新文档**：
  - [docs/issues/evidence/P9-T010.md](../evidence/P9-T010.md)
  - [docs/design/ai-capabilities-spec.md](../../design/ai-capabilities-spec.md) 与 [docs/plans/ai-capabilities-plan.md](../../plans/ai-capabilities-plan.md)（同步批次交付状态）
  - [docs/issues/phase-9/README.md](../phase-9/README.md)、[docs/issues/registry.json](../registry.json) 与 [STATUS.md](../../../STATUS.md)（仅更新快照章节，不重开 Phase 0～8 Gate）

## 3. 非目标边界（Non-goals）

- 不在 `P9-T010` 中顺手实现二期「跨实体知识生成」（文档→FAQ、OpenAPI→指南、图片自动 AltText）功能代码；
- 不重开 Phase 0～8 历史 Gate，维持 V1 发布就绪独立评估口径；
- 本交接生成后 `P9-T010` 保持 `Planned`，未经用户明确调度不得自动执行。

## 4. 下一会话可直接复制的启动提示词

```text
请认领并执行 P9-T010（Phase 9 AI 全栈真实环境联合验收与 0061→0064 无损升级演练）。粘贴本提示词即授权在当前分支 codex/phase-9-ai 本地推进并本地提交（不 push）。

按 AGENTS.md 分层阅读协议加载：docs/issues/registry.json（P9-T009 & P9-T010 条目）→ docs/issues/phase-9/P9-T010.md → docs/issues/handoffs/P9-T010-next-session.md → docs/adr/ADR-059-ai-authoring-translation-and-rag-knowledge-assistant.md → docs/design/ai-capabilities-spec.md → docs/plans/ai-capabilities-plan.md。

环境前置要求：所有 Go / codegen / validate-contracts / db:smoke / db:constraints / core:integration / 根级 lint-test-build 命令均须显式前置 PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH" GOTOOLCHAIN=local。

核心执行与验证范围：
1. 双库迁移演练（注意迁移已顺延至 0064）：在一次性隔离 PostgreSQL 上分别验证空库按序迁移 0001..0064，以及预跑 0001..0061（含存量文档、草稿与已激活 V3 站点快照）后无损升级至 0064（历史数据与 V3 制品逐字节完好、全部 AI 开关默认保持 false）。
2. 新增全链路联合验收脚本 scripts/p9-t010-ai-fullstack-e2e.mjs 并连续跑通两轮 PASS（0 fail / 0 unverified）：在隔离 PG + RustFS + 真实 Meilisearch v1.55 + 可控 Mock OpenAI（支持 Chat + 1024/1536 异构 Embedding）+ 真实 docfabric-server / docfabric-worker / 单一多站点 site-renderer + 生产 admin-web + Playwright Chromium 下覆盖：多组织异构维度与块级缓存去重、作者侧「参考项目知识库」含 ACL 起草/Diff/Ctrl+Z/FAQ/变体翻译 If-Match、草稿隔离/公开 RAG #blockId 高亮/激活回滚不重启切换/受限 401→403 零泄露/external_static 零入口、429 限流/Embedding 断开平滑退回 keyword_fallback/grounded_refusal/ai_usage_events 零正文审计、5 模板 × 明暗 × 1440/390 与管理端知识助手/AI 设置的 0 横向溢出及 @axe-core/playwright 0 critical/serious 违规，并核查 ai_jobs 与 vision_config 二期扩展预留位。如联合实测发现真实集成或 UI/a11y 缺陷，请同步定位修复后再连续两轮重跑通过。
3. 运行全量收口门禁（均须退出码 0）：node scripts/p9-t010-ai-fullstack-e2e.mjs（连续两轮）、pnpm validate-contracts && pnpm codegen:check && pnpm db:smoke && pnpm db:constraints && pnpm core:integration、pnpm lint && pnpm test && pnpm build。完成后沉淀 docs/issues/evidence/P9-T010.md，将 ai-capabilities-spec.md / ai-capabilities-plan.md / phase-9/README.md / registry.json / STATUS.md 快照同步为 Phase 9 本批交付收口（自审置 Done），并在本地提交（不 push）。
```

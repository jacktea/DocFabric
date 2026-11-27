# Phase 9 AI Batch Closeout Handoff — next candidate

- 生成时间：2026-11-27
- 上一任务：[P9-T010](../phase-9/P9-T010.md)（Phase 9 AI 全栈真实环境联合验收与 `0061→0064` 无损升级演练），已在 [registry.json](../registry.json) 标记 **Done / `self_review_passed`**（自审），证据 [P9-T010.md](../evidence/P9-T010.md) + [P9-T010-report.json](../evidence/P9-T010-report.json)
- 下一候选：**Phase 9 AI 能力二期「跨实体知识生成」规划**（文档→FAQ 草稿 / OpenAPI→入门指南 / 图片自动 AltText），当前**尚未立项**，须用户明确调度并先建 Issue / Spec / Plan

## 1. 当前进度摘要（Phase 9 本批已收口）

- **阶段 A（`P9-E02` + `P9-E03`）与阶段 B（`P9-E04`）共 10 项 Issue 全部 Done / `self_review_passed`**：
  - `P9-T001`～`P9-T006`：AI 底座契约与迁移 `0062`、组织/项目/站点 AI 设置与安全治理、AI 写作 SSE + 受控 KDoc 转换、Worker 整篇变体翻译与 `If-Match` 应用、共享 `kdoc-editor` 写作/翻译 UI、阶段 A 真实栈里程碑（连续两轮 20/20）；
  - `P9-T007`：双端 Chunk 向量投影契约、迁移 `0064`（132 表）与 Worker 投递 / 重建 CLI；
  - `P9-T008`：OpenAPI `0.85.0`（227 operations）双端混合检索 + Grounded RAG SSE + 写作知识库真实注入；
  - `P9-T009`：读者端同源 `/{mountPrefix}/_gateway/ai/*`、5 模板 `Cmd+K`/问答抽屉、admin 顶栏知识助手；
  - `P9-T010`（本次）：全栈联合验收 + 双库迁移演练，连续两轮全绿（248 / 246 checks，0 unverified），根级八项门禁全 `0`。
- **契约事实**：OpenAPI `0.85.0` / 227 operations / 722 OpenAPI cases；迁移 `0001..0064` / 132 public tables / 42 `z_core_change` 触发器；`ai_usage_events` 14 列元数据（零正文）。
- **分支状态**：`codex/phase-9-ai` 本地提交，未 push；`P9-E01`（Yjs 实时协同）仍 **Deferred**；V1 发布就绪维持 `not_ready` 独立评估口径。

## 2. 关键代码、脚本与契约锚点

- **全栈验收脚本（可直接复用其真实栈脚手架）**：`scripts/p9-t010-ai-fullstack-e2e.mjs`
  - 双库：`p9t010_empty`（`0001..0064`）/ `p9t010_upgrade`（`0001..0061` → 存量种子 → `0064`）；
  - Mock OpenAI：`/v1/chat/completions`（探活 / RAG 改写 / grounded 回答 / `INSUFFICIENT_EVIDENCE` / authoring SSE / 变体翻译流式 JSON）+ `/v1/embeddings`（1024/1536、503 注入）；
  - 真实 `docfabric-server` / `docfabric-worker` / `identity-bootstrap` / `admin-chunk-rebuild` / `reader-chunk-rebuild` + 单一多站点 `site-renderer`（不重启）+ 生产 `admin-web`；
  - 环境变量开关：`P9T010_SKIP_BUILD=1`（复用已构建产物）、`P9T010_KEEP=1`（保留容器便于排查）。
- **二期扩展点**：
  - `ai_jobs.job_type` CHECK 已预留 `generate_faq_drafts` / `generate_api_guide` / `generate_asset_alt_text`（`backend/migrations/0062_ai_foundation.sql`）；
  - `organization_ai_settings.vision_config` + `vision_api_key_encrypted` 槽位（同迁移），一期仅加密持久化与结构校验；
  - 草稿产出模式沿用 `ai_jobs.result_payload` + 作者预览确认（`backend/internal/worker/ai_jobs.go`、`backend/internal/core/ai_translate.go`）；
  - Worker 消费者注册：`backend/cmd/worker/main.go`（`AIJobEventType` / `AIJobHandler`）。
- **规格与计划入口**：[ai-capabilities-spec.md](../../design/ai-capabilities-spec.md) §7 二期扩展预留、[ai-capabilities-plan.md](../../plans/ai-capabilities-plan.md)、[ADR-059](../../adr/ADR-059-ai-authoring-translation-and-rag-knowledge-assistant.md)。

## 3. 非目标边界（Non-goals）

- 不在未立项状态下实现跨实体知识生成业务代码或改动 OpenAPI / 迁移；
- 不重开 Phase 0～8 历史 Gate，不改写 V1 发布就绪独立评估口径；
- 不把 Mock OpenAI 结果当作真实厂商线上压测结论。

## 4. 可直接复制的下一会话启动提示词

```text
请先规划（不要直接实现）Phase 9 AI 能力二期「跨实体知识生成」（文档→FAQ 草稿、OpenAPI→入门指南、图片自动 AltText）。
当前分支 codex/phase-9-ai 已在 P9-T010 收口（Phase 9 AI 本批 10 项 Issue 全部 Done / self_review_passed），证据见 docs/issues/evidence/P9-T010.md。

按 AGENTS.md 分层阅读协议加载：docs/issues/registry.json（Phase 9 条目与 statuses）→ docs/issues/phase-9/README.md → docs/issues/evidence/P9-T010.md → docs/design/ai-capabilities-spec.md §7 → docs/plans/ai-capabilities-plan.md → docs/adr/ADR-059-ai-authoring-translation-and-rag-knowledge-assistant.md。

本阶段只产出规划：新增二期 Spec / Plan、登记 Issue（保持 Planned，未经我再确认不得开工），明确
1) 三类生成的触发入口、草稿/暂存与应用语义（沿用 ai_jobs.result_payload + 作者确认）；
2) 复用 ai_jobs 预留 job_type 与 vision_config 槽位的契约增量（OpenAPI 版本与迁移号）；
3) 权限/归档/限流/审计与二期验收口径（含真实栈 E2E 门禁）。
规划完成后请给出待授权的首条 Issue 与 handoff，不要修改产品代码、契约或迁移。
```

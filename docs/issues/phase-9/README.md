# Phase 9 — Collaboration & AI

[总入口](../README.md) · [注册表](../registry.json) · [依赖](../DEPENDENCIES.md) · [设计覆盖](../TRACEABILITY.md) · [ADR-059](../../adr/ADR-059-ai-authoring-translation-and-rag-knowledge-assistant.md) · [AI 功能规格](../../design/ai-capabilities-spec.md) · [AI 实施计划](../../plans/ai-capabilities-plan.md)

本阶段包含：

- **延后范围**：`P9-E01` 实时协同（Yjs），继续保持 `Deferred`；
- **AI 二期跨实体知识生成已收口（2026-12-02）**：`P9-E05`（`P9-T011`～`P9-T016`，[ADR-063](../../adr/ADR-063-ai-phase2-cross-entity-generation.md) · [规格](../../design/ai-phase2-cross-entity-spec.md) · [计划](../../plans/ai-phase2-cross-entity-plan.md) · [批次收口交接](../handoffs/P9-E05-closeout-next-session.md)）六项全部 **Done / `self_review_passed`（自审）**，交付 OpenAPI `0.93.0` / 261 操作（4 个跨实体操作、零迁移变更）、纯 Go 跨实体生成引擎、Core 4 操作与 Worker `ai.job.v1` 消费、Admin-Web「文档 → FAQ 草稿」三入口向导与「OpenAPI → 入门指南」向导；收口项 [P9-T016](P9-T016.md) 在真实隔离栈（PostgreSQL 17.2 `0001..0068` / 137 表 + RustFS + Meilisearch 1.55.0 + 仅 Chat Mock OpenAI（零 Embedding / 零 Vision）+ 真实 Core/Worker + 生产 admin-web + Chromium/axe）连续两轮 **37 checks / 0 unverified / 0 pageerror / axe 0 critical·serious**，并修复 3 处真实缺陷（FAQ 内联 documentLink 解析、代码块语言徽章 AA、深色语法 token 桥接）均带回归；根级九项门禁全 exit `0`（[证据](../evidence/P9-T016.md) · [机读报告](../evidence/P9-T016-report.json)）。`generate_asset_alt_text` 与 `vision` 继续延后；registry 无 `Planned` / `Ready` / `In Progress`，分支合并/push 与后续方向由用户调度。
- **P9-T006 遗留缺陷已收口（2026-12-02）**：`P9-E06` / [`P9-T017`](P9-T017.md) **Done / `self_review_passed`**（自审）；修复 AI 选区 Enter 内容丢失与 `translate-variant` Snippet 目标语种校验不对称，零 OpenAPI / 零迁移，证据 [P9-T017](../evidence/P9-T017.md)。
- **AI 能力批次已交付（2026-11-27）**：按 **「先交付 AI 写作与整篇变体翻译（`P9-E02` + `P9-E03`），后交付双端语义检索与 RAG 知识问答（`P9-E04`）」** 的两阶段顺序立项的 3 个 Epic / 10 个 Issue（`P9-T001`～`P9-T010`）**全部完成（`Done` / `self_review_passed`）**。阶段 B（`P9-E04`：`P9-T007`～`P9-T010`）于 2026-11-26 经用户确认推后至 [`P2-E20`](../phase-2/README.md#p2-e20) 完成并合回 `codex/phase-9-ai` 后启动（迁移号顺延 `0064`、OpenAPI 顺延 `0.85.0`），已按该顺延契约收口：[联合验收证据](../evidence/P9-T010.md) 覆盖空库 `0001..0064` + 存量 `0061→0064` 无损升级、双组织 1024/1536 异构维度、作者侧知识库、双端隔离与激活/回滚不重启、受限 `401→403`、`429`/`keyword_fallback`/诚实拒答/零正文审计、5 模板 × 明暗 × `1440/390` + `@axe-core/playwright` 0 违规。二期「跨实体知识生成」尚未立项，待用户另行调度。

## P9-E01 — Realtime Collaboration (Yjs) — Deferred

实时协同（Yjs）仍作为远期范围保持 `Deferred`，不建立可执行任务，不阻塞当前 AI 能力批次。

## P9-E02 — AI 统一底座、Model Provider 与安全治理（2026-11-25 立项）

| Issue                 | 标题                                                            | 当前状态 | 依赖                                                             |
| --------------------- | --------------------------------------------------------------- | -------- | ---------------------------------------------------------------- |
| [P9-T001](P9-T001.md) | AI 底座契约与前向迁移收口（OpenAPI 0.82.0 / 迁移 0062）         | Done     | [P3-T043](../phase-3/P3-T043.md), [P8-EXIT](../GATES.md#p8-exit) |
| [P9-T002](P9-T002.md) | AI 统一底座服务层（Provider/SSRF/密文/限流审计）与管理端设置 UI | Done     | [P9-T001](P9-T001.md)                                            |

## P9-E03 — AI 写作、改写优化与整篇变体结构化翻译（先交付，2026-11-25 立项）

| Issue                 | 标题                                                              | 初始状态 | 依赖                                         |
| --------------------- | ----------------------------------------------------------------- | -------- | -------------------------------------------- |
| [P9-T003](P9-T003.md) | AI 写作 SSE 引擎（OpenAPI 0.83.0）、受控 KDoc 转换与上下文插槽    | Done     | [P9-T002](P9-T002.md)                        |
| [P9-T004](P9-T004.md) | Worker 异步整篇 `DocumentVariant` 结构化翻译与乐观锁预览应用      | Done     | [P9-T002](P9-T002.md)                        |
| [P9-T005](P9-T005.md) | 共享 `kdoc-editor` 行内 AI 写作浮层（Doc/FAQ）与变体翻译 UI       | Done     | [P9-T003](P9-T003.md), [P9-T004](P9-T004.md) |
| [P9-T006](P9-T006.md) | 作者侧 AI 写作与整篇变体翻译真实栈里程碑验收（零 Embedding 闭环） | Done     | [P9-T005](P9-T005.md)                        |

## P9-E04 — 双端语义检索、Chunk 向量投影与 RAG 知识问答（推后至 `P2-E20` 收口合并后启动）

| Issue                 | 标题                                                                   | 当前状态 | 依赖                                                                           |
| --------------------- | ---------------------------------------------------------------------- | -------- | ------------------------------------------------------------------------------ |
| [P9-T007](P9-T007.md) | 双端 Chunk 向量投影契约（Meilisearch v1.55）、迁移 0064 与 Worker 投递 | Done     | [P9-T002](P9-T002.md), [P9-T006](P9-T006.md), [P2-T090](../phase-2/P2-T090.md) |
| [P9-T008](P9-T008.md) | 双端混合检索、Grounded RAG 问答后端（OpenAPI 0.85.0）与点亮写作知识库  | Done     | [P9-T003](P9-T003.md), [P9-T007](P9-T007.md)                                   |
| [P9-T009](P9-T009.md) | 双端右侧多轮问答抽屉、`Cmd/Ctrl+K` 融合与同源 `/_gateway/ai/*`         | Done     | [P9-T008](P9-T008.md)                                                          |
| [P9-T010](P9-T010.md) | Phase 9 AI 全栈真实环境联合验收与 `0061→0064` 无损升级演练             | Done     | [P9-T006](P9-T006.md), [P9-T009](P9-T009.md)                                   |

## P9-E05

Phase 9 AI 二期跨实体知识生成（2026-12-02 立项；`P9-T011` 已交付 OpenAPI `0.93.0` 契约、`P9-T012` 已交付纯 Go 跨实体生成引擎、`P9-T013` 已交付 Core 4 操作与 Worker 异步消费、`P9-T014` 已交付 Admin-Web「文档 → FAQ 草稿」向导与三大入口、`P9-T015` 已交付 Admin-Web「OpenAPI → 入门指南」向导与结构化预览新建文档 UI，均零迁移变更；[ADR-063](../../adr/ADR-063-ai-phase2-cross-entity-generation.md) · [规格](../../design/ai-phase2-cross-entity-spec.md) · [实施计划](../../plans/ai-phase2-cross-entity-plan.md) · [批次收口交接](../handoffs/P9-E05-closeout-next-session.md)）。完全复用 `0062_ai_foundation.sql` 的 `ai_jobs` 与 `ai_usage_events`，仅依赖纯文本 Chat LLM（零 Embedding、零 Vision、`generate_asset_alt_text` 继续延后），交付「文档 → FAQ 草稿（单篇与多选 ≤5 篇批量提取，预览勾选与 KDoc `documentLink` 关联源文档）」与「OpenAPI 精确修订 → 入门指南（预览确认并在指定 Space 新建文档草稿，白名单核验 `apiRef`）」；严守零批注读取、防越权探测、归档 `409` 与防重复提交 `409 AI_JOB_ALREADY_APPLIED`（OpenAPI `0.93.0`）。`P9-T011`～`P9-T016` 六项已 **Done / `self_review_passed`（自审）**；`P9-T016` 真实隔离栈连续两轮 37 checks / 0 unverified / 0 pageerror / axe 0，根级九项门禁全 exit `0`（[证据](../evidence/P9-T016.md)）。

| Issue | 标题 | 当前状态 | 依赖 |
| --- | --- | --- | --- |
| [P9-T011](P9-T011.md) | AI 二期跨实体知识生成契约收口（OpenAPI `0.93.0`，零迁移变更） | Done / `self_review_passed` | [P9-T010](P9-T010.md), [P2-T120](../phase-2/P2-T120.md) |
| [P9-T012](P9-T012.md) | 纯 Go 跨实体生成引擎、OpenAPI 契约裁剪器与受控 KDoc 转换器 | Done / `self_review_passed` | [P9-T011](P9-T011.md) |
| [P9-T013](P9-T013.md) | Core 跨实体生成入队/提交 API 与 Worker `ai.job.v1` 异步消费 | Done / `self_review_passed` | [P9-T012](P9-T012.md) |
| [P9-T014](P9-T014.md) | Admin-Web「文档 → FAQ 草稿」生成向导与批量预览提交 UI | Done / `self_review_passed` | [P9-T013](P9-T013.md) |
| [P9-T015](P9-T015.md) | Admin-Web「OpenAPI → 入门指南」向导与结构化预览新建文档 UI | Done / `self_review_passed` | [P9-T013](P9-T013.md) |
| [P9-T016](P9-T016.md) | AI 二期跨实体知识生成真实隔离栈联合验收（零 Embedding / 零 Vision 闭环） | Done / `self_review_passed` | [P9-T014](P9-T014.md), [P9-T015](P9-T015.md) |

## P9-E06

### P9-T006 遗留缺陷收口（Phase 9 阶段 A 退出后扩展，2026-12-02）

[P9-T006](P9-T006.md) 验收记录的两个遗留缺陷：AI 选区 Enter 内容丢失与 `translate-variant` Snippet 目标语种校验不对称。本批次按 [ADR-018](../../adr/ADR-018-snippet-revisions-references.md) 精确修订语义阻断不可保存草稿，不实现 Locale 回退或自动升级；编辑器只收拢 AI 路径产生的不可见 range，不改变普通 undo/redo 语义。零 OpenAPI / 零迁移变更。

| Issue | 标题 | 当前状态 | 依赖 |
| --- | --- | --- | --- |
| [P9-T017](P9-T017.md) | P9-T006 遗留缺陷收口（AI 选区 Enter 内容丢失 + translate-variant Snippet 目标语种校验） | Done / `self_review_passed` | [P9-T006](P9-T006.md) |

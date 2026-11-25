# Phase 9 — Collaboration & AI

[总入口](../README.md) · [注册表](../registry.json) · [依赖](../DEPENDENCIES.md) · [设计覆盖](../TRACEABILITY.md) · [ADR-059](../../adr/ADR-059-ai-authoring-translation-and-rag-knowledge-assistant.md) · [AI 功能规格](../../design/ai-capabilities-spec.md) · [AI 实施计划](../../plans/ai-capabilities-plan.md)

本阶段包含：

- **延后范围**：`P9-E01` 实时协同（Yjs），继续保持 `Deferred`；
- **已立项 AI 能力（2026-11-25）**：按 **「先交付 AI 写作与整篇变体翻译（`P9-E02` + `P9-E03`），后交付双端语义检索与 RAG 知识问答（`P9-E04`）」** 的两阶段顺序立项 3 个 Epic / 10 个 Issue（`P9-T001`～`P9-T010`）。当前 `P9-T001`～`P9-T005` 已完成（`Done` / `self_review_passed`），`P9-T006`～`P9-T010` 为 `Planned`。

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
| [P9-T006](P9-T006.md) | 作者侧 AI 写作与整篇变体翻译真实栈里程碑验收（零 Embedding 闭环） | Planned  | [P9-T005](P9-T005.md)                        |

## P9-E04 — 双端语义检索、Chunk 向量投影与 RAG 知识问答（后交付，2026-11-25 立项）

| Issue                 | 标题                                                                   | 初始状态 | 依赖                                         |
| --------------------- | ---------------------------------------------------------------------- | -------- | -------------------------------------------- |
| [P9-T007](P9-T007.md) | 双端 Chunk 向量投影契约（Meilisearch v1.55）、迁移 0063 与 Worker 投递 | Planned  | [P9-T002](P9-T002.md), [P9-T006](P9-T006.md) |
| [P9-T008](P9-T008.md) | 双端混合检索、Grounded RAG 问答后端（OpenAPI 0.84.0）与点亮写作知识库  | Planned  | [P9-T003](P9-T003.md), [P9-T007](P9-T007.md) |
| [P9-T009](P9-T009.md) | 双端右侧多轮问答抽屉、`Cmd/Ctrl+K` 融合与同源 `/_gateway/ai/*`         | Planned  | [P9-T008](P9-T008.md)                        |
| [P9-T010](P9-T010.md) | Phase 9 AI 全栈真实环境联合验收与 `0061→0063` 无损升级演练             | Planned  | [P9-T006](P9-T006.md), [P9-T009](P9-T009.md) |

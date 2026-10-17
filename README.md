# DocFabric

DocFabric 是一个面向产品、项目与组织的统一文档知识平台。

目标是以一套 Knowledge Core 维护知识内容，并按不同受众和渠道发布为：

- 产品帮助中心
- FAQ 站点
- Developer Portal / API 文档
- 内部知识库
- 业务系统内嵌的 Context Help

## 核心原则

1. Content 与 Site 解耦。
2. 一个 Project 可以生成多个 Site。
3. 一个 Document 可以被多个 Site 使用。
4. 文档正文采用平台自有的 KDoc AST，而不是把编辑器 JSON 直接作为长期领域格式。
5. Product Version 与 Document Revision 严格区分。
6. Publication 是一次完整 Site Release，发布基于不可变 Snapshot。
7. 读者端 Search 只索引当前 Site 的 Active Publication；管理端按 Space 权限检索全部编校状态（含 WorkingCopy 与审核中内容），两套索引与查询逻辑物理隔离。
8. Search 必须 permission-aware。
9. API 文档以 OpenAPI 结构化模型维护，不退化为普通文章。
10. V1 采用 Modular Monolith，不提前拆微服务。

## V1 技术方向

- Admin Web: React + TypeScript + Vite
- Editor: Tiptap / ProseMirror
- Backend: Go
- Database: PostgreSQL
- Asset Storage: S3 / MinIO
- Search: Meilisearch
- Site Renderer: Astro
- Contract: OpenAPI First + JSON Schema
- Background Job: PostgreSQL Outbox + Worker
- Collaboration: Phase 9 再引入 Yjs

## 项目文档

- [总体开发计划](./PLAN.md)
- [当前状态](./STATUS.md)
- [Phase 0 启动计划](./docs/plans/PHASE-0.md)
- [本地 Issue 总入口](./docs/issues/README.md)
- [任务注册表](./docs/issues/registry.json)
- [依赖与阶段门禁](./docs/issues/DEPENDENCIES.md)
- [设计与业务规则覆盖](./docs/issues/TRACEABILITY.md)
- [模型交接指令](./docs/issues/HANDOFF.md)
- [Agent 执行规则](./AGENTS.md)
- [ADR 索引](./docs/adr/README.md)
- [UI 原型评审准则](./docs/design/PROTOTYPE-REVIEW.md)
- [本轮原型核对索引（52个页面/状态模板）](./docs/design/REVIEW-INDEX.md)
- [原型截图画廊](./docs/design/review-gallery.html)
- [人工核对清单](./docs/design/HUMAN-REVIEW-CHECKLIST.md)

## 当前阶段

当前处于 **设计基线已冻结、计划与本地任务包已准备、可启动 Phase 0**。已有 94 个本地 Issue、32 个 Epic（含 Phase 9 后置 Epic）和 9 个阶段门禁；当前仅 `P0-T001` 为 Ready。功能开发与 Phase 0 尚未开始；正式 Schema、OpenAPI、Migration 与 ADR 仍是 Phase 0 的待交付内容。

可将 [首项交接指令](./docs/issues/HANDOFF.md)交给能访问本仓库的 Gemini 等执行模型。任务状态以注册表为准，后续任务须满足依赖并复核后开放；本轮未调用外部执行模型或创建远端 Issue。

52 个页面/状态模板与 10 项业务规则已获人工确认。实现以 [最终设计决策](./docs/design/decisions.md#2026-10-17-人工评审确认与设计基线冻结approved)、[选定原型索引](./docs/design/REVIEW-INDEX.md)及其附带纠正为依据；早期评审记录中的待确认描述不再作为启动条件。原型批准不代替后续功能、权限、并发、发布原子性与可访问性验收。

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
7. 读者端 Search 只索引已激活 Publication，不索引 Draft；管理端按权限搜索草稿是待人工确认的设计提案。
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
- [ADR 索引](./docs/adr/README.md)
- [UI 原型评审准则](./docs/design/PROTOTYPE-REVIEW.md)
- [本轮原型核对索引（52个页面/状态模板）](./docs/design/REVIEW-INDEX.md)
- [原型截图画廊](./docs/design/review-gallery.html)
- [人工核对清单](./docs/design/HUMAN-REVIEW-CHECKLIST.md)

## 当前阶段

当前处于 **原型评审完成、等待人工核对阶段**。功能开发与Phase 0尚未开始。

领域模型、核心技术架构、KDoc、Revision、Publication、Search、OpenAPI First 等关键方向已基本冻结；UI/UX 通过 Google Stitch 原型继续验证，原型通过评审后再作为前端实现依据。

# DocFabric Master Plan

## 1. 产品目标

DocFabric 是“统一知识核心 + 多站点发布”的文档知识平台。

同一 Project 内维护用户指南、FAQ、API、内部知识、Release Notes 等内容；通过 Site 将内容按受众、版本、语言、权限与主题发布为 Help Center、Developer Portal、Internal Knowledge Base，或通过 Content/Search/Context Help API 被其他系统消费。

## 2. 已冻结的核心领域模型

```text
Organization
  └─ Project
      ├─ Space
      │   ├─ Collection
      │   └─ Document
      │       ├─ DocumentVariant (locale)
      │       ├─ WorkingCopy
      │       └─ Revision (immutable)
      ├─ ProjectVersion
      ├─ API Definition
      ├─ Asset / Snippet / FAQ
      └─ Site
          ├─ Navigation
          ├─ Theme
          └─ Publication
```

核心约束：

- Project 是产品/系统级知识边界。
- Site 与 Content 解耦。
- Navigation 与内容目录分离。
- 一个 Document 必须且只能属于一个 Space。
- 一个 Document 可属于同一 Space 下 `0..N` 个 Collection，最多有一个 Primary Collection。
- Collection membership 引用同一个 Document identity，不创建内容副本。
- Collection 只负责知识组织，不是权限边界，也不是 Site Navigation。
- Document Management 是 Project-wide projection / management view，不是独立于 Space 的文档仓库。
- Document 与 DocumentVariant 分离，为多语言保留正确模型。
- Working Copy 可变，Revision 不可变。
- Product Version 与 Document Revision 严格区分。
- 一个 Document 可被多个 Site 的 Publication 使用，但 Publication 状态属于 Site。

## 3. 平台级合同

V1 必须优先冻结三个稳定合同：

1. `KDoc Schema V1`：文档正文结构协议。
2. `REST OpenAPI V1`：Admin/Web/Integration API 协议。
3. `Publication Schema V1`：Knowledge Core 与 Renderer 间的发布协议。

这些 Contract 不依赖 React、Tiptap、Go 或 Astro 的具体实现。

## 4. KDoc 原则

- KDoc 只描述正文，不承载 title、slug、owner、audience 等业务元数据。
- 块级节点拥有稳定 Block ID。
- 使用语义节点，不存 Theme 级展示样式。
- Asset / Document / Snippet / API 使用 ID 引用，不固化最终 URL。
- 核心 Schema 采用 JSON Schema，并显式携带 schema version。
- KDoc 与 Tiptap 之间通过 Adapter 转换。
- Markdown 是导入/导出格式，不是核心存储格式。
- 不允许任意 HTML 节点；Embed 必须经过白名单模型。

## 5. V1 技术架构

采用 Modular Monolith：

```text
Admin Web ─────┐
Editor ────────┼─> Knowledge Server (Go)
Integrations ──┘       │
                       ├─ PostgreSQL
                       ├─ S3 / MinIO
                       └─ Outbox -> Worker -> Meilisearch / Site Builder

Knowledge Core -> Publication Manifest -> Astro Renderer -> Static/SSR Site
```

原则：

- PostgreSQL 是业务 Source of Truth。
- Meilisearch 是可重建 Projection。
- Site Artifact 是可重建产物。
- Browser 不直接访问 Meilisearch。
- Public Site 默认 SSG；Internal/Partner Site 使用 SSR/Hybrid。
- V1 不引入 Kafka、复杂微服务和 CRDT。

## 6. 开发阶段

### Phase 0 — Architecture Bootstrap

目标：建立项目骨架和稳定 Contract，让后续各 Track 能并行开发。

交付：

- Monorepo 目录
- ADR
- KDoc Schema V1
- Publication Schema V1
- OpenAPI V1 骨架
- PostgreSQL migrations 骨架
- Docker Compose 开发环境
- Contract tests
- CI 基线

详细见 `docs/plans/PHASE-0.md`。

### Phase 1 — Knowledge Core

实现：Organization、Project、Space、Collection、Document、DocumentVariant、WorkingCopy、Revision、Asset、基础权限。

验收结果：无需完整 UI，通过 API 即可创建项目、空间、文档、保存 Draft、生成 Revision、查看历史和管理资源。

### Phase 2 — Editor & Admin Foundation

实现：Tiptap、KDoc Adapter、统一 Project App Shell、Document Management、block-first Document Editor、可选 Space Content Context、Document Properties、Autosave、Optimistic Lock、历史版本入口、Asset Picker。

Document Editor 实现约束：

- 默认布局为 `Project Sidebar | Editor | Properties`。
- Space Content Context 只作为可选、可收起的导航面板，不是 Editor 自己拥有的文档树。
- 同一 Document 多 Collection occurrence 需要区分 Current Document 与 Active Structure Context。
- 顶部 Action Bar 只放文档级动作；格式编辑使用 Block / Bubble / contextual toolbar。
- V1 不实现实时协同和 AI 写作，这两项保持在 Phase 9。

验收结果：非技术人员可通过 Project 文档列表或 Space 内容结构进入同一 Document Editor，完成结构化编辑、自动保存、提交审核和修订查看，不需要接触 Markdown，也不会混淆 Space 组织结构与 Site Navigation。

### Phase 3 — Publishing

实现：Site、Navigation、Theme、Publication、PublicationItem、Manifest、Site Build、Astro Renderer、SSG、Preview、Activate、Rollback。

验收结果：可把 Project 内容发布成真实 Help Center。

### Phase 4 — Search

实现：Outbox Indexer、Meilisearch、Search API、Permission Filter、中文搜索、Highlight、Version/Type/Tag Filter、基础 Search Analytics。

验收结果：发布站点可检索，搜索内容与 Active Publication 一致。

### Phase 5 — FAQ

实现结构化 FAQ、一等 FAQ 管理界面、分类、关联文档、FAQ 发布页、FAQ 搜索。

### Phase 6 — Developer Portal / OpenAPI

实现 OpenAPI 3.x 导入、ApiDefinitionVersion、Normalized API Model、API Reference、代码示例、Developer Theme、API Search、版本更新基础能力。

### Phase 7 — Internal Knowledge & Access

实现 Team、RBAC、Resource Scope、Private Site、permission-aware Search、OIDC/SSO 基础。

### Phase 8 — Governance

实现 Owner、Review Date、Expiration、Broken Link、文档健康度、Needs Review、Knowledge Health Dashboard、使用反馈与基础 Analytics。

### Phase 9 — Collaboration & AI

在核心模型稳定后再实现 Yjs、Semantic/Hybrid Search、RAG、AI Writing、AI FAQ、Knowledge Assistant。

## 7. 并行开发 Track

Contract 冻结后拆为四条线：

- Track A — Backend / Knowledge Core
- Track B — Editor / KDoc-Tiptap Adapter
- Track C — Renderer / Theme / Publication Fixture
- Track D — Admin UI / Prototype-based implementation

四条线只能通过稳定 Contract 协作，禁止直接依赖其他 Track 的内部实现。

## 8. UI/UX 原型策略

Google Stitch 原型用于冻结：

- 视觉语言
- 页面布局
- 信息架构呈现
- 编辑流程
- 发布流程
- Onboarding

已确认的 UI 信息架构：

- Organization 与 Project 是两个明确层级。
- 存在 Organization 级 Project Hub，用于浏览、创建与进入 Project。
- Project Hub V1 已 APPROVED：最近访问、全部项目、Grid/List、状态/团队过滤、统一 Project Card。
- Project Template 只作为创建初始化模板，不形成永久 Project Type。
- Organization UI 中避免引入额外 Workspace 领域层级；聚合内容计数使用“项”。
- 进入 Project 后，文档、FAQ、API、复用内容、素材、Space、Site、Version 等导航全部是 Project-scoped。
- Space 是内容组织边界；Site 是发布渠道；Site != Space。
- 一个 Site 可以消费多个 Space，同一 Space 可以被多个 Site 使用。
- Project Overview 的“发布站点”区域最多展示 3 个重点/固定 Site，并通过“查看全部”进入 Site Management。
- Help Center / Developer Portal / Internal Knowledge 等是 Site Template，不是硬编码 Site Type。

当前关键原型状态 / 顺序：

1. Admin Shell / Project Hub — 已冻结核心层级
2. Site Management — APPROVED
3. Space Detail — APPROVED
4. Document Management — APPROVED
5. Document Editor V2 / Block-first — APPROVED
6. Site Navigation Builder — NEXT
7. 其余发布端与治理页面

具体设计决策见 `docs/design/decisions.md`，评审准则见 `docs/design/PROTOTYPE-REVIEW.md`。

原型不是技术架构，也不是必须复制的生产代码。

原型通过评审后归档至 `docs/design/`，成为前端实现的设计依据。任何 Agent 不得在已有批准原型的页面上自行重新设计主要交互。

## 9. 暂不进入 V1 的内容

- 微服务拆分
- Kafka
- 完整 Git 双向同步
- 自定义 JS Theme Marketplace
- 复杂低代码 Workflow
- CRDT 实时协同
- AI Agent / RAG Chatbot
- 高级 Version Variant 继承模型

除非已有 V1 需求无法满足，否则不得提前引入。

## 10. 项目管理原则

每个 Phase 拆成 Epic / Ticket。Ticket 至少包含：Goal、Scope、Non-goals、Dependencies、Acceptance Criteria、Deliverables。

Agent 每完成一个 Ticket 必须：

1. 更新测试或 Contract Fixture。
2. 更新相关文档/ADR（如发生架构决策）。
3. 更新 `STATUS.md`。
4. 不得顺手扩大 Ticket Scope。

新的会话优先读取：`README.md` → `STATUS.md` → 当前 Phase Plan → ADR → 对应 Ticket。

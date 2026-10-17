# DocFabric Status

Last updated: 2026-10-17

## Current Stage

**Design Baseline Frozen — Ready for Phase 0**

已完成全部 52 个页面/状态模板的原型评审、交互修正与 10 项核心业务规则的人工拍板确认，设计基线正式冻结（[decisions.md](docs/design/decisions.md)）。随时可启动 `docs/plans/PHASE-0.md`。

人工入口：[原型核对索引](docs/design/REVIEW-INDEX.md) · [截图画廊](docs/design/review-gallery.html) · [核对清单](docs/design/HUMAN-REVIEW-CHECKLIST.md)。

## Overall Progress

- [x] 产品定位：统一 Knowledge Core + 多站点发布
- [x] 核心领域模型
- [x] V1 技术方向
- [x] KDoc 核心原则
- [x] Working Copy / Revision 模型
- [x] Publication / Snapshot 模型
- [x] Search Projection 模型
- [x] OpenAPI First 原则
- [x] Master Plan
- [x] Organization / Project / Space / Site 信息架构边界确认
- [x] Project Hub 原型生成与评审（APPROVED）
- [x] Site Management 原型生成与评审（APPROVED）
- [x] Space Detail / Content Structure（APPROVED）
- [x] Space Detail / Permissions（APPROVED）
- [x] Space Detail / Settings（APPROVED）
- [x] Space Detail / Overview（APPROVED）
- [x] Document Management（APPROVED）
- [x] Document Editor V2 / Block-first（APPROVED，含少量实现时微修正）
- [x] Project Overview 最终冻结（APPROVED）
- [x] Knowledge Space Management 最终冻结（APPROVED）
- [x] Site Navigation Builder 既有稿复核（APPROVED）
- [x] V1 52 个页面/状态模板补全与原型评审（APPROVED）
- [x] Stitch Design Baseline 总体冻结（APPROVED，含导航切换收敛与 10 项业务规则拍板）
- [ ] Phase 0 执行
- [ ] Phase 1 Knowledge Core

## Frozen Technical Direction

- Backend: Go Modular Monolith
- Admin: React + TypeScript + Vite
- Editor: Tiptap / ProseMirror
- Database: PostgreSQL
- Asset: S3 / MinIO
- Search: Meilisearch
- Renderer: Astro
- Background jobs: PostgreSQL Outbox + Worker
- Core document format: KDoc
- Contracts: JSON Schema + OpenAPI

## Frozen Product / Information Architecture Direction

- Organization 与 Project 是两个明确作用域。
- Project 是产品/系统级知识边界。
- 文档、FAQ、API 文档、复用内容、素材、Space、Site、Version 等均属于当前 Project。
- Project Workspace 左侧导航全部是 Project-scoped。
- Space 是内容组织边界；Site 是发布渠道；Site != Space。
- 一个 Site 可以消费多个 Space，同一个 Space 可以被多个 Site 使用。
- Help Center / Developer Portal / Internal Knowledge 是 Site Template，而不是硬编码 Site Type。
- Project Template 仅用于初始化，不形成永久 Project Type。
- Project App Shell 在 Project-level 页面中必须复用同一实现；Sidebar 只承担导航与上下文，不放持久业务创建 CTA。
- 一个 Document 必须且只能属于一个 Space。
- 一个 Document 可属于同一 Space 下 `0..N` 个 Collection，最多有一个 Primary Collection。
- Collection 只负责 Space 内知识组织，不是权限边界，也不是 Site Navigation。
- Document Management 是 Project 范围对各 Space Document 的统一管理视图，不是独立内容仓库。
- Document Editor 默认不常驻 Space Tree；Space Content Context 是可选、可收起的导航面板。
- Document Editor 采用 block-first structured editing，不采用 toolbar-first rich text editing。
- Document editorial state 统一为：草稿 / 审核中 / 已批准 / 已归档；Publication 状态属于 Site。

详细记录见：`docs/design/decisions.md`。

## Current Prototype Review

| 范围 | 当前状态 |
|---|---|
| Shell、组织/项目切换、项目入口、空间四页 | APPROVED（项目内仅保留项目切换，组织切换与新建收敛至组织项目中心） |
| 文档、FAQ、复用内容、素材、编校与冲突 | APPROVED（保存冲突采用 Stitch 原图视觉 + 本地修正版安全语义） |
| API 管理、概览、接口、模型、安全、修订、导入 | APPROVED |
| 站点来源、导航、主题、访问、设置、发布/激活/回滚 | APPROVED |
| 帮助中心、开发者门户、内部站点与搜索 | APPROVED |
| 搜索、分析、治理、版本、成员、组织/项目设置 | APPROVED |
| 首次引导、响应式与共享空/错/加载/鉴权状态 | APPROVED |

逐页来源ID、选定截图、附带纠正及本地修正版均见原型核对索引。以下表格保留2026-10-16历史批准记录，不作为本轮下一步顺序。

## Prototype Status — Historical (2026-10-16)

| Screen | Status | Notes |
|---|---|---|
| Project Overview | REVISE | 主体方向已确定，待最终 Shell/文案一致性收敛 |
| Project Hub | APPROVED | Organization Scope 正式入口 |
| Site Management | APPROVED | Site / Content Source / Publication 边界已冻结 |
| Knowledge Space Management | REVISE | 主体方向正确，仍需按最终 Shell/语义做最后收敛 |
| Space Detail / Content Structure | APPROVED | Space / Collection / Document membership 已冻结 |
| Space Detail / Permissions | APPROVED | Project → Space → Document 权限继承边界已冻结 |
| Space Detail / Settings | APPROVED | Space-owned settings 已冻结 |
| Space Detail / Overview | APPROVED | 只聚合已冻结能力，不引入新领域模型 |
| Document Management | APPROVED | Project-wide Document management view 已冻结 |
| Document Editor V2 / Block-first | APPROVED | 默认 Editor + Properties；Space Context 可选；block-first |
| Site Navigation Builder | NEXT | 下一张高风险核心原型 |
| Help Center | Pending | 后续 |
| Developer Portal | Pending | 后续 |

## Document Editor V2 Implementation Corrections

已批准的 Stitch 原型在实现前应用以下微修正，无需再次重做布局：

1. Audience 枚举统一为 `Public / Customer / Partner / Internal / Private`，删除原型中的 `Developer` Audience。
2. 次级 Collection membership 的危险操作应为“移除”，原型误写的“次级归属”按钮不得进入实现。
3. V1 不实现实时协同与 AI 写作；协作头像与 `AI 润色` 只视为未来占位，Phase 9 前默认隐藏或删除。
4. Collection membership 文案不得使用“同步 / 镜像 / 副本”等暗示内容复制的词。
5. GlobalTopBar 继续使用锁定的 Project App Shell；修订历史入口属于 Editor Action Bar，不在 GlobalTopBar 重复出现。

详细基准：`docs/design/screens/document-editor-v2.md`。

## Immediate Next Steps

1. 启动 `docs/plans/PHASE-0.md`，初始化 Monorepo 结构与工具链基线（`P0-E01`）。
2. 编写首批架构决策记录 ADR-001 ~ ADR-008（`P0-E02`）。
3. 落地 KDoc Schema V1、Publication Schema V1、OpenAPI V1 与首批 PostgreSQL Migration（`P0-E03` ~ `P0-E06`）。
4. 完成 Go Server / Worker / Admin Web / Astro Renderer 最小骨架、Docker Compose 与 CI 契约测试（`P0-E07` ~ `P0-E09`）。

## Phase Status

| Phase | Status | Notes |
|---|---|---|
| Phase 0 Architecture Bootstrap | Not Started | 等待关键 UI 原型冻结后启动 |
| Phase 1 Knowledge Core | Not Started | 依赖 Phase 0 Contracts |
| Phase 2 Editor & Admin | Not Started | 依赖 KDoc V1 + UI 原型 |
| Phase 3 Publishing | Not Started | 依赖 Publication Schema |
| Phase 4 Search | Not Started | 依赖 Active Publication |
| Phase 5 FAQ | Not Started | 依赖 Content Core |
| Phase 6 Developer Portal | Not Started | 依赖 OpenAPI Model |
| Phase 7 Internal Knowledge | Not Started | 依赖 RBAC/Search |
| Phase 8 Governance | Not Started | 后置增强 |
| Phase 9 Collaboration & AI | Not Started | 明确延后；V1 UI 不依赖该能力 |

## Risks / Watch Items

- 不要让 Tiptap JSON 直接成为永久领域格式。
- 不要把 Navigation 与 Collection Tree 合并。
- 不要让 Renderer 直接访问业务数据库。
- 读者端搜索不得索引 Draft，只消费当前 Publication。管理端按权限搜索草稿是本轮候选提案，等待人工确认，不扩展读者端索引范围。
- 不要把 Site 与 Space 混为同一概念。
- 不要把 Document Management 误实现为独立于 Space 的文档仓库。
- 不要把 Collection 误实现成传统物理 Folder；多 Collection 是 membership，不是副本。
- 不要让 Document Editor 拥有一套独立内容树；可选树只能是当前 Space 的上下文导航。
- 不要把 Git/PR/CI 变成 DocFabric 的核心业务概念。
- 不要在 UI 原型阶段暴露 AST、S3、Schema 等技术概念给普通作者。
- 不要因为未来 AI/协同需求提前扩大 V1 Scope。

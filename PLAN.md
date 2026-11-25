# DocFabric Master Plan

Last calibrated: 2026-10-17

本轮校准依据为 [最终人工确认与设计基线冻结](docs/design/decisions.md#2026-10-17-人工评审确认与设计基线冻结approved)。52 个页面/状态模板与 10 项业务规则已批准；Phase 0 与功能实现尚未开始。

实现时结合 [选定原型索引及附带纠正](docs/design/REVIEW-INDEX.md)、[状态验收矩阵](docs/design/STATE-ACCEPTANCE-MATRIX.md)和页面基准。历史记录中的 `NEXT`、`PENDING`、待拍板提案以最终确认章节为准；静态原型不构成功能验收。阶段分工是实现安排，不新增产品规则。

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
- FAQ、Snippet、API Definition 与 Asset 是 Project 级资源，不因站点消费而归属某个 Space；FAQ 分类不引入 Primary Collection 或 Collection 权限模型。
- Document / FAQ 编校状态与站点发布状态分离；API 使用独立的 Definition Revision / 导入验证模型，不套用文档审核状态机。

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
- Asset / Document / Snippet / API 使用 ID 引用，不固化最终 URL；`snippetRef` 绑定精确的已批准 Snippet 修订，Publication 固定精确 Asset 版本，替换素材不得追写旧快照。
- AltText 在素材库维护默认值，`image` 引用节点允许按上下文覆写。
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
                       ├─ S3 / RustFS (S3 兼容)
                       └─ Outbox -> Worker -> Meilisearch / Site Builder

Knowledge Core -> Publication Manifest -> Astro Renderer -> Static/SSR Site
```

原则：

- PostgreSQL 是业务 Source of Truth。
- Meilisearch 是可重建 Projection。
- 管理端按用户 Space 权限搜索全部编校状态；读者端仅搜索当前 Site 的 Active Publication，两套索引与查询逻辑物理隔离。
- Site Artifact 是可重建产物。
- Browser 不直接访问 Meilisearch。
- Public Site 默认 SSG；Internal/Partner Site 使用 SSR/Hybrid。
- V1 不引入 Kafka、复杂微服务和 CRDT。

## 6. 开发阶段

阶段编号保留 Phase 0～9。Phase 0 交付工程与契约基线，Phase 1～4 形成首个文档业务闭环，Phase 5～8 按现有路线补齐专题能力，Phase 9 保持后置。阶段顺序不表示前期可以省略基础权限，也不代表完成 Phase 4 就覆盖全部已批准原型。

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

依赖：设计基线已冻结，该前置条件已满足。

验收结果：环境可启动，三个 Contract 有 Schema / OpenAPI、fixture 与验证链路，首批 Migration 可执行，Backend / Worker / Admin / Renderer 有最小入口，CI 可复验。契约须承接下表的冻结规则；本阶段不交付完整业务流程。

详细见 [Phase 0 计划](docs/plans/PHASE-0.md)，保留现有 9 个 Epic / 21 个 Ticket 编号。

### Phase 1 — Knowledge Core

实现：Organization、Project、ProjectVersion、Space、Collection、Document、DocumentVariant、WorkingCopy、Revision、Asset 版本及 Snippet 精确修订引用所需的最小模型/API、基础权限、文档编校流程与归档约束。

依赖：Phase 0 的 Contract、Migration、运行入口与 CI。

验收结果：无需完整 UI，通过 API 即可创建项目、空间、文档，保存 WorkingCopy，提交精确不可变 Revision、批准/退回、查看历史和管理资源；普通保存不生成 Revision，批准不发布。验证单 Space 归属、同 Space 多 Collection membership、素材版本、Snippet 引用、默认产品版本仅影响后续新建，以及 Project / Space 归档后的写入限制。

管理员、编辑者、审核者、查看者四类角色与 Project / Space / Document 的基础授权必须在本阶段建立并在服务端验证；细化动作矩阵在阶段计划中依据已批准原型落实。Team、OIDC/SSO 和私有站点增强留在 Phase 7。

### Phase 2 — Editor & Admin Foundation

实现：Tiptap、KDoc Adapter、Organization Project Hub、统一 Project App Shell、Space 内容结构、Document Management、block-first Document Editor、可选 Space Content Context、Document Properties、Autosave、Optimistic Lock、提交/审阅修订、历史版本入口、Asset 管理/Picker、Snippet 管理与显式引用升级、产品版本及基础设置入口。

依赖：Phase 1 对应业务 API 与权限；Adapter 可先使用 Phase 0 fixture 独立开发。

Document Editor 实现约束：

- 默认布局为 `Project Sidebar | Editor | Properties`。
- Space Content Context 只作为可选、可收起的导航面板，不是 Editor 自己拥有的文档树。
- 同一 Document 多 Collection occurrence 需要区分 Current Document 与 Active Structure Context。
- 顶部 Action Bar 只放文档级动作；格式编辑使用 Block / Bubble / contextual toolbar。
- V1 不实现实时协同和 AI 写作，这两项保持在 Phase 9。
- Project 内只保留 Project Switcher；组织切换与组织新建收敛至组织级 Project Hub。
- 冲突页采用选定 Stitch 原图视觉，并遵循本地修正版安全语义：同文档、同批准基准比较本地缓存与服务器最新 WorkingCopy；保留/复制本地输入，重新加载服务器草稿前二次确认丢弃，不引入 Branch。

验收结果：非技术人员可通过 Project 文档列表或 Space 内容结构进入同一 Document Editor，完成结构化编辑、自动保存、提交审核、批准/退回和修订查看；保存失败或冲突不静默丢失输入。素材 AltText 可覆写；升级 Snippet 引用只修改消费者 WorkingCopy 并重新提审。按状态矩阵验证加载、空、错误、无权限、键盘焦点与响应式行为。

P2-EXIT 后增补：[Project 素材库重构计划](docs/issues/phase-2/asset-library-refactor-plan.md)覆盖服务端浏览查询、按需预览、一级文件夹、附件和版本预览，共五项本地开发任务。

### Phase 3 — Publishing

实现：Site、Content Sources、Navigation、Theme、Publication、PublicationItem、Manifest、Site Build、Astro Renderer、公开站点 SSG、Preview、Activate、Rollback、站点停用和文档闭环的 Onboarding。

依赖：Phase 1 的精确已批准 Revision / Asset / Snippet 版本，Phase 2 的内容管理，Phase 0 Publication Contract。

验收结果：文档可发布为真实 Help Center；来源去重、Locale 缺失告警/隐藏或显式回退、Audience 公开风险确认均可验证。构建默认只生成候选制品，显式激活才切换当前 Publication；仅当触发构建时主动勾选且构建无告警，才可自动激活。构建/激活/回滚限项目管理员或站点负责人；回滚重新激活历史成功制品，不重建、不改草稿。失败、归档、新修订批准或素材替换均不改写已激活快照；Space 归档默认从后续构建解析中排除并提示。项目归档不自动停站，停用需显式操作。访问受限站点的完整运行验收在 Phase 7 完成。

### Phase 4 — Search

实现：Outbox Indexer、Meilisearch、管理端与读者端独立 Search API / 索引、Permission Filter、中文搜索、Highlight、Version/Type/Tag/Locale/编校态等适用过滤、基础 Search Analytics。

依赖：Phase 1 的权限及内容模型、Phase 3 的 Active Publication；管理搜索可先基于 Knowledge Core 开发。

验收结果：管理端按 Space 权限检索含 WorkingCopy 和审核中内容的全部状态；读者结果严格属于当前站点 Active Publication 与读者授权范围。验证无权限标题/计数不泄露、草稿不进入读者索引，以及激活/回滚后查询上下文与 Publication 一致。基础搜索指标遵守已冻结口径；Phase 5 / 6 / 7 接入时补齐 FAQ、API 和受限站点检索验收。

### Phase 5 — FAQ

实现结构化 FAQ、一等 FAQ 管理界面、分类、关联文档、FAQ 发布页、FAQ 搜索。

依赖：Phase 1 内容/修订基础、Phase 2 编辑基础、Phase 3 发布、Phase 4 搜索。

验收结果：Project 级 FAQ 支持普通多分类、未分类及编校流程；不归 Space，不设 Primary 分类。FAQ 精确修订可被 Site 消费，发布与检索遵守 Publication 隔离；已有 Publication 不随 FAQ 草稿/批准变化。

### Phase 6 — Developer Portal / OpenAPI

实现 OpenAPI 3.x 导入、ApiDefinitionVersion、Normalized API Model、API Reference、代码示例、Developer Theme、API Search、版本更新基础能力。

依赖：Phase 3 Publication 的 API 扩展契约、Phase 4 搜索，以及已批准 API 管理与读者原型。

验收结果：导入有效/告警/无效/取消与错误定位可验证；API Definition Revision、API 版本、产品版本、Document Revision、Publication 分离。无效定义不参与发布，导入不更改当前 Publication；API 页面与搜索读取同一固定 Definition Revision，不引入文档式提审状态机或 Try It / 密钥管理。

### Phase 7 — Internal Knowledge & Access

实现 Team、RBAC、Resource Scope、Private Site、permission-aware Search、OIDC/SSO 基础。

依赖：Phase 1 已生效的基础权限、Phase 3 站点运行与 Phase 4 隔离搜索。

验收结果：组织/项目角色与继承授权可解释，移除直接授权不误删继承权限，最后管理员受保护。受限站点验证未登录、过期、授权成功和 403；拒绝页与搜索均不泄露受限内容。Audience 标签不替代真实鉴权，不新增第五类默认角色。

### Phase 8 — Governance

实现 Owner、Review Date、Expiration、Broken Link、文档健康度、Needs Review、Knowledge Health Dashboard、使用反馈与基础 Analytics。

依赖：前述内容、发布、搜索与访问模型；各模块的统计事件按同一口径接入。

验收结果：治理标记不自动更改编校状态或当前 Publication；坏链区分当前内容与历史快照上下文。PV 按页面加载，UV 按匿名会话/用户日去重，无结果率为零结果检索次数/总检索次数，有帮助率为有帮助投票/总投票数。原始明细保留 90 天，日聚合长期保留；样例、聚合与展示计数自洽。

### Phase 9 — Collaboration & AI

在核心模型稳定后再实现 Yjs、Semantic/Hybrid Search、RAG、AI Writing、AI FAQ、Knowledge Assistant。

依赖：核心模型与 V1 业务闭环稳定，并另行制定范围、契约及验收标准。当前无已承诺的实现 Ticket 或交付日期，不作为 Phase 0～8 的启动前提。

### 冻结规则与阶段归属

以下 10 项均已确认，不再作为待拍板事项。Phase 0 只冻结必要数据表达、边界和 fixture，业务执行在对应阶段实现。

| 冻结规则 | Phase 0 承接点 | 业务实现与验收阶段 |
|---|---|---|
| Snippet 精确已批准修订；消费者显式升级并重新提审 | KDoc `snippetRef`、修订模型、Publication fixture | Phase 1 最小模型/API；Phase 2 引用升级；Phase 3 快照 |
| Asset 替换生成新版本；默认 AltText 可在引用处覆写 | KDoc / Publication 版本表达、Migration 基础 | Phase 1 版本；Phase 2 素材与引用 UI；Phase 3 旧快照保持 |
| 四类默认角色；构建/激活/回滚限项目管理员或站点负责人 | ADR 授权边界与 API 错误契约 | Phase 1 基础权限；Phase 3 发布授权；Phase 7 增强 |
| Audience 为标签；公开站点包含非 Public 内容需风险确认 | 元数据与发布契约边界 | Phase 2 元数据；Phase 3 风险提示/确认；Phase 7 实际鉴权 |
| Locale 默认告警并隐藏缺失批准变体；可选显式回退 | Publication 解析结果与 fixture | Phase 3 构建预览、渲染 |
| Build / Activate 分离；可选无告警自动激活 | Publication 生命周期 ADR | Phase 3 构建、激活、历史制品回滚 |
| Project / Space 归档冻结新建/编辑/构建；线上站点保留 | 状态模型与可测试不变量 | Phase 1 写限制；Phase 3 后续解析与显式停用 |
| 默认产品版本仅影响后续新建文档/FAQ/站点的初始值 | ProjectVersion / 默认值边界 | Phase 1 文档；Phase 2 设置；Phase 3 站点；Phase 5 FAQ |
| 管理搜索全状态按权检索；读者搜索只查 Active Publication | ADR-005 两套索引/查询物理隔离 | Phase 4；Phase 5 / 6 / 7 增量验收 |
| PV / UV / 无结果率 / 有帮助率口径；明细 90 天、日聚合长期保留 | ADR/契约记录承接既定口径，不提前实现统计系统 | Phase 4 基础搜索指标；Phase 8 完整分析 |

### 阶段门禁与首个业务闭环

- Phase 0 退出以工程、契约与可复验 CI 为准，不能以静态页面或目录存在代替。
- Phase 1～4 联合验收：创建 Project / Space → 编辑并保存文档 → 提交精确 Revision 并批准 → 构建预览 → 激活站点 → 读者检索；同时验证无权限、保存冲突、构建失败和历史制品回滚。
- Phase 5～8 按阶段补齐 FAQ、Developer Portal、受限访问、治理与分析；批准过原型不代表对应能力已完成。
- 完整 V1 发布还需汇总适用页面/状态的功能、权限、并发、发布原子性、可访问性和响应式证据。具体发布批次、排期及 GitHub Milestone / Issue 映射仍需后续落实，不在本轮校准中假定完成。

## 7. 并行开发 Track

Phase 0 对应正式 Contract 与 fixture 通过验证后，可按依赖拆为四条线；领域/设计方向冻结不等于 Schema 已交付：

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

当前设计基线：

- 全部 52 个页面/状态模板已人工确认（APPROVED），包括 Shell / Hub、内容与编校、API 管理、站点配置与发布、读者端、搜索、治理/分析、设置和共享状态。
- Site Navigation Builder 已批准，不再是下一张待评审原型。
- 最终选定稿及本地语义纠正以 [REVIEW-INDEX](docs/design/REVIEW-INDEX.md) 为入口；不因 Stitch 后续生成结果自动替换基线。
- 保存冲突采用最终确认的原图视觉与本地修正版安全语义；组织切换按最终 Hub / Project 边界实现。

具体设计决策见 `docs/design/decisions.md`，评审准则见 `docs/design/review-archive/PROTOTYPE-REVIEW.md`。

原型不是技术架构，也不是必须复制的生产代码。

已批准原型归档于 `docs/design/`，作为前端实现的设计依据。任何 Agent 不得在已有批准原型的页面上自行重新设计主要交互；实现后的模块微调需保持已冻结业务语义，记录偏离原因。历史待确认记录保留作为评审证据，不重复发起已完成的设计审批。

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

涉及 UI 或业务规则时，Ticket 还需关联最终设计决策、选定原型与适用状态验收项，并标明所属阶段。优先将当前阶段细化为可执行任务，后续阶段按依赖滚动拆分；本地 Ticket 编号不等于已经创建 GitHub Issue。

本地执行任务已整理到 [docs/issues](docs/issues/README.md)：初始任务包为 94 个 Issue / 32 个 Epic，随 post-gate 批次已交付 **164 个 Issue / 48 个 Epic**（全部 Done / self_review_passed，含 Phase 9 Deferred Epic），另有 2026-11-19 新增规划批次 `P3-E05`（6 个 Issue：`P3-T020`～`P3-T025`，`Planned` 待授权开工），当前总计 **170 个 Issue / 49 个 Epic**，由 [注册表](docs/issues/registry.json)统一维护状态/Owner/依赖（实时数字以注册表为准），[依赖索引](docs/issues/DEPENDENCIES.md)与[阶段门禁](docs/issues/GATES.md)决定开放条件。既有的 164 个 Issue 与 9 个 Gate 均已 Done / self_review_passed（V1 发布准备为单独评估，见 STATUS）。

[设计覆盖表](docs/issues/TRACEABILITY.md)关联全部 52 个页面/状态模板与 10 项规则，运行证据已随各 Issue/Gate 交付回填至 [evidence](docs/issues/evidence/README.md) 与覆盖表。[AGENTS.md](AGENTS.md) 适用于不同执行模型（原首项交接指令已归档至 [docs/history/HANDOFF.md](docs/history/HANDOFF.md)）。

Agent 每完成一个 Ticket 必须：

1. 更新测试或 Contract Fixture。
2. 更新相关文档/ADR（如发生架构决策）；批次收口时同步更新关联 Spec 状态行。
3. 更新目标 Issue 的 Execution Record 与 `registry.json` 状态；`STATUS.md` 只更新快照章节。
4. 不得顺手扩大 Ticket Scope。

新的会话按 [AGENTS.md](AGENTS.md) 的分层阅读协议加载资料（入口：AGENTS → [文档地图](docs/README.md) → 注册表条目 → 目标 Issue）。

### 2026-11-16 空间与组织设置补齐

Phase 2 增补 P2-E15（P2-T050～T052），Phase 7 增补 P7-E04（P7-T010～T011）；[统一实施计划](docs/plans/settings-completion-plan.md)。先正式合同/持久化，再真实 UI，最后联合验收。五项均已交付，[P2-T052](docs/issues/evidence/P2-T052.md) 联合验收通过；不改变历史 Gate 或发布判定。

### 2026-11-17 管理端 shadcn/ui 体系改造

Phase 2 退出后增补 P2-E16（P2-T053～T067），[统一 Spec](docs/design/admin-ui-system-spec.md)、[实施计划](docs/plans/admin-ui-system-plan.md)、[ADR-051](docs/adr/ADR-051-admin-ui-system.md)。按最新稳定工具链→Tailwind 4→共享基础/样板→全管理端模块→编辑器/审阅→旧实现清退/联合验收交付。**十五项已全部 Done / self_review_passed（2026-11-18，U01–U12 联合验收收口，[P2-T067 证据](docs/issues/evidence/P2-T067.md)）**；未重开历史 Gate，不替代 V1 发布就绪复判。

### 2026-11-18 实体短 ID 与管理端可读性治理

Phase 2 增补 P2-E17（P2-T068～T073）：共享 `CopyableId` 原语与列表去噪、业务实体/KDoc 派生短 ID、发布快照与构建单调业务序号、Core 读模型关联显示名、短 ID 生成器切换与 Document/Collection 可读 Slug。[Spec](docs/design/id-readability-and-slug-spec.md)、[ADR-052](docs/adr/ADR-052-entity-id-readability-slugs.md)、[实施计划](docs/plans/id-readability-plan.md)。**六项均已 Done / self_review_passed（2026-11-18 本地联合验收，[P2-T073 证据](docs/issues/evidence/P2-T073.md)，OpenAPI 0.69.0 / 迁移 0050）**；不重开历史 Gate。

### 2026-11-19 统一站点渲染运行时与受管访问入口

Phase 3 增补规划 Epic **`P3-E05`（`P3-T020`～`P3-T025`）**：[统一站点运行时 Spec](docs/design/site-runtime-and-entrypoints-spec.md)、[ADR-053](docs/adr/ADR-053-unified-site-runtime-and-entrypoints.md)、[实施计划](docs/plans/site-runtime-delivery-plan.md)。引入组织级渲染运行时注册表（`SiteRuntime`）、无状态多站点 `site-renderer`（按 `buildId` 不可变缓存 + 受限实时鉴权）、扶正 `SiteEntrypoint` 与站点 `slug`、全链路同源网关（同时消除公开 HTML 内部 `siteId` 泄露）、受限站本地账号登录及后台「访问真实站点」直达闭环。**当前为进行中：`P3-T020`（合同/Core/迁移）、`P3-T021`（多站点 Renderer）、`P3-T022`（同源网关/受限登录）、`P3-T023`（管理端站点渲染器）Done / self_review_passed；`P3-T024`（站点域名入口与直达）与 `P3-T025`（全栈联合验收/文档收口）Planned，待逐项授权。** 不修改既有代码与契约，不重开历史 Gate。

### 2026-11-25 Phase 9 AI 能力立项规划（写作/变体翻译与知识问答体系）

Phase 9 增补立项规划 Epic **`P9-E02`～`P9-E04`（`P9-T001`～`P9-T010`）**：[ADR-059](docs/adr/ADR-059-ai-authoring-translation-and-rag-knowledge-assistant.md)、[AI 功能规格](docs/design/ai-capabilities-spec.md)、[实施计划](docs/plans/ai-capabilities-plan.md)。保留 `P9-E01` 实时协同（Yjs）为 `Deferred`；AI 能力严格按 **「先底座与 AI 写作/整篇 `DocumentVariant` 结构化翻译（`P9-E02` + `P9-E03`，含 `P9-T006` 零 Embedding 作者侧真实栈里程碑），后复用 Meilisearch v1.55 双隔离 Chunk 向量投影与双端 Grounded RAG 知识问答（`P9-E04`，含 `P9-T010` 全栈联合验收）」** 两阶段推进，并预留通用 `ai_jobs` 与 `vision_config` 供二期跨实体知识生成复用。当前仅立项规划（`P9-T001` 为 `Ready`，其余 `Planned`，待逐项授权），不修改业务代码与契约，不重开 Phase 0～8 历史 Gate。

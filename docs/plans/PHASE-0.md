# Phase 0 — Architecture Bootstrap

Last calibrated: 2026-10-17

> 历史注记（2026-11-19）：Phase 0 已全部完成——21/21 Issue 与 P0-EXIT 均 Done / self_review_passed 并合并 main。本文件为启动期计划的历史记录，正文保留当时口径；实时状态以 [registry](../issues/registry.json) 为准。

Status: **Not Started — Design Prerequisite Satisfied**（下行为登记时状态，见上方历史注记）

## Goal

建立 DocFabric 的工程骨架和稳定 Contract，使 Backend、Editor、Renderer、Admin UI 四条开发线可以并行推进，而不互相依赖内部实现。

## Entry Criteria & Design Baseline

- 52 个页面/状态模板与 10 项业务规则已人工确认，原型冻结前置条件已满足，不再等待设计审批。
- 依据 [最终人工确认](../design/decisions.md#2026-10-17-人工评审确认与设计基线冻结approved)、[选定原型及附带纠正](../design/REVIEW-INDEX.md)、[总体计划规则归属表](../../PLAN.md#冻结规则与阶段归属)执行；历史候选/待拍板描述不覆盖最终决定。
- 设计与架构方向已冻结，正式 ADR、Schema、OpenAPI、Migration 与运行实现仍待交付；本计划的 9 个 Epic / 21 个 Ticket 均未完成，编号保持不变。

21 项详细执行任务包见 [Phase 0 Issues](../issues/phase-0/README.md)，状态/Owner/依赖以 [registry.json](../issues/registry.json) 为准。当前仅 P0-T001 Ready，其余任务须在前置交付和规格复核后逐项开放。本文件维护阶段目标/基线清单，Issue 补充范围、非目标、实际交付与验证要求；契约变更时同步维护，不以任一过期副本绕过验收。

## Non-goals

Phase 0 不实现完整业务功能，不追求可用产品界面，不实现实时协同、AI、复杂权限、完整站点发布或 OpenAPI Portal。

已批准的角色、发布授权、归档、版本引用与搜索隔离必须进入契约/ADR 和必要 fixture；本阶段记录其可验证边界，不实现完整授权、审批、构建/激活或分析系统。

## Exit Criteria

Phase 0 完成时必须满足：

- 仓库可一键启动基础开发环境。
- KDoc V1 有正式 JSON Schema、fixture 和 validation test。
- Publication V1 有正式 JSON Schema、fixture 和 validation test。
- OpenAPI V1 至少覆盖 Project / Space / Document / Draft / Revision 的契约骨架。
- PostgreSQL migration 能建立第一批核心表。
- Backend / Admin / Renderer 均有最小可运行入口。
- CI 能执行 lint/test/schema validation/build。
- ADR 已记录当前架构决策。
- Schema / fixture 与最终业务规则一致：Snippet 精确已批准修订、Publication 固定 Asset 版本、AltText 覆写、Locale 缺失/回退，以及 WorkingCopy / Revision / Publication 分离。
- ADR 明确四类角色与发布授权边界、归档与默认产品版本语义、管理/读者搜索物理隔离；统计口径引用最终规则，不自行改写。

退出证据包含启动步骤、Schema/fixture 验证结果、Migration smoke test、最小运行入口和 CI 结果。静态原型、目录存在或单独 codegen 成功不能代替整体验收；业务授权与发布原子性在后续阶段实测。

---

## Epic P0-E01 — Repository Bootstrap

### P0-T001 初始化 Monorepo 结构

**Goal**

建立规划中的仓库目录，不填充超出 Phase 0 的业务实现。

**Deliverables**

```text
backend/
apps/admin-web/
apps/site-renderer/
packages/kdoc-schema/
packages/kdoc-tiptap/
packages/kdoc-renderer/
packages/kdoc-markdown/
packages/publication-schema/
packages/site-sdk/
packages/theme-default/
api/
docs/
deploy/
```

**Acceptance Criteria**

- Go workspace 可解析。
- pnpm workspace 可解析。
- 根 README 指向计划与状态。
- 不创建无实际用途的 placeholder package。

### P0-T002 开发工具链基线

确定并配置 Go、Node/pnpm、TypeScript、lint、format、test 命令。

**Acceptance Criteria**

根级脚本能统一执行：

```text
lint
test
build
validate-contracts
```

---

## Epic P0-E02 — Architecture Decisions

### P0-T003 建立 ADR

首批 ADR：

- ADR-001 KDoc as stable document contract
- ADR-002 Modular Monolith
- ADR-003 Publication Snapshot / Manifest
- ADR-004 Working Copy and Immutable Revision
- ADR-005 Search as Rebuildable Projection
- ADR-006 Optimistic Editing
- ADR-007 Renderer Isolation
- ADR-008 OpenAPI First

**Acceptance Criteria**

每份 ADR 包含 Context、Decision、Consequences、Alternatives。

ADR 必须对照最终设计规则，至少覆盖：

- ADR-001 / 003：Snippet 精确修订、Asset 版本与 AltText、Locale 解析及不可变发布依赖；FAQ / API 为 Project 级独立来源，不伪装成 Space 文档。
- ADR-003：构建与激活分离、可选无告警自动激活、历史成功制品回滚、归档不改写当前 Publication，以及 Audience 标签与鉴权分离。
- ADR-004：WorkingCopy 保存不生成 Revision；提审固定精确 Revision，批准只赋予后续发布解析资格；默认产品版本变更不改既有对象。
- ADR-005：管理/读者索引及查询物理隔离、各自数据范围与权限过滤；搜索统计引用已批准口径，完整 Analytics 留在 Phase 8。
- ADR-006：同文档/同批准基准的本地缓存与服务器 WorkingCopy 冲突，不新增 Branch，不静默覆盖或丢弃输入。
- ADR-002 / 008：四类角色、Project / Space / Document 基础授权及站点发布动作边界，归档写入限制；详细业务权限实现在 Phase 1 / 3，增强在 Phase 7。

---

## Epic P0-E03 — KDoc Contract

### P0-T004 定义 KDoc V1 JSON Schema

第一批节点：

```text
document
heading
paragraph
blockquote
codeBlock
divider
bulletList
orderedList
listItem
taskList
taskItem
image
attachment
table
tableRow
tableCell
tableHeader
callout
steps
step
tabs
tab
details
snippetRef
documentRef
apiRef
embed
text
hardBreak
mention
```

Marks：bold、italic、underline、strike、code、highlight、link。

**Acceptance Criteria**

- 根对象包含 `schema=kdoc`、`version=1`、`type=document`。
- 块级节点具有稳定 ID。
- image 使用 assetId，不直接保存存储 URL。
- image 支持引用处 AltText 覆写，与素材默认 AltText 分离；Asset 版本的引用/解析表达在 ADR-001 / 003 中明确，保证 Publication 可固定具体版本。
- documentRef/snippetRef/apiRef 使用 ID 引用；snippetRef 必须携带精确已批准 Snippet 修订，不能以浮动 latest 自动升级消费者。
- 不允许任意 HTML 节点。

### P0-T005 KDoc Fixture 与 Validator

至少建立：

- minimal-document.json
- help-guide.json
- rich-document.json
- invalid-document.json

TS 与 Go 均能对同一 fixture 得到一致验证结果。

有效/无效 fixture 还应覆盖稳定 Block ID、Snippet 精确修订与 AltText 覆写等结构边界。是否已批准、引用是否有权访问等跨实体规则由后续业务校验负责，不能把 Schema 通过当作业务有效。

### P0-T006 KDoc Migration Framework

建立 `current version` 与 `migrate(vN -> current)` 的基本接口，Phase 0 不需要实际 v2 migration。

---

## Epic P0-E04 — Publication Contract

### P0-T007 定义 Publication Schema V1

Manifest 至少包含：

- schema/version
- site
- theme
- locales
- product version context
- navigation
- documents
- FAQs 占位协议
- APIs 占位协议
- assets

**Acceptance Criteria**

- Manifest 固定精确 Document Revision、Snippet 修订和 Asset 版本；API 占位表达保留独立 Definition Revision，不能只引用浮动 latest。
- Locale 输出明确目标语言、实际语言及显式回退标记；默认缺失目标语言已批准变体时告警并隐藏，启用回退时不得伪装已翻译。
- FAQ / API 占位为 Project 级独立来源；Space 来源只解析其 Document，不把 FAQ / API 计入 Space 文档池。
- 构建候选、当前激活指针和历史制品的边界写入 ADR；Manifest 表达固定快照，不混入可变 WorkingCopy 或用构建成功代表已激活。
- Audience 是分类，实际站点访问策略独立表达；公开包含非 Public 分类的风险确认在 Phase 3 实现。

Renderer 禁止直接依赖业务数据库结构。

### P0-T008 Publication Fixture

建立一个 AirPLM 示例 publication fixture，可供 Renderer 独立开发与测试。

Fixture 至少包含：

- Getting Started
- 用户指南
- 创建用户文章
- Callout / Steps / Image / Related Document
- 基础 Theme Token
- Navigation Tree
- Snippet 精确修订、Asset 固定版本与引用 AltText 覆写
- Locale 正常/缺失隐藏/显式回退的 fixture 与预期解析结果

fixture 验证的是契约表达与 Renderer 输入，不能代替 Phase 3 的真实解析、激活或回滚验收。

---

## Epic P0-E05 — REST/OpenAPI Contract

### P0-T009 创建 `api/openapi.yaml`

Phase 0 首批 API：

```text
GET/POST   /api/v1/projects
GET/PATCH  /api/v1/projects/{projectId}
GET/POST   /api/v1/projects/{projectId}/spaces
GET        /api/v1/projects/{projectId}/documents
GET/POST   /api/v1/spaces/{spaceId}/documents
GET        /api/v1/documents/{documentId}
GET        /api/v1/documents/{documentId}/draft
PUT        /api/v1/documents/{documentId}/draft
POST       /api/v1/documents/{documentId}/revisions
GET        /api/v1/documents/{documentId}/revisions
```

**Acceptance Criteria**

- 文档列表可按 Project 聚合，创建时必须指定唯一 Space；Collection membership 仅指向同 Space 的同一 Document identity，Primary 可空且最多一个。
- WorkingCopy 与不可变 Revision 的请求/响应分离，Locale / 精确审核目标可表达；`/draft` 是 WorkingCopy 的 API 路径，不表示新的领域实体。
- 保存接口不产生 Revision；创建/提交 Revision 不表示批准或发布。具体编校动作与权限在 Phase 1 细化实现，不在 Phase 0 假装已可用。
- 定义初始授权上下文及无权限/归档写入拒绝的错误语义；完整搜索、站点构建与 FAQ/API 业务接口在对应阶段扩展。

### P0-T010 统一错误与并发协议

冻结：

- `application/problem+json`
- ETag / If-Match
- 409 DOCUMENT_CONFLICT
- Cursor pagination
- Idempotency-Key 约定

**Acceptance Criteria**

- 冲突响应足以定位同文档/Locale 的服务器最新 WorkingCopy 与批准基准，配合客户端保留输入；不得用新 Branch 或自动创建 Revision 解决保存冲突。
- 服务端禁止静默覆盖并发版本；重新加载前的丢弃确认与差异视觉在 Phase 2 实现，Phase 0 仅验证协议与 fixture。

### P0-T011 Client/Server Codegen Spike

验证 OpenAPI 能生成 Go server interface 和 TypeScript client。

目标是验证链路，不追求一次生成所有生产代码。

---

## Epic P0-E06 — Database Foundation

### P0-T012 第一批 PostgreSQL Migration

第一批核心表：

```text
organizations
users
projects
project_versions
spaces
collections
collection_documents
documents
document_variants
document_working_copies
document_revisions
assets
asset_versions
snippets
snippet_revisions
outbox_events
```

其中 Asset 版本与 Snippet 修订是承接已批准依赖规则所需的最小存储基础，不包含完整素材/复用 UI 或发布系统。角色、有效权限、编校状态、Project / Space 归档及默认产品版本关联由本 Ticket 结合 ADR 明确字段/关系，必要迁移纳入交付；不在此冻结尚未论证的完整表设计。

### P0-T013 数据约束

至少验证：

- organization/project 归属
- Document 唯一 Space 归属；Collection membership 不跨 Space，Primary membership 最多一个且可空
- document + locale 唯一 variant
- revision_no 单调唯一
- Revision 不通过普通 UPDATE 修改正文
- Working Copy 带 version 字段支持 optimistic locking
- Asset 替换保留历史版本；Snippet 修订可精确引用且不能通过普通 UPDATE 改写历史正文

使用数据库约束或最小数据访问层测试验证相应不变量，并明确跨实体业务校验归属。归档禁止写入、审核授权、默认值仅用于后续新建及发布解析在 Phase 1 / 3 的真实业务路径中另行验收，不以建表完成代替。

---

## Epic P0-E07 — Runtime Foundation

### P0-T014 Go Server Skeleton

提供：

- config loading
- logging
- health endpoint
- database connection
- graceful shutdown
- module skeleton

### P0-T015 Worker Skeleton

支持从 PostgreSQL Outbox 使用 `FOR UPDATE SKIP LOCKED` 拉取任务，并具备 retry/attempt/last_error 基础模型。

### P0-T016 Admin Web Skeleton

React + TypeScript + Vite 最小入口。

UI 只建立最小 Shell，不实现全部正式页面；布局以选定原型及附带纠正为准。Organization Project Hub 与 Project App Shell 分离，Project 内只有 Project Switcher，组织切换/新建入口在 Hub；不加入 AI 或实时协作占位动作。

### P0-T017 Astro Renderer Skeleton

可以读取 Publication Fixture 并渲染至少一个静态页面。

通过 fixture 展示固定版本依赖和 Locale 输出，不连接业务数据库，也不宣称已实现构建/激活。

---

## Epic P0-E08 — Local Infrastructure

### P0-T018 Docker Compose

开发环境至少包含：

- PostgreSQL
- RustFS（S3 兼容；2026-10-19 人工决定替代 MinIO）
- Meilisearch

Redis/Kafka 不进入 Phase 0。

### P0-T019 Local Developer Workflow

提供 `.env.example` 和启动说明。

目标：新开发者克隆仓库后，不阅读聊天记录即可启动基础环境。

---

## Epic P0-E09 — CI & Contract Tests

### P0-T020 CI Baseline

CI 至少执行：

- Go test
- TS test
- lint
- build
- JSON Schema validation
- OpenAPI validation
- migration smoke test

### P0-T021 Contract Compatibility Tests

验证：

- KDoc fixture 可被 TS 和 Go 同时读取。
- Publication fixture 可被 Renderer 使用。
- OpenAPI generated TS client 与服务端 contract 一致。
- 固定版本/修订、Locale 输出和 WorkingCopy 冲突协议的跨端 fixture 结果一致；管理/读者搜索隔离与授权边界已有 ADR 承接，不把文档声明当作运行时验证通过。

---

## Recommended Execution Order

1. `P0-T001 → T002 → T003`：仓库、工具链与正式 ADR 基线。
2. `T004 → T005 → T006`：KDoc Schema、fixture/validator 与迁移接口。
3. `T007 → T008`：Publication Schema 与 fixture，依赖 T004 的 KDoc/引用表达；不得在引用语义未对齐时独立宣告冻结。
4. `T009 → T010 → T011`：OpenAPI、错误/并发协议与 codegen，依赖 T003 / T004 的模型；T011 必须基于包含 T010 的契约验证。
5. `T012 → T013`：Migration 与数据约束，与 T009 / T010 对齐身份、修订、版本和并发字段；跨契约冲突解决后共同复验。
6. 基线稳定后按依赖推进运行入口与基础设施：T014 依赖 T011 / T013，T015 依赖 T013 的 Outbox 模型，T016 依赖 T002 与设计基线，T017 依赖 T008，T018 依赖 T002 与数据/存储配置约定。满足依赖的 Ticket 可独立推进。
7. `T019 → T020 → T021`：在 T014～T018 交付后验证本地完整启动、CI 与跨端兼容。CI 配置可提前准备，最终通过以全部基线集成为准。

每个 Ticket 的状态/交付证据在实际执行时记录；本轮仅校准上述依赖，不代表任何 Ticket 已执行。

## Handoff Rule

每个 Ticket 独立 Agent/Session 都应先读取：

1. `README.md`
2. `STATUS.md`
3. 本文件
4. `docs/adr/README.md`
5. Ticket 涉及的具体 ADR / Contract

完成 Ticket 后必须更新 `STATUS.md`，并记录实际偏离计划的原因。

同时更新目标 Issue 的 Execution Record 与注册表状态，先 Review 再 Done；退出 Phase 0 时复核 [P0-EXIT](../issues/GATES.md#p0-exit)。模型无关的执行规则见 [AGENTS.md](../../AGENTS.md)，首项交接文本已归档至 [docs/history/HANDOFF.md](../history/HANDOFF.md)。

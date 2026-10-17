# Phase 0 — Architecture Bootstrap

## Goal

建立 DocFabric 的工程骨架和稳定 Contract，使 Backend、Editor、Renderer、Admin UI 四条开发线可以并行推进，而不互相依赖内部实现。

## Non-goals

Phase 0 不实现完整业务功能，不追求可用产品界面，不实现实时协同、AI、复杂权限、完整站点发布或 OpenAPI Portal。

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
- documentRef/snippetRef/apiRef 使用 ID 引用。
- 不允许任意 HTML 节点。

### P0-T005 KDoc Fixture 与 Validator

至少建立：

- minimal-document.json
- help-guide.json
- rich-document.json
- invalid-document.json

TS 与 Go 均能对同一 fixture 得到一致验证结果。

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

---

## Epic P0-E05 — REST/OpenAPI Contract

### P0-T009 创建 `api/openapi.yaml`

Phase 0 首批 API：

```text
GET/POST   /api/v1/projects
GET/PATCH  /api/v1/projects/{projectId}
GET/POST   /api/v1/projects/{projectId}/spaces
GET/POST   /api/v1/spaces/{spaceId}/documents
GET        /api/v1/documents/{documentId}
GET        /api/v1/documents/{documentId}/draft
PUT        /api/v1/documents/{documentId}/draft
POST       /api/v1/documents/{documentId}/revisions
GET        /api/v1/documents/{documentId}/revisions
```

### P0-T010 统一错误与并发协议

冻结：

- `application/problem+json`
- ETag / If-Match
- 409 DOCUMENT_CONFLICT
- Cursor pagination
- Idempotency-Key 约定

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
outbox_events
```

### P0-T013 数据约束

至少验证：

- organization/project 归属
- document + locale 唯一 variant
- revision_no 单调唯一
- Revision 不通过普通 UPDATE 修改正文
- Working Copy 带 version 字段支持 optimistic locking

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

UI 只建立 Shell 能力，不自行设计正式页面；正式布局以已批准 Stitch 原型为准。

### P0-T017 Astro Renderer Skeleton

可以读取 Publication Fixture 并渲染至少一个静态页面。

---

## Epic P0-E08 — Local Infrastructure

### P0-T018 Docker Compose

开发环境至少包含：

- PostgreSQL
- MinIO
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

---

## Recommended Execution Order

```text
P0-T001 -> P0-T002 -> P0-T003
                    |
                    +-> P0-T004 -> T005 -> T006
                    +-> P0-T007 -> T008
                    +-> P0-T009 -> T010 -> T011
                    +-> P0-T012 -> T013

Contracts 基本稳定后：

T014 / T015 / T016 / T017 / T018 并行
                    |
                    -> T019 -> T020 -> T021
```

## Handoff Rule

每个 Ticket 独立 Agent/Session 都应先读取：

1. `README.md`
2. `STATUS.md`
3. 本文件
4. `docs/adr/README.md`
5. Ticket 涉及的具体 ADR / Contract

完成 Ticket 后必须更新 `STATUS.md`，并记录实际偏离计划的原因。

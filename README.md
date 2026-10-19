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
- Asset Storage: S3 / RustFS (S3-compatible; local dev uses RustFS since 2026-10-19)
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

当前已完成 Phase 0 的 workspace/工具链/ADR（P0-T001～003）、[KDoc V1 Schema 与 TS/Go validator](./packages/kdoc-schema/README.md)（P0-T004/005，含诊断兼容修正）、[current-version migration](./packages/kdoc-schema/MIGRATION.md)（P0-T006）、[Publication V1 正式合同](./packages/publication-schema/README.md)（P0-T007）及 [AirPLM 完整 fixture](./packages/publication-schema/fixtures/airplm/README.md)（P0-T008）。P0-T009/010 已交付 [OpenAPI 3.1 及统一 HTTP 协议](./api/README.md)；[P0-T011](./docs/issues/phase-0/P0-T011.md) 已交付 [Go server interface / TS client codegen spike](./tools/codegen/README.md)、全部 15 操作与可复现生成/真实编译/fixture-only HTTP 适配；P0-T012/013 已交付[首批 PostgreSQL Migration 与存储层数据约束](./backend/migrations/README.md)（不可变历史、修订单调分配、状态精确目标，真实库空库/升级双路径验收）；[P0-T014](./docs/issues/phase-0/P0-T014.md) 已交付 [Go Server 骨架](./backend/README.md)（config/logging/health/数据库连接/优雅退出，与生成 strict interface 对齐，业务空缺如实 501）；[P0-T015](./docs/issues/phase-0/P0-T015.md) 已交付 [Outbox Worker 骨架](./backend/README.md)（`FOR UPDATE SKIP LOCKED` 领取、attempts/last_error 记录、指数退避重试与上限死信、并发领取边界真实库验证，at-least-once）；执行/自审状态见 [STATUS](./STATUS.md)与 [registry.json](./docs/issues/registry.json)；[P0-T018](./docs/issues/phase-0/P0-T018.md) 已交付 [本地开发基础设施 Docker Compose](./deploy/README.md)（PostgreSQL 17.2 / RustFS 1.0.3（S3 兼容，2026-10-19 人工决定替代 MinIO）/ Meilisearch v1.55.0，digest 固定、健康检查与数据卷约定）。已有 94 个本地 Issue、32 个 Epic（含 Phase 9 后置 Epic）和 9 个阶段门禁；业务服务与 CI 仍待后续任务，P0-EXIT 未放行。

[交接指令](./docs/issues/HANDOFF.md)保留首项任务的开工背景；实时任务状态以注册表为准，后续任务须满足依赖并复核后开放。本轮仅执行 P0-T015，交付 Outbox Worker 最小入口与真实启停/重试/并发验收（[backend](./backend/README.md)、`pnpm worker:smoke`），不自动启动后续任务；未调用外部执行模型或创建远端 Issue。

52 个页面/状态模板与 10 项业务规则已获人工确认。实现以 [最终设计决策](./docs/design/decisions.md#2026-10-17-人工评审确认与设计基线冻结approved)、[选定原型索引](./docs/design/REVIEW-INDEX.md)及其附带纠正为依据；早期评审记录中的待确认描述不再作为启动条件。原型批准不代替后续功能、权限、并发、发布原子性与可访问性验收。

## Workspace

从仓库根目录检查当前 workspace：

```sh
go work edit -json
go list -m
pnpm -r list --depth -1
```

`go.work` 当前仅引用 [backend](./backend/README.md) 的真实 `go.mod`；Go 源码包括 KDoc validator/migration、跨端 CLI、T011 生成的 Core 绑定与 fixture-only probe、P0-T014 的 Core Server 骨架（`cmd/server` + `internal/server`/`internal/core`，业务操作仍为 501 缺口）以及 P0-T015 的 Outbox Worker 骨架（`cmd/worker` + `internal/worker`，仅 probe handler，业务 producer 归后续 Phase）。生成器在独立 `tools/codegen` Go module 中固定，不加入运行 workspace。根级私有 `package.json` 是 pnpm 管理入口，`pnpm-workspace.yaml` 发现 `apps/*` 与 `packages/*`；[core-client](./packages/core-client/README.md) 是首个实际 TS 子包，其余应用仍未实现。

| 目录                                                                          | 用途与当前交付                                                                                                                                                                                                                                   |
| ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `backend/`                                                                    | Go module；`cmd/server` 为 Core Server 骨架入口（config/logging/health/DB/graceful shutdown），`cmd/worker` 为 Outbox Worker 骨架入口（SKIP LOCKED 领取/重试/死信），`internal/kdoc` 为 KDoc 共享 validator，`cmd/kdocvalidate` 输出跨端比对结果 |
| `apps/admin-web/`、`apps/site-renderer/`                                      | 管理端与 Astro 站点应用的目录说明                                                                                                                                                                                                                |
| `packages/kdoc-schema/`                                                       | 正式 KDoc V1 JSON Schema、结构说明、最小正反样例与共享 fixture 矩阵；由根脚本与 TS/Go validator 验证                                                                                                                                             |
| `packages/publication-schema/`                                                | Publication V1 正式 Schema、最小正反例、AirPLM 三种 Locale 完整 fixture 与匹配资源/预期输出                                                                                                                                                      |
| `packages/kdoc-tiptap/`、`packages/kdoc-renderer/`、`packages/kdoc-markdown/` | KDoc 适配与渲染的目录说明                                                                                                                                                                                                                        |
| `packages/site-sdk/`、`packages/theme-default/`                               | 站点 SDK 与默认主题的目录说明                                                                                                                                                                                                                    |
| `api/`                                                                        | 正式 OpenAPI 3.1、请求响应 fixture、授权/状态与 T010 统一 HTTP 协议；T011 生成绑定见 tools/codegen，无业务服务                                                                                                                                   |
| `deploy/`                                                                     | 本地开发基础设施 Docker Compose（PostgreSQL/RustFS/Meilisearch）、环境变量样例与启停说明；生产部署归后续阶段                                                                                                                                      |
| `docs/`                                                                       | 保留既有设计、计划与本地 Issue；记录执行证据                                                                                                                                                                                                     |

## 开发工具链

Go **1.25.5**（`.go-version`）、Node **24.12.0**（`.node-version`）、pnpm **10.27.0**（`package.json#packageManager`）、TypeScript **5.9.3**（根开发依赖）。安装方法、版本来源、未来 CI 复用要求及新模块接入规则见 [工具链说明](./docs/development/toolchain.md)。在安装所选 Go/Node/pnpm 后执行：

```sh
pnpm install --frozen-lockfile
pnpm toolchain:check
pnpm lint
pnpm test
pnpm build
pnpm validate-contracts
```

`pnpm format` 负责格式化。lint 保留 checkJs/noEmit、Go 格式/vet 与逐包检查；test 包含合同、双端共享矩阵和 T011 实际 TS client → Go strict HTTP fixture 验证。validate-contracts 检查正式 Schema、资源、OpenAPI/协议并重新生成比较字节；build 真实执行 TS 子包编译与 `go build ./...`。`pnpm codegen` 更新生成物，`pnpm codegen:check` 只比较。`pnpm server:smoke`（Docker）对迁移后的隔离 PostgreSQL 实测 Server 骨架启动/health/终止；`pnpm worker:smoke`（Docker）对同一隔离模式实测 Worker 骨架领取/重试/死信/并发领取边界与启停（真实库 Go worker 测试由 `DOCFABRIC_WORKER_DB_TEST=1` 门控在该脚本内执行）；`pnpm db:smoke`/`db:constraints` 验证迁移与数据约束。合同、transport probe、server 与 worker 骨架不证明业务授权、事务并发、持久化幂等或发布；新增内容缺少检查配置仍失败。Go 运行时固定 1.25.5，语言最低要求为 1.25.0。

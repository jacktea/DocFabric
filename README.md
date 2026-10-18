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

当前已完成 Phase 0 的本地 workspace 初始化（P0-T001）、开发工具链基线（P0-T002）、[ADR-001～008](./docs/adr/README.md)（P0-T003）、[KDoc V1 正式 Schema 与结构说明](./packages/kdoc-schema/README.md)（P0-T004）及 [KDoc 共享 fixture 矩阵与 TS/Go validator](./packages/kdoc-schema/fixtures/cases.json)（P0-T005，含诊断兼容修正）。P0-T006 已交付 [current-version 迁移接口与约定](./packages/kdoc-schema/MIGRATION.md)：合法 V1 无损复制，不支持版本明确失败，两端结果和输入保护由根命令真实验证。本轮仅执行 [P0-T007](./docs/issues/phase-0/P0-T007.md)，交付 [Publication V1 正式 Schema、固定快照说明与最小正反例](./packages/publication-schema/README.md)，并接入根真实验证；执行/自审状态见 [STATUS](./STATUS.md)与 [registry.json](./docs/issues/registry.json)。已有 94 个本地 Issue、32 个 Epic（含 Phase 9 后置 Epic）和 9 个阶段门禁；完整 Publication fixture、OpenAPI、数据库 Migration 与业务服务仍待后续任务，P0-EXIT 未放行。

[交接指令](./docs/issues/HANDOFF.md)保留首项任务的开工背景；实时任务状态以注册表为准，后续任务须满足依赖并复核后开放。本轮仅执行 P0-T007，不自动启动后续任务；未调用外部执行模型或创建远端 Issue。

52 个页面/状态模板与 10 项业务规则已获人工确认。实现以 [最终设计决策](./docs/design/decisions.md#2026-10-17-人工评审确认与设计基线冻结approved)、[选定原型索引](./docs/design/REVIEW-INDEX.md)及其附带纠正为依据；早期评审记录中的待确认描述不再作为启动条件。原型批准不代替后续功能、权限、并发、发布原子性与可访问性验收。

## Workspace

从仓库根目录检查当前 workspace：

```sh
go work edit -json
go list -m
pnpm -r list --depth -1
```

`go.work` 当前仅引用 [backend](./backend/README.md) 的真实 `go.mod`；Go 源码目前只有 KDoc 共享 validator（`internal/kdoc`）与其跨端比对工具（`cmd/kdocvalidate`），尚无服务。根级私有 `package.json` 是 pnpm 的仓库管理入口，`pnpm-workspace.yaml` 定义 `apps/*` 与 `packages/*` 的发现范围。KDoc 目录为正式纯 JSON 合同，其余前端/共享库目录当前只有用途说明；均无子包元数据或可构建子包，不会被报告为已实现的 workspace package。

| 目录                                                                          | 用途与当前交付                                                                                                   |
| ----------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `backend/`                                                                    | Go module；`internal/kdoc` 为 KDoc 共享 validator，`cmd/kdocvalidate` 输出跨端比对结果；Server / Worker 后续交付 |
| `apps/admin-web/`、`apps/site-renderer/`                                      | 管理端与 Astro 站点应用的目录说明                                                                                |
| `packages/kdoc-schema/`                                                       | 正式 KDoc V1 JSON Schema、结构说明、最小正反样例与共享 fixture 矩阵；由根脚本与 TS/Go validator 验证             |
| `packages/publication-schema/`                                                | Publication V1 正式 Schema、固定依赖与 Locale/访问边界说明、最小正反例                                                                  |
| `packages/kdoc-tiptap/`、`packages/kdoc-renderer/`、`packages/kdoc-markdown/` | KDoc 适配与渲染的目录说明                                                                                        |
| `packages/site-sdk/`、`packages/theme-default/`                               | 站点 SDK 与默认主题的目录说明                                                                                    |
| `api/`、`deploy/`                                                             | OpenAPI 与部署/本地基础设施的目录说明                                                                            |
| `docs/`                                                                       | 保留既有设计、计划与本地 Issue；记录执行证据                                                                     |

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

`pnpm format` 负责格式化。当前 lint 检查根元数据、工具脚本、KDoc 合同目录、backend Go 源码（gofmt + go vet）与 Go workspace/module 解析；test 运行工具链回归、KDoc 结构/边界测试、共享 fixture 矩阵与 TS/Go 一致性断言（`go test ./...`）；validate-contracts 用 Ajv strict 编译正式 Schema、核验最小正反样例并逐条断言共享 fixture 矩阵。build 现在真实执行 `go build ./...`（backend 可编译），仍无前端/服务应用可构建，未验证业务构建。合同通过不证明引用已批准、授权、发布或跨端业务一致性。新增内容缺少检查配置会失败；Go `go 1.25.0` 为语言/最低要求，运行时固定版本与之分开。

# 仓库结构与技术栈（面向开发者）

本文从根 README 迁出，记录仓库的模块布局、技术选型与架构原则。产品概览与自托管快速开始见根 [README](../../README.md)；本地开发环境搭建见[本地开发工作流](./getting-started.md)。

## 技术方向

- Admin Web: React + TypeScript + Vite
- Editor: Tiptap / ProseMirror
- Backend: Go
- Database: PostgreSQL
- Asset Storage: S3 / RustFS (S3-compatible; local dev uses RustFS)
- Search: Meilisearch
- Site Renderer: Astro 7
- Contract: OpenAPI First + JSON Schema
- Background Job: PostgreSQL Outbox + Worker
- Collaboration: Yjs 实时协同为规划项（`P9-E01`，维持 `Deferred`），V1 未实现

工具链固定版本（Go / Node / pnpm / TypeScript）与安装方法见[工具链说明](./toolchain.md)。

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

## Workspace

从仓库根目录检查当前 workspace：

```sh
go work edit -json
go list -m
pnpm -r list --depth -1
```

`go.work` 当前仅引用 [backend](../../backend/README.md) 的真实 `go.mod`；Go 源码包括 KDoc validator/migration、跨端 CLI、生成的 Core 绑定与 probe、实现正式 OpenAPI 契约的 Core Server，以及 Outbox Worker（事务内业务 producer、配对审计与业务事件消费）。生成器在独立 `tools/codegen` Go module 中固定，不加入运行 workspace。根级私有 `package.json` 是 pnpm 管理入口，`pnpm-workspace.yaml` 发现 `apps/*` 与 `packages/*`；[core-client](../../packages/core-client/README.md) 提供生成的 TS 合同；Admin 模块默认读取真实 Core，并保留明确的 fixture 演示入口；Renderer 默认以无状态多站点服务端运行（ADR-053）：一个进程按请求 `(Host, path)` 解析全部站点，不需要逐站 `DOCFABRIC_SITE_ID`，离线 fixture 与单站静态导出仍是显式开关。

| 目录                                                                          | 用途                                                                                                                                                                                                                                     |
| ----------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `backend/`                                                                    | Go module；`cmd/server` 为 Core Server 入口（config/logging/health/DB/graceful shutdown），`cmd/worker` 为 Outbox Worker 入口（SKIP LOCKED 领取/重试/死信），`internal/kdoc` 为 KDoc 共享 validator，`cmd/kdocvalidate` 输出跨端比对结果 |
| `apps/admin-web/`、`apps/site-renderer/`                                      | 管理端与 Astro 站点应用的目录说明                                                                                                                                                                                                        |
| `packages/kdoc-schema/`                                                       | 正式 KDoc V1 JSON Schema、结构说明、最小正反样例与共享 fixture 矩阵；由根脚本与 TS/Go validator 验证                                                                                                                                     |
| `packages/publication-schema/`                                                | Publication V1 正式 Schema、最小正反例、AirPLM 三种 Locale 完整 fixture 与匹配资源/预期输出                                                                                                                                              |
| `packages/kdoc-tiptap/`、`packages/kdoc-renderer/`、`packages/kdoc-markdown/` | KDoc 适配与渲染的目录说明                                                                                                                                                                                                                |
| `packages/site-sdk/`、`packages/theme-default/`                               | 站点 SDK 与默认主题的目录说明                                                                                                                                                                                                            |
| `api/`                                                                        | 正式 OpenAPI 3.1、请求响应 fixture、统一 HTTP 协议与授权/状态约定；生成绑定见 `tools/codegen`                                                                                                                                            |
| `deploy/`                                                                     | 本地开发基础设施 Docker Compose（PostgreSQL/RustFS/Meilisearch）；生产与扩展编排（`compose.prod.yaml` / `compose.scale.yaml`、PgBouncer）、无源码一键安装脚本 `install.sh`、备份脚本与手册、observability 告警/Grafana 模板；见 [deploy/README.md](../../deploy/README.md) |
| `docs/`                                                                       | 架构决策（ADR）、冻结设计基线、开发者文档、演进路线图与历史归档（见[文档地图](../README.md)）                                                                                                                                      |

## 应用入口边界

应用面恰好四个入口：

- **Core Server** 实现正式 OpenAPI 契约的业务操作与事务变更 producer（契约版本与操作数以 [api/openapi.yaml](../../api/openapi.yaml) 为准，含匿名公开 Reader 读取操作），并可将 admin-web 生产产物经 `go:embed` 在 `/admin/` 同源托管（ADR-054）。
- **Outbox Worker** 选择性消费发布构建、搜索投影等业务事件，业务事件真实失败/重试/死信。
- **Admin Web** 默认读取真实 Core，离线演示为显式开启。
- **Site Renderer** 默认是单个无状态多站点服务端：只需 `DOCFABRIC_CORE_URL` 与 `DOCFABRIC_RENDERER_SECRET`，按请求解析站点与主入口，服务全部公开与受限站点，并在后台激活/回滚/停用后自动切换（无需逐站 `SITE_ID`、无需重启或重建）。离线 AirPLM 演示用 `DOCFABRIC_RENDERER_MODE=fixture`，单站纯静态 CDN/OSS 导出用 `DOCFABRIC_RENDERER_MODE=export` + `DOCFABRIC_SITE_ID`（见 [ADR-053](../adr/ADR-053-unified-site-runtime-and-entrypoints.md) 与 `scripts/site-reader-core.mjs`）。

架构决策与演进历史见 [ADR 索引](../adr/README.md)；演进路线图见 [ROADMAP](../plans/ROADMAP.md)；任务追踪见 GitHub Issues（约定见 [issue-tracker.md](../agents/issue-tracker.md)）。

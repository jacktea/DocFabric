2026-11-17：原开发分支已按用户授权快进合入并推送 `main@3b1b1b9`。新活动分支 `codex/admin-ui-shadcn` 已准备[管理端统一 UI Spec](docs/design/admin-ui-system-spec.md)和[15 项实施任务](docs/issues/admin-ui-system-plan.md)，均 Planned / 未认领；本轮未启动页面改造或部署。此前“未推送/未合并”描述保留作历史记录。

2026-10-29：P3-T009 新增精确发布历史与复用制品回滚（OpenAPI 0.21.0 / 85 操作 / 54 路径；25 迁移 / 69 表；30 事件来源 / 39 写操作），**Done / self_review_passed（自审，非独立审查）**。见 [ADR-027](docs/adr/ADR-027-publication-history-rollback.md)。未推送、合并或部署，P3-EXIT 未放行。

# DocFabric

2026-10-29：P3-T008 精确成功候选激活及事前勾选的无告警自动激活**Done / self_review_passed（自审，非独立审查）**。OpenAPI 0.20.0 / 82操作 / 52路径，24迁移 / 66表。授权比较/确认、事务指针与精确build、并发/幂等/失败保护、完整主题V2及管理端已验证；当前Publication不再恒null。实现 `6e31602` / 自审修正 `4d983b9` 均仅本地；未推送或部署。详见 [P3-T008证据](docs/issues/evidence/P3-T008.md)。回滚历史/公开Reader等仍按后续Issue逐项授权，下方为历史交付记录。

2026-10-27：P3-T007 交付有身份限制的草稿预览、过期检测和受控精确快照构建入口（OpenAPI 0.18.0 / 76 操作，22 迁移 / 60 表）。预览独立页呈现固定正文/导航/语言/依赖与解析告警；配置、内容和权限变化会使预览过期，服务端拒绝过期上下文排队。激活、回滚和公开 Reader 仍属后续 Issue。见 [P3-T007 证据](docs/issues/evidence/P3-T007.md)。

2026-10-27：P3-T006 交付精确 Publication 的 Outbox 构建与候选制品（OpenAPI 0.17.0 / 72 操作，21 迁移 / 58 表）。Worker 首次选择性消费构建事件；管理端支持排队、状态、失败重试和制品下载。构建成功仍待激活，预览/激活/回滚属后续 Issue。执行与验证见 [P3-T006 证据](docs/issues/evidence/P3-T006.md)；下方为历史交付记录。

Phase 3 使用共享分支 `codex/phase-3-publishing`。2026-10-23 按用户授权，Phase 2 已快进合并并推送 `main` 至 `f38fa437e92bf12bde30180accd355ad0681c6c8`；本次仅执行 P3-T001。P3-T001 交付 Site 正式契约（OpenAPI 0.12.0 / 56 操作，16 迁移 / 47 表）；P3-T002 将其扩展为 OpenAPI 0.13.0 / 59 操作，数据库 17 份迁移 / 48 表，管理页内容来源与解析预览接入真实 Core。构建/激活等后续任务未启动。具体状态和验证以 [P3-T001](docs/issues/phase-3/P3-T001.md) 与注册表为准。

2026-10-20 当前 P2-T005 Block-first Editor 实现进入 **Done / self_review_passed（单独自审，非独立审查）**，见 [证据](docs/issues/evidence/P2-T005.md)。根六项、29 项前端测试、真实 Core/PostgreSQL 与 Chrome 闭环及 16 个新截图通过；实现候选 `ceea4c8` 与自审修复 `8445b3b` 均仅本地提交；Phase 2 已完成 5/15，下一候选仅准备 [P2-T006 新会话提示词](docs/issues/handoffs/P2-T006-next-session.md)，未执行。下方 Phase 2 早期进展保留历史记录。

2026-10-20 已按用户授权将 Phase 1 分支推送并快进合并远端 `main@9b509bf`，创建并推送 Phase 2 共用分支 `codex/phase-2-editor-admin`（起点同 main）。所有 Phase 2 任务沿用该分支。P2-T001 已交付 [KDoc / Tiptap Adapter](packages/kdoc-tiptap/README.md)，当前 **Done / self_review_passed（单独自审，非独立审查）**：根六项、61 项专项测试及构建产物 ESM 复验通过，见 [证据](docs/issues/evidence/P2-T001.md)。Phase 2 当前 1/15 Done；下一候选仅准备 [P2-T002 新会话提示词](docs/issues/handoffs/P2-T002-next-session.md)，未执行。P2-T001 实现提交仅本地；下方 Phase 1 记录保留历史状态。

P1-EXIT 门禁复核 **Done / self_review_passed**（对 `P1-T001`～`P1-T012` 为跨模型独立复核，对本 Gate 材料自身为单独同模型自审，非独立审查）：实测根六项、`pnpm core:integration`（12 套真实 PostgreSQL/HTTP/RustFS 套件、49 操作、1260 条响应、477 条 Core 事件与配对审计）及四项 smoke 全部 exit 0；见 [P1-EXIT 证据](docs/issues/evidence/P1-EXIT.md) 与 [复核记录](docs/issues/evidence/P1-EXIT-review.md)。Phase 1（Knowledge Core）正式退出，下一候选仅准备 [P2-T001 交接](docs/issues/handoffs/P2-T001-next-session.md)，不自动启动 Phase 2。

P1-T012 联合验收 **Done / 自审通过（非独立审查）**：
十二套真实 PostgreSQL/HTTP/RustFS 场景覆盖 49 个操作，1260 条响应及 477 条事件/配对审计；
修正四类列表受数据库区域排序影响的问题。见 [联合证据](docs/issues/evidence/P1-T012.md)。
正式合同和十五迁移保持不变；P1-EXIT 仍需单独判定，无完整 UI/发布/搜索完成声明。

P1-T011 接入核心业务变更 Outbox 与同事务不可变审计，正式内部契约为
[Core Events V1](api/events/README.md)，forward 0015（15 迁移 / 43 表）。
HTTP OpenAPI 保持 0.11.0。Worker 仍只注册 probe；业务通知真实进入重试/死信，
后续消费者、索引与发布尚未交付。验收见 [T011 证据](docs/issues/evidence/P1-T011.md)。

P1-T008 当前交付（Done / 自审通过，非独立审查）：正式 OpenAPI 0.11.0（28 路径 / 49 操作）新增
Snippet identity/独立草稿/精确修订/批准/归档及权限过滤的消费者引用查询；消费者
创建/保存/修订/提审/批准校验同 Project、同 Locale、精确已批准 snippetRef。
升级只改 WorkingCopy 并重新提审；新批准不传播至旧消费者。forward 0014 保留旧迁移。
范围和验证见 [T008 证据](docs/issues/evidence/P1-T008.md)，无完整 UI 或发布实现。

P1-T007 当前交付：正式 OpenAPI 0.10.0（21 路径 / 39 操作）已有真实 PostgreSQL
实现，新增 Project 级 Asset 库：创建/列表/读取/默认 AltText、替换追加不可变版本、
精确 (assetId, version) 字节读取，字节存于 S3 兼容对象存储（本地 RustFS），
存储故障 503 不留伪成功元数据。见 [ADR-017](docs/adr/ADR-017-asset-versions.md)
和 [任务证据](docs/issues/evidence/P1-T007.md)。Core server 自本项起必须配置对象存储。

P1-T006 交付：正式 OpenAPI 0.9.0（17 路径 / 31 操作）已有真实 PostgreSQL
实现，包含精确不可变 Revision 与提交/批准/退回/Locale 归档；批准不发布。
见 [ADR-016](docs/adr/ADR-016-exact-revision-review.md) 和 [任务证据](docs/issues/evidence/P1-T006.md)。
以下旧阶段交付说明保留历史语境，原 Revision 501 边界已由本项取代。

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

2026-11-09：Phase 6（Developer Portal / OpenAPI）已完成，P6-T001～P6-T007 与 P6-EXIT 均 Done / self_review_passed（自审，非独立审查），并已进入 `main@5511229`。Phase 7（Internal Knowledge & Access）在本地 `codex/phase-7-internal-knowledge-access` 上进行：P7-T001～P7-T009 已 Done / self_review_passed（自审）；P7-EXIT 经 P7-T007 方案 A（Publication V1 restricted 允许无 policy，policy 仅可选 metadata）关闭两项缺口后 r2 复判 **Done / self_review_passed**（自审，非独立审查）；P7-E03 控制台身份扩展（P7-T008/P7-T009）把管理端从手工“连接 Core API”改为邮箱+密码/组织 SSO 登录 + Organization-scoped session，并补齐成员账号生命周期与组织范围 API 令牌，契约 0.47.0 / 150 操作。Phase 8 已启动：P8-T001 负责人、复审日期与过期规则、P8-T002 坏链与依赖健康检测、P8-T003 项目治理 Dashboard/过滤清单/详情与发起复核入口、P8-T004 访问/反馈事件与保留期（PV/UV、有帮助投票、90 天明细与长期日聚合）均已 Done / self_review_passed（自审，非独立审查），P8-T005 访问分析读取与看板也已 Done / self_review_passed（自审），OpenAPI 0.57.0 / 171 操作 / 44 迁移 / 120 表。Phase 7 与 Phase 8 交付未 push/merge/deploy。实时任务状态以 [STATUS](./STATUS.md) 与 [registry.json](./docs/issues/registry.json) 为准。

以下为历史阶段记录，保留当时的交付描述：

P1-T005 已实现 Locale WorkingCopy 读取与完整替换保存，强 ETag/If-Match、精确批准基准、
412/409 完整冲突上下文和事务回滚，保存不生成 Revision。仅两个 `/revisions` 操作仍为 501；
范围与验证见 [P1-T005 证据](docs/issues/evidence/P1-T005.md)。无恢复 UI、审核或发布。

P1-T004 已实现 Document 创建及 Project/Space 管理列表，正式合同 **0.8.0**
（16 路径 / 29 操作）；Owner、Locale、Audience、适用版本和同 Space membership
在真实事务中校验，列表权限过滤并使用固定快照 cursor。交付状态与实际验证见 [P1-T004 证据](docs/issues/evidence/P1-T004.md)；
Phase 1 改动仅本地，不表示审核或发布完成。下方保留各项历史交付说明。

Phase 1 已开始：P1-T001 交付初始身份与四个真实 Project API；P1-T010 增加真实权限查询/直接授权修改、继承/Document 例外和最后管理员保护（[ADR-010](docs/adr/ADR-010-effective-permissions.md)）；P1-T002 交付 Space 生命周期与双归档（[ADR-011](docs/adr/ADR-011-space-lifecycle.md)）；P1-T003 交付 Collection 结构操作与 Document membership 读改（[ADR-012](docs/adr/ADR-012-collection-structure-membership.md)），运行说明见 [backend README](backend/README.md)。采用方案 1，Phase 0 已合并并推送到 main；Phase 1 共用 `codex/phase-1-knowledge-core`，阶段任务按各 Issue 授权逐项进行。历史 Phase 0 交付记录如下。

当前已完成 Phase 0 的 workspace/工具链/ADR（P0-T001～003）、[KDoc V1 Schema 与 TS/Go validator](./packages/kdoc-schema/README.md)（P0-T004/005，含诊断兼容修正）、[current-version migration](./packages/kdoc-schema/MIGRATION.md)（P0-T006）、[Publication V1 正式合同](./packages/publication-schema/README.md)（P0-T007）及 [AirPLM 完整 fixture](./packages/publication-schema/fixtures/airplm/README.md)（P0-T008）。P0-T009/010 已交付 [OpenAPI 3.1 及统一 HTTP 协议](./api/README.md)；[P0-T011](./docs/issues/phase-0/P0-T011.md) 已交付 [Go server interface / TS client codegen spike](./tools/codegen/README.md)、全部 15 操作与可复现生成/真实编译/fixture-only HTTP 适配；P0-T012/013 已交付[首批 PostgreSQL Migration 与存储层数据约束](./backend/migrations/README.md)（不可变历史、修订单调分配、状态精确目标，真实库空库/升级双路径验收）；[P0-T014](./docs/issues/phase-0/P0-T014.md) 已交付 [Go Server 骨架](./backend/README.md)（config/logging/health/数据库连接/优雅退出，与生成 strict interface 对齐，业务空缺如实 501）；[P0-T015](./docs/issues/phase-0/P0-T015.md) 已交付 [Outbox Worker 骨架](./backend/README.md)（`FOR UPDATE SKIP LOCKED` 领取、attempts/last_error 记录、指数退避重试与上限死信、并发领取边界真实库验证，at-least-once）；执行/自审状态见 [STATUS](./STATUS.md)与 [registry.json](./docs/issues/registry.json)；[P0-T018](./docs/issues/phase-0/P0-T018.md) 已交付 [本地开发基础设施 Docker Compose](./deploy/README.md)（PostgreSQL 17.2 / RustFS 1.0.3（S3 兼容，2026-10-19 人工决定替代 MinIO）/ Meilisearch v1.55.0，digest 固定、健康检查与数据卷约定）；[P0-T019](./docs/issues/phase-0/P0-T019.md) 已交付 [本地开发工作流](#本地开发工作流)与根级 [`.env.example`](./.env.example)（应用进程环境样例），新开发者克隆仓库后无需聊天上下文即可从环境准备走到全部入口启动与健康检查。已有 116 个本地 Issue、33 个 Epic（含 Phase 9 后置 Epic）和 9 个阶段门禁；[CI 基线](./docs/issues/phase-0/P0-T020.md)已交付（[精确候选远端 CI 已通过](https://github.com/jacktea/DocFabric/actions/runs/39217290737)，见[工具链说明](./docs/development/toolchain.md#ci-基线p0-t020)）；P0-EXIT 经单独自审已 Done，见[补证据](./docs/issues/evidence/P0-EXIT-CI.md)，业务服务仍待后续任务。

[交接指令](./docs/issues/HANDOFF.md)保留首项任务的开工背景；实时任务状态以注册表为准，后续任务须满足依赖并复核后开放。此前 P0-T015 轮交付 Outbox Worker 最小入口与真实启停/重试/并发验收（[backend](./backend/README.md)、`pnpm worker:smoke`），不自动启动后续任务；未调用外部执行模型或创建远端 Issue。

52 个页面/状态模板与 10 项业务规则已获人工确认。实现以 [最终设计决策](./docs/design/decisions.md#2026-10-17-人工评审确认与设计基线冻结approved)、[选定原型索引](./docs/design/REVIEW-INDEX.md)及其附带纠正为依据；早期评审记录中的待确认描述不再作为启动条件。原型批准不代替后续功能、权限、并发、发布原子性与可访问性验收。

## Workspace

从仓库根目录检查当前 workspace：

```sh
go work edit -json
go list -m
pnpm -r list --depth -1
```

`go.work` 当前仅引用 [backend](./backend/README.md) 的真实 `go.mod`；Go 源码包括 KDoc validator/migration、跨端 CLI、P0-T011 生成的 Core 绑定与 fixture-only probe、已有 59 个正式操作实现的 Core Server，以及 P0-T015 Outbox Worker。P1-T011 已增加事务内业务 producer 与配对审计；Worker 仍仅 probe handler，业务消费者归后续 Phase。生成器在独立 `tools/codegen` Go module 中固定，不加入运行 workspace。根级私有 `package.json` 是 pnpm 管理入口，`pnpm-workspace.yaml` 发现 `apps/*` 与 `packages/*`；[core-client](./packages/core-client/README.md) 提供生成的 TS 合同；Admin 已交付模块默认读取真实 Core，并保留明确的 fixture 演示入口；Renderer 当前仍消费离线 Publication fixture。

| 目录                                                                          | 用途与当前交付                                                                                                                                                                                                                                   |
| ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `backend/`                                                                    | Go module；`cmd/server` 为 Core Server 骨架入口（config/logging/health/DB/graceful shutdown），`cmd/worker` 为 Outbox Worker 骨架入口（SKIP LOCKED 领取/重试/死信），`internal/kdoc` 为 KDoc 共享 validator，`cmd/kdocvalidate` 输出跨端比对结果 |
| `apps/admin-web/`、`apps/site-renderer/`                                      | 管理端与 Astro 站点应用的目录说明                                                                                                                                                                                                                |
| `packages/kdoc-schema/`                                                       | 正式 KDoc V1 JSON Schema、结构说明、最小正反样例与共享 fixture 矩阵；由根脚本与 TS/Go validator 验证                                                                                                                                             |
| `packages/publication-schema/`                                                | Publication V1 正式 Schema、最小正反例、AirPLM 三种 Locale 完整 fixture 与匹配资源/预期输出                                                                                                                                                      |
| `packages/kdoc-tiptap/`、`packages/kdoc-renderer/`、`packages/kdoc-markdown/` | KDoc 适配与渲染的目录说明                                                                                                                                                                                                                        |
| `packages/site-sdk/`、`packages/theme-default/`                               | 站点 SDK 与默认主题的目录说明                                                                                                                                                                                                                    |
| `api/`                                                                        | 正式 OpenAPI 3.1、请求响应 fixture、授权/状态与 T010 统一 HTTP 协议；T011 生成绑定见 tools/codegen，无业务服务                                                                                                                                   |
| `deploy/`                                                                     | 本地开发基础设施 Docker Compose（PostgreSQL/RustFS/Meilisearch）、环境变量样例与启停说明；生产部署归后续阶段                                                                                                                                     |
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

## 本地开发工作流

由 [P0-T019](./docs/issues/phase-0/P0-T019.md) 整合交付。目标是新开发者克隆仓库后，只依赖仓库内文档即可完成从环境准备到全部入口启动、健康检查与退出；无需阅读任何聊天记录。除注明 cwd 外，全部命令在仓库根目录执行。

当前四个入口的边界：Core Server 已实现正式 OpenAPI 0.22.0 的 87 个操作及事务变更 producer（含两个匿名公开 Reader 读取操作）；Outbox Worker 选择性消费发布构建事件，业务事件真实失败/重试/死信；Admin Web 已交付模块默认读取真实 Core（离线演示显式开启），Site Renderer 默认渲染离线 AirPLM fixture，设置 `DOCFABRIC_SITE_ID` + `DOCFABRIC_CORE_URL` 时经公开读取接口对当前激活发布做静态导出（见 [ADR-028](./docs/adr/ADR-028-public-reader-serving.md) 与 `scripts/site-reader-core.mjs`）。本工作流验证入口启动、健康与退出，业务验证另见各 Issue 的真实集成证据。

### 1. 前置工具

| 工具                | 固定版本 | 版本来源                            |
| ------------------- | -------- | ----------------------------------- |
| Go                  | 1.25.5   | 根 `.go-version`                    |
| Node                | 24.12.0  | 根 `.node-version`                  |
| pnpm                | 10.27.0  | 根 `package.json#packageManager`    |
| Docker + Compose v2 | 任意近期 | `docker compose version` 可执行即可 |

安装方法见[工具链说明](./docs/development/toolchain.md)。Docker 仅第 3 步与 smoke 需要；不使用 Docker 时对应步骤如实标记为未验证。

### 2. 安装依赖并核对工具链

```sh
pnpm install --frozen-lockfile
pnpm toolchain:check
```

### 3. 启动本地基础设施（PostgreSQL / RustFS / Meilisearch）

```sh
docker compose -f deploy/compose.yaml up -d --wait
docker compose -f deploy/compose.yaml ps   # 三个服务均应 healthy
```

- 端口默认仅绑定 `127.0.0.1`：PostgreSQL 5432、RustFS（S3 API）9000、Meilisearch 7700。
- 宿主端口被占用时：`cp deploy/.env.example deploy/.env`，覆盖对应 `*_HOST_PORT` 后重新 `up`；细节、停止与数据卷约定见 [deploy/README.md](./deploy/README.md)。

### 4. 初始化数据库 Schema（版本化迁移）

```sh
DOCFABRIC_DB_CONTAINER=docfabric-dev-postgres-1 PGDATABASE=docfabric pnpm db:migrate
```

在 Compose 容器内以 `postgres` 超级用户建立 `0001`–`0004` 迁移；重复执行为无操作（no-op），可安全重跑。

### 5. 配置应用进程环境变量

```sh
cp .env.example .env        # 然后按需调整；.env 已被 gitignore，不得提交
set -a && . ./.env && set +a
```

- 根 [.env.example](./.env.example) 是 **Go 应用进程**（server/worker）的输入样例；基础设施容器自身的变量在 [deploy/.env.example](./deploy/.env.example)。两处必须一致，尤其 `PGPORT` 必须等于 `deploy/.env` 的 `POSTGRES_HOST_PORT`（默认 5432），`AWS_ACCESS_KEY_ID`/`AWS_SECRET_ACCESS_KEY` 必须等于 `RUSTFS_ACCESS_KEY`/`RUSTFS_SECRET_KEY`，`AWS_ENDPOINT_URL_S3` 端口等于 `RUSTFS_HOST_PORT`（默认 9000）。
- Go 进程**不会**解析 `.env` 文件，必须先 source（或逐变量传入）；server 必填 `PGHOST`/`PGUSER`/`PGDATABASE` 与 `AWS_ENDPOINT_URL_S3`/`AWS_ACCESS_KEY_ID`/`AWS_SECRET_ACCESS_KEY`/`DOCFABRIC_S3_BUCKET`（P1-T007 起，Asset 桶启动时按需创建），worker 只需数据库变量；缺失/空白即 exit 1 并点名变量。

### 6. 启动应用入口（每个入口一个终端）

Go 进程先编译为二进制再运行（`bin/` 已被 gitignore；`go run` 不转发 SIGTERM，脚本化启停验证请使用二进制，见故障定位）：

```sh
cd backend
go build -o bin/docfabric-server ./cmd/server
go build -o bin/docfabric-worker ./cmd/worker
cd ..
```

| 入口          | cwd        | 命令                                | 地址/端口               | 预期                                                                                                |
| ------------- | ---------- | ----------------------------------- | ----------------------- | --------------------------------------------------------------------------------------------------- |
| Core Server   | `backend/` | `./bin/docfabric-server`            | `127.0.0.1:8080`        | `/healthz` 200（存活）；`/readyz` 实测数据库 ping；`/api/v1` Project/权限已实现；其余业务授权后 501 |
| Outbox Worker | `backend/` | `./bin/docfabric-worker`            | 无 HTTP 端口            | JSON 日志显示数据库连接与领取循环启动；当前仅 `outbox.probe` 类型                                   |
| Admin Web     | 仓库根     | `pnpm --dir apps/admin-web dev`     | `http://127.0.0.1:5173` | Vite dev server；离线 fixture，不连接数据库                                                         |
| Site Renderer | 仓库根     | `pnpm --dir apps/site-renderer dev` | `http://localhost:4321` | Astro dev server；默认渲染 AirPLM 离线 fixture；`DOCFABRIC_SITE_ID`+`DOCFABRIC_CORE_URL` 下构建期消费真实激活发布                                        |

健康与页面检查：

```sh
curl -fsS http://127.0.0.1:8080/healthz
curl -fsS http://127.0.0.1:8080/readyz      # {"status":"ready","database":"up"} 即数据库连通
curl -fsS http://127.0.0.1:5173 >/dev/null && echo admin-web ok
curl -fsS http://localhost:4321 >/dev/null && echo site-renderer ok
```

注意：Astro dev 默认只绑定 IPv6 回环（`[::1]:4321`），用 `localhost` 访问；`http://127.0.0.1:4321` 会连接失败，需要时可用 `pnpm --dir apps/site-renderer dev --host 127.0.0.1` 指定（不要加 `--`，pnpm 会吞掉该参数）。

浏览器可打开两个前端 URL 查看骨架页面；Admin Web 的组织/项目壳与 Renderer 的三栏读者布局均来自离线 fixture（`apps/admin-web/src/fixtures/`、`packages/publication-schema/fixtures/airplm/`），不是真实业务数据。首次 Go 编译与 `astro dev` 首次内容同步需要等待数秒属正常。

### 7. smoke 验证（可选；需 Docker，使用一次性容器，与第 3 步的栈互不影响）

```sh
pnpm db:smoke          # 迁移在真实隔离 PostgreSQL 17.2 空库执行
pnpm db:constraints    # 数据约束正反例（空库 + 升级库双路径）
pnpm server:smoke      # 真实 server 二进制：health/未认证 401 分流/SIGTERM 优雅退出/零残留连接
pnpm worker:smoke      # 真实 worker 二进制：领取/重试/死信/并发恰好一次/优雅退出
```

### 8. 停止与退出

- server/worker `Ctrl+C`（SIGINT/SIGTERM）：优雅排水并关闭连接池，**退出码 0**（日志出现 `shutdown complete`）。
- 前端两个 dev 进程 `Ctrl+C`：dev server 由信号终止，shell 显示 130/143 属正常，不是错误；进程与端口随之释放（pnpm 会向 vite/astro 子进程转发信号，无遗留）。
- 基础设施：`docker compose -f deploy/compose.yaml stop`（或 `down`）——两者都**保留**数据卷，下次 `up` 复用；`down -v` 是唯一破坏性清卷入口，仅限人工显式执行，任何脚本不得运行。

### 9. 故障定位

- **`go run` 与信号**：`go run` 不把 SIGTERM 转发给子进程——终止 `go run` 包装进程会遗留真实服务进程继续占端口。交互终端的 `Ctrl+C`（SIGINT 到整个前台进程组）可以正常停止；脚本化/精确退出码验证一律使用第 6 步编译出的二进制。
- **端口被占用**（server 8080、Vite 5173、Astro 4321 或基础设施端口）：基础设施端口按第 3 步在 `deploy/.env` 覆盖，并同步修改 `.env` 的 `PGPORT`；server 地址经 `DOCFABRIC_SERVER_ADDR` 覆盖（如 `127.0.0.1:8081`），改后同步 curl 目标；Astro 的访问地址用 `localhost`（见第 6 步注意事项）；遗留进程用 `lsof -i :8080` 定位后终止。
- **服务不健康**：`docker compose -f deploy/compose.yaml logs <service>`；健康检查命令见 `deploy/compose.yaml`。
- **server/worker 启动即 exit 1**：日志点名缺失或非法变量（必填 `PGHOST`/`PGUSER`/`PGDATABASE`；`PGPORT` 须为 1–65535 数字；server 另需 `AWS_ENDPOINT_URL_S3`/`AWS_ACCESS_KEY_ID`/`AWS_SECRET_ACCESS_KEY`/`DOCFABRIC_S3_BUCKET`）；数据库或对象存储不可达同样 exit 1（后者点名端点与桶），先确认第 3 步三服务 healthy、第 4 步迁移已执行、`PGPORT`/对象存储变量与 `deploy/.env` 一致。
- **`/readyz` 非 200**：`{"status":"unavailable"}` 时按 `database`/`storage` 字段与日志中的错误排查连接参数。
- **工具链版本不符**：`pnpm toolchain:check` 点名偏差项，按[工具链说明](./docs/development/toolchain.md)安装固定版本。
- **Meilisearch / RustFS**：Meilisearch 本地就绪性只经 Compose 健康检查验证（除 `/health` 外需开发密钥），应用消费方归 Phase 4；RustFS 自 P1-T007 起由 Core server 消费（Asset 版本字节），其 `/health` 早于 S3 API 就绪，server 启动会在超时内重试。

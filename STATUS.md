# DocFabric Status

Last updated: 2026-12-11

本文件只保留当前状态快照。任务交付的过程记录不在此追加：执行证据归目标 Issue 的 Execution Record 与 [docs/issues/evidence/](./docs/issues/evidence/)，历史流水账见 [docs/history/status-log-2026-12-10.md](./docs/history/status-log-2026-12-10.md) 与 [docs/history/status-log.md](./docs/history/status-log.md)。任务状态唯一权威来源为 [docs/issues/registry.json](./docs/issues/registry.json)。

## Current Stage

- **主干与发布版本**：`main` 当前位于 `v1.0.5`（`71a9ea07`，与 `origin/main` 一致）；`P3-E11` 开发在分支 `codex/p3-e11-seo-redirects-ai` 推进。自 2026-12-05 发布首个 `v1.0.0` 起已连续发布 `v1.0.0` ～ `v1.0.5` 多架构（`linux/amd64,linux/arm64`）容器镜像（`docfabric-server` / `docfabric-worker` / `docfabric-site-renderer`）与一键自托管脚本。仓库与镜像包当前仍为 **private**。
- **任务与门禁收口状态**：[registry.json](./docs/issues/registry.json) 共登记 **288** 个 Issue（**287** Done / `self_review_passed`，**1** `Ready`：`P3-T049`），**73** 个业务 Epic（72 Done + 1 InProgress `P3-E11`）与 **9/9** 阶段门禁（`P0-EXIT`～`P8-EXIT`）均已 `Done / self_review_passed`；原始规划唯一剩余项 `P9-E01`（Yjs 实时协同）维持 `Deferred`。
- **最新收口批次**：`P2-E31`（列表三级循环与重排、标题多级编号、分栏布局块及 WPS 导入链接修复，`P2-T144`～`P2-T149`，[ADR-067](./docs/adr/ADR-067-heading-numbering-list-cycles-and-columns-block.md) · [联合验收证据](./docs/issues/evidence/P2-T149.md)）已收口并随 `v1.0.5` 合入 `main`。
- **当前正式契约基线**：OpenAPI `0.96.0`（272 操作，[api/openapi.yaml](./api/openapi.yaml)，全部 `272/272` 已实现零豁免实测通过）；数据库迁移收敛为 `0001_core.sql` + `0002_drawings.sql` + `0003_site_seo_and_redirects.sql`（142 表）。
- **独立发布就绪记录**：历史候选 `fdd941b` / `3a644e8` 的 V1 发布就绪复判维持独立评估口径 **not_ready**（[P8-EXIT-release-readiness-r2](./docs/issues/evidence/P8-EXIT-release-readiness-r2.md)），待后续基于 `v1.0.5+` 另行安排压测与复判。

## Phase Status

| Phase | Status | Notes |
| --- | --- | --- |
| Phase 0 Architecture Bootstrap | Done | `P0-T001`～`P0-T021`（21/21）+ `P0-EXIT` |
| Phase 1 Knowledge Core | Done | `P1-T001`～`P1-T012`（12/12）+ `P1-EXIT`（[证据](./docs/issues/evidence/P1-EXIT.md)） |
| Phase 2 Editor & Admin | Done | 原批 `T001`～`T015` + `P2-EXIT`，及 post-gate 扩展 `P2-E05`～`P2-E31`（空间统一树、版本退役、两级删除/回收站、布局治理、Snippet 双模式、KDoc Diff、全格式导入导出与 Typst PDF、划词批注、画板内容块、嵌套容器、传统可嵌入编辑器与独立 Diff、UI 一致性、编号/分栏/WPS 导入）均已收口 |
| Phase 3 Publishing | InProgress (`P3-E11`) | 原批 `T001`～`T014` + `P3-EXIT`，及 `P3-E04`～`P3-E10` 已收口；2026-12-10 新增 `P3-E11`（站点 SEO、301 重定向与 AI-Ready 分发，`P3-T044`～`P3-T048` Done、`P3-T049` **`Ready`**） |
| Phase 4 Search | Done | `P4-T001`～`P4-T008` + `P4-EXIT`（管理/读者双索引物理隔离，[证据](./docs/issues/evidence/P4-EXIT.md)） |
| Phase 5 FAQ | Done | `P5-T001`～`P5-T005` + `P5-EXIT`（[证据](./docs/issues/evidence/P5-EXIT.md)） |
| Phase 6 Developer Portal | Done | `P6-T001`～`P6-T007` + `P6-EXIT`（[证据](./docs/issues/evidence/P6-EXIT.md)） |
| Phase 7 Internal Knowledge | Done | `P7-T001`～`P7-T009` + `P7-EXIT` r2（Team/RBAC/OIDC/本地账号/受限站点，[证据](./docs/issues/evidence/P7-EXIT-r2.md)） |
| Phase 8 Governance | Done | `P8-T001`～`P8-T008` + `P8-EXIT`（健康度、Analytics 与治理定位，[证据](./docs/issues/evidence/P8-EXIT.md)） |
| Phase 9 Collaboration & AI | Deferred (Yjs) / Done (AI 1·2期) | `P9-E02`～`P9-E06`（`P9-T001`～`P9-T017`：AI 底座、写作、变体翻译、双端 Chunk 混合检索与 RAG 问答、文档→FAQ、OpenAPI→指南）均已 Done；仅 `P9-E01`（Yjs 实时协同）维持 `Deferred` |

阶段划分与门禁详情见 [PLAN.md](./PLAN.md) 与 [GATES.md](./docs/issues/GATES.md)；2026-11-19 ～ 2026-12-10 逐批次交付流水已归档至 [status-log-2026-12-10.md](./docs/history/status-log-2026-12-10.md)。

## Immediate Next Steps

- **后续演进总纲已确立**：见 [ROADMAP.md](./docs/plans/ROADMAP.md)（覆盖 `v1.1` AI-Native 分发与 MCP/CLI/Webhook 生态 → `v1.2` Context Help SDK 与企业运维 → `v1.3` AI 知识自愈与组件生态 → `v2.0` Yjs 实时协同）。
- **当前执行状态**：`v1.1` 批次 A `P3-E11` 中 **[P3-T044](./docs/issues/phase-3/P3-T044.md)**（OpenAPI `0.96.0` / 迁移 `0003`，证据 [P3-T044.md](./docs/issues/evidence/P3-T044.md)）、**[P3-T045](./docs/issues/phase-3/P3-T045.md)**（Core 分发设置、301 重定向 CRUD、环路校验、内部解析与 `272/272` 零豁免集成，证据 [P3-T045.md](./docs/issues/evidence/P3-T045.md)）、**[P3-T046](./docs/issues/phase-3/P3-T046.md)**（`@docfabric/kdoc-renderer/markdown` 序列化器与站点 SEO / 301 运行时，证据 [P3-T046.md](./docs/issues/evidence/P3-T046.md)）、**[P3-T047](./docs/issues/phase-3/P3-T047.md)**（AI-Ready 端点、受限鉴权、「复制为 Markdown」与静态导出，证据 [P3-T047.md](./docs/issues/evidence/P3-T047.md)）与 **[P3-T048](./docs/issues/phase-3/P3-T048.md)**（管理端「SEO 与 AI 分发」设置、路径重定向管理与改 Slug 一键补 301，证据 [P3-T048.md](./docs/issues/evidence/P3-T048.md)）均已完成并标记 `Done / self_review_passed`；**[P3-T049](./docs/issues/phase-3/P3-T049.md)**（交接 [P3-T049-next-session.md](./docs/issues/handoffs/P3-T049-next-session.md)）现处于 **`Ready`** 待用户授权启动。
- **后续方向**：`P3-E11` 完成后，按 [ROADMAP.md](./docs/plans/ROADMAP.md) 推进 `v1.1` 批次 B（DocFabric 双端 MCP Server）。

## Risks / Watch Items

- 不要让 Tiptap JSON 直接成为永久领域格式。
- 不要把 Site Navigation 与空间目录树（`space_nodes`）强耦合；站点仅通过 `subtree` 来源或动态导航按需引用空间子树，空间 Folder 本身不形成 ACL。
- 不要让 Renderer 直接访问业务数据库。
- 读者端搜索不得索引 Draft，只消费当前 Site 的 Active Publication；管理端全状态按权检索已经确认，不得混用读者索引或泄露无权限标题/计数。
- 不要把 Site 与 Space 混为同一概念。
- 不要把 Document Management 误实现为独立于 Space 的文档仓库。
- 已按 [ADR-056](./docs/adr/ADR-056-space-unified-tree-and-authoring.md) 退役多对多 Collection 并收敛为空间单父级统一树（`space_nodes`）：严格保持 `folder` 仅可位于空间根或其他 `folder` 下（禁止置于 `document` 下），每篇 Document 在树中仅有唯一父级位置。
- 不要让 Document Editor 拥有一套独立内容树；可选树只能是当前 Space 的上下文导航。
- 不要把 Git/PR/CI 变成 DocFabric 的核心业务概念。
- 不要在作者操作界面暴露 AST、S3、Schema 等内部技术概念。
- 不要因为未来 AI/协同需求提前扩大 V1 既定边界或绕过人工审阅激活线上站点。
- 历史原型/自动评审记录中的 Pending 与提案仅作证据，不重开已拍板事项；实际实现仍须验证权限、并发、发布原子性、回滚、键盘焦点与响应式。
- **P3-T036 后的部署前置**：若存在 `0056`/`0057` 之前的旧库 `crossSite`/`version:2` 历史内容，升级前需按 [document-links-excerpts-plan.md](./docs/plans/document-links-excerpts-plan.md) §4 先清理并校验归零，再部署并重新生成/激活站点。
- Renderer 的 `/_docfabric/follow|arrive`、Reader V2 链接封套与 `PublicationReaderLink` 已删除；退役跨站历史制品不再作为回滚目标（缺失/不兼容制品返回 503 且不可选）。
- **P9-E05 合同口径（已冻结，勿按 outline 简写改回）**：归档 Project 的 AI 生成/提交返回 `409 ARCHIVED`；归档源 Space 与 OpenAPI 指南目标 Space 的权限/归档问题按 OpenAPI `0.93.0` / `P9-T013` 返回掩码 `422 AI_SOURCE_SCOPE_INVALID`；FAQ `viewer` 入队/提交为 `403 FORBIDDEN`，指南入队因目标 Space 无 `edit` 亦为掩码 422。UI 侧 `viewer` 在三处入口全部隐藏；改变这些状态码会引入 scope 探测或破坏已发布契约。

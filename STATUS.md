# DocFabric Status

Last updated: 2026-12-12

本文件只保留当前状态快照。任务交付的过程记录不在此追加：执行证据归目标 Issue 的 Execution Record 与 [docs/issues/evidence/](./docs/issues/evidence/)，历史流水账见 [docs/history/status-log-2026-12-10.md](./docs/history/status-log-2026-12-10.md) 与 [docs/history/status-log.md](./docs/history/status-log.md)。任务状态唯一权威来源为 [docs/issues/registry.json](./docs/issues/registry.json)。

## Current Stage

- **主干与发布版本**：`main` @ `2f5cdb67`（本地，领先 `origin/main` @ `8d1efca6` 16 个提交，**未 push**），已包含 `v1.1` 批次 A（`P3-E11`）、批次 B（`P3-E12`）与批次 C（`P3-E13`），并在本地并入批次 D（`P3-E14`，Outbound Webhooks 与外部通知闭环）与增补批次 `P3-E15`（管理侧 MCP 建模/素材扩展与本地传图桥接）；两批均已完成两轮验收与批次收口，仅存在于本地 `main`（未 push）。发布镜像基线仍为 `v1.0.5`（`71a9ea07`）。自 2026-12-05 发布首个 `v1.0.0` 起已连续发布 `v1.0.0` ～ `v1.0.5` 多架构（`linux/amd64,linux/arm64`）容器镜像（`docfabric-server` / `docfabric-worker` / `docfabric-site-renderer`）与一键自托管脚本。仓库与镜像包当前仍为 **private**。
- **任务与门禁收口状态**：[registry.json](./docs/issues/registry.json) 共登记 **331** 个 Issue（**330** Done，其中 **325** 为 `self_review_passed`、**5** 条历史 Done 记录尚未补 review 字段；**0** Ready、**1** Planned、**0** In Progress）、**84** 个 Epic 与 **9/9** 阶段门禁（`P0-EXIT`～`P8-EXIT`）均已收口；原始规划唯一剩余项 `P9-E01`（Yjs 实时协同）维持 `Deferred`。
- **当前性能与系统缺陷整改状态（`codex/perf-bugfix`）**：基于 `codex/perf-bugfix` 立项 `P8-E04`～`P8-E09`（Wave 0～5，[全系统整改计划](./docs/plans/system-audit-remediation-plan.md)），全部改动仅在本地分支提交，未 push。Wave 0 四项（`P8-T009`～`P8-T012`）已 Done；Wave 1 的 [P8-T013](./docs/issues/phase-8/P8-T013.md)（迁移 `0007` 与 OpenAPI `0.99.0`）与 [P8-T014](./docs/issues/phase-8/P8-T014.md)（17 张 `*_list_snapshots` 快照表停用，迁为 SQL 权限下推与无状态签名 Keyset 分页，[ADR-073](./docs/adr/ADR-073-stateless-keyset-list-pagination.md)）与 [P8-T015](./docs/issues/phase-8/P8-T015.md)（后端高频读 N+1 消除、对象存储 I/O 移出数据库事务、GET `304` 与不可变缓存头，OpenAPI `0.100.0`，[ADR-074](./docs/adr/ADR-074-conditional-get-and-out-of-transaction-object-io.md)）已 Done / `self_review_passed`，**Wave 1 全部完成**。Wave 2～5 按依赖推进：已 Done / `self_review_passed` 的 `P8-T016`、`P8-T017`、`P8-T018`、`P8-T019`、`P8-T020`、`P8-T021`、`P8-T022`、`P8-T023`、`P8-T024`、`P8-T025`（[T016 证据](./docs/issues/evidence/P8-T016.md)、[T017 证据](./docs/issues/evidence/P8-T017.md)、[T018 证据](./docs/issues/evidence/P8-T018.md)、[T019 证据](./docs/issues/evidence/P8-T019.md)、[T020 证据](./docs/issues/evidence/P8-T020.md)、[T021 证据](./docs/issues/evidence/P8-T021.md)、[T022 证据](./docs/issues/evidence/P8-T022.md)、[T023 证据](./docs/issues/evidence/P8-T023.md)、[T024 证据](./docs/issues/evidence/P8-T024.md)、[T025 证据](./docs/issues/evidence/P8-T025.md)；T022/T023 新增迁移 `0008`、`0009`；T021 首屏 JS 实测 338.9KB raw / 107.8KB gzip）；`P8-T026` 为最后一项待实施。
- **最新收口本地分支批次（`P3-E15`）**：`P3-E15`（管理侧 MCP 建模与素材能力扩展及本地传图桥接：[ADR-072](./docs/adr/ADR-072-mcp-authoring-and-asset-ingestion.md) · [功能规格](./docs/design/mcp-authoring-and-assets-spec.md) · [实施计划](./docs/plans/mcp-authoring-and-assets-plan.md)）已在 `codex/mcp-authoring-and-assets` 完成 [P3-T070](./docs/issues/phase-3/P3-T070.md)～[P3-T074](./docs/issues/phase-3/P3-T074.md)，全部 Done / `self_review_passed`：`transfer/markdown` `<img ...>` 白名单提取与 `docfabric://asset/` 兼容、`/mcp/v1` `initialize.instructions` 树指引与 3 只读 + 5 受控写 + 2 写增强、单静态 `docfabric` CLI `upload_local_asset`（`.avif` 转码 + SHA-256 去重）与 `docfabric asset upload`；`P3-T074` 两轮真实隔离全栈验收各 `31` checks / `0` fail / `0` unverified / `0` pageerror（含 MDE 4 本轻量典型书 + `6.8 MB` 大图共 97 篇草稿且 `document_revisions=0`），全仓根级门禁 `10/10` 退出码 `0`（[证据](./docs/issues/evidence/P3-T074.md) · [报告](./docs/issues/evidence/P3-T074-report.json) · [门禁台账](./docs/issues/evidence/P3-T074-gates.json) · [收口交接](./docs/issues/handoffs/P3-E15-closeout-next-session.md)）。
- **已收口本地分支批次**：`P3-E14`（Outbound Webhooks 与外部通知闭环：[ADR-071](./docs/adr/ADR-071-outbound-webhooks-and-notifications.md) · [功能规格](./docs/design/outbound-webhooks-spec.md) · [实施计划](./docs/plans/outbound-webhooks-plan.md)）已完成 [P3-T063](./docs/issues/phase-3/P3-T063.md)～[P3-T069](./docs/issues/phase-3/P3-T069.md)，全部 Done / `self_review_passed`：迁移 `0005` / OpenAPI `0.98.0` / 290 操作 / 146 表、8 类业务事件发射、独立投递循环与指数退避、5 类渠道适配器、管理端组织/项目通知页；`P3-T069` 两轮真实隔离验收各 `85` checks / `0` fail / `0` unverified / `0` pageerror，根级门禁 `10/10` 退出码 `0`（[证据](./docs/issues/evidence/P3-T069.md) · [报告](./docs/issues/evidence/P3-T069-report.json) · [门禁台账](./docs/issues/evidence/P3-T069-gates.json)）。
- **已推送 `main` 的最新收口批次**：`P3-E13`（DocFabric Go CLI 与 CI/CD 集成：[ADR-070](./docs/adr/ADR-070-go-cli-and-ci-integration.md) · [功能规格](./docs/design/cli-and-ci-spec.md) · [实施计划](./docs/plans/cli-and-ci-plan.md)）已完成 [P3-T056](./docs/issues/phase-3/P3-T056.md)～[P3-T062](./docs/issues/phase-3/P3-T062.md)：单静态二进制 `docfabric`（`api push` / `doc sync` / `site build`）、`docfabric mcp` HTTP→stdio 桥接、GitHub Actions 与 Gitea 模板；两轮真实隔离全栈验收各 `30` checks / `0` fail，根级门禁 `10/10` 退出码 `0`；严格复用 OpenAPI `0.97.0` 与现有 API Token，零服务端契约/迁移变更。证据 [P3-T062.md](./docs/issues/evidence/P3-T062.md) · [报告](./docs/issues/evidence/P3-T062-report.json)。批次代码已随本地 `main` 合并并推送到 `origin/main`。
- **上一收口批次**：`P3-E12`（双端 MCP Server，`P3-T050`～`P3-T055`）已收口：`0003→0004` 全部 `142` 张既有表零漂移，根级门禁（含 `core:integration` `272/272` 零豁免）全绿。再上一批次 `P3-E11`（站点 SEO、实时 301 重定向与 AI-Ready 静态分发，[证据](./docs/issues/evidence/P3-T049.md)）保持已收口。
- **当前正式契约基线**：`main` 为 OpenAPI `0.98.0`（290 操作，`0001`～`0005` 共 5 个迁移）。整改分支 `codex/perf-bugfix` 已演进为 OpenAPI `0.100.0`（292 操作，[api/openapi.yaml](./api/openapi.yaml)，`core:integration` `292/292` 零豁免实测通过；共享 MCP 固件 [api/fixtures/mcp-protocol.json](./api/fixtures/mcp-protocol.json)）；数据库迁移为 `0001_core.sql` + `0002_drawings.sql` + `0003_site_seo_and_redirects.sql` + `0004_mcp_and_token_scopes.sql` + `0005_outbound_webhooks.sql` + `0006_document_expiry_indexes.sql` + `0007_perf_indexes_and_projections.sql` + `0008_analytics_incremental_and_cleanup_indexes.sql` + `0009_ai_job_translation_checkpoint.sql`（9 迁移 / 147 表 / 42 `z_core_change`）。
- **独立发布就绪记录**：历史候选 `fdd941b` / `3a644e8` 的 V1 发布就绪复判维持独立评估口径 **not_ready**（[P8-EXIT-release-readiness-r2](./docs/issues/evidence/P8-EXIT-release-readiness-r2.md)），待后续基于 `v1.0.5+` 另行安排压测与复判。

## Phase Status

| Phase | Status | Notes |
| --- | --- | --- |
| Phase 0 Architecture Bootstrap | Done | `P0-T001`～`P0-T021`（21/21）+ `P0-EXIT` |
| Phase 1 Knowledge Core | Done | `P1-T001`～`P1-T012`（12/12）+ `P1-EXIT`（[证据](./docs/issues/evidence/P1-EXIT.md)） |
| Phase 2 Editor & Admin | Done | 原批 `T001`～`T015` + `P2-EXIT`，及 post-gate 扩展 `P2-E05`～`P2-E31`（空间统一树、版本退役、两级删除/回收站、布局治理、Snippet 双模式、KDoc Diff、全格式导入导出与 Typst PDF、划词批注、画板内容块、嵌套容器、传统可嵌入编辑器与独立 Diff、UI 一致性、编号/分栏/WPS 导入）均已收口 |
| Phase 3 Publishing | Done (ext `P3-E15` Done) | 原批 `T001`～`T014` + `P3-EXIT`，及 `P3-E04`～`P3-E15` 已全部收口；`P3-E11`（[证据](./docs/issues/evidence/P3-T049.md)）、`P3-E12`（[证据](./docs/issues/evidence/P3-T055.md)）、`P3-E13`（[证据](./docs/issues/evidence/P3-T062.md)）、`P3-E14`（[证据](./docs/issues/evidence/P3-T069.md)）与 `P3-E15`（[证据](./docs/issues/evidence/P3-T074.md)）均完成两轮真实全栈验收与 10/10 根级门禁 |
| Phase 4 Search | Done | `P4-T001`～`P4-T008` + `P4-EXIT`（管理/读者双索引物理隔离，[证据](./docs/issues/evidence/P4-EXIT.md)） |
| Phase 5 FAQ | Done | `P5-T001`～`P5-T005` + `P5-EXIT`（[证据](./docs/issues/evidence/P5-EXIT.md)） |
| Phase 6 Developer Portal | Done | `P6-T001`～`P6-T007` + `P6-EXIT`（[证据](./docs/issues/evidence/P6-EXIT.md)） |
| Phase 7 Internal Knowledge | Done | `P7-T001`～`P7-T009` + `P7-EXIT` r2（Team/RBAC/OIDC/本地账号/受限站点，[证据](./docs/issues/evidence/P7-EXIT-r2.md)） |
| Phase 8 Governance | Done (整改 Wave 0～Wave 4 完成；Wave 5 进行中) | `P8-T001`～`P8-T008` + `P8-EXIT`（[证据](./docs/issues/evidence/P8-EXIT.md)）；2026-12-12 全系统整改：Wave 0（`P8-T009`～`P8-T012`）与 Wave 1（`P8-T013`～`P8-T015`）已 Done / `self_review_passed`（[T014 证据](./docs/issues/evidence/P8-T014.md)、[T015 证据](./docs/issues/evidence/P8-T015.md)）；`P8-T016`、`P8-T017`、`P8-T018`、`P8-T019`、`P8-T020`、`P8-T021`、`P8-T022`、`P8-T023`、`P8-T024`、`P8-T025` Done（[T016 证据](./docs/issues/evidence/P8-T016.md)、[T017 证据](./docs/issues/evidence/P8-T017.md)、[T018 证据](./docs/issues/evidence/P8-T018.md)、[T019 证据](./docs/issues/evidence/P8-T019.md)、[T020 证据](./docs/issues/evidence/P8-T020.md)、[T021 证据](./docs/issues/evidence/P8-T021.md)、[T022 证据](./docs/issues/evidence/P8-T022.md)、[T023 证据](./docs/issues/evidence/P8-T023.md)、[T024 证据](./docs/issues/evidence/P8-T024.md)、[T025 证据](./docs/issues/evidence/P8-T025.md)），`P8-T026` 待实施 |
| Phase 9 Collaboration & AI | Deferred (Yjs) / Done (AI 1·2期) | `P9-E02`～`P9-E06`（`P9-T001`～`P9-T017`：AI 底座、写作、变体翻译、双端 Chunk 混合检索与 RAG 问答、文档→FAQ、OpenAPI→指南）均已 Done；仅 `P9-E01`（Yjs 实时协同）维持 `Deferred` |

阶段划分与门禁详情见 [PLAN.md](./PLAN.md) 与 [GATES.md](./docs/issues/GATES.md)；2026-11-19 ～ 2026-12-10 逐批次交付流水已归档至 [status-log-2026-12-10.md](./docs/history/status-log-2026-12-10.md)。

## Immediate Next Steps

- **后续演进总纲已确立**：见 [ROADMAP.md](./docs/plans/ROADMAP.md)（覆盖 `v1.1` AI-Native 分发与 MCP/CLI/Webhook 生态 → `v1.2` Context Help SDK 与企业运维 → `v1.3` AI 知识自愈与组件生态 → `v2.0` Yjs 实时协同）。
- **当前整改执行入口（`codex/perf-bugfix`）**：Wave 0（[P8-T009](./docs/issues/phase-8/P8-T009.md)～[P8-T012](./docs/issues/phase-8/P8-T012.md)）与 Wave 1 的 [P8-T013](./docs/issues/phase-8/P8-T013.md)、[P8-T014](./docs/issues/phase-8/P8-T014.md)、[P8-T015](./docs/issues/phase-8/P8-T015.md) 已全部 Done 并在本地分支提交；Wave 2～5 正在进行，`P8-T016`、`P8-T017`、`P8-T018`、`P8-T019`、`P8-T020`、`P8-T021`、`P8-T022`、`P8-T023`、`P8-T024`、`P8-T025` 已完成（独立 worktree 并行实现后合入）；仅余 [P8-T026](./docs/issues/phase-8/P8-T026.md) 大规模真栈验收与 V1 就绪复判。
- **当前执行状态（既有批次）**：`v1.1` 批次 D `P3-E14` 与增补批次 `P3-E15` 均已完成两轮全栈验收与批次收口并并入本地 `main`（未 push）；`P3-E15` 批次交接见 [`P3-E15-closeout-next-session.md`](./docs/issues/handoffs/P3-E15-closeout-next-session.md)。下一步待用户明确授权：整改分支合入 `main` / push 远端，或继续调度 Wave 2 及以后任务；`P9-E01`（Yjs 实时协同）保持 `Deferred`，不自动开始。
- **上一批次交付**：`v1.1` 批次 C `P3-E13`（[P3-T056](./docs/issues/phase-3/P3-T056.md)～[P3-T062](./docs/issues/phase-3/P3-T062.md)，证据 [P3-T062.md](./docs/issues/evidence/P3-T062.md) · [报告](./docs/issues/evidence/P3-T062-report.json)）已收口并随 `main` 推送到 `origin/main`。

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
- **P3-E11 V3 时间锚点**：Publication V3 的 `generatedAt` 是**可选**字段；历史快照缺失时 `sitemap.xml` 不输出 `<lastmod>`、`*.md` 不输出 `updatedAt/url`，不得把缺失判为非法或自行补造时间。
- **P3-E11 导航 301 语言前缀**：真实读者 URL 为 `/{locale}/{route}`；导航改 slug 的 301 必须按启用 Locale 生成前缀规则，无 Locale 的规则不会命中真实旧地址。
- **P3-E12 MCP 写边界**：`/mcp/v1` 仅接受 Bearer（拒收 Cookie），写工具只能落草稿/批注/提审，永不提供批准、激活、回滚、删除、权限或密钥工具；`read_only` 令牌必须在 `/api/v1/*` 与 `/mcp/v1` 双向阻断写入。新增工具时须同步红线子串回归与全栈验收。
- **P3-E13 CLI/CI 边界**：`docfabric` 只调用正式 OpenAPI 与双端 MCP；`doc sync` 只落草稿/导入任务，`site build` 只创建候选构建，CLI 永不批准/激活/回滚/删除/管理权限；Token 仅从 env/文件读取，禁止写入 argv 或日志；新增命令须同步 `cmd/docfabric` 单测与两轮真实栈验收。
- **P3-E14 收口边界**：批次 D 仅在 `codex/v1.1-batch-d` 本地工作区完成，未 push、未合并 `main`、未跑远端 CI；S7 的退避序列以 `MAX_ATTEMPTS=3` + SQL rewind 验证 30s/120s 差额（`WebhookBackoff` 无缩短开关），IM/SMTP 为真实 Worker 打到本地协议 mock，不替代第三方租户配置验证；S12 发现在线 console 未注入 `HttpWebhookService` 的 T068 接线缺陷并已最小修复。
- **P3-E12 读者侧零泄露**：受限站 `/_mcp` 必须先实时鉴权（401/403 JSON）再判断 `mcpEnabled`；公开与受限响应均不得泄露 `siteId`/`projectId`/`organizationId`、草稿、批注或内部文档 ID。
- **P3-E14 Webhook 边界**：分发与投递只走 `outbox_events` → 同事务 fan-out → Worker 独立投递循环，Core 请求路径内禁止任何网络调用；通知载荷只含事件元数据、摘要与深链，绝不投递正文/批注正文/Token/Cookie，也不得作为权限旁路；secret 与 SMTP 密码只以密文存储（AAD 与 OIDC 隔离）且仅创建/轮换返回一次明文；目标 URL 在写入与投递双重 SSRF 校验；投递结果不得反哺业务状态机；`0001`～`0004` 迁移逐字节不变，新增只允许前向 `0005`。
- **P3-E15 MCP 建模与素材边界**：管理侧 `/mcp/v1` 新增 3 只读 + 5 受控写 + 2 写增强仅落 `WorkingCopy` 草稿与容器，绝不自动批准或发布；`folder` 严禁创建在 `document` 下且受 10 层上限约束；`docfabric mcp` 仅在非 `/_mcp` 且含写工具的管理端会话注入 `upload_local_asset`（`read_only` 与 `/_mcp` 严禁注入并阻断），`.avif` 在本地自动转码为 PNG 后入库（Core 不放行原生 `.avif` 字节）；本地 `.gif` 按首帧解码并转为 PNG 上传（原始文件上限 64 MiB、转换后 ≤ 8 MiB，动画信息不保留），严禁在产品/CLI 中硬编码本地目录扫书逻辑。
- **P8-T014 分页口径（`codex/perf-bugfix`）**：17 张 `*_list_snapshots` 表已无读写路径并恒为空，但**尚未物理删除**（需后续前向迁移）；列表每页读取查询时刻的已提交数据，遍历期间的并发写入可能造成跨页漏项或重复，客户端须按此语义处理（`P8-T017`）；集合式角色转写 `spaceRoleSourcesSQL` 是 `core_space_role` 的第二次表达，改动权限来源规则时必须同步并跑 `TestP8T014KeysetIntegration`；数据库强制的只读事务与 `FOR SHARE` 权限代数协议不兼容，列表「零写入」由 `pgx` tracer 断言保证。
- **P8-T015 条件读与对象写口径（`codex/perf-bugfix`）**：`If-None-Match` 只认**单个强 `ETag` 的精确匹配**（列表 / 弱标签 / `*` 一律返回完整 `200`），鉴权与存在性检查先于 `304`，`304` 只带 `ETag` 与 `Cache-Control`；仅内容寻址字节（素材版本内容、画板 SVG、构建制品、站点预览资产）输出 `private, max-age=31536000, immutable`，含主体信息的 JSON 与含可变字段的画板 Schema / 素材预览保持 `no-store`；条件读的操作清单以 `backend/internal/core/testdata/conditional_get.json` 为准，新增带 `ETag` 的 GET 时必须同步清单与 OpenAPI（契约测试双向钉住）。对象写为「验证事务 → 事务外 I/O → 权威事务」两遍执行，处理函数因此运行两遍且必须对同一请求做出同一决定（实体 ID 用 `plannedID` 预生成、对象键不得依赖遍数）；管理侧 MCP 写工具上传与 Worker 进程内的对象 I/O 仍在事务内（归 Wave 4），`resolvePinnedFunnel` 仍按来源数发语句。

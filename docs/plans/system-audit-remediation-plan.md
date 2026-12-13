# 全系统性能、实现偏差与架构缺陷专项整改计划（`P8-E04`～`P8-E09`）

- Date: 2026-12-12
- Baseline: 分支 `codex/perf-bugfix` @ `fef139c7`（含 18 个未提交改动与 2 个未跟踪文件，保留至 Wave 0 实施时吸收）
- Phase / Epics: Phase 8 退出后专项整改（`P8-E04`～`P8-E09` / `P8-T009`～`P8-T026`；不重开历史 `P8-EXIT` 本地退出判定，于 `P8-T026` 重新复判 V1 发布就绪）
- Status: **Wave 0～5 与独立评审遗留收口全部 Done / `self_review_passed`（`P8-T009`～`P8-T028` 共 20 项，均只在本地分支 `codex/perf-bugfix` 提交，未 push、未合并 `main`）。OpenAPI 为 `0.101.0` / 迁移为 `0001`～`0010`（148 表）；此前 `P8-T027` 与 `P8-T028` 已补充实测全部降级声明项（含 50MB+ 构建与 S3 503 退避重试、Analytics 线性度与历史表上限、RAG 真实网关防绕过压测、`DataTable` render counter、全页面 `?demo=fixture`）；V1 发布就绪复判仍为 `not_ready`，仅余 `P8-EXIT` r2 两项残余（[P8-T026 证据](../issues/evidence/P8-T026.md) · [P8-T027 证据](../issues/evidence/P8-T027.md) · [P8-T028 证据](../issues/evidence/P8-T028.md)）**（状态权威来源为 [registry.json](../issues/registry.json)）

---

## 1. 审计背景与三大系统性根因

2026-12-12 对 DocFabric 全仓（`backend/internal/{core,server,worker,search,ai,analytics,transfer,assetpreview,storage,mcp}`、`backend/cmd/`、`backend/migrations/`、`api/openapi.yaml`、`apps/admin-web`、`apps/site-renderer`、`packages/*` 及 `codex/perf-bugfix` 未提交工作区）完成只读全量审计，确认三大系统性根因：

1. **后端“排他锁 + 重事务 + 全量快照复制分页”架构反模式**
   - 几乎所有管理端读写接口在 `backend/internal/core/projects.go:782,835` 对 `organizations` 行加 `FOR UPDATE`，将同组织并发度锁死为 `1`，并在事务内叠加执行 11 处 S3 网络 I/O、ZIP 解压与文档渲染。
   - **17 张 `*_list_snapshots` 表**在分页时全量查库、Go 层过滤并将整包 JSON 写库，翻页每页再反序列化并复制整包 JSON 写入新行（$O(N^2/L)$ 写放大），只读 GET 全退化为写事务。
2. **OpenAPI `0.98.0` 契约缺计数/缺筛选/缺摘要 → 倒逼前端 15 处 `listAll` 死循环与 4N 风暴**
   - 35 个游标列表接口中 **33 个缺失 `total`**，缺失 `/projects/{projectId}/counts` 与 `/organizations/{organizationId}/counts`，`Space`/`Snippet`/`Document` 等缺轻量统计与服务端筛选排序，且列表接口直接下发完整重对象；`apps/admin-web/src/services/http.ts` 又缺乏共享缓存与 in-flight 去重，导致总览页一次打爆 **82+ 请求**、Snippet 页打爆 **802 请求**。
3. **前期 `perf-bugfix` 存在“被击穿 / 表面修补 / 未闭环”**
   - Batch 2 编辑器击键防抖被 `DocumentEditor.tsx:1490` 同步 `s.subscribe(refresh)` 完全击穿；Batch 4 的 `React.memo(DataTable)` 在全仓 **18/18 调用点被内联回调或未 memo 列定义击穿（有效率 0%）**；当前工作区 18 个未提交改动也存在只关 `/tree` 未关 `/documents`、漏改 4 处 `listSpaces` 调用方、`ProjectOverviewView` 改成无条件首屏并发、`SpaceWorkspaceView` 失败锁死与漏算 `stats`、`document_deletion.go` 批查后又重复循环查库等问题。

---

## 2. 分阶段拓扑与 Issue 总览（Wave 0 → Wave 5）

```mermaid
flowchart TD
    BASE["前置基线: P8-T008 + P3-T074 (Done)"]
    BASE --> T009["P8-T009 Wave0: 安全红线与限流/SVG/CLI封堵"]
    BASE --> T010["P8-T010 Wave0: Core排他锁降级/连接池/丢数止血与backend吸收"]
    BASE --> T011["P8-T011 Wave0: Worker死锁/Webhook锁/Watchdog与Meili缓存"]
    BASE --> T012["P8-T012 Wave0: site-renderer OOM止血与admin-web未提交diff吸收"]

    T010 --> T013["P8-T013 Wave1: DB迁移0007索引投影与OpenAPI 0.99.0契约"]
    T013 --> T014["P8-T014 Wave1: 废除17张快照表与Keyset无状态分页"]
    T010 --> T015["P8-T015 Wave1: 消除后端N+1与S3移出事务并补304"]
    T013 --> T015

    T012 --> T016["P8-T016 Wave2: http共享缓存/全AbortSignal与counts接入"]
    T014 --> T016
    T014 --> T017["P8-T017 Wave2: 服务端分页筛选/消灭listAll与18+截断"]
    T015 --> T017
    T016 --> T017
    T012 --> T018["P8-T018 Wave2: 轮询收口/SSE断流修复与Blob内存泄漏清理"]
    T016 --> T018

    T009 --> T019["P8-T019 Wave3: 编辑器/kdoc-editor/kdoc-diff/renderer热路径"]
    T012 --> T019
    T009 --> T020["P8-T020 Wave3: site-renderer预索引/前置304/单导航树"]
    T012 --> T020
    T016 --> T021["P8-T021 Wave3: admin-web懒加载拆包/18个DataTable生效/虚拟滚动"]
    T017 --> T021
    T019 --> T021

    T011 --> T022["P8-T022 Wave4: Analytics增量重算与30+历史表定期清理"]
    T015 --> T022
    T011 --> T023["P8-T023 Wave4: 流式存储/检索分批/Hybrid与AI-Transfer韧性"]
    T015 --> T023

    T018 --> T024["P8-T024 Wave5: 巨型组件拆分/Markdown统一与空壳包收口"]
    T021 --> T024
    T009 --> T025["P8-T025 Wave5: CLI-MCP漂移/事务吞错清理与基线文档同步"]
    T015 --> T025
    T023 --> T025

    T020 --> T026["P8-T026 Wave5: 大规模压测/10项根门禁与V1发布就绪复判"]
    T021 --> T026
    T022 --> T026
    T023 --> T026
    T024 --> T026
    T025 --> T026
```

### 批次与任务列表（6 个 Epic / 18 个 Issue）

| Wave / Epic | Issue ID | 标题 | Specification | 状态（权威见 `registry.json`） | 核心依赖 |
|---|---|---|---|---|---|
| Wave 0 / [P8-E04](../issues/phase-8/README.md#p8-e04) | [P8-T009](../issues/phase-8/P8-T009.md) | Wave 0 安全红线：受限站 OIDC 防泄露越权、Mermaid SVG 净化、RAG 限流防绕过与 CLI 防注入 | `execution` | `Done` | `P8-T008`, `P3-T074` |
| Wave 0 / [P8-E04](../issues/phase-8/README.md#p8-e04) | [P8-T010](../issues/phase-8/P8-T010.md) | Wave 0 后端止血：组织锁降 `FOR SHARE`、连接池/Server 加固、Transfer 翻页/导出修补与工作区 `backend/` diff 吸收 | `execution` | `Done` | `P8-T008`, `P3-T074` |
| Wave 0 / [P8-E04](../issues/phase-8/README.md#p8-e04) | [P8-T011](../issues/phase-8/P8-T011.md) | Wave 0 Worker 止血：消除自死锁、Webhook 锁泄露、AI Watchdog 误杀、Meili Settings 缓存与清理顺序 | `execution` | `Done` | `P8-T008`, `P3-T074` |
| Wave 0 / [P8-E04](../issues/phase-8/README.md#p8-e04) | [P8-T012](../issues/phase-8/P8-T012.md) | Wave 0 读者与前端止血：`site-renderer` 双缓存 OOM、`publication_public` 读盘与 `admin-web` 未提交 diff 纠偏吸收 | `execution` | `Done` | `P8-T008`, `P3-T074` |
| Wave 1 / [P8-E05](../issues/phase-8/README.md#p8-e05) | [P8-T013](../issues/phase-8/P8-T013.md) | 契约与迁移演进：数据库 `0007` 缺失索引/投影列与 OpenAPI `0.99.0` 计数/筛选/摘要增强 | `execution` | `Done` | `P8-T010` |
| Wave 1 / [P8-E05](../issues/phase-8/README.md#p8-e05) | [P8-T014](../issues/phase-8/P8-T014.md) | 废除 17 张 `*_list_snapshots` 全量快照复制表，迁为 SQL 权限下推与无状态 Keyset 分页 | `execution` | `Done` | `P8-T013` |
| Wave 1 / [P8-E05](../issues/phase-8/README.md#p8-e05) | [P8-T015](../issues/phase-8/P8-T015.md) | 消除后端高频 N+1 SQL、将全部 S3 I/O 移出 DB 事务并支持 GET 304 与不可变缓存 | `execution` | `Done` | `P8-T010`, `P8-T013` |
| Wave 2 / [P8-E06](../issues/phase-8/README.md#p8-e06) | [P8-T016](../issues/phase-8/P8-T016.md) | `admin-web` `http.ts` 共享缓存/去重、14 Service 全量 `AbortSignal` 与侧栏/总览 `counts` 接入 | `execution` | `Done` | `P8-T012`, `P8-T014` |
| Wave 2 / [P8-E06](../issues/phase-8/README.md#p8-e06) | [P8-T017](../issues/phase-8/P8-T017.md) | 列表/选择器真服务端分页与 300ms 防抖、消灭 `listAll`/`4N` 风暴与 18+ 处 `limit=100` 静默截断 | `execution` | `Done` | `P8-T014`, `P8-T015`, `P8-T016` |
| Wave 2 / [P8-E06](../issues/phase-8/README.md#p8-e06) | [P8-T018](../issues/phase-8/P8-T018.md) | 8 处轮询统一收口、SSE 异常断流修复、`AssetViewer` Blob URL 泄漏与 20+ 处静默吞错治理 | `execution` | `Done` | `P8-T012`, `P8-T016` |
| Wave 3 / [P8-E07](../issues/phase-8/README.md#p8-e07) | [P8-T019](../issues/phase-8/P8-T019.md) | 编辑器、`kdoc-editor`、`kdoc-diff` 与 `kdoc-renderer` 击键/对齐/解析热路径优化 | `execution` | `Done` | `P8-T009`, `P8-T012` |
| Wave 3 / [P8-E07](../issues/phase-8/README.md#p8-e07) | [P8-T020](../issues/phase-8/P8-T020.md) | `site-renderer` `ManifestIndex` 预索引、前置 304、单导航树、按需 `.md`/payload 与 `apiRef` 对称修复 | `execution` | `Done` | `P8-T009`, `P8-T012` |
| Wave 3 / [P8-E07](../issues/phase-8/README.md#p8-e07) | [P8-T021](../issues/phase-8/P8-T021.md) | `admin-web` 路由懒加载拆包、Fixture 动态剥离、18/18 `DataTable` memo 生效与树/表虚拟滚动 | `execution` | `Done` | `P8-T016`, `P8-T017`, `P8-T019` |
| Wave 4 / [P8-E08](../issues/phase-8/README.md#p8-e08) | [P8-T022](../issues/phase-8/P8-T022.md) | Analytics 增量重算/分批写入与 30+ 幂等/会话/Outbox/Tombstone 历史表定期清理 | `execution` | `Done` | `P8-T011`, `P8-T015` |
| Wave 4 / [P8-E08](../issues/phase-8/README.md#p8-e08) | [P8-T023](../issues/phase-8/P8-T023.md) | 流式 Storage/Transfer、Meili 批写入与 Hybrid 召回修复、AI 翻译合批、Fencing Token 与 SSRF Transport 复用 | `execution` | `Done` | `P8-T011`, `P8-T015` |
| Wave 5 / [P8-E09](../issues/phase-8/README.md#p8-e09) | [P8-T024](../issues/phase-8/P8-T024.md) | 前 6 大巨型单体组件拆分、三套 Markdown 序列化器收口、空壳包处置与旧 Hash/硬编码清理 | `execution` | `Done` | `P8-T018`, `P8-T021` |
| Wave 5 / [P8-E09](../issues/phase-8/README.md#p8-e09) | [P8-T025](../issues/phase-8/P8-T025.md) | CLI/MCP 工具名与版本对齐、`tx.Exec`/JSON 吞错清理、`site-entrypoint` 事务化与基线文档同步 | `execution` | `Done` | `P8-T009`, `P8-T015`, `P8-T023` |
| Wave 5 / [P8-E09](../issues/phase-8/README.md#p8-e09) | [P8-T026](../issues/phase-8/P8-T026.md) | 大数据集（1,000+ 文档 / 50 空间 / 高并发）真实隔离全栈压力验收、10/10 根级门禁与 V1 发布就绪复判 | `execution` | `Done` | `P8-T020`, `P8-T021`, `P8-T022`, `P8-T023`, `P8-T024`, `P8-T025` |
| 复审收口 / [P8-E09](../issues/phase-8/README.md#p8-e09) | [P8-T027](../issues/phase-8/P8-T027.md) | 独立评审遗留项处置：升级迁移锁窗口、锁序与契约澄清、验收加固与修复后独立复审 | `execution` | `Done` | `P8-T026` |
| 治理收口 / [P8-E09](../issues/phase-8/README.md#p8-e09) | [P8-T028](../issues/phase-8/P8-T028.md) | 治理与验收遗留收口：认证域锁序、清理与检索 P1、T026 出口指标实测与工程收尾 | `execution` | `Done` | `P8-T027` |

---

## 3. 全量审计发现 → Issue 追踪矩阵

### 3.1 安全红线与读者端 OOM（P0）

| 审计编号 | 问题描述与关键锚点 | 归属 Issue |
|---|---|---|
| R-P0-1 | 受限站 401 HTML 泄露 `organizationId` 且 `handleOidcAuthorize` / `handlePasswordLogin` / `handleOrganizationSelection` 缺组织归属校验（`apps/site-renderer/src/lib/authGateway.ts:222-227,472-477,558-570,598-629`、`apps/site-renderer/src/lib/private.ts:224-233`） | `P8-T009` |
| R-P0-4 | Mermaid SVG 弱正则净化放行 `on*=`/`javascript:`/`<foreignObject>`/`<animate>`/`<use>` 且浏览器扩展路径直接 `.innerHTML`（`packages/kdoc-renderer/src/mermaid.ts:245-262,364-370,624`、`packages/kdoc-editor/src/core/mermaidNodeView.ts:378,393`） | `P8-T009` |
| W-P0-4 / B-P1-5 | 公开站 `/ai/ask` 限流可被 `X-Forwarded-For`/`anonymousSessionId` 100% 绕过，且 `SlidingWindowLimiter` 超 8192 项每次锁内 $O(N)$ 扫描（`backend/internal/core/ai_rag.go:670-683,1088-1109`、`backend/internal/ai/ratelimit.go:10,24-110`） | `P8-T009` |
| P1-9 (CLI) | `docfabric` 本地 `.avif`/`.gif` 转码直接拼 `inputPath` 进 `sips`/`avifdec`/`magick`/`ffmpeg` 导致参数/协议注入（`backend/cmd/docfabric/asset_upload.go:116-141,210-227`） | `P8-T009` |
| P1-8 (SR) | `sameOriginGateway` / `authGateway` 请求体读取缺流式上限且原样透传伪造 `x-forwarded-for`（`apps/site-renderer/src/lib/sameOriginGateway.ts:172,264,302-305`、`apps/site-renderer/src/lib/authGateway.ts:154-161`） | `P8-T009` |
| R-P0-2 | `RuntimeResolver.entries` 与 `PublicationMaterializer.memory` 无界 OOM + 全站二进制常驻堆 + `.cache` 永不 GC（`apps/site-renderer/src/lib/multiSiteCache.ts:237-280,473-798,881-891`） | `P8-T012` |

### 3.2 后端 Core、DB、Worker 与基础设施（P0 / P1）

| 审计编号 | 问题描述与关键锚点 | 归属 Issue |
|---|---|---|
| B-P0-1 | `projects.go:782,835` 对 `organizations` 加 `FOR UPDATE` 强迫同组织串行化 + 18 处重复查 `permission_generation` + 锁序隐患 | `P8-T010` |
| B-P1-1 | `server.go:30-106,273-276` 与 `config.go` 缺连接池上下限、`statement_timeout`/`lock_timeout`/`idle_in_transaction_session_timeout`、HTTP `IdleTimeout`/`MaxHeaderBytes`、gzip 压缩；`projects_http.go:1578-1580` 吞 500 日志、`server.go:71` 泄露内部错误原文 | `P8-T010` |
| B-P1-4 | `listProjectTransferJobs` 游标误用第 `limit+1` 项导致每页边界永久丢数据（`backend/internal/core/transfer_jobs.go:748-775`） | `P8-T010` |
| W-P0-8 | `transfer/source/loader.go:481-523` 导出吞错截断子树；`resolver.go:67-70` `ResolveDocumentRef` 跨 Locale 随机串台 | `P8-T010` |
| W-P0-4 (Manifest) / B-P2-2 | `reader_search.go:131-147`、`ai_rag.go:543-564`、`reader_project.go:88-96` 拉整份数十 MB `manifest` 仅读 `access.mode`；`search.go:457,919,1126-1131` 与 `reader_search.go:216,425,502-507` 字节切片截断破坏 UTF-8 中文摘要 | `P8-T010` |
| W-P0-1 | `Worker.ProcessOne`（`worker.go:131-191,266-269`）外层事务持连接 1，内层 `publication_builds.go`/`search_projection.go`/`reader_projection.go`/`transfer_import_jobs.go` 再借连接 2 致自死锁 | `P8-T011` |
| W-P0-2 | `webhook_deliveries.go:125-147,346-394` `Claim` 在 `WHERE` 中调 `pg_try_advisory_xact_lock` 且在事务内跑 10~60s 网络投递 | `P8-T011` |
| W-P0-3 | `ai_jobs.go:333-336,1212-1243` `RecoverStaleAIJobs` 无视 `available_at` 误杀正常排队/退避超 3 分钟的 AI 任务 | `P8-T011` |
| W-P0-5 | `search/meili.go:178-215` `EnsureAdminIndex`/`EnsureReaderIndex` 无缓存致每事件发 2 个阻塞 Settings 重建任务 | `P8-T011` |
| W-P0-7 | `worker/chunk_projection.go:388-596,634-638,671-755` 重试队列无 `SKIP LOCKED`/租约致多实例重复计费 Embedding，无实体锁乱序覆盖，入队失败吞错 | `P8-T011` |
| P1-7 / P1-8 (Worker) | `drawing_cleanup.go:150-165,259-282` 与 `transfer_cleanup.go:113-146` 事务内先物理删 S3；`webhook_expiry.go:177-187` 幂等键不含日期致延期后再临期永不通知 | `P8-T011` |
| B-P0-3 | `publication_public.go:58-198,237-259` 公共资源请求在事务内拉取解压 128MiB ZIP 且无 ETag/304 | `P8-T012`（初止血） + `P8-T015`（深改） |
| B-P1-2 | 数据库 12 处高频缺失索引（`documents(project_id,id)`、`projects(organization_id,id)`、`faqs`、`snippets`、`outbox_events`、`publication_activations`、`publication_builds`、`site_previews`、`document_annotation_mentions`、3 快照表 `expires_at` 等）+ `documents.go:621` 递归 CTE 漏 `n.space_id=$3` + 投影列缺失 | `P8-T013` |
| C-P0-1 | OpenAPI `0.98.0` → `0.99.0`：补 `/projects/{id}/counts`、`/organizations/{id}/counts`、`Space`/`Snippet`/`FaqCategory`/`Document` 扩展字段、33 个列表可选 `total`、筛选排序及轻量摘要模式 | `P8-T013` |
| B-P0-2 | 废除 17 张 `*_list_snapshots` 全量快照复制表，迁为 SQL 权限下推 + 无状态 Keyset 分页 | `P8-T014` |
| B-P0-4 / B-P0-5 / B-P0-6 / B-P1-3 | 消除 `publicationHistory`（循环解压 128MiB ZIP）、`projectGovernance`、`snippetReferences`、`getDocument`（全 Space 树加载）、`listFaqs`(1+5N)、`listApiDefinitions`(1+N)、`listDocumentAnnotationMentionCandidates`(1+6N)、`listProjectAnnotationInbox`、3 个回收站、`listPublications`/`project_analytics`、`createPublication`、`space_tree`、`mcp_admin` S3 读取、`transfer/source/Stats` 等全部 N+1；剩余 11 处 S3 I/O 移出 DB 事务；`projects_http.go:1679` 接入 GET `If-None-Match` 304 与不可变资源缓存头 | `P8-T015` |
| W-P0-6 / B-P1-6 / P1-7 | `analytics/retention.go:83-114,214-360` 单事务 360 组重算；`analytics/store.go` & `search/metrics.go` 同步单插；30+ `*_requests` 幂等表、`auth_sessions`、`oidc_login_states`、已处理 `outbox_events`、`faq_list_snapshots`（`faqs.go:380-388`）永不清理；`asset_cleanup.go:293-324` Tombstone 永不置终态；`ai/retention.go:74` & `webhook_deliveries.go:452-497` 非分批删除 | `P8-T022` |
| P1-1..P1-6, P1-11, P2-1..P2-3 (Infra) | `storage/client.go` 流式与超时池；`publication_builds.go` 降 512MiB 峰值与瞬时错退避；`meili.go` 分批增删与 `chunker.go` 复用单次解析 manifest；`search.go` 400-chunk 截断与海量 `NOT IN` 修复；`ai_jobs`/`transfer_jobs` Fencing Token、心跳与优雅停机；`kdoc_translate.go` 按块合批与断点入账；`ai/ssrf.go` 复用 Transport 补超时；`ai/rag.go` BM25 token 截断；`transfer` Zip Bomb 与 Typst 上限；`cmd/worker/main.go` 停机等待超时与空闲退避 | `P8-T023` |

### 3.3 `admin-web`、`site-renderer`、`packages/*` 与工程文档治理（P0 / P1 / P2）

| 审计编号 | 问题描述与关键锚点 | 归属 Issue |
|---|---|---|
| F-P0-2 (uncommitted) | 反转 `spaceService.ts:1335-1337` `listSpaces` 默认 `includeCounts=false, includeFolderCounts=false` 与收敛 4 处漏改调用方（`DocumentDeepLinkResolver.tsx:122`、`DuplicateDocumentModal.tsx:119`、`GenerateApiGuideModal.tsx:263`、`ApiDefinitionDetailView.tsx:306`）+ 收敛 `SpaceListView.tsx:338`、`ProjectOverviewView.tsx:292`、`SpaceWorkspaceView.tsx:460-545`、`adaptivePoll.ts:34-55` | `P8-T012` |
| F-P0-2 / P1-2 / P1-8 | `http.ts:1-67` 升级共享缓存/In-Flight 去重/标准 Problem+JSON；14+ Service 补 `AbortSignal`；修复 `documentService.ts:849-856` `loadSpacesFor` 失败 Promise 永久毒化；`ProjectAppShell` 与 `App.tsx` 接入 `/counts`；`OverviewService` + `OnboardingService` 共享缓存与懒计算 | `P8-T016` |
| F-P0-1 / F-P0-5 / P1-1 / P1-4 / P1-5 | `SnippetManagementView`(4N/802请求) / `snippetPickerModel`(N~2N无上限并发) / `SnippetEditorView`(重复双打) / `DocumentManagementView`(无防抖全量假分页) / `FaqManagementView`(limit=50全拉) / `SpaceListView` 接入服务端分页筛选与 300ms 防抖；`TeamsHub` 改组织成员接口并 memo `orgFilteredHub`；`DocumentDeepLinkResolver` 稳依赖定位；消灭 18+ 处 `limit=100/50` 静默截断；`ApiDefinitionDetailView` 并行化与竞态守卫 | `P8-T017` |
| P1-7..P1-9 / P2-13 (Web) | 8 处轮询（`PublicationBuildPanel`/`SitePreviewTab`/`TransferJobsDrawer`/`ProjectAppShell`/`DocumentReferencePicker`/`AssetViewer`/`AssetCleanupControl`/`OrganizationNotificationsView`）统一收口；`aiService.ts:183-614` SSE 断流报错与跨 chunk `\r\n` 修复；`AssetViewer.tsx:147-189` Blob URL 泄漏 + 3 处同步 `revokeObjectURL` + 12 处裸 `setTimeout`；20+ 处 `.catch(() => {})` 清理 | `P8-T018` |
| F-P0-3 / P1-4..P1-6 (Pkg) | `DocumentEditor` 解耦 `s.subscribe(refresh)`、`hasUnapprovedChanges` 引用缓存（消除 20× `canonicalJsonString`）、`draftRecovery` 防抖与 TTL、`autosave` 依赖、`previewHost` memo；`kdoc-editor` 去每次击键深拷贝+4 遍克隆、3 插件 `Plugin.state` 缓存、合并 `DocumentRefNodeView` 定时器、AI 流式节流；`kdoc-diff` 表格上限、$O(N\log N)$ LIS、块级 memo；`kdoc-renderer` `htmlParser` $O(N^2)$ 修复与 `highlight` 长度守卫 | `P8-T019` |
| R-P0-3 / P1-1..P1-3, P1-7 (SR) | `site-renderer` 构建 `ManifestIndex` 消除单页 8 次 O(Nav×Docs) 遍历；前置公开 HTML/图片/`/llms-full.txt` 304 判断；合并单导航树 DOM；`CopyMarkdownButton` 懒拉 `.md`；流式 `buildLlmsFullTxt`；受限站按路由按需拉 payload 与全请求超时；`KDocRenderer.astro` 补 `resolveApiRef`（剥离内部 ID）；`search.astro` 去重与页码窗口 | `P8-T020` |
| F-P0-4 / F-P0-6 / P2-11 | `App.tsx` / `WorkspaceSlot.tsx` 全面 `React.lazy`、`vite.config.ts` 拆 chunk、15,000+ 行 Fixture 动态 `import()` 剥离；全仓 **18/18** `DataTable` 稳定列与回调让 `React.memo` 100% 生效；`SpaceTreePanel` 与长表格虚拟滚动 | `P8-T021` |
| P2-1..P2-4 (Admin/Pkg) | 拆分前 6 大巨型单体组件；收口 `kdoc-renderer`/`kdoc-diff`/`transfer` 三套 Markdown 序列化器；明确 `packages/{kdoc-markdown,site-sdk,theme-default}` 处置；清理残余旧 `/project/${name}` Hash 路径、假团队/假人名与 `zh-CN` 硬编码 | `P8-T024` |
| P2-5..P2-7 (CLI/MCP/Docs) | 修复 `mcp_bridge.go` `adminWriteToolNames` 与 `upsert_faq_draft` 漂移、SSE 流式读取、`site_build`/`api_push` 100 页截断；`mcp_admin.go` `0.98.0` 版本号与读事务 `tx.Exec` 吞错；`site-entrypoint --primary` 事务化；`core/` `json` 吞错与无超时 `context.Background()` 清理；同步刷新 `AGENTS.md`、`STATE-ACCEPTANCE-MATRIX.md`、`STATUS.md` | `P8-T025` |
| P8-EXIT Release Readiness | 大规模压测固件（1,000+ 文档 / 50 空间 / 200 FAQ / 200 Snippet / 并发用户 / 公开与受限站点）、全仓 10/10 根门禁与 V1 发布就绪重评 | `P8-T026` |

---

## 4. 当前工作区 `codex/perf-bugfix` 未提交改动吸收清单

工作区当前共 **18 个已修改文件 + 2 个未跟踪文件**，本立项阶段**原封不动保留**，在 Wave 0 实施时按如下归属整理吸收：

- **归属 [P8-T010](../issues/phase-8/P8-T010.md) 吸收（4 个后端文件）**：
  1. `backend/internal/core/document_links.go`（保留 `ANY($1)` 批查，补全 Error 检查）
  2. `backend/internal/core/documents.go`（保留变体 `ANY($1)` 批查；补齐递归 CTE `n.space_id=$3`，为 Wave 1 彻底改造扫清障碍）
  3. `backend/internal/core/document_deletion.go`（保留批查；删除 `:1390-1423` 重复查库与补齐 `:1269-1344` 3×N 循环优化）
  4. `backend/internal/worker/chunk_projection.go`（`rows.Err()` 检查已准确，直接并入并联动 `P8-T011` 并发/锁修复）
- **归属 [P8-T012](../issues/phase-8/P8-T012.md) 吸收（14 个前端修改 + 2 个未跟踪文件）**：
  5. `apps/admin-web/src/services/spaceService.ts`（将 `includeCounts`/`includeFolderCounts` 默认值反转改为 `false`）
  6. `apps/admin-web/src/components/spaces/SpaceListView.tsx`（网格视图停止写死 `includeCounts: true`，或补齐树失败退避，修复与 `WorkspaceSlot` 传入稳定回调）
  7. `apps/admin-web/src/components/shell/ProjectAppShell.tsx`（保留 `includeCounts: false`，先加 `AbortSignal` 与页数守卫）
  8. `apps/admin-web/src/components/overview/ProjectOverviewView.tsx`（**回退无条件并发 `loadOnboarding()`**，改为延迟/懒加载）
  9. `apps/admin-web/src/components/spaces/SpaceWorkspaceView.tsx`（修复 `docsLoadedSpaceRef`/`permsLoadedSpaceRef` 失败与取消锁死、概览 Tab 更新 `stats`、回收站竞态与权限双打）
  10. `apps/admin-web/src/services/documentService.ts`（保留服务端参数透传，修复 `loadSpacesFor` 失败 Promise 毒化并接入 `signal`）
  11. `apps/admin-web/src/utils/adaptivePoll.ts`（保留退避逻辑，补 401/403/404 熔断与 `visibilitychange` 暂停）
  12. `apps/admin-web/src/tests/perf-bugfix-regressions.test.ts`（同步更新 `listSpaces` 默认值测试及新增 Wave 0 回归）
  13. `apps/admin-web/src/components/ai/GenerateApiGuideModal.tsx`、`GenerateFaqDraftsModal.tsx`、`VariantTranslationModal.tsx`、`Trash/DeleteDocumentModal.tsx`、`DocumentEditor.tsx`、`DocumentTable.tsx`、`SpaceFolderView.tsx`、`SpaceOverviewTab.tsx`（校验 `adaptivePoll` 接线并在 `P8-T012` / `P8-T019` / `P8-T021` 彻底接通 Memo 与击键解耦）。

---

## 5. 分阶段定量 SLA 与验收门禁

- **Wave 0 出口**：同组织 10 并发读不被单慢请求阻塞；`site-renderer` 内存上限稳定可控（爬虫扫 10,000 条 404 路径堆内存有界）；401 HTML 零 `organizationId`；Mermaid 拦截 `<foreignObject>`/`on*=`/`javascript:`；RAG 不可通过换 `XFF`/`anonSession` 绕过；18 个未提交文件归整入库且 `core:integration` + `test` + `lint` 全绿。
- **Wave 1 出口**：1,000 文档 / 50 空间项目下，`GET /projects/{id}/counts` < 30ms，`GET /projects/{id}/spaces` 含计数单请求 < 50ms，`GET /projects/{id}/documents?limit=50` 翻页零写事务且 < 50ms；17 张快照表彻底废除。
- **Wave 2 出口**：大项目基准（1,000 文档 / 50 空间 / 200 Snippet）下，总览页首屏请求 **82+ → ≤ 6**、空间网格页 **38+ → ≤ 3**、Snippet 列表页 **829 → ≤ 3**、组织跨页无截断、切页/StrictMode 零后台残留翻页。
- **Wave 3 出口**：5 万字长文档连续打字 P99 < 16ms（击键零全树深拷贝、零根组件同步重渲染）；`DataTable` 18/18 生效；`site-renderer` 单页 SSR 零重复读盘、`304` 在毫秒级命中；`admin-web` 登录首屏 JS 从 **5MB+ → < 400KB** 且剔除 211KB KaTeX CSS。
- **Wave 4 出口**：Analytics 保留任务按天独立短事务可线性扩展；30+ 历史表有上限不膨胀；Worker 1,000 文档构建/投影零自死锁、零超时死信、无 OOM。
- **Wave 5 出口**：全仓 10/10 根门禁绿灯、大模型压测报告落库、规则与 `STATUS.md` 一致，具备 V1 发布就绪重新复判资格。
- **出口指标核对与补全（2026-12-13，`P8-T027` / `P8-T028`）**：此前因 T026 数据集未包含而降级声明为「未验收」的 6 项出口指标已全数完成真栈/实测验证——Fencing 提交竞态与锁等待持续采样由 `P8-T027` 补测（[P8-T027 证据](../issues/evidence/P8-T027.md)）；RAG 限流真实网关 9,000-IP 压测、`DataTable` 运行期 render counter、25 页 `?demo=fixture` 无错巡检、Analytics 按天保留线性扩展与 30+ 历史表上限，以及 `P8-T023` 的 50MB+（56.01 MiB）构建与 S3 503 退避重试由 `P8-T028` 实测通过（[P8-T028 证据](../issues/evidence/P8-T028.md)）。口径背景详见 [P8-T026.md §9](../issues/evidence/P8-T026.md#9-独立评审口径修正2026-12-13)。

---

## 6. 执行纪律

- 所有新登记 Issue 保持未认领待调度状态；每次按用户调度认领单个/同 Wave 无冲突 Issue，先登记 Owner/基线再写代码。
- 严禁未经授权合并 `main`、push 远端、或删改与目标 Issue 无关的现有功能语义（必须严守 `AGENTS.md` 冻结产品语义）。

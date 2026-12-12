# 交接 — 下一任务 P8-T015（消除后端高频 N+1、S3 I/O 移出 DB 事务、GET 304 与不可变缓存）

- 交接生成时间：2026-12-12
- 交接来源：[P8-T014](../phase-8/P8-T014.md) 收口（Done / `self_review_passed`）
- 下一任务：[P8-T015](../phase-8/P8-T015.md)（Wave 1 / [P8-E05](../phase-8/README.md#p8-e05)，当前 `Planned` / `outline`，**未开工**）
- 当前分支：`codex/perf-bugfix`（本地，基于 `main` @ `2f5cdb67`；未 push、未合并 `main`）

## 1. 当前进度摘要

- Wave 0（`P8-T009`～`P8-T012`）与 Wave 1 的 `P8-T013`、`P8-T014` 均已 Done / `self_review_passed` 并本地提交；十项根门禁在 `P8-T014` 收口时全部 exit 0（[证据](../evidence/P8-T014.md)）。
- `P8-T014` 把 17 张 `*_list_snapshots` 表停用并迁为无状态签名 Keyset 分页（[ADR-073](../../adr/ADR-073-stateless-keyset-list-pagination.md)）；它只处理了分页机制与文档/空间列表的行表示批量加载，其余逐行组装的 N+1 全部留给 `P8-T015`。
- `P8-T013` 已交付迁移 `0007`（索引、`documents.updated_at`、`document_working_copies.has_unapproved_changes` 投影）与 OpenAPI `0.99.0`（含部分 GET 的 `If-None-Match` / `304` / 缓存头定义）。

## 2. 下一任务的目标与代码锚点

规格以 [P8-T015.md](../phase-8/P8-T015.md) 为准，开工时先把 Specification 从 `outline` 升为 `execution`。已勘察确认的事实：

- **`has_unapproved_changes` 投影可直接替换 TOAST 比较**。`backend/internal/core/documents.go`（`loadDocumentVariantMaps`）与 `space_tree.go`（`loadSpaceTreeInputsForSpaces`）各有一处 `w.body IS DISTINCT FROM dr.body`。投影由 `document_working_copies` 上的触发器维护；审批指针变化时，`0001` 的 `rotate_document_approval_context()`（`AFTER UPDATE OF approved_revision ON document_variants`）会轮换工作副本 `version` 并连带重算，因此审批后不会陈旧（2026-12-12 实库验证：审批后 `real=false / projection=false`）。
- **`getDocument` 现状**（`documents.go` 的 `document()`）：1 次 `project_id` 查询 + `loadProject` + `loadDocument` + 语种/已删语种 2 次 + 树放置 4 次，且树放置加载整个 Space 的全部节点。验收要求 ≤ 5 条且不随空间内文档数增长。放置语义（隐藏父节点上浮、可见兄弟稠密编号）必须继续由 `projectVisibleSpaceTree` 单一实现给出；可行的做法是只加载「祖先链 + 链上各节点的在先兄弟 + 在先隐藏文档的隐藏链后代」后喂给同一函数。
- **可复用的 T014 基础设施**：`readableDocumentPredicateSQL`、`spaceRolesCTE` / `spaceRolesByIDsCTE` / `visibleSpacesSQL`（均在 `backend/internal/core/counts.go`）；`loadSpaceTreePlacementsForSpaces`（`space_tree.go`）；集成测试侧的 `pgx` `QueryTracer` 语句记录器与 1,000 文档 / 50 空间固件在 `backend/internal/server/p8_t014_keyset_integration_test.go`。
- **S3 / 对象存储调用点**（`backend/internal/core`，共 11 处需移出 DB 事务）：`assets.go`、`asset_previews.go`、`publication_builds.go`、`site_previews.go`、`drawings.go`、`mermaid_cache.go`、`document_import.go`、`transfer_jobs.go`、`document_export.go`；另 `publication_public.go`、`publication_activation.go` 各有 1 处需核对是否已在事务外。`mcp_admin.go` 的只读 Markdown 导出不得下载 S3 字节。
- **HTTP 条件请求**：统一入口在 `backend/internal/core/projects_http.go`；契约里 `getPublicSitePublicationResource` 已有 `If-None-Match` / `304`，其余 GET 需要先确认 OpenAPI 是否已声明该请求头与 `304` 响应，未声明的属于契约扩展（需升版本、重跑 `pnpm codegen`、同步 `api/PROTOCOL.md`）。

## 3. 非目标与边界

- 不变更数据库表结构（只依赖 `0007` 已建成的索引与投影列）；不修改 Worker 队列模型。
- 不改 `admin-web` 组件（Wave 2 `P8-T016` / `P8-T017`）。
- 严禁未经授权合并 `main`、push 远端；只做本地提交。
- 不修改历史迁移 `0001`～`0006`。
- 遗留的测试容器（`docfabric-<task>-*`）可 `docker rm -f -v`；**不要**删除开发栈 `docfabric-dev-*` 与其他项目的栈（`airedge-*`、`redis7`、`postgres14_22`、`req-proto-*`）。
- 17 张快照表已停用但未物理删除，本任务不处理。

## 4. 环境与常用命令

- 所有 Go / 根目录 pnpm 命令带 `PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH" GOTOOLCHAIN=local`。
- 验证：`cd backend && go test ./internal/core/... ./internal/transfer/... ./internal/server/...`；`pnpm core:integration`、`pnpm lint`；收口前跑全部十项根门禁（toolchain:check、validate-contracts、codegen:check、db:smoke、db:constraints、go test、core:integration、test、lint、build）。
- `pnpm core:integration` 支持 `DOCFABRIC_PG_CONTAINER` 指向外部容器；测试名需进入 `scripts/core-integration.mjs` 的 `-run` 白名单；需要最后运行的用例用 `zzz…` 前缀文件名。

## 5. 可直接复制的下一会话启动提示词

```text
在 DocFabric 仓库分支 codex/perf-bugfix 上执行 Wave 1 末项 P8-T015（消除后端高频 N+1 SQL、将全部 S3 I/O 移出 DB 事务并支持 GET 304 与不可变缓存）。

先读：AGENTS.md → docs/README.md → docs/issues/registry.json 中 P8-T015 条目 → docs/issues/phase-8/P8-T015.md → 本交接文件 docs/issues/handoffs/P8-T015-next-session.md → docs/issues/evidence/P8-T014.md 与 docs/adr/ADR-073-stateless-keyset-list-pagination.md。

要求：
1. 开工前把 P8-T015.md 的 Specification 从 outline 升为 execution，在 registry.json 登记 Owner、In Progress 与基线提交（当前 HEAD）。
2. 按 P8-T015.md 的 Scope 全量实现：N+1 消除（getDocument ≤ 5 条 SQL 且不随空间文档数增长；listFaqs / listApiDefinitions / listDocumentAnnotationMentionCandidates / listSpaceTrash / listProjectFaqTrash 常数次 SQL；snippetReferences、publicationHistory、createPublication、mcp_admin、transfer Stats 等）；11 处 S3 I/O 移出 DB 事务；GET If-None-Match → 304 与不可变资源 Cache-Control。放置语义继续由 projectVisibleSpaceTree 单一实现给出；不改表结构、不改 Worker 队列模型、不改 admin-web。
3. 若需要新增 OpenAPI 的请求头/响应声明，按契约扩展流程升版本、重跑 pnpm codegen、同步 api/PROTOCOL.md 与 ADR。
4. 为每条验收标准写回归测试（SQL 条数断言、S3 阻塞 2 秒时无事务持有、mcp get_document/get_faq 的 S3 Get 为 0、匹配 ETag 返回 304），并跑全部十项根门禁。
5. 全部回复、计划、提交说明用简体中文；不展示完整思维链，需要时给 3–6 条中文推理摘要；实质性结论标注 1–5 置信度。
6. 完成后自审并注明「自审」，再标 Done：写 docs/issues/evidence/P8-T015.md、填 Execution Record、同步 registry.json 与阶段 README、STATUS.md 快照章节，并为下一候选任务生成交接文件。只做本地提交，严禁 push 或合并 main。
```

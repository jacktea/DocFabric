# P2-T087 下一会话交接文档 — Core 文档与单语种两级删除、子文档策略、强制解绑站点与空间回收站服务

- 生成时间：2026-11-26
- 前置完成任务：**P2-T086**（`Done` / `self_review_passed`，分支 `codex/content-deletion-trash`，见 [P2-T086](../phase-2/P2-T086.md) 与 [证据](../evidence/P2-T086.md)）
- 下一任务 **P2-T087** 维持 `Planned`（需用户授权转入 `In Progress` 后启动）。

---

## 1. 当前基线锚点（P2-T086 收口后）

- **契约与 Codegen**：
  - [api/openapi.yaml](../../../api/openapi.yaml) 已冻结 **OpenAPI `0.84.0` / 225 操作**（[api/PROTOCOL.md](../../../api/PROTOCOL.md) · [api/fixtures/cases.json](../../../api/fixtures/cases.json) 714 cases · [api/fixtures/protocol.json](../../../api/fixtures/protocol.json) 1651 条目）。
  - [api/events/change.schema.json](../../../api/events/change.schema.json) 与 [packages/search-projection-schema/manifest.json](../../../packages/search-projection-schema/manifest.json)、[backend/internal/search/classification.go](../../../backend/internal/search/classification.go) 已收录全部文档两级删除事件：`document-delete`、`document-restore`、`document-purge`、`document-variant-delete`、`document-variant-restore`、`document-variant-purge`。
  - [backend/internal/core/content_deletion_stubs.go](../../../backend/internal/core/content_deletion_stubs.go) 当前为 23 个新 `StrictServerInterface` 方法返回 `501 ErrNotImplemented`（`ListSpaceTrash`、`EmptySpaceTrash`、`GetDocumentDeletePreflight`、`DeleteDocument`、`RestoreDocument`、`PurgeDocument`、`DeleteDocumentVariant`、`RestoreDocumentVariant`、`PurgeDocumentVariant` 等）。
- **数据库迁移**：
  - [0063_content_deletion_and_trash.sql](../../../backend/migrations/0063_content_deletion_and_trash.sql)（63 迁移 / 130 表）已就位并由 `db:smoke` 与 `db:constraints` 双库验证：
    - `documents` 含 `deleted_at`、`deleted_by`、`deleted_from_parent_node_id`；`document_variants` 含 `deleted_at`、`deleted_by`；
    - 部分唯一索引 `documents_space_slug_active_key` 仅约束 `deleted_at IS NULL`；
    - 不可变触发器在 `TG_OP = 'DELETE'`、`docfabric.purge_confirmed = 'true'` 且实体/语种 `deleted_at IS NOT NULL` 时放行彻底删除；
    - `core_space_node_hierarchy` / `core_site_source_scope` / `core_site_navigation_shape` 拒绝已删文档引用；
    - `AFTER DELETE` 自动清理 `document_revisions` 的 `asset_content_references`。

## 2. P2-T087 核心目标与实现要点

按 [P2-T087](../phase-2/P2-T087.md)、[ADR-060](../../adr/ADR-060-content-deletion-trash-and-force-unbind.md) 与 [content-deletion-and-trash-plan.md](../../plans/content-deletion-and-trash-plan.md) §2 执行：

1. **文档软删除预检与执行（`getDocumentDeletePreflight` / `deleteDocument`）**：
   - 权限边界：`Document Editor+` 可预检并删除无站点绑定文档；涉及子节点 `cascade` 必须对全部受影响子文档均具权限，若存在无权/隐藏子文档则返回 `hasHiddenOrUnauthorizedDescendants: true` 并拦截 `cascade` 越权；仅当目标子树无活动站点绑定或调用方持有站点管理权限（Site Administrator / Project Administrator）时允许 `force: true`（`canForceUnbindSites: true`）。
   - 子文档策略：默认 `childrenStrategy = "promote"` 将直接子节点原地平级上移（填补被删文档原父节点与连续 `position`）；`"cascade"` 将可访问整棵子文档树同事务移入回收站，同时保留父子层级线索（`deleted_from_parent_node_id`）。
   - 站点强制解绑：存在活跃 `site_sources`（`subtree`）或 `site_navigation` 绑定时，默认返回 `409 NODE_IN_USE` + `bindings[]`；携带 `force: true` 且授权满足时，同事务内精确移除相关站点配置中对已删子树的引用并旋转对应站点草稿版本、`space_nodes` 重排且写入核心审计事件（**历史已发布 Publication 快照与线上站零破坏**）。
   - 移入回收站：`Documents` 移除对应 `space_nodes` 行并重排同级 `position`，记录 `deleted_at` / `deleted_by` / `deleted_from_parent_node_id`，保持原 `slug` 列可供活跃文档复用（部分唯一索引）；`If-Match` 缺失返回 `428 PRECONDITION_REQUIRED`，过时返回 `412 RESOURCE_CONFLICT`，已入回收站返回 `409 ALREADY_IN_TRASH`，Archived Space/Project 返回 `409 ARCHIVED`。
   - **彻底删除文档（`purgeDocument`）**：仅限 `deleted_at IS NOT NULL` + `If-Match` + `{ confirm: true }`；事务内显式执行 `SELECT set_config('docfabric.purge_confirmed', 'true', true)`，按 FK 依赖安全顺序清理请求/快照记录、草稿、审核决策、修订及主体行（触发资产引用释放），非回收站返回 `409 NOT_IN_TRASH`。

2. **文档单语种两级删除（`deleteDocumentVariant` / `restoreDocumentVariant` / `purgeDocumentVariant`）**：
   - `deleteDocumentVariant`：必须保证至少保留 1 个活跃语种，删除最后一个活跃语种返回 `409 LAST_ACTIVE_VARIANT`；需要强 `If-Match`；已入回收站语种返回 `409 ALREADY_IN_TRASH`。
   - `restoreDocumentVariant`：`deleted_at IS NULL` 返回 `409 NOT_IN_TRASH`；还原回活跃可编辑状态，`getDocument`/`Document.deletedVariants[]` 同步剔除与更新 ETag。
   - `purgeDocumentVariant`：`deleted_at IS NOT NULL` + `If-Match` + `{ confirm: true }`，同事务设置 `docfabric.purge_confirmed = 'true'` 仅清理该 `(document_id, locale)` 的工作副本/决策/修订。

3. **文档还原（`restoreDocument`）与空间回收站（`listSpaceTrash` / `emptySpaceTrash`）**：
   - `restoreDocument`：校验 `If-Match`、`deleted_at IS NOT NULL`（否则 `409 NOT_IN_TRASH`）、目标 `parentNodeId`（缺失或已删则回退 Space root 并返回 `restoredParentNodeId: null`）；若原 `slug` 已被活跃文档占用则自动分配新唯一 slug 并返回 `slugReallocated: true`。重建 `space_nodes` 插入行与连续 `position`。
   - `listSpaceTrash`：按 Space 权限过滤返回当前用户有权见到的回收站文档（`TrashedDocumentItem`）与单语种变体（`TrashedDocumentVariantItem`）。
   - `emptySpaceTrash`：要求 `{ confirm: true }`；事务设置 `docfabric.purge_confirmed = 'true'` 仅彻底删除当前用户具备完全权限的可编辑回收站条目，并如实统计 `purgedDocuments` / `purgedVariants` / `skippedCount`。

4. **集成测试与契约对齐**：
   - 从 [backend/internal/core/content_deletion_stubs.go](../../../backend/internal/core/content_deletion_stubs.go) 移出文档及空间回收站的 9 个方法并在独立实现文件中提供完整事务逻辑（**保留**其余 FAQ / API stubs 供 `P2-T088` 实现）。
   - 在 [backend/internal/server/](../../../backend/internal/server/) 新增 PostgreSQL + HTTP 全栈集成测试（`DOCFABRIC_CORE_INTEGRATION=1`）。
   - 检查 `GetDocument` 返回 `deletedVariants[]` 与 `ListSpaceDocuments` / 搜索投影排除 `deleted_at IS NOT NULL` 的行（**搜索/AI Worker 完整重构见 P2-T088，Core 读取侧须保证活跃接口绝不返回已软删文档或已软删语种**）。

## 3. 非目标边界

- 不在本任务中修改 FAQ 与 API 文档删除逻辑及 Worker Outbox / Search / AI 重构（归 [P2-T088](../phase-2/P2-T088.md)）。
- 不在本任务中实现 `apps/admin-web` 回收站界面与交互（归 `P2-T089`）。
- 禁止修改冻结迁移 `0001..0063_*.sql`（除非发现阻断缺陷并获授权）。

## 4. 下一会话启动提示词（可直接复制）

```text
请执行 P2-T087（Core 文档与单语种两级删除、子文档策略、强制解绑站点与空间回收站服务 / 依赖 P2-T086 已 Done）。粘贴本提示词即授权将 P2-T087 从 Planned 转入 In Progress，在分支 codex/content-deletion-trash 本地推进并本地提交（不 push）。

按 AGENTS.md 分层阅读协议加载：docs/issues/registry.json（P2-T087 条目）→ docs/issues/phase-2/P2-T087.md → docs/issues/handoffs/P2-T087-next-session.md → docs/adr/ADR-060-content-deletion-trash-and-force-unbind.md → docs/design/content-deletion-and-trash-spec.md → docs/plans/content-deletion-and-trash-plan.md §2 & §3。先在 registry.json 与 P2-T087.md Execution Record 登记认领（Owner、In Progress、基线 codex/content-deletion-trash@<HEAD>）。

环境前置要求：所有 Go / core:integration / validate-contracts / 根级 lint-test-build 命令均须显式前置 PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH" GOTOOLCHAIN=local。

核心实施范围：
1. 在 backend/internal/core/ 实现文档与单语种两级删除、空间回收站全部 9 个 OpenAPI 0.84.0 操作（替换 content_deletion_stubs.go 中对应方法，保留 FAQ/API 占位供 P2-T088 实现）：getDocumentDeletePreflight、deleteDocument（If-Match、promote/cascade、409 NODE_IN_USE + force 原子解绑站点、释放 slug 与摘除 space_nodes）、restoreDocument（原父节点 fallback 根 + restoredParentNodeId、slug 冲突重分配 + slugReallocated）、purgeDocument（confirm:true + docfabric.purge_confirmed='true' 彻底清理即使含历史修订）、deleteDocumentVariant（至少保留 1 个活跃语种否则 409 LAST_ACTIVE_VARIANT）、restoreDocumentVariant、purgeDocumentVariant、listSpaceTrash（权限过滤）、emptySpaceTrash（仅清理完全有权条目并返回 skippedCount）。
2. 确保现有文档查询（GetDocument 携带 deletedVariants、GetWorkingCopy/SaveWorkingCopy/Editorial 等拒绝已删语种或已删文档）严格隔离 deleted_at IS NOT NULL 记录，并写入 core.change.v1（document-delete/restore/purge、document-variant-*）与审计日志。
3. 在 backend/internal/server/ 补充 PostgreSQL + HTTP 集成测试，覆盖权限（Editor vs 无权子文档 cascade vs 无 Site 管理权 force 拒绝）、412/428/ALREADY_IN_TRASH/NOT_IN_TRASH/LAST_ACTIVE_VARIANT/NODE_IN_USE/ARCHIVED、promote vs cascade、force 解绑后历史 Publication 零破坏、restore 父节点回退与 slug 重分配、purge 与 emptySpaceTrash、孤儿 asset_content_references 释放及并发 ETag。
4. 运行全量门禁：cd backend && go test -count=1 ./...、DOCFABRIC_CORE_INTEGRATION=1 的目标集成测试、pnpm validate-contracts && pnpm codegen:check && pnpm lint && pnpm test && pnpm build（全部退出码 0）。完成后写 docs/issues/evidence/P2-T087.md、自审置 Done、为下一候选任务 P2-T088 生成交接文件并在本地提交。
```

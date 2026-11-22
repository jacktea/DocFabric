# P2-T074 下一会话交接提示词

> 用法：在新会话中整段粘贴分隔线以下的提示词即可开启任务。基线：`codex/space-unified-tree@9b9deb0`（已合并 `codex/site-runtime-delivery` 至本地 `main` 后切出，并完成 `P2-E18` 登记）。

---

执行 **P2-T074（空间统一树与复制/多语言契约收口、迁移 0059 与 Collection 退役，批次 P2-E18 / Phase 2 退出后增补）**。

按 `AGENTS.md` 与 `docs/README.md` 分层阅读协议加载：
1. `docs/issues/registry.json` 中的 `P2-T074` 条目；
2. `docs/issues/phase-2/P2-T074.md` 与 `docs/issues/phase-2/README.md#p2-e18`；
3. `docs/adr/ADR-056-space-unified-tree-and-authoring.md`、`docs/design/space-unified-tree-spec.md`、`docs/plans/space-unified-tree-plan.md`；
4. 契约与迁移上下文：`api/openapi.yaml`、`api/PROTOCOL.md`、`api/events/`、`backend/migrations/0001_core.sql`、`0008_collection_structure.sql`、`0017_site_sources.sql`、`0018_site_navigation.sql`、`0050_document_collection_slugs.sql`、`0058_navigation_nested_pages.sql`、`backend/migrations/manifest.json`。

先在 `docs/issues/registry.json` 与 `docs/issues/phase-2/P2-T074.md` 的 Execution Record 登记认领（Owner、状态 `In Progress`、基线 `codex/space-unified-tree@9b9deb0`）。继续在当前分支 `codex/space-unified-tree` 本地提交，**不要 push，不要自动开启 P2-T075**。

## 已拍板不可违背的产品与架构约束（ADR-056，勿重开讨论）

1. **彻底退役多对多 Collection**：删除 `collections`、`collection_documents`、`collection_create_requests`、`collection_list_snapshots` 四张表，及全部 Collection OpenAPI 路径/字段/过滤参数/`SiteSource(kind='collection')`/`SiteNavigationNode(kind='collection')`，不保留双轨兼容层。
2. **统一单父级空间树（`space_nodes`）**：
   - `kind IN ('folder', 'document')`；`folder` 新发 `f_` 短 ID（ADR-052）、持有 `name` 与同空间唯一可读 `slug`，不持有正文/审校/ACL；`document` 复用 `id = document_id` 并设 `UNIQUE(document_id)`，强制每篇文档在所属 Space 树中有且仅有一个节点；
   - **严格父子约束**：`folder` **仅允许**置于 Space 根（`parent_node_id IS NULL`）或其他 `folder` 之下，**禁止**将 `folder` 置于 `document` 之下（必须由数据库触发器 `core_space_node_hierarchy()` 在 SQL 层强制拦截）；`document` 可置于 Space 根、`folder` 之下或另一 `document` 之下；
   - 同 `(space_id, parent_node_id)` 下 `folder` 与 `document` 共享密集 1 基 `position` 混排，节点自带 `metadata_version` 支撑强 ETag / `If-Match`。
3. **三张 24h 幂等重放表**：`space_folder_create_requests`、`document_duplicate_requests`、`document_variant_create_requests`。
4. **OpenAPI 升级至 `0.79.0`**：
   - 新增：`GET /spaces/{spaceId}/tree`、`POST /spaces/{spaceId}/folders`、`PATCH /spaces/{spaceId}/nodes/{nodeId}`、`DELETE /spaces/{spaceId}/nodes/{folderId}`、`POST /documents/{documentId}/duplicate`（支持可选同项目 `targetSpaceId`）、`POST /documents/{documentId}/variants`；
   - 修订：`POST /spaces/{spaceId}/documents` 支持可选 `parentNodeId`/`position`；`Document` 读模型带 `parentNodeId`/`position`/`ancestorPath`；列表过滤用 `subtreeRootNodeId` 替换 `collectionId`；`SiteSource` 与 `SiteNavigationNode` 新增 `kind: "subtree"`（`spaceId` + `rootNodeId`）；
   - 新增问题码：`FOLDER_NOT_EMPTY`（409）、`NODE_IN_USE`（409）、`VARIANT_ALREADY_EXISTS`（409）；变更事件移除 `collection`/`collection_membership`，新增 `space_node`。
5. **存量升级无损（`0059_space_unified_tree.sql`）**：
   - 已有 `collections` 迁为 `kind='folder'`，已有 `documents` 优先挂入原 `is_primary=true` 或首个原归属（无则挂根），按 `(space_id, parent_node_id)` 重排密集 `position`；
   - `site_sources` 与 `site_navigation` 中 `kind='collection'` 原地重写为 `kind='subtree'` + `rootNodeId=collectionId`；
   - 替换 `core_site_source_scope()`、`core_site_navigation_shape()`、`core_capture_change()` 触发器并删除四张旧表；
   - 历史不可变 Publication（V1/V2）与 `apps/site-renderer` 零改动。

## 本任务边界与注意项

- 本项只交付**契约（OpenAPI `0.79.0` + 协议/事件文档 + 离线 fixtures）、数据库迁移 `0059`（含 `manifest.json` + `db:constraints` 覆盖）与 Go/TS codegen 同步**；
- 若 codegen 后导致现有引用旧 Collection 字段/方法的 Go 或 TS 代码出现编译断点，只做最小边界衔接（例如未实现的 T075/T076/T077 处理器暂以编译通过的受控 501/桩或明确标记承接，不得在本项越界提前实现 T075～T078 完整业务逻辑；先核查 `pnpm codegen:check` 与 `pnpm validate-contracts` 依赖哪些编译检查，保持仓库干净一致）。
- 重点在 `db:constraints` / 迁移测试中实测拦截：`folder` 置于 `document` 下、跨 Space 父节点、自引用、重复 `document_id`、`kind` 与字段互斥、以及 `0058 → 0059` 含多挂载存量数据的升级正确性。

## 验证与收尾

1. 在仓库根执行并记录实际命令、退出码与结果：
   - `pnpm validate-contracts`
   - `pnpm codegen:check`
   - `pnpm db:smoke`（覆盖空库与 0058→0059 存量升级）
   - `pnpm db:constraints`
2. 写入验证证据 `docs/issues/evidence/P2-T074.md`；
3. 按流程先标 `Review`，复核范围、差异、契约与证据后再标 `Done / self_review_passed`（注明自审），同步 `P2-T074.md` Execution Record、`registry.json`（同时将 `P2-T075` 推进为 `Ready`）及 `docs/issues/handoffs/P2-T075-next-session.md`，本地 commit，不 push。

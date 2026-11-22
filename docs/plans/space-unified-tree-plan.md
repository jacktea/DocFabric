# 知识空间统一树（左树右编）、文档复制与多语言工作流 — 实施计划

- 日期：2026-11-22
- 状态：**Completed / Done**（2026-11-22 批次 `P2-E18` 全部六项 `P2-T074`～`P2-T079` 已完成并经单独自审通过 `Done / self_review_passed`；联合验收证据见 [`docs/issues/evidence/P2-T079.md`](../issues/evidence/P2-T079.md)）
- 关联文档：[ADR-056](../adr/ADR-056-space-unified-tree-and-authoring.md) · [功能规格](../design/space-unified-tree-spec.md)
- 拟定批次：`P2-E18`（`P2-T074`～`P2-T079`，共 6 项，不重开已关闭的 Phase 1/2/3 历史 Gate）

---

## 1. 变更总览与依赖顺序

```text
P2-T074（合同 0.79.0 + 迁移 0059 + 退役 Collection + 生成物）
  ├──▶ P2-T075（Core 统一空间树服务：space_nodes CRUD / 移动排序 / 删空目录 / 受限掩码）
  │      └──▶ P2-T077（Site Sources & Site Navigation 子树化解析 + 快照构建适配）
  ├──▶ P2-T076（Core 复制文档 + 新增语言变体：duplicate / variants + 块 ID 重映射）
  └──▶ P2-T078（Admin-Web 侧栏重构 + 空间左树右编工作台 + 复制/多语言 + 全部文档降级 + 站点子树 UI）
         （依赖 P2-T075、P2-T076、P2-T077）
         └──▶ P2-T079（真实栈全链路联合验收：空库/存量升级 + 树/复制/多语言/子树发布 + 浏览器 1440/390 & axe）
```

---

## 2. 数据库迁移草案（`0059_space_unified_tree.sql`）

> 正式 SQL 在 `P2-T074` 实施并经过 `db:smoke` + `db:constraints` + 存量升级演练核对。核心结构如下：

### 2.1 新增表与约束
1. **`space_nodes`**：
   - `id core_id PRIMARY KEY`（Folder 新发 `f_...`，Document 固定为 `document_id`）
   - `space_id core_id NOT NULL REFERENCES spaces(id)`
   - `kind text NOT NULL CHECK (kind IN ('folder', 'document'))`
   - `parent_node_id core_id`（同空间自引用外键 `FOREIGN KEY (space_id, parent_node_id) REFERENCES space_nodes(space_id, id)`，`CHECK (parent_node_id IS NULL OR parent_node_id <> id)`；触发器 `core_space_node_hierarchy()` 强制 `kind = 'folder'` 时父节点若非 NULL 必须为 `kind = 'folder'`，禁止 Folder 置于 Document 下）
   - `position integer NOT NULL CHECK (position >= 1)`
   - `name text`、`slug text`（仅 `kind = 'folder'` 可非空，同空间 Folder Slug 唯一约束 + 合法字符校验）
   - `document_id core_id UNIQUE`（仅 `kind = 'document'` 非空且 `id = document_id`，外键 `(space_id, document_id) REFERENCES documents(space_id, id)`）
   - `metadata_version core_token NOT NULL`、`created_at timestamptz NOT NULL DEFAULT now()`
   - `UNIQUE (space_id, id)`
   - 索引：`(space_id, parent_node_id, position)`
2. **幂等重放表（24h 原子重放）**：
   - `space_folder_create_requests(principal_id, space_id, request_key)`
   - `document_duplicate_requests(principal_id, document_id, request_key)`
   - `document_variant_create_requests(principal_id, document_id, request_key)`

### 2.2 存量数据无损升级与旧表退役
1. 将现有 `collections` 行迁移进 `space_nodes`（`kind = 'folder'`，先置 `parent_node_id = NULL`，再按原 `parent_id` 回填父子关系，保留 `name`/`slug`/`position`/`metadata_version`）；
2. 将现有 `documents` 行迁移进 `space_nodes`（`id = d.id`, `kind = 'document'`, `document_id = d.id`）：
   - 优先挂接原 `collection_documents(is_primary = true)` 对应节点；
   - 次之按 `collection_id COLLATE "C"` 取首个原归属节点；
   - 无归属则 `parent_node_id = NULL`（Space 根）；
3. 对每个 `(space_id, parent_node_id)` 重新分配连续 1 基 `position`（Folder 在前、Document 在后，组内按原 `position`/`id COLLATE "C"` 确定性排序）；
4. 升级 `site_sources.sources`：将所有 `kind = 'collection'` 条目原地转换为 `kind = 'subtree'` + `rootNodeId = collectionId`（移除 `collectionId`）；
5. 升级 `site_navigation.nodes`：递归将所有 `kind = 'collection'` 节点原地转换为 `kind = 'subtree'` + `rootNodeId = collectionId`（移除 `collectionId`）；
6. 替换触发器 `core_site_source_scope()`、`core_site_navigation_shape()`、`core_capture_change()`；
7. 退役删除四张旧表：`DROP TABLE collection_documents; DROP TABLE collection_create_requests; DROP TABLE collection_list_snapshots; DROP TABLE collections;`。

---

## 3. OpenAPI 契约变更规划（`0.78.0` → `0.79.0`）

### 3.1 删除（Collection 退役）
- 路径：`GET/POST /spaces/{spaceId}/collections`、`GET/PATCH /collections/{collectionId}`；
- 字段与参数：`Document.collections`、`Document.primaryCollectionId`、`UpdateDocumentRequest.collectionIds`/`primaryCollectionId`、`listProjectDocuments`/`listSpaceDocuments` 的 `collectionId` 查询参数；
- 联合分支：`SiteSource(kind='collection')`、`SiteNavigationNode(kind='collection')`；
- 变更事件目标枚举：`collection`、`collection_membership` 退役（历史审计记录按普通 JSON 保留只读）。

### 3.2 新增与修订
- **空间统一树**：
  - `GET /spaces/{spaceId}/tree?locale={optional}` → 返回 `SpaceTreeResponse { spaceId, defaultLocale, nodes: SpaceTreeNode[], summary }`（含每节点 `nodeId`, `kind`, `parentNodeId`, `position`, `etag`；Folder 带 `name`/`slug`；Document 带 `documentId`/`slug`/`ownerUserId`/`variants` 摘要与按请求 `locale` 投影的 `displayTitle`/`missingRequestedLocale`/`editorialState`）；
  - `POST /spaces/{spaceId}/folders`（`Idempotency-Key`，body `{ name, slug?, parentNodeId?, position? }`）；
  - `PATCH /spaces/{spaceId}/nodes/{nodeId}`（强 `If-Match`，body `{ name?, slug?, parentNodeId?, position? }`）；
  - `DELETE /spaces/{spaceId}/nodes/{folderId}`（强 `If-Match`，仅空且未被站点引用的 Folder）；
- **Document 创建 / 元数据 / 列表**：
  - `POST /spaces/{spaceId}/documents` 新增可选 `parentNodeId`、`position`（移除 `collectionIds`/`primaryCollectionId`）；
  - `Document` 读模型新增 `parentNodeId`、`position`、`ancestorPath`（受限父文档按调用者权限掩码）；
  - `listProjectDocuments` / `listSpaceDocuments` 移除 `collectionId`，新增可选 `subtreeRootNodeId`（须指定 Space）；
- **复制与多语言**：
  - `POST /documents/{documentId}/duplicate`（`Idempotency-Key`）；
  - `POST /documents/{documentId}/variants`（`Idempotency-Key`）；
- **站点来源与导航**：
  - `SiteSource` 新增 `kind: "subtree"`（`spaceId` + `rootNodeId`）；
  - `SiteNavigationNode` 新增 `kind: "subtree"`（`spaceId` + `rootNodeId` + `children: null`）；
- **新增问题码**：`FOLDER_NOT_EMPTY`（409）、`NODE_IN_USE`（409）、`VARIANT_ALREADY_EXISTS`（409）。

---

## 4. 拟定 Issue 拆解（`P2-E18`）

| Issue ID | 标题 | 核心交付物 | 主要验证门禁 |
| --- | --- | --- | --- |
| **`P2-T074`** | 空间统一树与复制/多语言契约收口、迁移 `0059` 与 Collection 退役 | OpenAPI `0.79.0`、protocol fixtures、Go/TS codegen、迁移 `0059`、`db:smoke` / `db:constraints`、事件与搜索契约同步 | `pnpm validate-contracts`、`pnpm codegen:check`、`pnpm db:smoke`、`pnpm db:constraints`、升级库与空库双验 |
| **`P2-T075`** | Core 空间统一树服务与权限掩码 | `space_nodes` 树查询、Folder CRUD/删空校验、节点移动/混排并发（强 ETag + 兄弟令牌轮换 + 环检查 + 深度限制）、Document 创建落位、受限父节点上浮掩码、旧 Collection 服务与测试替换 | `go test` 集成测试覆盖全部树不变量、404/403/409/412/422/428、并发移动、受限掩码与事件审计配对 |
| **`P2-T076`** | Core 文档复制与新增语言变体 | `duplicateDocument`（含 KDoc 块 ID + 文内锚点重映射、跨/同空间、单/全语言、干净草稿重置、24h 幂等）与 `createDocumentVariant`（复制底稿/空白创建、409 重复保护、24h 幂等） | `go test` 集成测试覆盖重映射完整性、不继承修订与例外权限、重复语言 409、归档 409、并发幂等重放 |
| **`P2-T077`** | Site Sources 与 Site Navigation 子树化解析及快照构建 | `site_sources(kind='subtree')` 递归收集与去重、`site_navigation(kind='subtree')` 按层级展开/空目录剪枝/未批准父文档跳过/4 层深度限制、Folder 删除 `NODE_IN_USE` 联动、历史 Publication 零回归 | `core:integration` 全量通过（含 sources、navigation、publications、V1/V2 manifest 校验与回滚回归） |
| **`P2-T078`** | Admin-Web 侧栏重构、空间“左树右编”工作台、复制/多语言与站点子树 UI | ProjectSidebar 空间直达 +「全部文档」降级、`SpaceWorkspaceView`（左树右编、拖拽与键盘排序、未保存切换保护、Folder 目录视图、语言切换与 `+ 添加语言`、复制文档弹窗）、`SiteSourcesTab` / `SiteNavigationTab` 子树选择器、旧深链兼容 | `apps/admin-web` lint/test/build 全绿，覆盖组件单测、412 冲突恢复、受限只读态、键盘无障碍 |
| **`P2-T079`** | 真实栈全链路联合验收与存量升级演练 | 隔离 PostgreSQL/RustFS/Meilisearch + 真实 Core/Worker/Renderer + Chromium：验证空库与 0058→0059 存量升级、空间建树/嵌套/拖拽/键盘排序、复制文档与锚点跳转、新增语言与翻译发布回退、子树发布与 Reader 多层导航渲染、旧深链与治理定位回归、1440/390 与 axe 0 | 真实栈 E2E 全 PASS / 0 unverified + 根六项检查全 0 |

---

## 5. 已拍板边界结论（2026-11-22）

以下 4 项细节已由用户评审确认并冻结进 [ADR-056](../adr/ADR-056-space-unified-tree-and-authoring.md) 与 [Spec](../design/space-unified-tree-spec.md)：
1. **Folder 父级约束**：**不允许**将 `folder` 放入 `document` 之下；`folder` 仅允许位于 Space 根或其他 `folder` 下，`document` 可位于 Space 根、`folder` 下或另一 `document` 下（DB 触发器 + Core 422 `/parentNodeId` + UI 拖拽/菜单三层强制）。
2. **空间树写权限**：放开给 **Space 有效 `edit` 权限**（鉴权逻辑收口在独立策略函数内，未来如细化为目录治理权可单点调整）。
3. **删除 Folder 策略**：仅允许删除 **空且未被站点引用** 的 Folder（非空 `409 FOLDER_NOT_EMPTY`，站点引用中 `409 NODE_IN_USE`）。
4. **文档复制目标范围**：默认复制到当前空间同级位置，支持在同 Project 内选择其他可写 Space 作为目标空间。

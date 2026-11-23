# ADR-056 — 知识空间统一单父级树（Folder + Document）、空间左树右编与多语言/复制补齐（退役多对多 Collection）

- Status: **Accepted**（2026-11-22 用户确认全部四项细节：Folder 仅允许置于空间根或其他 Folder 之下、空间树写权暂放开给 Space 有效 `edit`、仅允许删除空且未被站点引用的 Folder、文档复制支持同空间及同项目其他可写空间；批次 `P2-E18` 已登记，逐项实现待授权）
- Date: 2026-11-22
- Scope: Knowledge Core 空间树模型（`space_nodes`）、多对多 Collection 彻底退役、Document 复制与多语言变体创建、Site Sources / Site Navigation 子树化、管理端空间左树右编工作台与侧栏信息架构
- Supersedes: [ADR-012](ADR-012-collection-structure-membership.md)（Collection structure and Document membership）
- Amends: [ADR-014](ADR-014-document-creation-management.md)、[ADR-021](ADR-021-content-source-resolution.md)、[ADR-022](ADR-022-publication-snapshot-generation.md)、[ADR-052](ADR-052-entity-id-readability-slugs.md)
- Upstream: [ADR-002](ADR-002-modular-monolith.md)、[ADR-003](ADR-003-publication-manifest.md)、[ADR-004](ADR-004-working-copy-revision.md)、[ADR-010](ADR-010-effective-permissions.md)、[ADR-011](ADR-011-space-lifecycle.md)、[ADR-016](ADR-016-exact-revision-review.md)、[ADR-055](ADR-055-author-centric-document-links-and-excerpts.md)

## Context

V1 原型与实现采用“独立文档管理页（Project 级平铺台账）+ 独立知识空间页（内含多对多 `Collection` / `collection_documents` + `Primary Collection`）”的双入口模式。实际体验暴露出四个结构性问题：

1. **信息架构与领域归属倒挂**：底层规则明确规定一篇 Document 必须且只能属于一个 Space，但侧栏把“文档”与“知识空间”并列拆开，用户写文档、调结构必须在两个菜单间反复跳转。
2. **多对多 Collection 心智过重**：为了支持“一篇文档同时挂在多个 Collection”，系统引入了 `Primary Collection`、次级归属、`Active Structure Context`、弱标记 occurrence、“移除归属 vs 归档文档”等重概念，远超日常写作直觉；而跨主题复用场景完全可以由 **文档复制（独立演进）**、**Snippet（局部块复用）** 与 **Site Navigation（读者端多入口编排）** 分别承担。
3. **缺少自然嵌套与纯目录共存的简单树**：作者习惯在知识库内左侧看树、右侧直接编辑，且支持“文件夹下放文档、文档下也可以直接放子文档”（区分仅作容器的 `folder` 与承载正文/审校的 `document`）。
4. **高频创作能力缺口**：现有 OpenAPI 缺少“复制文档（Duplicate）”与“为已有文档新增语言变体（Add Locale Variant）”两个正式写操作，导致单树下需要独立副本或多语言写作时无法闭环。

用户在 2026-11-22 讨论后确认以下方向：
1. 彻底退役多对多 `Collection`（不保留双轨兼容）；保留传统 `folder`（纯容器，无正文、无审校）与 `document`（有正文、多语言、审校），支持 `folder` 下放文档与文件夹、`document` 下直接放子文档，统一为单父级树；
2. 侧栏以知识空间为一级主入口，进入空间即“左树右编”一体化工作台；原“文档”菜单降级为次级聚合列表（「全部文档」），保留跨空间查找与待办筛选，不再作为主维护入口；
3. 顺带补齐「复制文档」与「新增语言变体」两项正式能力。

## Decision

### 1. 统一单父级空间树（`space_nodes`）

在每个 `Space` 内引入单一树结构表 `space_nodes`，取代 `collections` 与 `collection_documents`：

- **节点类型（`kind`）**：
  - `folder`：纯组织容器（`id` 前缀 `f_`，继承 [ADR-052](ADR-052-entity-id-readability-slugs.md) 短 ID 规则），持有 `name`（必填）与可选同空间唯一 `slug`；**不持有** KDoc 正文、Locale 变体、WorkingCopy、Revision、Editorial 状态或 ACL。
  - `document`：文档节点（`id = document_id`，前缀 `d_`，`document_id` 唯一外键指向 `documents(space_id, id)`）；标题与编校态来自对应 `Document` / `DocumentVariant`，自身不重复存储 `name`/`slug`。
- **单父级与混排不变量**：
  - 每个节点最多一个父节点 `parent_node_id`（`NULL` 表示 Space 根；外键 `(space_id, parent_node_id) REFERENCES space_nodes(space_id, id)` 强制同 Space）。
  - `UNIQUE (document_id)` 与事务内创建约束确保：**每篇 Document 在其所属 Space 的树中有且仅有一个节点**，永不出现多挂载、`Primary Collection` 或脱离树的孤立文档。
  - 同一 `(space_id, parent_node_id)` 下的兄弟节点共享密集 1 基 `position`（`1..N`），允许 `folder` 与 `document` 自由混排。
  - **父子允许关系（严格约束）**：
    - `folder` **仅允许**置于 Space 根（`parent_node_id IS NULL`）或其他 `folder` 之下，**禁止**将 `folder` 置于 `document` 之下（数据库触发器/约束、Core API 422 `/parentNodeId` 与 UI 拖拽/菜单三层强制）；
    - `document` 允许置于 Space 根、`folder` 之下或另一 `document` 之下；
    - 移动时在行锁串行事务内沿父链检查自引用与后代成环，违规返回 422 `/parentNodeId`。
  - **最大深度与规模护栏**：单 Space 树深度上限暂定 10 层（防极端嵌套与递归退化，可配置），环检查在行锁串行事务内执行。
- **并发控制与排序重排**：
  - 每个节点持有 `metadata_version` 参与强 `ETag` / `If-Match`（428/400/412）。
  - 移动/排序/重命名统一经 `PATCH /spaces/{spaceId}/nodes/{nodeId}`（`{ name?, slug?, parentNodeId?, position? }`），在 `loadProject(FOR UPDATE) + loadSpace(FOR UPDATE)` 锁序下串行重排受影响的 1～2 个兄弟组，并轮换所有 `parent_node_id` 或 `position` 发生变化的节点 `metadata_version`。仅改 `folder` 的 `name`/`slug` 不触碰兄弟节点令牌。
- **文件夹删除边界**：
  - 提供 `DELETE /spaces/{spaceId}/nodes/{folderId}`（强 `If-Match`），仅允许删除 `kind = 'folder'`：
    - 若存在子节点：拒绝 `409 FOLDER_NOT_EMPTY`（禁止静默级联删除文档）；
    - 若仍被任何同项目 `site_sources` 或 `site_navigation` 引用：拒绝 `409 NODE_IN_USE`（提示先调整站点配置）；
    - 不允许通过节点删除接口删除 `document` 节点（文档仍遵循编校归档生命周期，不提供永久删除）。
- **文档归档与树解耦**：
  - 文档的按 Locale 归档（ADR-016）只冻结对应语言变体的编校与发布资格，**不删除该 `space_nodes` 节点，也不级联归档其子文档**；子文档可继续编辑或拖拽移出。

### 2. 权限边界（改进 ADR-012 的可操作性）

- **结构不产生 ACL**：`folder` 与父 `document` 均**不是**权限边界，也不形成文档间权限继承；有效权限继续严格遵循 [ADR-010](ADR-010-effective-permissions.md) / [ADR-039](ADR-039-team-inherited-authorization.md)（Organization → Project → Space → 可选 Document 例外）。
- **写权限对齐日常写作（后续可按需独立调整）**：
  - 创建/重命名/移动/排序/删除 `folder`：当前需要目标 Space 有效 `edit` 权限（原 ADR-012 仅允许 Project administrator 导致空间编辑者无法整理自己的目录；鉴权检查收口在独立策略函数内，未来如细化为目录治理权可单点调整）；
  - 移动/重排 `document` 节点：需要目标 Space 有效 `edit` 权限 **且** 该文档有效 `edit` 权限；
  - Project 或 Space 归档后，一切树结构写操作返回 `409 ARCHIVED`。
- **受限文档的树投影掩码**：
  - 读取 `GET /spaces/{spaceId}/tree` 需要 Space 有效 `read` 权限（受限不可见 Space 返回同形 404）。
  - 对调用者不可读的 `document` 节点在树读模型中完全剔除，不泄露其 ID、标题或计数；若某可读子文档的父文档对当前调用者不可读（`custom` 例外场景），该子文档在本次读响应中**自动提升挂接到最近的可见祖先节点（或 Space 根）**，并保持相对顺序。

### 3. 多对多 Collection 彻底退役

删除而非保留双轨兼容：

- **数据库迁移（`0059_space_unified_tree.sql`）**：
  - 新增 `space_nodes`、`space_folder_create_requests`、`document_duplicate_requests`、`document_variant_create_requests`；
  - 迁移/清理策略见 §8（开发库中已有 `documents` 自动回填为 Space 根或按清理脚本转换；随后 `DROP TABLE collection_documents, collection_create_requests, collection_list_snapshots, collections`）；
  - 更新 `core_site_source_scope()`、`core_site_navigation_shape()`、`core_capture_change()` 触发器，移除 `collection` / `collection_membership` 分支，加入 `space_node` 事件目标。
- **OpenAPI 契约（升级至 `0.79.0`）**：
  - 删除：`listCollections`、`createCollection`、`getCollection`、`updateCollection`、Document `collections`/`primaryCollectionId` 字段与 `PATCH /documents/{documentId}` 的 membership 字段、列表查询参数 `collectionId`；
  - 新增：
    - `GET /spaces/{spaceId}/tree`（按权返回完整空间树与摘要状态，用于左树右编与站点选择器；附带树内各文档按可选 `locale` 投影的标题/未译标识/编校态）；
    - `POST /spaces/{spaceId}/folders`（`Idempotency-Key` 24h 幂等重放，创建 `folder`）；
    - `PATCH /spaces/{spaceId}/nodes/{nodeId}`（强 `If-Match`，重命名 `folder`、修改 `folder.slug`、移动/重排任意 `folder`/`document` 节点）；
    - `DELETE /spaces/{spaceId}/nodes/{folderId}`（强 `If-Match`，删除空且未被站点引用的 `folder`）；
    - `POST /spaces/{spaceId}/documents` 增加可选 `parentNodeId`、`position`（缺省追加至 Space 根末尾）；
    - `POST /documents/{documentId}/duplicate`（见 §4）；
    - `POST /documents/{documentId}/variants`（见 §5）；
  - `listProjectDocuments` / `listSpaceDocuments` 保留（供次级「全部文档」聚合台账与后台查询使用），移除 `collectionId` 筛选，新增可选 `subtreeRootNodeId`（须同时确定 Space）。

### 4. 复制文档（`POST /documents/{documentId}/duplicate`）

补齐“需要独立副本时直接复制”的正式能力，替代多对多挂载的副本误用：

- **请求协议**：必填 `Idempotency-Key`（24h 原子重放）；Body `{ targetSpaceId?, parentNodeId?, position?, title?, localeMode?: "all" | "single", sourceLocale?, copyGovernanceOwner?: boolean }`。
- **权限与归档**：要求调用者对源 Document 具有有效 `read`、对目标 Space（缺省为源文档同 Space，若指定 `targetSpaceId` 须同 Project）具有有效 `edit`；目标 Project/Space 归档返回 `409 ARCHIVED`。
- **复制内容与干净重置**：
  - 创建全新的 `documentId`（`d_...`）、重新生成同空间唯一 `slug`（如 `foo-copy` / `foo-copy-2`）以及全新的 `space_nodes` 节点；
  - 按 `localeMode`（默认 `"all"`，或 `"single"` + `sourceLocale`）克隆对应语言的当前 `WorkingCopy` 作为新文档的初始 `draft` WorkingCopy；单语言或指定 `title` 时覆写标题，否则在原标题后追加 `（副本）`（或由前端显式传入）；
  - **KDoc 块 ID 确定性重映射**：遍历复制的正文 KDoc，为每个块生成全新短块 ID（`b_...`），同时重映射同文档内的 `#oldBlockId` 锚点链接与 `documentLink` 的 `occurrenceId`，避免与源文档块 ID 碰撞且保持文内章节跳转有效；
  - **绝不复制**：历史 `Revisions`、`editorial_decisions`、`approved_revision`、`review_revision`、`document_grants`（文档级权限例外）、复审/过期治理日期；新文档全部语言统一从干净的 `draft` 起步。

### 5. 新增语言变体（`POST /documents/{documentId}/variants`）

保持并完善“一份文档身份 + 多语言变体（`DocumentVariant`）”的国际化模型：

- **请求协议**：必填 `Idempotency-Key`（24h 原子重放）；Body `{ locale, copyFromLocale?, title?, audience?, applicableProductVersionIds?, body? }`。
- **权限与校验**：要求对 Document 具有有效 `edit` 权限且 Project/Space 未归档；`locale` 必须符合 `core_locale` 且该文档尚未存在此语言（已存在返回 `409 VARIANT_ALREADY_EXISTS`）。
- **两种初始化模式**：
  - **从已有语言复制底稿（推荐默认）**：传入 `copyFromLocale`（须已存在于本 Document），可选 `copyBasis: "working_copy" | "approved_revision"`（默认 `working_copy`）；服务端克隆该基准的 `title`、`audience`、`applicableProductVersionIds` 与 `body`（保持块 ID 或生成合法 KDoc V1）作为新语言的初始 `WorkingCopy`（显式传入的 `title` 可覆盖）；
  - **空白创建**：不传 `copyFromLocale`，按必填字段创建空白 `WorkingCopy`（与 `createDocument` 一致的 KDoc 校验与产品版本初始化语义）。
- **副作用**：同事务插入 `document_variants`（`editorial_state = 'draft'`）与 `document_working_copies`，轮换 `documents.metadata_version`，发出 `core.change.v1` + 审计；不影响其他语言变体、既有 Revision 或已激活 Publication。

### 6. 站点内容来源（`site_sources`）与站点导航（`site_navigation`）子树化

修订 [ADR-021](ADR-021-content-source-resolution.md) 与 [ADR-022](ADR-022-publication-snapshot-generation.md)：

- **Site Sources**：
  - 种类从 `space | collection`（及 FAQ/API）变为 **`space | subtree`**（`{ kind: "subtree", label, spaceId, rootNodeId }`），`rootNodeId` 可指向同项目指定 Space 内的任意 `folder` 或 `document`；
  - 解析时以 `WITH RECURSIVE` 从 `rootNodeId` 向下收集所有 `kind = 'document'` 节点（若 `rootNodeId` 本身是 `document`，包含其自身）；
  - 与 `space` 来源或其他 `subtree` 来源重叠时，继续按 `documentId` 集合去重（`rawReferences` vs `dedupedCandidates` 语义保持不变）；
  - 归档 Space 排除、Locale `hide`/`fallback` 策略、版本过滤、Audience 风险确认均原样沿用。
- **Site Navigation**：
  - 节点种类从 `group | page | collection` 变为 **`group | page | subtree`**（`{ kind: "subtree", nodeId, label, route, spaceId, rootNodeId, children: null }`）；
  - 构建快照时，`subtree` 节点动态展开 `rootNodeId` 下在本次 Publication 可见集合内的文档树，**按 Space 树的真实层级与 `position` 顺序展开**：
    - 子树内的 `folder` 展开为 `group` 导航节点（若其下无任何本次可见文档，自动剪枝不生成空分组）；
    - 子树内的 `document` 展开为 `page` 导航节点，并沿用 `P3-T037` 的嵌套 `children[]` 承载其下可见子文档；
    - 若某父文档本次未进入可见集合（如草稿/归档/无批准译文）但其子文档可见，子文档自动上浮挂接到最近可见父级，不阻塞构建；
    - 超过站点导航最大深度（4 层）的深层节点按深度上限拍平至第 4 层并按先序保序。
- **历史 Publication 与 Reader 零破坏**：
  - 既有已生成的 Publication Manifest（V1/V2）完全不可变，不包含运行时 `collectionId` 依赖，`apps/site-renderer` 继续原样读取与回滚，**无需修改 Reader 协议**。

### 7. 管理端信息架构与“空间左树右编”交互

修订 [decisions.md](file:///Users/xiaogang/github/jacktea/DocFabric/docs/design/decisions.md) §3、§10～12 与 [document-management-v1.md](file:///Users/xiaogang/github/jacktea/DocFabric/docs/design/screens/document-management-v1.md)、[document-editor-v2.md](file:///Users/xiaogang/github/jacktea/DocFabric/docs/design/screens/document-editor-v2.md)：

- **左侧栏（Project Sidebar）**：
  - **知识空间** 升格为核心一级内容入口：直接展示当前项目可见知识空间列表（支持点击直达对应空间工作台 + 「全部空间 / 新建空间」入口）；
  - 原“文档”菜单改名为 **「全部文档」** 并降级为次级聚合列表（位于内容资产区末尾或次级分组），保留跨空间搜索、按 Space/状态/负责人/语言/版本/受众筛选、Saved Views 与批量维护；移除 Collection 筛选，点击文档行直接跳转进入其所属知识空间的左树右编工作台。
- **知识空间一体化工作台（Space Workspace）**：
  - 进入具体 Space 后默认呈现 **左树右编**（不再默认落在静态概览页，也不再将“内容结构”与“文档编辑器”割裂成两个页面）：
    - 左侧（可收起/小屏抽屉）：统一空间树（`folder` + `document`），支持搜索、新建文档/子文档、新建文件夹、拖拽与键盘重排/移动、复制文档、删除空文件夹、按当前选中语言显示标题与未译徽标；
    - 右侧主工作区：选中 `document` 直接呈现编辑器/审校视图（头部集成语言切换与 `+ 添加语言` 入口），选中 `folder` 呈现该目录的子项清单与快捷新建入口；
    - 空间「概览 / 权限 / 设置」收为空间顶部轻量切换或管理抽屉，不打断写作心流。
  - 保留旧文档深链路由（`#/projects/{projectId}/documents/{documentId}`）的兼容解析：自动定位其所属 `spaceId` 并打开该空间的左树右编工作台，保证搜索命中、内容治理定位（`P8-T008`）、站内文档链接跳转全部无缝衔接。

### 8. 数据迁移与清理策略

因开发/存量库可能存在旧 `collections`、`collection_documents`、`site_sources(kind='collection')` 与 `site_navigation(kind='collection')`：

1. **向前迁移 `0059_space_unified_tree.sql`（升级兼容存量数据，不丢文档）**：
   - 将每个现有 `collections` 行转为同 `space_id`、`kind = 'folder'` 的 `space_nodes` 行（保留原 `name`、`slug`、`parent_id`、`position`，ID 保持 `core_id` 兼容或保留原 ID 以零断裂衔接，新建文件夹一律发 `f_` 短 ID）；
   - 将每个现有 `documents` 行转为 `kind = 'document'` 的 `space_nodes` 行（`id = document.id`）：若原有关联 `is_primary = true` 的 collection，则挂在该 folder 下；否则若有任一 `collection_documents` 记录，按确定性 `collection_id COLLATE "C"` 取第一条挂入；无归属则置于 Space 根；每组 `(space_id, parent_node_id)` 重排密集 `position`；
   - 自动将 `site_sources` 中 `kind = 'collection'` 重写为 `kind = 'subtree', rootNodeId = collectionId`（移除 `collectionId`）；自动将 `site_navigation` 中 `kind = 'collection'` 重写为 `kind = 'subtree', rootNodeId = collectionId`；
   - 随后删除 `collection_documents`、`collection_create_requests`、`collection_list_snapshots`、`collections` 四张表，并替换触发器。
2. **可选干净清理**：若用户决定开发库直接清库重建，空库执行 `0001..0059` 同样直接落地终态结构，无历史包袱。

## Consequences

- **正面**：
  - 彻底消除“文档管理”与“知识空间”双入口割裂，实现飞书/语雀式的“空间内左树右编”顺畅体验；
  - 消灭多对多 membership、Primary Collection、Active Context 等高理解成本概念，数据库以唯一约束直接保证单树不变量；
  - `folder`（纯容器）与 `document`（有正文、可嵌套子文档）清晰分工，兼顾“纯分组”与“文档下放文档”两种习惯；
  - 补齐复制文档与新增语言变体，使内容复用与多语言协作形成完整闭环；
  - 历史不可变 Publication 与 Reader 零破坏。
- **代价与风险**：
  - 属于跨契约/后端/前端的系统性重构（OpenAPI、Core 树服务、Site Sources/Navigation 解析、Admin-Web 侧栏与空间工作台及集成测试均需同步改造）；
  - 彻底退役 Collection 端点与字段属于不向后兼容的 API 收缩（与 `P3-E09` 退役跨站点引用同理，符合当前尚未对外公开 API 客户的阶段策略）；
  - 左树右编需要妥善处理未保存草稿切换保护（dirty guard）、并发重排 412 恢复、以及受限父文档的树投影掩码。

## Alternatives Considered

1. **仅前端隐藏多对多 Collection，后端继续保留 `collection_documents`**：虽省去后端迁移，但无法支持“文档下直接放子文档”，也无法把 `folder` 与 `document` 混排在同一棵树中，最终仍要维护两套心智。否决。
2. **彻底去掉 `folder`，只保留纯 `document` 树**：部分场景确实需要无正文、无需审校的纯目录分组；用户明确提出保留传统 `folder` 与文档嵌套共存。采用统一 `space_nodes(kind IN ('folder','document'))`。
3. **仅允许 `folder` 放 `document`，不允许 `document` 下放 `document`**：违背用户确认的飞书式体验，无法自然形成章节概览页。否决。
4. **不同语言拆成不同 Document 节点**：会破坏读者端同页语言切换、缺失翻译检测与回退规则，且树结构被迫按语言重复维护。坚持保留“一文档多 Locale 变体”并补齐新增语言接口。

## Follow-ups（拟定批次 `P2-E18`）

详见 [实施计划](../plans/space-unified-tree-plan.md) 与 [功能规格](../design/space-unified-tree-spec.md)：
- `P2-T074`：合同收口、迁移 `0059`、Collection 退役与生成物更新
- `P2-T075`：Core 空间统一树服务（`space_nodes` CRUD/移动/排序/删空目录/受限掩码）
- `P2-T076`：Core 文档复制与新增语言变体（`duplicate` / `variants`）
- `P2-T077`：Site Sources & Site Navigation 子树化解析与快照构建适配
- `P2-T078`：Admin-Web 侧栏重构、空间“左树右编”工作台、复制/多语言交互与「全部文档」降级
- `P2-T079`：真实栈全链路联合验收（空库 + 存量升级、树拖拽/键盘/冲突、复制、多语言、子树发布与 Reader 回归）

## Addendum 2026-11-23 — 侧栏入口与目录树开关位置修订

经用户实测复核，对 §7 管理端交互作两项局部修订（零契约与数据模型变更）：
1. 左侧边栏「知识空间」由平铺活跃空间列表收拢为单菜单入口（带计数徽标），点击进入空间列表管理页，再点击列表项进入具体空间的左树右编工作台；
2. 空间工作台内「收起/展开目录树」开关由页头右上角移至右侧主工作区顶部条最左端（紧邻目录树分割线及编辑器 `撤销/重做` 左侧），折叠/展开原地触发。

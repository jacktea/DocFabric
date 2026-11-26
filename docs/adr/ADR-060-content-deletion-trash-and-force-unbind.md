# ADR-060 — 内容两级删除（回收站 → 彻底删除）、单语种移除与站点强制解绑（Document / FAQ / API）

- Status: **Accepted**（2026-11-26 用户确认四项设计细节及跨资产范围：支持 Document、FAQ、API 文档两级删除，一级进回收站、二级彻底删除/清空回收站（不限是否含历史修订）；Document 与 FAQ 支持单语种删除；文档子节点默认上移/可选级联；站点显式引用默认拦截 409 并提供强制解绑选项；轻量编辑权；并确认基于 `codex/phase-9-ai` 新建 `codex/content-deletion-trash` 优先实施，完成后合并回 `codex/phase-9-ai`，Phase 9 阶段 B `P9-E04` 顺延）
- Date: 2026-11-26
- Scope: Document（含 `DocumentVariant`）、FAQ（含 `FaqVariant`）、API Definition 的两级删除与回收站、`space_nodes` 脱离与归位、Slug 部分唯一释放、站点显式绑定原子强制解绑、受控不可变修订清理与历史发布零破坏
- Amends: [ADR-004](ADR-004-working-copy-revision.md)、[ADR-014](ADR-014-document-creation-management.md)、[ADR-016](ADR-016-exact-revision-review.md)、[ADR-017](ADR-017-asset-versions.md)、[ADR-032](ADR-032-project-faq-editorial.md)、[ADR-035](ADR-035-api-definitions-and-immutable-revisions.md)、[ADR-038](ADR-038-api-publication-payload.md)、[ADR-052](ADR-052-entity-id-readability-slugs.md)、[ADR-056](ADR-056-space-unified-tree-and-authoring.md)
- Upstream: [ADR-003](ADR-003-publication-manifest.md)、[ADR-005](ADR-005-search-projection.md)、[ADR-010](ADR-010-effective-permissions.md)、[ADR-019](ADR-019-core-change-events-audit.md)、[ADR-030](ADR-030-search-projection-isolation.md)、[ADR-055](ADR-055-author-centric-document-links-and-excerpts.md)

## Context

在既有 V1 与 [ADR-056](ADR-056-space-unified-tree-and-authoring.md) 空间统一树模型下，知识库内容只有按语种/实体的不可逆「归档（Archive）」，缺少面向日常维护的「删除」能力：

1. **文档树与台账长期污染**：建错、测试或废弃的文档即便全部语种归档，仍永久停留在 `space_nodes` 树中无法移除，导致其所在的父目录永远报 `FOLDER_NOT_EMPTY` 无法删除，且 `(space_id, slug)` 被永久占死；
2. **多语种无法移除或推倒重来**：Document 与 FAQ 建错语种（或某语种废弃、翻译失败）后，只能归档成永久死标签留在语言列表中，无法移除，也无法重新创建同语种（触发 `409 VARIANT_ALREADY_EXISTS`）；
3. **FAQ 与 API 文档对称缺口**：FAQ 与 API Definition 同样只能归档而无法从默认管理视图删除，API `(project_id, slug)` 归档后亦无法释放复用；
4. **外部引用解耦已成熟**：[ADR-003](ADR-003-publication-manifest.md) 保证已激活与历史 Publication 制品完全自包含、Reader 运行时不读 Core 源表；[ADR-055](ADR-055-author-centric-document-links-and-excerpts.md) 已将文档间 `documentLink` / `documentRef` 改为构建期降级而不阻断构建，历史阻碍已不复存在。

用户在 2026-11-26 拍板确认以下方向：
1. **统一两级删除（回收站 → 彻底删除）**：Document、FAQ、API 文档一律支持「一级移入回收站（可还原）→ 二级在回收站内单个彻底删除或清空回收站」；**无论是否存在历史 Revision/审批记录，进入回收站后均允许彻底删除**；
2. **单语种删除**：Document 与 FAQ 均支持删除指定语种（至少保留 1 个活跃语种），支持回收站恢复、重建同语种自动 Re-open 与二级彻底清除；
3. **文档子节点策略**：删除存在子文档的父文档时，提供二选一：**默认上移子文档至父级/根（`promote`）**，或 **连同子树一并移入回收站（`cascade`）**；
4. **站点显式引用处理**：默认拦截 `409 NODE_IN_USE` 并列出受影响活跃站点；同时提供 **`force: true` 强制删除选项**，同事务原子解除受影响活跃站点的草稿来源/导航绑定（不留悬空引用、不影响已激活线上站点）；
5. **轻量权限**：常规删除、还原与清空采用轻量编辑权（Space/Document `edit` 或 Project `edit`）；仅当 `force: true` 触发改动站点配置时追加站点管理权校验。

## Decision

### 1. 「归档（Archive）」与「两级删除（Trash / Purge）」的清晰边界

- **归档（Archive）**：正式留档下线——实体保留在空间树/列表/管理搜索中只读可查，冻结编辑与新发布收录。
- **一级删除（移入回收站，`deleted_at IS NOT NULL`）**：从空间目录树、默认列表、编辑器语言栏、管理搜索、治理待办与后续站点来源解析中立即移除；释放 `slug` 占用与父目录占用；可随时还原。
- **二级彻底删除 / 清空回收站（Purge）**：仅允许对**已处于回收站**的实体/语种执行；物理删除该实体/语种的正文草稿、修订、审校决策、回放记录、列表快照、权限例外/分类关联及对应素材草稿/修订引用；**不可逆**。
- **已归档实体同样允许删除**：放行已归档 Document 变体、已归档 FAQ 变体与已归档 API Definition 移入回收站及后续彻底删除（但当所属 **Project 或 Space 已归档**时，全上下文保持 `409 ARCHIVED` 冻结）。

### 2. 数据模型演进（前向迁移 `0063_content_deletion_and_trash.sql`）

1. **三类实体与双类语种软删列**：
   - `documents` 新增：`deleted_at timestamptz`、`deleted_by core_id REFERENCES users(id)`、`deleted_from_parent_node_id core_id`（无外键，避免阻挡原父目录删除）、`CHECK ((deleted_at IS NULL) = (deleted_by IS NULL))`；
   - `document_variants` 新增：`deleted_at timestamptz`、`deleted_by core_id REFERENCES users(id)`、`CHECK ((deleted_at IS NULL) = (deleted_by IS NULL))`；
   - `faqs` 新增：`deleted_at timestamptz`、`deleted_by core_id REFERENCES users(id)`、`CHECK ((deleted_at IS NULL) = (deleted_by IS NULL))`；
   - `faq_variants` 新增：`deleted_at timestamptz`、`deleted_by core_id REFERENCES users(id)`、`CHECK ((deleted_at IS NULL) = (deleted_by IS NULL))`；
   - `api_definitions` 新增：`deleted_at timestamptz`、`deleted_by core_id REFERENCES users(id)`、`CHECK ((deleted_at IS NULL) = (deleted_by IS NULL))`。
2. **部分唯一 Slug 索引（进回收站即释放复用）**：
   - `documents`：删除全表唯一约束 `documents_space_slug_key`，新建部分唯一索引 `CREATE UNIQUE INDEX documents_space_slug_active_key ON documents(space_id, slug) WHERE deleted_at IS NULL AND slug IS NOT NULL`；
   - `api_definitions`：删除全表唯一约束 `api_definitions_project_id_slug_key`，新建部分唯一索引 `CREATE UNIQUE INDEX api_definitions_project_slug_active_key ON api_definitions(project_id, slug) WHERE deleted_at IS NULL`。
3. **空间树 `space_nodes` 与回收站解耦**：
   - `space_nodes` 仅承载**未删除**的活跃节点；
   - 文档一级移入回收站时，同事务 `DELETE FROM space_nodes WHERE id = $docId` 并紧凑重排受影响兄弟组 `position` 与轮换 `metadata_version`；
   - 文档还原时，重新向 `space_nodes` 插入 `kind = 'document'` 节点：若 `deleted_from_parent_node_id`（或请求显式传入的合法 `parentNodeId`）仍在同空间且可读未删则放回该父级末尾，否则回落至 Space 根末尾；若原 `slug` 已被其他活跃文档占用则按 `content_slugs` 规则自动分配不冲突 slug。
4. **受控不可变触发器门控（沿用 `0038_asset_cleanup.sql` 先例）**：
   - 更新 `core_document_revision_immutable`、`immutable_editorial_decision`、`core_faq_revision_immutable`、`immutable_faq_editorial_decision`、`core_api_definition_revision_immutable`：
     - 保持 `UPDATE` 永久禁止，保持普通 `DELETE` 永久禁止；
     - 仅当 `TG_OP = 'DELETE'` **且**事务级配置 `current_setting('docfabric.purge_confirmed', true) = 'true'` **且**对应所属实体或语种已处于回收站（`deleted_at IS NOT NULL`）时，放行 `DELETE`；
   - Core 仅在二级彻底删除/清空回收站事务内 `SET LOCAL docfabric.purge_confirmed = 'true'`，杜绝任何旁路误删活跃修订。
5. **解除 `publication_api_payloads` 历史外键，确保历史 Publication 与回滚 100% 零破坏**：
   - `publications` 与 `publication_faq_payloads` 原先已无指向 `documents`/`faqs` 的外键；
   - 迁移 `0063` 删除 `publication_api_payloads` 指向 `api_definition_revisions(api_definition_id, revision_no)` 的历史外键，改由 `BEFORE INSERT` 触发器校验新建快照写入时目标修订必须存在且对应 API 未删除；
   - `publication_api_payloads` 自身完整保存了 `content bytea`、`sha256` 与 `path`，因此彻底删除 Document / FAQ / API 后，**全部既有线上站点与历史回滚继续逐字节可用**。
6. **素材引用追踪表同步释放（防幽灵素材锁死）**：
   - 在 `document_revisions` 与 `faq_revisions` 上将 `asset_references` 触发器扩展为 `AFTER INSERT OR DELETE`（或在受控删除时自动清理 `asset_content_references` 中对应行），使仅被彻底删除内容引用的孤儿素材可被 [P2-T035](ADR-017-asset-versions.md) 资产清理正常回收；仍被历史 `publications` / `publication_faq_payloads` 持有的素材引用保持完好受保护。
7. **审计不可变保留**：
   - `outbox_events` 与 `core_change_audit` 永久只增不删，完整记录移入回收站（`trashed`）、还原（`restored`）、强制解绑站点与彻底删除（`purged`）操作。

### 3. 子文档策略与站点显式引用「拦截 + 强制解绑」

1. **文档子节点策略（`childrenStrategy`）**：
   - 当待删文档无子文档时直接移入回收站；
   - 当存在子文档时，请求须指明 `childrenStrategy: "promote" | "cascade"`（缺省默认 `"promote"`）：
     - `promote`：先将直接子节点的 `parent_node_id` 重挂为被删文档的 `parent_node_id`（含 `NULL` 根），紧凑重排并轮换受影响兄弟节点 ETag，再移除当前文档节点；
     - `cascade`：在行锁串行事务内收集整个后代子树（要求调用者对子树中所有文档均具备 `edit` 权限，否则拒绝 `403 FORBIDDEN`），将子树全部文档标为 `deleted_at = now()` 并记录各自原 `deleted_from_parent_node_id`，随后一次性从 `space_nodes` 移除子树并重排剩余兄弟。
2. **站点显式引用预检与强制解绑（`force`）**：
   - **硬绑定集合**（仅限同 Project 下 `sites.lifecycle = 'active'` 的活跃站点）：
     - Document（含 `cascade` 子树内任一节点）：`site_sources` 中 `kind='subtree' AND rootNodeId IN targetNodeIds`，`site_navigation` 中 `kind='subtree' AND rootNodeId IN targetNodeIds` 或 `kind='page' AND documentId IN targetDocIds`；
     - API Definition：`site_sources` 中 `kind='api_definition' AND apiDefinitionId = apiId`。
   - **默认行为（`force: false`）**：若命中任一活跃站点硬绑定，拒绝 `409 NODE_IN_USE`（响应明细或预检接口返回受影响站点 ID、名称与绑定类型）。
   - **强制删除（`force: true`）**：
     - 若确实命中活跃站点硬绑定，额外校验调用者对全部受影响站点具备站点管理权（Project `administrator` 或目标站点负责人，不满足返回 `403 FORBIDDEN`）；
     - 同事务内锁站点行并原子清理：从 `site_sources.sources` 移除命中条目；从 `site_navigation.nodes` 递归移除命中节点（移除 `page` 节点时，若其下存在非目标手动子 `page`，将其子 `page` 上浮到被删 `page` 的同级位置以保全无关导航，且保持 `nodeId`/`route` 唯一与深度 ≤ 4）；同步轮换站点草稿版本并发出 `site_sources` / `site_navigation` 变更审计事件；
     - 线上已激活 Publication 零变更。
   - **软引用（正文内 `documentLink`、`documentRef`、`apiRef`）**：
     - 绝不阻断删除；在删除预检接口（`delete-preflight`）统计可读引用篇数提示用户。删除后，新构建按 [ADR-055](ADR-055-author-centric-document-links-and-excerpts.md) 将 `documentLink` 退化为纯文本、`documentRef` 冻结为 `available:false`、`apiRef` 按既有一致性规则告警/治理提示。

### 4. 单语种删除（Document Variant & FAQ Variant）语义

1. **最后语种保护不变量**：
   - 一篇活跃 Document 或活跃 FAQ 至少保留 **1 个未删除语种**；若当前仅剩 1 个 `deleted_at IS NULL` 语种，删除该语种接口返回 `409 LAST_ACTIVE_VARIANT`（提示改用删除整篇文档/FAQ）。
   - 允许删除默认语言对应的语种（只要还有其他活跃语种）；目录树与列表按现有兜底逻辑展示剩余语种标题并标记「未译」。
2. **一级删语种（进回收站）**：
   - 设置 `deleted_at = now()`、`deleted_by = principal`，轮换主表 `metadata_version`；
   - 立即从编辑器语言栏、空间树 `variants`、管理搜索、治理与站点解析消失；自动取消指向该 `(entityId, locale)` 的 `queued`/`running` `ai_jobs`（翻译任务）。
3. **重建自动 Re-open 与误删恢复**：
   - 当调用 `POST /documents/{documentId}/variants`（及对称补齐的 `POST /faqs/{faqId}/variants`）新建一个此前仅做一级软删（`deleted_at IS NOT NULL`）的 `locale` 时，服务端执行 **Re-open**：清空 `deleted_at`/`deleted_by`，强制重置为干净草稿（`editorial_state = 'draft'`、`review_revision = NULL`、`approved_revision = NULL`，绝不把删前旧批准版本自动带回），覆写 `working_copies` 为新内容；后续新提审沿既有 `max(revision_no) + 1` 单调递增；
   - 调用专门的「恢复已删除语种」接口时，清空 `deleted_at`/`deleted_by`，保留原 `working_copies` 草稿内容，并**安全回落为 `draft` 状态**（清空 `review_revision` 与 `approved_revision`，需重新提审批准方可进入新发布，避免旧批准态被意外发布）。
4. **二级彻底删除语种**：
   - 仅允许对已处于回收站（`deleted_at IS NOT NULL`）的语种执行；在 `docfabric.purge_confirmed = 'true'` 门控下物理删除该语种的 `working_copy`、`revisions`、`editorial_decisions`、回放/列表快照表、`asset_content_references` 与 `variants` 行；此后重新创建该语种完全从 `revision #1` 起步。

### 5. 权限、并发与搜索/AI 联动

1. **权限矩阵（轻量级原则）**：
   - **Document（含单语种）删除 / 还原 / 彻底删除**：需要目标 Space 有效 `edit` **且**该 Document 有效 `edit`；
   - **清空空间回收站**：需要目标 Space 有效 `edit`；仅清空调用者对每条回收站文档/语种均具 `edit` 权的条目，响应明确返回 `purgedCount` 与 `skippedCount`（跳过无权自定义权限文档，不泄露其存在性细节）；
   - **FAQ（含单语种）/ API 文档删除 / 还原 / 彻底删除 / 清空项目级 FAQ 或 API 回收站**：需要目标 Project 有效 `edit`；
   - **强制解绑活跃站点（`force: true` 且命中绑定）**：额外要求对受影响站点具备站点管理权（Project `administrator` 或站点负责人）；
   - **归档上下文**：所属 Project（或文档所属 Space）处于 `archived` 时，全部删除、还原、彻底删除与清空一律返回 `409 ARCHIVED`。
2. **并发控制**：
   - 单个实体/语种的一级删除、还原、彻底删除均强制校验强 `If-Match`（缺省 428、格式错误 400、过期 412）；
   - 彻底删除与清空回收站要求显式确认参数（如 `confirm: true` 或清空确认口令），避免误点。
3. **搜索投影（Meilisearch）与 AI 联动**：
   - 移入回收站时通过 `core.change.v1` 驱动 `docfabric-worker` 复用既有 `DeleteAdminDocumentFamily` / `DeleteAdminFaqFamily` / `DeleteAdminAPIFamily` 从管理搜索索引立即清除；
   - 删除单语种时驱动 Worker 按实体重新投影活跃语种并清理已删语种对应的索引文档；还原时自动重新投影入索引；
   - `ai_jobs`（`translate_variant`）：删除/彻底删除目标文档或语种时立即取消队列/运行中的翻译任务，Worker 落库前同步检查 `deleted_at IS NOT NULL` 防竞态回写；
   - 后续 `P9-E04`（`P9-T007` 起）的 Chunk 向量投影亦须过滤 `deleted_at IS NULL` 的软删实体与语种。

### 6. 分支策略与研发排期协调

经用户明确确认：
- **开发分支**：基于当前分支 `codex/phase-9-ai` 新建独立特性分支 **`codex/content-deletion-trash`**；
- **合入目标**：本批次 `P2-E20`（`P2-T086`～`P2-T090`）全部任务完成并通过联合验收后，**合并回 `codex/phase-9-ai`**；
- **排期顺延**：Phase 9 阶段 B RAG 任务（`P9-E04`：`P9-T007`～`P9-T010`）推后至 `P2-E20` 合并回 `codex/phase-9-ai` 之后启动；本批次使用迁移 **`0063`** 与 OpenAPI **`0.84.0`**，`P9-T007` 预占的迁移号顺延至 **`0064`**，`P9-T008` 预占的 OpenAPI 顺延至 **`0.85.0`**。

## Consequences

- **正面**：
  - 彻底补齐 Document、FAQ、API 文档及多语种的日常“删除 → 恢复 / 彻底清空”闭环，解决树污染、slug 死锁与误建语种不可消除的痛点；
  - 保持既有线上站点、历史 Publication 回滚与不可变操作审计流水 100% 完好；
  - 强制删除通过同事务原子解绑站点草稿，既给足用户逃生舱，又不破坏数据库完整性约束；
  - 彻底删除同步释放孤儿素材引用，与素材库清理闭环打通。
- **代价与风险**：
  - 跨契约、迁移、Core、Worker、Admin-Web 全栈改动，尤其 `documents`/`document_variants`/`faqs`/`faq_variants`/`api_definitions` 读查询需系统性补全 `deleted_at IS NULL` 过滤，防止回收站条目泄漏到树、台账、解析、搜索与治理；
  - 二级彻底删除涉及多张关联外键表清理顺序，需在 `db:constraints` 与真实 PostgreSQL 集成测试中严格覆盖「有历史修订 + 已发布快照 + 素材引用 + 幂等回放」的完整矩阵。

## Alternatives Considered

1. **仅前端隐藏全归档文档**：不释放 slug、不解锁空目录删除、无法清理误建语种，已否决。
2. **一级操作直接物理硬删**：无后悔药，误删经营多年的多语种文档不可挽回，已否决。
3. **只允许彻底删除无历史 Revision 的纯草稿**：无法满足用户“清空回收站内全部文档（含历史版本）”的真实诉求，已否决；改用受控门控 + 自包含 Publication 隔离实现安全彻底删除。
4. **强制删除保留悬空站点引用**：会直接击穿 `core_site_source_scope` / `core_site_navigation_shape` 触发器导致站点后续无法保存，已否决；改用同事务原子解绑站点草稿配置。

## Follow-ups（批次 `P2-E20`）

详见 [功能规格](../design/content-deletion-and-trash-spec.md) 与 [实施计划](../plans/content-deletion-and-trash-plan.md)：
- `P2-T086`：内容两级删除与回收站契约收口（OpenAPI `0.84.0` / 迁移 `0063` / 事件与生成物）
- `P2-T087`：Core 文档与单语种两级删除、子文档策略、强制解绑站点与空间回收站服务
- `P2-T088`：Core FAQ（含单语种）与 API 文档两级删除服务及 Worker 搜索/AI 联动
- `P2-T089`：Admin-Web 删除预检/强制解绑弹窗、单语种删除与空间/FAQ/API 回收站界面
- `P2-T090`：内容两级删除与回收站真实栈全链路联合验收、`0062→0063` 无损升级演练与合并回 `codex/phase-9-ai`

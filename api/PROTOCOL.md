# Core HTTP protocol — P0-T010

## v1.2-A 可观测性与生产运维契约底座（0.107.0，`P8-T035`）

OpenAPI 升至 `0.107.0`（**330 操作 / 1047 contract cases / 2437 protocol cases / 55 protocol sequences**），向后兼容新增 12 个运维操作与 `WebhookDelivery` 可选 `replayCount` / `lastReplayedAt`；前向迁移 `0019_observability_audit_dlq.sql` 使迁移总数为 19、public 表 `135 → 136`、`z_core_change` 触发器保持 `45`，`0001..0018` 字节不变。契约与迁移口径见 [ADR-080](../docs/adr/ADR-080-observability-audit-dlq-and-backup-ops.md) 与 [observability-and-production-ops-spec.md](../docs/design/observability-and-production-ops-spec.md) §2、§3。

- **双审计账本查询与流式导出**：`listOrganizationAuditLogs` / `exportOrganizationAuditLogs`（仅组织管理员，合并组织级与全组织项目级账本，支持 `scope=all|organization|project`、`projectId`、`actorId`、`operation`、`targetKind`、`targetId`、`mutationId`、`from`、`to` 与无状态签名 Keyset 游标）及 `listProjectAuditLogs` / `exportProjectAuditLogs`（项目管理员或组织管理员，仅本项目 `core_change_audit` JOIN `outbox_events` 安全元数据）；归档项目保持只读可查/可导出。导出必填 `format=csv|json`，硬上限 `10,000` 条，超限返回 `422 AUDIT_EXPORT_LIMIT_EXCEEDED`（绝不静默截断），CSV 对 `= + - @ \t \r` 开头单元格做公式注入转义，每次导出写 `audit-log-export` 审计；所有响应仅含安全元数据，绝不含正文、批注正文、密钥、Webhook URL、收件人邮箱或 Token。
- **组织 Outbox DLQ 分类重放与显式核销**：`listOrganizationOutboxDlq`（`state=dead|discarded|all`、`projectId`、`eventType`、`targetKind`、`replayable`、`from`、`to`）、`replayOrganizationOutboxDlqEvent`、`bulkReplayOrganizationOutboxDlq`（`eventIds` 1..50 去重，逐条独立短事务与部分成功明细）与 `discardOrganizationOutboxDlqEvent`（请求体 `{ reason: 1..500 }`）；均仅组织管理员、强 `Idempotency-Key`（`ops_replay_requests` 24h 幂等），禁止原地重放 `ai.job.v1`、`transfer.job.v1`、`publication_build` 创建与未知类型（`409 OUTBOX_REPLAY_UNSUPPORTED_EVENT`），非死信/已处理/已核销返回 `409 OUTBOX_EVENT_NOT_DEAD`，归档项目返回 `409 ARCHIVED`；列表与详情均不返回原始 `payload` 正文。
- **组织/项目 Webhook 失败投递原地重置重放**：组织级 `replayOrganizationWebhookDelivery` / `bulkReplayOrganizationWebhookDeliveries` 与项目级 `replayProjectWebhookDelivery` / `bulkReplayProjectWebhookDeliveries`（单次 1..50 去重、逐条独立短事务、强 `Idempotency-Key`）；仅允许对 `state='dead' AND is_test=false` 的投递原地重置为 `pending`（`attempts=0`、清空错误/响应字段、`replay_count+1`、写 `last_replayed_at`/`last_replayed_by_user_id`），保持 `UNIQUE (subscription_id, event_id)` 与 ADR-071 8 类业务通知枚举不变。禁用订阅返回 `409 SUBSCRIPTION_DISABLED`，非 `dead` 或 `is_test=true` 返回 `409 WEBHOOK_DELIVERY_NOT_REPLAYABLE`，归档项目 `409 ARCHIVED`；项目级不暴露组织级或跨项目投递（掩码 `404` 或逐条 `404`）。
- **响应安全与数据库底座**：全部新增 GET/POST 响应统一带 `Cache-Control: no-store` 与 `X-Content-Type-Options: nosniff`；导出额外带 `Content-Disposition: attachment; filename="docfabric-audit-<scope>-<YYYYMMDD>.<csv|json>"`。迁移 `0019` 为 `outbox_events` 增 6 列与 5 条安全 CHECK/2 索引、为 `webhook_deliveries` 增 3 列与 2 条 CHECK/2 索引、为 `core_change_audit`（4 索引）与 `organization_change_audit`（3 索引）补查询索引、将 `organization_change_audit_operation_check` 扩展至 14 项操作并新增 `ops_replay_requests`（含 `completed_at`，自动纳入 `history_cleanup` 30 天清理）；`*_by_user_id` 均为 `ON DELETE SET NULL` 且不与时间戳列做等空 CHECK。`api/events/organization-profile-change.schema.json` 同步扩展 5 项运维审计操作枚举（14 项），`api/events/change.schema.json` 同步扩展 3 项项目级运维审计操作枚举（121 项）。上述 12 个操作已于 `P8-T037` 完整实现并移除 501 存根（批量重放采用逐条独立短事务与严格锁序，查询参数非法统一返回 `400 MALFORMED_REQUEST`，JSON 导出响应 `Content-Type: application/json; charset=utf-8`）。

## v1.2-C 编校生产力契约底座（0.106.0，`P2-T158`）

OpenAPI 升至 `0.106.0`（含后续项目级模板分类增补：**318 操作 / 1023 contract cases / 2333 protocol cases / 55 protocol sequences**），前向迁移 `0018_editorial_productivity.sql` 使迁移总数为 18、public 表 `132 → 135`、`z_core_change` 触发器 `42 → 45`，`0001..0017` 字节不变。契约与迁移口径见 [ADR-079](../docs/adr/ADR-079-editorial-productivity-templates-bulk-review-command.md) 与 [editorial-productivity-spec.md](../docs/design/editorial-productivity-spec.md)。

- **文档模板库与项目级分类（Project 级鉴权锚点）**：9 个模板操作 + 5 个分类操作（`listDocumentTemplateCategories`、`createDocumentTemplateCategory`、`getDocumentTemplateCategory` 支持 `If-None-Match` `304`、`updateDocumentTemplateCategory`、`deleteDocumentTemplateCategory`）统一收敛于 `/projects/{projectId}/document-templates/...` 与 `/projects/{projectId}/document-template-categories/...`（仅 `saveDocumentAsTemplate` 挂源文档路径）。内置 5 分类（`prd`/`sop`/`postmortem`/`release_notes`/`custom`）只读，`PUT`/`DELETE` 返回 `409 BUILTIN_TEMPLATE_CATEGORY_READ_ONLY`；重名或与内置名冲突 `409 TEMPLATE_CATEGORY_NAME_CONFLICT`；删除自定义分类同事务将关联模板归回 `custom`。`DocumentTemplateCategory` 为 `string` ID，模板返回可选 `categoryName`；`documentTemplateCategoryETag` 剥离动态 `templateCount`，`documentTemplateETag` 剥离 `categoryName` 与 `warnings`。内置模板 `source: "builtin"`、ID 使用 `builtin_prd`/`builtin_sop`/`builtin_postmortem`/`builtin_release_notes`（符合 `core_id`）；内置 `PUT`/`DELETE` 返回 `409 BUILTIN_TEMPLATE_READ_ONLY`；同 scope 重名 `409 TEMPLATE_NAME_CONFLICT`；`createDocumentFromTemplate` 复用 `document_create_requests` 且 fingerprint 前缀 `template-create|<templateId>`；导出复用 `.dfpkg` V1（`manifest.templateMeta`，不升 `formatVersion`）。
- **批量编排**：`POST /projects/{projectId}/documents/bulk`（`bulkOperateDocuments`）仅允许 `assign_owner`/`set_governance_dates`/`set_audience`/`move_to_node`/`submit_review`/`move_to_trash`，**禁止批量 `approve` 与 `publish`**（schema enum 即拒绝）；`documentIds` 1..50 去重，`submit_review` 要求 `Idempotency-Key` 并以 `sha256(requestKey + "\x00" + documentId)` 派生 `revision_action_requests(operation='bulk-submit-review')` 子键；`move_to_trash` 严禁静默解绑站点（逐篇 `409 NODE_IN_USE`）。
- **审阅指派与项目编校策略**：`GET/PUT /projects/{projectId}/editorial-settings`（默认 `unresolvedAnnotationPolicy='warn'`，`rejectionTemplates ≤ 20`，强 `If-Match`）；`GET /documents/{documentId}/editorial/reviewer-candidates`（实时 `活跃组织成员 ∩ approve 权`，最小披露）；`PUT /documents/{documentId}/editorial/reviewer?locale=...`（强 `If-Match` + `Idempotency-Key`，`revision_action_requests(operation='assign-reviewer')`）。`applyEditorialAction` 增加可选 `reviewerUserId`；`block` 策略阻止批准时返回 `409 UNRESOLVED_ANNOTATIONS_BLOCK_APPROVAL`（`unresolvedCount`）。
- **Schema 增量与 ETag 隔离**：`VariantSummary` 增加变体级 `assignedReviewerUserId`/`assignedReviewerDisplayName`/`assignedAt`/`unresolvedAnnotationCount`；`Document` 根级不设单数审阅人字段，仅增加聚合 `totalUnresolvedAnnotationCount`；`Editorial` 增加 `assignedReviewer*`、`unresolvedAnnotationCount` 与 `unresolvedAnnotationPolicy`，其写并发 `If-Match` 显式剥离批注数量、策略与实时显示名；`EditorialDecision.action` 允许 `assign_reviewer` 并记录 `reviewerUserId`；`ProjectCounts` 增加 `assignedToMeDocuments`/`ownedByMeDocuments`；`listProjectDocuments` 增加 `assignedReviewerUserId`（`me`/`unassigned`/userId）与 `hasOpenAnnotations` 查询过滤，并把它们纳入 Keyset filter digest。
- **数据库约束底座**：`document_template_categories` 复合外键 `(project_id, organization_id)`、`UNIQUE (project_id, id)`、项目内 `lower(name)` 唯一索引、不可变身份触发器、`BEFORE DELETE` 自动重置关联模板至 `'custom'` 触发器与 `z_core_change`；`document_templates` 复合外键 `(project_id, organization_id)`、`(project_id, space_id)` 与 `(project_id, custom_category_id)`、分类与 `custom_category_id` 对齐 CHECK、不可变身份触发器、同 scope `lower(name)` 唯一索引、`asset_references`/`drawing_references` 引用追踪与 `z_core_change`；`project_editorial_settings` 默认 `warn`、枚举/数组 ≤20 CHECK 与 `z_core_change`；`document_variants` 增加成对空/非空 CHECK、`in_review` 未删除状态 CHECK、置空 `assigned_at` 的 `BEFORE UPDATE` 触发器、活跃审阅人部分索引并扩展 `rotate_document_editorial_context()`；`document_editorial_decisions.reviewer_user_id REFERENCES users(id)` **无 `ON DELETE SET NULL`**；`revision_action_requests` 允许 `'assign-reviewer'` 与 `'bulk-submit-review'`。

## 高频读消除 N+1、对象 I/O 移出事务与条件 GET（0.100.0，`P8-T015`）

OpenAPI 升至 `0.100.0`（292 操作不变）：零路径、零 Schema 结构、零迁移变更，新增请求头参数 `IfNoneMatchETag`、响应组件 `NotModified` / `NotModifiedImmutable` 与响应头组件 `ImmutableContentCacheControl`；41 个 `GET` 向后兼容地支持条件请求。决策见 [ADR-074](../docs/adr/ADR-074-conditional-get-and-out-of-transaction-object-io.md)。

### 条件 GET

- **范围**：基线里 36 个在 `200` 上带 `ETag` 的 `GET` 中，`getPublicSitePublicationResource` 自 `0.99.0` 起已支持；其余 **35 个 JSON 读**本次补齐，另有 **6 个字节读**补上强 `ETag` 与 `304`。清单属于契约：`backend/internal/core/testdata/conditional_get.json` 持有它，`scripts/openapi-contract.test.mjs` 与 Go 的 `TestConditionalGETOperations` 双向钉住——清单内的操作必须声明 `If-None-Match` 与 `304`，清单外的 `GET` 不得声明。
- **匹配规则**：只认**单个强 `ETag` 的精确匹配**（`If-None-Match` 的整个值等于该响应的 `ETag`）。标签列表、弱标签 `W/"…"`、通配符 `*`、其他任何标签、空值或不带该头，都返回完整的 `200` 表示。
- **`304` 的形状**：只有状态行、`ETag`（等于本次本应返回的 `200` 表示的标签）与 `Cache-Control`；没有 `Content-Type`，没有消息体。
- **鉴权与状态检查先于 `304`**：两种答案执行完全相同的鉴权、归档与存在性检查。匿名仍 `401`，调用方无权读取或已不存在的资源仍掩码 `404`，归档仍 `409`；持有有效标签不会改变任何拒绝答案，也不会让调用方借 `304` 探知无权资源是否存在或是否变化。
- **`ETag` 口径**：
  - JSON 读沿用各自的强 `ETag`（表示 + principal + 权限代数），标签随表示的任何变化而变化；判定发生在处理函数之后，发出的语句与 `200` 相同；
  - 内容寻址字节——素材版本内容、画板修订 SVG、构建制品内容、站点预览资产内容——的标签是 `"<sha256>"`，直接取自已提交的行；匹配时**不读对象存储**；
  - 画板修订 Schema 的标签是 `"<sha256(schemaSha256 + "\x00" + title)>"`，因为该表示含可变的当前标题；素材预览的标签是 `"<sha256(json(image) + "\x00" + receipt)>"`，因为该表示含可变的预览状态。两者只重验证，`Cache-Control: no-store`。
- **缓存头**：内容寻址字节的 `200` 与 `304` 均为 `private, max-age=31536000, immutable`——仅端用户自己的代理可缓存，共享缓存不得存储，且缓存期间不再重验证；其余全部 `200` / `304` 保持 `no-store`。`immutable` 只对内容确实由摘要寻址的表示成立。
- **客户端**：不发送 `If-None-Match` 的客户端行为不变。`core-client` 生成的类型已包含可选的 `IfNoneMatchETag` 与 `304`；管理端接入归 `P8-T016` / `P8-T017`。

### 对象读移出事务

命中对象存储的读——素材版本内容与预览、画板修订 SVG 与 Schema、构建制品内容、站点预览资产内容、导出下载——在数据库事务**提交并归还连接之后**才读存储。存储读取失败或字节与已提交摘要不符一律 `503 STORAGE_UNAVAILABLE`，不返回降级内容；此前的鉴权、`404` / `403` / `409` 答案不变。

### 对象写移出事务

写入对象存储的操作（上传与替换素材版本、保存画板、Mermaid 渲染缓存、导入、构建制品、站点预览、导出与传输任务清理）改为**两遍**执行：

1. **验证事务**：处理函数在事务中完整运行一遍，只记录它决定写入、删除或需先校验的对象，并预生成实体 ID；随即回滚。此时未写任何对象，也不执行清理、提交后通知或中止钩子。
2. **事务外 I/O**：先做校验读，再 `Put`，最后 `Delete`——全程不持有数据库连接或事务。
3. **权威事务**：同一处理函数在既有锁协议下再运行一遍并提交元数据。它只能采纳第 2 步已写入的对象。

可观察语义：

- 幂等键、`If-Match` / `412` / `428`、`409`、`403` / `404`、审计与事件都以权威事务为准；验证事务的任何拒绝直接返回，且不留任何对象。
- 两遍面对同一份请求字节：上传体与导入图片只读取一次，两遍复用。
- 两遍必须做出同一决定：实体 ID 在验证遍预生成并复用。权威遍得出不同的对象键时，本次操作作废、未采纳的对象被删除并从头重试；连续 16 次不一致返回 `409 RESOURCE_CONFLICT`。
- **必需对象**写入失败：`503 STORAGE_UNAVAILABLE`，不提交任何元数据，已写的对象被删除。
- **尽力而为对象**（导入图片）写入失败：操作继续并成功，导入结果的 `warnings[]` 带 `image_unavailable`；不重试，也不留下 Asset 行。
- 权威事务失败（含 `412`、`409`、鉴权变化）：未被采纳的已上传对象被删除；已提交元数据引用的对象键被保留（并发请求可能存入了同一个键）。第 2 步已删除的旧对象不恢复，与原事务内删除失败时相同。

**未移出事务的路径**：管理侧 MCP 写工具的上传（运行自己的事务，`objects` 状态为空时保持事务内写入）与 Worker 进程内的对象 I/O。

## 列表分页：无状态签名 Keyset 游标取代全量快照（0.99.0 落地，`P8-T014`）

OpenAPI 维持 `0.99.0`（292 操作），零 Schema、零路径、零迁移变更；仅修正 5 处列表描述（共享 `Cursor` 参数、`listProjects`、`listAssets`、`listAssetVersions`、`listFaqCategories`）不再声称快照分页。历史版本章节中的「快照游标」描述保留为当时事实，自本节起由下述语义取代。决策见 [ADR-073](../docs/adr/ADR-073-stateless-keyset-list-pagination.md)。

- **废除 17 张全量快照表**：`project_list_snapshots`、`space_list_snapshots`、`document_list_snapshots`、`revision_list_snapshots`、`faq_list_snapshots`、`faq_revision_list_snapshots`、`snippet_list_snapshots`、`asset_list_snapshots`、`asset_version_list_snapshots`、`api_definition_list_snapshots`、`api_definition_revision_list_snapshots`、`site_list_snapshots`、`publication_list_snapshots`、`publication_build_list_snapshots`、`publication_history_list_snapshots`、`project_governance_snapshots`、`space_owner_candidate_snapshots`。列表 GET 全程只发 `SELECT`（`core:integration` 以驱动层 tracer 断言，并在整套测试结束后断言 17 表零行），不再 `INSERT`/`DELETE` 或复制整包 JSON。表结构与 3 条 expiry 索引已由前向迁移 `0017_drop_legacy_list_snapshots.sql` 物理删除（`core:integration` 断言 17 张表均不存在）。
- **游标形态**：`nextCursor` 仍是 `^[A-Za-z0-9_-]+$` 不透明令牌（≤ 2048），现为 `base64url(payload)_base64url(HMAC-SHA256)` 的无状态签名游标，绑定操作名、principal、scope、权限代数 `permission_generation`、`limit` 与筛选/排序参数摘要，签发后 15 分钟过期。签名密钥由部署级身份密钥与渲染器密钥派生（`WithCursorSecret` 可显式覆盖），多实例一致，不依赖进程内状态。
- **拒绝条件**：篡改任意字节、跨 principal/操作/scope/筛选、`limit` 变化、权限代数变化（含撤销后重授）或过期一律 `400 INVALID_CURSOR`；部署前签发的随机快照句柄同样 `400 INVALID_CURSOR`。
- **每页实时**：每一页在查询时刻读取已提交数据并重新做权限过滤；数据未变时一次遍历每行恰好出现一次。遍历期间的写入、删除、权限或排序键变化可能造成跨页漏项/重复项（与 `queryAssets` 一致），客户端应从第一页重新开始。续页必须保持与首页相同的筛选、排序与 `limit`。
- **权限下推与精确 `total`**：列表可见性与 `total` 由同一条 SQL 权限谓词决定——文档读可见性与 `getSpaceTree` 的 Go 权限判定逐条等价，空间角色与数据库函数 `core_project_role`/`core_space_role` 逐行等价（每请求求值一次，而非每行多次）；两处等价性由 `core:integration` 对照规范函数与树端点钉住。无权限资源绝不出现在 `items` 或 `total`。
- **`Snippet.referenceCount`（`includeCounts=true`）**：与 `listSnippetReferences` 同口径，等于其 `total`——只统计调用方可读文档（草稿与未删除语种修订）中 `type=snippetRef` 且 `attrs.snippetId` 精确匹配的出现次数；无权限文档的引用不计数，纯文本提及不计数。

## 性能与契约演进：聚合计数、列表筛选排序、轻量摘要与条件缓存（0.99.0）

OpenAPI `0.99.0`（292 操作）面向 Wave 1（`P8-T013`）向后兼容演进，同步交付前向数据库迁移 `0007_perf_indexes_and_projections.sql`（7 迁移 / 146 表 / 42 `z_core_change` 触发器，无新增表或 `z_core_change` 触发器）：

- **新增聚合计数端点**：
  - `getProjectCounts`（`GET /projects/{projectId}/counts`）：返回 `ProjectCounts`（`projectId`、`spaces`、`documents`、`pendingReviewDocuments`、`faqs`、`snippets`、`assets`、`apiDefinitions`、`sites`、`members`），严格按调用者最小权限过滤（无权限空间或文档绝不计入或泄露存在性）；
  - `getOrganizationCounts`（`GET /organizations/{organizationId}/counts`）：返回 `OrganizationCounts`（`organizationId`、`projects`、`teams`、`members`、`oidcConfigured`、`oidcEnabled`），非成员统一掩码 `404 NOT_FOUND`，`projects` 按 `core_project_role` 过滤当前用户可见项目数。
- **实体与列表 Schema 向后兼容增强**：
  - `Space` 增可选 `documentCount`、`folderCount`；`Snippet` 增可选 `referenceCount`、`latestRevision`、`approvedRevision`、`hasUnapprovedChanges`、`locales`；`FaqCategory` 增可选 `faqCount`；`Document` 增可选 `createdAt`、`updatedAt`；
  - 30 个游标列表 Schema（覆盖 33 个操作）统一增补可选 `total`（非负整数）；
  - 为 `listProjectDocuments`、`listSpaceDocuments`、`listFaqs`、`listSnippets`、`listSpaces`、`listSites`、`listOrganizationMembers`、`listProjectMembers` 补齐核心服务端筛选（`q`、`editorialState`、`lifecycle`、`audience`、`locale`、`ownerUserId`、`role`、`includeCounts`）与排序（`sort`、`order`）参数；
  - 为 `listRevisions`/`listFaqRevisions`/`listSnippetRevisions` 增 `includeBody`（列表项 Schema `*ListItem` 允许省略 `body`/`answer`），为 `listProjectAiJobs`/`listProjectTransferJobs` 增 `includePayload`，为 `listSites`/`listPublicationBuilds` 增 `summary`（列表项 Schema `*ListItem` 允许省略 `draft`/`history`/`warnings`）。
- **条件请求与不可变缓存对齐**：
  - `getPublicSitePublicationResource` 新增可选 `If-None-Match` 请求头、`200` 响应补充 `ETag` 与 `PublicResourceCacheControl`（`public, max-age=60` | `no-store`）并正式声明 `304 Not Modified`；
  - `getDrawingRevisionSchema` 与 `getAssetVersionPreview` `200` 响应使用 `ImmutablePrivateCacheControl`（`no-store` | `private, max-age=31536000, immutable`）。

## 双端 MCP 契约、只读令牌范围与站点 MCP 开关（0.97.0）

OpenAPI `0.97.0`（272 操作 / 901 contract cases / 2015 protocol cases / 54 protocol sequences）按 [ADR-069](../docs/adr/ADR-069-dual-mcp-server.md) 与 [mcp-server-spec.md](../docs/design/mcp-server-spec.md) 维持全部 `272` REST 操作不变，向后兼容扩展既有机密与站点分发 Schema，并交付数据库前向迁移 `0004_mcp_and_token_scopes.sql`（4 迁移 / 142 表 / 42 `z_core_change` 触发器）与共享 MCP 协议固件 `api/fixtures/mcp-protocol.json`：

- **`ApiTokenAccessScope`（`read_only` / `read_write`）**：
  - `OrganizationApiToken` 新增必填属性 `accessScope: ApiTokenAccessScope`；
  - `CreateOrganizationApiToken` 新增可选属性 `accessScope?: ApiTokenAccessScope`（省略默认 `read_write`，存量令牌与旧客户端零破坏）；
  - 持 `read_only` Bearer 令牌访问 `/api/v1/*` 任一非安全写方法（`POST`/`PUT`/`PATCH`/`DELETE`，含标准 `projectOperation`、`ImportHTTP` 与 `AI` 写/流式端点）时，鉴权后统一返回 `403 FORBIDDEN`。
- **站点分发开关 `mcpEnabled`**：
  - `SiteDistributionSettings`、`ReplaceSiteDistributionSettings`、`RuntimeSiteDistribution` 各新增必填属性 `mcpEnabled: boolean`（缺行默认值 `true`）；
  - `site_redirects` 将 `/_mcp` 加入保留前缀，禁止创建覆盖 `/_mcp` 的路径重定向。
- **共享无状态 Streamable HTTP MCP 固件（`api/fixtures/mcp-protocol.json`）**：
  - 独立于 OpenAPI 272 个 REST 操作，固定 `/mcp/v1`（Go 管理侧）与 `/{mountPrefix}/_mcp`（TS 读者侧）的 HTTP 方法/头降级码（`GET`/`DELETE`/`PUT` → `405` + `Allow: POST`、非 JSON → `415`、通知 → `202`、批量数组 → `-32600`、非法 JSON → `-32700`、未知方法 → `-32601`、协议版本协商 `2025-06-18` / `2025-03-26`、`isError: true` 结构化错误封套）。

## 站点 SEO、实时 301 重定向与 AI-Ready 分发契约（0.96.0）

OpenAPI `0.96.0`（272 操作 / 897 contract cases / 2010 protocol cases / 54 protocol sequences）在 `Sites` Tag 下增量引入 6 个站点分发设置与实时重定向操作（`ADR-068`），向后兼容扩展 `RuntimeEntrypointResolution`，并交付数据库前向迁移 `0003_site_seo_and_redirects.sql`（3 迁移 / 142 表 / 42 `z_core_change` 触发器）：

- **`getSiteDistributionSettings`（`GET /sites/{siteId}/distribution-settings`）**：Project `read` 可读；返回 `SiteDistributionSettings`（含 `robotsDisallowAll`、`robotsExtraRules`、`llmsTxtEnabled`、`llmsFullTxtEnabled`、`llmsFullMaxBytes`、`markdownEndpointsEnabled`、`updatedAt`）与强 `ETag`。缺行时返回权威默认值（`updatedAt: null`）。
- **`replaceSiteDistributionSettings`（`PUT /sites/{siteId}/distribution-settings`，必填强 `If-Match`）**：仅项目管理员或站点负责人可写（`403 FORBIDDEN`），归档 Project `409 ARCHIVED`；校验 `robotsExtraRules` 受控指令（禁止 `Sitemap:`）与 `llmsFullMaxBytes`（`65536..10485760`），提交后触发实时渲染器缓存失效。
- **`listSiteRedirects`（`GET /sites/{siteId}/redirects`）**：Project `read` 可读；支持可选关键字 `q` 与游标分页，返回 `SiteRedirectList`（含 `total`、`items`（每条含强 `etag` 供 `PATCH`/`DELETE` 的 `If-Match` 使用）、`nextCursor`）。
- **`createSiteRedirect`（`POST /sites/{siteId}/redirects`，必填 `Idempotency-Key`）**：仅项目管理员或站点负责人可写；校验单站 `500` 条上限（`422 SITE_REDIRECT_LIMIT_EXCEEDED`）、保留路径/协议拦截、同站唯一性（`409 SITE_REDIRECT_CONFLICT`）及 DFS 环路检测（`422 SITE_REDIRECT_CYCLE`）；支持 24 小时幂等回放。
- **`updateSiteRedirect`（`PATCH /sites/{siteId}/redirects/{redirectId}`，必填强 `If-Match`）**：仅项目管理员或站点负责人可写；支持局部更新并重跑路径规范化、保留路径、冲突（`409 SITE_REDIRECT_CONFLICT`）与环路校验（`422 SITE_REDIRECT_CYCLE`）。
- **`deleteSiteRedirect`（`DELETE /sites/{siteId}/redirects/{redirectId}`，必填强 `If-Match`）**：仅项目管理员或站点负责人可写；硬删除规则并返回 `204` 无响应体，提交后触发失效推送。
- **`RuntimeEntrypointResolution` 向后兼容扩展**：新增可选属性 `distribution?: RuntimeSiteDistribution` 与 `redirect?: RuntimeRedirectDirective | null`，不破坏既有只读旧客户端；`Publication` Schema V1/V2/V3 保持零变更。`P3-T044` 仅交付契约、迁移、codegen 与诚实 `501` 路由存根；Core 完整运行时归 `P3-T045`。

## 画板内容块契约（0.95.0）

OpenAPI `0.95.0`（266 操作 / 874 contract cases / 1961 protocol cases / 52 protocol sequences）在 `Drawings` Tag 下增量引入 5 个项目级画板操作（`ADR-064`），并交付数据库前向迁移 `0002_drawings.sql`（2 迁移 / 140 表 / 42 `z_core_change` 触发器）：

- **`createProjectDrawing`（`POST /projects/{projectId}/drawings`，必填 `Idempotency-Key`）**：提交 `{ title?, schemaJson, svgContent, pngBase64?, widthPx, heightPx }`，创建项目级画板身份 `drw_...` 与不可变 `version: 1`；返回 `201 DrawingRevision`。
- **`createDrawingRevision`（`POST /projects/{projectId}/drawings/{drawingId}/revisions`，必填 `Idempotency-Key`）**：为既有画板追加单调递增不可变新版本 `currentVersion + 1`（可选更新 `title`）；返回 `201 DrawingRevision`。
- **`getDrawingRevision`（`GET /projects/{projectId}/drawings/{drawingId}/revisions/{version}`）**：返回不可变版本元数据（`drawingId`、`version`、`title`、`widthPx`、`heightPx`、`svgSha256`、`hasPng`、`createdAt`）。
- **`getDrawingRevisionSvg`（`GET /projects/{projectId}/drawings/{drawingId}/revisions/{version}/svg`）**：流式返回净化后的独立 SVG 字节流；响应强制携带 `Content-Type: image/svg+xml`、`X-Content-Type-Options: nosniff`、`Content-Security-Policy: sandbox`、`Cache-Control: private, max-age=31536000, immutable`。
- **`getDrawingRevisionSchema`（`GET /projects/{projectId}/drawings/{drawingId}/revisions/{version}/schema`）**：返回 `DrawingRevisionSchema`（`drawingId`、`version`、`title`、`schemaJson`、`schemaSha256`）供工作台二次编辑。
- **封闭安全错误码与权限**：
  - `422 DRAWING_SCHEMA_INVALID`：提交的 `ViewSchema` 非法 JSON 或不符合基本结构预算；
  - `422 DRAWING_SVG_UNSAFE`：提交的 SVG 截断、非 `<svg>` 根元素或包含 `<script>`、`on*=`、`javascript:`/`vbscript:`/`data:text/html`、外部 `http(s)://` 引用、`<foreignObject>` 或 CSS `@import`；
  - `413 DRAWING_PAYLOAD_TOO_LARGE`：`schemaJson`（> 4 MiB）、`svgContent`（> 4 MiB）或解码后 `pngBase64`（> 8 MiB）超出预算（附 `part` 与 `limitBytes`）；
  - 复用 Project 权限（`editor`/`reviewer`/`administrator` 可写，`viewer`/全成员可读，非成员或跨项目掩码 `404`，归档 Project `409 ARCHIVED`，对象存储故障 `503 STORAGE_UNAVAILABLE`）。`P2-T122` 仅交付契约、迁移、codegen 与诚实 `501` 路由存根；完整运行时归 `P2-T123`。

## 知识库 EPUB 导出契约（0.94.0）

OpenAPI `0.94.0`（261 操作 / 850 contract cases / 1922 protocol cases / 51 protocol sequences）在 `Transfers` Tag 既有异步整库导出接口 `createSpaceExportJob`（`POST /spaces/{spaceId}/export-jobs`）中增量支持 `epub` 格式，并交付前向迁移 `0069_transfer_job_epub.sql`（69 迁移 / 137 表 / 42 `z_core_change` 触发器）：

- `SpaceExportFormat` 扩展为 `[pdf, docx_zip, markdown_zip, epub]`；
- `TransferJobType` 扩展为包含 `export_space_epub`；
- `SpaceExportRequest` 对 `format=epub` 沿用非 PDF 约束（`pdfOptions` 必须为 `null`）；
- Worker 异步执行 `export_space_epub`，按调用者实时可见权限裁剪 Space/子树、在浏览器已缓存 Mermaid PNG 时直接嵌入图形、使用纯 Go 生成标准 EPUB 3.3（`application/epub+zip`）并写入 RustFS 暂存 24 小时后经 `GET /transfer-jobs/{jobId}/artifact` 鉴权下载。

## P9-T011 — AI 二期跨实体知识生成契约（0.93.0）

OpenAPI `0.93.0`（261 操作 / 848 contract cases / 1921 protocol cases / 51 protocol sequences）在 `AI` Tag 下增量引入 4 个向后兼容操作，并保持零数据库迁移（68 迁移 / 137 表 / 42 `z_core_change` 触发器逐字节不变，[ADR-063](../docs/adr/ADR-063-ai-phase2-cross-entity-generation.md)）：

- **文档 → FAQ 草稿（`generate_faq_drafts`）**：
  - `generateProjectFaqDrafts`（`POST /projects/{projectId}/ai/generate-faq-drafts`，必填 `Idempotency-Key`）接受 `sourceDocumentIds`（去重后 1..5 篇）、`locale`、`basis`（`working_copy` / `approved_revision`，默认前者）、`maxItems`（1..15，默认 6）、可选 `defaultCategoryIds` 与 ≤500 字符 `guidance`；要求项目 FAQ `edit` 权限、组织 AI 与项目 `authoringEnabled` 开启、Project 未归档，并对全部源文档具备实时 `read`、指定 Locale 变体未软删（`approved_revision` 时存在已批准修订）。任一来源不满足统一返回掩码 `422 AI_SOURCE_SCOPE_INVALID`，绝不泄露无权文档标题或存在性；返回 `202` + `AiJob`，候选暂存 `resultPayload`，不读取任何批注线程/评论。
  - `commitAiFaqDraftsJob`（`POST /ai/jobs/{jobId}/commit-faq-drafts`，必填 `Idempotency-Key`）接受作者确认的 `items[]`（1..15，每项含 `draftKey`、`question`（1..300）、`answerKdoc` 或 `answerParagraphs` 至少一个、可选 `categoryIds` 与 `audience`）与 `linkSourceDocuments`（默认 `true`）；事务内复核 FAQ 分类与全部源文档实时 `read` 权限，开启关联时为答案 KDoc 追加受控 `documentLink` 参考段，批量创建 `Faq` + 草稿 Locale 变体 + `FaqWorkingCopy`，置 `applied_at` 并返回 `201 CommitAiFaqDraftsResult`。仅产草稿，绝不自动提审、批准、创建 Revision 或发布；同一任务重复提交返回 `409 AI_JOB_ALREADY_APPLIED`。
- **OpenAPI → 入门指南（`generate_api_guide`）**：
  - `generateApiDefinitionGuide`（`POST /api-definitions/{apiDefinitionId}/revisions/{revision}/ai/generate-guide`，必填 `Idempotency-Key`）精确锁定一个有效 `ApiDefinitionRevision`，接受 `targetSpaceId`、可选 `parentNodeId`、`locale`、可选 `operationIds`（1..30，须全部真实存在于该修订）、`guideStyle`（`quickstart` / `integration` / `reference_overview`，默认 `quickstart`）与 ≤500 字符 `guidance`；要求 API `read`、目标 Space `edit` 且未归档、Project 未归档、AI 开关开启；无效修订/操作子集或权限不足统一 `422 AI_SOURCE_SCOPE_INVALID`；返回 `202` + `AiJob`，Worker 仅从 `normalized_contract` 提取并在 48,000 字符预算内按操作边界裁剪。
  - `commitAiApiGuideJob`（`POST /ai/jobs/{jobId}/commit-api-guide`，必填 `Idempotency-Key`）接受 `title`（1..200）、可选 `slug`、`audience`、`targetSpaceId`、`parentNodeId` 与可选 `body`；二次核验 `apiRef` 白名单（仅允许本 `apiDefinitionId` 且 `operationId` 真实存在于该修订，伪造引用降级并记 `invalid_api_ref_stripped` 告警或拒绝），按统一 Space 树新建 `Document` + 草稿 Locale 变体 + `DocumentWorkingCopy` + `space_nodes` 节点，置 `applied_at` 并返回 `201 CommitAiApiGuideResult`。本期不覆盖已有草稿、不创建 Revision、不提审、不批准、不发布；重复提交返回 `409 AI_JOB_ALREADY_APPLIED`。
- **封闭 Schema 与错误码**：新增 `GenerateFaqDraftsRequest`、`CommitAiFaqDraftItem`（`answerKdoc`/`answerParagraphs` 二选一由条件 Schema 约束）、`CommitAiFaqDraftsRequest`、`CommitAiFaqDraftResultItem`、`CommitAiFaqDraftsResult`、`GenerateApiGuideRequest`、`CommitAiApiGuideRequest`、`AiGeneratedDocumentTitle`、`CommitAiApiGuideResult`、`AiSourceScopeInvalidProblem`（`422`）与 `AiJobAlreadyAppliedProblem`（`409`）；`AiJobType` 保持既有封闭枚举（`translate_variant`、`generate_faq_drafts`、`generate_api_guide`、`generate_asset_alt_text`），其中 `generate_asset_alt_text` 继续仅为数据库预留值、不暴露为请求值。
- **零正文计量与后续归属**：`ai_usage_events` 仅记录 `generate_faq_drafts` / `generate_api_guide` 的 token、延迟与状态元数据，严禁落盘文档正文、FAQ 文本或契约内容；本期仅交付契约与生成物，`backend/internal/core` 的 4 条路由诚实返回 `501`，生成引擎、Core 运行时与 Worker 消费分别归 `P9-T012` / `P9-T013`，Admin-Web 向导归 `P9-T014` / `P9-T015`。

## P2-T115 — 文档划词批注与异步评论契约（0.92.0）

OpenAPI `0.92.0`（257 操作 / 831 contract cases / 1893 protocol cases / 51 protocol sequences）在 `Annotations` Tag 下增量引入 12 个向后兼容操作，并交付前向迁移 `0068_document_annotations.sql`（68 迁移 / 137 表 / 42 `z_core_change` 触发器，[ADR-062](../docs/adr/ADR-062-document-inline-annotations-and-comments.md)）：

- **纯外置双因子锚点与零侵入边界**：批注线程按 `(documentId, locale)` 挂载在外部业务表，**绝不写入 `KDoc Schema V1`**、**绝不改写 `WorkingCopy`** 或触发正文强 `ETag` `412` 冲突、**绝不生成 `Revision`**，且不注册 `z_core_change` / `outbox_events`（确保导出 MD/DOCX/PDF、Site Publication、搜索投影与 AI 管道 100% 零污染）。封闭联合体 `DocumentAnnotationAnchor` 包含 `text_range`（单块或跨段 UTF-16 划词：`startBlockId`/`endBlockId`/`exactText`/`prefix`/`suffix`/`startOffset`/`endOffset`）与 `block`（非文本或整块批注：`blockId`/`blockType`/`excerpt`），附可选溯源 `anchorContext`（`working_copy` / `revision`）。
- **12 个端点与幂等/并发保护**：
  - 线程与评论：`listDocumentAnnotationThreads`（`GET /documents/{documentId}/annotation-threads?locale=&status=`）、`createDocumentAnnotationThread`（`POST .../annotation-threads`，必选 `Idempotency-Key` 24h 重放，返回 `201` + 强 `ETag`）、`getDocumentAnnotationThread`（`GET .../annotation-threads/{threadId}` + 强 `ETag`）、`deleteDocumentAnnotationThread`（`DELETE .../annotation-threads/{threadId}`，支持可选 `If-Match`，`204`）、`createDocumentAnnotationComment`（`POST .../comments`，必选 `Idempotency-Key`，返回 `201` + 强 `ETag`）、`updateDocumentAnnotationComment`（`PATCH .../comments/{commentId}`，必选强 `If-Match`：`428`/`400`/`412`，轮换 `ETag`）、`deleteDocumentAnnotationComment`（`DELETE .../comments/{commentId}`，支持可选 `If-Match`，`204`）、`resolveDocumentAnnotationThread` / `reopenDocumentAnnotationThread`（`POST .../resolve` / `POST .../reopen`，幂等状态切换，支持可选强 `If-Match`）。
  - 安全 `@提及` 与站内收件箱：`listDocumentAnnotationMentionCandidates`（`GET /documents/{documentId}/annotation-mention-candidates?q=&limit=`，仅返回活跃组织成员 ∩ 对目标文档具备实时 `read` 权限的成员）、`listProjectAnnotationInbox`（`GET /projects/{projectId}/annotations/inbox?scope=&status=&unreadOnly=&cursor=&limit=`，严格按实时 `read` 权限裁剪并排除回收站文档，返回 `unreadMentionCount`）、`markProjectAnnotationInboxRead`（`POST /projects/{projectId}/annotations/inbox/mark-read`，按 `threadIds[]` 或 `markAll: true` 标为已读；归档态允许清理个人已读态）。
- **权限与新增 Problem 错误码**：
  - 复用既有 4 类 Document 角色（`read` 可读/发起/回复/查候选人，线程发起人本人或实时 `edit` 以上可解决/重开/删除整线程，评论作者本人或 `administrator` 可编辑/软删非主评回复；无权或软删文档掩码 `404`；归档态写入返回 `409 ARCHIVED`）。
  - `ANNOTATION_ROOT_COMMENT_UNDELETABLE`（409）：尝试单独删除线程首条主评（`isRoot=true`）时拒绝，须通过删除整个线程移除。
  - `ANNOTATION_MENTION_FORBIDDEN`（422）：提交的 `mentionedUserIds` 包含不存在、已停用或对当前文档无实时 `read` 权限的成员，拒绝创建/编辑并附 `forbiddenUserIds[]`。
  - 在 `P2-T115` 阶段仅交付契约、迁移、codegen 与 `ErrNotImplemented`（`501`）最小路由存根；完整业务运行时归 `P2-T116`。

## Mermaid 渲染缓存契约（0.91.0）

OpenAPI `0.91.0`（245 操作 / 800 contract cases / 1824 protocol cases / 50 protocol sequences）为 PDF（Typst）与 Word（`.docx`）文档导出提供浏览器预渲染图形缓存（Markdown 导出仍保留 ` ```mermaid ` 源码围栏与往返语义）：

- **缺失检查 `findMissingMermaidRenders`（`POST /projects/{projectId}/mermaid-cache/missing`）**：支持显式 `hashes[]` 探测（编辑器保存前/后）或按调用者实时有效权限裁剪后的单篇范围（`documentId`+`locale`+`source`+`revision`）与整库/子树范围（`spaceId`+`rootNodeId`+`locale`+`contentMode`）扫描，只返回尚未命中 `mermaid_render_cache` 的去重 `{ codeSha256, code }`；不可读文档静默跳过且绝不泄露。
- **写入缓存 `putMermaidRenderCache`（`PUT /projects/{projectId}/mermaid-cache`）**：按 `codeSha256`（对统一 `\n` 换行并 `.trim()` 后的源码做 SHA-256）写入固定浅色出版配色的 PNG（`image/png`，1..8 MiB），校验 PNG 头并解析真实像素宽高，写入 RustFS `transfer/mermaid-cache/<projectId>/<codeSha256>-v1.png` 与数据库表 `mermaid_render_cache`（前向迁移 `0067`）。遵循 Project 编辑权限（`Editor+` / `Reviewer`，`Viewer` 返回 `403`）与归档冻结（`409 ARCHIVED`）。对象存储失败返回 `503 STORAGE_UNAVAILABLE`。
- **导出消费与安全兜底**：PDF / Word 导出解析 `mermaidBlock` 时优先按 `codeSha256` 从 `mermaid_render_cache` + RustFS 读取已缓存 PNG 嵌入图形（不再触发 `mermaid_degraded`）；未命中缓存时保留原源码卡片兜底并记录 `mermaid_degraded`。

## 导出记录删除契约（0.90.0）

OpenAPI `0.90.0`（243 操作 / 793 contract cases / 1810 protocol cases / 50 protocol sequences）为传输任务抽屉补上记录清理能力：`deleteTransferJob`（`DELETE /transfer-jobs/{jobId}`）删除一条**终态**任务记录（`succeeded` / `failed` / `cancelled` / `expired`）并提前回收其存储对象（导出制品或导入暂存包），不必等待 24 小时留存清理：

- **权限与掩码**：只有任务发起人或在职 Project 管理员可以删除；其余成员与陌生人都得到同一 `404`（与取消操作一致的掩码规则，任务 id 不可探测）。发起人失去成员资格后同样 `404`——不能再处置任务或制品。
- **状态边界**：非终态任务（`pending_confirm` / `queued` / `running`）返回 `409 TRANSFER_JOB_NOT_DELETABLE`（新增封闭 problem schema `TransferJobNotDeletableProblem`，并入 `TransferJobConflictProblem` oneOf）——先取消、等终态写完再删，记录绝不在 Worker 推进进度时消失；条件写守卫（`DELETE … WHERE status IN (终态)`）同时兜住并发竞态。
- **归档不阻断**：归档 Project/Space 下仍可删除（这是记录卫生，与留存清理同等性质），不触碰 Space 内容；`transfer.job.v1` outbox 派发历史与 Worker 日志不改写。
- **字节回收**：先删存储对象（缺失对象按幂等处理）再删行；对象删除失败时保留行返回 `503 STORAGE_UNAVAILABLE`，由留存清理重试。成功答案为 `204` 无响应体。
- **运行时**：Core 会话事务内实现（`backend/internal/core/transfer_jobs.go`），真实栈矩阵见 `internal/server` 传输集成测试的第 17 阶段；无数据库迁移，不新增事件类型。

## P2-T109 — 文档导入契约（0.89.0）

OpenAPI `0.89.0`（242 操作 / 790 contract cases / 1802 protocol cases / 50 protocol sequences）把迁移 `0066` 预留的 `direction='import'`、`job_type='import_markdown_zip'`、`status='pending_confirm'` 与 `preview_payload` 接成阶段 2 的两步导入契约（[ADR-061](../docs/adr/ADR-061-document-import-export-and-typst-publishing.md) D2/D5/D6）：

- **预检 `previewSpaceImport`（`POST /spaces/{spaceId}/import/preview`）**：一个 `multipart/form-data` 上传（`file` + 客户端原始 `fileName`，可选 `contentSha256` 自校验），只接受 `.md`（`text/markdown`/`text/plain`）、`.docx`（OOXML）与 `.zip`（Markdown 归档）。单篇 `.md`/`.docx` 同步解析为 KDoc V1，返回 `mode=single`：`suggestedTitle`、提交时会写入的 `body`、图片清单 `images[]` 与降级 `warnings[]`；`.zip` 返回 `mode=archive`：完整待建 `tree[]`（`folder`/`document`、目录类文档折叠标记 `directoryFolded`、`entryPath`、逐节点 `depth`/`byteSize` 与 `documentCount`）、`documentCount`/`folderCount`/`imageCount`、同包相对链接统计 `linkStats`（`relativeTotal`/`resolved`/`unresolved`/`external`）与 `warnings[]`。
  - **阻断与可提交性**：仍可枚举的归档问题（路径穿越/绝对路径、膨胀比、条目/文档上限、超过 Space 最大深度 10 层）以 `200` + `state=blocked` + `blockingErrors[]` 返回；此时 `previewJobId` 与 `expiresAt` 必为 `null`，归档**永远不可提交**。只有 `state=ready` 的归档暂存到 `transfer/imports/...` 并返回 1 小时有效的 `previewJobId` 与 `expiresAt`，其任务行是 `pending_confirm` 的 `import_markdown_zip`。整个预检不写任何 Document / Folder / Asset / Revision / Publication；`Idempotency-Key` 在有效期内回放同一 `previewJobId`。
- **确认 `commitSpaceImport`（`POST /spaces/{spaceId}/import/commit`）**：同一 multipart 请求体两种形态。`source=single_file` 重发被预检过的精确字节（`file`、`fileName`、`sourceSha256`）并给出 `title`、可选 `slug`/`position`，同步创建并返回 `201 ImportedDocument`（一个事务内建 Document 身份、单 Locale variant、草稿 WorkingCopy、Space 树节点与图片对应的 Project Asset）；`source=archive_preview` 只带 `previewJobId`（带文件、标题或 slug 一律 `422`），返回 `202 TransferJob` 并把该 `pending_confirm` 任务推进为 `queued`，由 `docfabric-worker` 父到子建树、图片入库/去重、同包 `documentLink` 真实 `documentId` 重写，进度/告警/`ImportJobResult` 通过既有 transfer job 查询体系读取。两种形态都**只写草稿**：不生成 Revision、不提审、不批准、不触碰任何已激活 Publication。
  - 图片：`placeholderAssetId` 是预检正文里 `image` 节点 `assetId` 的确定性占位（KDoc V1 只允许 `assetId`），提交/应用时替换为真实 `assetId`；`resolvedAssetId` 仅在预检时字节已存在于本项目时给出（SHA-256 去重复用，并记 `image_deduplicated`）。`importExternalImages`（默认 `true`）只作用于本次导入；关闭或抓取失败时安全降级为普通链接并记 `external_image_skipped` / `external_image_fetch_failed`，绝不阻断整次导入。
  - `assetFolderId`（可空）是可选的 Project 素材目录；`parentNodeId` / `position` 决定 Space 树落点，归档以该父节点为第一层的父。
- **覆盖预检 `previewDocumentImport`（`POST /documents/{documentId}/import/preview?locale=`）**：`Editor+`；归档 `409 ARCHIVED`，不可见文档或缺失/归档 Locale variant 均为同一 `404`（语种永不合并）。响应返回应用时会写入的 `body`、`images[]`、`warnings[]`、上传字节的 `sourceSha256`，以及当前草稿 `workingCopyVersion`（响应头 `ETag` 与之一致），供 `KdocDiffView` 对比；不写草稿/Revision/提审/Publication。归档上传在此以 `IMPORT_UNSUPPORTED_FORMAT` 拒绝。
- **覆盖应用 `applyDocumentImport`（`POST /documents/{documentId}/import/apply?locale=`）**：强 `If-Match` 必须等于对应预检返回的草稿 `workingCopyVersion`：缺失 `428 PRECONDITION_REQUIRED`、弱标签/列表/通配符 `400 MALFORMED_REQUEST`、过期 `412 DOCUMENT_CONFLICT`（携带既有冲突上下文供冲突弹窗直接消费）。`sourceSha256` 必须描述上传的精确字节，否则在 `/sourceSha256` 报 `422`；因此应用永远只写它预检过的那份内容。只替换 `body`，`title`/`audience`/`approvedRevision` 保持不变；图片先在所属 Project 内上传或 SHA-256 复用，再提交草稿事务（失败不会留下半份草稿）；`revisionCreated` 恒为 `false`。
- **错误码（封闭集合）**：`IMPORT_UNSUPPORTED_FORMAT`（`422`，非 `.md`/`.docx`/`.zip` 或该入口不支持该格式；`acceptedFormats[]` 列出该入口接受值）、`IMPORT_ARCHIVE_UNSAFE`（`422`，路径穿越/绝对路径/膨胀比/条目上限）、`IMPORT_TREE_DEPTH_EXCEEDED`（`422`，`maxDepth=10` 与实测 `depth>=11`）、`IMPORT_PREVIEW_EXPIRED`（`410`，确认时暂存包未知/他人/已提交/超过 1 小时，唯一恢复是重新上传）、`IMPORT_PAYLOAD_TOO_LARGE`（`413`，`scope` 为 `single_file`/`archive_upload`/`archive_expanded`，`limitBytes` 为配置上限）。归档预检的 `blockingErrors[]` 复用同一封闭集合（`IMPORT_PREVIEW_EXPIRED` 除外，它是确认阶段专有）；`ImportBlockingCode` 与 `ImportRejectedProblem` 保证预览中可解释的错误与请求被拒的错误使用同一套词汇，不引入第二套私有编码。
  - 与既有错误码的关系：`403 FORBIDDEN` 与 `404 NOT_FOUND` 沿用全局语义（`Viewer`/`Reviewer` 为 `403`，不可见 Space/Document 为 `404`）；归档为 `409 ARCHIVED`；`413` 是本契约新增的唯一状态码（此前没有上传体量问题）。
- **降级告警分类（`ImportWarningCode`，19 项封闭枚举）**：`html_stripped`/`front_matter_removed`（Markdown 结构剥离）、`style_ignored`/`comment_removed`/`tracked_changes_flattened`/`text_box_flattened`/`header_footer_ignored`/`macro_ignored`（`.docx` 不受支持元素的结构化降级）、`math_degraded`（复杂宏降级为等宽源码）、`table_merged_cells_flattened`（合并单元格无法表达时拍平）、`image_unavailable`/`image_deduplicated`（图片不可用或按 SHA-256 复用既有 Asset）、`external_image_skipped`/`external_image_fetch_failed`（关闭抓图或 SSRF/超时/非图片降级为普通链接）、`link_target_unresolved`/`link_target_outside_archive`（同包相对链接悬空或指向包外，降级为纯文本）、`path_normalized`/`system_file_ignored`/`empty_folder_skipped`（归档条目清洗与跳过）。告警只描述内容被丢弃/拍平/降级/复用，绝不静默改语种、改草稿状态或改图片字节；每条带 `code`、`message`（≤500）与 `path`（归档条目/OOXML part/URL，或 `null` 表示整包级）。`ImportWarningCode` 与 `ExportWarningCode` 是两个独立封闭枚举（同名值 `math_degraded`、`image_unavailable` 各有独立 Go 常量），导入告警永不复用导出告警语义。
- **零写入与边界**：四个操作均不生成 Revision、不提审、不批准、不改任何已激活 Publication；`Editor+` 之外 `403`，归档 `409 ARCHIVED`。`ImportJobResult` 只出现在 `import_markdown_zip` 任务上（`TransferJob.importResult` 可选字段，导出任务省略），统计 `foldersCreated`/`documentsCreated`/`assetsUploaded`/`assetsReused`/`linksResolved`/`linksUnresolved` 与最终 `warnings[]`。阶段 2 复用同一张 `document_transfer_jobs` 与既有任务查询/取消/下载接口，**不新增迁移**（`0066` 已预留全部列与约束）。
- **上传传输规则**：四个操作都只接受 `multipart/form-data`；`file` 是二进制 part，其余字段是文本 part。`fileName` 的扩展名与字节嗅探必须一致，否则 `422 IMPORT_UNSUPPORTED_FORMAT`（服务端不信任 part 的 `Content-Type`）。整包受声明上限约束（`413 IMPORT_PAYLOAD_TOO_LARGE` 的 `scope` 说明命中的是单篇、归档上传还是解压总量）。预检契约把二进制 part 记为它的精确 UTF-8 夹具文本，因此同一份 Ajv 校验既能拒绝未知 part，也能验证 `additionalProperties: false` 与两形态的 `if/then` 规则。

### P2-T111 运行时实现（本契约已全部接通）

四个操作均已由真实业务处理器实现（`backend/internal/core/document_import.go`、`transfer_assets.go`、`backend/internal/worker/transfer_import_jobs.go`），`core:integration` 因此取消了 4 条 runtime-pending 豁免：`pnpm core:integration` 现在要求 242 个声明操作 **100% 有真实 HTTP 抓包**（3868 个响应、114 个 joint）。

- **权限与归档先于一切**：Space 范围（preview/commit）与文档范围（preview/apply）都在各自的认证事务里先解算 Project 准入、Space/Document 可见性（不可见即同一 `404`）与有效角色；`Viewer`/`Reviewer` 为 `403 FORBIDDEN`，归档 Project/Space/variant 为 `409 ARCHIVED`。`applyDocumentImport` 的 `If-Match` 判定排在授权之后、正文解析之前：缺失 `428`、弱标签/列表/通配符 `400`。
- **图片入库与去重（`transfer_assets.go`）**：本地/内嵌图片按格式白名单（PNG/JPEG/WebP/GIF/SVG）与单图 `8 MiB` 上限校验后写入 RustFS 并建 `assets` + `asset_versions`；同 Project 内按字节流 SHA-256 命中**活跃** Asset（已退役 Asset 永不复用）即复用其 `assetId` 并记 `image_deduplicated`。外链图片在 `importExternalImages=true` 时复用 `asset_import.go` 的 SSRF 防护（解析期私有/环回/元数据地址拦截、拨号期 IP 固定、逐跳重定向复检）与 8 MiB/可解码校验后走同一去重；关闭开关记 `external_image_skipped`、抓取/SSRF/非图片失败记 `external_image_fetch_failed`，两者都安全降级为普通 `link`（保留 alt 文案与 URL），绝不阻断导入。未解析到字节的图片降级为「图片不可用」段落。对象总是先写存储再写元数据，事务回滚时用补偿删除避免孤儿对象。
- **预检零写入**：单篇 `.md`/`.docx` 同步解析只读探测既有 Asset（仅填 `resolvedAssetId` 与 `image_deduplicated`）；`.zip` 预检在 `state=ready` 时暂存 `transfer/imports/<orgId>/<jobId>/upload.zip` 并写一条 `pending_confirm` 任务（`expires_at=now()+1h`），`state=blocked` 时不写任何对象或任务行。预检的 `Idempotency-Key` 在 24h 内回放同一 `previewJobId` 与同一 `expiresAt`。
- **确认落盘**：`source=single_file` 校验 `sourceSha256` 与字节精确匹配后，在一个事务里依次写图片 Asset、Document 身份、单 Locale variant、草稿 WorkingCopy（空 `approvedRevision`/`draft`）、Space 树节点，返回 `201 ImportedDocument`（`ETag` 为带引号的 `workingCopyVersion`）；`source=archive_preview` 校验 `previewJobId` 归属/`pending_confirm` 状态/未过期后推进为 `queued` 并写 `transfer.job.v1` 事件，返回 `202 TransferJob`。未知/他人/已提交/过期预览统一 `410 IMPORT_PREVIEW_EXPIRED`。审计仍写既有 `core.change.v1` 词汇（`document-create` / `draft-save`），不扩展封闭枚举。
- **Worker 批量建树（`transfer_import_jobs.go`）**：一个事务内按 `ParsedArchive.OrderedDocs` 父到子顺序建 Folder 与 Document（目录类文档折叠为带子节点的 `document`），按父节点实算 `ParentDepth` 并在预检期执行 10 层拦截；先给每篇分配真实 `documentId`，再把同包 `documentLink.attrs.documentId` 从 `imp_doc_*` 重写为真实身份、图片占位替换为真实 `assetId`，逐篇过 KDoc 校验后写草稿；`progress_current/progress_total` 随建树提交推进，结束后写 `ImportJobResult`（`foldersCreated`/`documentsCreated`/`assetsUploaded`/`assetsReused`/`linksResolved`/`linksUnresolved`/`warnings`）并**立即删除已消费的暂存 ZIP**。未确认的暂存包由既有 `transfer_cleanup` 在 1h TTL 到期后删除对象并将任务终结为 `IMPORT_PREVIEW_EXPIRED`（`0066` 不允许 import 行进入 `expired`，该状态专用于导出制品）。
- **零副作用不变量**：导入的任何路径都不生成 Revision、不提审、不批准、不触碰 Publication；覆盖只替换草稿 `body`，`title`/`audience`/`approvedRevision` 保持原值，重复应用旧 `If-Match` 仍得 `412`。

Markdown/ZIP/OOXML 解析引擎来自 `P2-T110`；Admin-Web 向导与 Diff 覆盖 UI 归 `P2-T112`。

## P2-T103 — 文档导出与传输任务契约（0.88.0）

OpenAPI `0.88.0`（238 操作 / 764 contract cases / 1754 protocol cases / 50 protocol sequences）additively introduces the management-side Document export surface and reuses one durable job table for both phases ([ADR-061](../docs/adr/ADR-061-document-import-export-and-typst-publishing.md) D2/D3/D6):

- **同步单篇导出（`exportDocument`，`POST /documents/{documentId}/export`）**：请求体 `DocumentExportRequest` 固定 `format`（`markdown` | `docx`）、`locale`、`source`（`working_copy` | `approved` | `revision`）与必填可空 `revision`；`source=revision` 时 `revision` 必须是正整数，另外两种来源必须是 `null`（OpenAPI `if/then/else` 与后端校验一致，避免"看起来指定了修订却没生效"）。响应为二进制流：`format=markdown` 且正文不含 Asset 引用时 `text/markdown`，含图时 `application/zip`（`<name>.md` + `assets/`），`format=docx` 恒为 `application/vnd.openxmlformats-officedocument.wordprocessingml.document`；`Content-Disposition` 为 RFC 6266 `attachment; filename="…"`。这是**读操作**：不产生 Revision、Publication、editorial 状态或任务行，也不写审计事件；已归档 Project/Space 仍可导出用于留存。缺失 Locale 变体、缺失已批准修订均为 `404`，绝不跨 Locale 合并或静默回退。既有正文为空时返回可识别错误码 `EXPORT_EMPTY_SCOPE`（`422`），不产出空文件。
- **告警摘要（`X-DocFabric-Export-Warnings`）**：同步导出为单一字节流，无法在体内携带摘要，因此 200 响应**必选**该响应头，值为告警码数组的 JSON 文本（无损时为 `[]`）。封闭告警码集合 `ExportWarningCode`：`missing_locale`、`no_approved_revision`、`snippet_unavailable`、`document_ref_unavailable`、`image_unavailable`、`table_merged_cells_flattened`、`math_degraded`、`mermaid_degraded`、`link_target_outside_scope`、`attachment_metadata_only`、`filename_normalized`。告警只描述降级，不代表授权变化。
- **异步单篇 PDF（`createDocumentExportJob`，`POST /documents/{documentId}/export-jobs`）**：请求体 `DocumentPdfExportRequest`（`locale`、`source`、`revision`、可空 `pdfOptions`），必填 `Idempotency-Key`，成功返回 `202 TransferJob`。仅 `Editor+` 可触发；未部署离线 Typst 工具链时返回 `503 EXPORT_RENDERER_UNAVAILABLE`，不排队无法执行的任务（Markdown/Word 同步导出不受影响）。
- **异步整库/子树导出（`createSpaceExportJob`，`POST /spaces/{spaceId}/export-jobs`）**：请求体 `SpaceExportRequest` 固定 `format`（`pdf` | `docx_zip` | `markdown_zip`）、单一目标 `locale`、`contentMode`（`approved` | `latest_draft`）与可空 `rootNodeId`；`pdfOptions` 仅对 `format=pdf` 有意义，另外两种格式必须为 `null`（否则 `422`），避免调用方误以为 ZIP 遵守了 PDF 版式。仅 `Editor+` 可批量导出；`Viewer`/`Reviewer` 为 `403`。导出树按调用者实时 Document 权限裁剪：无权文档**静默排除**，绝不进入制品、计数或 `warnings[].documentIds`。`contentMode=approved` 仅收录目标 Locale 已批准修订，缺失时记 `missing_locale` / `no_approved_revision` 而非混入草稿；裁剪后无可见文档的空目录自动剪枝；若最终没有任何可导出文档则 `422 EXPORT_EMPTY_SCOPE`（准入时看起来非空、Worker 裁剪后为空的同一任务以相同错误码失败）。
- **任务列表/详情/取消/鉴权下载**：`listProjectTransferJobs`（`GET /projects/{projectId}/transfer-jobs`，游标分页，`createdAt DESC`，支持 `direction`/`status`/`jobType` 过滤，无权限 `403`）、`getTransferJob`（`GET /transfer-jobs/{jobId}`，不可见任务 `404` 掩码）、`cancelTransferJob`（`POST /transfer-jobs/{jobId}/cancel`，仅发起人或项目管理员；终态返回 `409 TRANSFER_JOB_NOT_CANCELLABLE`，归档冻结写操作 `409 ARCHIVED`，但已产出制品仍可下载）、`getTransferJobArtifact`（`GET /transfer-jobs/{jobId}/artifact`，仅发起人或项目管理员且需实时项目访问权；无字节 `409 TRANSFER_ARTIFACT_UNAVAILABLE`，过期 `410 TRANSFER_ARTIFACT_EXPIRED`）。
- **零公开链接**：制品下载只走上述 Core 鉴权接口并恒为 `Cache-Control: no-store`；**绝不签发**签名 URL、公开分享链接或能力令牌。`TransferJobArtifact` 只暴露 `mediaType`/`filename`/`byteSize`/`sha256`/`expiresAt`/`downloadAvailable`，不暴露存储键。
- **`pdfOptions` 封闭集合（`PdfOptions`）**：`paperSize`（`A4` | `Letter`）、`includeCover`、`coverTitle`（≤120）、`coverSubtitle`（≤200）、`coverLogoAssetId`、`includeToc`、`tocDepth`（1..4）、`numberSections`、`headerText`/`footerText`（≤120）。未列出的键一律 `422`，不静默忽略。
- **数据库前向迁移 `0066_document_transfer_jobs.sql`**：历史 `0001`–`0065` 逐字节不变，新增 `document_transfer_jobs`（66 迁移 / 133 表 / 42 `z_core_change`），闭合 `direction`/`job_type`/`status` 枚举、方向与任务类型配对、JSONB 三槽对象约束、制品元数据全有或全无（含 `artifact_sha256` 64 位小写十六进制、非负字节数、`artifact_media_type` 形状）、`succeeded`/`expired` 导出必须有制品、进度与重试边界、`expires_at > created_at`，并建立 Worker 领取 `(status, available_at)`、项目任务 `(project_id, created_at DESC)` 与过期清理 `(expires_at) WHERE artifact_storage_key IS NOT NULL` 三个索引。阶段 2 复用同一张表：`direction='import'`、`import_markdown_zip` 与 `preview_payload` 已预留，但 `0.88.0` **不含任何导入端点**（归 `P2-T109` 的 `0.89.0`）。

以上端点在本任务仅完成契约、迁移与生成物；运行时导出流水线（含 `EXPORT_RENDERER_UNAVAILABLE` 与 `TRANSFER_ARTIFACT_*` 的实际产生路径）归 `P2-T104`～`P2-T106`，在此之前处理器如实返回 `501`，不伪造制品或任务。

## P9-T008 — 双端混合检索与 Grounded RAG 问答契约（0.85.0）

OpenAPI `0.85.0` additively extends search responses and introduces dual-end Grounded RAG SSE endpoints (ADR-030, ADR-041, ADR-059 D3/D6/D7):

- **双端混合检索与平滑降级（`searchProject` / `searchSite`）**：
  - `ProjectSearchResult` 与 `SiteSearchResult` 增量新增可选 `searchMode`（`hybrid` / `keyword_fallback`）；`ProjectSearchHit` 与 `SiteSearchHit` 增量新增可选 `blockId` 与 `headingPath` 锚点定位字段，未携带时完全向后兼容既有客户端。
  - 当组织 AI 总开关、对应项目 `knowledgeAssistantEnabled` 或站点 `hybridSearchEnabled` 开启且 Embedding 模型与 `docfabric_*_chunks_v1`（按组织维度路由至 `vec_d<N>`）就绪时执行混合检索并返回 `searchMode: "hybrid"`；若未配置、模型重建中或 Embedding 上游故障/超时，无感回退既有 BM25 索引返回 `200` 与 `searchMode: "keyword_fallback"`。
- **Grounded RAG 多轮问答 SSE（`askProjectAi` / `askPublicSiteAi`）**：
  - 管理端 `POST /projects/{projectId}/ai/ask`（`askProjectAi`）要求有效 Project 成员、组织 `enabled=true` 与项目 `knowledgeAssistantEnabled=true`（关闭返回 `403 AI_FEATURE_DISABLED`），严格按查询期 Space/Document 权限裁剪召回 Chunk（Project FAQ 与 API 定义对当前 Project 成员可见）。
  - 读者端 `POST /public/sites/{siteId}/ai/ask`（`askPublicSiteAi`）接受匿名公开或受限站可选凭证（`[{}, {bearerAuth}, {cookieAuth}]`）：每请求复用 `LoadServingPublication` 绑定数据库当前激活 head，未知/停用/未激活站点统一匿名 `404` 零泄露；受限站点实时鉴权（无凭证 `401`、无 Project 角色通用 `403`，零标题/零计数）；公开站点按 `rateLimitRpm` 实施滑动窗口限流（`429 AI_RATE_LIMITED` + `Retry-After`）。
  - 请求体 `AiAskRequest` 包含 `query`（`1..1000` 字符）、可选 `history`（服务端截断最近轮数与字符预算）、可选 `locale` 与可选 `anonymousSessionId`；SSE 响应复用 `delta` / `citations`（`AiCitation` 含 `index`、`kind`、`id`、`title`、`headingPath`、`blockId`、`route`、`snippet`） / `done` / `error` 帧，零依据或低相关度时返回 `finishReason: "grounded_refusal"` 且零引用，`ai_usage_events` 仅记录零正文元数据。

## P9-T003 — AI 写作 SSE 引擎与翻译预检契约（0.83.0）

OpenAPI `0.83.0`（201 操作）additively introduces the author-side AI authoring SSE stream and declares the variant translation & draft application routes completed in `P9-T004`:

- **流式行内写作与选区翻译**：`POST /projects/{projectId}/ai/authoring/stream`（`streamProjectAiAuthoring`）要求目标 Document（含所属 Space 非归档）或 FAQ 具备 `Editor+` 写权限、组织 AI 总开关 `enabled=true` 且项目 `authoringEnabled=true`（关闭开关统一返回 `403 AI_FEATURE_DISABLED`；归档 Project/Space/Locale 返回 `409 ARCHIVED`；限流返回 `429 AI_RATE_LIMITED` + `Retry-After`/`X-RateLimit-*`；未配置或上游不可用返回 `503 AI_UNAVAILABLE`）。
  - 请求体 `AiAuthoringStreamRequest` 固定 `targetType`（`document|faq`）、`entityId`、`locale`、`action`（`draft|continue|rewrite|polish|expand|shorten|tone|fix_grammar|translate_selection|structurize`）及上下文载荷；`translate_selection` 必须携带 `targetLocale`，`tone` 必须携带 `tone`（`formal|plain|technical`）。
  - 成功响应复用 P9-T001 冻结 SSE 帧：`delta` 可附带经服务端受控转换器校验合法的 `kdocPreview`（保留单一兼容源块 `blockId`、屏蔽 HTML/脚本与伪造引用节点）；`done` 固定携带 `finishReason` / `usage` 并可附带只读 `contextMeta`（如 `useProjectKnowledge=true` 在阶段 A 安全降级时返回 `{ knowledgeRequested: true, knowledgeAvailable: false, degradedReason: "project_knowledge_not_enabled" }`）；`error` 返回封闭 Problem 载荷；客户端断开连接立即取消上游 HTTP 请求，不写入正文到 `ai_usage_events`。
- **整篇变体翻译与乐观锁应用契约（业务执行归 `P9-T004`）**：
  - `POST /documents/{documentId}/ai/translate-variant`（`translateDocumentVariant`）：携带必填 `Idempotency-Key` 触发整篇结构化异步翻译 `202 AiJob`，冻结 `401/403/404/409/422/429` 拒绝语义与 `AiVariantTranslationPreview` 暂存预览结构；
  - `POST /ai/jobs/{jobId}/apply`（`applyAiJob`）：携带目标 `WorkingCopy` 强 `If-Match` 将已成功翻译任务应用到草稿，仅更新 `WorkingCopy`（`200 WorkingCopy` + `ETag`），不产生 `Revision`、不提审、不发布。

## P9-T001 — AI 底座契约与 SSE / 429 协议约定（0.82.0）

See [ADR-059](../docs/adr/ADR-059-ai-authoring-translation-and-rag-knowledge-assistant.md), [AI 功能规格](../docs/design/ai-capabilities-spec.md) and [AI 实施计划](../docs/plans/ai-capabilities-plan.md). OpenAPI `0.82.0`（198 操作 / 646 contract cases / 1402 protocol entries / 48 protocol sequences）additively defines the Phase 9 AI foundation configuration, job control, and zero-content usage contracts (runtime handlers and Admin UI follow in `P9-T002`):

- **分层配置与强 ETag 乐观并发**：
  - `GET/PUT /organizations/{organizationId}/ai/settings`（`getOrganizationAiSettings` / `replaceOrganizationAiSettings`）：组织管理员维护总开关 `enabled` 与 `chat` / `embedding` / `vision`（二期预留）配置；`PUT` 必须携带强 `If-Match`（缺失 `428`、过期 `412 RESOURCE_CONFLICT`）；`apiKey` 只写不回显，所有读响应仅返回 `hasApiKey: true|false`；自定义 `baseUrl` 须为合法 `http(s)` URL 且在运行时经 SSRF 校验；`POST /organizations/{organizationId}/ai/test-connection`（`testOrganizationAiConnection`）仅组织管理员可触发非持久化探活。
  - `GET/PUT /projects/{projectId}/ai/settings`（`getProjectAiSettings` / `replaceProjectAiSettings`）：项目管理员维护 `authoringEnabled` 与 `knowledgeAssistantEnabled`（默认均为 `false`），`PUT` 须携带强 `If-Match` 且受 Project 归档冻结（`409 ARCHIVED`）。
  - `GET/PUT /sites/{siteId}/ai/settings`（`getSiteAiSettings` / `replaceSiteAiSettings`）：项目管理员或站点负责人维护 `hybridSearchEnabled`、`readerQaEnabled` 与 `rateLimitRpm`（`1..120`，默认 `20` 且受平台上限封顶），`PUT` 须携带强 `If-Match` 且受 Project 归档冻结（`409 ARCHIVED`）。
- **通用异步任务与零正文计量**：
  - `GET /projects/{projectId}/ai/jobs`（`listProjectAiJobs`，游标分页，按 `createdAt DESC` 排序并支持 `status`/`jobType` 过滤）、`GET /ai/jobs/{jobId}`（`getAiJob`）、`POST /ai/jobs/{jobId}/cancel`（`cancelAiJob`，终态不可取消返回 `409 AI_JOB_NOT_CANCELLABLE`，归档返回 `409 ARCHIVED`）；`AiJobType` 包含 `translate_variant` 与二期预留值 `generate_faq_drafts`、`generate_api_guide`、`generate_asset_alt_text`。
  - `GET /organizations/{organizationId}/ai/usage`（`getOrganizationAiUsage`）与 `GET /projects/{projectId}/ai/usage`（`getProjectAiUsage`）：基于 `ai_usage_events`（90 天保留期、零正文/零提问内容持久化）按 UTC 日期范围聚合请求数、Token 与平均延迟（按功能与模型拆分）。
- **后续流式端点通用 SSE 事件帧（供 `P9-T003` / `P9-T008` 复用）**：
  - 全部 AI SSE 流式响应固定 `Content-Type: text/event-stream; charset=utf-8` 与 `Cache-Control: no-store`，每帧均为封闭 JSON 载荷：
    - `event: delta` → `{ "text": "...", "kdocPreview"?: { ... } }`
    - `event: citations` → `{ "citations": [{ "index": 1, "kind": "document|faq|api_contract", "id": "...", "title": "...", "headingPath": [...], "blockId"?: "...", "route"?: "...", "snippet": "..." }] }`
    - `event: done` → `{ "finishReason": "stop|grounded_refusal|cancelled", "usage": { "promptTokens": 0, "completionTokens": 0 } }`
    - `event: error` → 标准 Problem 结构 `{ "code": "...", "message": "...", "status": 503 }`（用于 SSE 建流后上游中断或超限提示）。
- **AI 网关 `429` 限流头规范**：
  - 公开站点或管理端 AI 请求触发滑动窗口限流时，统一返回 HTTP `429 Too Many Requests`（`application/problem+json`）、`Cache-Control: no-store` 与必选整数秒响应头 `Retry-After: <seconds >= 1>`；同时可附带标准观测头 `X-RateLimit-Limit`、`X-RateLimit-Remaining`、`X-RateLimit-Reset`（Unix epoch seconds）。

## P3-T038 — 站点模板与受控外观契约（0.81.0）

See [ADR-058](../docs/adr/ADR-058-site-templates-appearance-and-reader-ux.md), [功能规格](../docs/design/site-templates-spec.md) and [实施计划](../docs/plans/site-templates-plan.md). OpenAPI `0.81.0`（186 操作 / 613 contract cases / 1329 protocol entries / 47 protocol sequences）additively extends Site presentation theme and appearance contracts without breaking existing `overrides`-only callers:

- **受控外观封闭模型**：新增 `SiteColorMode`（`light | dark | system`）、`SiteHomeMode`（`portal | first-doc`）、`SiteContentWidth`（`standard | wide`）、`SiteAppearance`、`SiteAppearanceAnnouncement`、`SiteAppearanceHero`、`SiteAppearanceLink`、`SiteAppearanceFooter`、`SiteAppearanceFooterColumn`；所有外链限制安全协议（仅允许 `/` 非 `//` 相对路径或 `http(s)://`，拒绝 `javascript:`、`data:` 等协议），并限定 `headerLinks <= 5`、`hero.quickTopics <= 6`、`footer.columns <= 2`（每列 `links <= 6`），禁止任意 CSS/HTML/JS 注入。
- **模板预设与解析扩展**：`ThemePreset` 增量新增 `lightTokens`、`darkTokens`、`recommendedHomeMode`、`recommendedWidth`、`description` 并保留既有 `tokens`；`SiteTheme`、`SiteThemeResolution` 与 `SiteThemeResolutionV2` 增量扩展可选 `presetKey`、`darkTokens`、`appearance`、`activeAppearance`（`activePublicationId === null` 时不得返回非空 `activeAppearance`）；`ReplaceSiteTheme` 支持可选 `presetKey`、`overrides`、`appearance`（`minProperties: 1`），仅传 `{ overrides }` 的历史调用方完全向后兼容。
- **Publication V3 & PostgreSQL Migration `0061_site_appearance.sql`**：`packages/publication-schema/schema-v3.json` 在 `$defs.theme` 可选扩展 `presetKey`、`darkTokens` 与冻结资产引用的 `appearance`（V1/V2 与历史 V3 保持兼容）；迁移 `0061` 为 `site_theme` 新增 `appearance jsonb NOT NULL DEFAULT '{}'::jsonb` 与 `core_site_appearance_shape()` 闭合触发器（61 迁移 / 125 表 / 42 `z_core_change`），保留既有 `core_site_theme_shape()` 8 色校验与全部历史迁移 `0001`～`0060` 逐字节不变。

## P2-T080 — 产品版本退役契约收口（0.80.0）

See [ADR-057](../docs/adr/ADR-057-retire-product-versions-and-publication-v3.md), [Spec](../docs/design/retire-product-versions-spec.md) and [实施计划](../docs/plans/retire-product-versions-plan.md). OpenAPI `0.80.0`（186 操作）retires project-level `ProjectVersion` and all product-version applicability/filtering semantics across Core, Search, Events, Publications, and PostgreSQL:

- **Endpoint & Schema Retirement**：删除 `listProjectVersions`、`createProjectVersion`（`GET/POST /projects/{projectId}/versions`）、`getProjectVersion`、`updateProjectVersion`（`GET/PATCH /versions/{versionId}`）、`ProjectVersion`、`ProjectVersionList`、`CreateProjectVersion`、`UpdateProjectVersion`、`VersionKey`、`VersionStatus`、`ProductVersionIds`、`VersionKeyProblem`（`409 VERSION_KEY_EXISTS`）与参数 `VersionId`。
- **Field & Enum Cleanup**：从 `Project`/`UpdateProject` 移除 `defaultProductVersionId`；从 Document / FAQ / API Definition 全量读写 DTO 与 `ProjectSearchHit` 移除 `applicableProductVersionIds` 与 `applicableProductVersionKeys`；从 `SiteDraft`/`SiteSourceResolution`/`SiteNavigationResolution`/`searchProject` 移除 `productVersionId`；从 `LocaleResolution`/`SiteSourceFaqResolution`/`SiteSourceApiResolution`/`PublicationSnapshotSummary`/`PublicationSnapshotFaqSummary`/`PublicationSnapshotApiSummary` 移除 `excludedVersionMismatch`；从 `PublicationReferenceDiagnostic.reason` 移除 `version_excluded`，从 `SiteSourceApiEntry.excludedReason`/`NavigationUnusableReason` 移除 `version_mismatch`。
- **Publication V3 & FAQ Payload V3**：新立 `schema-v3.json`（`schema: "publication", version: 3`，无 `productVersion`）与 `faq-payload-v3.schema.json`（`schema: "faq-payload", version: 3`，无 `applicableProductVersionIds`），保持 V1/V2/FAQ V1 逐字节不变供历史制品只读与回滚兼容。
- **Core Events V1 & Search Projection Schema**：`api/events/change.schema.json` 移除 `version-create`、`version-update`（69 operations）与 `project_version`（40 kinds）；`packages/search-projection-schema` 全部 admin 文档与 `manifest.json` 移除 `applicableProductVersionIds`、`project_versions` 与 `project_version`。
- **PostgreSQL Migration `0060_retire_product_versions.sql`**：原地清洗 `sites.draft`、`DROP COLUMN` 业务表版本列、重建无 `product_version_filter` 的 `search_query_metrics_reader_filters` 约束、删除 3 张版本表与 `core_version_status`（60 迁移 / 125 表 / 42 `z_core_change`），保留历史不可变 `publications.manifest`/`outbox_events`/`core_change_audit`。

## P2-T074 — 空间统一树、复制与多语言契约及 Collection 退役（0.79.0）

See [ADR-056](../docs/adr/ADR-056-space-unified-tree-and-authoring.md), [Spec](../docs/design/space-unified-tree-spec.md) and [实施计划](../docs/plans/space-unified-tree-plan.md). OpenAPI `0.79.0`（190 操作 / 608 contract cases / 1351 protocol entries / 49 protocol sequences）retires the multi-parent Collection model without a compatibility layer and delivers the formal contract, migration `0059`, and Go/TS codegen foundation:

- **Collection 退役**：删除 `listCollections`、`createCollection`、`getCollection`、`updateCollection`、`updateDocument`（`PATCH /documents/{documentId}`）、`Membership`、`Document.collections`/`primaryCollectionId`、`collectionId` 查询过滤、`SiteSource(kind='collection')` 与 `SiteNavigationNode(kind='collection')`；变更事件目标移除 `collection`/`collection_membership` 并新增 `space_node`（41 kinds / 71 operations）。
- **统一单父级空间树（`space_nodes`）**：
  - `GET /spaces/{spaceId}/tree`（`getSpaceTree`，可选 `?locale=`）：返回按权掩码的统一空间树（`folder` + `document`）及每节点强 `ETag`；受限父文档在读响应中隐藏并使可读子文档自动上浮至最近可见祖先或 Space 根，零 ID/标题/计数泄露。
  - `POST /spaces/{spaceId}/folders`（`createSpaceFolder`，必填 `Idempotency-Key` 24h 重放）：在 Space 根或其他 `folder` 下新建 `f_` 短 ID 纯容器节点（禁止置于 `document` 下，数据库触发器 `core_space_node_hierarchy()` 与服务校验双重强制）。
  - `PATCH /spaces/{spaceId}/nodes/{nodeId}`（`updateSpaceNode`，必填强 `If-Match`）：重命名/改 Slug（仅 `folder`）或同空间移动/混排 `position`（同事务重排受影响兄弟组并轮换变更节点令牌）。
  - `DELETE /spaces/{spaceId}/nodes/{nodeId}`（`deleteSpaceFolder`，必填强 `If-Match`）：仅允许删除空且未被同项目 `site_sources`/`site_navigation` 引用的 `folder`（`document` 节点返回 422；非空返回 `409 FOLDER_NOT_EMPTY`；站点引用中返回 `409 NODE_IN_USE`）。
- **Document 树定位、复制与多语言变体**：
  - `POST /spaces/{spaceId}/documents` 新增可选 `parentNodeId`、`position`（缺省追加至 Space 根末尾）；`Document` 读模型携带 `parentNodeId`、`position`、`ancestorPath`；`listProjectDocuments` / `listSpaceDocuments` 移除 `collectionId` 并新增同 Space `subtreeRootNodeId` 过滤（`listProjectDocuments` 传 `subtreeRootNodeId` 须同时传 `spaceId`）。
  - `POST /documents/{documentId}/duplicate`（`duplicateDocument`，必填 `Idempotency-Key`）：支持同空间或同项目其他可写 Space（`targetSpaceId`），支持 `localeMode: "all" | "single"` 与 KDoc 块 ID / `#blockId` 锚点重映射，创建干净 `draft` 副本（绝不复制历史修订、审核决定、`document_grants` 或治理日期）。
  - `POST /documents/{documentId}/variants`（`createDocumentVariant`，必填 `Idempotency-Key`）：为已有文档新增语言变体（支持基于已有语言 `working_copy`/`approved_revision` 复制底稿或空白创建），重复语言返回 `409 VARIANT_ALREADY_EXISTS`。
- **站点来源与导航 `subtree` 化**：`SiteSource`、`SiteSourceResolutionEntry`、`SiteNavigationNode`、`ResolvedNavigationNode`、`NavigationLostSource` 与 `NavigationAvailableEntry` 将 `collection` / `collectionId` / `missing_collection` 替换为 `subtree` / `rootNodeId` / `missing_node`；历史 Publication 与 `apps/site-renderer` 零改动。
- **迁移 `0059_space_unified_tree.sql`**：支持空库与 `0058→0059` 存量无损升级（59 迁移 / 128 表），并在 `P2-T074` 阶段以受控 501 边界衔接 T075～T077 运行时实现。

## P3-T037 — 导航文档层级（0.78.0）

OpenAPI `0.78.0`（189 操作 / 599 contract cases / 1339 protocol entries）additively allows a `page` navigation node to own manual child pages:

- `SiteNavigationNode.kind == "page"` 的 `children` 从固定 `null` 放宽为 `SiteNavigationNode[] | null`；`group`/`collection` 结构不变。父节点仍是一条真实文档链接（保留 `documentId`/`route`/发布状态），子节点独立参与路由唯一性、层级上限（4）、可见性与发布状态解析。
- `ResolvedNavigationNode` 对 `page` 返回解析后的 `children`（父文档自身状态与各子项状态互不覆盖）；`SiteNavigationResolution` 的冲突、`lostSources`、可用内容调色板继续覆盖整棵树。
- Publication Manifest V1/V2 的导航 `page` 节点新增可选 `children[]`（同一 `navNode` 递归形状）；旧快照不含该字段仍有效。Core 快照生成保留父节点自身 `target` 与路由，并递归降级子节点。
- 迁移 `0058` 放宽 `core_site_navigation_shape()`：`page` 的 `children` 允许数组或 `null`；深度/节点数/唯一 id/唯一路由/同 Project 引用等约束仍由同一递归遍历强制执行。
- 行为不变项：Collection 引用仍只产生只读生成子项，不能拥有手写子节点；`page` 子节点不改变 Space/Collection ACL、Document 归属或 Publication 激活语义。

## P3-T033 — 构建期链接解析、摘录冻结与诊断（0.77.0）

See [ADR-055](../docs/adr/ADR-055-author-centric-document-links-and-excerpts.md) and [实施计划](../docs/plans/document-links-excerpts-plan.md). OpenAPI `0.77.0`（189 操作 / 599 contract cases / 1339 protocol entries）implements the build-time semantics behind the T032 contract:

- `POST /sites/{siteId}/publications` 不再因悬空文档链接阻断：`documentLink` 目标在本 Publication 可见集合且锚点有效时生成 `bindings.documents[]`；否则读者渲染作者文字，`summary.documentLinks.textOnly` 与 `anchorMissing` 计数并产生 `document_link_text_only` / `anchor_missing` 构建告警。
- `documentRef` 扫描把精确已批准目标块冻结到 V2 `excerpts[]`（不要求目标属于站点来源，不做语言回退）；`summary.excerpts` 以 `total = available + unavailable + bindingUnsupported + scopeRestricted` 计数，`outsideSources` / `audienceRisk` 是可用摘录的附加子集。受限/自定义权限目标未列入来源、绑定型块、无批准修订、块缺失、归档与不可读目标写 `available:false` 且不阻断构建。
- `excerpts[]` 条目新增可选 `sourceLocale`（来源文档条目的目标语言），使同一 `sourceBlockId` 可按目标语言各冻结一次；新快照总是写入，历史单语言 fixture 可省略。`available:false` 条目仍不携带目标身份、标题、revision 或隐藏计数。
- `GET /sites/{siteId}/publications/{publicationId}` 新增只读 `referenceDiagnostics[]` / `diagnosticsTruncated`：`PublicationReferenceDiagnostic` 增加可选 `referenceKind`（`document_link` / `excerpt`）与 `excerpt_*` 原因码；只有可读目标返回 `targetDocumentId`/`targetTitle`/`blockExcerpt`，不可读目标统一 `target_unavailable` 掩码。诊断存储于迁移 `0057` 的不可变 `publication_reference_diagnostics`（128 表 / 57 迁移），公开读者制品不读取该表。
- 公开站点 `siteAudienceRisk` 把可用摘录目标纳入匿名暴露集合；覆盖不足时快照生成 422 `/documents/{documentId}/audience`，显式确认后允许；`excerpt_audience_risk` 告警使自动激活不成立。`HealthIssueReason` 新增 `excerpt_binding_unsupported`，当前内容健康报告仍与发布闭包分离。
- 搜索投影接受 V1/V2 manifest，但只索引 `documents[]`，冻结摘录内容不进入读者索引。

## P3-T032 — 链接与摘录合同收口（0.76.0）

See [ADR-055](../docs/adr/ADR-055-author-centric-document-links-and-excerpts.md) and [实施计划](../docs/plans/document-links-excerpts-plan.md). OpenAPI `0.76.0`（189 操作 / 599 contract cases / 1339 protocol entries）retires the explicit cross-site author model:

- 删除 `GET /projects/{projectId}/cross-site-document-targets`、`listCrossSiteDocumentTargets`、`KDocV2`、`EditorialKDoc` 联合、`CrossSiteNavigation` / `CrossSiteNavigationArrival` planned path items、跨站点诊断/handoff/来源 schema 与 `PublicationReaderLink`。
- `EditorialKDoc` 回归 `KDoc` V1；`documentRef` 语义要求非空 `blockId`（结构 Schema 兼容存量仍允许缺省）。
- 构建告警枚举删除 `cross_site_text_only`，新增 `document_link_text_only`、`anchor_missing`、`excerpt_outside_sources`、`excerpt_scope_restricted`、`excerpt_unavailable`、`excerpt_binding_unsupported`、`excerpt_audience_risk`（语义实现归 P3-T033）。
- `PublicSitePublication.manifest` 可为 V1 或 V2；V2 顶层 `excerpts[]` 形状见 `PublicationExcerpt` / `PublicationExcerptTarget`。`links` 字段与跨站点入口投影删除。
- `DOCFABRIC_CROSS_SITE_DOCUMENT_LINKS` / `VITE_DOCFABRIC_CROSS_SITE_DOCUMENT_LINKS` 删除；`DOCFABRIC_INLINE_DOCUMENT_LINKS` 保留。迁移 `0056` 删除 `publication_cross_site_candidates`、`cross_site_handoffs`、`cross_site_target_snapshots`（127 表 / 56 迁移）。

## P3-T030 — 平台默认地址派生语义（0.75.0）

See [ADR-053 增补](../docs/adr/ADR-053-unified-site-runtime-and-entrypoints.md#addendum-2026-11-20--站点-slug-与默认托管地址-11-派生p3-e08-规划) and [实施计划](../docs/plans/site-slug-derived-address-plan.md)。OpenAPI `0.75.0`（190 操作）把 `managed_default` 入口收敛为 `sites.slug` 的派生投影；`custom_domain`/`external` 的三态生命周期、验证底线与防接管规则完全不变：

- 新增 `PUT /sites/{siteId}/default-runtime`（`setSiteDefaultRuntime`，body `{ "runtimeId": "rt_..." }` + 强 `If-Match`）。运行时必须属于站点所在组织、`active` 且 `managed_multi_site`，否则 422 `/runtimeId`。无 `managed_default` 行时按当前 slug 派生创建（无其他主入口时设主）；有行时原地更新 `runtimeId` 与派生地址并保持主入口标记。派生地址被任何非 `released` 行占用时整体 409 `ENTRYPOINT_CONFLICT`，无部分变更；成功后推送 `scheduleSiteInvalidation(siteId, "site-default-runtime-set")`，渲染器不重启。
- `PATCH /sites/{siteId}/slug` 语义改为「地址跟随 slug 原地迁移」：同一事务更新 `sites.slug` 与 managed 行的 `(scheme, host, basePath)`，不撤销、不新建、不还原，行 id/主入口标记/运行时绑定不变。旧 slug 立即释放可复用；旧地址在解析缓存 TTL（2~5s）内失效。`syncDefaultEntrypoint` 退役：省略或 `true`，`false` 返回 422 `/syncDefaultEntrypoint`。slug 未变化时 no-op（保留强 ETag）。
- 唯一性分层：`sites.slug` 组织内唯一（409 `SITE_SLUG_EXISTS`）；`(host, base_path)` 地址空间全局唯一（409 `ENTRYPOINT_CONFLICT`），同 host 同 slug（含跨组织共享 renderer host）一律拒绝，建议换 slug 或换运行时；不同 host 同名 slug 允许。每次地址写入先全局 preflight，数据库部分唯一索引兜底。
- 新增问题码 `ENTRYPOINT_MANAGED_DERIVED`（409）：`revoke`/`restore`/`release`/`verify` 对 `managed_default` 行返回该码；已有 managed 行时 `createSiteEntrypoint(kind=managed_default)` 亦返回该码并指向 `setSiteDefaultRuntime`（首次绑定语义保留）。`set-primary` 对 managed 行照常可用；`primaryEntrypoint ?? defaultEntrypoint` 是分享链接回退顺序。
- `updateOrganizationSiteRuntime` 在 `publicBaseUrl`/`routingMode` 变化时事务内级联重算该运行时下全部 managed 地址；任一冲突整体 409 回滚，无部分迁移。
- `Site` 读模型新增只读 `defaultEntrypoint`（可为 null；未绑定运行时/无 managed 行时为 null），`primaryEntrypoint` 语义保持「显式主入口」。
- 迁移 `0055`：放宽 `0045` identity 触发器（仅 managed 行允许改 `host`/`base_path`，`id`/`site_id`/`created_at` 仍不可变，租户行完全不可变，`DELETE` 仍拒绝）；每站至多一条 managed 行（部分唯一索引 `site_entrypoints_one_managed_default`）；managed 守卫要求 INSERT `active+verified`、UPDATE 不得迁出 `active` 或置 `verified=false`；存量按「派生一致行 → 主 managed 行 → 最近非 released 行」确定性收敛，多余行 `revoked → released` 归档、被归档主入口在站点无其他主入口时转移，无可用运行时站点保留 0 条；校正地址被租户入口或其他站点占用时迁移显式失败，不静默跳站。
- 审计：平台地址变化走既有 `z_core_change`（`site-slug-update` / `site-default-runtime-set` / `site-runtime-update` 操作在 `sites` 与 `site_entrypoints` 行上的 update 事件，`mutationId` 相同、行 id 不变），不再产生 managed 的 revoke/insert 事件；历史 `Publication`、候选制品与已激活快照逐字节不变。

## P3-T027 — SiteEntrypoint release (0.74.0)

See [ADR-053 addendum](../docs/adr/ADR-053-unified-site-runtime-and-entrypoints.md#addendum-2026-11-20--访问入口生命周期撤销还原与释放p3-e06-规划) and [entrypoint lifecycle Spec](../docs/design/site-entrypoint-lifecycle-spec.md). OpenAPI `0.74.0` additively adds `releaseSiteEntrypoint`:

- `POST /sites/{siteId}/entrypoints/{entrypointId}/release` with `{ "confirmed": true, "confirmTarget": "<host><basePath>" }`. Project administrator or admitted Site owner only; frozen when the Project or Site is archived (409 `ARCHIVED`). The entrypoint is looked up inside the Site scope, so another Site's entrypoint is 404 `NOT_FOUND`.
- `confirmTarget` must equal the stored `host + basePath` exactly (just the host when `basePath` is empty); a mismatch is 422 `/confirmTarget` and never releases anything.
- Only `revoked` rows can be released: an `active` row returns 409 `ENTRYPOINT_NOT_REVOKED`. An already released row returns `200` with the current representation and strong `ETag` (idempotent, no extra event). Migration `0054` only permits `revoked → released` and treats `released` as terminal, so restore/revoke/verify/set-primary on a released row return 409 `ENTRYPOINT_RELEASED`.
- Release keeps the row for audit (migration `0045` still rejects `DELETE` and identity edits) but stops reserving `(host, basePath)`: the table-level unique constraint becomes the partial unique index `site_entrypoints_host_base_path_unreleased` over `state <> 'released'`, so any Site may register the same address again under the normal verification rules. `custom_domain`/`external` still need `verified=true` before runtime resolution.
- Release clears `verified`, `verifiedAt`, `verificationToken`, `isPrimary` and `revokedAt`, sets `releasedAt`, assigns a new `metadataVersion`/strong `ETag`, pushes `scheduleSiteInvalidation(siteId, "site-entrypoint-release")`, and records the `site-entrypoint-release` operation in the existing `z_core_change` audit. `releaseSiteEntrypoint` never rewrites historical Publications.
- `SiteEntrypoint.state` accepts `released` and `SiteEntrypoint.releasedAt` is `null | date-time`; `listSiteEntrypoints` keeps returning every state. `allocateSiteSlug` ignores released `/s/{slug}` rows so a freed slug can be allocated again, while revoked rows keep blocking it.

## P3-T026 — SiteEntrypoint restore (0.73.0)

See [ADR-053 addendum](../docs/adr/ADR-053-unified-site-runtime-and-entrypoints.md#addendum-2026-11-20--访问入口生命周期撤销还原与释放p3-e06-规划) and [entrypoint lifecycle Spec](../docs/design/site-entrypoint-lifecycle-spec.md). OpenAPI `0.73.0` additively adds `restoreSiteEntrypoint`:

- `POST /sites/{siteId}/entrypoints/{entrypointId}/restore` (empty `{}` body). Project administrator or admitted Site owner only; frozen when the Project or Site is archived (409 `ARCHIVED`). The entrypoint is looked up inside the Site scope, so an entrypoint of another Site is 404 `NOT_FOUND`.
- `revoked → active` for the SAME Site only; migration `0045` still forbids rebinding `siteId`/`host`/`basePath`, and migration `0053` rejects a non-`managed_default` restore that is not re-verified. `managed_default` keeps `verified=true` and resumes resolution; `custom_domain`/`external` return `verified=false`, `verifiedAt=null` and a fresh `verificationToken` (`dfv_...`) so they stay out of `state='active' AND verified=true` resolution until verified again.
- Restoring an already active entrypoint returns `200` with the current representation and no extra event. A real restore assigns a new `metadataVersion`/strong `ETag`, pushes `scheduleSiteInvalidation(siteId, "site-entrypoint-restore")` and records the `site-entrypoint-restore` operation in the existing `z_core_change` audit.
- Restore never promotes the entrypoint to primary and never rewrites historical Publications; `set-primary` still requires `active AND verified`.

## P3-T020 — SiteRuntime, managed SiteEntrypoints and internal runtime resolution (0.72.0)

See [ADR-053](../docs/adr/ADR-053-unified-site-runtime-and-entrypoints.md). OpenAPI `0.72.0` adds Organization-scoped `SiteRuntime` administration (`listOrganizationSiteRuntimes`, `createOrganizationSiteRuntime`, `getOrganizationSiteRuntime`, `updateOrganizationSiteRuntime`, `checkOrganizationSiteRuntimeHealth`), Site-scoped `SiteEntrypoint` and readable `slug` management (`listSiteEntrypoints`, `createSiteEntrypoint`, `verifySiteEntrypoint`, `setSitePrimaryEntrypoint`, `revokeSiteEntrypoint`, `updateSiteSlug`), Additive read-model fields on `Site` (`slug`, `primaryEntrypoint`, `servingReady`), and the internal routing resolution endpoint `GET /internal/runtime/resolve` (`resolveRuntimeEntrypoint`).

1. **Organization-scoped SiteRuntimes (`rt_...`)**:
   - Organization members may list/read runtimes; non-administrators receive `internalUrl: null` to protect internal topology.
   - Only Organization administrators may create (`Idempotency-Key`, 24h) or patch (`If-Match` strong ETag, 412/428) runtimes. Disabling the sole active default runtime when active sites rely on it is rejected with 409 `DEFAULT_RUNTIME_REQUIRED`.
   - `internalUrl` accepts `http`/`https` without userinfo/query/fragment; SSRF checks reject unspecified, link-local / cloud metadata (`169.254.0.0/16`, `fe80::/10`, `metadata.google.internal`), multicast and (unless `DOCFABRIC_RENDERER_ALLOW_LOOPBACK=true`) loopback targets before connecting and never follow HTTP redirects during `/_healthz` probes or `/_internal/invalidate` pushes.
2. **Site-scoped Entrypoints (`ept_...`) and Organization-unique `slug`**:
   - Creating a Site allocates an Organization-unique `slug` (`^[a-z0-9]+(-[a-z0-9]+)*$`) and, when an active default `managed_multi_site` runtime exists, creates an active verified primary `managed_default` entrypoint.
   - `site_entrypoints` preserves migration `0045` anti-takeover immutability (`DELETE` and `(id, site_id, host, base_path, created_at)` edits forbidden). Attempting to bind an already claimed or revoked `(host, base_path)` returns 409 `ENTRYPOINT_CONFLICT`. Revocation sets `state='revoked'` and `is_primary=false`; since `0.73.0` the same Site may restore it (see P3-T026 above), and since `0.74.0` it may be released to free the address for any Site (see P3-T027 above). Only `active` and `verified` entrypoints may be set primary (atomic partial unique index per Site).
   - `PATCH /sites/{siteId}/slug` requires `If-Match`, enforces Organization uniqueness (409 `SITE_SLUG_EXISTS`), optionally provisions a new `managed_default` entrypoint and revokes the old `managed_default` entrypoint, and never rewrites historical `publications`.
3. **Internal Runtime Resolution (`rendererTokenAuth`)**:
   - `GET /api/v1/internal/runtime/resolve?host=...&path=...` authenticates exclusively via `X-DocFabric-Renderer-Token` (`DOCFABRIC_RENDERER_SECRET`); anonymous, Bearer or browser session calls fail with 401.
   - Returns only active verified entrypoint routing metadata and exact activation head pointers (`servingState`, `accessMode`, `activePublicationId`, `activeBuildId`, `mountPrefix`, `canonicalBaseUrl`); never returns drafts, titles or document content.

## P4-T003 — Admin Workspace Content Search (0.25.0)

See [ADR-030](../docs/adr/ADR-030-search-projection-isolation.md). `GET /projects/{projectId}/search` delivers project-scoped administrative content search across all four editorial states (`draft`, `in_review`, `approved`, `archived`) with query-time Core permission trimming.

1. **Permission resolved strictly at query-time**:
   - Access control is not baked into the index. Each request re-synthesizes the caller's effective permissions within a Core database transaction (`project_memberships` + `space_role_grants` + `document_role_grants` + `permission_generation`).
   - Permissions revocations, grant removals, or switching document permission mode to `custom` take effect immediately without requiring search index re-indexing. Stale indexes never authorize content.
2. **Denial is isomorphic to non-existence (zero information leak)**:
   - Callers without membership in `projectId` receive 404 `NOT_FOUND`.
   - Querying an inaccessible `spaceId` returns 404 `NOT_FOUND`.
   - Unpermitted spaces and custom-restricted documents are completely excluded from returned items, snippets, highlights, and total counts (`total` and `facets` reflect only permitted matching content; no existence or counts leak).
3. **Engine queries via Core proxy**:
   - Browsers never access Meilisearch directly. Core mediates queries, applies permission scoping filters, executes search with highlights (`<mark>...</mark>`) and snippet cropping, and maps hits to `ProjectSearchResult`.
   - When Meilisearch is unreachable, Core returns 503 `SEARCH_UNAVAILABLE` rather than faking empty results or zero counts.
   - When `projectId` is archived, search remains readable (aligned with the archive read-retention rule).

## P3-T012 — explicit Site serving deactivation and the archive reader boundary (0.23.0)

See [ADR-029](../docs/adr/ADR-029-site-deactivation-archive-reader.md). `POST /sites/{siteId}/deactivate` is the only operation that changes public accessibility. It requires Idempotency-Key and the closed body `{confirmed: true, reason: string}` (empty or up to 500 characters); admission is the current project administrator or Site owner, and Project archive deliberately does not block it — archive keeps live Sites serving, this is the explicit take-down. First success commits an immutable `site_deactivations` record capturing the exact live head (or a null pair) plus `sites.serving_state='deactivated'` in one transaction with paired `site-deactivate` events, and answers 201; a same-key 24-hour replay rechecks authorization and returns the exact record, a changed fingerprint is IDEMPOTENCY_KEY_REUSED, and a fresh key on a deactivated Site is the authorized no-op (200, existing record, no new row or event). Drafts, builds, activation and rollback keep their exact semantics and admission while deactivated — the head may still switch, only the two anonymous public reads pause. Deactivated Sites join the ADR-028 anonymous 404 set ahead of any storage access (an artifact gap is never disclosed as 503), the static export chain hard-fails, and there is no restore operation in this contract. `Site` gains the required `servingState` (`serving | deactivated`). The archive invariants are unchanged and re-verified: Space archive excludes future snapshots with an `archived_sources` warning and refuses builds pinned to pre-archive snapshots; Project archive leaves existing Sites readable while refusing new builds; neither rewrites any activated artifact.

## P3-T010 — anonymous public reader serving (0.22.0)

See [ADR-028](../docs/adr/ADR-028-public-reader-serving.md). `GET /public/sites/{siteId}/publication` and `GET /public/sites/{siteId}/publication/resources?path=…` are the only anonymous operations (`security: []`): the static site renderer plus any public HTTP path reads an already-activated publication through them. They serve one exact head — `sites.current_publication_id` and `site_activation_heads.build_id` must name the same succeeded build — and re-verify the whole artifact on every request: storage digest, ZIP shape, manifest/effective-theme JSON equality with the immutable rows and every pinned resource digest. Resources come only from that build's artifact, never a latest Asset version. Unknown Site and no active head share one 404 body without existence disclosure; a restricted-mode publication is a real 401/403/200 surface since P7-T004 (Audience is never the gate). Every artifact gap or corruption is 503 `STORAGE_UNAVAILABLE`, never a degraded success. The publication response carries the manifest verbatim plus the full eight-token `effectiveTheme`; the resource response carries base64 content with its verified `sha256`. Responses stay `no-store`; no listing, search, analytics or write semantics exist here, and nothing in this surface rebuilds or rewrites a historical candidate.

## P3-T009 — history and retained artifact rollback (0.21.0)

See [ADR-027](../docs/adr/ADR-027-publication-history-rollback.md). `GET /sites/{siteId}/history` lists exact builds across Publications with frozen summaries, retained activation/rollback records, current identity and live artifact availability. Opaque 15-minute pagination binds principal/Site/limit/permission generation; identity traversal is stable, status/availability are refreshed. Unsuccessful/missing/current targets are visibly disabled.

`GET/POST /sites/{siteId}/builds/{buildId}/rollback` compares and reuses a successful non-current artifact with a non-null exact current head. GET verifies both full ZIPs and returns immutable snapshots/themes plus access/Audience comparison. POST requires Idempotency-Key and `{comparisonToken, confirmed:true, policyConfirmed:boolean, reason:string}` (empty or up to 500 characters). Any frozen access/classification difference requires the additional policy acknowledgment. Since OpenAPI 0.46.0 the comparison's `access.mode` accepts `public | restricted`; Audience remains classification and historical risk confirmation remains frozen.

Authorization/archive are rechecked before 24h replay. Tokens bind rollback/principal/Site/target/head generation; changed head is ACTIVATION_CONFLICT, changed replay body/target is IDEMPOTENCY_KEY_REUSED. Replay returns its original rollback record without re-switching. Missing/corrupt current or target bytes are STORAGE_UNAVAILABLE. Pointer, exact head, immutable rollback, metadata-only event/audit and replay response commit atomically; failures preserve the current pointer. Rollback never rebuilds, re-resolves sources, changes drafts or rewrites activation history. All responses are authenticated/no-store. Public Reader serving arrived in P3-T010 and explicit deactivation in P3-T012 (above); deployment remains a later Issue.

## P3-T008 — exact candidate activation (0.20.0)

See [ADR-026](../docs/adr/ADR-026-publication-activation.md). Four additive operations compare/activate one exact succeeded build, queue with explicit `autoActivate` intent, and read the V2 full active theme. GET comparison returns current/target immutable snapshots, build warnings and a principal/current-head-bound comparisonToken. POST requires `confirmed: true`, that token and Idempotency-Key. Current authorization and archive admission precede 24h replay; mismatched body/build is IDEMPOTENCY_KEY_REUSED, changed head is 409 ACTIVATION_CONFLICT. Missing/corrupt target or current storage returns 503 with no pointer change. Pointer, exact head, record, events/audits and replay result commit atomically. No If-Match is repurposed from another resource.

Only the versioned `builds-with-activation` POST can record a queue-time true choice. Zero warning counts and an unchanged active-head generation are required at completion, with permission/archive rechecks. Legacy/preview queues stay opt-out. Worker late failure rolls back success/artifact/head/inbox together. Theme `resolution-v2` returns version=2, activeBuildId and immutable full eight-token activeTokens; the historical operation's baseline stays null. All responses are authenticated and no-store. Activation never reruns editorial resolution or alters frozen snapshots.

## P3-T011 Public-access Audience risk confirmation

OpenAPI 0.19.0 adds getSiteAudienceRisk and confirmSiteAudienceRisk on
`/sites/{siteId}/audience-risk` (47 paths / 78 operations). Audience remains a
classification label — never an ACL, access mode or authentication — and a
public Site may pin non-Public classifications only under an administrator
confirmation (frozen decision B.4, ADR-003 rule 7, ADR-025).

`GET` derives the exposure report without storing anything: the exact
non-Public `(documentId, audience)` pairs the Site would publish right now
(the same funnel helper snapshot generation uses), their pinned titles,
`accessMode`, the stored confirmation (`confirmedByUserId`, `confirmedAt`,
`covered`) and the advisory `stale` flag. Reads require administrator or the
currently admitted Site owner — the same admission as sources reads — stay
available after archive, are no-store and carry a strong ETag; ordinary
members are 403 and hidden identities share one masked 404.

`POST` requires `{covered:[{documentId,audience}]}` (non-empty, pair-unique)
plus a 24-hour Idempotency-Key with exact replay after current permission and
archive rechecks. Only a Project administrator may confirm; the current Site
owner is 403 here even though the owner may build and preview. Order of
evaluation: authenticate; mask 404; action 403; archive 409; input shape
400/422; durable replay; semantics; write. Under the Site write lock the
submitted set must equal the recomputed exposure exactly — extra pairs
report `/covered/<index>` pointers and any uncovered remainder reports
`/covered`, so a stale dialog cannot confirm more than it showed. Success
replaces the single Site row and emits one metadata-only
`site-audience-confirm` event (target `site_audience_confirmation`) with its
paired audit; failures leave no rows, events, audit or replay records. The
confirmation never touches the draft, owner, current Publication pointer or
any content entity, and does not expire previews.

The ADR-022 generation gate now passes a public Site with non-Public
classifications only when every flagged pair is covered by the stored
confirmation; unconfirmed or outgrown risk keeps the original per-document
`/documents/{id}/audience` 422 with zero side effects, and preview creation
inherits the gate through the shared generator. Coverage is classification-
scoped: a new body revision of the same `(documentId, audience)` pair does
not widen the exposure, while any newly pinned or escalated pair forces
re-confirmation. Restricted-access drafts expose nothing anonymously and
reject confirmation as there is nothing to attest. See ADR-025 for the
mutation boundary and derived-invalidation scope.

## P3-T006 Publication build candidates

OpenAPI 0.17.0 adds createPublicationBuild/listPublicationBuilds under the exact
`/sites/{siteId}/publications/{publicationId}/builds`, getPublicationBuild at
`/sites/{siteId}/builds/{buildId}` and getPublicationBuildContent at its `/content`
child (42 paths / 72 operations). POST requires `retryOf` (null or a failed build
of the same snapshot) and a 24-hour Idempotency-Key, returns 201 with its frozen
queued representation on replay, and creates a fresh linked candidate on explicit
retry. Current administrator/current admitted Site owner only; Project/Site or
pinned-source Space archive rejects new builds with 409. Reads remain available
after archive. Cross-scope identities are masked 404. Lists follow the existing
principal/limit/permission-generation-bound cursor rules, ordered by build ID in
C collation; cursor pages freeze progress, so UI polling starts fresh lists.

Persisted states are queued/resolving/validating/building/succeeded/failed. History
records each entered stage; warnings retain hidden/fallback/archived-source/nav
semantics. Failed candidates expose only closed safe codes. The candidate packages
its existing immutable snapshot and exact dependency bytes in a deterministic ZIP,
with manifest.json/effective-theme.json plus frozen resource paths, no source
re-resolution. Success carries digest/byte size/media type and waits for activation.
The content response carries canonical contentBase64 and the same metadata; a
not-yet-successful candidate returns 409 BUILD_NOT_READY, unavailable/corrupt
artifact bytes return 503 STORAGE_UNAVAILABLE. No object key is exposed.

Admission and Worker completion apply current permissions/archive locks. Creation
emits one metadata-only core.change.v1/publication_build event and paired audit.
Worker consumes only this kind and persists a consumer/event-ID inbox. Completed
business failure is retained and acknowledged; database/claim failures use Outbox
backoff/dead-letter and crash redelivery resumes safely. Exhausted delivery records
BUILD_INTERRUPTED and the inbox with the final dead letter, preserving an already
committed terminal outcome and permitting explicit retry. At most one referenced
artifact per build; external writes can repeat and leave unreferenced objects on
crash. See ADR-023 for the separate claim/build commit boundary. Builds never write
a Site draft, current Publication pointer, active theme or frozen snapshot. T007–
T010 preview/activation/rollback/reader behavior remains outside this contract.

## P3-T005 Publication snapshot generation

OpenAPI 0.16.0 adds createSitePublication on `POST /sites/{siteId}/publications`,
listSitePublications on the collection GET and getSitePublication on
`/sites/{siteId}/publications/{publicationId}` (39 paths / 68 operations).
A snapshot is one Site's complete immutable release input (ADR-022): the
response summary carries the generation funnel counts verbatim, the detail
adds the frozen full eight-token effective theme (the future `activeTokens`
data source) and the Publication Manifest V1 document, whose closed shape
stays the frozen `packages/publication-schema` contract validated by the Ajv
snapshot-integrity chain — the API envelope carries it verbatim instead of
duplicating the schema.

Creation is the frozen build admission (administrator or the currently
admitted Site owner), requires an `Idempotency-Key` with 24-hour exact
replay, and takes an empty JSON object body; a fresh key deliberately
generates a new snapshot. Archived Projects/Sites reject creation with 409
while list/detail reads stay available. One transaction locks the Site,
rereads the draft (sources, navigation, theme, locale policy, product-version
context) and the exact approved state, materializes the ADR-021 funnel with
item-level pinning, and stores one write-once `publications` row
(migration 0020, 20 migrations / 53 tables) plus a single metadata-only
`publication-snapshot-create` event (target `publication_snapshot`) with
paired audit; manifest text never enters the event, and rejected generations
leave no rows, audit or outbox records. The Site's current-Publication
pointer is never touched and `activeTokens` stays null until activation
exists (P3-T008).

Contract-scope gates reject with 422 pointers in the closed InputIssue
vocabulary before any work: an access mode outside `public | restricted`
(restricted snapshots are official since P7-T007), a `fallback` locale policy
whose fallback is not the default (the
manifest vocabulary only carries fallback-to-default), a public site pinning
a non-Public Audience revision (unconfirmed risk never publishes before the
P3-T011 administrator confirmation), reader-route collisions, `apiRef` blocks
(Phase 6), `snippetRef` exact revisions unapproved in the host's actual
locale including the transitive closure, and `documentRef` targets invisible
in the same target locale or with a missing anchor block.

The funnel pins per enabled target locale: native visibility from the exact
`approved_revision` and its frozen applicability; explicit fallback to the
default locale whenever the default publishes (actual=default,
fallback=true); otherwise a hidden `missing_approved_translation` record —
the coarse manifest vocabulary, while the summary keeps the precise
hiddenMissingLocale / hiddenNoApprovedRevision / excludedVersionMismatch /
excludedArchivedVariant counts. Archived Spaces drop out entirely into
`resolution.archivedSpaces`. Navigation lowers one tree per target locale:
manual groups stay, manual pages survive only when their document is visible
(drops counted in `navDroppedPages`), Collection references become generated
read-only children whose routes claim reader paths; unpinned documents take
basePath + locale + identity routes. Theme freezes the V1 four-token subset
plus the full effective set on the row. image/attachment fix the latest asset
version with override-preserving effective AltText; later approvals,
replacements and draft edits never rewrite stored manifests, and
UPDATE/DELETE triggers extend that immutability to trusted direct SQL.

## P3-T004 Site presentation theme

OpenAPI 0.15.0 adds getSiteTheme/replaceSiteTheme on
`/sites/{siteId}/theme` and resolveSiteTheme on
`/sites/{siteId}/theme/resolution` (37 paths / 65 operations). The theme is
Site draft presentation configuration: a closed set of eight color-token
overrides (`brandPrimary`, `pageBackground`, `bodyText`, `bodyLink`,
`sidebarBackground`, `mutedText`, `borderDivider`, `containerBackground`),
each an explicit null (use the preset default) or a six-digit hex color.
There is no arbitrary token, custom CSS/JS, theme upload or marketplace —
the token set is closed in the contract, the application validation and the
0019 trigger, so trusted direct SQL cannot park foreign tokens either.
An unset `bodyLink` follows the effective `brandPrimary`; every other
effective token is override-over-preset. The preset catalog is a server-side
constant of the five template initializer keys
(`help-center`, `developer-portal`, `internal-knowledge`, `partner-portal`,
`blank`); they share the one frozen visual baseline today, and a draft
`themePreset` outside the catalog resolves against that baseline and is
reported as `recognized: false` instead of being invented.

Reads and resolution require administrator or the currently admitted Site
owner — the same admission as saving the draft — so unowned preview state
never reaches ordinary members. `replaceSiteTheme` fully replaces the
override set under its own strong If-Match (428 missing, 400 malformed, 412
stale) and 409 on an archived Project/Site; it touches only the Site's theme
row, emits one metadata-only `site-theme-replace` event with paired audit in
the same transaction, never mutates the Site draft, its owner, the current
Publication or any content entity, and rejected replacements leave no
partial rows, audit or outbox records. Every token key is required; nulls
are explicit values.

`resolveSiteTheme` is a stored-state-free recomputation usable while the
Project is archived. It returns the preset details (`key`, `label`,
`recognized`, preset default tokens), the stored overrides, the effective
token set and the advisory contrast report over the fixed six
foreground/background pairs (bodyText/bodyLink/mutedText/brandPrimary on
pageBackground, bodyText/mutedText on sidebarBackground), computed with the
WCAG relative-luminance ratio rounded to two decimals and graded `ok` ≥ 4.5
/ `warn` ≥ 3 / `fail` below. Contrast is a hint: it never blocks a save,
never rewrites the draft and never substitutes for real acceptance. The
unpublished diff compares the draft against the most recently activated
Publication's theme snapshot; with no activation delivered yet the response
carries `activePublicationId` (the Site's read-only pointer) and an explicit
`activeTokens: null`, and the admin UI shows a disabled undo entry — the
baseline fields are extended by P3-T005+ rather than faked now.

## P3-T003 Site navigation builder

OpenAPI 0.14.0 adds getSiteNavigation/replaceSiteNavigation on
`/sites/{siteId}/navigation` and resolveSiteNavigation on
`/sites/{siteId}/navigation/resolution` (36 paths / 62 operations). The
navigation is Site draft configuration: an ordered tree of at most 200 stored
nodes at most four deep, each `{kind,nodeId,label,route,…}` where `group`
carries a `children` array, `page` pins a same-Project `documentId` and
`collection` names one Collection inside the same Space and Project as the
Site — its children are never stored and are generated read-only at
resolution/build time. Node ids are stable and tree-unique; every stored node
owns an explicit route matching the Publication V1 route pattern and the
reserved home route `/` is never claimable. Duplicate stored routes, illegal
shapes and out-of-Project references are uniform 422. Replacing requires
administrator or the currently admitted Site owner — the same admission as
saving the draft — under the row's own strong If-Match (428 missing, 400
malformed, 412 stale) and 409 on an archived Project/Site; it touches only
the Site's navigation row, emits one metadata-only `site-navigation-replace`
event with paired audit in the same transaction, never mutates Spaces,
Collections, Documents, WorkingCopies or the current Publication, and
rejected replacements leave no partial rows, audit or outbox records.

`resolveSiteNavigation` is a stored-state-free recomputation usable while the
Project is archived. Collection references generate children whose route is
`collection.route + "/" + documentId` (the contract has no document slug —
prettier paths require converting the reference to a manual subtree) and
whose label comes from the default-Locale variant title. Per generated or
manual page node the funnel reuses ADR-021 semantics for the Site's default
Locale: `publishable` with explicit `fallback` and an `unusableReason` of
`missing_approved_translation` / `no_approved_revision` / `version_mismatch`
/ `archived_variant`, consuming only exact `approved_revision` pointers and
their frozen applicability. Lost sources stay observable: a Collection
reference reports `archived_space` (Space joins `archivedSpaces` and is
excluded), `outside_sources` (the scope is no longer covered by the Site's
configured sources) or `missing_collection`, and each entry is listed in
`lostSources`. `conflicts` lists routes claimed by more than one stored or
generated node — manual duplicates are already blocked at write time, so
conflicts here derive from dynamic generation and are warnings to resolve by
converting the reference or moving the subtree. `available` lists each
configured source scope's deduplicated documents with the same publishability
funnel, feeding the builder's palette; admission matches the sources read so
restricted-Space titles never reach ordinary members.

## P3-T002 Site content sources and locale resolution

OpenAPI 0.13.0 adds getSiteSources/replaceSiteSources on
`/sites/{siteId}/sources` and resolveSiteSources on
`/sites/{siteId}/sources/resolution` (34 paths / 59 operations);
[ADR-021](../docs/adr/ADR-021-content-source-resolution.md) owns the semantics.
Sources are draft configuration: at most 20 ordered
`{kind,label,spaceId,collectionId}` entries where `space` sources carry a null
Collection and `collection` sources name one Collection inside the same Space
and Project as the Site. Exact duplicate entries are uniform 422; a Collection
source overlapping its own Space source is legal and deduplicates by Document
identity at resolution time. FAQ and API definition sources stay unopened.

Reads and resolution require administrator or the currently admitted Site
owner — the same admission as saving the draft — so restricted-Space scope
counts never reach ordinary members. `replaceSiteSources` fully replaces the
list under its own strong If-Match (428 missing, 400 malformed, 412 stale) and
409 on an archived Project/Site; it touches only the Site's source row, emits
one metadata-only `site-sources-replace` event with paired audit in the same
transaction, never mutates source WorkingCopies or the current Publication,
and rejected replacements leave no partial rows, audit or outbox records.
`getSiteSources` exposes the same ETag basis.

`resolveSiteSources` is a stored-state-free recomputation usable while the
Project is archived (the exclusion must stay observable). Sources over an
archived Space report `candidates: 0` with `archivedSpace: true` and the Space
joins `archivedSpaces` — archived Spaces resolve to nothing, matching frozen
rule 7 and the Publication V1 schema vocabulary. Across sources,
`rawReferences` sums per-source candidates while `dedupedCandidates` counts
the identity union, so overlapping sources never double-count. Per enabled
target Locale the funnel consumes only the exact `approved_revision` pointer
and that revision's frozen `applicable_product_version_ids`:
usable (fallback hits counted separately and always explicit — `hide` warns
and hides missing target translations, `fallback` never masquerades),
hiddenMissingLocale, hiddenNoApprovedRevision, excludedVersionMismatch (null
product-version context disables the filter) and excludedArchivedVariant. A
variant with a usable approval is never excluded merely because a WorkingCopy
exists. Item-level `(document,locale,revision)` enumeration is reserved for
the P3-T005/P3-T006 build, which re-runs this model under the build
transaction and pins exact revisions there.

## P1-T008 Snippet exact revisions and consumer upgrades

OpenAPI 0.11.0 adds ten operations on seven paths (28 paths / 49 operations).
[ADR-018](../docs/adr/ADR-018-snippet-revisions-references.md) defines the complete
runtime semantics: Project read/edit/submit_review/approve actions; immutable
snapshots; actor-bound draft and identity If-Match; explicit approval bases;
24-hour atomic exact POST replay; one-way archive; same-Project and same-Locale
approved snippetRef validation; permission-filtered direct reference locations;
15-minute generation-bound list snapshots. All invalid reference identities give
uniform 422 /body after consumer authorization. Reads of archived approved snapshots
remain valid. Consumer upgrades use PUT draft and T006 re-submission; approval
never rewrites existing consumers or publishes. Lists use ASCII identity order;
references use Document/Locale/source/revision/pointer tuple order. No counts.

## P1-T007 Assets, immutable versions and object storage

OpenAPI 0.10.0 adds eight Asset operations on four paths (21 paths / 39
operations). An Asset is a Project-owned library identity with append-only
immutable versions; `(assetId, version)` is the exact reference identity that
publication resolution pins. Every admitted Project member reads the library;
`createAsset`, `replaceAsset` and `updateAsset` require the Project-scope edit
action (administrator, editor, reviewer) — Space/Document grants never reach
Project-level resources — and an unarchived Project (409 ARCHIVED otherwise;
reads stay available). Absent, foreign and invisible Assets share one masked 404.

Content travels as strict standard base64 (`Base64Content`) decoding to 1..8
MiB; the two upload routes accept bodies up to 12 MiB (larger is 400). The
server derives `byteSize`/`sha256`; oversized or undecodable content is 422 at
`/content`. `createAsset` commits identity + version 1; `replaceAsset`
allocates exactly `currentVersion + 1` under the locked identity and writes the
bytes under a new version-specific object key, so older versions keep their
bytes, digest and object. `updateAsset` changes `name`/`defaultAltText` only,
under one strong If-Match on the Asset representation (which includes
`currentVersion`; appending a version rotates it). A Document image node's own
`altText` override — including an explicit empty string — is never rewritten by
the library default. Immutable version reads carry no ETag.

Order of evaluation: authenticate; resolve Project admission (404 mask); edit
action (403); Project archive (409); input shape (422/400); durable replay;
object write; metadata insert; replay record; commit. The object is written
before any metadata and the version row, replay record and token rotation
commit together. A storage write/read failure answers 503 `STORAGE_UNAVAILABLE`
(declared on `createAsset`, `replaceAsset`, `getAssetVersionContent`) with no
metadata and an unconsumed key; a database failure after the write removes the
new object. `getAssetVersionContent` verifies size and sha256 against the
committed metadata before answering and never serves differing bytes (500).
Both POSTs persist 24-hour exact replays scoped to principal + path parent +
key with canonical-JSON fingerprints (replay rechecks permission and archive);
lists use 15-minute permission-generation snapshot cursors ordered by
`assetId` / `version` ascending. Forward 0013 adds the Asset token, allocation/
rotation/Project-immutability triggers and four protocol tables (13 migrations
/ 39 tables). See ADR-017 and T007 evidence; no Snippet, publication, search,
UI or binary streaming/presigned delivery is delivered here.

## P1-T006 Exact Revision and editorial actions

OpenAPI 0.9.0 adds GET/POST editorial on one exact Document/Locale, alongside
the now implemented GET/POST revisions. Editorial context includes immutable
decision history and a strong ETag bound to the actor, effective role, complete
context and stored editorial nonce. Draft and metadata ETags cannot replace it.
Submission requires submit_review; approve/return require approve; archive requires
edit. All use the full ADR-010 Document exception chain. No Locale fallback.

POST editorial requires Idempotency-Key, strong If-Match, action, revision
(required null for archive, exact positive number otherwise), nullable
expectedApprovedRevision and a nonblank reason for return. Submit takes
draft/approved to in_review; approve/return consume that exact pending target and
take in_review to approved/draft. Archive takes any nonarchived Locale to archived,
clears pending review and keeps prior approval. Other transitions are 409
EDITORIAL_CONFLICT; nonexistent exact targets are masked 404. Every write rejects
an archived Project/Space/Locale; reads remain available. Draft saving preserves
pending and approved pointers. Approval never creates build/activation work.

Precedence: transport and authentication; current effective permissions; parent
archive; Locale presence/archive; input/header shape; durable replay; If-Match
(412 RESOURCE_CONFLICT); explicit approval basis (409 EDITORIAL_CONFLICT); exact
target and state transition. Missing If-Match is 428; malformed, weak, wildcard,
list or duplicate tags are 400. Both new errors are minimal problem payloads,
without hidden titles, content or counts. POST Revision uses the existing complete
authorized 409 DOCUMENT_CONFLICT for stale saved token and/or approval basis.
Its sourceWorkingCopyVersion equals the unquoted draft wire token exactly.

Both POSTs atomically persist 24-hour exact successes scoped to principal,
Document, Locale, operation and key. Canonical JSON identifies intent; editorial
also binds If-Match. A replay rechecks current action permission and archive, then
returns its original success before stale-basis checks. Changed intent is 409
IDEMPOTENCY_KEY_REUSED, an advisory key lock is 409 IDEMPOTENCY_IN_PROGRESS.
Failures consume neither key nor decision/revision number. Expired keys may be
reused. Revision history orders ascending by revision and supports exact revision
filtering (missing number gives empty items). Pagination uses durable 15-minute
snapshots bound to principal, Document/Locale/filter/limit and permission generation;
authorization is rechecked before every page. Changed bindings or expired cursor
give 400 INVALID_CURSOR; later revision creation never enters the saved traversal.

Forward 0012 adds immutable decision rows, durable replay and list snapshots
(12 migrations / 35 tables). State/pointer changes rotate editorial and metadata
tokens, including ABA; approved pointer changes additionally reuse 0011's draft
nonce rotation. Decision and pointer writes, response records and token rotation
share the authorization transaction. No UI, translations, Site/Publication service,
Snippet or Asset validation is delivered here. See ADR-016 and T006 evidence.

## P1-T004 Document creation and management

OpenAPI 0.8.0 executes the three existing Document creation/list routes.
See [ADR-014](../docs/adr/ADR-014-document-creation-management.md).
Project lists accept spaceId; Collection filtering requires a determined Space.
Hidden parents mask as 404 before cursor checks; invalid same-Space Collection
references give uniform 422. Lists filter the complete Document permission chain
before exposing titles and aggregate each identity once across Locales/memberships.
Snapshot handles bind route/Project/Space/Collection/limit/principal/generation
for 15 minutes and keep representations fixed in ASCII identity order.

Creation accepts optional nullable ownerUserId as a label, never an ACL input.
applicableProductVersionIds omission alone copies the Project default (null → []);
explicit [] remains empty. References must exist in the same Project, any registry
state. The shared formal KDoc validator also rejects duplicate block IDs.
Domain inserts and 24h durable replay record form one transaction; replay rechecks
Space and Document edit permission/archive without recomputing the initial default.
Metadata membership PATCH retains its existing If-Match basis; draft/revisions
remain unimplemented business operations owned by T005/T006.

Formal wire shapes are in [openapi.yaml](openapi.yaml), version 0.7.0. P1-T001
implements the four Project operations against PostgreSQL; P1-T010 adds the two
permission operations; P1-T002 implements the six Space lifecycle operations
(list/create/read/rename plus Project/Space archive); P1-T003 implements the
four Collection structure operations plus Document membership read/replace;
P1-T009 implements the four product version operations and the default-value
eligibility rule.
The [route inventory](README.md)
now has 29 operations. [Protocol fixtures](fixtures/protocol.json) and the real root
validator check complete exchanges and cross-field consistency; they do not
prove database atomicity, authorization, durable deduplication or snapshot storage.
For the implemented operations, real runtime evidence is recorded in
[P1-T001](../docs/issues/evidence/P1-T001.md), [P1-T010](../docs/issues/evidence/P1-T010-implementation.md),
[P1-T002](../docs/issues/evidence/P1-T002.md), [P1-T003](../docs/issues/evidence/P1-T003.md)
and [P1-T009](../docs/issues/evidence/P1-T009.md); the other operations remain 501.

Initial bearer credentials, explicit Organization and Project memberships and
the limited Project action table are defined in [ADR-009](../docs/adr/ADR-009-initial-identity.md).
Organization invisibility masks list/create as 404. Create replay rechecks
Organization creation permission, visibility and archive of the result Project;
its 409 union therefore also includes ARCHIVED. The complete historical success
is replayed, including its original authorization context; this context is not
a current grant and is never accepted as authorization for another request.

## Problems and disclosure

Every declared error uses `application/problem+json`, following
[RFC 9457](https://www.rfc-editor.org/rfc/rfc9457.html). Required members are
`type` (stable URN, not a fetch URL), `title` (fixed safe text), `status` (actual
HTTP status), `code` and opaque `traceId`. No stack, arbitrary detail, rejected
value, resource name, count or internal path is returned. 422 diagnostics use
JSON Pointer input positions and fixed codes only. All error schemas are closed.

| Status | Code                                             | Meaning                                                                                               |
| ------ | ------------------------------------------------ | ----------------------------------------------------------------------------------------------------- |
| 400    | MALFORMED_REQUEST / INVALID_CURSOR               | Invalid syntax, missing POST key, unsupported condition, invalid/expired cursor                       |
| 401    | UNAUTHENTICATED                                  | Missing/invalid identity; `WWW-Authenticate: Bearer`                                                  |
| 403    | FORBIDDEN                                        | Caller may see target, but lacks the requested action                                                 |
| 404    | NOT_FOUND                                        | Absent or invisible target/Locale; identical body for both                                            |
| 409    | ARCHIVED                                         | Authorized write blocked by Project/Space/Document archive                                            |
| 409    | DOCUMENT_CONFLICT                                | Approval comparison context changed, or Revision POST saved version stale                             |
| 409    | IDEMPOTENCY_KEY_REUSED / IDEMPOTENCY_IN_PROGRESS | Different intent under key / original still running                                                   |
| 409    | TRANSFER_JOB_NOT_CANCELLABLE                     | Transfer job already succeeded, failed, cancelled or expired                                          |
| 409    | TRANSFER_ARTIFACT_UNAVAILABLE                    | Transfer job produced no downloadable bytes yet; nothing streamed                                     |
| 410    | TRANSFER_ARTIFACT_EXPIRED                        | Artifact retention elapsed and the object was reclaimed; re-run the export                            |
| 412    | DOCUMENT_CONFLICT / RESOURCE_CONFLICT            | False If-Match on draft / metadata representation                                                     |
| 422    | VALIDATION_FAILED                                | Invalid semantic input; safe positional errors                                                        |
| 422    | EXPORT_EMPTY_SCOPE                               | Trimmed export scope contains no exportable Document; no empty book/archive                           |
| 410    | IMPORT_PREVIEW_EXPIRED                           | Staged archive preview unknown/foreign/committed or older than one hour; re-upload                    |
| 413    | IMPORT_PAYLOAD_TOO_LARGE                         | Declared import size ceiling exceeded (`scope` + `limitBytes`); nothing parsed or written             |
| 413    | DRAWING_PAYLOAD_TOO_LARGE                        | Drawing `schemaJson`/`svgContent` (> 4 MiB) or `pngBase64` (> 8 MiB) exceeded (`part` + `limitBytes`) |
| 422    | DRAWING_SCHEMA_INVALID                           | Submitted drawing `ViewSchema` JSON is malformed or violates structural budget                        |
| 422    | DRAWING_SVG_UNSAFE                               | Submitted drawing SVG failed XML root or static XSS/external-reference safety scan                    |
| 409    | SITE_REDIRECT_CONFLICT                           | Site redirect `sourcePath` already exists on this Site                                                |
| 422    | SITE_REDIRECT_CYCLE                              | Site redirect rule forms a self-loop or multi-hop cycle                                               |
| 422    | SITE_REDIRECT_LIMIT_EXCEEDED                     | Site reached the maximum limit of 500 redirect rules                                                  |
| 422    | IMPORT_UNSUPPORTED_FORMAT                        | Upload is not `.md`/`.docx`/`.zip`, or that entry point refuses the format                            |
| 422    | IMPORT_ARCHIVE_UNSAFE                            | Archive traversal, absolute path, expansion ratio or entry ceiling; never committable                 |
| 422    | IMPORT_TREE_DEPTH_EXCEEDED                       | Archive tree would exceed the Space maximum depth of 10 (`maxDepth` + `depth`)                        |
| 428    | PRECONDITION_REQUIRED                            | Required If-Match missing                                                                             |
| 503    | STORAGE_UNAVAILABLE                              | Object storage write/read failed after authorization; no metadata committed, key reusable             |
| 503    | EXPORT_RENDERER_UNAVAILABLE                      | Offline Typst toolchain absent; nothing queued, key reusable                                          |

Normal write evaluation: authenticate; resolve effective permissions and mask
invisible/absent target as 404; deny an action on a visible target as 403; reject
archive as 409 ARCHIVED; validate request; check POST replay; atomically check
all write preconditions and commit. Malformed transport may fail early with a
generic 400, never object data. A missing If-Match is 428 once authorized and
unarchived. Authentication, permission, archive and replay cannot be bypassed
by version tokens. Recheck permissions/archive at commit or replay. Do not infer
an action matrix from a role, Audience, Collection or owner label.

Permission failures never carry conflict data. Invisible and absent responses
must have the same fixed shape, status and safe title; trace IDs are unrelated
to object identity. Lists filter before titles, cursor continuation and counts;
there is no total count. Errors, responses and tokens use `Cache-Control: no-store`
at the service boundary; this requirement also applies to replayed results.

## One concurrency basis

P1-T005 implements draft reads/saves under this protocol; see
[ADR-015](../docs/adr/ADR-015-working-copy-save.md). Stored random nonces are bound
to complete representations, actor and effective role to produce the exposed
token. Approval-pointer changes rotate that nonce through forward migration 0011,
including A→B→A. Future Revision creation must record the exposed saved token.
Document metadata bases rotate with draft saves; existing list snapshots stay fixed.

GET Project/Document and their successful POST/PATCH return a strong ETag for
that exact representation and principal. GET/PUT draft returns ETag equal to
`"` + `workingCopyVersion` + `"`. Tokens are opaque URL-safe strings, bound to
target identity/Locale and authorized representation. Any represented value,
including approval context, changing must rotate the draft token; metadata
ETags also change when their full returned representation changes. Tokens from
another resource, Locale, principal or metadata/draft representation never match.

PATCH Project, PATCH Document membership and PUT draft require one strong
`If-Match`; weak tags, wildcard and lists are unsupported (400). Missing is 428.
False is 412, as required by [RFC 9110 §13.1.1](https://www.rfc-editor.org/rfc/rfc9110.html#name-if-match).
This refines the provisional T009 409 transport mapping. No frozen product
rule requires violating HTTP preconditions: the 409 DOCUMENT_CONFLICT path is
preserved for domain comparison failures. When both checks fail, 412 wins.

PUT draft removes T009's `expectedWorkingCopyVersion` body member: If-Match is
its only wire replacement, not a second lock. `expectedApprovedRevision` stays
required and nullable. It identifies comparison context; even an unchanged
approved Revision cannot authorize a stale WorkingCopy write. Approval mismatch
with matching If-Match returns 409 DOCUMENT_CONFLICT. All checks/write are one
transaction in Phase 1; a save creates no Revision.

POST Revision keeps `expectedWorkingCopyVersion`, the exact **same unquoted
draft token**, plus `expectedApprovedRevision`. It targets a Revision collection,
so it does not misuse draft ETag as an If-Match on that different HTTP resource.
Stale saved-version or approval comparison returns 409 DOCUMENT_CONFLICT. It
snapshots saved content only, with no unsaved body. It neither approves nor
publishes. Revision creation does not itself modify draft content or token.

An authorized document conflict carries documentId, locale,
expectedApprovedRevision, complete latestWorkingCopy, its exact latestETag,
and approvedBase (complete immutable Revision with that current approved number,
or null when none). Every nested identity/Locale must match. `comparable` is true
iff the submitted approval basis equals the latest approved basis, including
null=null. If false, retain input but do not present a same-basis diff or merge.
The response echoes the request basis, never another document's context. The
service must authorize both draft and approved snapshot before returning either;
if the complete comparison cannot be authorized, use 403/404 without context.

On every failure, keep original local input and its context. Conflict recovery
never writes, creates a Branch/Revision or silently retries with a new token.
The user can preserve/copy input; discarding and reloading needs the Phase 2
confirmation flow. A deliberate new save uses the latest token and comparison
basis after reconciliation, and can conflict again. These are protocol/UI
obligations; no browser behavior was tested in Phase 0.

## Cursor pagination

All six list operations accept optional `cursor` and `limit` (default 50,
1..100). Every response requires `items` and `nextCursor`: null means end,
otherwise pass that opaque token with the exact same scope, filters and limit.
Never interpret items.length as completeness. No offset or total count exists.
An empty authorized collection returns items=[]/nextCursor=null.

Within a traversal, the server fixes a snapshot and deterministic order:
Project/Space/Collection/Document identity ascending, Revision number ascending.
Each identity appears once; Collection membership and Locales do not duplicate
rows.
Subsequent mutations do not insert/skip/duplicate snapshot rows. Exact revision
filter returns at most that one immutable revision. Nonterminal pages must make
progress and cannot repeat a cursor or exceed limit.

Cursors are unforgeable opaque handles, bound to principal, Organization/Project/
Space/Document, exact Locale, filters, limit, snapshot and permission generation.
Recheck authorization on every page; never return a stale authorized snapshot
after revocation. Invalid, expired, altered, cross-principal/scope/filter/limit
or changed permission generation cursors give identical 400 INVALID_CURSOR,
without decoding or hidden counts. Handles expire 15 minutes after first page;
restart from page one with current permissions. An invisible parent still masks
as 404 before cursor checks. Snapshot storage/expiry are Phase 1 obligations.

## POST idempotency

All POST operations require a client-generated 16..128 character
`Idempotency-Key` (ASCII letters/digits/\_/-): the creations
(Project/Space/Collection/Document/Revision/ProjectVersion/Asset), the Asset
version replacement, the editorial action and the two
explicit archive commands. Use a new random key for each intent; missing/malformed
is 400. PUT/PATCH use conditional writes and do not accept an idempotency header
in this contract.

Deduplication scope: authenticated principal + method + normalized target path
(including identity) + canonical query (including exact Locale) + key. For
`createSpace`/`createCollection` the path parent (Project/Space) is therefore
part of the durable record scope. The
fingerprint includes canonical JSON body (object keys sorted recursively,
array order and explicit absence/null preserved); authorization is re-evaluated,
never fingerprinted into a reusable grant. Same key and same fingerprint while
pending gives 409 IDEMPOTENCY_IN_PROGRESS; different fingerprint gives 409
IDEMPOTENCY_KEY_REUSED. Neither mutates or leaks the original result.

On atomic success, persist the success status, complete body and headers with
the write. Identical retries within 24 hours of completion replay that exact
success (including immutable Revision identity), after current permission and
archive checks, before stale-version checks. An old successful Revision request
can thus replay even if the WorkingCopy has moved. No re-execution or extra
Revision. Deduplication and commit must be atomic across processes and crashes.
Do not persist validation/auth/archive/precondition failures as successes or
consume their key. Rollback releases pending reservations. Crash/timeout with
unknown outcome requires reconciliation against the durable atomic record;
never claim failure and silently create a second result. After 24 hours a key
may be new: clients must reconcile before retrying an uncertain expired intent.

No new business policies, FAQ/API endpoints, codegen, server, database migration,
UI diff, publication or Gate approval are delivered here. KDoc, Publication,
renderer isolation, four roles and frozen archive/Locale/version rules remain
owned by their formal contracts and phases.

## P1-T010 effective permissions

OpenAPI 0.4.0 adds GET/PUT `/projects/{projectId}/permissions`, with optional Space/Document scope. [ADR-010](../docs/adr/ADR-010-effective-permissions.md) defines the user-confirmed inheritance/custom rule and exact action matrix. PUT requires current strong If-Match; errors remain closed problem+json. `409 LAST_ADMINISTRATOR` is distinct from `ARCHIVED`, with no object data. Permission ETags include Organization generation and the complete principal view. Project ETags still cover the full Project authorization representation; Project creation replay refreshes authorization if the role has changed. Space/Document grants and modes invalidate Project list snapshots, including revoke/regrant. Empty actions in a successful self-removal acknowledgement are not a subsequent access grant. Existing unimplemented business routes apply the policy first, then return honest 501 for an allowed request; successful policy checks do not execute editing, review or publishing.

## P1-T002 Space lifecycle and archive

OpenAPI 0.5.0 adds `getSpace`/`updateSpace` and the two explicit archive commands, and
implements all six Space lifecycle operations ([ADR-011](../docs/adr/ADR-011-space-lifecycle.md)).
Space ETags digest `spaces.metadata_version` plus the complete returned representation and rotate
on every successful write in 0.5.0. That version's `updateSpace` accepted `name` only
under one strong If-Match. See [Space metadata](#p2-t050-space-metadata-openapi-0650)
for the current write contract.
`listSpaces` uses permission-generation-bound snapshot cursors with the same 15-minute expiry
and locking order as the Project list. `createSpace` persists a 24-hour exact replay scoped to
principal + path Project + key, reauthorizing admission, the archived parent and the represented
role on replay. `archiveProject`/`archiveSpace` are body-less POSTs requiring an Idempotency-Key;
they freeze creation/edits and later builds without touching Revisions, Publications or live
Sites, reject an archived parent (Space command) with 409 ARCHIVED, and treat an already
archived target as an authorized no-op returning the current stable representation and ETag —
the terminal freeze makes natural re-execution the exact replay, so no separate durable record
is kept for the commands themselves. Concurrent same-key execution still reports 409
IDEMPOTENCY_IN_PROGRESS via the transaction try-lock. Restore stays out of scope.

## P1-T003 Collection structure and membership

OpenAPI 0.6.0 adds `listCollections`/`createCollection` on
`/spaces/{spaceId}/collections` and `getCollection`/`updateCollection` on
`/collections/{collectionId}`, and implements them plus `getDocument` and the
membership-replacing `updateDocument` against real PostgreSQL per
[ADR-012](../docs/adr/ADR-012-collection-structure-membership.md). Collection
structure governance is Project-administrator-only (`manage_project`
semantics): Space direct grants never confer it, and archived Project or Space
rejects create/update with 409 while reads and lists stay available. An
invisible restricted Space masks `listCollections` as the same 404 as an
absent one. Collection ETags digest `collections.metadata_version` plus the
complete representation (parentId/position included) and rotate on every
successful write. `updateCollection` applies rename/move/sort atomically: the
referenced parent must belong to the same Space (absent, foreign, self and
descendant parents are uniform 422 input errors), position is the 1-based
target slot, both affected sibling groups are renumbered densely in one
transaction, and every Collection whose represented parent/position changed
has its concurrency basis rotated so stale If-Matches fail. `createCollection`
persists a 24-hour exact replay scoped to principal + path Space + key,
reauthorizing governance, parent archive and the represented role on replay;
`listCollections` uses 15-minute permission-generation-bound snapshot cursors
with the same locking order as the Space list. `updateDocument` replaces the
whole membership set (same-Space existence, distinct IDs, Primary null or one
member) after the Document-scope edit action and Project/Space archive checks
under one strong If-Match over the `documents.metadata_version`
representation; removing every membership keeps the identity and its variants
untouched, and the optional Primary moves atomically with the replacement.

## P1-T009 Product versions and default initial value

OpenAPI 0.7.0 adds `listProjectVersions`/`createProjectVersion` on
`/projects/{projectId}/versions` and `getProjectVersion`/`updateProjectVersion`
on `/versions/{versionId}`, and implements them against real PostgreSQL per
[ADR-013](../docs/adr/ADR-013-product-versions.md). A product version is
classification metadata of exactly one Project — never a Git branch, an
inheritance/merge model, a content Revision or an API DefinitionRevision. Every
Project member reads the whole registry (versions carry no per-version ACL);
governance (create, rename, status advance) is Project-administrator-only
(`manage_project` semantics) and archived Projects reject version writes with
409 while reads and lists stay available. A version is a `key` (per-Project
unique identifier such as `v3.1`, immutable after creation) plus a mutable
display `name`; duplicating a key in the same Project is 409 VERSION_KEY_EXISTS
without disclosing other Projects, where the same key may exist. `status` is
one-way — active→maintenance, maintenance→archived and direct active→archived;
reverse moves are 422 and an archived version is a frozen terminal rejecting
every write while remaining readable. Archiving the current Project default is
rejected (422 `/status`): clear or move the default first, and no existing
applicability is ever rewritten by a status or default change. Version ETags
digest `project_versions.metadata_version` plus the complete representation and
rotate on every successful write; the Project default pointer lives only on the
Project representation, so switching it never rotates version bases.
`createProjectVersion` persists a 24-hour exact replay scoped to principal +
path Project + key, reauthorizing governance and archive on replay;
`listProjectVersions` uses 15-minute permission-generation-bound snapshot
cursors ordered by versionId ascending. `updateProject` additionally rejects
`defaultProductVersionId` values pointing at an archived version with 422 — the
default initializes only future Document/FAQ/Site objects and never migrates
existing applicability, sources or Publications.

## P3-T001 Site drafts and overview pins

OpenAPI 0.12.0 adds listSites/createSite/getSite/saveSiteDraft/updateSite/getSitePins/replaceSitePins (ADR-020). Site reads return saved draft configuration and a read-only currentPublicationId, never fabricated publication status. Creation initializes Project defaults once and consumes its template once. POST requires durable principal/Project/key idempotency. Lists use ASCII identity order, snapshot cursors bound to principal/Project/limit/permission generation, with a fixed 15-minute expiry. Site owner must be a current member at assignment. Project administrators create, transfer owners and manage pins; administrators or the currently admitted owner save drafts. Archived Projects freeze writes. Site ETag covers draft, owner and authorization; pins use a separate Project ETag. PUT draft and pins fully replace only their named configuration, require If-Match (428 missing, 400 malformed, 412 stale), and never change the current Publication. Pins accept 0–3 unique same-Project Site IDs atomically. Invalid settings/foreign pins reject without partial writes, audit or outbox. Hidden Site identities return masked 404. Locale policy validation requires default and fallback Locales in enabledLocales; hide requires null fallback. Product-version context must be an eligible version of the same Project. Draft accessMode is only configuration; restricted authentication policy and Audience risk confirmation remain later tasks. Governance payloads cannot set currentPublicationId, lifecycle or a permanent type.

## P3-T007 — authenticated previews (0.18.0)

`POST /sites/{siteId}/previews` requires `{}` and Idempotency-Key. It atomically generates a Publication and immutable preview; replay within 24h preserves the same identity but recomputes current stale/staleReasons. A fresh key reparses. GET `/previews/{previewId}` rechecks administrator/current owner and current Project membership before returning any title or count. Cross-Site/hidden identities are masked, every response is no-store, and credentials never appear in URLs. Preview states are independent of build states.

Expiry covers Site/sources/navigation/theme tokens, Project/Site lifecycle, Organization permission generation and conservative Project-wide content/editorial/asset audit changes (including WorkingCopy). Existing Site previews are unaffected by Project defaults, other Site settings and new snapshots/builds/previews. Preview content remains immutable even after expiry. POST `/previews/{previewId}/builds` accepts `{}`/Idempotency-Key and rechecks expiry under the Core locks before queue/replay: stale is 409 PREVIEW_STALE, archive is 409 ARCHIVED. The result is the existing exact PublicationBuild envelope, never an activation. Existing explicit snapshot-build operations retain their historical-input semantics. GET `/previews/{previewId}/assets/{assetId}/content` permits only a resource pinned in that snapshot, returns its exact AssetVersionContent and maps missing/corrupt storage to 503. See ADR-024 for the mutation boundary and conservative invalidation scope.

## FAQ editorial protocol (P5-T001)

OpenAPI 0.31.0 adds Project-owned FAQ identity/Locale, draft, exact revision and editorial operations. The question is plain text and the answer is KDoc. FAQ_CONFLICT uses the same authorized current draft/approved-base comparison semantics as Document conflicts, with faqId and FAQ models. Saves require If-Match and explicit expectedApprovedRevision; POST writes require Idempotency-Key, and editorial actions additionally require If-Match. Project authorization/archive and Locale archive are checked before replay. Approval never publishes or indexes. See [ADR-032](../docs/adr/ADR-032-project-faq-editorial.md).

## FAQ categories and related Documents (P5-T002)

OpenAPI 0.32.0 adds eight additive operations over five paths: `listFaqCategories` / `createFaqCategory` (Project `faq-categories`), `getFaqCategory` / `updateFaqCategory` (`faq-categories/{id}`, GET/PATCH), `archiveFaqCategory` (`.../archive`, body-less POST), `getFaqCategoryAssignments` / `replaceFaqCategoryAssignments` (`faqs/{faqId}/categories`, GET/POST) and `getFaqRelatedDocuments` (`faqs/{faqId}/related-documents`, GET). Categories are ordinary Project-owned organization metadata: 0..N memberships, no Primary, no ACL, no Collection or Site-navigation semantics and no second FAQ identity or Locale copy.

Category names are trimmed to 1..200 characters and unique per Project case-insensitively across active and archived categories. `sortOrder` is a non-negative display hint while category lists paginate by `categoryId` ascending (the platform-wide identity order). Archive is terminal and detaches all memberships in the same transaction; there is no restore or permanent delete. Category read is Project-membership; create/update/archive and membership replacement require the effective `edit` action. Project archive freezes every write; reads stay available. Unknown and cross-Project identities are masked 404.

Membership replacement is a full-set POST with a strong actor/role-bound ETag and Idempotency-Key; both the ETag and key are checked after current authorization/archive, and an exact successful response replays for 24 hours. Duplicate, unknown, cross-Project and archived category ids share one 422 `/categoryIds` pointer. `listFaqs` gains additive `categoryId` and `uncategorized=true` filters; they are mutually exclusive and a continuation fixes the original filter in its snapshot. Uncategorized means zero active memberships.

Related Documents are typed `documentRef` nodes already defined by KDoc V1; FAQ stores no copy and never changes the referenced Document's Space. Save, Revision creation and submit/approve revalidate each reference against the current principal and same Project; missing, cross-Project and invisible targets share one 422 `/answer` without a title or count. The read-only resolver reports `available`, `archived`, `unavailable` or `missing`, with no title/summary/spaceId for the last two. Document editorial state never gates the FAQ. See [ADR-033](../docs/adr/ADR-033-faq-categories-related-documents.md).

## FAQ publication sources and reader payloads (P5-T004)

OpenAPI 0.34.0 opens the independent `faq_category` Site source additively;
no new operation or event kind is added. A source now carries either the
historical `{kind:"space"|"collection", label, spaceId, collectionId}` shape or
`{kind:"faq_category", label, categoryId, spaceId:null, collectionId:null}`.
FAQ categories are Project management/publishing-selection metadata, never a
Space Document pool, a Collection membership, an ACL or a Site navigation
folder. Candidates are the category's active memberships; identity dedup uses
`faqId`. Archived categories contribute nothing and surface as
`archived_sources` build warnings; archived FAQs and unapproved revisions
never enter a snapshot. Uncategorized FAQs are not publishable because no
source selects them.

The already-frozen Publication V1 schema is consumed without modification:
`faqs[]` entries carry scope/projectId/faqId/exact revision/Locale
result/Audience/question/title/route and a fixed `payload` resource;
missing translations become `resolution.hidden[]` entries with
`kind:"faq"` and the frozen `missing_approved_translation` reason. FAQ details
use `<basePath>/<locale>/faq/<opaque-slug>`; the derived index route
`<basePath>/<locale>/faq` is reserved. FAQ answers are KDoc with the same
exact asset/snippet/document bindings as Document bodies; `documentRef`
targets must be visible in the same target Locale. Payload bytes live at
`faqs/<faqId>/r<revision>-<locale>.json`, are frozen in
`publication_faq_payloads`, packaged by the Worker and digest-verified by
public reads, activation and rollback. The closed payload envelope
(`packages/publication-schema/faq-payload.schema.json`) carries the answer,
bindings and the Publication-selected categories containing the FAQ; the
Renderer never re-resolves Core.

Anonymous reader access stays exactly the P3-T010/P3-T012 gate: only the
activation head is served, disabled/deactivated/headless Sites keep the same
404, and a missing or corrupted artifact is an honest 503. Public
Sites with non-Public FAQ Audience require the existing administrator
confirmation, whose exposure/coverage entries additively carry `faqId` instead
of `documentId`. See [ADR-034](../docs/adr/ADR-034-faq-publication-sources-and-reader.md).

## Restricted reader runtime (P7-T004/T005, OpenAPI 0.44.0)

`getPublicSitePublication` and `getPublicSitePublicationResource` keep the
anonymous `{}` alternative and add optional `bearerAuth`/`cookieAuth` plus 401
`UNAUTHENTICATED` and generic 403 `FORBIDDEN`. A `public` head ignores
credentials exactly as before, so public Sites and fixtures are unchanged. A
`restricted` head requires a live bearer credential or `docfabric_session`
cookie and a current Organization membership with an effective
`core_project_role` on the Site's Project; missing/expired credentials are 401
and a live credential without that role is 403. Both denials are generic and
carry no Site name, title, route, count or Audience/restricted-group data. Every
restricted read re-evaluates membership and never caches across identities
(`Cache-Control: no-store`, `Vary: Cookie, Authorization`). `searchSite` uses
the same optional credentials and rejection stance (0.44.0, no new operation):
a `public` head still ignores credentials and keeps its anonymous 400/404/503
set; a `restricted` head answers 401 for missing/expired/revoked credentials and
generic 403 without an effective Project role, and every denial carries only the
problem fields — no items, titles, snippets, facets, counts or suggestions. The
authorized query still re-reads the serving head and pins `siteId` plus the
database `publicationId` in the physically isolated reader index; the admin
draft index never answers, and revocation applies to the next request. See
[ADR-041](../docs/adr/ADR-041-private-site-runtime-access.md) and
[ADR-030](../docs/adr/ADR-030-search-projection-isolation.md).

## FAQ search in both isolated projections (P5-T005)

OpenAPI 0.35.0 adds FAQ as a second document type inside the already isolated
`docfabric_admin_v1` and `docfabric_reader_v1` indexes. No engine, index,
consumer or query entry is added, and no migration or event kind is added.

Admin search keeps the existing authenticated `searchProject` operation. A
`kind=faq` hit carries `faqId` and optional `faqCategoryIds` instead of
`spaceId`/`documentId`; `spaceId` and `documentId` stay required for
`kind=document` hits, which keeps every historical document fixture and client
valid. `categoryId` is an additive FAQ-only filter and is rejected with the
shared 422 when combined with a Document/API/Snippet kind. FAQ search covers
all four editorial states and the unsubmitted WorkingCopy question/answer; a
FAQ is visible to every current Project member (no Space, Audience or category
authorization is invented). Document results keep the existing Space
permission trimming, FAQ results do not inherit it, and a member with no
accessible Space still receives FAQ results. The `kinds` facet carries the
real FAQ count; `spaces` excludes FAQs because they have no Space.

Reader search keeps the anonymous `searchSite` operation for public-mode
Sites (restricted-mode runtime is above). Additive `kind`
selects `document` or `faq` within the exact database serving head; additive
`category` accepts only the opaque `cat-<12 lowercase hex>` filter key and never
an internal category id. A FAQ hit carries `faqId` instead of `documentId`,
uses the exact manifest route and revision, and exposes only opaque
`faqCategories` facet counts derived from the Publication-selected categories
inside the same frozen payloads. Document hits keep their shape. Every request
still re-reads the activation gate and pins `siteId` plus the database
`publicationId`; activation/rollback switch the whole family and deactivation
keeps the shared 404. Highlighting remains the fixed `<mark>` pair over fully
escaped text. FAQ WorkingCopy text is never readable anonymously, and FAQ
editing/approval never changes a serving Publication.

Deployment adds the FAQ key families `admf:<projectId>:<faqId>:<locale>` and
`rdrf:<siteId>:<publicationId>:<faqId>:<locale>` (engine keys `admf-…` and
`rdrf-…`), so Document and FAQ primary keys can never collide even when
identifiers coincide. Rebuilds cover both types (`admin-search-rebuild`
project truth includes FAQ rows, `reader-search-rebuild` reads only the current
manifest and immutable `publication_faq_payloads`). See
[ADR-030 Addendum 2026-11-07](../docs/adr/ADR-030-search-projection-isolation.md).

## API definition identity and immutable definition revisions (P6-T001)

OpenAPI 0.36.0 adds Project-level API definition identity plus read-only
definition revision history. API definitions are not owned by a Space, do not
join Collections, do not form an ACL and carry no editorial, approval,
publication or indexed state. The immutable revision identifier is independent
from `apiVersion`, from `Document Revision`, from the Project product-version
classification and from any Publication head.

`GET /projects/{projectId}/api-definitions` lists identities using the standard
snapshot cursor. `lifecycle=active|archived|all` defaults to `active`; changing
the filter invalidates a cursor because the filter is part of the snapshot
scope. `POST /projects/{projectId}/api-definitions` requires `Idempotency-Key`,
creates an immutable `slug` unique inside the Project and accepts only
`{slug,name,description,applicableProductVersionIds}`. The product-version list
is explicit: an omitted field becomes `[]` and is never initialized from the
Project default product version. Duplicate slugs return `409
API_DEFINITION_SLUG_EXISTS`; archived Projects return `409 ARCHIVED`.

`GET /api-definitions/{id}` returns the identity, the derived latest revision
summary and a strong `ETag`. `PATCH` requires that exact `If-Match` (missing is
`428 PRECONDITION_REQUIRED`, stale is `412 RESOURCE_CONFLICT`), accepts only
`name`, `description` and `applicableProductVersionIds` — never `slug` — and
treats the version array as a full replacement. `POST /archive` requires
`Idempotency-Key`, is idempotent, is terminal and never touches revisions,
Publications, previews or indexes. Archived definitions reject later metadata
updates with `409 ARCHIVED`; reads stay available.

`GET /api-definitions/{id}/revisions` lists immutable revisions newest first
with summaries only. `GET /api-definitions/{id}/revisions/{revision}` returns
the exact original document plus its stored `valid|warning|invalid` validation
result. Revision numbers are per definition, start at 1 and must be exactly
`max + 1`; direct UPDATE/DELETE, gaps and duplicates are rejected by storage.
P6-T001 delivers no revision write endpoint: OpenAPI import, parsing and
validation are P6-T002, management UI is P6-T003, normalized reading is P6-T004
and exact Publication pinning is P6-T005. `kind=api_contract` search remains
rejected until P6-T007.

## OpenAPI import and preflight (P6-T002)

OpenAPI 0.37.0 adds `preflightApiDefinitionRevision` (`POST
/api-definitions/{id}/revisions/preflight`) and `importApiDefinitionRevision`
(`POST /api-definitions/{id}/revisions`). Both accept exactly one
`{document}` field holding one OpenAPI 3.0.x/3.1.x document as UTF-8 text; the
server detects JSON versus YAML and never trusts a client-declared format. An
empty, non-string, oversized or extra-key payload is `422 VALIDATION_FAILED` at
`/document` and never reaches parsing. Invalid UTF-8, `swagger`, `openapi: 4.x`,
external/relative `$ref`, unresolved local `$ref`, duplicate mapping keys and
missing/invalid root structure are blocking errors: import returns `422
API_DEFINITION_IMPORT_BLOCKED` with the full validation object and writes no
revision, so revision numbers never develop gaps.

Preflight is a read-only assessment without idempotency; cancelling an import
is simply not calling import, and neither operation writes a revision, event,
audit row or Publication change. Preflight returns the same
`sourceFormat/byteSize/sha256/apiVersion/openapiVersion/stats/validation` shape
plus a `comparison` against the latest stored revision (`baseRevision`,
`baseApiVersion`, `baseStats`, `statsDelta`), all null when no revision exists.

Semantic problems that still leave a normalizable document (for example a
duplicate `operationId`, a missing response, or an unsatisfied path parameter)
are non-blocking errors: import appends the immutable revision with
`validation.state=invalid`, which no publication path may consume. Warnings and
suggestions append `valid`/`warning` revisions. Diagnostics carry
`severity/path/message` plus additive `blocking/line/column`; `line`/`column`
are 1-based and resolve to the real source field, missing fields point at their
parent object. The list is stably ordered by line, column, path, severity and
message, capped at 200 entries, while the counts cover every diagnostic.
`stats` counts operations under `paths` and `webhooks`, the union of root and
operation tag names, and `components.schemas` members.

Import requires `Idempotency-Key`; an exact replay returns the same 201
representation, while reusing the key with different bytes is
`409 IDEMPOTENCY_KEY_REUSED`. Both operations require the Project edit action:
anonymous requests are 401, cross-Project or organization-only identities are
masked 404, non-editors are 403, and archived definitions or Projects are 409
without writes. Concurrent imports serialize on the definition row so revision
numbers stay unique. Each appended revision emits a Core Event of kind
`api_definition_revision` with `versions.revision`, and definition metadata
rotation reuses operation `api-definition-revision-import`; both search
projection manifests classify the new kind as `irrelevant`. Neither operation
creates or destroys a build, activates, rolls back or otherwise touches an
existing Publication. See
[ADR-036](../docs/adr/ADR-036-openapi-import-validation.md).

## Restricted Publication snapshots and policy contract (P7-T007, OpenAPI 0.46.0)

`POST /sites/{siteId}/publications` now accepts a draft with
`accessMode: public | restricted` and writes the draft's actual mode to
`manifest.site.access.mode`; the former hardcoded `public` and the 422
`/accessMode` scope gate are retired. A restricted snapshot requires no
Audience risk confirmation because every restricted read is authorized live
against Organization membership and the inherited Project role (ADR-041); the
public-site risk gate still applies only when `accessMode=public`.

Publication V1 is revised additively: `site.access` restricted requires only
`mode: "restricted"`; the former `policy` object is optional metadata with the
same `{policyId, revision}` shape, never an authorization input, a Site ACL or
a restricted user group. The official path writes no invented policy identity,
and a manifest with no policy validates and builds. The Preview generator
reuses the same admission, so `POST /sites/{siteId}/previews` freezes a
restricted draft instead of rejecting it; a preview stays authenticated and
never activates. Reader runtime behavior is
unchanged: it switches only on `site.access.mode` and public reads keep
ignoring credentials.

`RollbackPolicy.access.mode` accepts `public | restricted`, so
`getSiteActivationComparison` and `getSiteRollbackComparison` responses for a
private Site validate against the formal OpenAPI schema. No operation,
migration, event source or mutation count is added. See
[ADR-022](../docs/adr/ADR-022-publication-snapshot-generation.md) amendment and
[ADR-041](../docs/adr/ADR-041-private-site-runtime-access.md) follow-up.

## Local accounts, console sessions and Organization API tokens (P7-T008/P7-T009, OpenAPI 0.47.0; amended 2026-11-19 at 0.70.0)

`POST /auth/login` verifies a global account by exactly one of `username` or
`email` plus its password (Argon2id; 8–256 characters, no composition rules,
not equal to the account email, display name or username). One Organization —
or a valid explicit `organizationId` — creates an Organization-scoped
`docfabric_session`; a user with several Organizations receives a five-minute
single-use `selectionToken` and no cookie until
`POST /auth/login/organization` consumes it. Sending both identifiers or
neither is invalid. Wrong password, unknown identifier, disabled account and
missing admission share one 401; five failures in fifteen minutes lock the
account and answer 429 with `Retry-After`. The counter is keyed by the resolved
account, so alternating between username and email does not reset it.

`GET /auth/session` also exposes `email`, `username`, `organizationName`,
`role`, `authMethod` and `mustChangePassword` (only a password session can be
gated). `POST /auth/session/organization` switches a password session and
rotates the cookie; an OIDC session answers 409
`ORGANIZATION_SWITCH_REQUIRES_LOGIN`. `POST /auth/password` requires the
current password, rotates the current session and revokes the account's other
sessions. A password session with `must_change_password` can only call
session/logout/organizations/switch/password; every other operation answers 403
`PASSWORD_CHANGE_REQUIRED`. OIDC sessions are not gated.

The global OpenAPI security declaration is now the truthful
`[{bearerAuth: []}, {cookieAuth: []}]`: authenticated operations accept either
the Bearer token or the session cookie. Sessions and console-issued API tokens
carry an Organization scope; `organization()`/`loadProject()`/reader/search
paths reject a cross-Organization target exactly like an absent one. Trusted
CLI bootstrap tokens remain global.

`POST /organizations/{organizationId}/members` accepts either an existing
`userId` or `email` + `displayName` + `initialPassword` with an optional
`username`; the email form creates the local account and membership atomically.
An omitted username is derived from the email local part and suffixed on
collision; a taken explicit username returns 409 `USERNAME_EXISTS` and a taken
email returns 409 `EMAIL_EXISTS`. `PUT` adds
`displayName`/`email`/`username`/`status`; profile, status and password reset
are limited to a target whose only Organization is the requesting one (409
`USER_HAS_OTHER_ORGANIZATIONS`), and self-disable/self-reset are refused.
`POST .../members/{userId}/password-reset` revokes the target's sessions,
forces a change and returns a generated temporary password once.

`GET/POST /organizations/{organizationId}/api-tokens` and
`DELETE /organizations/{organizationId}/api-tokens/{tokenId}` issue, list and
revoke Organization-scoped Bearer tokens. Only the SHA-256 hash and a short
prefix are stored; the raw token is returned once. A token inherits the
selected member's roles inside the issuing Organization and no access outside
it. These endpoints require Organization administrator. The console never uses
these tokens; it authenticates with the session cookie. See
[ADR-043](../docs/adr/ADR-043-local-accounts-console-sessions.md).

## P2-T035 project Asset cleanup

An effective Project administrator starts a scan with a bodyless POST and
`Idempotency-Key` at `/projects/{projectId}/asset-cleanup`. A distinct key
during an active job binds to that job, including on subsequent replay.
GET on the collection returns the latest job or 204. GET on
`/projects/{projectId}/asset-cleanup/{jobId}` returns status, aggregate
progress and at most 50 candidates. Continue with the returned
`nextAfter` as the `after` query. Candidate names are from the Project
library. No reference titles, source identities or reference counts are
returned.

POST to the job with `{"action":"confirm"}` authorizes only its frozen
candidate set. `cancel` ends the job before confirmation. `retry` resumes
failed object deletions. Incompatible commands return 409
`ASSET_CLEANUP_STATE`. An archived Project permits job reads and prevents
new retirement. Retry can finish reclamation of already-retired keys after
archive. Non-admitted Projects and jobs outside the requested
Project return the masked 404. Admitted non-administrators receive 403.

A candidate can be skipped when it gains a formal reference or changes
after scanning. The `deleted` disposition means all exact version objects
have been reclaimed. Retired identities are unavailable from library and
exact reads as soon as the metadata retirement commits, including while
source reclamation is pending. A pagination cursor predating retirement
may return `INVALID_CURSOR`; start the list again without that cursor.
A WorkingCopy or other formal write adding a retired ID receives 422
`VALIDATION_FAILED` with the `asset_unavailable` input issue. See
[ADR-017](../docs/adr/ADR-017-asset-versions.md#p2-t035-project-cleanup-amendment).

## P2-T036 Project Asset query

GET `/projects/{projectId}/assets/query` reads one page of metadata, including
the latest committed version's declared MIME type, size and creation time
and the first version's creation time. A member of an archived Project can
read it. Reapply the same normalized parameters and limit with each
`nextCursor`. The default order is current version creation time descending;
the Asset ID breaks all ties in ascending bytewise order. The cursor's
15-minute lifetime starts on the first page. Every request checks Project
admission again. An admitted request with a malformed, expired or mismatched
cursor receives `400 INVALID_CURSOR`.

Each page reads committed metadata. Restart without a cursor to refresh after
uploads, replacements, metadata edits or retirement. A continuation can pass
a retired boundary and returns only live metadata. The legacy identity and
version lists keep their snapshot cursor behavior. See
[ADR-017](../docs/adr/ADR-017-asset-versions.md#p2-t036-project-asset-query).

### Asset folders and batch move (P2-T039)

`listAssetFolders` (`GET /projects/{projectId}/asset-folders`) returns the flat
first-level navigation: `items[{assetFolderId,name,assetCount}]` ordered by
case-folded name and the `ungroupedAssetCount`. `createAssetFolder`
(`POST`, `Idempotency-Key` required) trims surrounding Unicode whitespace and
stores the trimmed name; a per-Project case-insensitive duplicate is
`409 ASSET_FOLDER_NAME_CONFLICT`, and a 24-hour replay returns the original
creation. `getAssetFolder` exposes the representation ETag that
`renameAssetFolder` (`PATCH`, strong `If-Match`: missing 428, stale 412)
requires; a rename keeps the id and every Asset location. `deleteAssetFolder`
removes only a folder with no Assets at commit time — otherwise
`409 ASSET_FOLDER_NOT_EMPTY` — and never recurses; the composite foreign key
refuses to orphan an Asset under a concurrent upload or move. Every folder
operation requires the Project `edit` action and an unarchived Project and
masks absent and cross-Project folders as one 404.

`queryAssets` gains `folderId` (one exact folder) and `scope=ungrouped`, which
are mutually exclusive (422) and are both part of the cursor fingerprint, so a
continuation cannot change the folder. Items add the current
`folderId`/`folderName` and the opaque `metadataVersion` library basis;
"最近添加" is `sort=addedAt&direction=desc`. `moveAssets`
(`POST /projects/{projectId}/assets/move`, `Idempotency-Key` required) accepts
`{folderId: id|null, items: [{assetId, metadataVersion}]}` for at most 100
unique Assets under one page. All-or-nothing: an absent, retired or
cross-Project Asset or folder is a masked 404, and any changed basis is
`412 RESOURCE_CONFLICT` whose `errors[]` points at each offending `items[i]`
with `asset_metadata_changed`, with no Asset moved. A successful move rewrites
only the folder reference and rotates each Asset's metadata basis; identity,
immutable versions, object keys, previews, AltText, references and pinned
Publication versions stay unchanged, which is also what cleanup confirmation
re-observes. Folders emit `asset_folder` change/audit events for
create/rename/delete and `asset-move` for Assets, and neither search
projection classifies a folder as content. See
[ADR-017](../docs/adr/ADR-017-asset-versions.md#p2-t039-flat-project-folders-and-the-batch-move).

## P2-T040 strict console upload validation

`createAsset` and `replaceAsset` accept an optional `validation` field.
`validation=adminMedia` is the console upload mode: the decoded bytes must
match one of `image/png`, `image/jpeg`, `image/webp`, `image/svg+xml` and
`application/pdf`, must match the declared `mediaType`, and must decode or
parse (raster header plus a full decode within the bounded canvas budget, a
well-formed XML document whose root is `<svg>`, or a PDF header and end
marker). Core performs this check after base64 decoding and before writing any
object or metadata. Rejections are `422 VALIDATION_FAILED` with one InputIssue:
`unsupported_media_type` at `/mediaType` for a declared type outside the
allowlist or at `/content` for bytes of another format, `media_type_mismatch`
at `/content` when the detected type differs from the declared one, and
`content_corrupt` at `/content` when the payload cannot be decoded or parsed.
Omitting `validation` keeps the legacy generic contract, including existing
other media types and older clients. The 8 MiB decoded size limit and all
idempotency/replay behavior are unchanged; a retry with the same key and body
returns the original result instead of creating a second Asset.

The console uploads PNG, JPEG, WebP, SVG and PDF files in one batch with a
per-file status, byte progress, failure reason and retry. A same-name file in
the target folder is a warning: keeping it creates a second independent Asset,
while the explicit replacement action binds the existing `assetId` and appends
a version. The replace dialog keeps an image Asset in the image types and a PDF
Asset in PDF; the server re-checks the bytes in the same strict mode. PDF is an
attachment only — the image picker never lists it, and the attachment picker
shows its file information and download without rendering it inline.

The full-screen viewer opens from the management detail and the image picker.
It reads the exact version's `large` derived preview and fits it to the window;
zoom, pan, reset and Esc never read the original. Only the explicit "view
original" or "download" action requests
`GET /assets/{assetId}/versions/{version}/content`, and the viewer keeps the
version captured at open time if the Asset is replaced concurrently. Version
history selection changes the preview, metadata and download of that exact
version. See
[ADR-017](../docs/adr/ADR-017-asset-versions.md#p2-t040-strict-console-upload-and-full-screen-viewing).

## P2-T050 Space metadata (OpenAPI 0.65.0)

Space create, list, detail, update, and archive return the extended Space
representation. Create still requires only `name` and Idempotency-Key. It trims
the name and fingerprints the entire JSON body, including optional metadata and
the distinction between omitted and explicit null. Slugs are project-unique and
reserved through archive. Empty or omitted slug generates a stable ID digest
prefix, lengthened if needed. Collisions on explicit slugs return 422
`VALIDATION_FAILED` with `/slug` and `slug_taken`.

PATCH accepts any nonempty subset of name, description, default audience,
default language and maintenance IDs. Omission preserves a value. Null clears
language or a maintenance ID. Description is plain text, and whitespace-only
text becomes empty. Null language inherits the current Project default. These
defaults help clients initialize new document forms. CreateDocument continues
to require explicit audience and locale. ETags cover the complete Space
representation and its metadata version. A current If-Match is required even
for a no-op. No-ops keep the tag and emit no change. Real writes commit with the
existing Space audit and Outbox pair.

`GET /projects/{projectId}/space-owner-candidates?kind=user|team` is a
Project-administrator read. Without `spaceId`, user choices have active
Organization membership and effective Project access, as for a newly created
inheriting Space. With `spaceId`, they also need effective Space read access.
Team choices are scoped to the same Organization. An exact `candidateId`
lookup for an unavailable subject returns an empty page. Space responses
retain association IDs after removal. Resolve labels through this query and
display an unavailable label when the lookup is empty. Writes validate changed
assignments within the Space transaction. The query returns only candidate ID
and name, ordered by ID, using 15-minute snapshots scoped to the principal,
Project, filters, limit, and permission generation. Each page rechecks live
eligibility before returning names. A page whose candidates became ineligible
or whose permission generation changed returns 400 `INVALID_CURSOR`.

After migration 0047, pre-upgrade name-only creation keys preserve the original
intent and historical name, with the migrated Space metadata added. Their
replay-only ETags differ from the live resource tag. Re-fetch detail to write
using the current tag. Pending list cursors retain their historical ordering and
rows with the new defaults added. Clients that ignore unknown response fields
can continue name-only requests. Strict OpenAPI 0.64.0 response validators
reject the additional Space fields and must be upgraded for responses from
0.65.0. Roll out migration 0047 before the new Core and coordinate Core writer
cutover. Mixed Core-version traffic has incompatible Space ETags and can
create legacy-shape list snapshots. See [ADR-050](../docs/adr/ADR-050-space-organization-settings.md).

## P7-T010 Organization basic profile (OpenAPI 0.66.0)

`GET /organizations/{organizationId}` reads the current display name,
description and caller's Organization role. The representation contains
`organizationId`, `name`, `description` and
`authorization: { principalId, role }`. A scoped cookie or API token must match
the requested Organization. A bootstrap bearer credential still requires
explicit membership. An unauthenticated request is 401. A valid Organization
ID that is missing, out of scope or invisible returns the same 404 envelope
with a request-specific trace ID. A same-Organization member without the
Organization administrator role gets 403 on PATCH. The Project role does not
participate. Cookie writes use the existing CSRF and temporary-password gates.

`PATCH /organizations/{organizationId}` accepts at least one of `name` and
`description`. Omitted keys keep their values. Both values are strings, with no
NUL. Core trims the display name, requires a nonblank result and limits supplied
names to 200 Unicode code points for compatibility with the existing session
and Organization list. Display names may repeat. Descriptions are plain text
with at most 2,000 code points. An empty or whitespace-only value clears a
description. Other text is preserved and consumers render it as text. Unknown
keys, null and invalid field values return 422.

Both successful responses are `Cache-Control: no-store` and return a strong
`ETag` over the caller's representation and the separate metadata version.
PATCH takes one current `If-Match` from the same principal and target.
Missing is 428, wildcard/weak/list/duplicate/malformed is 400 and a false tag is
412 without a representation or ETag. The caller can GET the latest profile
and choose whether to resubmit. A normalized no-op returns the current profile
and tag. The Organization authorization row and rechecked credential are held
through commit, so a queued write observes a committed role or credential
revocation. An actual change rotates the metadata version with a paired
[Organization change event and audit](events/README.md#p7-t010-organization-profile).

The new routes and response schemas are additive. `GET /auth/session` and
`GET /auth/organizations` continue to read display names from the current
Organization rows without changing existing response shapes or session identity.
Migration 0048 supplies an empty description and initial version for existing rows.
Apply migration 0048 before starting Core with these routes.

## P2-T070 Site-scoped Publication Snapshot and Build Sequence Numbers (OpenAPI 0.67.0)

OpenAPI 0.67.0 additively exposes authoritative, Site-scoped 1-based monotonic
sequence numbers (`snapshotNo` / `buildNo`, plus `currentSnapshotNo` /
`currentBuildNo` / `activeSnapshotNo` / `activeBuildNo`) on `PublicationSnapshot`,
`PublicationSnapshotDetail`, `PublicationBuild`, `SitePreviewSummary`,
`SitePreview`, `PublicationHistory` (whose items carry `PublicationSnapshot` and
`PublicationBuild`), `ActivationComparison` and `RollbackComparison` (via their
snapshot and build objects), `Site`, `SiteThemeResolution`, and
`SiteThemeResolutionV2`.

- **Atomic allocation**: `POST /sites/{siteId}/publications` (and
  `POST /sites/{siteId}/previews` via the shared generator) acquires the Site
  row lock (`FOR UPDATE`) and assigns `snapshot_no = COALESCE(MAX(snapshot_no), 0) + 1`
  per `site_id`, guarded by `UNIQUE (site_id, snapshot_no)` and a `BEFORE INSERT`
  monotonic trigger. `POST .../builds`, `POST .../builds-with-activation`, and
  `POST .../previews/{previewId}/builds` acquire the Site row lock and assign
  `build_no = COALESCE(MAX(build_no), 0) + 1` per `site_id`, guarded by
  `UNIQUE (site_id, build_no)` and `core_publication_build_guard`.
- **Idempotency & retry invariants**: 24-hour idempotent replay returns the
  original response with the same `snapshotNo` / `buildNo`. A failed snapshot
  or build admission before commit consumes no sequence number; a Worker-failed
  build retains its `buildNo`, and an explicit `retryOf` allocates a new higher
  `buildNo` rather than reusing the failed build's number.
- **Immutability & zero artifact drift**: Migration `0049` backfills existing
  `publications` and `publication_builds` rows per `site_id` ordered by
  `(created_at, id COLLATE "C")` without altering `manifest`, `effective_theme`,
  `summary`, or `Publication V1` schemas, and without modifying any existing build
  ZIP bytes or `ActivePublication` digests. Public anonymous reader responses
  (`PublicSitePublication`) remain unchanged. See
  [ADR-052](../docs/adr/ADR-052-entity-id-readability-slugs.md).

## P2-T071 Core Read-Model Display Names and Permission-Safe Diagnostic Readability (OpenAPI 0.68.0)

OpenAPI 0.68.0 additively extends Core read models with optional human-readable
display names and block context excerpts without removing or renaming any
existing identifier fields:

- **Member display names**: `Site.ownerDisplayName`,
  `SiteDeactivation.deactivatedByDisplayName`,
  `SiteAudienceConfirmation.confirmedByDisplayName`,
  `SiteAudienceConfirmationRecord.confirmedByDisplayName`,
  `PublicationBuild.createdByDisplayName`, and
  `EditorialDecision.actorDisplayName` (shared by Document and FAQ editorial
  history). When a historical actor or owner is no longer a member of the owning
  Organization (or has no active user display name), Core returns `"已移除成员"`
  while preserving the immutable user ID for auditability.
- **Admin search hydration**: `ProjectSearchHit` adds optional `spaceName`,
  `apiDefinitionName`, `faqCategoryNames`, and `applicableProductVersionKeys`,
  hydrated inside Core's query transaction after Meilisearch permission-scoped
  filtering so renamed metadata stays current without altering search index
  projections or leaking unauthorized scopes.
- **Dependency health, publication closure, reference diagnostics & snippet references**:
  `HealthIssue`, `PublicationHealthIssue`, and `PublicationReferenceDiagnostic`
  add optional `targetTitle`, `sourceTitle`, and `blockExcerpt`;
  `SnippetReference` adds optional `documentTitle` and `blockExcerpt`.
  - **Strict permission-mask invariant**: Whenever a target is absent,
    cross-Project, or unreadable by the caller (`reason = target_unavailable` in
    `HealthIssue` or `PublicationReferenceDiagnostic`), both `targetTitle` and
    `blockExcerpt` remain `null` (isomorphic to a missing target) and never
    disclose unauthorized titles or target body text.
  - Public anonymous Reader contracts remain untouched.

## P2-T073 Document and Collection Slugs (OpenAPI 0.69.0)

Document, Document governance, Collection and navigation palette responses
include an optional `slug`. Migration `0050` adds independent unique
`(space_id, slug)` constraints to Documents and Collections. A Slug contains
1–64 lowercase ASCII letters, digits and single separating hyphens. Existing
identities and idempotency receipts without Slugs remain valid.

Omit `slug` on create to allocate it from the Document title or Collection
name. Core transliterates Chinese to toneless pinyin and folds Latin accents
where supported. Titles without usable characters start from `page` or
`collection`. Auto allocation uses the first available suffix starting at
`-2`. An explicit duplicate returns 422 with `/slug` and `slug_taken`.
Creation replays retain the original response. Renaming a Document variant or
Collection preserves its Slug.

Use `updateDocumentGovernance` or `updateCollection` with the matching strong
`If-Match` to change the Slug. Omission preserves the value. Null and empty
values are invalid. Existing authorization, archive freezes and stale-basis
412 responses apply. A Slug is identity metadata and grants no access.

New manual navigation entries suggest the persisted Slug. Authored routes
remain explicit. New dynamic Collection children take the persisted Document
Slug, with a deterministic short alias for pre-migration documents. Existing
explicit routes take priority. Generated collisions receive deterministic
short suffixes. Document IDs and block anchors still bind references, while
new snapshots record the resolved paths. Activation, reader access and
rollback continue to use the exact frozen Manifest and artifact.

## P2-T086 Content Two-Stage Deletion & Trash (OpenAPI 0.84.0)

OpenAPI `0.84.0` adds two-stage deletion (soft delete to trash, restore, and
explicit confirmed purge / empty-trash) across Documents, single Document Locale
variants, FAQs, single FAQ Locale variants, and API Definitions:

- **Pre-deletion impact & forced Site unbinding (`delete-preflight`, `?force` / `{ force: true }`)**:
  - `getDocumentDeletePreflight` (`GET /documents/{documentId}/delete-preflight?childrenStrategy=promote|cascade`)
    and `getApiDefinitionDeletePreflight` (`GET /api-definitions/{apiDefinitionId}/delete-preflight`)
    report child counts, cross-document `referencingDocumentCount`, `activeSiteBindings`,
    and `canForceUnbindSites`.
  - `deleteDocument` (`DELETE /documents/{documentId}`) and the updated
    `deleteApiDefinition` (`DELETE /api-definitions/{apiDefinitionId}`) require
    `If-Match`, accept an optional JSON body (`childrenStrategy` / `force`), and
    return `200` with `DeleteDocumentResult` / `DeleteApiDefinitionResult`. Non-forced
    deletion blocked by an active Site returns `409 NODE_IN_USE` with `bindings[]`;
    forced deletion atomically removes the referencing `site_sources` / `site_navigation`
    bindings only when the caller holds Site manage permission.
- **ETag & Trash concurrency / confirmation guards**:
  - Single-item delete, restore, and purge endpoints for Document, Document variant,
    FAQ (`getFaq` now emits `ETag`), FAQ variant, and API Definition require
    `If-Match` (missing header returns `428 PRECONDITION_REQUIRED`; stale basis
    returns `412 RESOURCE_CONFLICT`).
  - Destructive hard-purge and empty-trash operations (`purge*`, `emptySpaceTrash`,
    `emptyProjectFaqTrash`, `emptyProjectApiDefinitionTrash`) require
    `{ "confirm": true }` (`ConfirmTrashActionRequest`).
  - Domain conflict codes: `LAST_ACTIVE_VARIANT` (409) when attempting to soft-delete
    the only remaining active variant of a Document or FAQ; `NOT_IN_TRASH` (409) on
    restore/purge of a non-trashed target; `ALREADY_IN_TRASH` (409) on soft-deleting
    an already-trashed target.
- **Restore & Slug reallocation**:
  - `restoreDocument` (`POST /documents/{documentId}/restore`) accepts optional
    `parentNodeId`; when the original parent is missing or trashed, it places the
    Document at Space root and sets `restoredParentNodeId: null`.
  - Both `restoreDocument` and `restoreApiDefinition` reallocate a unique slug if
    the previous slug was claimed by another active entity while in trash, returning
    `slugReallocated: true`.
  - Archived FAQ variants and archived API Definitions may enter trash, restore
    (with archived FAQ variants safely resetting to `draft`), or purge; archived
    Projects/Spaces remain frozen.
- **Database Migration `0063` & Events**:
  - Adds soft-delete columns/indexes, partial unique active slugs (`documents_space_slug_active_key`,
    `api_definitions_project_slug_active_key`), controlled purge triggers (`docfabric.purge_confirmed = 'true'`),
    `publication_api_payloads` target check on insert (preserving historical snapshots
    after API definition purge), and `AFTER DELETE` asset reference cleanup on
    `document_revisions` / `faq_revisions`.
  - `api/events/change.schema.json` and Search Projection `admin.eventClassification`
    include all 15 new core change operations (`document-*`, `document-variant-*`,
    `faq-variant-create`, `faq-*`, `faq-variant-*`, `api-definition-restore/purge`).

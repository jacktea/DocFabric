# ADR-062 — 文档划词批注与异步评论体系（纯外置双因子锚点与零污染隔离）

- Status: **Accepted**（2026-12-01 用户确认四项产品边界并授权规划立项 `P2-E26`）
- Date: 2026-12-01
- Scope: 管理端 Document（含草稿编辑态与修订审阅态、按 `locale` 语种变体隔离）划词批注（单块与跨段文本选区）与非文本整块批注、纯外置双因子锚点与前端三级重定位/失锚降级、批注线程与评论回复/解决/重开/删除权限模型、安全 `@提及`（严格实时 `read` 权限裁剪）与站内「批注收件箱」抽屉、修订批准非阻断提示，以及导出 / Site Publication / 搜索 / AI 管道的零污染隔离边界
- Upstream: [ADR-001](ADR-001-kdoc-stable-contract.md)、[ADR-004](ADR-004-working-copy-revision.md)、[ADR-006](ADR-006-optimistic-editing.md)、[ADR-010](ADR-010-effective-permissions.md)、[ADR-011](ADR-011-space-lifecycle.md)、[ADR-019](ADR-019-core-change-events-audit.md)、[ADR-052](ADR-052-entity-id-readability-slugs.md)、[ADR-056](ADR-056-space-unified-tree-and-authoring.md)、[ADR-060](ADR-060-content-deletion-trash-and-force-unbind.md)、[ADR-061](ADR-061-document-import-export-and-typst-publishing.md)

---

## Context

DocFabric 已完成知识核心、左树右编工作台（`P2-E18`/`P2-E21`）、结构化差异对比与审校（`P2-E23`）、全格式导出与导入（`P2-E24`/`P2-E25`）以及 Phase 9 AI 一期，而实时协同（`P9-E01` Yjs）维持 `Deferred`。在此前提下，多角色文档团队在编校与审阅流程中迫切需要**站内异步沟通闭环**，且用户明确要求一步到位交付**划词批注**体验。

设计必须在平台既有冻结红线内收敛：

1. **KDoc V1 零侵入**：[KDoc Schema V1](../../packages/kdoc-schema/schema.json) 只描述稳定领域正文，不承载协作批注态；往正文写入 `comment` mark 会导致审阅者/查看者发起批注时不得不改写 `WorkingCopy`、误触发编辑态 `If-Match` 乐观锁冲突（`412`），甚至污染无权修改正文的 `viewer` 角色边界。
2. **导出与站点零污染**：文档导出（Markdown / `.docx` / Typst PDF）、Publication 快照构建与 Reader 渲染、管理/读者搜索投影及 AI 翻译/RAG 分块不得包含任何批注或回复。
3. **无 CRDT 下的选区稳定性**：在没有 Yjs 字符级 CRDT 的前提下，正文编辑、AI 改写或导入覆盖会使纯偏移量失效，需要高鲁棒性的外置锚点重定位与诚实的失锚降级机制。

---

## Decision

### D1. 纯外置双因子锚点模型与三级重定位引擎

1. **零 KDoc 侵入**：保持 `packages/kdoc-schema/schema.json` 与 `document_working_copies` / `document_revisions` 逐字节不变。任何批注写入（发起、回复、编辑、解决、重开、删除）**绝不**修改 `WorkingCopy`，**绝不**生成 `Revision`，**绝不**改变文档正文的强 `ETag`。
2. **封闭双形态锚点（`anchor`）**：
   - **`text_range`（划词批注，支持单块与跨段文本选区）**：存储 `startBlockId`、`endBlockId`、`exactText`（1..1000 字符）、`prefix`（0..64 字符上下文前缀）、`suffix`（0..64 字符上下文后缀）、`startOffset`（起始块内 UTF-16 字符偏移）与 `endOffset`（结束块内 UTF-16 字符偏移）。
   - **`block`（非文本整块批注）**：针对 `image`、`attachment`、`codeBlock`、`table`、`mathBlock`、`mermaidBlock`、`embed`、`snippetRef`、`documentRef`、`apiRef`、`callout`、`divider` 等块级目标，存储 `blockId`、`blockType` 与只读预览摘要 `excerpt`（0..200 字符）。其中 `codeBlock` 与 `table` 同时允许文本划词与整块批注两种触发入口。
   - **可选 `anchorContext`**：记录发起批注时的视图基线 `{ source: "working_copy" | "revision", revisionNumber?: integer }`，仅作溯源展示。
3. **纯 View 层高亮与三级重定位**：
   - 编辑器（`packages/kdoc-editor`）与审阅全文视图（`KdocDiffView` 只读全文 / `RevisionReview`）均通过独立的 ProseMirror Plugin 以 `Decoration.inline` / `Decoration.node` 渲染高亮，不进 KDoc JSON，且高亮刷新 transaction 设置 `addToHistory: false`。
   - 前端对当前可见文档树执行三级确定性重定位：
     - **L1（精确块与偏移校验）**：按 `startBlockId`/`endBlockId` 找到对应块并核验偏移区间文本是否与 `exactText` 一致；
     - **L2（W3C 上下文文本重匹配）**：当 L1 因前后增删文字偏移飘移时，在目标块（及跨段相邻区间）内利用 `prefix + exactText + suffix` 滑窗匹配并优先取距离原偏移最近的匹配，使批注能跨草稿修改与自动保存持续追随原文；
     - **L3（失锚降级 `detached`）**：当目标块被删除或选区文本被改写致无法匹配时，自动标记为 `detached`（「原文已变更」），正文不伪造错误高亮，右侧批注卡片完整保留原始 `exactText`/块摘要与全部讨论历史，仍支持回复、解决、重开与删除。

### D2. 领域存储模型与前向迁移（`0068_document_annotations.sql`）

1. 保持历史迁移 `0001`～`0067` 逐字节不变；新增前向迁移 `0068_document_annotations.sql`（68 迁移 / 137 表），新增三张业务表并按 [ADR-052](ADR-052-entity-id-readability-slugs.md) 使用 `at_`（线程）与 `ac_`（评论）前缀 `core_id`：
   - **`public.document_annotation_threads`**：按 `(document_id, locale)` 挂载批注线程，包含 `status`（`open` / `resolved`）、`anchor_kind`（`text_range` / `block`）、`anchor_payload`（jsonb 对象）、`anchor_context`（jsonb 对象）、`created_by_user_id`、`resolved_by_user_id`、`resolved_at`、`comment_count`、`last_activity_at`、`deleted_at` 及一致的状态 CHECK 约束。
   - **`public.document_annotation_comments`**：存储线程内主评与回复，`is_root` 通过部分唯一索引 `UNIQUE (thread_id) WHERE is_root = true` 保证每线程恰有一条不可单独删除的主评；`body` 限长 1..4000 字符；支持 `edited_at` 与 `deleted_at` 软删除。
   - **`public.document_annotation_mentions`**：以 `(comment_id, mentioned_user_id)` 为主键记录显式 `@提及` 关系及 `read_at` 已读时间戳，配合 `(mentioned_user_id, project_id, read_at, created_at DESC)` 索引支撑站内收件箱高速查询。
2. **原子审计与零投影污染**：写操作在 Core 事务内写入不可变 `audit_events`（元数据事件，不含正文）；**严禁**向 `outbox_events` 派发搜索或发布重建事件，从底层保证批注改动不触发 Meilisearch 重建或站点构建。

### D3. 权限矩阵、生命周期与审阅联动边界

1. **复用既有 4 类角色（不新增第 5 类角色）**：基于 `backend/internal/core/permissions.go` 实时计算 Document 有效权限：
   - **查看、发起新线程、回复**：所有具备当前 Document 实时 `read` 权限的角色（`viewer` / `editor` / `reviewer` / `administrator`）均可执行；无权访问文档或文档已软删进入回收站时统一返回 `404 NOT_FOUND` 掩码。
   - **解决（`resolve`）/ 重开（`reopen`）/ 删除整个线程**：仅**线程发起人本人（`created_by_user_id`）**或具备当前 Document 实时 `edit` 权限的角色（`editor` / `reviewer` / `administrator`，对应「编辑者以上」）可执行；无权者（例如试图解决他人线程的 `viewer`）返回 `403 FORBIDDEN`。
   - **编辑 / 软删单条回复**：仅该条评论作者本人（`author_user_id`）或项目 `administrator` 可执行；线程首条主评（`is_root = true`）不可单独删除（返回 `409 ANNOTATION_ROOT_COMMENT_UNDELETABLE`），须通过删除整线程操作移除。
2. **归档冻结**：所属 Project 或 Space 处于 `archived` 时，所有批注写入操作（发起、回复、编辑、删除、解决、重开、标记已读除外或仅限文档写操作按归档规则——注：创建/回复/编辑/删除/解决/重开统一返回 `409 ARCHIVE_READ_ONLY`；站内收件箱对既有提及的「标记已读」属于个人阅读状态整理，允许继续操作以便清理未读角标），历史批注在文档界面保持只读可见。
3. **文档生命周期语义**：
   - **软删与还原（[ADR-060](ADR-060-content-deletion-trash-and-force-unbind.md)）**：文档或单语种变体移入回收站期间，相关批注对外部查询不可见（`404` 掩码）且不计入收件箱未读数；还原后恢复原样；彻底删除文档或单语种变体时，级联清理对应批注数据。
   - **复制文档（[ADR-056](ADR-056-space-unified-tree-and-authoring.md)）**：`duplicateDocument` 只复制正文结构，**不复制**原文档的批注与讨论历史。
   - **多语言变体**：批注严格隔离在 `(document_id, locale)` 下，切换语种变体只加载该语种的批注。
4. **审阅与批准非阻断**：`RevisionReview` / `ContentReviewWorkbench` 支持查看与发起划词批注；当目标语种存在 `openCount > 0` 的未解决批注时，点击「批准修订」前在审阅界面展示清晰的**非阻断提示**（告知仍有 N 条未解决批注，仍可继续批准，绝不阻止批准流转）。

### D4. 安全 `@提及` 与站内「批注收件箱」

1. **严格最小披露的候选人查询**：`GET /api/v1/documents/{documentId}/annotation-mention-candidates` 对任何具备该 Document `read` 权限的成员开放，但服务端必须实时过滤：`活跃组织成员 ∩ 对目标 Document 具备实时 read 权限`（支持按 `displayName` / `username` 模糊检索并分页上限保护）。提交评论时前端显式传递 `mentionedUserIds`（≤20），服务端重新逐一校验每个 ID 是否满足上述交集，任一不合法或无权用户直接返回 `422 ANNOTATION_MENTION_FORBIDDEN`，严禁通过 `@提及` 探测受限文档以外的成员或给无权者发送通知。
2. **站内收件箱零泄露**：`GET /api/v1/projects/{projectId}/annotations/inbox`（支持 `mentioned` / `participating` / `all_open` 范围、`status`、`unreadOnly` 与游标分页）在 SQL 查询与结果装配阶段强制校验调用者对对应文档的实时 `read` 权限，并排除已软删文档/线程；一旦某成员被撤销空间/文档访问权，其原有提及与参与条目及未读计数立即消失，绝不泄露标题、摘录或未读角标数。一期不接入外部邮件或 Webhook 通知。

### D5. OpenAPI `0.92.0` 契约与 `P2-E26` 交付顺序

1. **契约演进**：基于当前 `0.91.0` 向后兼容升级至 **`0.92.0`**，新增 `Annotations` Tag 及 12 个 Core HTTP 操作（线程列表/创建/详情/解决/重开/删除、回复创建/编辑/软删、提及候选人、收件箱列表/已读标记），写入 `api/PROTOCOL.md`、协议 fixtures 与 Go/TS 代码生成物。线程与回复创建支持 `Idempotency-Key`（24h 幂等回放）；单条线程/评论支持强 `ETag` 与条件更新保护；写操作同步检查 `If-Match` / 状态一致性。
2. **六任务顺序交付（`P2-E26`：`P2-T115`～`P2-T120`）**：
   - `P2-T115`：契约 `0.92.0` + 迁移 `0068` + Codegen + 最小路由存根；
   - `P2-T116`：Core 12 操作运行时、权限矩阵、安全 `@提及` 与收件箱 API（可与 `P2-T117` 并行）；
   - `P2-T117`：`@docfabric/kdoc-editor` 纯外置双因子锚定/三级重定位引擎 + ProseMirror 高亮插件 + 划词/整块触发；
   - `P2-T118`：Admin-Web 批注侧栏、编辑态/审阅态接入、批准非阻断提示与 `@提及` UI；
   - `P2-T119`：Admin-Web 顶栏未读角标、站内「批注收件箱」抽屉与深链定位；
   - `P2-T120`：真实隔离栈联合验收、`0067→0068` 无损升级演练与导出/站点零污染验证。

---

## Consequences

- **正面收益**：一步到位满足团队“划词 + 整块”异步批注协作诉求；零改动 KDoc V1 与 Publication Schema，天然与导出（MD/DOCX/PDF）、站点发布、搜索和 AI 管道隔离；`viewer` 也能参与批注且无权修改正文，不与 `If-Match` 乐观锁打架。
- **代价与权衡**：前端需维护高覆盖率的 UTF-16 块偏移与上下文滑窗重定位引擎；当大段文本被彻底重写或块被删掉时，批注退化为 `detached` 状态（「原文已变更」），需要清晰的侧栏卡片承接。

---

## Alternatives Considered

1. **在 KDoc 正文中引入 `comment` inline mark**：被否决。原因：会污染长期正文协议；`viewer`/`reviewer` 发批注无法不改正文；任意增删批注都会产生新的正文版本并触发作者的 `412` 保存冲突；导出和 Publication 还需额外做清洗黑名单。
2. **仅做块级（`blockId`）批注**：被用户明确否决。用户已确定一步到位做划词批注；本方案通过「`text_range`（单块与跨段划词）+ `block`（非文本整块）+ 三级重定位降级」同时覆盖精准划词与稳定性底线。
3. **新增第 5 类「评论员」角色**：被否决。违反既有四角色冻结规则（[PLAN.md](../../PLAN.md)），直接复用 `read`（发起/回复）与 `edit`（解决/重开/删除他人线程）动作边界即可精确覆盖。

---

## Follow-ups

- 规格文档：[document-annotations-spec.md](../design/document-annotations-spec.md)
- 实施计划：[document-annotations-plan.md](../plans/document-annotations-plan.md)
- 任务拆解：`P2-E26`（[P2-T115](../issues/phase-2/P2-T115.md)～[P2-T120](../issues/phase-2/P2-T120.md)）

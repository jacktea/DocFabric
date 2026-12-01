# 文档划词批注与异步评论体系 — 实施计划

- 日期：2026-12-01
- 状态：**Batch Complete（2026-12-01，`P2-E26` 六项 `P2-T115`～`P2-T120` 全部 `Done` / `self_review_passed`）**——契约 `0.92.0` / 迁移 `0068`（68 迁移 / 137 表 / 42 `z_core_change`，[P2-T115 证据](../issues/evidence/P2-T115.md)）→ Core 12 操作运行时（[P2-T116](../issues/evidence/P2-T116.md)）→ `kdoc-editor` 锚定引擎与高亮层（[P2-T117](../issues/evidence/P2-T117.md)）→ Admin 侧栏/双态/批准提示（[P2-T118](../issues/evidence/P2-T118.md)）→ 收件箱与深链（[P2-T119](../issues/evidence/P2-T119.md)）→ 真实隔离全栈联合验收 + `0067→0068` 无损升级 + 导出/发布/搜索零污染（[P2-T120](../issues/evidence/P2-T120.md)：连续两轮 102 checks，0 fail / 0 unverified / 0 pageerror，`axe` 0；验收暴露并修复 3 处真实缺陷）。registry 已无 `Planned`/`Ready`/`In Progress`，后续方向由用户调度（[批次收口交接](../issues/handoffs/P2-E26-closeout-next-session.md)）
- 关联文档：[ADR-062](../adr/ADR-062-document-inline-annotations-and-comments.md) · [功能规格](../design/document-annotations-spec.md) · [Phase 2 目录](../issues/phase-2/README.md#p2-e26) · [首项交接](../issues/handoffs/P2-T115-next-session.md)
- 拟定批次：**`P2-E26`（`P2-T115`～`P2-T120`，共 6 个 Issue）**

---

## 1. 交付拓扑与依赖 DAG

```text
P2-T079（Done） + P2-T090（Done） + P2-T095（Done） + P2-T102（Done）
  └──▶ P2-T115（契约与底座：OpenAPI 0.92.0 + 迁移 0068 + Codegen + 最小路由存根）
         ├──▶ P2-T116（Core 批注运行时：12 操作、4 角色权限、安全 @提及与收件箱）
         └──▶ P2-T117（kdoc-editor：外置双因子锚定/三级重定位引擎 + 高亮 Decoration + 划词/整块触发）
                └──▶ P2-T118（Admin-Web：右侧批注侧栏 + 编辑/审阅双态集成 + 批准非阻断提示 + @提及 UI）
                       └──▶ P2-T119（Admin-Web：顶栏未读角标 + 站内「批注收件箱」抽屉 + 深链定位）
                              └──▶ P2-T120（真实隔离栈联合验收 + 0067→0068 无损升级 + 导出/站点零污染验证）
```

> **分支建议**：正式授权启动 `P2-T115` 前，建议基于最新已合入基线创建独立特性分支 `codex/document-annotations`（或在当前用户明确指定的开发分支上推进）；全批次通过 `P2-T120` 真实栈联合验收后统一收口。

---

## 2. 数据库前向迁移草案（`0068_document_annotations.sql`，归 `P2-T115`）

> 历史迁移 `0001`～`0067` 保持逐字节不变（从 **67 迁移 / 134 表** 增至 **68 迁移 / 137 表 / 42 `z_core_change` 触发器**）。正式 SQL 在 `P2-T115` 落地，并通过 `pnpm db:smoke`（空库 `0001..0068` 与存量 `0067→0068` 无损升级）及 `pnpm db:constraints` 核验。

1. **`public.document_annotation_threads`**：
   - 主键与归属：`id core_id PRIMARY KEY`（`at_` 前缀）、`organization_id core_id NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE`、`project_id core_id NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE`、`document_id core_id NOT NULL REFERENCES public.documents(id) ON DELETE CASCADE`、`locale text NOT NULL`（复用现有 locale 格式约束）；
   - 状态与解决信息：`status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved'))`、`created_by_user_id core_id REFERENCES public.users(id) ON DELETE SET NULL`、`resolved_by_user_id core_id REFERENCES public.users(id) ON DELETE SET NULL`、`resolved_at timestamptz`；
   - 锚点载荷：`anchor_kind text NOT NULL CHECK (anchor_kind IN ('text_range', 'block'))`、`anchor_payload jsonb NOT NULL CHECK (jsonb_typeof(anchor_payload) = 'object')`、`anchor_context jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(anchor_context) = 'object')`；
   - 统计与生命周期：`comment_count integer NOT NULL DEFAULT 0 CHECK (comment_count >= 0)`、`last_activity_at timestamptz NOT NULL DEFAULT clock_timestamp()`、`deleted_at timestamptz`、`created_at timestamptz NOT NULL DEFAULT clock_timestamp()`、`updated_at timestamptz NOT NULL DEFAULT clock_timestamp()`；
   - 状态一致性约束：`(status = 'open' AND resolved_at IS NULL) OR (status = 'resolved' AND resolved_at IS NOT NULL)`；
   - 索引：
     - `document_annotation_threads_doc_locale_status_idx` ON `(document_id, locale, status, last_activity_at DESC) WHERE deleted_at IS NULL`；
     - `document_annotation_threads_project_status_idx` ON `(project_id, status, last_activity_at DESC) WHERE deleted_at IS NULL`。

2. **`public.document_annotation_comments`**：
   - 主键与归属：`id core_id PRIMARY KEY`（`ac_` 前缀）、`thread_id core_id NOT NULL REFERENCES public.document_annotation_threads(id) ON DELETE CASCADE`、`organization_id core_id NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE`、`project_id core_id NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE`、`document_id core_id NOT NULL REFERENCES public.documents(id) ON DELETE CASCADE`；
   - 内容与生命周期：`author_user_id core_id REFERENCES public.users(id) ON DELETE SET NULL`、`is_root boolean NOT NULL DEFAULT false`、`body text NOT NULL CHECK (char_length(btrim(body)) BETWEEN 1 AND 4000)`、`edited_at timestamptz`、`deleted_at timestamptz`、`created_at timestamptz NOT NULL DEFAULT clock_timestamp()`、`updated_at timestamptz NOT NULL DEFAULT clock_timestamp()`；
   - 约束与索引：
     - 部分唯一索引 `document_annotation_comments_one_root_per_thread_idx`：`UNIQUE (thread_id) WHERE is_root = true`（确保每线程恰有一条不可单独删除的主评）；
     - 列表索引 `document_annotation_comments_thread_order_idx` ON `(thread_id, created_at ASC, id ASC)`。

3. **`public.document_annotation_mentions`**：
   - 列：`comment_id core_id NOT NULL REFERENCES public.document_annotation_comments(id) ON DELETE CASCADE`、`thread_id core_id NOT NULL REFERENCES public.document_annotation_threads(id) ON DELETE CASCADE`、`organization_id core_id NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE`、`project_id core_id NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE`、`document_id core_id NOT NULL REFERENCES public.documents(id) ON DELETE CASCADE`、`mentioned_user_id core_id NOT NULL REFERENCES public.users(id) ON DELETE CASCADE`、`read_at timestamptz`、`created_at timestamptz NOT NULL DEFAULT clock_timestamp()`；
   - 主键：`PRIMARY KEY (comment_id, mentioned_user_id)`；
   - 索引：`document_annotation_mentions_inbox_idx` ON `(mentioned_user_id, project_id, read_at, created_at DESC)`。

4. **审计与零 Outbox 隔离**：
   - 写操作在事务内写入不可变 `audit_events`（元数据事件，不含正文）；
   - 不注册 `z_core_change` 触发器，不向 `outbox_events` 写搜索或发布事件。

---

## 3. OpenAPI `0.92.0` 契约规划（基线 `0.91.0`，归 `P2-T115`）

全部新增端点向后兼容，统一使用 `Annotations` Tag：

| 操作 ID                                   | 方法与路径                                                                                 | 说明与关键规则                                                                                                                                                    |
| ----------------------------------------- | ------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `listDocumentAnnotationThreads`           | `GET /api/v1/documents/{documentId}/annotation-threads`                                    | 参数 `locale`（必填）、`status=open\|resolved\|all`（默认 `all`）；返回 `items[]`（含完整评论与提及用户摘要）及 `openCount` / `resolvedCount`                     |
| `createDocumentAnnotationThread`          | `POST /api/v1/documents/{documentId}/annotation-threads`                                   | 必填 `Idempotency-Key`；创建线程 + 主评 + `@提及`，返回 `201` + 强 `ETag`；`read` 权限即可（归档 `409` / 无权掩码 `404`）                                         |
| `getDocumentAnnotationThread`             | `GET /api/v1/documents/{documentId}/annotation-threads/{threadId}`                         | 返回单个线程完整详情与强 `ETag`                                                                                                                                   |
| `createDocumentAnnotationComment`         | `POST /api/v1/documents/{documentId}/annotation-threads/{threadId}/comments`               | 必填 `Idempotency-Key`；追加回复 + `mentionedUserIds?`，更新 `comment_count`/`last_activity_at`，返回 `201`                                                       |
| `updateDocumentAnnotationComment`         | `PATCH /api/v1/documents/{documentId}/annotation-threads/{threadId}/comments/{commentId}`  | 编辑评论正文与提及，支持强 `If-Match`（或线程/评论条件版本），仅作者本人或 `administrator`                                                                        |
| `deleteDocumentAnnotationComment`         | `DELETE /api/v1/documents/{documentId}/annotation-threads/{threadId}/comments/{commentId}` | 软删单条回复，仅作者本人或 `administrator`；若为 `is_root = true` 主评返回 `409 ANNOTATION_ROOT_COMMENT_UNDELETABLE`                                              |
| `resolveDocumentAnnotationThread`         | `POST /api/v1/documents/{documentId}/annotation-threads/{threadId}/resolve`                | 解决线程（幂等），仅发起人本人或实时 `edit` 以上；支持可选强 `If-Match`                                                                                           |
| `reopenDocumentAnnotationThread`          | `POST /api/v1/documents/{documentId}/annotation-threads/{threadId}/reopen`                 | 重开线程（幂等），仅发起人本人或实时 `edit` 以上                                                                                                                  |
| `deleteDocumentAnnotationThread`          | `DELETE /api/v1/documents/{documentId}/annotation-threads/{threadId}`                      | 软删整个线程，仅发起人本人或实时 `edit` 以上，返回 `204`                                                                                                          |
| `listDocumentAnnotationMentionCandidates` | `GET /api/v1/documents/{documentId}/annotation-mention-candidates`                         | 参数 `q?`、`limit?`；返回活跃组织成员 ∩ 对该文档有实时 `read` 权限的用户                                                                                          |
| `listProjectAnnotationInbox`              | `GET /api/v1/projects/{projectId}/annotations/inbox`                                       | 参数 `scope=mentioned\|participating\|all_open`、`status=open\|resolved\|all`、`unreadOnly`、`cursor`、`limit`；严格实时过滤权限，返回条目及 `unreadMentionCount` |
| `markProjectAnnotationInboxRead`          | `POST /api/v1/projects/{projectId}/annotations/inbox/mark-read`                            | 请求 `{ threadIds?: Id[], markAll?: boolean }`，标记个人 `@提及` 为已读并返回最新 `unreadMentionCount`                                                            |

**新增 Problem 错误码（写入 `api/PROTOCOL.md`）**：

- `ANNOTATION_ROOT_COMMENT_UNDELETABLE`（409）：尝试单独删除线程首条主评；
- `ANNOTATION_MENTION_FORBIDDEN`（422）：`mentionedUserIds` 包含不存在、已停用或对当前文档无 `read` 权限的成员；
- 复用既有标准错误码：`ARCHIVE_READ_ONLY`（409）、`FORBIDDEN`（403）、`NOT_FOUND`（404 权限/软删掩码）、`PRECONDITION_FAILED`（412）、`PRECONDITION_REQUIRED`（428）。

---

## 4. Issue 拆解汇总（`P2-E26`）

| Issue ID      | 标题                                                                    | 核心交付物                                                                                                                                                             | 主要验证门禁                                                                               |
| ------------- | ----------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| **`P2-T115`** | 文档批注契约与数据库前向迁移底座（OpenAPI `0.92.0` / 迁移 `0068`）      | `0068_document_annotations.sql`、约束测试、OpenAPI `0.92.0`（12 操作）+ `PROTOCOL.md` + fixtures + `codegen` + Go `501` 路由存根                                       | `validate-contracts`、`codegen:check`、`db:smoke`、`db:constraints`、`lint`/`test`/`build` |
| **`P2-T116`** | Core 文档批注运行时、安全 `@提及` 候选与站内收件箱 API                  | `backend/internal/core/document_annotations.go`、4 角色权限矩阵、归档 `409`、软删联动、实时权限裁剪、审计（零 `outbox`）                                               | `core:integration`（全操作真实抓包）、Go 权限/安全/并发单测                                |
| **`P2-T117`** | `@docfabric/kdoc-editor` 划词与整块批注锚定引擎及高亮视图层             | `annotationAnchor.ts`（UTF-16/跨段/L1-L2-L3 重定位）、`annotationHighlight.ts`（Decoration 重叠高亮）、划词气泡与整块触发、审阅态选区支持                              | `kdoc-editor` lint / vitest（锚点漂移与跨段单测矩阵）/ build                               |
| **`P2-T118`** | Admin-Web 文档批注侧栏、草稿/审阅双态集成、批准提示与 `@提及` UI        | `annotationService.ts`、`DocumentAnnotationSidebar`、`DocumentEditor` / `RevisionReview` 接入、批准非阻断提示、`@提及` 浮层                                            | `admin-web` lint / test / build、组件交互与键盘焦点单测                                    |
| **`P2-T119`** | Admin-Web 顶栏未读角标、站内「批注收件箱」抽屉与深链定位                | `TopBar` 未读数角标、`AnnotationInboxDrawer`、点击跳转目标文档+`locale`+`?annotationThreadId=...` 自动定位高亮                                                         | `admin-web` lint / test / build、深链与撤权防泄露测试                                      |
| **`P2-T120`** | 文档批注全闭环真实栈联合验收、`0067→0068` 升级演练与导出/发布零污染验证 | 空库 `0001..0068` + `0067→0068` 无损升级、真实 Core/Worker/Renderer/Admin/Chromium 验收（单块/跨段/整块/漂移/失锚/4角色/归档/批准提示/收件箱/@提及/导出与站点 0 泄露） | 连续两轮真实栈 E2E + `1440/390` × 明暗双主题 + `axe 0` + 根全量门禁                        |

---

## 5. 风险与缓解清单

| 风险                                            | 影响             | 缓解措施                                                                                                                                                           |
| ----------------------------------------------- | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 长篇文档频繁键入导致 L2 重定位频繁扫描卡顿      | 编辑输入掉帧     | `annotationHighlight` 在纯文本未变更或仅局部块变更时优先走 L1 块级精准校验，仅对受影响块或视口触发重定位，且严格使用 ProseMirror `tr.mapping` 同步更新缓存区间     |
| 重叠划词高亮层数过多导致文字对比度下降          | WCAG AA 失败     | 限制浅色/深色半透明叠加上限（最多 2 层视觉加深），高亮文本仅作底色+细下划线，不改变前景文字色；选中态改用高对比边框标示                                            |
| 导出或发布流水线意外读取/泄露批注               | 违反平台核心红线 | 保持 KDoc 零侵入且不写 `outbox_events`；在 `P2-T120` 中用含活跃/已解决批注的文档真实执行 MD/DOCX/PDF 导出与 Site Publication 构建渲染，断言输出字节 0 匹配批注文本 |
| 撤权成员仍通过收件箱或 `@提及` 看到受限文档标题 | 安全漏洞         | 候选人查询、评论创建与收件箱列表三端均强制调用实时 Document `read` 权限判定，并在 `P2-T116`/`P2-T120` 写入撤权回归用例                                             |

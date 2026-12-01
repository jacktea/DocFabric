# P2-T116 Handoff — Core 文档批注运行时、安全 `@提及` 候选与站内收件箱 API

- 生成时间：2026-12-01
- 基线分支：`codex/document-annotations`（基于已推送 `origin/main@017f33ff` 创建；`P2-T115` 已完成 `0068_document_annotations.sql`、OpenAPI `0.92.0`、`codegen` 与 `ErrNotImplemented` 最小存根）
- 下一待执行任务：**[`P2-T116`](../phase-2/P2-T116.md)**（Core 文档批注运行时、安全 `@提及` 候选与站内收件箱 API），在 [registry.json](../registry.json) 处于 **`Ready`**，等待新会话用户授权启动（注：[`P2-T117`](../phase-2/P2-T117.md) 同依赖 `P2-T115`，当前保持 `Planned`，可按用户后续调度并行或顺序开启）

## 1. 当前进度摘要

| 交付     | 事实                                                                                                                                                                     |
| :------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| OpenAPI  | **`0.92.0` / 257 操作 / 831 contract cases（232 invalid）/ 1893 protocol entries / 51 sequences**                                                                        |
| 迁移     | **`0068_document_annotations.sql`**（68 迁移 / 137 表 / 42 `z_core_change` 触发器；历史 `0001..0067` 逐字节未变；3 张批注表无 `z_core_change` 触发器）                  |
| 生成物   | `backend/internal/coreapi/api.gen.go`、`packages/core-client/src/schema.gen.ts`、`backend/internal/codegenspike/replay.gen.go`、`tools/codegen/manifest.json`            |
| Core 存根 | `backend/internal/core/document_annotations.go` 已挂载 12 个 `StrictServerInterface` 方法并如实返回 `ErrNotImplemented`（`501`）；`server_test.go` 已覆盖全部 12 条路由 |

`P2-T115` 证据：[P2-T115.md](../evidence/P2-T115.md)。

## 2. 关键代码与契约锚点

### 2.1 数据库列预留（`backend/migrations/0068_document_annotations.sql`）

- `public.document_annotation_threads`：
  - 主键 `id`（`newEntityID("at")`），外键 `(document_id, locale) REFERENCES public.document_variants(document_id, locale) ON DELETE CASCADE`；
  - 状态与解决信息：`status`（`open` | `resolved`）、`created_by_user_id`、`resolved_by_user_id`、`resolved_at`（CHECK 一致性：open 时两字段必 NULL，resolved 时 `resolved_at` 必非空）；
  - 锚点：`anchor_kind`（`text_range` | `block`）、`anchor_payload`（JSONB object）、`anchor_context`（JSONB object）；
  - 统计与生命周期：`comment_count`（`>= 0`，建议存活跃评论数含主评与未软删回复）、`last_activity_at`、`deleted_at`；
  - **并发与幂等预留**：已内建 `metadata_version core_token`（用于计算并校验强 `ETag`）与 `idempotency_principal_id` / `idempotency_key` / `idempotency_fingerprint` + 部分唯一索引 `document_annotation_threads_idempotency_idx`（用于 24h `Idempotency-Key` 精确回放与指纹冲突 `409 IDEMPOTENCY_KEY_REUSED`）。
- `public.document_annotation_comments`：
  - 主键 `id`（`newEntityID("ac")`）、`is_root`（部分唯一索引 `document_annotation_comments_one_root_per_thread_idx` 保证每线程至多 1 条主评）、`body`（1..4000 非空白）、`edited_at`、`deleted_at`；
  - 同样已内建 `metadata_version` 与 `idempotency_*` + `document_annotation_comments_idempotency_idx`。
- `public.document_annotation_mentions`：
  - 主键 `(comment_id, mentioned_user_id)`、`read_at`、收件箱索引 `(mentioned_user_id, project_id, read_at, created_at DESC)`。

### 2.2 Core 权限、生命周期与投影隔离锚点

- **权限与 ID 生成**：`backend/internal/core/permissions.go`（`read` / `edit` 动作判定及角色解析）、`backend/internal/core/id.go`（`newEntityID("at")` / `newEntityID("ac")`）。
  - 注意：`viewer`（`read`）可查看、发起线程、回复评论、查询 `@提及` 候选人、操作个人收件箱；仅线程发起人本人（`created_by_user_id == principal`）或具备实时 `edit` 权限者（`editor`/`reviewer`/`administrator`）可 `resolve` / `reopen` / `DELETE thread`；仅评论作者本人或 `administrator` 可 `PATCH` / `DELETE` 回复；`is_root = true` 不可单删（`409 ANNOTATION_ROOT_COMMENT_UNDELETABLE`）。
  - 不可见文档或处于回收站中的文档/语种变体（`documents.deleted_at IS NOT NULL OR document_variants.deleted_at IS NOT NULL`）一律返回 `404 NOT_FOUND` 掩码；归档 Project/Space 下所有写操作返回 `409 ARCHIVED`，但 `listProjectAnnotationInbox` 与 `markProjectAnnotationInboxRead` 保持可用。
- **路由与 HTTP 语义**：`backend/internal/core/projects_http.go` 需要接入这 12 条路由以走 `projectOperation`（确保 `401/403/404` 权限优先、强 `If-Match` `428/400/412` 语义、以及 `Idempotency-Key` 检查遵循仓库既有惯例）。
- **文档复制与删除联动**：
  - `backend/internal/core/document_authoring.go`：`duplicateDocument` 仅复制正文，确认不复制批注。
  - `backend/internal/core/document_deletion.go`：`purgeDocument` / `purgeDocumentVariant` 删除 `document_variants` 时因 `0068` 已声明 `ON DELETE CASCADE` 会自动级联清理，仍需集成测试验证彻底删除后的干净状态。
- **零投影污染**：严禁向 `outbox_events` 写搜索或发布事件；若需要记录审计，注意核查仓库现有审计表结构（`core_change_audit` 绑定 `outbox_events`，若需写入仅元数据审计，切勿触发 Worker 搜索/发布投影消费）。

### 2.3 `scripts/core-integration.mjs` 的 `runtimePendingOperations` 闭集豁免（`P2-T116` 必须删除）

`P2-T115` 在 `scripts/core-integration.mjs` 中为这 12 个操作配置了 `runtimePendingOperations` 闭集豁免；**`P2-T116` 实现全部 12 个操作并补齐真实 HTTP 正反例抓包后，必须删除该 `runtimePendingOperations` 列表**，使 `pnpm core:integration` 回归 257/257 操作 100% 真实抓包覆盖。

## 3. 非目标边界（`P2-T116`）

- 不修改 `packages/kdoc-schema/schema.json`、`packages/publication-schema/*`、`packages/kdoc-editor` 与 `apps/admin-web`；
- 不修改 `api/openapi.yaml` 契约（`0.92.0` 已冻结）；不新增数据库迁移（`0068` 已预留 `metadata_version` 与幂等列）；
- 不接入外部邮件或 Webhook 通知；
- 未经用户明确指令不 `git push`、不合并 `main`、不自动开始 `P2-T117`/`P2-T118`。

## 4. 可直接复制使用的下一会话启动提示词

```text
请严格遵守 AGENTS.md 与 docs/README.md 的分层阅读协议，按 L0→L2 顺序加载：
1. docs/issues/registry.json（确认 P2-T116 为 Ready，依赖 P2-T115 已 Done）
2. docs/issues/phase-2/P2-T116.md 与 docs/issues/handoffs/P2-T116-next-session.md
3. docs/adr/ADR-062-document-inline-annotations-and-comments.md（D2、D3、D4）、docs/design/document-annotations-spec.md（§3、§5）
4. api/openapi.yaml（0.92.0 Annotations 12 操作与 Schema）、backend/migrations/0068_document_annotations.sql、docs/issues/evidence/P2-T115.md
5. backend/internal/core/permissions.go、backend/internal/core/projects_http.go、backend/internal/core/document_deletion.go、backend/internal/core/document_authoring.go、scripts/core-integration.mjs

请在分支 codex/document-annotations 上正式认领并执行 P2-T116（Core 文档批注运行时、安全 @提及 候选与站内收件箱 API）：
1. 开始前将 docs/issues/registry.json 与 docs/issues/phase-2/P2-T116.md 状态更新为 In Progress，登记 Owner 与基线；
2. 替换 backend/internal/core/document_annotations.go 中的 501 存根并接入 backend/internal/core/projects_http.go，完整实现 OpenAPI 0.92.0 的 12 个操作：
   - 使用 newEntityID("at") / newEntityID("ac")、0068 预留的 metadata_version 强 ETag 轮换与 24h Idempotency-Key 回放；
   - 严格落实 4 角色权限矩阵（read 可查/建/回/查候选人，creator 或实时 edit+ 可 resolve/reopen/DELETE thread，author 或 administrator 可 PATCH/DELETE 非主评回复，主评单删返回 409 ANNOTATION_ROOT_COMMENT_UNDELETABLE）；
   - 不可见与回收站文档/变体统一 404 掩码；Project/Space 归档时写操作返回 409 ARCHIVED，inbox 与 mark-read 保持可用；
   - listDocumentAnnotationMentionCandidates 与提及校验严格执行「活跃组织成员 ∩ 实时 read 权限」，越权返回 422 ANNOTATION_MENTION_FORBIDDEN；
   - listProjectAnnotationInbox 实时过滤 read 权限并排除软删文档，返回精确 unreadMentionCount；
   - 严禁向搜索/发布 outbox 派发事件；验证 duplicateDocument 不复制批注、purgeDocument/purgeDocumentVariant 级联清理正常；
3. 在 backend/internal/server/ 新增完整真实 PostgreSQL 集成测试，并更新 scripts/core-integration.mjs 覆盖全部 12 个操作真实 HTTP 抓包、同时删除 P2-T115 留下的 runtimePendingOperations 豁免；
4. 运行 Go 工具链（注意本地使用 go1.25.5 + GOTOOLCHAIN=local）跑通 pnpm core:integration、pnpm validate-contracts、pnpm codegen:check、pnpm lint、pnpm test、pnpm build 全部 exit 0；
5. 按 Review → 自审 → Done 收口，留存 docs/issues/evidence/P2-T116.md 与下一项交接文件（docs/issues/handoffs/P2-T117-next-session.md / P2-T118-next-session.md），同步更新 P2-T116 Execution Record 与 registry.json。
```

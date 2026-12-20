# P2-T160 下一会话交接提示词（批量操作编排、审阅指派与未解决批注批准门槛后端）

## 进度摘要

- `P2-T158` 已 **Done / `self_review_passed`（自审）**：OpenAPI `0.106.0`、Go/TS codegen、前向迁移 `0018_editorial_productivity.sql`、manifest、fixtures/协议文档与数据库断言全部完成并本地验证通过（`validate-contracts`、`codegen:check`、`db-migrate.test.mjs`、`db:smoke`、`db:constraints`、`lint` 均 exit `0`）；未 push、未合并、未打 tag。
- `P2-T159` 已 **Done / `self_review_passed`（自审）**：9 个模板 API、4 套 `builtin_*` 模板、`.dfpkg` `templateMeta`/多语种/D6 导入导出、引用追踪、审计事件与 Worker noop ack 已完成并通过 Go 单测、`validate-contracts` 与模板真实栈集成测试；严格零豁免 `pnpm core:integration` 当前仅缺本任务的 5 个操作 live 覆盖（[P2-T159 证据](../evidence/P2-T159.md)）。
- `P2-T160` 当前为 **`Planned`**，依赖 `P2-T158` 已完成；本任务尚未开工。

## 代码与契约锚点

- 分支：`codex/v1.2c-editorial-productivity`（基于 `main@35d05c03`，保留工作区已有改动）。
- 契约：`api/openapi.yaml`（`0.106.0`，313 操作）已冻结：
  - `POST /projects/{projectId}/documents/bulk`（`bulkOperateDocuments`）：`BulkDocumentOperation`（`action` 仅 `assign_owner`/`set_governance_dates`/`set_audience`/`move_to_node`/`submit_review`/`move_to_trash`，**无 `approve`/`publish`**；`documentIds` 1..50 去重；`clearFields` 枚举 `owner_user_id`/`review_date`/`expiration_date`）；`BulkDocumentAction`、`BulkClearField`、`BulkDocumentOperationResult`/`Item`（item `ok`/`status` 为 200..599 整数、`code`/`detail` 可选）；可选 `Idempotency-Key`，`submit_review` 时必须。
  - `GET/PUT /projects/{projectId}/editorial-settings`：`ProjectEditorialSettings`（默认 `unresolvedAnnotationPolicy: "warn"`，`rejectionTemplates` ≤20，`RejectionTemplate` `id`/`title` ≤60/`body` ≤1000）、`ReplaceProjectEditorialSettings`、`UnresolvedAnnotationPolicy`（`off|warn|block`，默认 `warn`）。
  - `GET /documents/{documentId}/editorial/reviewer-candidates`：`EditorialReviewerCandidateList`（`items` + `nextCursor`，query `q`/`limit`/`cursor`）。
  - `PUT /documents/{documentId}/editorial/reviewer?locale=...`：`AssignEditorialReviewer`（必填可空 `reviewerUserId`），强 `If-Match` + `Idempotency-Key`，返回 `Editorial` + `ETag`，409 problem oneOf 含 Archived/Editorial/KeyReused/KeyPending。
  - 既有增量：`EditorialAction.reviewerUserId`（仅 submit）、`EditorialDecision.action` 增 `assign_reviewer` 且可带 `reviewerUserId`、`Editorial` 新增 `assignedReviewerUserId`/`assignedReviewerDisplayName`/`assignedAt`/`unresolvedAnnotationCount`/`unresolvedAnnotationPolicy`（写并发 If-Match ETag 必须剥离批注数量、策略与实时显示名）；`VariantSummary` 增加对应变体级字段；`Document` 仅可加 `totalUnresolvedAnnotationCount`，根级无单数审阅人字段；`ProjectCounts` 增加 `assignedToMeDocuments`/`ownedByMeDocuments`；`listProjectDocuments` 增加 `assignedReviewerUserId`（`me`/`unassigned`/userId；`unassigned` 严格 `in_review` 未删除且 pointer null）与 `hasOpenAnnotations`，与 `locale` 联合匹配同一活跃变体并进入 `keysetFilterDigest`。
  - 新增 Problem：`UnresolvedAnnotationsBlockApprovalProblem`（`409 UNRESOLVED_ANNOTATIONS_BLOCK_APPROVAL` + `unresolvedCount`）。
  - 生成代码已再生：`backend/internal/coreapi/api.gen.go`、`packages/core-client/src/schema.gen.ts`、`backend/internal/codegenspike/replay.gen.go`、`tools/codegen/manifest.json`；OpenAPI 变更后必须 `pnpm codegen` 并过 `pnpm codegen:check`。
- P2-T159 已替换 9 个模板方法（实现位于 `backend/internal/core/document_templates.go`）；当前 `backend/internal/core/editorial_productivity_stubs.go` 仅剩 P2-T160 的 5 个 501 方法（`BulkOperateDocuments`、`GetProjectEditorialSettings`、`UpdateProjectEditorialSettings`、`ListEditorialReviewerCandidates`、`AssignEditorialReviewer`），实现时替换并清理存根文件。模板操作的事件/Worker 分类已同步（`document_template`、`document-template-create/update/delete`，分类为两投影 `irrelevant`）；本任务实现 `project_editorial_settings`、批量与审阅指派写入时须补齐对应 Core Events target kind/operation 枚举、fixtures、搜索投影 manifest/分类、Worker noop ack 测试，并让 `pnpm core:integration` 补齐全部 313 操作 live 抓包。
- 迁移：`backend/migrations/0018_editorial_productivity.sql` 已创建/扩展：
  - `document_templates`（复合外键、不可变身份触发器、同 scope `lower(name)` 唯一、资产/画板引用追踪触发器、`z_core_change`）；
  - `project_editorial_settings`（`unresolved_annotation_policy DEFAULT 'warn'` CHECK `off|warn|block`，`rejection_templates` array ≤20 CHECK，`z_core_change`）；
  - `document_variants` 新列 `assigned_reviewer_user_id`（FK `ON DELETE SET NULL`）与 `assigned_at`，成对 CHECK、`in_review` 未删除状态 CHECK、活跃审阅人部分索引、置空 pointer 自动清零 `assigned_at` 的 `BEFORE UPDATE` 触发器、`rotate_document_editorial_context()` 纳入审阅人轮换；
  - `document_editorial_decisions.reviewer_user_id`（`REFERENCES users(id)`，**无 `ON DELETE SET NULL`**），action CHECK 允许 `assign_reviewer`；
  - `revision_action_requests_operation_check` 允许 `'assign-reviewer'` 与 `'bulk-submit-review'`。
- 既有锚点：`backend/internal/core/revisions.go`（applyEditorialAction/Editorial/ETag/决策）、`documents.go`（列表/keyset filter）、`counts.go`、`document_governance.go`（`projectMemberExists` 改 `core_project_role`）、`http_routes.go`（`allowedQueryByOp`、路由注册）、`projects_http.go`/`projects.go`（`runProjectOperation` 单事务包装与逐篇短事务差异）、`domain_documents.go`、`document_annotations.go`（批注计数/带去重）、`docs/issues/phase-2/P2-T160.md`、`docs/design/editorial-productivity-spec.md` §2.2/§2.3/§3.2/§3.3、`ADR-079` D2/D3 与 Addendum。
- 证据基线：`docs/issues/evidence/P2-T158.md`；fixtures `api/fixtures/cases.json`（1012）、`api/fixtures/protocol.json`（2299/55）。`P2-T159` 已收口，模板方法不再位于存根文件；本任务只需实现并替换剩余 5 个存根方法。

## 非目标边界

- 不实现文档模板库（归 `P2-T159`）或前端 UI（归 `P2-T161`/`P2-T162`）。
- 不允许批量批准或批量发布；不新增第 5 类角色；不扩展 ADR-071 8 类 Webhook 枚举。
- 不修改历史迁移 `0001..0017`；未经授权不 push、合并 `main`、打 tag 或发布。
- 批量操作为逐篇独立短事务部分成功透明反馈，禁止大事务全回滚；`move_to_trash` 严禁静默强制解绑活跃站点；`set_audience`/`submit_review` 不触碰 Active Publication。

## 必须同步处理的契约/运维事项

1. 迁移已为 `document_templates` 与 `project_editorial_settings` 挂接 `z_core_change`；P2-T158 未改 `api/events/change.schema.json` 封闭 target kind/operation 枚举。实现审计 GUC/操作名时同步更新 Core Events Schema/fixtures（含 `project_editorial_settings` kind、评审指派/编辑设置/批量操作名）并核验 Worker 消费者安全 noop ack。
2. `submit_review` 批量子幂等键使用定长 `sha256(requestKey + "\x00" + documentId)` 写入 `revision_action_requests(operation='bulk-submit-review')`；`assignEditorialReviewer` 写入 `operation='assign-reviewer'`；按「鉴权+归档 → 先查子幂等键 → 状态机 → 同事务建 Revision 并提审」执行。
3. 审阅期间新增/解决批注或修改策略不得使 `Editorial` 写并发 `If-Match` 失效（ETag 剥离 `unresolvedAnnotationCount`/`unresolvedAnnotationPolicy`/实时显示名）；`approve` 在 `block` 策略且有未解决批注时返回 `409 UNRESOLVED_ANNOTATIONS_BLOCK_APPROVAL` + `unresolvedCount`。
4. `Document` 根级不添加单数审阅人字段；`VariantSummary` 承载变体级审阅人与批注数，按页批量查询避免 N+1。`listProjectDocuments` 新过滤参数需进入 Keyset filter digest，`me` 绑定解析后的 `s.principal`，`unassigned` 严格限定 `in_review` 未删除变体。

## 可直接复制的下一会话启动提示词

```text
请认领并执行 DocFabric 本地 Issue P2-T160（P2-E34 / v1.2-C 批量操作编排、审阅指派与未解决批注批准门槛后端）。

开始前按 docs/README.md 分层加载：
- AGENTS.md
- docs/issues/registry.json（确认 P2-T160 为 Planned，依赖 P2-T158 已 Done，等用户调度后再认领）
- docs/issues/phase-2/P2-T160.md
- docs/issues/evidence/P2-T158.md
- docs/issues/evidence/P2-T159.md
- docs/issues/handoffs/P2-T160-next-session.md
- docs/adr/ADR-079-editorial-productivity-templates-bulk-review-command.md（D2/D3 与 2026-12-20 Addendum）
- docs/design/editorial-productivity-spec.md（§2.2、§2.3、§3.2、§3.3）

目标与边界：
- 当前分支 codex/v1.2c-editorial-productivity（基于 main@35d05c03）；保留工作区已有修改，不 reset 他人工作。
- 基于已冻结的 OpenAPI 0.106.0 与迁移 0018 实现 bulkOperateDocuments（≤50 篇、6 类动作、禁止 approve/publish、逐篇独立短事务、子幂等键、团队派生成员、站点引用保护）、项目编校策略 GET/PUT、审阅人候选与指派、applyEditorialAction reviewerUserId/block 门槛、Editorial ETag 剥离衍生字段、VariantSummary/Document/ProjectCounts 增量与 listProjectDocuments 联合过滤；替换 backend/internal/core/editorial_productivity_stubs.go 中对应的 5 个 501 存根并接入 http_routes.go/query 校验。
- 模板库已由 P2-T159 完成，不再改动模板实现；不得实现前端，不修改历史迁移 0001..0017，不 push/合并/tag。
- 同步补齐 Core Events/Worker noop ack 等交接提示中列出的后续事项；运行 Go/集成命令前设置 PATH="$HOME/.go/go1.25.5/bin:$PATH" GOTOOLCHAIN=local。
- 完成后按 P2-T160 验收跑对应 Go 测试与 pnpm core:integration（补齐全部 313 操作 live 抓包，使严格零豁免通过），记录 Execution Record、证据文件与自审状态，并更新 registry/STATUS/交接，不 push、不合并 main、不打 tag。
```

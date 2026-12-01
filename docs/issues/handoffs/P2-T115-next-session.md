# P2-T115 下一会话交接 — `P2-E26` 文档划词批注与异步评论体系首项启动

- 生成时间：2026-12-01
- 规划基线：`codex/ui-polish@8a171f83`（现有契约事实：OpenAPI `0.91.0`、数据库迁移 `0001..0067` 共 67 迁移 / 134 表 / 42 `z_core_change` 触发器）
- 批次状态：`P2-E26`（`P2-T115`～`P2-T120`）已完成立项规划落盘；**`P2-T115` 为 `Ready`（待用户授权开工）**，`P2-T116`～`P2-T120` 为 `Planned`

## 1. 当前进度与已冻结四项产品边界

用户已明确锁定以下 4 项产品边界，后续各任务严禁偏离或自行新增第 5 类角色：

1. **权限模型（复用既有 4 角色）**：所有具备当前 Document 实时 `read` 权限的角色（含 `viewer`）均可查看、发起新批注线程与回复；仅**线程发起人本人**或具备实时 `edit` 权限的角色（`editor`/`reviewer`/`administrator`）可解决/重开/删除整个线程；编辑/软删单条回复限作者本人或 `administrator`（首条主评不可单删，返回 `409`）；Project/Space 归档时批注写入返回 `409 ARCHIVE_READ_ONLY`。
2. **范围与审阅联动**：仅覆盖 Document（草稿编辑态 + 审阅态，按 `documentId + locale` 隔离）；存在未解决批注时「批准修订」仅给出**非阻断提示**；导出（MD/DOCX/PDF）、Site Publication、搜索投影、AI 翻译与 RAG **零污染**。
3. **锚点形态（一步到位划词 + 整块）**：纯外置双因子锚点（`text_range` 单块/跨段划词 + `block` 非文本整块），**零修改 `KDoc Schema V1`**、**零改写 `WorkingCopy`**、**零触发 `If-Match` `412`**；前端纯 View 层 `Decoration` + L1/L2/L3 三级重定位与 `detached`（「原文已变更」）降级。
4. **异步触达**：文档内右侧批注侧栏 + 顶栏未解决计数 + 轻量 `@提及`（严格实时 `read` 权限裁剪）+ 站内「批注收件箱」抽屉（含深链跳转，零邮件/Webhook）。

## 2. 关键代码与契约锚点

- **现有契约与迁移起点**：`api/openapi.yaml`（当前 `0.91.0` → `P2-T115` 增量至 `0.92.0`）、`backend/migrations/manifest.json`（当前 `0067` → `P2-T115` 新增 `0068_document_annotations.sql`）。
- **权限与 ID 生成**：`backend/internal/core/permissions.go`（`read` / `edit` 动作矩阵）、`backend/internal/core/id.go`（`newEntityID("at")` / `newEntityID("ac")`）。
- **编辑器视图与上下文气泡**：`packages/kdoc-editor/src/core/blockHighlight.ts`（纯 View 层 Decoration 参考）、`packages/kdoc-editor/src/core/bubbleContext.ts`。
- **审阅与工作区入口**：`apps/admin-web/src/components/editor/DocumentEditor.tsx`、`RevisionReview.tsx`、`apps/admin-web/src/components/layout/TopBar.tsx`、`apps/admin-web/src/components/shell/DocumentDeepLinkResolver.tsx`。

## 3. 非目标边界（`P2-T115`）

- 不修改 `packages/kdoc-schema/schema.json` 或 `packages/publication-schema/schema.json`；
- 不实现 Core 完整业务运行时（归 `P2-T116`）；
- 不修改 `packages/kdoc-editor` 或 `apps/admin-web`（归 `P2-T117`～`P2-T119`）；
- 正式执行 `P2-T115` 时建议基于用户指定/合入的干净基线新建特性分支 `codex/document-annotations`（先确认当前分支未提交工作区安排）。

## 4. 可直接复制使用的下一会话启动提示词

```text
请严格遵守 AGENTS.md 与 docs/README.md 的分层阅读协议，按 L0→L2 顺序加载：
1. docs/issues/registry.json（确认 P2-T115 为 Ready，P2-T116～P2-T120 为 Planned）
2. docs/issues/phase-2/P2-T115.md 与 docs/issues/phase-2/README.md#p2-e26
3. docs/adr/ADR-062-document-inline-annotations-and-comments.md、docs/design/document-annotations-spec.md、docs/plans/document-annotations-plan.md
4. 参考迁移与契约先例：backend/migrations/0066_document_transfer_jobs.sql、backend/migrations/0067_mermaid_render_cache.sql、api/openapi.yaml（0.91.0）

请开始执行 P2-T115（文档批注契约与数据库前向迁移底座：OpenAPI 0.92.0 / 迁移 0068）：
1. 如当前不在特性分支 `codex/document-annotations` 且用户允许，请先向用户确认分支起点，或按用户指令在指定分支上开展；
2. 保持历史迁移 `0001..0067` 逐字节不变，新增 `backend/migrations/0068_document_annotations.sql`（`document_annotation_threads`、`document_annotation_comments`、`document_annotation_mentions` 三表及索引/约束），注册 `manifest.json` 并补充 `backend/migrations/constraints/` 用例与 `README.md`；
3. 将 `api/openapi.yaml` 由 `0.91.0` 向后兼容升级至 `0.92.0`（12 个 `Annotations` 操作、封闭 `text_range`/`block` 锚点联合体、Problem 错误码），更新 `api/PROTOCOL.md`、`api/README.md` 与 `api/fixtures/{cases,protocol}.json`，运行 `pnpm codegen`；
4. 在 `backend/internal/core/` 挂载 12 个 `ErrNotImplemented` 最小存根并在 `backend/internal/server/server_test.go` 补充路由测试（不实现业务运行时，不修改 `kdoc-schema`/`kdoc-editor`/`admin-web`）；
5. 运行 `pnpm validate-contracts`、`pnpm codegen:check`、`pnpm db:smoke`、`pnpm db:constraints`、`pnpm lint`、`pnpm test`、`pnpm build` 全部 exit 0，留存 `docs/issues/evidence/P2-T115.md` 与 `docs/issues/handoffs/P2-T116-next-session.md`，自审收口 `P2-T115`。
```

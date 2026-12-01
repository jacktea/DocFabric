# P2-T119 Handoff — Admin-Web 顶栏未读角标、站内「批注收件箱」抽屉与深链定位

- 生成时间：2026-12-01
- 基线分支：`codex/document-annotations`（已完成 `P2-T115` 契约/迁移、`P2-T116` Core 12 操作运行时、`P2-T117` `@docfabric/kdoc-editor` 锚定引擎与高亮视图层、`P2-T118` Admin-Web 文档批注侧栏与编辑/审阅双态集成）
- 下一待执行任务：**[`P2-T119`](../phase-2/P2-T119.md)**（Admin-Web 顶栏未读角标、站内「批注收件箱」抽屉与深链定位），在 [registry.json](../registry.json) 处于 **`Ready`**，等待新会话用户明确授权后启动。

## 1. 当前进度摘要

| 交付 | 事实 |
| :--- | :--- |
| 契约与迁移（`P2-T115`） | OpenAPI **`0.92.0` / 257 操作 / 831 contract cases / 1893 protocol entries / 51 sequences**；迁移 **`0068_document_annotations.sql`**（68 迁移 / 137 表 / 42 `z_core_change`） |
| Core 运行时（`P2-T116`） | `backend/internal/core/document_annotations.go` 已实现全部 12 个操作并接入 `projects_http.go`；`pnpm core:integration` 全覆盖 `257/257` 操作 |
| 编辑器引擎（`P2-T117`） | `@docfabric/kdoc-editor` 已交付 `annotationAnchor.ts`、`annotationHighlight.ts`、双模式 WCAG AA 高亮、只读/编辑态触发与 `KdocEditor` 受控属性（`185/185` 单测全绿） |
| 侧栏与双态（`P2-T118`） | `apps/admin-web/src/services/annotationService.ts`（含 `HttpAnnotationService` 与 `FixtureAnnotationService`，已实现 `listProjectInbox` 与 `markProjectInboxRead`）、`apps/admin-web/src/components/annotations/`（`DocumentAnnotationSidebar`、`AnnotationMentionTextarea`、`AnnotationBodyText`、`AnnotationOverlapPicker`）及 `DocumentEditor` / `ContentEditorActionBar` / `RevisionReview` / `ContentReviewWorkbench` 全集成（`admin-web` `695/695` 单测全绿） |
| 证据链 | [P2-T115 证据](../evidence/P2-T115.md) · [P2-T116 证据](../evidence/P2-T116.md) · [P2-T117 证据](../evidence/P2-T117.md) · [P2-T118 证据](../evidence/P2-T118.md) |

## 2. 关键代码与契约锚点

1. **已就绪的收件箱服务接口（可直接复用）**：
   - `apps/admin-web/src/services/annotationService.ts` 已完整实现并测试：
     - `annotationService.listProjectInbox(projectId, { scope, status, unreadOnly, cursor, limit, signal })`（对接 `GET /projects/{projectId}/annotations/inbox`，返回 `{ items, nextCursor, unreadMentionCount }`）；
     - `annotationService.markProjectInboxRead(projectId, { threadIds?, markAll? })`（对接 `POST /projects/{projectId}/annotations/inbox/mark-read`，返回 `{ markedCount, unreadMentionCount }`）；
     - `FixtureAnnotationService` 已内置 `listProjectInbox` 与 `markProjectInboxRead`（并支持归档项目清理个人已读态）。
2. **顶栏与深链集成落点**：
   - 顶栏组件：`apps/admin-web/src/components/layout/TopBar.tsx`、`apps/admin-web/src/components/shell/ProjectAppShell.tsx`（可参考 `TransferJobsDrawer.tsx` 与 `ProjectKnowledgeDrawer.tsx` 的角标/轮询/Sheet 抽屉与焦点还原模式）；
   - 深链解析与文档编辑：`apps/admin-web/src/components/shell/DocumentDeepLinkResolver.tsx`、`apps/admin-web/src/utils/projectRoutes.ts`、`apps/admin-web/src/components/spaces/SpaceWorkspaceView.tsx` 与 `apps/admin-web/src/components/editor/DocumentEditor.tsx`；
   - 在 `DocumentEditor.tsx` 中，目前已通过 `annotationSidebarOpen`、`annotationFilter`、`activeAnnotationThreadId`、`focusedResolvedAnnotationThreadId` 与 `focusAnnotationThread(threadId, status)` 管理高亮与侧栏展开，可在 `P2-T119` 直接消费 `?annotationThreadId=<threadId>` 参数自动展开侧栏并滚动定位（`resolved` 自动切换至对应筛选 Tab）。
3. **UI 边界守卫提醒**：
   - 新增 `.tsx` 文件务必登记至 `docs/design/admin-ui-migration-inventory.json`，并同步更新 `apps/admin-web/src/tests/p2-t066-cleanup-boundaries.test.ts` 的 TSX 文件数断言，确保 `check-ui-boundaries.mjs` 通过。

## 3. 非目标边界（`P2-T119`）

- 不接入外部邮件、Slack/飞书 Webhook 或浏览器 Push 通知；
- 不做跨 Project 全局收件箱（收件箱限定在当前 Project 作用域内）；
- 不修改 `backend/`、`api/openapi.yaml`、数据库迁移、`packages/kdoc-schema/`、`packages/kdoc-editor/` 或 `apps/site-renderer/`；
- 未经用户明确指令不 `git push`、不合并 `main`、不自动开始 `P2-T120`。

## 4. 可直接复制使用的下一会话启动提示词

```text
请严格遵守 AGENTS.md 与 docs/README.md 的分层阅读协议，按 L0→L2 顺序加载：
1. docs/issues/registry.json（确认 P2-T119 为 Ready，依赖 P2-T116 与 P2-T118 均已 Done）
2. docs/issues/phase-2/P2-T119.md 与 docs/issues/handoffs/P2-T119-next-session.md
3. docs/adr/ADR-062-document-inline-annotations-and-comments.md（D4）、docs/design/document-annotations-spec.md（§5.2、§6）
4. apps/admin-web/src/services/annotationService.ts、apps/admin-web/src/components/layout/TopBar.tsx、apps/admin-web/src/components/shell/ProjectAppShell.tsx、apps/admin-web/src/components/shell/DocumentDeepLinkResolver.tsx、apps/admin-web/src/components/editor/DocumentEditor.tsx

请在分支 codex/document-annotations 上正式认领并执行 P2-T119（Admin-Web 顶栏未读角标、站内「批注收件箱」抽屉与深链定位）：
1. 开始前将 docs/issues/registry.json 与 docs/issues/phase-2/P2-T119.md 状态更新为 In Progress，登记 Owner 与基线；
2. 在项目工作区顶栏（TopBar / ProjectAppShell）新增「批注收件箱」图标按钮与实时 unreadMentionCount 角标（>99 显示 99+），支持路由切换、窗口焦点回归与 45s 轻量轮询刷新；
3. 新增 apps/admin-web/src/components/annotations/AnnotationInboxDrawer.tsx（@提到我 / 我参与的 / 项目未解决 分栏、未解决/已解决/全部与仅看未读过滤、单条/全部标为已读、游标分页加载更多、加载/空/错重试态、Escape 关闭焦点恢复），并同步登记 admin-ui-migration-inventory.json 与 p2-t066-cleanup-boundaries.test.ts；
4. 打通跨文档/语种深链跳转：点击收件箱条目静默标为已读并导航至目标 Space/Document（携带 locale 与 ?annotationThreadId=<threadId>），DocumentEditor 识别后自动切换语种/打开批注侧栏/切换匹配状态 Tab/高亮并滚动定位至目标锚点（detached 则聚焦侧栏卡片）；
5. 补全 @docfabric/admin-web 单元测试与交互契约测试，运行 pnpm --filter @docfabric/admin-web lint && pnpm --filter @docfabric/admin-web test && pnpm --filter @docfabric/admin-web build 与根级 pnpm lint && pnpm test && pnpm build（注意本地 Go 1.25.5 + GOTOOLCHAIN=local）全部 exit 0；
6. 按 Review -> 自审 -> Done 收口，留存 docs/issues/evidence/P2-T119.md 与下一项交接文件 docs/issues/handoffs/P2-T120-next-session.md，同步更新 P2-T119 Execution Record、registry.json（并将 P2-T120 置为 Ready）、phase-2/README.md 与 STATUS.md 快照，按任务范围精准 git commit（不 push、不合并）。
```

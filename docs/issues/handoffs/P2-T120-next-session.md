# P2-T120 Handoff — 文档批注全闭环真实栈联合验收、`0067→0068` 升级演练与导出/发布零污染验证

- 生成时间：2026-12-01
- 基线分支：`codex/document-annotations`（已完成 `P2-T115` 契约/迁移、`P2-T116` Core 12 操作运行时、`P2-T117` `@docfabric/kdoc-editor` 锚定引擎与高亮视图层、`P2-T118` Admin-Web 文档批注侧栏与编辑/审阅双态集成、`P2-T119` 顶栏未读角标、「批注收件箱」抽屉与跨文档/语种深链定位）
- 下一待执行任务：**[`P2-T120`](../phase-2/P2-T120.md)**（文档批注全闭环真实栈联合验收、`0067→0068` 升级演练与导出/发布零污染验证），在 [registry.json](../registry.json) 处于 **`Ready`**，等待新会话用户明确授权后启动。

## 1. 当前进度摘要

| 交付 | 事实 |
| :--- | :--- |
| 契约与迁移（`P2-T115`） | OpenAPI **`0.92.0` / 257 操作 / 831 contract cases / 1893 protocol entries / 51 sequences**；迁移 **`0068_document_annotations.sql`**（68 迁移 / 137 表 / 42 `z_core_change`） |
| Core 运行时（`P2-T116`） | `backend/internal/core/document_annotations.go` 已实现全部 12 个操作并接入 `projects_http.go`；`pnpm core:integration` 全覆盖 `257/257` 操作 |
| 编辑器引擎（`P2-T117`） | `@docfabric/kdoc-editor` 已交付 `annotationAnchor.ts`、`annotationHighlight.ts`、双模式 WCAG AA 高亮、只读/编辑态触发与 `KdocEditor` 受控属性（`185/185` 单测全绿） |
| 侧栏与双态（`P2-T118`） | `apps/admin-web/src/services/annotationService.ts`、`apps/admin-web/src/components/annotations/`（`DocumentAnnotationSidebar`、`AnnotationMentionTextarea`、`AnnotationBodyText`、`AnnotationOverlapPicker`）及 `DocumentEditor` / `ContentEditorActionBar` / `RevisionReview` / `ContentReviewWorkbench` 全集成 |
| 收件箱与深链（`P2-T119`） | `ProjectAppShell` 顶栏「批注收件箱」按钮与 `unreadMentionCount` 角标（`>99` 显示 `99+`，路由/焦点/可见性/45s 轮询与事件刷新）、`AnnotationInboxDrawer.tsx`（三分栏/状态/仅看未读/游标分页/单条与全部标为已读/`Escape` 焦点还原）及 `DocumentDeepLinkResolver`/`DocumentEditor`/`DocumentAnnotationSidebar` 跨文档/语种 `?annotationThreadId=` 深链定位（`admin-web` `699/699` 单测、根级 `lint`/`test`/`build` 全绿） |
| 证据链 | [P2-T115 证据](../evidence/P2-T115.md) · [P2-T116 证据](../evidence/P2-T116.md) · [P2-T117 证据](../evidence/P2-T117.md) · [P2-T118 证据](../evidence/P2-T118.md) · [P2-T119 证据](../evidence/P2-T119.md) |

## 2. 关键代码与验收锚点

1. **真实隔离全栈验收脚本参考**：
   - 可参考近期收口联合验收脚本格式：`docs/issues/evidence/P2-T113-acceptance.mjs`、`docs/issues/evidence/P9-T010-acceptance.mjs`（如存在）与 `docs/issues/evidence/P2-T090-acceptance.mjs`；
   - 产出目标：`docs/issues/evidence/P2-T120-acceptance.mjs`、机读报告 `docs/issues/evidence/P2-T120-report.json`、验收证据 `docs/issues/evidence/P2-T120.md` 与批次收口交接 `docs/issues/handoffs/P2-E26-closeout-next-session.md`。
2. **数据库迁移与升级演练锚点**：
   - 空库 `0001..0068`（68 迁移 / 137 表 / 42 触发器）与存量 `0067→0068` 无损升级（`backend/migrations/0068_document_annotations.sql`）；
   - Core 测试与集成锚点：`backend/internal/core/document_annotations.go`、`backend/internal/server/zzzzzzzzzzzzzzzzzzz_document_annotations_integration_test.go`。
3. **浏览器与选择器锚点（`apps/admin-web`）**：
   - 顶栏收件箱入口：`[data-testid="topbar-annotation-inbox-btn"]`、`[data-testid="topbar-annotation-inbox-badge"]`；
   - 收件箱抽屉：`[data-testid="annotation-inbox-drawer"]`、`[data-testid="annotation-inbox-scope-mentioned|participating|all_open"]`、`[data-testid="annotation-inbox-status-all|open|resolved"]`、`[data-testid="annotation-inbox-unread-only"]`、`[data-testid="annotation-inbox-mark-all-read"]`、`[data-testid="annotation-inbox-open-<threadId>"]`、`[data-testid="annotation-inbox-mark-read-<threadId>"]`、`[data-testid="annotation-inbox-load-more"]`；
   - 编辑器与批注侧栏：`[data-testid="editor-annotations-toggle"]`、`[data-testid="document-annotation-sidebar"]`、`[data-testid="annotation-thread-<threadId>"]`、`[data-testid="annotation-detached-badge"]`、`[data-testid="review-open-annotations-banner"]`、`[data-testid="review-approve-confirm-dialog"]`。
4. **本地环境注意事项**：
   - 本地 Go 1.25.5 需设置 `PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH"` 与 `GOTOOLCHAIN=local`；
   - 若真实全栈中 `admin-web` 运行在 `docfabric-server`（或同源代理）下，确保先执行 `pnpm --filter @docfabric/admin-web build`（及如需嵌入则关注 `console:embed` 流程）。

## 3. 非目标边界（`P2-T120`）

- 不在验收任务中引入新的产品功能或扩张范围（如实时协同 Yjs、FAQ/Snippet 批注或外部邮件/Webhook 通知）；
- 仅当联合验收暴露真实阻塞级缺陷时按最小范围修复并补充回归用例；
- 收口时同步更新 `registry.json`、`STATUS.md` 快照、`docs/issues/phase-2/README.md`、`docs/design/document-annotations-spec.md` 与 `docs/plans/document-annotations-plan.md` 状态行；
- 未经用户明确指令不 `git push`、不合并 `main`。

## 4. 可直接复制使用的下一会话启动提示词

```text
请严格遵守 AGENTS.md 与 docs/README.md 的分层阅读协议，按 L0→L2 顺序加载：
1. docs/issues/registry.json（确认 P2-T120 为 Ready，依赖 P2-T119 已 Done）
2. docs/issues/phase-2/P2-T120.md 与 docs/issues/handoffs/P2-T120-next-session.md
3. docs/adr/ADR-062-document-inline-annotations-and-comments.md、docs/design/document-annotations-spec.md、docs/plans/document-annotations-plan.md
4. 参考已有真实栈验收脚本（如 docs/issues/evidence/P2-T113-acceptance.mjs / P2-T090-acceptance.mjs）与 docs/issues/evidence/P2-T119.md

请在分支 codex/document-annotations 上正式认领并执行 P2-T120（文档批注全闭环真实栈联合验收、0067→0068 升级演练与导出/发布零污染验证）：
1. 开始前将 docs/issues/registry.json 与 docs/issues/phase-2/P2-T120.md 状态更新为 In Progress，登记 Owner 与基线；
2. 搭建隔离真实全栈环境（隔离 PostgreSQL + RustFS + Meilisearch + 真实 Go Core + docfabric-worker + site-renderer + 生产构建 admin-web + Playwright Chromium + @axe-core/playwright），编写并连续运行两轮 docs/issues/evidence/P2-T120-acceptance.mjs（输出 P2-T120-report.json），实现 0 fail / 0 unverified / 0 pageerror / axe 0 critical·serious：
   - 数据库演练：空库 0001..0068（68 迁移 / 137 表 / 42 z_core_change）与存量 0067→0068 无损升级；
   - 划词（单块/跨段/重叠）与整块批注、L2 上下文重匹配追随与 L3 失锚降级 detached、WorkingCopy 版本/ETag 零碰撞；
   - 4 角色权限矩阵（viewer 发起回复但禁解决他人线程 403、editor/reviewer 解决重开、主评单删 409）、审阅非阻断批准提示、归档 409、软删/还原/复制不带走/彻底删除级联清理；
   - @提及候选权限交集与撤权后收件箱即时清零防泄露、收件箱未读角标与跨空间/语种深链直达定位；
   - 导出（单篇/整库 MD/DOCX/Typst PDF）、Publication 构建激活/site-renderer 渲染、管理端/读者端搜索 100% 零批注污染；
   - 1440×900 与 390×844 × 明暗双主题响应式与 @axe-core/playwright 0 critical/serious；
3. 运行根级全量门禁（注意 PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH" GOTOOLCHAIN=local）：pnpm validate-contracts && pnpm codegen:check && pnpm db:smoke && pnpm db:constraints && pnpm core:integration && pnpm lint && pnpm test && pnpm build 全部 exit 0；
4. 按 Review -> 自审 -> Done 收口，留存 docs/issues/evidence/P2-T120.md 与批次收口交接 docs/issues/handoffs/P2-E26-closeout-next-session.md，同步更新 P2-T120 Execution Record、registry.json、phase-2/README.md、STATUS.md 快照及 document-annotations-spec.md / document-annotations-plan.md 状态行，按任务范围精准 git commit（不 push、不合并）。
```

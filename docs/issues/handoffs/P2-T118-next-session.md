# P2-T118 Handoff — Admin-Web 文档批注侧栏、草稿/审阅双态集成、批准提示与 `@提及` UI

- 生成时间：2026-12-01
- 基线分支：`codex/document-annotations`（已完成 `P2-T115` 契约/迁移、`P2-T116` Core 12 操作运行时与 `P2-T117` `@docfabric/kdoc-editor` 锚定引擎与高亮视图层）
- 下一待执行任务：**[`P2-T118`](../phase-2/P2-T118.md)**（Admin-Web 文档批注侧栏、草稿/审阅双态集成、批准提示与 `@提及` UI），在 [registry.json](../registry.json) 处于 **`Ready`**，等待新会话用户明确授权后启动。

## 1. 当前进度摘要

| 交付                       | 事实                                                                                                                                                                                               |
| :------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 契约与迁移（`P2-T115`）    | OpenAPI **`0.92.0` / 257 操作 / 831 contract cases / 1893 protocol entries / 51 sequences**；迁移 **`0068_document_annotations.sql`**（68 迁移 / 137 表 / 42 `z_core_change`）                      |
| Core 运行时（`P2-T116`）   | `backend/internal/core/document_annotations.go` 已实现全部 12 个操作并接入 `projects_http.go`；`pnpm core:integration` 全覆盖 `257/257` 操作（3956 条真实 HTTP 响应 / 0 豁免 / 零 `outbox_events`） |
| 编辑器引擎（`P2-T117`）    | `@docfabric/kdoc-editor` 已交付 `annotationAnchor.ts`（`extractAnnotationAnchorFromSelection`、`extractBlockAnnotationAnchor`、`resolveAnnotationAnchors`）、`annotationHighlight.ts`（纯视图 Decoration + `addToHistory: false` + 重叠点击命中）、双模式 WCAG AA 高亮样式、只读/编辑态划词与整块触发入口及 `KdocEditor` 受控属性 |
| 证据链                     | [P2-T115 证据](../evidence/P2-T115.md) · [P2-T116 证据](../evidence/P2-T116.md) · [P2-T117 证据](../evidence/P2-T117.md)                                                                         |

## 2. 关键代码与契约锚点

1. **`@docfabric/kdoc-editor` 受控接口与纯函数锚点**：
   - `packages/kdoc-editor/src/react/KdocEditor.tsx`（及包根 `packages/kdoc-editor/src/index.ts`）：
     - 受控属性：`annotations`、`activeAnnotationThreadId`、`focusedResolvedAnnotationThreadId`、`onRequestCreateAnnotation`（接收 `{ anchor, source, blockId }`）、`onSelectAnnotationThreads`（接收 `(hits, context)`，`context` 含 `{ clientX, clientY, rect }` 供多条重叠候选弹出紧凑选择器）、`onAnnotationAnchorsResolved`（返回按正文文档序排列且包含 `resolvedState: "anchored" | "detached"`、`tier` 与 `ranges` 的列表）；
     - Handle 方法：`scrollToAnnotation(threadId)` 支持按需滚动与脉冲定位。
   - `packages/kdoc-editor/src/core/annotationAnchor.ts`：纯逻辑锚点提取与三级重定位，可供 `RevisionReview` / `ContentReviewWorkbench` 的只读全文视图直接复用（若审阅全文使用只读 `KdocEditor editable={false}` 则开箱即用）。
2. **`@docfabric/core-client` 共享类型与操作（OpenAPI `0.92.0`）**：
   - `packages/core-client/src/schema.gen.ts` 已生成全部 12 个操作路径与 Schema：`listDocumentAnnotationThreads`、`createDocumentAnnotationThread`（支持 `Idempotency-Key`）、`getDocumentAnnotationThread`、`deleteDocumentAnnotationThread`、`createDocumentAnnotationComment`（支持 `Idempotency-Key`）、`updateDocumentAnnotationComment`（强 `If-Match`）、`deleteDocumentAnnotationComment`、`resolveDocumentAnnotationThread`、`reopenDocumentAnnotationThread`、`listDocumentAnnotationMentionCandidates`、`listProjectAnnotationInbox`、`markProjectAnnotationInboxRead`。
   - 权限边界（[ADR-062](../../adr/ADR-062-document-inline-annotations-and-comments.md) D3 · [Spec](../../design/document-annotations-spec.md) §3）：`viewer` 可发起与回复，但只能解决/重开/删除自己发起的线程，UI 须对他人线程隐藏解决/重开/删除按钮；`isRoot` 主评不可单独删除；归档态写入口全部禁用并提示只读。
3. **Admin-Web 集成落点**：
   - `apps/admin-web/src/components/editor/DocumentEditor.tsx`、`ContentEditorActionBar.tsx`、`ContentReviewWorkbench.tsx`（及审阅批准弹窗）；
   - 新增 `apps/admin-web/src/services/annotationService.ts` 与 `apps/admin-web/src/components/annotations/`（`DocumentAnnotationSidebar`、`AnnotationMentionTextarea` 等），并对齐 `P2-E21` 布局规范（[admin-workspace-layout-spec.md](../../design/admin-workspace-layout-spec.md)：宽屏右栏互斥、窄屏抽屉 + `Escape` 焦点恢复）。

## 3. 非目标边界（`P2-T118`）

- 不实现项目顶栏「批注收件箱」抽屉、未读角标轮询与跨文档深链跳转（归 [P2-T119](../phase-2/P2-T119.md)）；
- 不修改 `backend/`、`api/openapi.yaml`、数据库迁移、`packages/kdoc-schema/` 或 `apps/site-renderer/`；
- 评论内容 `@提及` 渲染严禁使用 `dangerouslySetInnerHTML`，必须按纯文本片段 + `mentions[]` 安全渲染；
- 未经用户明确指令不 `git push`、不合并 `main`、不自动开始 `P2-T119`。

## 4. 可直接复制使用的下一会话启动提示词

```text
请严格遵守 AGENTS.md 与 docs/README.md 的分层阅读协议，按 L0→L2 顺序加载：
1. docs/issues/registry.json（确认 P2-T118 为 Ready，依赖 P2-T116 与 P2-T117 均已 Done）
2. docs/issues/phase-2/P2-T118.md 与 docs/issues/handoffs/P2-T118-next-session.md
3. docs/adr/ADR-062-document-inline-annotations-and-comments.md（D3、D4）、docs/design/document-annotations-spec.md（§3、§4.3、§4.4、§5.1、§6）、docs/design/admin-workspace-layout-spec.md
4. packages/core-client/src/schema.gen.ts（12 个批注操作与 Problem 码）、packages/kdoc-editor/src/react/KdocEditor.tsx（annotations / activeAnnotationThreadId / onRequestCreateAnnotation / onSelectAnnotationThreads / onAnnotationAnchorsResolved）、apps/admin-web/src/components/editor/DocumentEditor.tsx、ContentReviewWorkbench.tsx

请在分支 codex/document-annotations 上正式认领并执行 P2-T118（Admin-Web 文档批注侧栏、草稿/审阅双态集成、批准提示与 @提及 UI）：
1. 开始前将 docs/issues/registry.json 与 docs/issues/phase-2/P2-T118.md 状态更新为 In Progress，登记 Owner 与基线；
2. 新增 apps/admin-web/src/services/annotationService.ts（对接 @docfabric/core-client 0.92.0 全部操作、Idempotency-Key/If-Match 与 Problem 映射）与 Fixture 离线实现；
3. 新增 apps/admin-web/src/components/annotations/（DocumentAnnotationSidebar、AnnotationMentionTextarea、安全纯文本 @提及 渲染、多条重叠点击选择器），遵守 P2-E21 响应式布局与键盘可达/焦点恢复规范；
4. 接入 DocumentEditor / ContentEditorActionBar 与 RevisionReview / ContentReviewWorkbench：实现 (documentId, locale) 隔离加载、双向高亮联动、detached「原文已变更」卡片承接、Viewer 权限显隐、归档只读及「批准修订」非阻断提示，并确保草稿脏状态与 WorkingCopy ETag 零污染；
5. 补全 @docfabric/admin-web 单元测试与组件交互测试，运行 pnpm --filter @docfabric/admin-web lint && pnpm --filter @docfabric/admin-web test && pnpm --filter @docfabric/admin-web build 与根级 pnpm lint && pnpm test && pnpm build（注意本地 Go 1.25.5 + GOTOOLCHAIN=local）全部 exit 0；
6. 按 Review -> 自审 -> Done 收口，留存 docs/issues/evidence/P2-T118.md 与下一项交接文件 docs/issues/handoffs/P2-T119-next-session.md，同步更新 P2-T118 Execution Record、registry.json（并将 P2-T119 置为 Ready）、phase-2/README.md 与 STATUS.md 快照，按任务范围精准 git commit（不 push、不合并）。
```

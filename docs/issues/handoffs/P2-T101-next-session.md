# P2-T101 Handoff — next candidate

- 生成时间：2026-11-28
- 基线分支与提交：`codex/admin-workspace-layout` @ `db1eea44`（叠加已验收完成的 `P2-T099` 与 `P2-T100` 工作区改动，未 push）
- 下一待执行任务：**[`P2-T101`](../phase-2/P2-T101.md)**（全站 6 大对比入口全面接入与 `RevisionReview` 真·专注全屏对比），当前在 [registry.json](../registry.json) 处于 **`Ready`** 状态，等待新会话用户授权启动

## 1. 当前进度摘要

- **`P2-T100` 已完成（`Done / self_review_passed`）**：
  - 交付文件：
    - [`packages/kdoc-editor/src/core/diffRender.ts`](../../../packages/kdoc-editor/src/core/diffRender.ts)（纯 TS 安全 HTML 渲染层：`renderBlockDiffHtml`、`renderSplitSideBlockHtml`、`renderSourceDiffHtml`、`collectKdocDiffAssetRefs`、`safeImageSrc`）
    - [`packages/kdoc-editor/src/core/index.ts`](../../../packages/kdoc-editor/src/core/index.ts)
    - [`packages/kdoc-editor/src/react/chrome/KdocDiffView.tsx`](../../../packages/kdoc-editor/src/react/chrome/KdocDiffView.tsx)（向后兼容 `left`/`right`/`emptyCopy`，新增多视图切换、折叠与局部/全局展开、H1～H3 Diff 大纲、吸顶 `j`/`k` 步进器、对齐行网格双栏、`<768px` 自动降级、内置/受控全屏、`previewHost`/`resolveAssets` 异步解析、`headerExtraViews`、`highlightedBlockId`）
    - [`packages/kdoc-editor/src/core/styles.css`](../../../packages/kdoc-editor/src/core/styles.css)
    - [`packages/kdoc-editor/tests/core/diffRender.test.ts`](../../../packages/kdoc-editor/tests/core/diffRender.test.ts) 与 [`packages/kdoc-editor/tests/react/kdocDiffView.test.ts`](../../../packages/kdoc-editor/tests/react/kdocDiffView.test.ts)
    - [`packages/kdoc-editor/package.json`](../../../packages/kdoc-editor/package.json)（`test` 前置 `tsc`）与 [`apps/admin-web/scripts/check-ui-boundaries.mjs`](../../../apps/admin-web/scripts/check-ui-boundaries.mjs)（`KdocDiffView.tsx` 只读 `isContentEditable` 焦点检查白名单）
  - 证据文件：[`docs/issues/evidence/P2-T100.md`](../evidence/P2-T100.md)
  - 验证基线：`@docfabric/kdoc-editor` lint exit `0` / test `129/129` pass / build exit `0`；`check-ui-boundaries.mjs` exit `0`（181 TSX files）；`@docfabric/admin-web` lint exit `0` / test `659/659` pass。
- **契约事实不变**：OpenAPI `0.86.0` / 230 operations / 65 迁移 / 132 表；零后端 / 零 Schema / 零 `kdoc-renderer` 变更。

## 2. 关键设计与代码锚点

- **Spec 与计划**：
  - [document-diff-redesign-spec.md](../../design/document-diff-redesign-spec.md) §2（6 大业务入口矩阵）、§4（`RevisionReview` 接管 `LayoutPreferenceProvider.zenMode` 与右侧审批 `Sheet` 抽屉、弹窗全屏 `Esc` 分层）、§5（已冻结业务语义与无障碍红线）
  - [document-diff-redesign-plan.md](../../plans/document-diff-redesign-plan.md) §2、§3
  - [admin-workspace-layout-spec.md](../../design/admin-workspace-layout-spec.md) §3、§4.4（`LayoutPreferenceProvider.zenMode` / `useContainerBreakpoint`）
- **新增共享组件接口锚点（`KdocDiffViewProps`）**：
  - `defaultViewMode?: "unified" | "split" | "source"`、`viewMode?: string`、`onViewModeChange?: (mode: string) => void`
  - `enableSimilarityMatch?: boolean`、`collapseUnchanged?: boolean`
  - `headerExtraViews?: readonly KdocDiffHeaderExtraView[]`（供 `RevisionReview` 挂接 `{ id: "full", label: "只读全文", render: ... }`）
  - `fullscreenMode?: "internal" | "controlled"`、`isFullscreen?: boolean`、`onFullscreenChange?: (fullscreen: boolean) => void`
  - `previewHost?: KdocPreviewHost | KdocPreviewHostRef | null`、`highlightedBlockId?: string | null`
- **6 大目标入口文件**：
  1. `apps/admin-web/src/components/editor/RevisionReview.tsx`
  2. `apps/admin-web/src/components/editor/DraftComparison.tsx`
  3. `apps/admin-web/src/components/editor/DocumentAiModal.tsx`
  4. `apps/admin-web/src/components/editor/VariantTranslationModal.tsx`
  5. `apps/admin-web/src/components/faqs/FaqEditorView.tsx`（3 处）
  6. `apps/admin-web/src/components/snippets/SnippetEditorView.tsx`（2 处）
- **护栏与既有回归单测**：
  - `apps/admin-web/src/tests/revision-review.test.ts`、`p2-t065-review-recovery.test.ts`、`p2-t071-readability.test.ts`、`p9-t005-ai-authoring-ui.test.ts`、`draft-recovery.test.ts`、`faq-management.test.ts`、`snippet-management.test.ts`、`p2-t094-zen-and-editor-shell.test.ts`。

## 3. 非目标边界（Non-goals for P2-T101）

- 严禁修改 `packages/kdoc-schema/`、`packages/kdoc-renderer/`、`packages/publication-schema/`、`api/`、`backend/`、`apps/site-renderer/`。
- 不删除 `draftRecovery.ts` 中仍被 `draft-recovery.test.ts` 或 `revision-review.test.ts` 验证兼容的纯函数导出。
- 不在本任务执行真实 Docker PostgreSQL + Chromium 全栈端到端验收（归 `P2-T102`）。
- 不向远端 `push`、不自行合并分支、不在完成后自动开启 `P2-T102`。

## 4. 可直接复制使用的下一会话启动提示词

```text
请严格遵守 AGENTS.md 与 docs/README.md 的分层阅读协议，按 L0→L2 顺序加载：
1. docs/issues/registry.json（确认 P2-T101 为 Ready 且前置依赖 P2-T100 已 Done）
2. docs/issues/phase-2/P2-T101.md 与 docs/issues/handoffs/P2-T101-next-session.md
3. docs/design/document-diff-redesign-spec.md（§2、§4、§5）、docs/plans/document-diff-redesign-plan.md 与 docs/design/admin-workspace-layout-spec.md（§3、§4.4）
4. packages/kdoc-editor/src/react/chrome/KdocDiffView.tsx、apps/admin-web/src/components/editor/{RevisionReview.tsx,DraftComparison.tsx,DocumentAiModal.tsx,VariantTranslationModal.tsx}、apps/admin-web/src/components/faqs/FaqEditorView.tsx、apps/admin-web/src/components/snippets/SnippetEditorView.tsx

任务目标：在当前分支（codex/admin-workspace-layout）正式认领并完成 P2-T101「全站 6 大对比入口全面接入与 RevisionReview 真·专注全屏对比」。

执行要求：
1. 开始前将 docs/issues/registry.json 与 docs/issues/phase-2/P2-T101.md 状态更新为 In Progress 并登记 Owner 与基线；
2. 改造 RevisionReview.tsx：废弃旧卡片 diff（renderDiffBlockContent / renderLineDiffSnippet / unchangedBlocks 截断灰盒），接入统一 KdocDiffView（融合/并排/源码 + headerExtraViews「只读全文」，保持 view=full 深链与 highlightBlockId/highlightInlineTarget 高亮），在顶部 H1 呈现标题内联 Diff、audience 变更胶囊与 createPreviewHost 资源解析；接入 LayoutPreferenceProvider.zenMode 实现真·专注全屏（Cmd/Ctrl+Shift+F / Esc，隐去壳层栏并将右侧审校栏收起为顶部「审校处置」按钮 + 右侧 Sheet 抽屉，保持批注草稿不丢失）；
3. 升级其余 5 个对比入口（DraftComparison defaultViewMode="split"、DocumentAiModal enableSimilarityMatch+融合、VariantTranslationModal defaultViewMode="split"、FaqEditorView 3 处、SnippetEditorView 2 处接入真实 previewHost），100% 保持各入口已冻结业务语义与权限红线；
4. 若新增任何 .tsx 文件同步更新 docs/design/admin-ui-migration-inventory.json，并适配与扩展 apps/admin-web/src/tests/ 相关单测；
5. 运行 `node apps/admin-web/scripts/check-ui-boundaries.mjs`、`pnpm --filter @docfabric/kdoc-editor lint && pnpm --filter @docfabric/kdoc-editor test && pnpm --filter @docfabric/kdoc-editor build`、`pnpm --filter @docfabric/admin-web lint && pnpm --filter @docfabric/admin-web test && pnpm --filter @docfabric/admin-web build` 验证全绿；
6. 按 Review → 自审 → Done 流程收口，同步 P2-T101 Execution Record、registry.json、docs/issues/evidence/P2-T101.md，并生成 P2-T102-next-session.md（保持 P2-T102 为 Ready 待授权，不改后端/契约/kdoc-renderer、不 push）。
```

# P2-T100 Handoff — next candidate

- 生成时间：2026-11-28
- 基线分支与提交：`codex/admin-workspace-layout` @ `db1eea44`（叠加已验收完成的 `P2-T099` 工作区改动，未 push）
- 下一待执行任务：**[`P2-T100`](../phase-2/P2-T100.md)**（共享 `KdocDiffView` 多视图组件与安全 HTML 渲染层（融合/并排/源码/全屏）），当前在 [registry.json](../registry.json) 处于 **`Ready`** 状态，等待新会话用户授权启动

## 1. 当前进度摘要

- **`P2-T099` 已完成（`Done / self_review_passed`）**：
  - 交付文件：
    - [`packages/kdoc-editor/src/core/diff.ts`](../../../packages/kdoc-editor/src/core/diff.ts)（向后兼容保留 `diffKdocBlocks` / `kdocBlockText` / `lineDiff` / `inlineTextDiff` / `tokenizeForDiff`，新增 `buildKdocDocumentDiff` 与 `bigramDiceSimilarity`）
    - [`packages/kdoc-editor/src/core/kdocToMarkdown.ts`](../../../packages/kdoc-editor/src/core/kdocToMarkdown.ts)（新增 `kdocNodeToMarkdown` / `kdocBlocksToMarkdown` / `kdocToMarkdown` / `buildKdocSourceDiff`）
    - [`packages/kdoc-editor/src/core/index.ts`](../../../packages/kdoc-editor/src/core/index.ts)
    - [`packages/kdoc-editor/tests/core/diff.test.ts`](../../../packages/kdoc-editor/tests/core/diff.test.ts) 与 [`packages/kdoc-editor/tests/core/kdocToMarkdown.test.ts`](../../../packages/kdoc-editor/tests/core/kdocToMarkdown.test.ts)
  - 证据文件：[`docs/issues/evidence/P2-T099.md`](../evidence/P2-T099.md)
  - 验证基线：`@docfabric/kdoc-editor` lint exit `0` / test `117/117` pass / build exit `0`；`@docfabric/admin-web` test `659/659` pass。
- **契约事实不变**：OpenAPI `0.86.0` / 230 operations / 65 迁移 / 132 表；零后端 / 零 Schema / 零 `kdoc-renderer` 变更。

## 2. 关键设计与代码锚点

- **Spec 与计划**：
  - [document-diff-redesign-spec.md](../../design/document-diff-redesign-spec.md) §4（`diffRender.ts` 纯 TS 安全 HTML 渲染、`KdocDiffView` 吸顶控制栏 / 章节 Diff 大纲 / `j`/`k` 步进器 / 对齐行网格双栏 / `< 768px` 自动降级 / 内置全屏浮层 + `Esc` 焦点恢复）与 §5（无障碍、色觉双通道 `<del>`/`<ins>`+`+`/`-`/`~`、包边界）
  - [document-diff-redesign-plan.md](../../plans/document-diff-redesign-plan.md) §2、§3
- **核心接口锚点（来自 `P2-T099`）**：
  - `buildKdocDocumentDiff(left, right, options?)` → `KdocDocumentDiffResult`（`blocks`, `segments`, `outline`, `changedBlockIds`, `stats`）
  - `buildKdocSourceDiff(left, right, options?)` → `KdocSourceDiffResult`（`leftMarkdown`, `rightMarkdown`, `lines`, `segments`, `stats`, `truncated`）
  - `KdocBlockDiffDetail` 分支：`text` / `table`（含 `layoutRebuilt`、`rowSegments`、`columns`、`rows`）/ `codeBlock`（含 `lines`、`segments`、`languageChanged`）/ `list`（含 `taskItem.checked`、`orderedList.start`、`steps`）/ `container`（`callout`、`blockquote`、`details.defaultOpen`、`summarySpans`）/ `tabs`（`defaultSelectedIndex`、`marker`、`labelSpans`）/ `image`（`assetIdChanged`、`altTextMode`）/ 资源块（`attachment`、`snippetRef`、`documentRef`、`apiRef`、`embed`、`divider`）
- **现有组件与护栏**：
  - [`packages/kdoc-editor/src/react/chrome/KdocDiffView.tsx`](../../../packages/kdoc-editor/src/react/chrome/KdocDiffView.tsx)（保持 `left` / `right` / `emptyCopy` 向后兼容）
  - [`packages/kdoc-editor/src/core/styles.css`](../../../packages/kdoc-editor/src/core/styles.css)
  - [`packages/kdoc-renderer/src/index.ts`](../../../packages/kdoc-renderer/src/index.ts)（复用 `escapeHtml`、`highlightCode`、`CALLOUT_LABELS`、`EMBED_PROVIDER_LABELS` 等）
  - [`packages/kdoc-editor/tests/boundary.test.ts`](../../../packages/kdoc-editor/tests/boundary.test.ts) 与 [`apps/admin-web/scripts/check-ui-boundaries.mjs`](../../../apps/admin-web/scripts/check-ui-boundaries.mjs)（禁止在 `.tsx` 中直接手写原生 `<table>` 或绕过 `@docfabric/ui` 引入 Radix；纯 TS `diffRender.ts` 生成表格 HTML 不违规）

## 3. 非目标边界（Non-goals for P2-T100）

- 本任务（`P2-T100`）**不修改 `apps/admin-web/`** 的 6 大业务入口页面（`RevisionReview`、`DraftComparison`、`DocumentAiModal`、`VariantTranslationModal`、`FaqEditorView`、`SnippetEditorView` 接入归 `P2-T101`）。
- 严禁修改 `api/`、`backend/`、`packages/kdoc-schema/`、`packages/publication-schema/`、`packages/kdoc-renderer/`、`apps/site-renderer/`。
- 不向远端 `push`、不自行合并分支、不在完成后自动开启 `P2-T101`。

## 4. 可直接复制使用的下一会话启动提示词

```text
请严格遵守 AGENTS.md 与 docs/README.md 的分层阅读协议，按 L0→L2 顺序加载：
1. docs/issues/registry.json（确认 P2-T100 为 Ready 且前置依赖 P2-T099 已 Done）
2. docs/issues/phase-2/P2-T100.md 与 docs/issues/handoffs/P2-T100-next-session.md
3. docs/design/document-diff-redesign-spec.md（§4、§5）与 docs/plans/document-diff-redesign-plan.md
4. packages/kdoc-editor/src/core/diff.ts、packages/kdoc-editor/src/core/kdocToMarkdown.ts、packages/kdoc-editor/src/react/chrome/KdocDiffView.tsx、apps/admin-web/scripts/check-ui-boundaries.mjs

任务目标：在当前分支（codex/admin-workspace-layout）正式认领并完成 P2-T100「共享 KdocDiffView 多视图组件与安全 HTML 渲染层（融合/并排/源码/全屏）」。

执行要求：
1. 开始前将 docs/issues/registry.json 与 docs/issues/phase-2/P2-T100.md 状态更新为 In Progress 并登记 Owner 与基线；
2. 新增纯 TS 安全 HTML 渲染层 packages/kdoc-editor/src/core/diffRender.ts（复用 @docfabric/kdoc-renderer 的 escapeHtml 与 highlightCode，严格转义所有文本与属性，完整渲染融合视图、并排单元格与缺失斜线占位、表格二维/合并重构对照、代码块 Git Diff、列表/待办/Callout/Details/Tabs、格式胶囊及异步解析资源增强）；
3. 重构 packages/kdoc-editor/src/react/chrome/KdocDiffView.tsx 并完善 packages/kdoc-editor/src/core/styles.css：
   - 保持 left / right / emptyCopy 向后兼容，新增 defaultViewMode / enableSimilarityMatch / collapseUnchanged / headerExtraViews / fullscreenMode / isFullscreen / onFullscreenChange / previewHost 等可选接口；
   - 实现「融合对比 / 并排对比 / 源码对比」三视图切换、统计徽标、默认折叠与局部/全局展开、章节级 Diff 大纲（H1～H3）、吸顶变更步进器（↑/↓ 与安全 j/k 快捷键）、对齐行网格双栏（<768px 自动退化为融合视图）、内置全屏专注浮层（Esc 分层退出与焦点恢复）；
   - 严守明暗双主题 token 与色觉无障碍双通道标记（<del>/<ins> + +/-/~），严禁在 TSX 中直写原生 <table> 或直接引入 Radix；
4. 在 packages/kdoc-editor/tests/core/diffRender.test.ts 与 packages/kdoc-editor/tests/react/kdocDiffView.test.ts 补全 happy-dom 单测与 XSS 转义测试；
5. 运行 `pnpm --filter @docfabric/kdoc-editor lint && pnpm --filter @docfabric/kdoc-editor test && pnpm --filter @docfabric/kdoc-editor build`、`node apps/admin-web/scripts/check-ui-boundaries.mjs` 与 `pnpm --filter @docfabric/admin-web test` 验证全绿；
6. 按 Review → 自审 → Done 流程收口，同步 P2-T100 Execution Record、registry.json、docs/issues/evidence/P2-T100.md，并生成 P2-T101-next-session.md（保持 P2-T101 为 Ready 待授权，不修改 apps/admin-web 业务入口、不改后端/契约/kdoc-renderer、不 push）。
```

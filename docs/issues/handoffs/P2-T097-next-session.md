# Next Session Handoff — P2-T097（管理端「复用内容选择器」与 Document / FAQ / Snippet 三类编辑器接入）

- 创建日期：2026-11-27
- 目标任务：[`P2-T097`](../phase-2/P2-T097.md)（Epic [`P2-E22`](../phase-2/README.md#p2-e22)，当前状态：`Ready`，未认领）
- 前置依赖：[`P2-T096`](../phase-2/P2-T096.md)（已 `Done` / `self_review_passed`，证据 [`docs/issues/evidence/P2-T096.md`](../evidence/P2-T096.md)）
- 后续任务：[`P2-T098`](../phase-2/P2-T098.md)（`Planned`，待 `P2-T097` 完成后解锁）

## 当前进度摘要

1. **`P2-T096` 已收口**：`packages/kdoc-editor` 底层底座已全部就绪并通过 `kdoc-editor` lint/test(103)/build 与 `admin-web` test(650) 验证：
   - `@docfabric/kdoc-editor/core` 导出：`prepareSnippetCopyNodes`、`analyzeSnippetSchemaCompatibility`、`collectUsedBlockIds`、`planSnippetCopyInsertTransaction`、`planSnippetDetachTransaction` 及 `SnippetCopyResult`；
   - `@docfabric/kdoc-editor` 的 `KdocEditorHandle` 新增 `insertSnippetCopy(body)` 与 `detachSnippetRef(blockId, body)`（均支持单步 `Cmd/Ctrl+Z` 撤销）；
   - `KdocPreviewHost` 与 `KdocEditorProps` 支持 `onDetachSnippetRef`、`onOpenSnippet` 与片段名称解析（`KdocSnippetRevision.name` / `KdocSnippetResolver.getSnippetName`）；`SnippetRefNodeView` 编辑态头部栏已就绪，只读态严格隐藏；
   - `insertKinds` 中 `snippetRef` 显示标签已更新为「复用内容 (Snippet)」（key `"snippetRef"` 不变）；`FAQ_ANSWER_RESTRICTION` 保持隔离不变。
2. **工作区提示**：开任务前先检查 `git status -sb` 与当前分支状态，**严禁 reset、覆盖或清理工作区已有改动**；认领 `P2-T097` 后仅执行本项范围。

## 代码与契约锚点

- **零契约/零后端红线**：严禁改动 `api/`、`backend/`、`packages/kdoc-schema/`、`packages/publication-schema/`、`packages/kdoc-renderer/`、`apps/site-renderer/`。
- **核心改动范围（`apps/admin-web/`）**：
  - 新增选择器弹窗：`apps/admin-web/src/components/snippets/SnippetPickerModal.tsx`（复用 `@docfabric/ui` 与 `ModalDialog` / `StatusBadge`，参照 [`DocumentReferencePicker.tsx`](../../../apps/admin-web/src/components/editor/DocumentReferencePicker.tsx) 与 [`SnippetBodyPreview.tsx`](../../../apps/admin-web/src/components/snippets/SnippetBodyPreview.tsx)）
  - 边界与清单登记：[`docs/design/admin-ui-migration-inventory.json`](../../design/admin-ui-migration-inventory.json)、[`apps/admin-web/scripts/check-ui-boundaries.mjs`](../../../apps/admin-web/scripts/check-ui-boundaries.mjs)
  - Document 编辑器接入：[`apps/admin-web/src/components/editor/DocumentEditor.tsx`](../../../apps/admin-web/src/components/editor/DocumentEditor.tsx)（移除 `pickSnippetRef()` 占位逻辑，接入 `SnippetPickerModal`、`previewHost` 的 `onDetachSnippetRef` / `onOpenSnippet` / 片段名称读取，以及右侧「文档属性 → 引用」面板的 `snippet-detach-${ref.blockId}` 与 `snippet-open-${ref.blockId}`）
  - FAQ 编辑器接入：[`apps/admin-web/src/components/faqs/FaqEditorView.tsx`](../../../apps/admin-web/src/components/faqs/FaqEditorView.tsx)（`FAQ_INSERT_KINDS` 新增 `["snippetRef", "复用内容 (Snippet)"]` 触发副本选择器、`allowLinkedRef={false}`、受限块降级预检与插入后 notice 提示、更新答案区顶部说明文案，**绝不放宽 `FAQ_ANSWER_RESTRICTION`**）
  - Snippet 编辑器接入：[`apps/admin-web/src/components/snippets/SnippetEditorView.tsx`](../../../apps/admin-web/src/components/snippets/SnippetEditorView.tsx)（`SNIPPET_INSERT_KINDS` 恢复入口、接入 `SnippetPickerModal` 并传入 `excludeSnippetId={snippetId}`、为 `SnippetEditorSurface` 接入真实 `previewHost` 以支持嵌套 `snippetRef` 展开/解绑/查看源片段）
  - 共享适配器按需补充：[`apps/admin-web/src/editor/previewHost.ts`](../../../apps/admin-web/src/editor/previewHost.ts)
  - 新增单测：`apps/admin-web/src/tests/p2-t097-snippet-dual-mode.test.ts`，并同步回归 `document-editor.test.ts`、`document-references-panel.test.ts`、`faq-management.test.ts`、`snippet-management.test.ts`、`p2-t094-zen-and-editor-shell.test.ts`、`p2-t066-cleanup-boundaries.test.ts`。

## 非目标边界

- 不在本项执行真实 Core + Chromium 全栈 E2E 验收（归 `P2-T098`）。
- 不做跨语种静默回退（当前 `locale` 既无已批准修订也无草稿时不可插入）。
- 不放宽 `FAQ_ANSWER_RESTRICTION`，不改动 `@docfabric/kdoc-renderer`、后端或 OpenAPI 契约。
- 完成本项后不得自动启动 `P2-T098`，须先自审并生成 `P2-T098` 交接文件后汇报。

## 下一会话可直接复制的启动提示词

```text
请严格遵守 AGENTS.md 与 docs/README.md 的分层阅读协议，执行任务 P2-T097（管理端「复用内容选择器」与 Document / FAQ / Snippet 三类编辑器接入）。

必读资料：
1. AGENTS.md 与 docs/README.md
2. docs/issues/registry.json 中 P2-T097 条目与 docs/issues/phase-2/P2-T097.md
3. docs/design/snippet-dual-mode-insertion-spec.md（§2～§5）与 docs/plans/snippet-dual-mode-insertion-plan.md
4. docs/issues/handoffs/P2-T097-next-session.md 与 docs/issues/evidence/P2-T096.md

执行要求：
- 先检查当前 git 状态与分支，保留工作区已有修改，不得 reset 或覆盖其他任务文件；
- 认领 P2-T097（将 registry.json 与 Issue 状态更新为 In Progress）；
- 严守零后端 / 零契约 / 零 kdoc-renderer 变更边界，不放宽 FAQ_ANSWER_RESTRICTION，不做跨语种静默回退；
- 完成 `SnippetPickerModal.tsx`（含默认可编辑副本、已批准优先与草稿回退、关联引用未批准置灰、归档与自身排除、FAQ 仅副本与受限块预警）、三类编辑器全量接入（移除 DocumentEditor `pickSnippetRef()` 占位，补齐画布与右侧引用面板解绑/查看源片段，SnippetEditorView 补齐真实 `previewHost`）、`admin-ui-migration-inventory.json` 登记与完备单测 `p2-t097-snippet-dual-mode.test.ts`；
- 运行 `pnpm --filter @docfabric/kdoc-editor test && pnpm --filter @docfabric/admin-web lint && pnpm --filter @docfabric/admin-web test && pnpm --filter @docfabric/admin-web build` 验证全部通过；
- 完成后按 Review → 自审 → Done 收尾，写齐 Execution Record、`docs/issues/evidence/P2-T097.md` 与 `docs/issues/handoffs/P2-T098-next-session.md`，保持 P2-T098 为 Ready 待授权，不要自动开始下一任务，也不要 push。
```

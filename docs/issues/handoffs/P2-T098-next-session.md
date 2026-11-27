# Next Session Handoff — P2-T098（复用内容双模式插入与解除关联真实栈端到端验收）

- 创建日期：2026-11-27
- 目标任务：[`P2-T098`](../phase-2/P2-T098.md)（Epic [`P2-E22`](../phase-2/README.md#p2-e22)，当前状态：`Ready`，未认领）
- 前置依赖：[`P2-T097`](../phase-2/P2-T097.md)（已 `Done` / `self_review_passed`，证据 [`docs/issues/evidence/P2-T097.md`](../evidence/P2-T097.md)）
- 后续计划：本项完成后完成 `P2-E22` 批次收口，后续由用户调度（不自动 push 或合入分支）

## 当前进度摘要

1. **`P2-T096` 与 `P2-T097` 均已完成并通过验证**：
   - `packages/kdoc-editor`：`snippetCopy.ts`、`KdocEditorHandle.insertSnippetCopy` / `detachSnippetRef`、`SnippetRefNodeView` 编辑态操作条（只读态隐藏）与 FAQ 受限触发通道就绪，`103/103` tests pass；
   - `apps/admin-web`：`SnippetPickerModal.tsx`、`snippetPickerModel.ts`、`previewHost.ts`、`SnippetBodyPreview.tsx` 及 `DocumentEditor` / `FaqEditorView` / `SnippetEditorView` 全量接入完成，`lint` / `test`（`656/656`）/ `build` / `check-ui-boundaries.mjs`（181 TSX）全部退出码 `0`。
2. **工作区提示**：当前分支为 `codex/admin-workspace-layout`，工作区包含 `P2-T096` 与 `P2-T097` 的未提交改动；开任务前先检查 `git status -sb`，**严禁 reset、覆盖或清理已有工作区修改**。

## 代码与契约锚点

- **零契约/零后端红线**：严禁改动 `api/`、`backend/`、`packages/kdoc-schema/`、`packages/publication-schema/`、`packages/kdoc-renderer/`、`apps/site-renderer/`（除非验收暴露本批次前端缺陷需在 `packages/kdoc-editor/` 或 `apps/admin-web/` 就地修复）。
- **核心被测面**：
  - 选择器弹窗与模型：`apps/admin-web/src/components/snippets/SnippetPickerModal.tsx`、`apps/admin-web/src/components/snippets/snippetPickerModel.ts`
  - 三类编辑器：`apps/admin-web/src/components/editor/DocumentEditor.tsx`、`apps/admin-web/src/components/faqs/FaqEditorView.tsx`、`apps/admin-web/src/components/snippets/SnippetEditorView.tsx`
  - 节点视图与事务底座：`packages/kdoc-editor/src/core/kdocRefNodeViews.ts`、`packages/kdoc-editor/src/core/snippetCopy.ts`、`packages/kdoc-editor/src/react/KdocEditor.tsx`
- **多视口 Chromium/axe 验收范式参考**：[`docs/issues/evidence/P2-T095.md`](../evidence/P2-T095.md)（隔离后端 + Playwright + `@axe-core/playwright` 脚本写法）。
- **批次收口须同步的文件**：
  - `docs/design/snippet-dual-mode-insertion-spec.md`（状态行）
  - `docs/plans/snippet-dual-mode-insertion-plan.md`（状态行）
  - `docs/issues/phase-2/README.md`、`docs/issues/DEPENDENCIES.md`、`docs/issues/registry.json`、`STATUS.md` 快照
  - 产出 `docs/issues/evidence/P2-T098-report.json` 与 `docs/issues/evidence/P2-T098.md`

## 非目标边界

- 不重开已关闭的 Phase 0～8 历史 Gate，不改写 `P8-EXIT` 发布就绪独立评估口径。
- 不修改后端 API、OpenAPI 契约、数据库迁移或 `packages/kdoc-renderer/`。
- 不向远端仓库自动 `push` 或自行合并分支（听候用户调度）。

## 下一会话可直接复制的启动提示词

```text
请严格遵守 AGENTS.md 与 docs/README.md 的分层阅读协议，执行任务 P2-T098（复用内容双模式插入与解除关联真实栈端到端验收，并完成 P2-E22 批次收口）。

必读资料：
1. AGENTS.md 与 docs/README.md
2. docs/issues/registry.json 中 P2-T098 条目与 docs/issues/phase-2/P2-T098.md
3. docs/design/snippet-dual-mode-insertion-spec.md 与 docs/plans/snippet-dual-mode-insertion-plan.md
4. docs/issues/handoffs/P2-T098-next-session.md、docs/issues/evidence/P2-T097.md 与 docs/issues/evidence/P2-T095.md

执行要求：
- 先检查当前 git 状态与分支，保留工作区已有修改，不得 reset 或覆盖其他任务工作；
- 认领 P2-T098（将 registry.json 与 Issue 状态更新为 In Progress）；
- 使用隔离真实栈（PostgreSQL + RustFS + Core）+ 生产构建 `apps/admin-web` + Chromium（Playwright + `@axe-core/playwright`）完成全部 7 项端到端场景验收（Document 默认副本/草稿回退/显式关联引用+解绑+单步撤销+查看源片段、FAQ 仅副本与受限块降级、Snippet 排除自身与嵌套复用、归档与只读权限边界、1440×900 与 390×844 明暗双主题 0 溢出 + 0 axe 违规 + 0 pageerror），并产出机读报告 `docs/issues/evidence/P2-T098-report.json`；
- 若发现真实 UI/交互/a11y 缺陷，仅在 `packages/kdoc-editor` / `apps/admin-web` 就地修复并补齐自动化回归测试后重跑验证；严守零后端/零契约/零 kdoc-renderer 变更边界；
- 运行根级 `pnpm validate-contracts && pnpm codegen:check && pnpm lint && pnpm test && pnpm build` 全部通过；
- 完成后按 Review → 自审 → Done 收尾，同步 P2-E22 批次收口文档（Spec / Plan / phase-2 README / DEPENDENCIES / registry / STATUS 快照）与 `docs/issues/evidence/P2-T098.md`，不向远端 push 或自行合并分支。
```

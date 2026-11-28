# P2-T099 Handoff — next candidate

- 生成时间：2026-11-28
- 基线分支与提交：`codex/admin-workspace-layout` @ `db1eea44`（工作区干净）
- 下一待执行任务：**[`P2-T099`](../phase-2/P2-T099.md)**（结构化 KDoc Diff 核心引擎、全组件递归对比与规范 Markdown 序列化器），当前在 [registry.json](../registry.json) 处于 **`Ready`** 状态，等待新会话用户授权启动

## 1. 当前进度摘要

- **前序批次收口**：`P2-E22`（`P2-T096`～`P2-T098`）已全部 `Done / self_review_passed` 并提交至 `codex/admin-workspace-layout@db1eea44`。
- **本批次规划已落盘（`P2-E23`）**：
  - 设计决议：[decisions.md §2026-11-28 P2-E23 增补](../../design/decisions.md)；
  - 功能与交互规格：[document-diff-redesign-spec.md](../../design/document-diff-redesign-spec.md)；
  - 实施计划：[document-diff-redesign-plan.md](../../plans/document-diff-redesign-plan.md)；
  - Issue 规格：`P2-T099`（`Ready`）、`P2-T100`～`P2-T102`（`Planned`）及 `registry.json` / `phase-2/README.md` / `DEPENDENCIES.md` / `STATUS.md` 已同步。
- **契约事实不变**：OpenAPI `0.86.0` / 230 operations / 65 迁移 / 132 表；`P2-E23` 全程零后端 / 零 OpenAPI / 零 KDoc Schema / 零 Publication / 零 `packages/kdoc-renderer` / 零迁移变更。

## 2. 关键设计与代码锚点

- **设计依据**：
  - [document-diff-redesign-spec.md](../../design/document-diff-redesign-spec.md) §3（两阶段 ID+相似度匹配、LCS 保序合并与删除块原地留存、默认折叠+H1～H3 章节锚点豁免、19 类 KDoc 块及表格二维对齐/重构兜底、规范 Markdown 序列化与 Git 源码 Diff）
  - [document-diff-redesign-plan.md](../../plans/document-diff-redesign-plan.md) §2、§3
- **核心代码与合同锚点**：
  - `packages/kdoc-editor/src/core/diff.ts`（现有导出 `diffKdocBlocks` / `kdocBlockText` / `lineDiff` / `inlineTextDiff` / `tokenizeForDiff` **必须保持向后兼容**）
  - `packages/kdoc-editor/src/core/index.ts`（导出新算法类型与入口）
  - `packages/kdoc-schema/README.md`（全部 19 类顶层块：`heading`, `paragraph`, `blockquote`, `codeBlock`, `divider`, `bulletList`, `orderedList`, `taskList`, `image`, `attachment`, `table`, `callout`, `steps`, `tabs`, `details`, `snippetRef`, `documentRef`, `apiRef`, `embed` 及全部 inline marks）
  - `packages/kdoc-renderer/src/render.ts`（参考各块属性与语义默认值如 `callout.kind`、`orderedList.start`、`table` 边框/底色/`colspan`/`rowspan`）
- **护栏与既有单测**：
  - `packages/kdoc-editor/tests/boundary.test.ts`（`kdoc-editor` 不得导入 `admin-web`、`services/` 或直接 Radix）
  - `packages/kdoc-editor/tests/core/diff.test.ts`

## 3. 非目标边界（Non-goals for P2-T099）

- 本任务（`P2-T099`）**仅负责** `packages/kdoc-editor/src/core/diff.ts`、`kdocToMarkdown.ts`、`core/index.ts` 与核心单测，**不要提前修改** `KdocDiffView.tsx`、`styles.css` 或 `apps/admin-web/`（UI 渲染层与 6 入口接入分归 `P2-T100` 与 `P2-T101`）。
- 严禁修改 `api/`、`backend/`、`packages/kdoc-schema/`、`packages/publication-schema/`、`packages/kdoc-renderer/`、`apps/site-renderer/`。
- 不向远端 `push`、不自行合并分支、不在完成后自动开启 `P2-T100`。

## 4. 可直接复制使用的下一会话启动提示词

```text
请严格遵守 AGENTS.md 与 docs/README.md 的分层阅读协议，按 L0→L2 顺序加载：
1. docs/issues/registry.json（确认 P2-T099 为 Ready 且前置依赖均 Done）
2. docs/issues/phase-2/P2-T099.md 与 docs/issues/handoffs/P2-T099-next-session.md
3. docs/design/document-diff-redesign-spec.md（§1、§3、§5）与 docs/plans/document-diff-redesign-plan.md
4. packages/kdoc-schema/README.md、packages/kdoc-editor/src/core/diff.ts、packages/kdoc-editor/tests/boundary.test.ts

任务目标：在当前分支（codex/admin-workspace-layout @ db1eea44，或如需要按我指示新建分支）正式认领并完成 P2-T099「结构化 KDoc Diff 核心引擎、全组件递归对比与规范 Markdown 序列化器」。

执行要求：
1. 开始前将 docs/issues/registry.json 与 docs/issues/phase-2/P2-T099.md 状态更新为 In Progress 并登记 Owner 与基线；
2. 在 packages/kdoc-editor/src/core/diff.ts 与新增 kdocToMarkdown.ts 中实现：
   - 保持现有 diffKdocBlocks / kdocBlockText / lineDiff / inlineTextDiff / tokenizeForDiff 向后兼容；
   - 两阶段块匹配（稳定 ID + 局部窗口中英文 bigram Dice 相似度二次配对）、LCS 保序合并（删除块原地留在原章节位置）、默认折叠未变更块且强制保留所有变更块所属 H1～H3 祖先标题；
   - 覆盖全部 19 类 KDoc 块与 inline marks 的结构化递归 Diff：重点实现 table 二维行对齐/列识别/单元格字词级 Diff 与合并单元格重组兜底，codeBlock Git 行号与折叠，列表/待办下钻，details 自动展开，tabs 页签标记，image/attachment/ref 语义模型，纯格式/链接变更输出语义摘要（绝不输出原始 JSON）；
   - kdocToMarkdown 确定性序列化 19 类块并输出带行号/词级高亮/上下文折叠的源码 Git Diff；
3. 在 packages/kdoc-editor/tests/core/diff.test.ts 与 kdocToMarkdown.test.ts 补全全面单测；
4. 运行 `pnpm --filter @docfabric/kdoc-editor lint && pnpm --filter @docfabric/kdoc-editor test && pnpm --filter @docfabric/kdoc-editor build` 与 `pnpm --filter @docfabric/admin-web test` 验证全绿；
5. 按 Review → 自审 → Done 流程收口，同步 P2-T099 Execution Record、registry.json、docs/issues/evidence/P2-T099.md，并生成 P2-T100-next-session.md（保持 P2-T100 为 Ready 待授权，不自动开工、不修改 KdocDiffView.tsx 或 admin-web、不改后端/契约/kdoc-renderer、不 push）。
```

# Next Session Handoff — P2-T096（`kdoc-editor` 复用内容展开底座与 `snippetRef` 解绑能力）

- 创建日期：2026-11-27
- 目标任务：[`P2-T096`](../phase-2/P2-T096.md)（Epic [`P2-E22`](../phase-2/README.md#p2-e22)，当前状态：`Ready`，未认领）
- 前置依赖：[`P2-T010`](../phase-2/P2-T010.md)、[`P2-T034`](../phase-2/P2-T034.md)、[`P2-T094`](../phase-2/P2-T094.md)（均已 `Done`）
- 后续任务：[`P2-T097`](../phase-2/P2-T097.md)（`Planned`，待 `P2-T096` 完成后解锁）→ [`P2-T098`](../phase-2/P2-T098.md)（`Planned`）

## 当前进度摘要

1. 2026-11-27 用户已正式拍板复用内容（Snippet）**路线 A**：默认「插入为可编辑内容（副本，优先最新已批准修订，无批准则回退当前草稿）」，显式切换才「作为关联引用插入（严格精确已批准修订）」；既有 `snippetRef` 支持一键原地「转为可编辑内容（解除关联）」与「查看源片段」；覆盖 Document / FAQ（仅副本）/ Snippet 三类编辑器。
2. 正式规划包已落盘：
   - 设计增补：[`docs/design/decisions.md`](../../design/decisions.md)（Addendum 2026-11-27 P2-E22）
   - 功能规格：[`docs/design/snippet-dual-mode-insertion-spec.md`](../../design/snippet-dual-mode-insertion-spec.md)
   - 实施计划：[`docs/plans/snippet-dual-mode-insertion-plan.md`](../../plans/snippet-dual-mode-insertion-plan.md)
   - 任务规格：[`P2-T096.md`](../phase-2/P2-T096.md)（`Ready`）、[`P2-T097.md`](../phase-2/P2-T097.md)、[`P2-T098.md`](../phase-2/P2-T098.md)
3. **工作区提示**：开任务前先检查 `git status -sb` 与当前分支状态，**严禁 reset、覆盖或清理工作区中其他任务的未提交修改**；按用户指令在指定分支上认领 `P2-T096`。

## 代码与契约锚点

- **零契约/零后端红线**：严禁改动 `api/`、`backend/`、`packages/kdoc-schema/`、`packages/publication-schema/`、`packages/kdoc-renderer/`、`apps/site-renderer/`。
- **核心改动范围（`packages/kdoc-editor/`）**：
  - 参考现有块 ID 分配与 Schema 适配逻辑：[`packages/kdoc-editor/src/core/aiAuthoring.ts`](../../../packages/kdoc-editor/src/core/aiAuthoring.ts)（`collectUsedBlockIds`、`allocateUniqueId`、`adaptNodeForSchema`）
  - 新增纯函数展开与重映射模块：`packages/kdoc-editor/src/core/snippetCopy.ts`（并从 `packages/kdoc-editor/src/core/index.ts` 导出）
  - 编辑器句柄与菜单入口：[`packages/kdoc-editor/src/react/KdocEditor.tsx`](../../../packages/kdoc-editor/src/react/KdocEditor.tsx)、[`packages/kdoc-editor/src/core/extensions.ts`](../../../packages/kdoc-editor/src/core/extensions.ts)
  - 关联引用节点视图与样式：[`packages/kdoc-editor/src/core/kdocRefNodeViews.ts`](../../../packages/kdoc-editor/src/core/kdocRefNodeViews.ts)、[`packages/kdoc-editor/src/core/services.ts`](../../../packages/kdoc-editor/src/core/services.ts)、[`packages/kdoc-editor/src/core/styles.css`](../../../packages/kdoc-editor/src/core/styles.css)
  - 既有边界与菜单单测：[`packages/kdoc-editor/tests/boundary.test.ts`](../../../packages/kdoc-editor/tests/boundary.test.ts)、[`packages/kdoc-editor/tests/core/blockMenu.test.ts`](../../../packages/kdoc-editor/tests/core/blockMenu.test.ts)

## 非目标边界

- 不在本项实现 `SnippetPickerModal.tsx` 或改造 `DocumentEditor` / `FaqEditorView` / `SnippetEditorView` 业务页面（归 `P2-T097`）。
- 不放宽 `FAQ_ANSWER_RESTRICTION`（FAQ Schema 继续禁止 `snippetRef` 节点）。
- 不改动 `@docfabric/kdoc-renderer` 的 HTML 渲染输出。
- 完成本项后不得自动启动 `P2-T097`，须先自审并生成 `P2-T097` 交接文件后汇报。

## 下一会话可直接复制的启动提示词

```text
请严格遵守 AGENTS.md 与 docs/README.md 的分层阅读协议，执行任务 P2-T096（`kdoc-editor` 复用内容展开底座、块 ID 重映射与 `snippetRef` 解除关联能力）。

必读资料：
1. AGENTS.md 与 docs/README.md
2. docs/issues/registry.json 中 P2-T096 条目与 docs/issues/phase-2/P2-T096.md
3. docs/design/snippet-dual-mode-insertion-spec.md（§2、§3、§4.2、§5）与 docs/plans/snippet-dual-mode-insertion-plan.md
4. docs/issues/handoffs/P2-T096-next-session.md

执行要求：
- 先检查当前 git 状态与分支，保留工作区已有未提交修改，不得 reset 或覆盖其他任务文件；
- 认领 P2-T096（将 registry.json 与 Issue 状态更新为 In Progress）；
- 严守零后端 / 零契约 / 零 kdoc-renderer 变更边界，不放宽 FAQ_ANSWER_RESTRICTION；
- 完成实现与完备单测（含 ID/自引用锚点重映射、嵌套 snippetRef 单层保留、FAQ 受限块安全降级报告、单步 Undo/Redo、只读态隐藏解绑按钮）；
- 运行 `pnpm --filter @docfabric/kdoc-editor lint && pnpm --filter @docfabric/kdoc-editor test && pnpm --filter @docfabric/kdoc-editor build` 及 `pnpm --filter @docfabric/admin-web test` 验证零回归；
- 完成后按 Review → 自审 → Done 收尾，写齐 Execution Record、`docs/issues/evidence/P2-T096.md` 与 `docs/issues/handoffs/P2-T097-next-session.md`，保持 P2-T097 为 Ready 待授权，不要自动开始下一任务，也不要 push。
```

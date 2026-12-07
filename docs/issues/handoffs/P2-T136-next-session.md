# Next Session Handoff — `P2-T136`（DocFabric `admin-web` 回接：迁移 `@docfabric/kdoc-diff`、块式/传统切换与 UI 边界对齐）

## 1. 当前进度摘要

- **分支**：`codex/embeddable-editor-and-diff`（基于 `b44f26804e9ab708c023cb4062f8f0aaacf6fd7b`，含 `P2-T132`～`P2-T135` 全部本地未提交改动，未 push）。
- **前置任务状态**：
  - `P2-T132`：Done / `self_review_passed`（HTML↔KDoc 双向编解码器 + `KdocResourceAdapter` + `kdoc-renderer` 双轨图片）。
  - `P2-T133`：Done / `self_review_passed`（独立包 `@docfabric/kdoc-diff`，含 React / `mountKdocDiff` / `<kdoc-diff>` Shadow DOM / `styles.css`）。
  - `P2-T134`：Done / `self_review_passed`（`@docfabric/kdoc-editor` 拆分 `BlockEditorShell` 与 `ClassicEditorShell` + `ClassicToolbar`）。
  - `P2-T135`：Done / `self_review_passed`（去耦合 `@docfabric/ui` 与 Tailwind，交付自包含 `EditorPrimitives`、`valueFormat="kdoc" | "tiptap" | "html"`、`mountKdocEditor`、`KdocEditorElement` `<kdoc-editor>` Shadow DOM 与三类图片策略；根级 `validate-contracts` / `codegen:check` / `lint` / `test` / `build` 全部 exit `0`，[证据](../evidence/P2-T135.md)）。
- **下一可执行任务**：`P2-T136`（`Ready`，依赖 `P2-T133`、`P2-T135` 均已 Done）。

## 2. 关键代码与契约锚点

- **目标 Issue 与规格**：
  - [docs/issues/phase-2/P2-T136.md](../phase-2/P2-T136.md)
  - [docs/adr/ADR-066-classic-editor-embeddable-components-and-standalone-diff.md](../../adr/ADR-066-classic-editor-embeddable-components-and-standalone-diff.md) §D5
  - [docs/design/embeddable-editor-and-standalone-diff-spec.md](../../design/embeddable-editor-and-standalone-diff-spec.md) §8
- **`@docfabric/kdoc-diff` 对比包（迁移目标）**：
  - [packages/kdoc-diff/src/index.ts](../../../packages/kdoc-diff/src/index.ts)（`KdocDiffView` 与 `KdocDiffViewProps`）
  - [packages/kdoc-diff/package.json](../../../packages/kdoc-diff/package.json)（`./styles.css` 导出）
- **待回接的 `apps/admin-web` 入口**：
  - 6 大对比入口：`ContentReviewWorkbench.tsx`、`ContentConflictDialog.tsx`、`DocumentAiModal.tsx`、`VariantTranslationModal.tsx`、`ImportOverwriteModal.tsx` 及关联单测
  - 三类编辑器壳：`apps/admin-web/src/components/editor/DocumentEditor.tsx`、`apps/admin-web/src/components/faqs/FaqEditorView.tsx`、`apps/admin-web/src/components/snippets/SnippetEditorView.tsx`
  - 边界检查脚本：`apps/admin-web/scripts/check-ui-boundaries.mjs`、`apps/admin-web/package.json`

## 3. 非目标边界与硬约束

1. 保留工作区既有 `P2-T132`～`P2-T135` 全部改动，不得 reset / 清理，不要 `git push`。
2. 严禁修改 OpenAPI、Go 后端、`packages/kdoc-schema`、`apps/site-renderer` 或数据库迁移。
3. `apps/admin-web` 全站编辑器必须显式保持 `imageSourceMode: "asset-only"`，禁止放宽内部素材强制入库约束；保留 `@docfabric/kdoc-editor/react` 对 `KdocDiffView` 的向后兼容重导出，勿提前删除；业务组件继续 100% 遵守 `@docfabric/ui` 规范。
4. 跨系统全链路双轮联合验收剧本留待 [P2-T137](../phase-2/P2-T137.md)，不在本任务提前实施。

## 4. 下一会话启动提示词（可直接复制）

```text
请按 AGENTS.md 与 docs/README.md 的分层阅读协议，在分支 codex/embeddable-editor-and-diff 上认领并完成 P2-T136（DocFabric admin-web 回接：迁移 @docfabric/kdoc-diff、块式/传统切换与 UI 边界对齐）。

参考起点：
- 交接文件：docs/issues/handoffs/P2-T136-next-session.md
- 目标 Issue：docs/issues/phase-2/P2-T136.md
- 架构与规格：docs/adr/ADR-066-classic-editor-embeddable-components-and-standalone-diff.md §D5、docs/design/embeddable-editor-and-standalone-diff-spec.md §8

执行要求：
1. 确认处于分支 codex/embeddable-editor-and-diff，保留全部既有未提交改动，不要 push。
2. 在 apps/admin-web 接入 @docfabric/kdoc-diff（及其 styles.css），将全站 6 处对比入口（ContentReviewWorkbench / ContentConflictDialog / DocumentAiModal / VariantTranslationModal / ImportOverwriteModal 等）切换至 @docfabric/kdoc-diff（保留 kdoc-editor/react 向后兼容重导出）。
3. 为 DocumentEditor、FaqEditorView、SnippetEditorView 开放「块式 / 传统富文本」无损切换（classic-full 叠加既有 restriction + 本地偏好记忆，默认 block，切换不改脏状态、不破坏批注/AI/viewer/归档边界），并显式保持内部 imageSourceMode: "asset-only"。
4. 校准 check-ui-boundaries.mjs 对 packages/kdoc-diff 与自包含嵌入式原语的边界规则，补充回归测试（含 1440×900 / 390×844 × 明暗主题实测）；运行 node apps/admin-web/scripts/check-ui-boundaries.mjs、pnpm --filter @docfabric/admin-web lint/test/build、pnpm --filter @docfabric/kdoc-diff test、pnpm --filter @docfabric/kdoc-editor test 及根级 validate-contracts / codegen:check / lint / test / build（前置 PATH="/Users/xiaogang/.go/go1.25.5/bin:$PATH"，全 exit 0）；完成自审并更新 Execution Record、evidence/P2-T136.md、registry.json、phase-2/README.md、STATUS.md 与 P2-T137 handoff（不自动开工 P2-T137）。
```

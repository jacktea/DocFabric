# P2-E29 Closeout Handoff — 传统富文本模式、可嵌入编辑器与独立文档对比组件

## 1. 当前进度摘要

- **批次状态**：`P2-E29`（`P2-T132`～`P2-T137`）六项全部 **Done / self_review_passed**（自审，无独立第二执行者），批次已收口。
- **分支 / 基线**：`codex/embeddable-editor-and-diff`，基线 `16a9dcd4`（保留 `P2-T132`～`P2-T136` 全部本地提交与 `P2-T137` 工作区改动；**未 push**，是否推送/合并 `main` 由用户单独授权）。
- **契约冻结**：OpenAPI `0.95.0` / `266` 操作、迁移 `0002` / `140` 表、KDoc V1 Core Schema（`image.attrs.assetId` 必填、`additionalProperties:false`）零破坏。
- **收口验收**（[证据](../evidence/P2-T137.md)）：
  - 独立外部宿主（零 Tailwind / 零 `@docfabric/ui` + 冲突全局 CSS）S1～S4：React、`mountKdocEditor`、`<kdoc-editor>` Shadow DOM、React、`mountKdocDiff`、`<kdoc-diff>` 三形态；HTML/KDoc/Tiptap 输入、经典工具栏、三类图片策略、完整/单屏 Diff、1440/390 × 明暗、axe 0。
  - 一次性真实隔离全栈（PostgreSQL + RustFS + Meilisearch + 真实 Go Core/Worker + built `admin-web` + site-renderer）S5～S6：块式↔传统无损切换与偏好、Document/FAQ/Snippet 约束、批注/AI/viewer/归档、asset-only/SSRF、全站对比入口、Publication 与 site-renderer、契约冻结。
  - **连续两轮**：每轮 `33` checks，合计 `66` checks；`0` fail / `0` unverified / `0` pageerror / `axe` `0` critical·serious；`P2-T137-report.json` `passed: true`。
  - 根级九项门禁全部 exit `0`（`validate-contracts`、`codegen:check`、`db:smoke`、`db:constraints`、`core:integration`、`worker:smoke`、`lint`、`test`、`build`）。
- **验收暴露并修复**：编辑态 `.kdoc-table-scroll` 丢失 `tabindex="0"`（`P2-T131` 曾修复，后续 `50cb9154` 改造时移除），已恢复并更新 `spacingParity.test.ts`；`@docfabric/kdoc-editor` `272/272` 单测通过。

## 2. 关键代码、契约与证据锚点

- **ADR / Spec / Plan**：
  - [ADR-066](../../adr/ADR-066-classic-editor-embeddable-components-and-standalone-diff.md)
  - [功能规格](../../design/embeddable-editor-and-standalone-diff-spec.md)（状态已更新为 Implemented）
  - [实施计划](../../plans/embeddable-editor-and-diff-plan.md)（状态已更新为 Implemented）
- **独立包入口**：
  - `@docfabric/kdoc-editor`：[`index.ts`](../../../packages/kdoc-editor/src/index.ts)、[`vanilla/index.ts`](../../../packages/kdoc-editor/src/vanilla/index.ts)、[`web-component/index.ts`](../../../packages/kdoc-editor/src/web-component/index.ts)、[`core/valueCodec.ts`](../../../packages/kdoc-editor/src/core/valueCodec.ts)、[`core/htmlCodec`（经 kdoc-renderer 重导出）](../../../packages/kdoc-renderer/src/htmlCodec.ts)
  - `@docfabric/kdoc-diff`：[`index.ts`](../../../packages/kdoc-diff/src/index.ts)、[`core/index.ts`](../../../packages/kdoc-diff/src/core/index.ts)、[`vanilla/index.ts`](../../../packages/kdoc-diff/src/vanilla/index.ts)、[`web-component/index.ts`](../../../packages/kdoc-diff/src/web-component/index.ts)、[`styles.css`](../../../packages/kdoc-diff/src/styles.css)
  - 资源适配器：[`packages/kdoc-renderer/src/resourceAdapter.ts`](../../../packages/kdoc-renderer/src/resourceAdapter.ts)
- **管理端回接**：
  - [`EditorVariantToggle.tsx`](../../../apps/admin-web/src/components/editor/EditorVariantToggle.tsx)、[`DocumentEditor.tsx`](../../../apps/admin-web/src/components/editor/DocumentEditor.tsx)、[`FaqEditorView.tsx`](../../../apps/admin-web/src/components/faqs/FaqEditorView.tsx)、[`SnippetEditorView.tsx`](../../../apps/admin-web/src/components/snippets/SnippetEditorView.tsx)
  - 6 处对比入口：`ContentReviewWorkbench`、`ContentConflictDialog`、`DocumentAiModal`、`VariantTranslationModal`、`ImportOverwriteModal` + FAQ/Snippet 审校复用 `ContentReviewWorkbench`
  - [`check-ui-boundaries.mjs`](../../../apps/admin-web/scripts/check-ui-boundaries.mjs)
- **验收与证据**：
  - [`P2-T137-acceptance.mjs`](../evidence/P2-T137-acceptance.mjs)、[`P2-T137-host.tsx`](../evidence/P2-T137-host.tsx)、[`P2-T137-report.json`](../evidence/P2-T137-report.json)、[`P2-T137.md`](../evidence/P2-T137.md)
  - 截图：`docs/issues/evidence/screenshots/P2-T137/run-round-1/`、`run-round-2/`

## 3. 非目标边界与硬约束

1. **未 push / 未合并**：保留本地分支全部提交与工作区改动；推送 `origin` 或合并 `main` 需用户明确授权。
2. **不重开已完成架构**：`P2-T132`～`P2-T137` 已收口；不得借后续任务重写包边界、契约或 `admin-web` 集成方式。
3. **契约冻结**：任何后续改动仍须保持 OpenAPI `0.95.0` / `266` 操作、迁移 `0002` / `140` 表与 KDoc V1 `assetId` 强约束；如确需变更，必须走独立 ADR/契约任务，不得在验收/收尾任务中顺手修改。
4. **Non-goals 延续**：未实现公网/私有 npm 自动发版流水线、Vue/Angular/Svelte 官方封装与 Yjs 实时协同（`P9-E01` 保持 Deferred）。
5. **下一次任务选择**：仓库当前 **无 Ready / Planned Issue**；不得自动开始新任务，需用户明确调度并先立项/授权。

## 4. 后续候选（均需用户授权，当前未立项）

1. **Phase 9 `P9-E01` Yjs 实时协同**：Phase 9 整体 Deferred；启动前需重新评估与 `@docfabric/kdoc-editor` 双模式/Shadow DOM 的协同模型。
2. **独立 npm 发布流水线**：`P2-E29` 仅完成 monorepo 构建与外部宿主实测；发布至公共/私有 registry 需新增发布任务（版本策略、包私有/公开、token 管理）。
3. **Vue/Svelte/Angular 薄包装**：当前以 `./vanilla` 与 `./web-component` 覆盖非 React 生态；如需官方封装，另立 Issue。
4. **验收脚本常态化**：可将 `P2-T137-acceptance.mjs` 接入 CI 夜间任务（需 Docker、Chromium、typst 与较长预算）；当前仅本地可复现。

## 5. 下一会话启动提示词（可直接复制）

```text
请先按 AGENTS.md 与 docs/README.md 的分层阅读协议加载资料，并阅读：
- docs/issues/registry.json（当前无 Ready / Planned Issue；P2-E29 已收口）
- STATUS.md（Current Stage / Phase Status / Immediate Next Steps / Risks）
- docs/issues/evidence/P2-T137.md 与 docs/issues/handoffs/P2-E29-closeout-next-session.md

当前分支为 codex/embeddable-editor-and-diff（本地未 push），P2-T132～P2-T137 全部 Done / self_review_passed，P2-E29 已收口；请保留全部既有改动，不要 push、不要合并 main、不要自动开始新任务。

本轮请等待我的明确调度：若我要求启动下一项工作，请先在 registry 中立项/认领（默认 codex/ 分支前缀），确认依赖与门禁后再执行；候选方向为 Phase 9 P9-E01（Yjs 实时协同，当前 Deferred）、独立 npm 发布流水线或 Vue/Svelte 薄包装，均需我明确授权。
```

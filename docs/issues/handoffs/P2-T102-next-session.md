# P2-T102 Handoff — next candidate

- 生成时间：2026-11-28
- 基线分支与提交：`codex/admin-workspace-layout` @ `db1eea44`（叠加已验收完成的 `P2-T099`、`P2-T100`、`P2-T101` 工作区改动，未 push）
- 下一待执行任务：**[`P2-T102`](../phase-2/P2-T102.md)**（文档差异对比重构真实栈端到端验收：富组件/三视图/全屏/6 入口 + Chromium/axe），当前在 [registry.json](../registry.json) 处于 **`Ready`** 状态，等待新会话用户授权启动

## 1. 当前进度摘要

- **`P2-T099`～`P2-T101` 全部已完成（`Done / self_review_passed`）**：
  - `P2-T099`：结构化 KDoc Diff 核心引擎（[`diff.ts`](../../../packages/kdoc-editor/src/core/diff.ts)）与规范 Markdown 序列化/源码 Git Diff（[`kdocToMarkdown.ts`](../../../packages/kdoc-editor/src/core/kdocToMarkdown.ts)）。
  - `P2-T100`：纯 TS 安全渲染层（[`diffRender.ts`](../../../packages/kdoc-editor/src/core/diffRender.ts)）与共享多视图组件（[`KdocDiffView.tsx`](../../../packages/kdoc-editor/src/react/chrome/KdocDiffView.tsx)、[`styles.css`](../../../packages/kdoc-editor/src/core/styles.css)）。
  - `P2-T101`（证据：[`docs/issues/evidence/P2-T101.md`](../evidence/P2-T101.md)）：
    - `RevisionReview.tsx` 已废弃旧卡片 diff，全面接入 `KdocDiffView`（融合/并排/源码/`headerExtraViews`「只读全文」，保留 `view=full` 深链与 `highlightBlockId`/`highlightInlineTarget` 高亮），顶部 H1 呈现标题内联 Diff 与 `audience` 变更胶囊，接入 `createPreviewHost` 与 `LayoutPreferenceProvider.zenMode` 真·专注全屏（`Cmd/Ctrl+Shift+F` / 按钮 / `Esc` 分层退出 / 顶部「审校处置」+ 右侧 `Sheet` 抽屉不丢批注）。
    - 其余 5 个对比入口全面升级：`DraftComparison.tsx`（`defaultViewMode="split"` + `previewHost`）、`DocumentAiModal.tsx`（`defaultViewMode="unified"` + `enableSimilarityMatch` + `previewHost`）、`VariantTranslationModal.tsx`（`defaultViewMode="split"` + `previewHost`）、`FaqEditorView.tsx`（3 处 `defaultViewMode="unified"` + `previewHost`）、`SnippetEditorView.tsx`（2 处 `defaultViewMode="unified"` + `previewHost`）。
    - `apps/admin-web/src/index.css` 已扩展深色主题 KDoc token 桥接；`KdocDiffView.tsx` 已补齐受控全屏（`.kdoc-diff-host-fullscreen`）与外部浮层（`Sheet`/`Select`）优先响应 `Esc` 的分层守卫。
  - 验证基线：`check-ui-boundaries.mjs` exit `0`（181 TSX）；`@docfabric/kdoc-editor` lint `0` / test `130/130` / build `0`；`@docfabric/admin-web` lint `0` / test `663/663` / build `0`。
- **契约事实不变**：OpenAPI `0.86.0` / 230 operations / 65 迁移 / 132 表；零后端 / 零 Schema / 零 `kdoc-renderer` / 零 `site-renderer` 变更。

## 2. 关键设计与代码锚点

- **Spec、计划与参考验收脚手架**：
  - [document-diff-redesign-spec.md](../../design/document-diff-redesign-spec.md)（全 19 类块、三视图、全屏专注、无障碍与双主题红线）
  - [document-diff-redesign-plan.md](../../plans/document-diff-redesign-plan.md)
  - 参考脚手架：[docs/issues/evidence/P2-T098-acceptance.mjs](../evidence/P2-T098-acceptance.mjs)、[docs/issues/evidence/P2-T095-layout-report.json](../evidence/P2-T095-layout-report.json)
- **6 大已接入对比入口锚点**：
  1. `apps/admin-web/src/components/editor/RevisionReview.tsx`（`data-testid="revision-zen-bar"`、`data-testid="revision-review-drawer-toggle"`、`data-testid="revision-review-drawer"`、`data-testid="revision-title-diff"`、`data-testid="revision-audience-diff"`）
  2. `apps/admin-web/src/components/editor/DraftComparison.tsx`（`defaultViewMode="split"`）
  3. `apps/admin-web/src/components/editor/DocumentAiModal.tsx`（`defaultViewMode="unified"` + `enableSimilarityMatch`）
  4. `apps/admin-web/src/components/editor/VariantTranslationModal.tsx`（`defaultViewMode="split"`）
  5. `apps/admin-web/src/components/faqs/FaqEditorView.tsx`（3 处 `defaultViewMode="unified"`）
  6. `apps/admin-web/src/components/snippets/SnippetEditorView.tsx`（2 处 `defaultViewMode="unified"`）
- **批次收口需同步的文档**：
  - `docs/design/document-diff-redesign-spec.md`、`docs/plans/document-diff-redesign-plan.md`、`docs/issues/phase-2/README.md`、`docs/issues/DEPENDENCIES.md`、`docs/issues/registry.json`、`STATUS.md`、[`docs/issues/handoffs/P2-E23-closeout-next-session.md`](../handoffs/P2-E23-closeout-next-session.md)。

## 3. 非目标边界（Non-goals for P2-T102）

- 不重开 Phase 0～8 历史 Gate，不改写 `P8-EXIT` V1 发布就绪独立评估口径。
- 不修改 `api/openapi.yaml`、`packages/kdoc-schema/`、`packages/publication-schema/`、`packages/kdoc-renderer/`、`backend/`、`apps/site-renderer/`（若验收暴露纯前端/UI 缺陷可原地修复并补齐回归单测后重跑）。
- 不向远端 `push`、不自行合并分支。

## 4. 可直接复制使用的下一会话启动提示词

```text
请严格遵守 AGENTS.md 与 docs/README.md 的分层阅读协议，按 L0→L2 顺序加载：
1. docs/issues/registry.json（确认 P2-T102 为 Ready 且前置依赖 P2-T101 已 Done）
2. docs/issues/phase-2/P2-T102.md 与 docs/issues/handoffs/P2-T102-next-session.md
3. docs/design/document-diff-redesign-spec.md、docs/plans/document-diff-redesign-plan.md
4. 参考验收脚手架 docs/issues/evidence/P2-T098-acceptance.mjs

任务目标：在当前分支（codex/admin-workspace-layout）正式认领并完成 P2-T102「文档差异对比重构真实栈端到端验收（富组件/三视图/全屏/6 入口 + Chromium/axe）」，并完成 P2-E23 批次收口。

执行要求：
1. 开始前将 docs/issues/registry.json 与 docs/issues/phase-2/P2-T102.md 状态更新为 In Progress 并登记 Owner 与基线；
2. 编写并运行真实隔离栈（PostgreSQL + RustFS + Go Core + 生产构建 admin-web）+ Chromium + @axe-core/playwright 验收脚本 `docs/issues/evidence/P2-T102-acceptance.mjs`，输出机读报告 `docs/issues/evidence/P2-T102-report.json`；
   - 覆盖富组件与表格 Diff（常规增删行/改格/增删列/长表折叠、合并单元格结构重构双表兜底、codeBlock Git Diff、列表/待办 ☐→☑、details 变更自动展开、tabs 变更页签与展开全部、图片换图/属性胶囊、纯格式变更语义胶囊零原始 JSON、删除块原位与 H1~H3 锚点、大纲与 ↑/↓ / j/k 步进）；
   - 覆盖三视图（融合/并排对齐无错位/源码 Markdown Git Diff/只读全文）、RevisionReview 真·专注全屏（Cmd/Ctrl+Shift+F / Esc / 右侧审校处置 Sheet 抽屉批注与提交批准/退回）及弹窗内置全屏分层 Esc；
   - 覆盖全站 6 大对比入口（RevisionReview、DraftComparison、DocumentAiModal、VariantTranslationModal、FaqEditorView、SnippetEditorView）及已冻结业务/权限红线；
   - 覆盖 1440×900 / 1280×800 / 390×844（含 <768px 自动安全降级）× light / dark 双主题：0 溢出、0 pageerror、@axe-core/playwright 0 违规；
   - 连续两轮全部 PASS（若发现缺陷须修复源码、补齐回归单测并重跑两轮）；
3. 核对 P2-E23 零后端/零契约/零 kdoc-renderer 边界，运行根级全量门禁：`pnpm validate-contracts && pnpm codegen:check && pnpm lint && pnpm test && pnpm build` 全 exit 0；
4. 按 Review → 自审 → Done 收口，写入 docs/issues/evidence/P2-T102.md，同步 P2-E23 批次收口文档（spec、plan、phase-2/README.md、DEPENDENCIES.md、registry.json、STATUS.md）与 `docs/issues/handoffs/P2-E23-closeout-next-session.md`（不 push）。
```

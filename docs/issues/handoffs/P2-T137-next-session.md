# Next Session Handoff — `P2-T137`（传统富文本模式、可嵌入编辑器与独立文档对比全链路联合验收与批次收口）

## 1. 当前进度摘要

- **分支**：`codex/embeddable-editor-and-diff`（基于 `b44f26804e9ab708c023cb4062f8f0aaacf6fd7b`，含 `P2-T132`～`P2-T136` 全部本地未提交改动，未 push）。
- **前置任务状态**：
  - `P2-T132`：Done / `self_review_passed`（HTML↔KDoc 双向编解码器 + `KdocResourceAdapter` + `kdoc-renderer` 双轨图片）。
  - `P2-T133`：Done / `self_review_passed`（独立包 `@docfabric/kdoc-diff`，含 React / `mountKdocDiff` / `<kdoc-diff>` Shadow DOM / `styles.css`）。
  - `P2-T134`：Done / `self_review_passed`（`@docfabric/kdoc-editor` 拆分 `BlockEditorShell` 与 `ClassicEditorShell` + `ClassicToolbar`）。
  - `P2-T135`：Done / `self_review_passed`（去耦合 `@docfabric/ui` 与 Tailwind，交付自包含 `EditorPrimitives`、`valueFormat="kdoc" | "tiptap" | "html"`、`mountKdocEditor`、`KdocEditorElement` `<kdoc-editor>` Shadow DOM 与三类图片策略）。
  - `P2-T136`：Done / `self_review_passed`（`apps/admin-web` 全站 6 处对比入口切换至 `@docfabric/kdoc-diff`、Document / FAQ / Snippet 开放「块式 / 传统富文本」无损切换 + `docfabric.admin.editorVariant.v1` + 强制 `imageSourceMode="asset-only"`、`check-ui-boundaries.mjs` 校准、18/18 Chromium+axe 实测与全量根门禁全绿，[证据](../evidence/P2-T136.md)）。
- **下一可执行任务**：`P2-T137`（`Ready`，依赖 `P2-T136` 已 Done）。

## 2. 关键代码与契约锚点

- **目标 Issue 与规格**：
  - [docs/issues/phase-2/P2-T137.md](../phase-2/P2-T137.md)
  - [docs/adr/ADR-066-classic-editor-embeddable-components-and-standalone-diff.md](../../adr/ADR-066-classic-editor-embeddable-components-and-standalone-diff.md)
  - [docs/design/embeddable-editor-and-standalone-diff-spec.md](../../design/embeddable-editor-and-standalone-diff-spec.md)
  - [docs/plans/embeddable-editor-and-diff-plan.md](../../plans/embeddable-editor-and-diff-plan.md)
- **核心交付入口**：
  - 独立编辑器跨框架入口：[packages/kdoc-editor/src/index.ts](../../../packages/kdoc-editor/src/index.ts)、[packages/kdoc-editor/src/vanilla/index.ts](../../../packages/kdoc-editor/src/vanilla/index.ts)、[packages/kdoc-editor/src/web-component/index.ts](../../../packages/kdoc-editor/src/web-component/index.ts)、[packages/kdoc-editor/src/core/valueCodec.ts](../../../packages/kdoc-editor/src/core/valueCodec.ts)
  - 独立 Diff 跨框架入口：[packages/kdoc-diff/src/index.ts](../../../packages/kdoc-diff/src/index.ts)、[packages/kdoc-diff/src/vanilla/index.ts](../../../packages/kdoc-diff/src/vanilla/index.ts)、[packages/kdoc-diff/src/web-component/index.ts](../../../packages/kdoc-diff/src/web-component/index.ts)、[packages/kdoc-diff/src/styles.css](../../../packages/kdoc-diff/src/styles.css)
  - 管理端回接与边界检查：[apps/admin-web/src/components/editor/EditorVariantToggle.tsx](../../../apps/admin-web/src/components/editor/EditorVariantToggle.tsx)、[DocumentEditor.tsx](../../../apps/admin-web/src/components/editor/DocumentEditor.tsx)、[FaqEditorView.tsx](../../../apps/admin-web/src/components/faqs/FaqEditorView.tsx)、[SnippetEditorView.tsx](../../../apps/admin-web/src/components/snippets/SnippetEditorView.tsx)、[apps/admin-web/scripts/check-ui-boundaries.mjs](../../../apps/admin-web/scripts/check-ui-boundaries.mjs)

## 3. 非目标边界与硬约束

1. 保留工作区既有 `P2-T132`～`P2-T136` 全部改动，不得 reset / 清理；是否 `git push` 或合并 `main` 由用户单独授权。
2. 严禁更改已冻结契约：OpenAPI `0.95.0`（266 操作）、`backend/migrations/0001`～`0002`（140 表）与 `packages/kdoc-schema/schema.json` 保持零破坏。
3. 本任务只执行**独立真实隔离全栈双轮联合验收、跨框架浏览器实测、验收暴露缺陷修复及 `P2-E29` 批次收口**；不得借机重写已完成架构或扩充范围外新功能。
4. 验收严格执行真实隔离栈（一次性 PostgreSQL + RustFS + Meilisearch + 真实 Go Core/Worker + `apps/admin-web` build + `apps/site-renderer` + Chromium/`@axe-core/playwright`），连续两轮（Round 1 + Round 2）全绿且 0 unverified / 0 fail / 0 `pageerror` / axe 0 critical·serious 后方可收口；过程中如修复真实缺陷，必须补齐回归测试后重新从 Round 1 起连续两轮通过。

## 4. 下一会话启动提示词（可直接复制）

```text
请按 AGENTS.md 与 docs/README.md 的分层阅读协议，在分支 codex/embeddable-editor-and-diff 上认领并完成 P2-T137（传统富文本模式、可嵌入编辑器与独立文档对比全链路联合验收与批次收口）。

参考起点：
- 交接文件：docs/issues/handoffs/P2-T137-next-session.md
- 目标 Issue：docs/issues/phase-2/P2-T137.md
- 架构与规格：docs/adr/ADR-066-classic-editor-embeddable-components-and-standalone-diff.md、docs/design/embeddable-editor-and-standalone-diff-spec.md、docs/plans/embeddable-editor-and-diff-plan.md

执行要求：
1. 确认处于分支 codex/embeddable-editor-and-diff，保留全部既有未提交改动，不要擅自 push。
2. 编写并执行隔离全栈双轮联合验收剧本（docs/issues/evidence/P2-T137-acceptance.mjs 与机读报告 docs/issues/evidence/P2-T137-report.json）：
   - 搭建零 Tailwind / 零 @docfabric/ui 的独立宿主演示页面，在真实 Chromium（1440×900 & 390×844 × 明暗主题 + @axe-core/playwright）实测 @docfabric/kdoc-editor 与 @docfabric/kdoc-diff 的 React、./vanilla（mountKdocEditor / mountKdocDiff）与 ./web-component（<kdoc-editor> / <kdoc-diff> Open Shadow DOM，含焦点圈禁与样式隔离）全形态，覆盖 HTML/KDoc/Tiptap 输入、经典富文本工具栏、三类图片策略（外链 URL / Base64 / 宿主上传）与完整/单屏 Diff。
   - 启动一次性真实隔离栈（PostgreSQL + RustFS + Meilisearch + 真实 Go Core + Worker + built admin-web + site-renderer），实测 admin-web 内「块式 ↔ 传统富文本」无损切换、偏好记忆、Document/FAQ/Snippet 约束隔离、批注/AI/viewer/归档边界、asset-only 强制、HTML 导入（含外链图片 SSRF 降级）/ 导出往返、KdocDiffView 全站 6 大对比入口、Publication 构建与 site-renderer 双轨渲染兼容。
   - 若验收暴露真实产品或样式/无障碍缺陷，定位并修复后补齐回归测试，从 Round 1 重新连续跑满 2 轮（Round 1 + Round 2 全部 PASS / 0 unverified / 0 pageerror / axe 0 critical·serious）。
3. 运行根级 validate-contracts、codegen:check、lint、test、build 及 core:integration（前置 PATH="/Users/xiaogang/.go/go1.25.5/bin:$PATH"，全 exit 0）。
4. 完成自审并更新 P2-T137.md Execution Record、evidence/P2-T137.md、registry.json、phase-2/README.md、STATUS.md 与 P2-E29 批次收口交接文件（docs/issues/handoffs/P2-E29-closeout-next-session.md）。
```

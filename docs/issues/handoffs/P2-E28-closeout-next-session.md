# Next Session Handoff — P2-E28 批次收口（嵌套容器块交互闭环、规则约束与全链路导出治理）

- 交接生成时间：2026-12-06
- 当前分支：`codex/nested-container-blocks`
- 批次状态：`P2-E28` 已完成收口；`P2-T127`～`P2-T131` 全部 `Done` / `self_review_passed`
- 收口证据：[`P2-T131.md`](../evidence/P2-T131.md) · 机读报告 [`P2-T131-report.json`](../evidence/P2-T131-report.json) · 验收脚本 [`P2-T131-acceptance.mjs`](../evidence/P2-T131-acceptance.mjs)
- 本批次未合并、未 push：等待用户调度（分支合并/推送，或启动下一方向如 **P1 传统富文本模式与可嵌入组件** 立项）

## 1. 当前进度摘要

- `P2-T127`（[证据](../evidence/P2-T127.md)）：完成 `packages/kdoc-schema/fixtures/` 127 项共享正反矩阵与 TS / Tiptap / Go 三端同构写时语义校验（`nested_table`、`nested_tabs`、`max_nesting_depth <= 3` 且列表不计入深度，`ValidateIntegrity` 保持历史快照兼容）。
- `P2-T128`（[证据](../evidence/P2-T128.md)）：完成 `@docfabric/kdoc-editor` 零 DOM `nestingPolicy.ts`、任意深度插删/保底删表与单步撤销、粘贴/拖放/片段防线、容器内双轨 `+` / 手柄组件 `NestedBlockHandles.tsx` 与视图锚点高亮。
- `P2-T129`（[证据](../evidence/P2-T129.md)）：完成 `domVisibility.ts` 统一可见性守卫、`DetailsNodeView` / `TabsNodeView` 折叠切页浮层零泄露、容器内表格外置手柄/防碰撞、直接子代 Tabs 作用域、`.kdoc-table-scroll` 键盘可达性与浏览器全矩阵回归。
- `P2-T130`（[证据](../evidence/P2-T130.md)）：完成跨格式共享嵌套矩阵 `nestedfixture`、统一导入展平 `NormalizeKDocNesting`、DOCX `availWidthTwips` + `<w:tc>` 尾 `<w:p/>` + 嵌套表展平、Typst `inTableCell` + `#df-nested-media` + 离线多页长表、Markdown 对齐与 ZIP 往返、EPUB 嵌套 CSS 与合法 XHTML。
- `P2-T131`（[证据](../evidence/P2-T131.md)）：在一次性真实隔离全栈（PG 17.2 + RustFS + Meilisearch + 真实 `docfabric-server` + 离线 Typst `docfabric-worker` + 多站点 `docfabric-renderer` + Playwright Chromium / axe）连续两轮全绿验收（`18/18 checks` PASS / 0 fail / 0 unverified / 0 `pageerror` / axe 0 critical·serious），完成根级全量九项门禁（`validate-contracts`、`codegen:check`、`db:smoke`、`db:constraints`、`core:integration`、`worker:smoke`、`lint`、`test`、`build` 全部 `exit 0`）。
- `P2-T131` 验收暴露并修复 2 处真实缺陷（均附回归用例）：
  1. 单元格内粘贴嵌套表格通过 `prosemirror-tables` `tableEditing().props.handlePaste` 绕过防线 → 新增 `sanitizeTablePasteSlice` 并包装 `tableEditingPlugin()` `handlePaste`（+ UI 边界白名单登记）；
  2. 编辑器 `.kdoc-table-scroll` 缺少 `tabindex="0"` 触发移动视口 axe `scrollable-region-focusable` (`serious`) → 补齐 `tabindex: "0"` 与渲染单测。

## 2. 关键代码与契约锚点

- 架构决策与规格计划：[ADR-065](../../adr/ADR-065-nested-container-blocks-authoring-and-export.md) · [Spec](../../design/nested-container-blocks-spec.md) · [实施计划](../../plans/nested-container-blocks-plan.md)
- 收口任务与验收脚本：[`P2-T131.md`](../phase-2/P2-T131.md) · [`P2-T131-acceptance.mjs`](../evidence/P2-T131-acceptance.mjs) · [`P2-T131-report.json`](../evidence/P2-T131-report.json)
- 写时约束与策略内核：[`backend/internal/kdoc/validate.go`](../../../backend/internal/kdoc/validate.go) · [`packages/kdoc-editor/src/core/nestingPolicy.ts`](../../../packages/kdoc-editor/src/core/nestingPolicy.ts) · [`packages/kdoc-editor/src/core/tableCommands.ts`](../../../packages/kdoc-editor/src/core/tableCommands.ts) · [`packages/kdoc-editor/src/core/extensions.ts`](../../../packages/kdoc-editor/src/core/extensions.ts) · [`apps/admin-web/scripts/check-ui-boundaries.mjs`](../../../apps/admin-web/scripts/check-ui-boundaries.mjs)
- 浮层与样式作用域：[`packages/kdoc-editor/src/core/domVisibility.ts`](../../../packages/kdoc-editor/src/core/domVisibility.ts) · [`packages/kdoc-editor/src/react/chrome/NestedBlockHandles.tsx`](../../../packages/kdoc-editor/src/react/chrome/NestedBlockHandles.tsx) · [`packages/kdoc-renderer/src/styles.ts`](../../../packages/kdoc-renderer/src/styles.ts)
- 全格式导出与导入展平：[`backend/internal/transfer/normalize.go`](../../../backend/internal/transfer/normalize.go) · [`backend/internal/transfer/docx/`](../../../backend/internal/transfer/docx/) · [`backend/internal/transfer/typst/`](../../../backend/internal/transfer/typst/) · [`backend/internal/transfer/markdown/`](../../../backend/internal/transfer/markdown/) · [`backend/internal/transfer/epub/`](../../../backend/internal/transfer/epub/)

## 3. 非目标与重要约束

- `P2-E28` 已收口；零 OpenAPI 变更（保持 `0.95.0` / `266` 操作）、零数据库迁移变更（保持 `0002_drawings` / `140` 表）。
- 后续扩展工作归口 [ADR-065 §D4](../../adr/ADR-065-nested-container-blocks-authoring-and-export.md) 列明的 **P1 方向（传统富文本模式与可嵌入组件）**（如 `prosemirror-tables` 表尾拖拽手势、自由宽度缩放以及更多可嵌入组件的扩展能力）；不得私自突破已冻结的 `nested_table` / `nested_tabs` / `max_nesting_depth <= 3` 约束，若变更需先走新批次 ADR/Spec 评审。
- Go 命令执行约定：`PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH" GOTOOLCHAIN=local`。
- 分支合并或推送（`git push`）需先经用户明确授权。

## 4. 下一会话可直接复制的启动提示词

```text
请按 AGENTS.md 与 docs/README.md 的分层阅读协议加载上下文：
1. docs/issues/registry.json（确认 P2-E28 的 P2-T127～P2-T131 均为 Done）；
2. docs/issues/evidence/P2-T131.md 与 docs/issues/handoffs/P2-E28-closeout-next-session.md；
3. docs/adr/ADR-065-nested-container-blocks-authoring-and-export.md、docs/design/nested-container-blocks-spec.md、docs/plans/nested-container-blocks-plan.md。

当前分支为 codex/nested-container-blocks，P2-E28 已收口并在本地提交（未合并、未 push）。请先检查 git status 与提交历史，保留全部已有交付；不要自行启动未授权任务。若用户指令合并/推送分支，请先核对双轮联合验收与根级九项门禁实证后执行；若用户指令启动「P1 传统富文本模式与可嵌入组件」立项规划，请结合 ADR-065 §D4 遗留规划先与用户对齐边界（/grill-me 或 /plan）再落盘 ADR / Spec / 实施计划与 Issue 拆分。
```

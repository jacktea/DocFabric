# P2-T134 Next Session Handoff — `@docfabric/kdoc-editor` 传统富文本模式（`ClassicToolbar` / `ClassicEditorShell` 与能力预设）

## 1. 当前进度摘要

- **当前分支**：`codex/embeddable-editor-and-diff`（本地保留 `P2-T132` 与 `P2-T133` 全部交付改动，**未 push**）
- **基线提交**：`b44f26804e9ab708c023cb4062f8f0aaacf6fd7b`
- **前置任务状态**：
  - `P2-T132`（`Done` / `self_review_passed`）：已在 `@docfabric/kdoc-renderer` 落地 `htmlToKdoc` / `kdocToHtml` / `kdocToHtmlAsync`、9 类 `KdocHtmlImportWarning`、P2-E28 嵌套规则归一化、统一 `KdocResourceAdapter`（宿主上传 / 外部 URL / Base64 三策略工厂与 `createResourceAdapterFromPreviewHost`）及 `@docfabric/kdoc-editor` 双轨图片支持（[P2-T132.md](../evidence/P2-T132.md)）。
  - `P2-T133`（`Done` / `self_review_passed`）：已完成 `@docfabric/kdoc-diff` 独立包（`./core`、`.` React、`./vanilla` `mountKdocDiff`、`./web-component` `<kdoc-diff>` Shadow DOM、`./styles.css`）、`normalizeDiffInput(kdoc | tiptap | html)` 与 `KdocResourceAdapter` 集成，并在 `@docfabric/kdoc-editor` 保留薄重导出（[P2-T133.md](../evidence/P2-T133.md)）。
- **下一步目标**：`P2-T134` 已标记为 `Ready`（等待用户明确调度授权后才开始执行），目标为在 `@docfabric/kdoc-editor` 落地传统富文本模式（`ClassicToolbar` / `ClassicEditorShell` / `BlockEditorShell`、`variant="block" | "classic"`、`preset="classic-standard" | "classic-full"`）。

## 2. 核心设计、代码与契约锚点

- **Issue 规格**：[P2-T134.md](../phase-2/P2-T134.md)
- **架构与产品规格**：
  - [ADR-066 §D2（双模式复用内核 + 独立 Shell 与 Toolbar Preset）](../../adr/ADR-066-classic-editor-embeddable-components-and-standalone-diff.md)
  - [embeddable-editor-and-standalone-diff-spec.md §5（传统富文本模式规格）](../../design/embeddable-editor-and-standalone-diff-spec.md)
  - [embeddable-editor-and-diff-plan.md](../../plans/embeddable-editor-and-diff-plan.md)
- **关键代码锚点**：
  - 编辑器入口与现有块式组件：`packages/kdoc-editor/src/react/KdocEditor.tsx`、`packages/kdoc-editor/src/react/index.ts`、`packages/kdoc-editor/src/index.ts`
  - 编辑内核与命令能力：`packages/kdoc-editor/src/core/index.ts`、`packages/kdoc-editor/src/core/extensions.ts`、`packages/kdoc-editor/src/core/nestingPolicy.ts`、`packages/kdoc-editor/src/core/blockInsert.ts`、`packages/kdoc-editor/src/core/blockTransform.ts`、`packages/kdoc-editor/src/core/blockFormat.ts`、`packages/kdoc-editor/src/core/tableCommands.ts`、`packages/kdoc-editor/src/core/services.ts`
  - 样式与主题变量：`packages/kdoc-editor/src/core/styles.css`、`packages/kdoc-editor/src/core/theme.css`
  - 现有测试基准：`packages/kdoc-editor/tests/`（当前 `249` 条单测全绿，含 `dualTrackImage.test.ts`）

## 3. 非目标边界（P2-T134 不得越界）

1. **不得修改 `apps/admin-web` 业务页面**：`apps/admin-web` 的「块式 / 传统富文本」布局切换与 6 处对比入口回接属于 `P2-T136`，`P2-T134` 不得提前修改宿主页面（保持 `variant` 默认 `"block"` 零破坏）。
2. **不得提前实现 `P2-T135` 跨框架入口与 Web Component**：`mountKdocEditor`、`KdocEditor` `valueFormat`（`kdoc | tiptap | html`）与 `<kdoc-editor>` Shadow DOM 封装属于 `P2-T135`，`P2-T134` 专注于 `BlockEditorShell` / `ClassicEditorShell`、`ClassicToolbar` 与能力预设拆解。
3. **不得修改后端、OpenAPI 或数据库迁移**：零 `api/openapi.yaml`、零 `packages/kdoc-schema/schema.json`、零 `backend/` 变更。
4. **必须保留现有块式体验与 P2-E28 嵌套约束**：`ClassicToolbar` 按钮禁用/只读隐藏严格基于 `nestingPolicy` 与选区上下文判定（禁止容器内插入/切换受限嵌套块），不得破坏现有 `BlockEditorShell` 快捷键、`+` 块菜单、`/` 命令菜单及文档树/批注/AI 插槽。

## 4. 下一会话可直接复制的启动提示词

```text
请按 AGENTS.md 与 docs/README.md 的分层阅读协议，在分支 codex/embeddable-editor-and-diff 上认领并完成 P2-T134（@docfabric/kdoc-editor 传统富文本模式：ClassicToolbar / ClassicEditorShell 与能力预设）。

参考起点：
- 交接文件：docs/issues/handoffs/P2-T134-next-session.md
- 目标 Issue：docs/issues/phase-2/P2-T134.md
- 架构与规格：docs/adr/ADR-066-classic-editor-embeddable-components-and-standalone-diff.md §D2、docs/design/embeddable-editor-and-standalone-diff-spec.md §5、docs/plans/embeddable-editor-and-diff-plan.md

执行要求：
1. 确认处于分支 codex/embeddable-editor-and-diff，保留全部既有未提交改动，不要 push。
2. 将 packages/kdoc-editor/src/react/KdocEditor.tsx 中现有编辑器壳层抽取为 BlockEditorShell，新增 ClassicEditorShell 与 ClassicToolbar：
   - 保持 variant 默认 "block" 对既有调用方完全向后兼容，支持 variant="classic"；
   - ClassicToolbar 仅展示文档级工具分组，支持 preset="classic-standard" | "classic-full"、stickyHeader 与多档视口响应式断点/「更多」折叠；
   - 严格通过 core/nestingPolicy 与选区上下文判定工具栏按钮禁用状态与「转块」选项（遵循 P2-E28 嵌套约束），只读模式隐藏或禁用编辑项；
   - 传统模式下保留标题/列表/引用/代码块/表格快捷键与粘贴规则，关闭块级 `+` Rail 与左列拖拽把手，扩展传统模式下表格行/列与单元格快捷键。
3. 严禁修改 apps/admin-web 业务页面、后端代码、OpenAPI 或数据库迁移；严禁提前实现 P2-T135 的 mountKdocEditor / <kdoc-editor>。
4. 在 packages/kdoc-editor 补充 ClassicToolbar / ClassicEditorShell / nestingPolicy / preset / 只读与快捷键行为测试；运行 pnpm --filter @docfabric/kdoc-editor lint/test/build、pnpm --filter @docfabric/admin-web test 及根级 validate-contracts / codegen:check / lint / test / build（注意 Go 工具链需前置 PATH="/Users/xiaogang/.go/go1.25.5/bin:$PATH"，全 exit 0）；完成自审复核，更新 P2-T134 Execution Record、evidence/P2-T134.md、registry.json、phase-2/README.md、STATUS.md 快照，将 P2-T135 标为 Ready 并生成 docs/issues/handoffs/P2-T135-next-session.md（不自动开工 P2-T135）。
```

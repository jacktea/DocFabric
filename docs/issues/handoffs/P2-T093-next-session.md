# Handoff: P2-T093 Next Session

## 当前进度摘要

- **所属批次**：`P2-E21`（管理端工作区空间优化与布局治理，`P2-T091`～`P2-T095`，零后端 / 零 OpenAPI 契约 / 零数据库迁移变更）。
- **活动分支**：`codex/admin-workspace-layout`（已完成 `P2-T091`、`P2-T092` 并本地提交）。
- **已完成任务**：
  - [P2-T091](../phase-2/P2-T091.md)（`Done / self_review_passed`，证据见 [P2-T091.md](../evidence/P2-T091.md)）
  - [P2-T092](../phase-2/P2-T092.md)（`Done / self_review_passed`，证据见 [P2-T092.md](../evidence/P2-T092.md)）
- **下一优先可执行任务**：[P2-T093](../phase-2/P2-T093.md)（`Ready`，未认领，待用户明确调度后执行）。

## 代码与规范锚点

- **任务与设计文档**：
  - [P2-T093 Issue](../phase-2/P2-T093.md)
  - [admin-workspace-layout-spec.md](../../design/admin-workspace-layout-spec.md)（§3.2、§4.3）
  - [admin-workspace-layout-plan.md](../../plans/admin-workspace-layout-plan.md)（§2、§3）
- **关键代码锚点**：
  - `apps/admin-web/src/components/layout/useContainerBreakpoint.ts`（本任务新建：`INLINE_INSPECTOR_MIN_WIDTH = 1120`、`ResizeObserver` 容器净宽测量与 `(max-width: 1535px)` 回退）
  - `apps/admin-web/src/components/editor/EditorProperties.tsx`（扩展 `useEditorProperties(available, defaultOpen, containerRef?)`，净宽 `< 1120px` 走右侧 `Sheet` 抽屉、关闭后焦点返回 `EditorPropertiesToggle`）
  - `apps/admin-web/src/components/editor/DocumentEditor.tsx`（传入 `.editor-workspace` 容器 ref；合并 `editor-locale-bar` 与状态行为单行紧凑元信息栏，语种切换改为 DropdownMenu 并保留切换/新增/单语种删除完整能力；`embeddedInWorkspace === true` 时移除正文内重复路径面包屑并压缩 `<header>` 上下间距至 `mb-5 pb-4`）
  - `packages/kdoc-editor/src/react/chrome/DocumentToc.tsx` & `packages/kdoc-editor/src/core/styles.css`（`place()` 计算 `.editor-page` 右缘到 `.editor-canvas` 可视右缘的 `rightGutter = contentRight - pageRect.right`，`< 244px` 时标记 `data-toc-overlay="true"` 浮层并在点外/标题跳转/`Esc` 时收起归还焦点）
- **必须守护的既有单测与护栏**：
  - `apps/admin-web/src/tests/p2-t089-content-deletion-ui.test.ts` & `apps/admin-web/src/tests/p9-t005-ai-authoring-ui.test.ts`（审慎核对对 `editor-locale-bar` / `bar-delete-locale-*` / `header-add-locale-btn` 的既有 `data-testid` 依赖，保留关键测试钩子或同步维护并说明）
  - `apps/admin-web/src/tests/space-unified-tree.test.ts`（保留 `s.dirty = false`、Properties 零 Collection、Dirty Guard 不变量）
  - `apps/admin-web/scripts/check-ui-boundaries.mjs` & `docs/design/admin-ui-migration-inventory.json`

## 非目标与约束边界

- **只完成 `P2-T093`**：不改动真·专注模式（Zen Mode）与三档正文宽幅切换，也不改造 `FaqEditorView` / `SnippetEditorView`（均归 `P2-T094`）；不改动素材库/站点导航/API 契约（归 `P2-T095`）。
- **零后端/零契约变更**：不改动 `backend/`、`api/openapi.yaml`、`db/migrations/`、`apps/site-renderer/`。
- **注意无障碍与焦点恢复**：右侧属性 `Sheet` 抽屉关闭后焦点必须稳定返回 `EditorPropertiesToggle`；`DocumentToc` 浮层按 `Esc` 收起后焦点必须回到 TOC 切换按钮。
- **收尾要求**：完成后先标记 `Review`，自审注明“自审，非独立审查”后标 `Done`，更新 `registry.json`、`P2-T093.md`、`phase-2/README.md`、生成 `docs/issues/evidence/P2-T093.md` 与 `docs/issues/handoffs/P2-T094-next-session.md`（更新 `P2-T094` 为 `Ready` 待授权），本地提交，不自动开始 `P2-T094`、不 `push`。

## 下一会话可直接复制的启动提示词

```text
请执行 P2-T093（属性栏容器自适应抽屉、文档头部减负与 TOC 智能避让）。

开始前请先按 AGENTS.md 与 docs/README.md 要求读取：
1. AGENTS.md、docs/README.md、docs/issues/registry.json（P2-T093）、docs/issues/phase-2/P2-T093.md、docs/issues/handoffs/P2-T093-next-session.md
2. docs/design/admin-workspace-layout-spec.md（§3.2、§4.3）、apps/admin-web/src/components/editor/EditorProperties.tsx、apps/admin-web/src/components/editor/DocumentEditor.tsx（L3041-L3185）、packages/kdoc-editor/src/react/chrome/DocumentToc.tsx
3. 确认当前处于 codex/admin-workspace-layout 分支且工作区干净，前置依赖 P2-T091 为 Done，然后将 P2-T093 认领为 In Progress。

执行目标与范围：
- 新建 apps/admin-web/src/components/layout/useContainerBreakpoint.ts（导出 INLINE_INSPECTOR_MIN_WIDTH = 1120 与 useContainerBreakpoint(ref, minWidth)，支持 ResizeObserver 测量并在无 ref/observer 时回退到 (max-width: 1535px)）。
- 升级 EditorProperties.tsx 与 DocumentEditor.tsx：useEditorProperties(available, defaultOpen, containerRef?) 在容器净宽 < 1120px 时走右侧 Sheet 抽屉（0px 挤压正文），>= 1120px 时内联停靠 w-72，抽屉关闭后焦点回到 EditorPropertiesToggle 触发器。
- DocumentEditor.tsx 正文 <header> 减负：将多语言按钮条与状态行合并为单行紧凑元信息栏（语种切换 DropdownMenu 保留切换/新增/单语种删除能力 + 草稿保存态与基准修订 + renderDocumentAiMenu("bar")）；embeddedInWorkspace 为 true 时移除正文内重复路径面包屑并将 <header> 间距收敛至 mb-5 pb-4；核对 p2-t089-content-deletion-ui.test.ts 与 p9-t005-ai-authoring-ui.test.ts 依赖的 data-testid。
- 升级 packages/kdoc-editor/src/react/chrome/DocumentToc.tsx 与 styles.css：place() 计算 rightGutter = contentRight - pageRect.right，>= 244px 标记 data-toc-overlay="false"，< 244px 标记 data-toc-overlay="true"（点击外侧/标题跳转/Esc 自动收起并归还焦点）。
- 新增 apps/admin-web/src/tests/p2-t093-editor-adaptive.test.ts 及 kdoc-editor 对应单测。

收尾要求：
- 运行 pnpm --filter @docfabric/kdoc-editor test && pnpm --filter @docfabric/admin-web lint && pnpm --filter @docfabric/admin-web test && pnpm --filter @docfabric/admin-web build 全部退出码 0。
- 编写 docs/issues/evidence/P2-T093.md，完成自审后标记 P2-T093 为 Done，更新 registry.json 与 phase-2/README.md，生成 docs/issues/handoffs/P2-T094-next-session.md（更新 P2-T094 为 Ready 待授权），本地 commit，不要 push 到远端，也不要自动开始 P2-T094。
```

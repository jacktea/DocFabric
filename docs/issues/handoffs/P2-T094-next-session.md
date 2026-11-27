# Handoff: P2-T094 Next Session

## 当前进度摘要

- **所属批次**：`P2-E21`（管理端工作区空间优化与布局治理，`P2-T091`～`P2-T095`，零后端 / 零 OpenAPI 契约 / 零数据库迁移变更）。
- **活动分支**：`codex/admin-workspace-layout`（已完成 `P2-T091`、`P2-T092`、`P2-T093` 并本地提交）。
- **已完成任务**：
  - [P2-T091](../phase-2/P2-T091.md)（`Done / self_review_passed`，证据见 [P2-T091.md](../evidence/P2-T091.md)）
  - [P2-T092](../phase-2/P2-T092.md)（`Done / self_review_passed`，证据见 [P2-T092.md](../evidence/P2-T092.md)）
  - [P2-T093](../phase-2/P2-T093.md)（`Done / self_review_passed`，证据见 [P2-T093.md](../evidence/P2-T093.md)）
- **下一优先可执行任务**：[P2-T094](../phase-2/P2-T094.md)（`Ready`，未认领，待用户明确调度后执行）。

## 代码与规范锚点

- **任务与设计文档**：
  - [P2-T094 Issue](../phase-2/P2-T094.md)
  - [admin-workspace-layout-spec.md](../../design/admin-workspace-layout-spec.md)（§3.1、§4.4）
  - [admin-workspace-layout-plan.md](../../plans/admin-workspace-layout-plan.md)（§2、§3）
- **关键代码锚点**：
  - `apps/admin-web/src/components/layout/layoutPreferences.tsx` & `layoutPreferenceModel.ts`（已内置 `editorWidthMode: "standard" | "wide" | "full"` 持久化与瞬态 `zenMode: boolean`）
  - `apps/admin-web/src/components/editor/EditorWidthToggle.tsx` & `EditorZenControls.tsx`（本任务新建共享编辑器壳层控件）
  - `apps/admin-web/src/components/shell/ProjectAppShell.tsx` & `apps/admin-web/src/components/spaces/SpaceWorkspaceView.tsx`（`zenMode === true` 时全链路隐藏 `TopBar`、`ProjectSidebar`、空间紧凑栏与 `SpaceTreePanel`；离开编辑器或路由切换自动复位 `zenMode = false`）
  - `apps/admin-web/src/components/editor/DocumentEditor.tsx`（接入 `EditorWidthToggle` 与 `EditorZenControls`，将 `.editor-page` 的固定 `max-w-[924px]` 升级为按 `data-width="standard|wide|full"` 切换并联动 `DocumentToc` 留白重算；`DocumentToc` 已在 `P2-T093` 监听 `.editor-page` `ResizeObserver`）
  - `apps/admin-web/src/components/faqs/FaqEditorView.tsx` & `apps/admin-web/src/components/snippets/SnippetEditorView.tsx` & `apps/admin-web/src/index.css`（`.editor-page` 从 `max-w-3xl` 升级为三档宽幅、接入 `EditorZenControls` 与带 `workspaceRef` 容器断点的 `useEditorProperties`，并统一三类编辑器 `editor-actionbar` 分组密度）
- **必须守护的既有单测与护栏**：
  - `apps/admin-web/src/tests/document-toc.test.ts`（FAQ 与 Snippet 保持 `chrome={{ toc: false }}`）
  - `apps/admin-web/src/tests/p2-t093-editor-adaptive.test.ts`（保留 `DocumentEditor` 容器 ref 接线、紧凑 `<header>` 与语种下拉契约）
  - `apps/admin-web/src/tests/p2-t089-content-deletion-ui.test.ts` & `apps/admin-web/src/tests/p9-t005-ai-authoring-ui.test.ts` & `apps/admin-web/src/tests/space-unified-tree.test.ts`
  - `apps/admin-web/scripts/check-ui-boundaries.mjs` & `docs/design/admin-ui-migration-inventory.json`（注意新增 `.tsx` 文件必须登记至 `admin-ui-migration-inventory.json`，否则 `check-ui-boundaries.mjs` 会报错！）

## 非目标与约束边界

- **只完成 `P2-T094`**：不修改 FAQ 禁用复用内容/文档摘录/API 引用的受限 KDoc 块集业务语义，不修改 Snippet 精确修订引用规则；不改动素材库、站点导航、API 契约、站点主题与项目中心页面（归 `P2-T095`）。
- **零后端/零契约变更**：不改动 `backend/`、`api/openapi.yaml`、`db/migrations/`、`apps/site-renderer/`。
- **专注态防卡死保护**：无活跃弹窗/菜单/预览态时 `Esc` 必须可退出专注模式，路由切换或组件卸载必须自动复位 `zenMode = false`。
- **收尾要求**：完成后先标记 `Review`，自审注明“自审，非独立审查”后标 `Done`，更新 `registry.json`、`P2-T094.md`、`phase-2/README.md`、生成 `docs/issues/evidence/P2-T094.md` 与 `docs/issues/handoffs/P2-T095-next-session.md`（更新 `P2-T095` 为 `Ready` 待授权），本地提交，不自动开始 `P2-T095`、不 `push`。

## 下一会话可直接复制的启动提示词

```text
请执行 P2-T094（真·专注模式（Zen Mode）、正文三档宽幅与三类编辑器壳层对齐）。

开始前请先按 AGENTS.md 与 docs/README.md 要求读取：
1. AGENTS.md、docs/README.md、docs/issues/registry.json（P2-T094）、docs/issues/phase-2/P2-T094.md、docs/issues/handoffs/P2-T094-next-session.md
2. docs/design/admin-workspace-layout-spec.md（§3.1、§4.4）、apps/admin-web/src/components/layout/layoutPreferences.tsx、apps/admin-web/src/components/shell/ProjectAppShell.tsx、apps/admin-web/src/components/spaces/SpaceWorkspaceView.tsx、apps/admin-web/src/components/editor/DocumentEditor.tsx、apps/admin-web/src/components/faqs/FaqEditorView.tsx、apps/admin-web/src/components/snippets/SnippetEditorView.tsx
3. 确认当前处于 codex/admin-workspace-layout 分支且工作区干净，前置依赖 P2-T092 与 P2-T093 均为 Done，然后将 P2-T094 认领为 In Progress。

执行目标与范围：
- 新增 apps/admin-web/src/components/editor/EditorWidthToggle.tsx 与 EditorZenControls.tsx（注意将新增 .tsx 同步登记到 docs/design/admin-ui-migration-inventory.json 通过 check-ui-boundaries 校验）：
  - EditorWidthToggle：消费 useLayoutPreferences().editorWidthMode，支持 standard（max-w-[924px]）、wide（max-w-[1184px]）、full（max-w-none）三档切换与持久化。
  - EditorZenControls：消费 useLayoutPreferences().zenMode，支持「专注 / 退出专注 (Esc)」切换、Cmd/Ctrl + Shift + F 快捷键、无活跃弹窗/菜单/预览态时的 Esc 退出以及卸载/路由切换自动复位。
- 全链路真·专注模式接线：zenMode === true 时，ProjectAppShell 隐藏 TopBar 与 ProjectSidebar，SpaceWorkspaceView 隐藏紧凑空间栏与 SpaceTreePanel，DocumentEditor / FaqEditorView / SnippetEditorView 隐藏 EditorProperties 并在 editor-actionbar 显眼展示「退出专注 (Esc)」与保存状态。
- FAQ 与 Snippet 编辑器对齐：将两者的 .editor-page 从 max-w-3xl 升级为三档 data-width="standard|wide|full"，接入 EditorZenControls 与带 workspaceRef 容器断点的 useEditorProperties，统一三类编辑器 editor-actionbar 左右功能分组与控件密度。
- 新增 apps/admin-web/src/tests/p2-t094-zen-and-editor-shell.test.ts。

收尾要求：
- 运行 pnpm --filter @docfabric/admin-web lint && pnpm --filter @docfabric/admin-web test && pnpm --filter @docfabric/admin-web build 全部退出码 0。
- 编写 docs/issues/evidence/P2-T094.md，完成自审后标记 P2-T094 为 Done，更新 registry.json 与 phase-2/README.md，生成 docs/issues/handoffs/P2-T095-next-session.md（更新 P2-T095 为 Ready 待授权），本地 commit，不要 push 到远端，也不要自动开始 P2-T095。
```

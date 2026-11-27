# Handoff: P2-T091 Next Session

## 当前进度摘要

- **所属批次**：`P2-E21`（管理端工作区空间优化与布局治理，`P2-T091`～`P2-T095`，零后端 / 零契约 / 零数据库迁移变更）。
- **活动分支**：`codex/admin-workspace-layout`（基于 `codex/phase-9-ai` @ `0feb6b45` 新建，已完成立项 Spec、实施计划与 5 项 Issue 登记，本地未 push）。
- **前置基线**：`P2-T078`（空间左树右编工作台）与 `P9-T010`（Phase 9 AI 全栈验收）均已 `Done / self_review_passed`。
- **当前首项可执行任务**：[P2-T091](../phase-2/P2-T091.md)（`Ready`，未认领，待用户明确调度后执行）。

## 代码与规范锚点

- **任务与设计文档**：
  - [P2-T091 Issue](../phase-2/P2-T091.md)
  - [admin-workspace-layout-spec.md](../../design/admin-workspace-layout-spec.md)（§2、§3.1、§4.1）
  - [admin-workspace-layout-plan.md](../../plans/admin-workspace-layout-plan.md)
  - [admin-ui-system-spec.md](../../design/admin-ui-system-spec.md) 与 `apps/admin-web/scripts/check-ui-boundaries.mjs`
- **关键代码锚点**：
  - `apps/admin-web/src/components/layout/ProjectSidebar.tsx`（固定 `w-60`，`PROJECT_NAV_ITEMS` 已全配 Lucide `ConsoleIcon`）
  - `apps/admin-web/src/components/layout/OrgSidebar.tsx`（固定 `w-64`，`ORG_NAV_ITEMS` 已全配 `ConsoleIcon`）
  - `apps/admin-web/src/components/shell/ProjectAppShell.tsx`（`TopBar` + 桌面 `ProjectSidebar` + 移动端 `NavigationDrawer` + `WorkspaceSlot`）
  - `apps/admin-web/src/App.tsx`（`OrgSidebar` 宿主与顶层应用壳）
  - `packages/ui/src/components/{tooltip,separator,popover,icon}.tsx`（`panel_left_close` / `panel_left_open` 图标已存在）
- **必须守护的既有单测**：
  - `apps/admin-web/src/tests/hub-and-shell-invariants.test.ts`（`ProjectSidebar` 严禁含 `OrgSwitcherPopover`；`OrgSidebar` 须保留「组织管理」）
  - `apps/admin-web/src/tests/state-matrix-invariants.test.ts`（侧栏纯导航无持久创建 CTA）
  - `apps/admin-web/src/tests/space-unified-tree.test.ts`（须保留 `renderNavItem(spacesItem)`）
  - `apps/admin-web/src/tests/org-nav-counts.test.ts` & `p2-t057-shell-hub-search.test.ts`

## 非目标与约束边界

- **只完成 `P2-T091`**：不在本任务改动 `SpaceWorkspaceView` 页头、`SpaceTreePanel` 宽度、`EditorProperties` 断点或 `DocumentToc`（归 `P2-T092` / `P2-T093`）。
- **零后端/零契约变更**：不改动 `backend/`、`api/openapi.yaml`、`db/migrations/`、`apps/site-renderer/`。
- 严格遵守 `apps/admin-web/scripts/check-ui-boundaries.mjs`，新增控件统一采用 `@docfabric/ui` 原语；快捷键 `Cmd/Ctrl + \` 在输入控件与 `contenteditable` 聚焦时不拦截。
- 按 `AGENTS.md` 执行收尾：完成后先标记 `Review`，自审注明“自审，非独立审查”后标 `Done`，更新 `registry.json`、`P2-T091.md`、生成 `docs/issues/evidence/P2-T091.md` 与 `docs/issues/handoffs/P2-T092-next-session.md`（保持 `P2-T092` 为 `Ready` 待授权），本地提交，不自动开始 `P2-T092`、不 `push`。

## 下一会话可直接复制的启动提示词

```text
请执行 P2-T091（布局偏好底座与主侧栏 Icon Rail 收起态，含工作区自动联动）。

开始前请先按 AGENTS.md 与 docs/README.md 要求读取：
1. AGENTS.md、docs/README.md、docs/issues/registry.json（P2-T091）、docs/issues/phase-2/P2-T091.md、docs/issues/handoffs/P2-T091-next-session.md
2. docs/design/admin-workspace-layout-spec.md（§2、§3.1、§4.1）、docs/plans/admin-workspace-layout-plan.md、apps/admin-web/scripts/check-ui-boundaries.mjs
3. 确认当前处于 codex/admin-workspace-layout 分支且工作区干净，前置依赖 P2-T078 与 P9-T010 均为 Done，然后将 P2-T091 认领为 In Progress。

执行目标与范围：
- 新增 apps/admin-web/src/components/layout/layoutPreferences.tsx（LayoutPreferenceProvider + useLayoutPreferences），持久化键 docfabric.admin.layout.v1（含 try/catch 降级），托管 sidebarCollapsed、autoCollapseSidebarInWorkspace、spaceTreeCollapsed、spaceTreeWidth [200,380]、editorWidthMode、assetFolderCollapsed 与瞬态 zenMode、workspaceSidebarOverride。
- 为 ProjectSidebar 与 OrgSidebar 实现桌面端 Icon Rail 收起态（w-14 / 56px）：顶部 Switcher 缩为居中 code 方块且 Popover 正常可用；导航项居中图标 + @docfabric/ui Tooltip（side="right" 含名称与计数）+ 激活竖条 + aria-label/aria-current；分组标题收起为 Separator；底部新增折叠按钮（data-testid="sidebar-collapse-toggle"）并支持全局快捷键 Cmd/Ctrl+\（输入态不拦截）；移动端 NavigationDrawer 强制展开态。
- 在 App.tsx 挂载 LayoutPreferenceProvider，并在 ProjectAppShell.tsx 接入空间文档工作区自动收起与离开恢复联动（用户手动展开时写入 workspaceSidebarOverride 尊重当次会话）。
- 严格保留全部既定不变量（无 OrgSwitcherPopover、无持久创建 CTA、renderNavItem(spacesItem)、OrgSidebar 展开态「组织管理」），补齐单测 apps/admin-web/src/tests/p2-t091-layout-rail.test.ts。

收尾要求：
- 运行 pnpm --filter @docfabric/admin-web lint && pnpm --filter @docfabric/admin-web test && pnpm --filter @docfabric/admin-web build 全部退出码 0。
- 编写 docs/issues/evidence/P2-T091.md，完成自审后标记 P2-T091 为 Done，更新 registry.json 与 phase-2/README.md，生成 docs/issues/handoffs/P2-T092-next-session.md（更新 P2-T092 为 Ready 待授权），本地 commit，不要 push 到远端，也不要自动开始 P2-T092。
```

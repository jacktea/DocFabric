# Handoff: P2-T092 Next Session

## 当前进度摘要

- **所属批次**：`P2-E21`（管理端工作区空间优化与布局治理，`P2-T091`～`P2-T095`，零后端 / 零契约 / 零数据库迁移变更）。
- **活动分支**：`codex/admin-workspace-layout`（基于 `codex/phase-9-ai` @ `0feb6b45` 新建，已完成 `P2-T091` 并本地提交）。
- **已完成任务**：[P2-T091](../phase-2/P2-T091.md)（`Done / self_review_passed`，证据见 [P2-T091.md](../evidence/P2-T091.md)）。
- **下一优先可执行任务**：[P2-T092](../phase-2/P2-T092.md)（`Ready`，未认领，待用户明确调度后执行）。

## 代码与规范锚点

- **任务与设计文档**：
  - [P2-T092 Issue](../phase-2/P2-T092.md)
  - [admin-workspace-layout-spec.md](../../design/admin-workspace-layout-spec.md)（§2、§4.2）
  - [admin-workspace-layout-plan.md](../../plans/admin-workspace-layout-plan.md)（§2、§3）
  - [space-unified-tree-spec.md](../../design/space-unified-tree-spec.md)（§3.1）
  - [decisions.md](../../design/decisions.md)（追加 `2026-11-27` 增补条款）
- **关键代码锚点**：
  - `apps/admin-web/src/components/layout/layoutPreferences.tsx` & `layoutPreferenceModel.ts`（已提供 `spaceTreeCollapsed`、`setSpaceTreeCollapsed`、`spaceTreeWidth` `[200, 380]`、`setSpaceTreeWidth`、`DEFAULT_SPACE_TREE_WIDTH = 256`）
  - `apps/admin-web/src/components/spaces/SpaceWorkspaceView.tsx`（当前使用 `DetailHeader + DetailTabs` 及局部 `treeCollapsed` 状态）
  - `apps/admin-web/src/components/spaces/SpaceTreePanel.tsx`（当前桌面端固定 `lg:w-72`，移动端在 `Sheet` 内渲染）
  - `apps/admin-web/src/components/patterns/PageHeader.tsx`（`DetailHeader` / `DetailTabs` 复用锚点）
- **必须守护的既有单测与护栏**：
  - `apps/admin-web/src/tests/console-theme.test.ts`（L202-L260：同步升级 `SpaceTreePanel` `lg:w-72` 静态断言为受控范围校验，同时保留禁止 `lg:w-80` 与非 `workspace` 页签复用 `DetailHeader`/`DetailTabs` 断言）
  - `apps/admin-web/src/tests/space-unified-tree.test.ts`（L685-L760：保留 `leftToolbarSlot={treeToggleControl}`、`workspace-toggle-tree-btn` 不进 `<DetailHeader>`、Dirty Guard 三选项、零 Collection 等）
  - `apps/admin-web/src/tests/p2-t089-content-deletion-ui.test.ts` & `apps/admin-web/scripts/check-ui-boundaries.mjs`

## 非目标与约束边界

- **只完成 `P2-T092`**：不在本任务改动 `EditorProperties` 抽屉断点、`DocumentEditor` 内部 `<header>` 或 `DocumentToc`（归 `P2-T093`），也不实现专注模式与正文宽幅切换（归 `P2-T094`）。
- **零后端/零契约变更**：不改动 `backend/`、`api/openapi.yaml`、`db/migrations/`、`apps/site-renderer/`。
- **注意 Dirty Guard**：`activeTab === "workspace"` 渲染 `44px`（`h-11`）单行紧凑空间栏时，左侧返回按钮和右侧分段 Tab 切换均必须经过 `requestWithDirtyGuard` 与 `settingsLeaveCheck`，并保留 `<h1>` 与 `headingRef` 焦点锚点。
- **收尾要求**：完成后先标记 `Review`，自审注明“自审，非独立审查”后标 `Done`，更新 `registry.json`、`P2-T092.md`、`phase-2/README.md`、生成 `docs/issues/evidence/P2-T092.md` 与 `docs/issues/handoffs/P2-T093-next-session.md`（更新 `P2-T093` 为 `Ready` 待授权），本地提交，不自动开始 `P2-T093`、不 `push`。

## 下一会话可直接复制的启动提示词

```text
请执行 P2-T092（空间工作台紧凑顶栏与可调宽目录树：持久化与无障碍拖拽）。

开始前请先按 AGENTS.md 与 docs/README.md 要求读取：
1. AGENTS.md、docs/README.md、docs/issues/registry.json（P2-T092）、docs/issues/phase-2/P2-T092.md、docs/issues/handoffs/P2-T092-next-session.md
2. docs/design/admin-workspace-layout-spec.md（§2、§4.2）、docs/design/space-unified-tree-spec.md（§3.1）、docs/design/decisions.md、apps/admin-web/src/tests/console-theme.test.ts（L202-L260）、apps/admin-web/src/tests/space-unified-tree.test.ts（L685-L761）
3. 确认当前处于 codex/admin-workspace-layout 分支且工作区干净，前置依赖 P2-T091 为 Done，然后将 P2-T092 认领为 In Progress。

执行目标与范围：
- SpaceWorkspaceView.tsx 双态页头：activeTab === "workspace" 时渲染 h-11（44px）单行紧凑空间栏（左侧返回按钮 + 24px 图标 + 截断 <h1> 与 headingRef + StatusBadge；右侧紧凑分段 Tab 切换，全程走 requestWithDirtyGuard 与 settingsLeaveCheck；移除重复面包屑/大段描述/CopyableId）；其他 4 个 Tab 保留完整 DetailHeader + DetailTabs。
- SpaceWorkspaceView.tsx 与 SpaceTreePanel.tsx 接入 useLayoutPreferences() 的 spaceTreeCollapsed 与 spaceTreeWidth（默认 256px，[200, 380] px 持久化），继续保留 leftToolbarSlot={treeToggleControl} 与 data-testid="workspace-toggle-tree-btn"；移动端 Sheet 保持 w-full。
- 桌面端左树右缘新增无障碍拖拽分隔条（role="separator"、aria-orientation="vertical"、aria-label="调整空间目录树宽度"、aria-valuemin={200}、aria-valuemax={380}、aria-valuenow、tabIndex={0}），支持指针拖拽实时夹取、双击复位 256px、ArrowLeft/ArrowRight 按 16px 步进微调。
- 在 docs/design/space-unified-tree-spec.md §3.1 与 docs/design/decisions.md 追加 2026-11-27 正式增补条目；同步更新 console-theme.test.ts 并新增单测 apps/admin-web/src/tests/p2-t092-workspace-density.test.ts。

收尾要求：
- 运行 pnpm --filter @docfabric/admin-web lint && pnpm --filter @docfabric/admin-web test && pnpm --filter @docfabric/admin-web build 全部退出码 0。
- 编写 docs/issues/evidence/P2-T092.md，完成自审后标记 P2-T092 为 Done，更新 registry.json 与 phase-2/README.md，生成 docs/issues/handoffs/P2-T093-next-session.md（更新 P2-T093 为 Ready 待授权），本地 commit，不要 push 到远端，也不要自动开始 P2-T093。
```

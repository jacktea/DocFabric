# Handoff: P2-T095 Next Session

## 当前进度摘要

- **所属批次**：`P2-E21`（管理端工作区空间优化与布局治理，`P2-T091`～`P2-T095`，零后端 / 零 OpenAPI 契约 / 零数据库迁移变更）。
- **活动分支**：`codex/admin-workspace-layout`（已完成 `P2-T091`～`P2-T094` 并本地提交）。
- **已完成任务**：
  - [P2-T091](../phase-2/P2-T091.md)（`Done / self_review_passed`，证据见 [P2-T091.md](../evidence/P2-T091.md)）
  - [P2-T092](../phase-2/P2-T092.md)（`Done / self_review_passed`，证据见 [P2-T092.md](../evidence/P2-T092.md)）
  - [P2-T093](../phase-2/P2-T093.md)（`Done / self_review_passed`，证据见 [P2-T093.md](../evidence/P2-T093.md)）
  - [P2-T094](../phase-2/P2-T094.md)（`Done / self_review_passed`，证据见 [P2-T094.md](../evidence/P2-T094.md)）
- **下一优先可执行任务**：[P2-T095](../phase-2/P2-T095.md)（`Ready`，未认领，待用户明确调度后执行；完成后同步收口 `P2-E21`）。

## 代码与规范锚点

- **任务与设计文档**：
  - [P2-T095 Issue](../phase-2/P2-T095.md)
  - [admin-workspace-layout-spec.md](../../design/admin-workspace-layout-spec.md)（§4.5、§5 量化验收矩阵）
  - [admin-workspace-layout-plan.md](../../plans/admin-workspace-layout-plan.md)（§2、§3、§4）
- **关键代码锚点**：
  - `apps/admin-web/src/components/layout/layoutPreferences.tsx` & `useContainerBreakpoint.ts`（已提供 `assetFolderCollapsed` 持久化与 `INLINE_INSPECTOR_MIN_WIDTH = 1120` 容器断点 Hook）
  - `apps/admin-web/src/components/assets/AssetManagementView.tsx`（左侧文件夹栏 `w-52` 支持折叠接入 `assetFolderCollapsed`；右侧 `console-inspector` 改为基于主区容器 `ref` 的 `useContainerBreakpoint(..., 1120)` 抽屉切换 + 关闭焦点恢复）
  - `apps/admin-web/src/components/sites/SiteNavigationTab.tsx`（默认 3 栏收敛为 2 栏 `xl:grid-cols-[minmax(0,1fr)_288px]`，原「可用内容」列表改为按需 `Sheet` 侧抽屉入口）
  - `apps/admin-web/src/components/api/ApiContractOperationsTab.tsx` & `ApiContractSchemasTab.tsx`（移除独立 `xl:w-56` Tag 侧栏，将搜索与 Tag 筛选合并至列表顶部，3 栏收敛为 2 栏）
  - `apps/admin-web/src/components/sites/SiteThemeTab.tsx`（调整 5 套模板卡在 `1280px` 下的列数密度，右侧实时预览头部增加「放大预览」宽屏 `Dialog`）
  - `apps/admin-web/src/components/hub/ProjectHub.tsx` & `apps/admin-web/src/components/patterns/PageHeader.tsx`（`ProjectHub` 非 `demo` 模式隐藏全为「未提供」的占位统计栏；`DetailHeader` 支持 `hideBreadcrumb?: boolean` 清理与 `TopBar` 重复的面包屑）
- **必须守护的既有单测与护栏**：
  - `apps/admin-web/scripts/check-ui-boundaries.mjs` & `docs/design/admin-ui-migration-inventory.json`
  - `apps/admin-web/src/tests/p2-t057-shell-hub-search.test.ts`、`p2-t061`、`p2-t062`、`p2-t063`、`console-theme.test.ts`、`hub-and-shell-invariants.test.ts`、`state-matrix-invariants.test.ts`
  - 如有现有静态正则依赖旧多栏/页头结构，须核对确认属规范演进并在 `evidence/P2-T095.md` 记录原因。

## 非目标与约束边界

- **只完成 `P2-T095` 及 `P2-E21` 收口**：不改动 `backend/`、`api/openapi.yaml`、`db/migrations/`、`apps/site-renderer/`。
- **不破坏既定业务语义**：保持 Project/Org 隔离、`ProjectHub` 诚实计数、Site 导航编辑/可用内容查看语义、API 契约只读规范、SiteTheme 预览隔离 token。
- **收尾要求**：
  - 运行 `pnpm --filter @docfabric/kdoc-editor test && pnpm --filter @docfabric/admin-web lint && pnpm --filter @docfabric/admin-web test && pnpm --filter @docfabric/admin-web build`、根级 `pnpm lint && pnpm test && pnpm build` 及真实 Chromium + `@axe-core/playwright` 多视口（`1280×800` / `1440×900` / `1920×1080` / `390×844` × 浅色/深色主题）联合验收脚本；
  - 编写 `docs/issues/evidence/P2-T095.md`，先标 `Review` 自审注明“自审，非独立审查”后标 `Done`，同步收口 `docs/plans/admin-workspace-layout-plan.md`、`docs/issues/phase-2/README.md`、`docs/issues/registry.json` 与 `STATUS.md` 快照，本地提交，不向远端 `push`。

## 下一会话可直接复制的启动提示词

```text
请执行 P2-T095（全站多栏拥挤页面与“胖页头”治理及多视口 Chromium/axe 联合验收），并完成 P2-E21 批次收口。

开始前请先按 AGENTS.md 与 docs/README.md 要求读取：
1. AGENTS.md、docs/README.md、docs/issues/registry.json（P2-T095）、docs/issues/phase-2/P2-T095.md、docs/issues/handoffs/P2-T095-next-session.md
2. docs/design/admin-workspace-layout-spec.md（§4.5、§5）、docs/plans/admin-workspace-layout-plan.md
3. apps/admin-web/src/components/assets/AssetManagementView.tsx、apps/admin-web/src/components/sites/SiteNavigationTab.tsx、apps/admin-web/src/components/api/ApiContractOperationsTab.tsx、apps/admin-web/src/components/api/ApiContractSchemasTab.tsx、apps/admin-web/src/components/sites/SiteThemeTab.tsx、apps/admin-web/src/components/hub/ProjectHub.tsx、apps/admin-web/src/components/patterns/PageHeader.tsx
4. 确认当前处于 codex/admin-workspace-layout 分支且工作区干净，前置依赖 P2-T094 为 Done，然后将 P2-T095 认领为 In Progress。

执行目标与范围：
- 素材库（AssetManagementView.tsx）：左侧文件夹栏支持折叠并接入 useLayoutPreferences().assetFolderCollapsed；右侧 console-inspector 改为基于主内容区容器 ref 的 useContainerBreakpoint(containerRef, 1120) 抽屉切换及关闭焦点恢复。
- 站点导航编排（SiteNavigationTab.tsx）：默认 3 栏收敛为 2 栏（xl:grid-cols-[minmax(0,1fr)_288px]），原「可用内容」列表改为按需打开的 Sheet 侧抽屉。
- API 契约与 Schema 阅读（ApiContractOperationsTab.tsx、ApiContractSchemasTab.tsx）：移除独立 xl:w-56 Tag 侧栏，将搜索与 Tag 筛选合并至列表顶部，3 栏变 2 栏。
- 站点主题与模板（SiteThemeTab.tsx）：优化 1280px 模板卡网格列数密度，为右侧实时预览增加「放大预览」宽屏 Dialog。
- 项目中心与详情页头（ProjectHub.tsx、PageHeader.tsx 及调用点）：ProjectHub 非 demo 模式隐藏全为「未提供」的占位统计栏；DetailHeader 支持 hideBreadcrumb?: boolean 并清理与 TopBar 重复的面包屑。
- 新增 apps/admin-web/src/tests/p2-t095-global-layout-governance.test.ts 与真实 Chromium + @axe-core/playwright 多视口（1280×800 / 1440×900 / 1920×1080 / 390×844 × 明暗双主题）联合验收脚本，实测记录 Spec §5 全部量化像素指标与 0 axe 违规。

收尾要求：
- 运行 pnpm --filter @docfabric/kdoc-editor test && pnpm --filter @docfabric/admin-web lint && pnpm --filter @docfabric/admin-web test && pnpm --filter @docfabric/admin-web build 以及根级 pnpm lint && pnpm test && pnpm build 全部退出码 0。
- 编写 docs/issues/evidence/P2-T095.md，完成自审后标记 P2-T095 为 Done，同步更新 docs/plans/admin-workspace-layout-plan.md、docs/issues/phase-2/README.md、docs/issues/registry.json 与 STATUS.md 快照，本地 commit，不要 push 到远端。
```

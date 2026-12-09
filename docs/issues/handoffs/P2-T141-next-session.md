# P2-T141 Next-Session Handoff — 管理端项目级其余列表、设置与 Dashboard 收口（含素材库）

- **当前状态**：[`P2-T138`](../phase-2/P2-T138.md)（[证据](../evidence/P2-T138.md)）、[`P2-T139`](../phase-2/P2-T139.md)（[证据](../evidence/P2-T139.md)）与 [`P2-T140`](../phase-2/P2-T140.md)（[证据](../evidence/P2-T140.md)）均已完成（`Done` / `self_review_passed`，自审），当前位于分支 `codex/ui-consistency-remediation`（本地提交未 push）。
- **下一可执行任务**：[`P2-T141`](../phase-2/P2-T141.md)（状态 **`Ready`**，依赖 `P2-T139` 与 `P2-T140` 均已满足；待用户显式调度开工，完成后将解锁 [`P2-T142`](../phase-2/P2-T142.md)）。

## 1. 当前进度摘要

1. **Phase 0 底座与 Phase 1 双端试点已全部收口**：
   - `P2-T138` 交付 `SummaryBar`、`ViewTabs`、`ContextBanner`、`AsyncState(inline)`、`CopyableId`、`ListPage` 双轨强类型化、`packages/ui` 动效卫生与 `ui-hygiene-guard.mjs` / `ui-geometry-guard.mjs`。
   - `P2-T139` 完成管理端三大试点（全部文档、FAQ 管理、发布站点列表），`LEGACY_LIST_PAGE_SLOT_ALLOWLIST` 剩余列表已收窄至 `5` 项（含 `P2-T141` 目标中的列表页）。
   - `P2-T140` 完成 `apps/site-renderer` 阅读流网格对齐（文档 / FAQ 索引与详情 / 搜索 `left=296px / width=848px / body<=760px`）、搜索页唯一 `<h1>`、5 套首页模板减噪、`Header.astro` 与 `< 12px` 碎字清零及 78 组浏览器矩阵 + `axe-core`（0 critical/serious）验证。
2. **静态与几何守卫已就绪**：[ui-hygiene-guard.mjs](../../../apps/admin-web/scripts/ui-hygiene-guard.mjs) 与 [ui-geometry-guard.mjs](../../../apps/admin-web/scripts/ui-geometry-guard.mjs) 可直接用于校验 Phase 2 迁移页面的 `h1` 对齐（`<= 2px`）、头部按钮等高（`32px`）、`SummaryBar` / `FilterToolbar` 高度与棘轮白名单同步收窄。

## 2. 关键代码与契约锚点

- **Issue 与设计规范**：
  - [docs/issues/phase-2/P2-T141.md](../phase-2/P2-T141.md)
  - [docs/plans/ui-consistency-remediation-plan.md](../../plans/ui-consistency-remediation-plan.md)（第 4 节、第 6.1 节、第 7 节、第 8 节 Phase 2）
  - [docs/design/decisions.md](../../design/decisions.md#addendum-2026-12-09--全站界面排版组件槽位与读者端阅读网格一致性收敛p2-e30--approved)（Addendum 2026-12-09）
  - [docs/design/admin-workspace-layout-spec.md](../../design/admin-workspace-layout-spec.md)（素材库容器断点检查器抽屉与文件夹记忆不变量）
- **核心模块范围（9 个管理端项目级视图）**：
  - 列表页（5 项）：`SpaceListView.tsx`、`SnippetManagementView.tsx`、`ApiDefinitionManagementView.tsx`、`MembersPermissionsView.tsx`、`ProjectSearchView.tsx`
  - 项目设置：`ProjectSettingsView.tsx` & `ProjectAiSettingsSection.tsx`（二级 Tab「基本设置 / AI 能力」，各自保留强 ETag 与底部 `FormActions` + Dirty Guard，移除页头保存与 `AP` 徽章 / `11px` 提示）
  - Dashboard（3 项）：`ProjectOverviewView.tsx` + `OnboardingPanel.tsx`（空站点槽位改 `AsyncState(variant="inline", surface="dashed")`）、`GovernanceDashboardView.tsx`（移除 `h1` 上方单独返回行，收敛入 `PageHeader.actions`）、`AnalyticsDashboardView.tsx`（清理 `.console-panel` 为标准 `Section` + `FilterToolbar`）
  - 素材库（一次性全宽改造）：`AssetManagementView.tsx`（升格全宽 `PageHeader`、移除 `.console-page-title`、可折叠 `w-52` 文件夹栏下置到页头下方、保留折叠持久化与检查器抽屉、表格逐行「未开放」改中性 `—` 并在顶部保留一条诚实契约说明）
- **同步守卫清单**：完成迁移后从 `apps/admin-web/scripts/ui-hygiene-guard.mjs` 对应允许清单中移除已清理文件，更新受影响既有单测（含诚实降级契约测试与 `p2-t095` 素材库布局测试）。

## 3. `P2-T141` 核心范围与非目标边界

- **核心范围**：
  1. 5 个项目级列表页统一接入 `ListPage` 强类型槽位（`SummaryBar` / `ViewTabs` / `FilterToolbar` / `Section(flush)`）与 `32px`（`size="sm"`）头部按钮。
  2. `ProjectSettingsView` 拆分为二级 Tab 并统一表单底部 `FormActions` + Dirty Guard，消除同屏双保存与跨资源并发冲突。
  3. Dashboard 三页（总览、治理、分析）清理空态手写虚线卡、`h1` 上方返回行与 `.console-panel`。
  4. `AssetManagementView` 一次性完成全宽 `PageHeader` 与 `—` 诚实降级改造。
  5. 运行相对几何守卫、`ui-hygiene-guard.mjs`、Chromium + `@axe-core/playwright`（`1440×900` / `1024×768` / `390×844`）与全仓校验。
- **非目标边界（严禁越界）**：
  - 严禁修改发布站点详情、API 定义详情、空间工作台或组织级 7 个页面（归 `P2-T142`）；
  - 严禁删除旧 `DocumentSummaryStrip.tsx` / `DocumentSavedViews.tsx` 或全局清理残余 `.console-*` 定义（归 `P2-T143`）；
  - 严禁修改任何后端 API、OpenAPI 契约、ETag 模型或读者端 `apps/site-renderer`。

## 4. 可直接复制的下一会话启动提示词

```text
请按 AGENTS.md 与 docs/README.md 的分层阅读协议，认领并完成 P2-T141（管理端项目级其余列表、设置与 Dashboard 收口（含素材库））。

参考起点：
- 交接文件：docs/issues/handoffs/P2-T141-next-session.md
- 目标 Issue：docs/issues/phase-2/P2-T141.md
- 前序证据：docs/issues/evidence/P2-T139.md、docs/issues/evidence/P2-T140.md
- 冻结决定：docs/design/decisions.md（Addendum 2026-12-09）与 docs/design/admin-workspace-layout-spec.md
- 实施方案：docs/plans/ui-consistency-remediation-plan.md（第 4、6.1、7、8 节 Phase 2）

执行要求：
1. 在当前分支 codex/ui-consistency-remediation 继续推进（保留工作区已有改动，不自动 push）。
2. 将 SpaceListView、SnippetManagementView、ApiDefinitionManagementView、MembersPermissionsView、ProjectSearchView 统一迁移至 ListPage 强类型槽位（SummaryBar / ViewTabs / FilterToolbar / Section(flush)）与 32px（size="sm"）头部按钮；按三类搜索契约保留 ProjectSearchView 显式提交按钮。
3. 将 ProjectSettingsView 拆分为二级 Tab（「基本设置 / AI 能力」），移除页头保存与多余 AP 徽章及 11px 提示，统一底部 FormActions + Dirty Guard 并守住各自强 ETag；完成 ProjectOverviewView（AsyncState(inline, dashed)）、GovernanceDashboardView（返回入 PageHeader.actions 修齐 h1）、AnalyticsDashboardView（.console-panel 改 Section + FilterToolbar）。
4. 一次性完成 AssetManagementView 全宽 PageHeader（去 .console-page-title、w-52 文件夹栏下置、保留折叠记忆与检查器抽屉），将逐行「未开放」改为中性 — 并在顶部保留一条诚实契约说明（不破坏既有诚实降级契约测试）。
5. 同步收窄 ui-hygiene-guard.mjs 白名单，严禁越界修改详情页/组织级页面（P2-T142）、旧过渡组件清退（P2-T143）、后端或 OpenAPI。
6. 更新并运行 apps/admin-web 全量单测，运行 ui-hygiene-guard.mjs、ui-geometry-guard.mjs 与 Playwright + axe-core 实测（1440×900/1024×768/390×844，h1 相对对齐 <= 2px、32px 等高、0 横向溢出、0 critical/serious），运行根级 lint/test/build（PATH 含 Go 1.25.5）；完成自审并生成 evidence/P2-T141.md、更新 registry/README/STATUS 快照与下一交接文件，在当前分支本地提交本次任务代码（不自动 push、不自动开工）。
```

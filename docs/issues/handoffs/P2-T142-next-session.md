# P2-T142 Next-Session Handoff — 详情页扁平化、组织级 7 页面对齐与空间工作台微字收口

- **当前状态**：[`P2-T138`](../phase-2/P2-T138.md)（[证据](../evidence/P2-T138.md)）、[`P2-T139`](../phase-2/P2-T139.md)（[证据](../evidence/P2-T139.md)）、[`P2-T140`](../phase-2/P2-T140.md)（[证据](../evidence/P2-T140.md)）与 [`P2-T141`](../phase-2/P2-T141.md)（[证据](../evidence/P2-T141.md)）均已完成（`Done` / `self_review_passed`，自审），当前位于分支 `codex/ui-consistency-remediation`（本地提交未 push）。
- **下一可执行任务**：[`P2-T142`](../phase-2/P2-T142.md)（状态 **`Ready`**，依赖 `P2-T141` 已满足；待用户显式调度开工，完成后将解锁收口项 [`P2-T143`](../phase-2/P2-T143.md)）。

## 1. 当前进度摘要

1. **Phase 0～Phase 2 已全部收口**：
   - `P2-T138` 交付组合层原语与 `ui-hygiene-guard.mjs` / `ui-geometry-guard.mjs`。
   - `P2-T139` 与 `P2-T141` 完成管理端全部项目级列表（全部文档、FAQ、发布站点列表、知识空间列表、复用内容、API 定义列表、成员与权限、项目搜索）、项目设置（二级 Tab + 底部 `FormActions` + Dirty Guard）、Dashboard 三页（总览、治理、分析）及素材库一次性全宽 `PageHeader` 与 `—` 诚实降级改造。
   - `P2-T140` 完成读者端阅读流网格对齐与 5 套首页模板减噪。
2. **卫生守卫白名单当前状态（`apps/admin-web/scripts/ui-hygiene-guard.mjs`）**：
   - `LEGACY_LIST_PAGE_SLOT_ALLOWLIST` 剩余 `2` 项：`ShowcasePatternsSection.tsx`、`OrganizationSiteRuntimesView.tsx`；
   - `LEGACY_ADMIN_TRANSITION_ALL_ALLOWLIST` 剩余 `3` 项：`AssetPickerModal.tsx`、`SiteThemeTab.tsx`、`SpaceOverviewTab.tsx`；
   - `LEGACY_CONSOLE_CLASS_ALLOWLIST` 剩余 `1` 项：`SpaceSettingsTab.tsx`；
   - `LEGACY_SECTION_NESTED_CARD_ALLOWLIST` 剩余 `1` 项：`AiUsageSummaryCard.tsx`。

## 2. 关键代码与契约锚点

- **Issue 与设计规范**：
  - [docs/issues/phase-2/P2-T142.md](../phase-2/P2-T142.md)
  - [docs/plans/ui-consistency-remediation-plan.md](../../plans/ui-consistency-remediation-plan.md)（第 3–4 节、第 6.1 节、第 8 节 Phase 3）
  - [docs/design/decisions.md](../../design/decisions.md#addendum-2026-12-09--全站界面排版组件槽位与读者端阅读网格一致性收敛p2-e30--approved)（Addendum 2026-12-09）
  - [docs/design/admin-workspace-layout-spec.md](../../design/admin-workspace-layout-spec.md)（`P2-E21` 44px 紧凑空间栏、1120px 容器断点与 Zen Mode 不变量）
- **核心模块范围**：
  - **详情页扁平化与发布步骤条**：`PageHeader.tsx`（`DetailTabs` 字号提升至 `13px` 并将默认 `hideBreadcrumb` 策略与业务调用对齐）、`SiteManagementView.tsx` 详情态 & `SitePublicationTab.tsx`（去 `<Section>` 内嵌 `<Card>`、`DetailHeader(hideBreadcrumb)`、增设「发布快照 → 候选构建 → 线上生效版本」步骤条、页头消歧「当前线上版本：#N」、站点草稿设置与 `SiteAiSettingsSection` 隔离保存）、`ApiDefinitionDetailView.tsx`。
  - **组织级 7 页面**：`ProjectHub.tsx`（空白模板行改 `AsyncState(variant="inline")`、`32px` 头部按钮）、`OrganizationSettings.tsx`、`OrganizationMembersView.tsx`、`TeamsHub.tsx`、`OrganizationSiteRuntimesView.tsx`（消除 `ListPage` 旧 `summary` 与 `Section` 内嵌 `Card`）、`IdentityIntegration.tsx`、`ApiTokensView.tsx`。
  - **空间工作台与编辑器/审阅台收口**：`SpaceWorkspaceView.tsx`（严守 `44px` 紧凑空间栏基线，收口 `1024×768` 下导入/导出按钮拥挤）、`SpaceSettingsTab.tsx`（清理 `.console-panel`）、`SpaceOverviewTab.tsx` / `SiteThemeTab.tsx` / `AssetPickerModal.tsx`（清零剩余 `transition-all`）、`DocumentEditor.tsx` / `FaqEditorView.tsx` / `SnippetEditorView.tsx` / `RevisionReview.tsx` / `ContentReviewWorkbench.tsx`（非纯角标高频 `<= 11px` 碎字收敛至 `12px`/`13px`）。

## 3. `P2-T142` 核心范围与非目标边界

- **核心范围**：
  1. 站点详情与 API 定义详情扁平化、`DetailTabs` 提字至 `13px`、落地发布步骤条与页头消歧「当前线上版本：#N」。
  2. 组织级全部 7 个页面对齐 `PageHeader.actions` `32px`、`AsyncState(inline)`、无卡中卡与 `CopyableId`。
  3. 严守 `P2-E21` 44px 空间工作台基线的前提下收口 `1024px` 紧凑栏密度，清理编辑器/审阅台非纯角标 `<= 11px` 碎字，清零 `apps/admin-web` 剩余 `transition-all` 与 `.console-panel`（同步收窄 `ui-hygiene-guard.mjs` 白名单）。
  4. 运行相对几何守卫、`ui-hygiene-guard.mjs`、Chromium + `@axe-core/playwright`（`1440×900` / `1024×768` / `390×844`）与全仓校验。
- **非目标边界（严禁越界）**：
  - 严禁回退或改变 `P2-E21` 已冻结的 `44px` 紧凑空间栏、`1120px` 容器抽屉断点或 Zen Mode 语义；
  - 严禁提前删除旧 `DocumentSummaryStrip.tsx` / `DocumentSavedViews.tsx` 或 `ListPage` `@deprecated` `summary`/`toolbar` props（归 `P2-T143` 清退，注意 `ShowcasePatternsSection.tsx` 若留在 `P2-T143` 清退则保持守卫对齐）；
  - 严禁修改后端 API、OpenAPI 契约、数据库迁移或读者端 `apps/site-renderer`。

## 4. 可直接复制的下一会话启动提示词

```text
请按 AGENTS.md 与 docs/README.md 的分层阅读协议，认领并完成 P2-T142（详情页扁平化、组织级 7 页面对齐与空间工作台微字收口）。

参考起点：
- 交接文件：docs/issues/handoffs/P2-T142-next-session.md
- 目标 Issue：docs/issues/phase-2/P2-T142.md
- 前序证据：docs/issues/evidence/P2-T139.md、docs/issues/evidence/P2-T141.md
- 冻结决定：docs/design/decisions.md（Addendum 2026-12-09）与 docs/design/admin-workspace-layout-spec.md
- 实施方案：docs/plans/ui-consistency-remediation-plan.md（第 3–4 节、第 6.1 节、第 8 节 Phase 3）

执行要求：
1. 在当前分支 codex/ui-consistency-remediation 继续推进（保留工作区已有改动，不自动 push）。
2. 完成详情页扁平化与发布步骤条：DetailTabs 字号提升至 13px，SiteManagementView 详情态与 ApiDefinitionDetailView 去除 Section 内嵌 Card 并默认 hideBreadcrumb={true}（保留统一 32px 返回按钮）；站点发布页增设「发布快照 → 候选构建 → 线上生效版本」步骤条且页头消歧为「当前线上版本：#N」，隔离站点草稿与 SiteAiSettingsSection。
3. 对齐组织级全部 7 个页面（ProjectHub、OrganizationSettings、OrganizationMembersView、TeamsHub、OrganizationSiteRuntimesView、IdentityIntegration、ApiTokensView）：统一 32px 头部按钮、ProjectHub 空白行改用 AsyncState(inline)、消除 OrganizationSiteRuntimesView 的旧 ListPage summary 与 Section 内嵌 Card。
4. 严守 P2-E21 44px 空间工作台基线收口 SpaceWorkspaceView 在 1024px 下的紧凑栏按钮密度；清理 SpaceSettingsTab 的 .console-panel 与 apps/admin-web 剩余 transition-all（SpaceOverviewTab、SiteThemeTab、AssetPickerModal），并收口 DocumentEditor / FaqEditorView / SnippetEditorView / RevisionReview / ContentReviewWorkbench 高频非角标 <= 11px 碎字至 12px/13px。
5. 同步收窄 ui-hygiene-guard.mjs 白名单（admin-web transition-all 与 .console-* 清零），严禁删除 DocumentSummaryStrip / DocumentSavedViews / ListPage 旧槽位定义（归 P2-T143）或改动后端/OpenAPI/site-renderer。
6. 更新并运行 apps/admin-web 全量单测，运行 ui-hygiene-guard.mjs、ui-geometry-guard.mjs 与 Playwright + axe-core 实测（1440×900/1024×768/390×844 及 1280×800 工作台基线），运行根级 lint/test/build（PATH 含 Go 1.25.5）；完成自审并生成 evidence/P2-T142.md、更新 registry/README/STATUS 快照与下一交接文件，在当前分支本地提交本次任务代码（不自动 push、不自动开工）。
```

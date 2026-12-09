# P2-T139 Next-Session Handoff — 管理端列表试点（全部文档、FAQ、发布站点列表）

- **当前状态**：[`P2-T138`](../phase-2/P2-T138.md) 已完成（`Done` / `self_review_passed`，自审，证据 [P2-T138.md](../evidence/P2-T138.md)），当前位于分支 `codex/ui-consistency-remediation`（本地未 push）。
- **下一可执行任务**：[`P2-T139`](../phase-2/P2-T139.md)（状态 **`Ready`**，依赖 `P2-T138` 已满足；并行可执行兄弟任务为 [`P2-T140`](../phase-2/P2-T140.md)，均待用户显式调度开工）。

## 1. 当前进度摘要

1. **Phase 0 底座已就绪**：`apps/admin-web/src/components/patterns/` 已交付并导出 `SummaryBar`、`ViewTabs`、`ContextBanner`；`AsyncState(variant="inline", surface="plain"|"dashed")` 与 `CopyableId(truncate={false}, iconOnly)` 已扩展完成；`ListPage` 已完成双轨强类型化（`summaryBar` / `viewTabs` / `filterToolbar` / `contextBanner`，旧 `summary` / `toolbar` 标 `@deprecated`）。
2. **静态与几何守卫脚手架就绪**：
   - `apps/admin-web/scripts/ui-hygiene-guard.mjs` 已建立棘轮 allowlist（`LEGACY_LIST_PAGE_SLOT_ALLOWLIST` 含 `DocumentManagementView.tsx`、`FaqManagementView.tsx`、`SiteManagementView.tsx` 等 8 个文件）；迁移完成后可在试点页验证旧插槽清零并收紧 allowlist。
   - `apps/admin-web/scripts/ui-geometry-guard.mjs` 已验证在 `?demo=fixture` 离线模式下真实运行并采集到基线：`documents` / `faq` / `snippets` 头部按钮当前仍为 `36px`、`summaryBarHeight` 为 `null`。

## 2. 关键代码与契约锚点

- **Issue 与设计规范**：
  - [docs/issues/phase-2/P2-T139.md](../phase-2/P2-T139.md)
  - [docs/plans/ui-consistency-remediation-plan.md](../../plans/ui-consistency-remediation-plan.md)（第 4 节、第 6.1 节、第 7 节、第 8 节 Phase 1）
  - [docs/design/decisions.md](../../design/decisions.md#addendum-2026-12-09--全站界面排版组件槽位与读者端阅读网格一致性收敛p2-e30--approved)（Addendum 2026-12-09）
  - [docs/design/admin-ui-system-spec.md](../../design/admin-ui-system-spec.md)（§5.2 表格行内操作规范，必须完整保留）
- **核心代码位置**：
  - 试点业务页：
    - `apps/admin-web/src/components/documents/DocumentManagementView.tsx`
    - `apps/admin-web/src/components/faqs/FaqManagementView.tsx`（含 `apps/admin-web/src/components/ai/FaqAiJobsBanner.tsx`、`searchService.search` 防抖与 `AbortController`）
    - `apps/admin-web/src/components/sites/SiteManagementView.tsx`（仅列表态；详情态留待 `P2-T142`）
  - 底座模式与守卫：
    - `apps/admin-web/src/components/patterns/`（`SummaryBar.tsx`、`ViewTabs.tsx`、`ContextBanner.tsx`、`PageHeader.tsx`、`FilterToolbar.tsx`）
    - `apps/admin-web/scripts/ui-hygiene-guard.mjs`、`apps/admin-web/scripts/ui-geometry-guard.mjs`
  - 相关测试：`document-management.test.ts`、`faq-management.test.ts`、`p2-t063-sites.test.ts`、`patterns.test.ts`

## 3. `P2-T139` 核心范围与非目标边界

- **核心范围**：
  1. `DocumentManagementView.tsx` 改用 `ListPage` 强类型 `summaryBar`（保留 `hint`）、`viewTabs`（替代 `DocumentSavedViews`，保留不可用视图诚实降级不伪造计数）与 `filterToolbar`；`PageHeader.actions` 按钮统一 `size="sm"`（`32px`）。
  2. `FaqManagementView.tsx` 改用 `SummaryBar`、`ViewTabs`（列表 / 回收站）、`ContextBanner`（独立承载 `FaqAiJobsBanner`）；`FilterToolbar` 去除显式「检索」按钮，改为 **`350ms` 防抖 + `AbortController`** 触发 `searchService.search` 服务端全文检索，展示检索态与「检索覆盖未提交审核草稿与答案正文」提示，支持 `Esc` 清空（IME 组合保护）；头部按钮统一 `32px`。
  3. `SiteManagementView.tsx`（列表态）撤除顶部 4 张大统计卡改用单行水平 `SummaryBar`，对齐 `FilterToolbar`（含刷新 trailing）与 `32px` 头部按钮。
  4. 同步受 DOM 影响的测试并收紧 `ui-hygiene-guard.mjs` 中已迁离的 allowlist 条目；用 Playwright + `ui-geometry-guard.mjs` + `axe-core` 验证三试点页对齐误差 `<= 2px`、头部按钮等高 `32px`、零横向溢出与 0 critical/serious 违规。
- **非目标边界（严禁越界）**：
  - 严禁删除 `DocumentSummaryStrip.tsx`、`DocumentSavedViews.tsx` 或 `ListPage` 旧 `summary`/`toolbar` props（留待 `P2-T143`）；
  - 严禁修改 `SiteManagementView` 详情态（归 `P2-T142`）、`apps/site-renderer`（归 `P2-T140`）或其他管理端模块（归 `P2-T141`/`P2-T142`）；
  - 严禁修改 Go 后端、`api/openapi.yaml` 或数据库迁移；不得将服务端游标/权限与诚实降级行为改坏。

## 4. 可直接复制的下一会话启动提示词

```text
请按 AGENTS.md 与 docs/README.md 的分层阅读协议，认领并完成 P2-T139（管理端列表试点：全部文档、FAQ、发布站点列表）。

参考起点：
- 交接文件：docs/issues/handoffs/P2-T139-next-session.md
- 目标 Issue：docs/issues/phase-2/P2-T139.md
- 前序证据：docs/issues/evidence/P2-T138.md
- 冻结决定：docs/design/decisions.md（Addendum 2026-12-09 — P2-E30 / APPROVED）与 docs/design/admin-ui-system-spec.md（§5.2）
- 实施方案：docs/plans/ui-consistency-remediation-plan.md（第 4、6.1、7、8 节 Phase 1-Admin）

执行要求：
1. 在当前分支 codex/ui-consistency-remediation 继续推进（保留工作区已有改动，不自动 push）。
2. 将 DocumentManagementView.tsx、FaqManagementView.tsx、SiteManagementView.tsx（仅列表态）迁入 ListPage 强类型 summaryBar / viewTabs / filterToolbar / ContextBanner，并将 PageHeader.actions 统一为 size="sm"（32px）；同步移除 ui-hygiene-guard.mjs 中这三个文件的 LEGACY_LIST_PAGE_SLOT_ALLOWLIST 条目。
3. FAQ 管理去除显式「检索」按钮并实现 350ms 防抖 + AbortController 触发 searchService.search 服务端全文检索，保留草稿/答案覆盖提示与 Esc 清空（IME 保护）。
4. 严禁删除旧 DocumentSummaryStrip.tsx / DocumentSavedViews.tsx 或 ListPage 旧插槽；严禁修改站点详情态、apps/site-renderer 或后端/OpenAPI/迁移。
5. 同步更新并运行相关单测（document-management / faq-management / p2-t063-sites 等），运行 pnpm --filter @docfabric/admin-web lint/test/build、根级 pnpm lint/test/build，并用 Playwright + ui-geometry-guard.mjs + axe-core 验证三试点页 1440×900/1024×768/390×844 相对几何与无障碍（0 critical/serious）；完成自审并生成 evidence/P2-T139.md、更新 registry/README/STATUS 快照与下一交接文件（不自动开工）。
```

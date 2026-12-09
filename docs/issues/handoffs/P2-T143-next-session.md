# P2-T143 Next-Session Handoff — 旧过渡组件清退、硬守卫接入与全量联合验收

- **当前状态**：[`P2-T138`](../phase-2/P2-T138.md)（[证据](../evidence/P2-T138.md)）、[`P2-T139`](../phase-2/P2-T139.md)（[证据](../evidence/P2-T139.md)）、[`P2-T140`](../phase-2/P2-T140.md)（[证据](../evidence/P2-T140.md)）、[`P2-T141`](../phase-2/P2-T141.md)（[证据](../evidence/P2-T141.md)）与 [`P2-T142`](../phase-2/P2-T142.md)（[证据](../evidence/P2-T142.md)）均已完成（`Done` / `self_review_passed`，自审），当前位于分支 `codex/ui-consistency-remediation`（本地提交未 push）。
- **下一可执行任务**：[`P2-T143`](../phase-2/P2-T143.md)（状态 **`Ready`**，依赖 `P2-T142` 已满足；待用户显式调度开工）。

## 1. 当前进度摘要

1. **Phase 0～Phase 3 已全部收口**：
   - `P2-T138`～`P2-T142` 已完成组合层底座、全管理端列表/设置/Dashboard/素材库、读者端双网格与 5 模板减噪、详情页扁平化与发布步骤条、组织级全部 7 页对齐，以及空间工作台 `44px` 紧凑栏密度与编辑器碎字收口。
2. **卫生守卫白名单当前状态（`apps/admin-web/scripts/ui-hygiene-guard.mjs`）**：
   - `LEGACY_ADMIN_TRANSITION_ALL_ALLOWLIST`：已清零（`0` 项）；
   - `LEGACY_CONSOLE_CLASS_ALLOWLIST`：组件消费点已清零（`0` 项；`apps/admin-web/src/index.css` 中的 `.console-page-title` / `.console-panel` 定义及 `ShowcasePatternsSection.tsx` / `UiShowcasePage.tsx` 清理留在本任务）；
   - `LEGACY_LIST_PAGE_SLOT_ALLOWLIST`：仅剩 `1` 项（`apps/admin-web/src/components/dev/ShowcasePatternsSection.tsx`）；
   - `LEGACY_SECTION_NESTED_CARD_ALLOWLIST`：仅剩 `1` 项（`apps/admin-web/src/components/ai/AiUsageSummaryCard.tsx`，按需评估清退或合并展示）。

## 2. 关键代码与契约锚点

- **Issue 与设计规范**：
  - [docs/issues/phase-2/P2-T143.md](../phase-2/P2-T143.md)
  - [docs/plans/ui-consistency-remediation-plan.md](../../plans/ui-consistency-remediation-plan.md)（第 7 节、第 8 节 Phase 4）
  - [docs/design/decisions.md](../../design/decisions.md#addendum-2026-12-09--全站界面排版组件槽位与读者端阅读网格一致性收敛p2-e30--approved)（Addendum 2026-12-09）
  - [docs/design/STATE-ACCEPTANCE-MATRIX.md](../../design/STATE-ACCEPTANCE-MATRIX.md)
  - [docs/design/admin-ui-migration-inventory.json](../../design/admin-ui-migration-inventory.json)
- **清退与守卫核心模块**：
  - 待删除旧过渡文件：`apps/admin-web/src/components/documents/DocumentSummaryStrip.tsx`、`apps/admin-web/src/components/documents/DocumentSavedViews.tsx`；
  - `PageHeader.tsx`：`ListPage` 标记为 `@deprecated` 的 `summary` / `toolbar` 自由 `ReactNode` props（及 `ShowcasePatternsSection.tsx` / `p2-t066-cleanup-boundaries.test.ts` 同步更新）；
  - `apps/admin-web/src/index.css`：清理 `.console-panel` / `.console-page-title` 等无消费过渡样式类；
  - `apps/admin-web/scripts/ui-hygiene-guard.mjs` 与 `apps/admin-web/scripts/ui-geometry-guard.mjs`：全部白名单归零（或明确闭环），并将静态卫生守卫与跨页相对几何守卫接入常规回归门禁。

## 3. `P2-T143` 核心范围与非目标边界

- **核心范围**：
  1. 清退 `DocumentSummaryStrip.tsx`、`DocumentSavedViews.tsx`、`ListPage` `@deprecated` `summary`/`toolbar` 自由插槽与 `index.css` `.console-panel`/`.console-page-title`；同步更新 `admin-ui-migration-inventory.json`、`ShowcasePatternsSection.tsx` 与受影响单测。
  2. 收紧 `ui-hygiene-guard.mjs` 全部允许列表清零，并将 `ui-hygiene-guard.mjs` 与 `ui-geometry-guard.mjs` 正式接入常规回归脚本/单测（覆盖管理端与读者端阅读流网格/零横向溢出断言）。
  3. 执行双端联合验收（Playwright Chromium + `@axe-core/playwright`，**0 critical / 0 serious**，三档视口 `1440×900` / `1024×768` / `390×844`）：管理端 **4 套主题 × 明暗双态** + 读者端 **5 套模板 × 明暗双态**（含首页、文档、FAQ 索引/详情、搜索、API Catalog/Reference、404/401/403），留存三档视口视觉核对截图索引。
  4. 运行全仓门禁（`pnpm validate-contracts`、`pnpm codegen:check`、`pnpm lint`、`pnpm test`、`pnpm build`），生成 `docs/issues/evidence/P2-T143.md`（与机读报告）及批次收口交接 `docs/issues/handoffs/P2-E30-closeout-next-session.md`。
- **非目标边界（严禁越界）**：
  - 不引入易受宿主机字体渲染抖动影响的像素级截图 diff 作为 CI 硬阻断门禁（仅保留核对截图资产）；
  - 不重开既有历史阶段 Gate（`P0-EXIT`～`P8-EXIT`）；
  - 不更改后端业务逻辑、OpenAPI 契约（`validate-contracts`、`codegen:check` 必须不变通过）或数据库迁移；
  - 未获用户明确授权，严禁执行 `git push`、合并主干或部署发布。

## 4. 可直接复制的下一会话启动提示词

```text
请按 AGENTS.md 与 docs/README.md 的分层阅读协议，认领并完成 P2-T143（旧过渡组件清退、硬守卫接入与全量联合验收）。

参考起点：
- 交接文件：docs/issues/handoffs/P2-T143-next-session.md
- 目标 Issue：docs/issues/phase-2/P2-T143.md
- 前序证据：docs/issues/evidence/P2-T140.md、docs/issues/evidence/P2-T141.md、docs/issues/evidence/P2-T142.md
- 冻结决定：docs/design/decisions.md（Addendum 2026-12-09）、docs/design/STATE-ACCEPTANCE-MATRIX.md
- 实施方案：docs/plans/ui-consistency-remediation-plan.md（第 7 节、第 8 节 Phase 4）

执行要求：
1. 在当前分支 codex/ui-consistency-remediation 继续推进（保留本地历史提交，不自动 push、不合并主干）。
2. 清退旧过渡组件与废弃接口：删除 DocumentSummaryStrip.tsx 与 DocumentSavedViews.tsx、删除 PageHeader.tsx 中 ListPage @deprecated 的 summary/toolbar props、清理 apps/admin-web/src/index.css 中的 .console-panel/.console-page-title，并同步更新 ShowcasePatternsSection.tsx、admin-ui-migration-inventory.json 与相关单测（如 p2-t066-cleanup-boundaries.test.ts）。
3. 将 ui-hygiene-guard.mjs 全部过渡白名单清零（包含 ShowcasePatternsSection 与 AiUsageSummaryCard 检查），并将静态代码卫生守卫与跨页相对几何守卫正式接入常规回归流程（覆盖管理端 h1/按钮/数据面基线及读者端 760px 阅读流与 0 溢出断言）。
4. 执行全量联合验收（Chromium + @axe-core/playwright，0 critical/serious）：覆盖管理端 4 主题 × 明暗双态 × 1440×900/1024×768/390×844 与读者端 5 模板 × 明暗双态 × 三档视口（含首页、文档、FAQ 索引/详情、搜索、API Catalog/Reference、404/401/403），留存三档视口截图核对资产（不作像素 diff 硬阻断）。
5. 运行 @docfabric/ui、@docfabric/admin-web、@docfabric/site-renderer 各自 lint/test/build 及根级 pnpm validate-contracts && pnpm codegen:check && pnpm lint && pnpm test && pnpm build（PATH 含 Go 1.25.5）。
6. 同步更新 ui-consistency-remediation-plan.md 与相关设计文档状态、完成自审并生成 evidence/P2-T143.md、更新 registry/phase-2 README/STATUS 快照与 P2-E30-closeout-next-session.md，在当前分支本地提交（不自动 push）。
```

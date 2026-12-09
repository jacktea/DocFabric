# P2-E30 Closeout Handoff（全站界面排版、组件槽位与读者端阅读网格一致性收敛完成）

- 上一已完成批次：`P2-E30`（`P2-T138`、`P2-T139`、`P2-T140`、`P2-T141`、`P2-T142`、`P2-T143` 全部 `Done` / `self_review_passed`）
- 当前分支与状态：`codex/ui-consistency-remediation`（包含 `P2-E30` 本地提交，**尚未 push，也未合并主干**）
- 状态：批次收口完毕，等待用户明确下一步调度（合并评估 / `git push` / 后续 Phase 任务授权）

## 1. 当前进度摘要

`P2-E30` 全部 6 项 Issue 已交付完毕并通过全量联合验收与根级门禁：

- `P2-T138`（[证据](../evidence/P2-T138.md)）：建立组合层（`SummaryBar`、`ViewTabs`、`ContextBanner`）、扩展 `AsyncState(inline)` 与 `CopyableId`、`ListPage` 双轨强类型化、清零 `packages/ui` `transition-all` 并补齐 `prefers-reduced-motion`、初始化静态卫生守卫与跨页几何守卫。
- `P2-T139`（[证据](../evidence/P2-T139.md)）：完成管理端 `DocumentsPage` 与 `DocumentDetail`、`CollectionsPage` 列表与编辑态收敛试点。
- `P2-T140`（[证据](../evidence/P2-T140.md)）：统一读者端阅读流（`<= 760px`）与宽画布（`1200px`/`1360px`）双网格，完成 5 套主题模板首页降噪、API Catalog/Reference 收口、FAQ/Search/404/401/403 对齐。
- `P2-T141`（[证据](../evidence/P2-T141.md)）：完成管理端项目级其余列表、设置、Dashboard 与素材库收口。
- `P2-T142`（[证据](../evidence/P2-T142.md)）：完成管理端详情页、组织级 7 页、空间工作台与微字（`text-[11px]`）收口。
- `P2-T143`（[证据](../evidence/P2-T143.md)）：清退 `DocumentSummaryStrip.tsx`、`DocumentSavedViews.tsx`、`ListPage` 废弃 `summary`/`toolbar` props 与 `.console-panel`/`.console-page-title`；将 `ui-hygiene-guard.mjs` 全部 4 个棘轮白名单清零并接入 `admin-web` `lint`；将 `ui-geometry-guard.mjs`（管理端 + 读者端）接入 `test:geometry`；修复 `calendar.tsx` 跨月按钮与 `--kdoc-tok-com` 浅色对比度缺陷；完成 Chromium + `@axe-core/playwright` `282/282 PASS` 联合验收与全仓库根级 `validate-contracts && codegen:check && lint && test && build`。

## 2. 核心代码、守卫与证据锚点

- 设计决策与方案：
  - `docs/design/decisions.md`（Addendum 2026-12-09）
  - `docs/plans/ui-consistency-remediation-plan.md`
  - `docs/design/admin-ui-migration-inventory.json`（`215` TSX 文件在册，`retired_shims` 记录已清退过渡组件）
- 守卫与回归入口：
  - `apps/admin-web/scripts/check-ui-boundaries.mjs`（包边界 + 已清退垫片/旧类名防回流）
  - `apps/admin-web/scripts/ui-hygiene-guard.mjs`（已接入 `pnpm --filter @docfabric/admin-web lint`，全部白名单为 `Set([])`）
  - `apps/admin-web/scripts/ui-geometry-guard.mjs`（已接入 `admin-web` 与 `site-renderer` 的 `test:geometry`）
- 收口验收与报告：
  - `docs/issues/evidence/P2-T143.md`
  - `docs/issues/evidence/P2-T143-acceptance.mjs`
  - `docs/issues/evidence/P2-T143-report.json`

## 3. 非目标与不可破坏边界

- **零后端 / 零契约 / 零数据库改动**：`P2-E30` 全程不修改 Go 后端、OpenAPI 契约、数据库迁移或 Publication 工件结构。
- **不重开既有历史门禁**：`P2-G*`、`P3-G*`、`P8-G*` 等历史已通过门禁保持不变。
- **截图不作像素 diff 硬阻断**：`docs/issues/evidence/screenshots/P2-T143/` 已由 `.gitignore` 忽略，留作三档视口人工核验；回归阻断仅依赖 `ui-hygiene-guard`、`ui-geometry-guard` 与 `@axe-core/playwright`。
- **禁止未经授权 push 或合并主干**：当前改动仅在本地分支 `codex/ui-consistency-remediation` 提交。

## 4. 下一会话可直接复制的启动提示词

```text
请先按 AGENTS.md 与 docs/README.md 的分层阅读协议，读取：
- STATUS.md
- docs/issues/handoffs/P2-E30-closeout-next-session.md
- docs/issues/evidence/P2-T143.md

当前分支为 codex/ui-consistency-remediation（P2-E30 / P2-T138～P2-T143 已全部本地完成并通过全量验收，尚未 push 或合并主干）。请确认我的下一条明确指令后再执行动作，不要在未获授权前 push、merge 或启动其他 Planned 任务。
```

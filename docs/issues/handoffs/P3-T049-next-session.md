# Next Session Handoff — P3-T049（`P3-E11` 真实隔离全栈联合验收、`0002→0003` 无损升级演练与批次收口）

- 交接生成时间：2026-12-11
- 当前分支：`codex/p3-e11-seo-redirects-ai`
- 前置完成任务：[`P3-T044`](../phase-3/P3-T044.md)（`Done`）、[`P3-T045`](../phase-3/P3-T045.md)（`Done`，证据 [`P3-T045.md`](../evidence/P3-T045.md)）、[`P3-T046`](../phase-3/P3-T046.md)（`Done`，证据 [`P3-T046.md`](../evidence/P3-T046.md)）、[`P3-T047`](../phase-3/P3-T047.md)（`Done`，证据 [`P3-T047.md`](../evidence/P3-T047.md)）、[`P3-T048`](../phase-3/P3-T048.md)（已于 2026-12-11 标记 `Done` / `self_review_passed`，证据 [`P3-T048.md`](../evidence/P3-T048.md)）
- 当前可执行任务：[`P3-T049`](../phase-3/P3-T049.md) 依赖 `P3-T047` 与 `P3-T048`（均已 `Done`），现已转为 **`Ready`** 待用户授权启动。

## 1. 当前进度摘要

- **契约与 Core 已就绪（`P3-T044` + `P3-T045`）**：
  - OpenAPI `0.96.0`（272 操作）与 `0003_site_seo_and_redirects.sql`（142 表 / 42 触发器）已落地；Core 已实现 6 个分发设置与重定向操作、`resolveRuntimeEntrypoint` O(1) 重定向查询、DFS 环路检测、`scheduleSiteInvalidation` 与 `272/272` 零豁免集成回归。
- **Reader 端 SEO / 301 / AI-Ready 已就绪（`P3-T046` + `P3-T047`）**：
  - `@docfabric/kdoc-renderer/markdown` 与 `apps/site-renderer` 已完整实现 `/robots.txt`、`/sitemap.xml`、SEO Meta/JSON-LD、公开/受限 301 重定向、`/llms.txt`、`/llms-full.txt`（UTF-8 文档边界截断）、`*.md`、阅读页「复制为 Markdown」与 `DOCFABRIC_RENDERER_MODE=export` 全套静态产物（含 `_redirects`）。
- **Admin 管理端 UI 已就绪（`P3-T048`）**：
  - [`apps/admin-web/src/services/siteDistributionService.ts`](../../../apps/admin-web/src/services/siteDistributionService.ts) 已接入全部 6 个分布与重定向操作（强 `ETag`/`If-Match`、`Idempotency-Key`、`403`/`404`/`409`/`412`/`422`/`428` 与 `?demo=fixture` 状态机）；
  - [`SiteSettingsDistributionSection.tsx`](../../../apps/admin-web/src/components/sites/SiteSettingsDistributionSection.tsx) 已接入 `SiteManagementView`（保持 9 个顶栏页签不变，扩展 `settingsSubTab` 为 `"draft" | "ai" | "distribution"`）；
  - [`SiteRedirectsSection.tsx`](../../../apps/admin-web/src/components/sites/SiteRedirectsSection.tsx) 已接入 [`SiteEntrypointsTab.tsx`](../../../apps/admin-web/src/components/sites/SiteEntrypointsTab.tsx)（搜索过滤、新建/编辑弹窗、环路/冲突字段定位、强 `If-Match` 删除确认、`_redirects` & Nginx 导出弹窗）；
  - [`SiteNavigationTab.tsx`](../../../apps/admin-web/src/components/sites/SiteNavigationTab.tsx) 已落地改 Slug 保存后非阻断批量创建 `301` 建议流。
- **本批次最后一步（`P3-T049`）**：
  - 完成隔离全栈（Docker PostgreSQL 17.2 + RustFS + Meilisearch v1.55 + 真实 Go Core 内嵌 `/admin/` + 真实 Go Worker + 多站点 `site-renderer` + Playwright Chromium & `@axe-core/playwright`）连续两轮全绿验收（S1～S8）与 `0002 → 0003` 存量库 140 表逐字节 `md5(row_to_json)` 无损升级演练，运行全仓门禁并收口 `P3-E11`。

## 2. 关键代码与契约锚点

- 计划与规格：
  - [`docs/issues/phase-3/P3-T049.md`](../phase-3/P3-T049.md)
  - [`docs/adr/ADR-068-seo-redirects-and-ai-ready-distribution.md`](../../adr/ADR-068-seo-redirects-and-ai-ready-distribution.md)
  - [`docs/design/seo-redirects-and-ai-ready-spec.md`](../../design/seo-redirects-and-ai-ready-spec.md)
  - [`docs/plans/seo-redirects-and-ai-ready-plan.md`](../../plans/seo-redirects-and-ai-ready-plan.md) §2
- 可参考的既往真实栈联合验收脚手架：
  - [`docs/issues/evidence/P3-T043-e2e-report.json`](../evidence/P3-T043-e2e-report.json) 与 [`docs/issues/evidence/P3-T043.md`](../evidence/P3-T043.md)（或仓库中既有 `P3-T043` / `P3-T036` 联合验收脚本）
- 管理端测试锚点（`data-testid`）：
  - `site-settings-tab-distribution`、`dist-disallow-warning`
  - `redirects-export-btn`、`redirects-add-btn`、`redirects-search-input`、`redirect-edit-<id>`、`redirect-delete-<id>`、`redirect-submit-btn`、`export-tab-cloudflare`、`export-tab-nginx`、`copy-cloudflare-redirects-btn`、`copy-nginx-redirects-btn`
  - `nav-slug-redirect-suggestion`、`nav-slug-redirect-create-btn`、`nav-slug-redirect-skip-btn`

## 3. 非目标与重要约束

- **禁止**未经用户调度自动 `git push` 或合并 `main`；禁止重开 `P0-EXIT`～`P8-EXIT` 历史门禁。
- **注意嵌入构建**：若在验收前构建真实 Go Core 二进制（`docfabric-server` 内嵌 `/admin/`），请先执行 `console:embed` 或对应嵌入构建流程，确保内嵌静态产物包含 `P3-T048` 最新的 `admin-web` 构建！
- **Go 工具链前置**：`PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH" GOTOOLCHAIN=local`。
- 若全栈联调中发现真实缺陷，须就地修复并补充回归测试，再重跑完整两轮 `round-1` + `round-2` 全绿验收。

## 4. 下一会话启动提示词（可直接复制）

```text
请严格遵守 AGENTS.md 与 docs/README.md 的分层阅读协议，先行读取：
1. docs/issues/registry.json（确认 P3-T047 与 P3-T048 均为 Done，P3-T049 已 Ready）
2. docs/issues/phase-3/P3-T049.md 与 docs/issues/handoffs/P3-T049-next-session.md
3. docs/adr/ADR-068-seo-redirects-and-ai-ready-distribution.md 与 docs/design/seo-redirects-and-ai-ready-spec.md

目标：在当前分支 `codex/p3-e11-seo-redirects-ai` 认领并完成 P3-T049（`P3-E11` 真实隔离全栈联合验收、`0002→0003` 无损升级演练与批次收口）：
1. 数据库双路径演练（S1）：空库 `0001..0003` 校验（142 表 / 42 `z_core_change` 触发器），以及存量 `0002 → 0003` 升级前后对全部 140 张既有表执行 `md5(row_to_json)` 多集比对（零漂移、零伪造审计、缺行默认读回）。
2. 全栈联调自动化验收脚本 `docs/issues/evidence/P3-T049-acceptance.mjs`（Docker 隔离 PostgreSQL 17.2 + RustFS + Meilisearch + 真实 Go Core 内嵌最新 `/admin/` + 真实 Go Worker + 单一多站点 `site-renderer` + Playwright Chromium & `@axe-core/playwright`），连续两轮 `round-1` + `round-2` 全绿覆盖 S2～S7（公开 SEO、实时 301 与导航改 slug 补 301、AI-Ready `/llms.txt`/`/llms-full.txt` 超限截断/`*.md`/复制 Markdown、受限站 401→登录 200→撤权 403 防泄露、`DOCFABRIC_RENDERER_MODE=export` 静态导出、管理端权限/归档/412 保留输入与 1440/390 明暗双主题 axe 0、0 pageerror），输出 `docs/issues/evidence/P3-T049-report.json` 与 `docs/issues/evidence/P3-T049.md`。若发现真实缺陷，就地修复并补回归测试后重跑两轮。
3. 全仓根级门禁（前置 `PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH" GOTOOLCHAIN=local`）：跑通 `pnpm toolchain:check && pnpm validate-contracts && pnpm codegen:check && pnpm db:smoke && pnpm db:constraints && pnpm core:integration && pnpm worker:smoke && pnpm lint && pnpm test && pnpm build`。
4. 同步更新 `registry.json`、`docs/issues/phase-3/P3-T049.md` Execution Record、`docs/issues/phase-3/README.md`、`STATUS.md`、`docs/plans/ROADMAP.md` 与 `docs/issues/handoffs/P3-E11-closeout-next-session.md`（下一候选 `v1.1` 批次 B 双端 MCP Server），不要自动 push 或合并 `main`。
```

# Next Session Handoff — P3-T048（管理端「SEO 与 AI 分发」设置、路径重定向管理与改 Slug 一键补 301）

- 交接生成时间：2026-12-10
- 当前分支：`codex/p3-e11-seo-redirects-ai`
- 前置完成任务：[`P3-T044`](../phase-3/P3-T044.md)（`Done`）、[`P3-T045`](../phase-3/P3-T045.md)（`Done`，证据 [`P3-T045.md`](../evidence/P3-T045.md)）、[`P3-T046`](../phase-3/P3-T046.md)（`Done`，证据 [`P3-T046.md`](../evidence/P3-T046.md)）、[`P3-T047`](../phase-3/P3-T047.md)（已于 2026-12-10 标记 `Done` / `self_review_passed`，证据 [`P3-T047.md`](../evidence/P3-T047.md)）
- 当前可执行任务：[`P3-T048`](../phase-3/P3-T048.md) 依赖 `P3-T045`（已 `Done`），当前为 **`Ready`** 待用户授权启动；待 `P3-T048` 完成后，[`P3-T049`](../phase-3/P3-T049.md)（依赖 `P3-T047` + `P3-T048`）将转为 `Ready`。

## 1. 当前进度摘要

- **Core 与契约已就绪（`P3-T044` + `P3-T045`）**：
  - OpenAPI `0.96.0`（272 操作）与 `@docfabric/core-client` 已生成 6 个新管理端操作：`getSiteDistributionSettings`、`replaceSiteDistributionSettings`、`listSiteRedirects`、`createSiteRedirect`、`updateSiteRedirect`、`deleteSiteRedirect`；
  - `SiteRedirect` 已携带强 `etag`，`PUT /sites/{siteId}/distribution-settings`、`PATCH/DELETE /sites/{siteId}/redirects/{redirectId}` 强制校验 `If-Match`（412 冲突），`POST /sites/{siteId}/redirects` 强制 `Idempotency-Key`，DFS 环路校验返回 `422 SITE_REDIRECT_CYCLE`、冲突返回 `409 SITE_REDIRECT_CONFLICT`、归档返回 `409 ARCHIVED`；提交后 Core 自动推送 `scheduleSiteInvalidation`。
- **Reader 端 SEO / 301 / AI-Ready 已就绪（`P3-T046` + `P3-T047`）**：
  - `apps/site-renderer` 已完整落地 `/robots.txt`、`/sitemap.xml`、SEO Meta/JSON-LD、公开/受限 301 重定向、`/llms.txt`、`/llms-full.txt`、单页 `*.md`、阅读页「复制为 Markdown」按钮与 `DOCFABRIC_RENDERER_MODE=export` 静态产物（含 `_redirects`）。
- **本任务唯一剩余前端侧实施（`P3-T048`）**：
  - 在 `apps/admin-web` 消费 `@docfabric/core-client` `0.96.0` 新增操作，落地「设置 → SEO 与 AI 分发」子页签、「域名与入口 → 路径重定向（301/302）」CRUD 与静态导出弹窗、以及「导航 → 改 slug 一键补 301」非阻断建议流。

## 2. 关键代码与契约锚点

- 契约与类型：
  - [`api/openapi.yaml`](../../../api/openapi.yaml)（`getSiteDistributionSettings`、`replaceSiteDistributionSettings`、`listSiteRedirects`、`createSiteRedirect`、`updateSiteRedirect`、`deleteSiteRedirect`、`SiteDistributionSettings`、`SiteRedirect`）
  - [`packages/core-client/`](../../../packages/core-client/)（已由 `pnpm codegen` 同步 `0.96.0` 客户端）
- 目标改造参考文件（`apps/admin-web`）：
  - [`apps/admin-web/src/services/siteService.ts`](../../../apps/admin-web/src/services/siteService.ts)（或拆分专用 `siteDistributionService.ts` + `?demo=fixture` 状态机）
  - [`apps/admin-web/src/components/sites/SiteManagementView.tsx`](../../../apps/admin-web/src/components/sites/SiteManagementView.tsx)（保持 9 个顶栏页签不变，扩展 `settingsSubTab` 为 `"draft" | "ai" | "distribution"`）
  - [`apps/admin-web/src/components/sites/SiteAiSettingsSection.tsx`](../../../apps/admin-web/src/components/sites/SiteAiSettingsSection.tsx)（子页签样式与权限/412 冲突重载参照）
  - [`apps/admin-web/src/components/sites/SiteEntrypointsTab.tsx`](../../../apps/admin-web/src/components/sites/SiteEntrypointsTab.tsx)（在入口列表下方接入 `SiteRedirectsSection`）
  - [`apps/admin-web/src/components/sites/SiteNavigationTab.tsx`](../../../apps/admin-web/src/components/sites/SiteNavigationTab.tsx)（保存导航后对比新旧内路径，触发改 slug 一键补 `301` 非阻断建议）
  - [`docs/design/admin-ui-migration-inventory.json`](../../design/admin-ui-migration-inventory.json) 与 UI 守卫脚本

## 3. 非目标与重要约束

- **严禁修改** Core Go 后端（`backend/`）、`api/openapi.yaml`、`0001`～`0003` 迁移或 `apps/site-renderer`。
- **严格遵守 `P2-E30` UI 一致性与卫生守卫**：
  - 不新增 `SITE_TABS` 顶栏页签（继续保持 9 个）；
  - 复用 `@docfabric/ui` 原语（`Section`、`DataTable`、`FilterToolbar`、`ModalDialog`、`ConfirmAction`、`StatusBadge` 等）与 `OverlayFocusRestorer` 恢复焦点，零过渡样式/零未授权原生组件/零白名单回退；
  - 权限与冲突不变量：`viewer`/非负责人只读、归档项目禁用写操作、强 `If-Match` 412 保留当前表单输入并支持确认重载、`422 SITE_REDIRECT_CYCLE` 与 `409 SITE_REDIRECT_CONFLICT` 精确字段定位；
  - `pnpm --dir apps/admin-web lint`（含 `check-ui-boundaries.mjs`）、`pnpm --dir apps/admin-web test`、`pnpm --dir apps/admin-web build` 与根级 `pnpm lint && pnpm test && pnpm build` 必须全绿。

## 4. 下一会话启动提示词（可直接复制）

```text
请严格遵守 AGENTS.md 与 docs/README.md 的分层阅读协议，先行读取：
1. docs/issues/registry.json（确认 P3-T045 与 P3-T047 均为 Done，P3-T048 已 Ready）
2. docs/issues/phase-3/P3-T048.md 与 docs/issues/handoffs/P3-T048-next-session.md
3. docs/adr/ADR-068-seo-redirects-and-ai-ready-distribution.md（§D5）与 docs/design/seo-redirects-and-ai-ready-spec.md（§1、§2.1、§3、§6）

目标：在当前分支 `codex/p3-e11-seo-redirects-ai` 认领并完成 P3-T048（管理端「SEO 与 AI 分发」设置、路径重定向管理与改 Slug 一键补 301）：
1. 服务层与 `?demo=fixture` 状态机：在 `apps/admin-web/src/services/siteService.ts`（或专用 `siteDistributionService.ts`）接入 `getSiteDistributionSettings`、`replaceSiteDistributionSettings`、`listSiteRedirects`、`createSiteRedirect`、`updateSiteRedirect`、`deleteSiteRedirect`，完整处理强 `ETag` / `If-Match`、`Idempotency-Key`、`403`/`404`/`409`（`ARCHIVED` / `SITE_REDIRECT_CONFLICT`）/`412`/`422`（`SITE_REDIRECT_CYCLE`）并在 `?demo=fixture` 提供真实可测状态机。
2. 「设置 → SEO 与 AI 分发」子页签（`SiteSettingsDistributionSection.tsx`）：在 `SiteManagementView.tsx` 保持 9 个顶栏页签不变，将 `settingsSubTab` 扩展为 `"draft" | "ai" | "distribution"`，支持全部 6 项分布字段、禁止 `Sitemap:` 预校验、成员/归档只读与 `412` 保留当前输入重载。
3. 「域名与入口 → 路径重定向」分区（`SiteRedirectsSection.tsx`）：接入 `SiteEntrypointsTab.tsx`，支持搜索过滤、新建/编辑弹窗（`301`/`302`/`307`/`308`、环路/冲突精确字段报错）、强 `If-Match` 删除确认、`OverlayFocusRestorer` 焦点恢复与「导出静态重定向配置」只读弹窗（Cloudflare `_redirects` 与 Nginx `location` 一键复制）。
4. 「导航 → 改 Slug 一键补 301」：在 `SiteNavigationTab.tsx` 保存导航后对比旧/新内路径，为发生改变且尚无对应 `sourcePath` 重定向的页面弹出非阻断批量创建 `301` 建议（仅写权限且非归档可见）。
5. 约束：不修改 `backend/`、OpenAPI 或 `apps/site-renderer`；严格遵守 `P2-E30` UI 卫生守卫与清单同步。跑通 `pnpm --dir apps/admin-web lint && pnpm --dir apps/admin-web test && pnpm --dir apps/admin-web build` 与根级 `pnpm lint && pnpm test && pnpm build`（Go 命令前置 `PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH" GOTOOLCHAIN=local`），更新 Execution Record / evidence / registry 并生成 `P3-T049` 交接提示词后本地提交代码（不要 push）。
```

# P3-E11 Closeout Handoff — 站点 SEO、实时 301 与 AI-Ready 分发批次完成

- 已完成批次：`P3-E11`（`P3-T044`、`P3-T045`、`P3-T046`、`P3-T047`、`P3-T048`、`P3-T049` 全部 **`Done` / `self_review_passed`**，单模型自审，无独立第二执行者）
- 当前分支 / 状态：`codex/p3-e11-seo-redirects-ai` @ `1a420c53` 本地工作区（含 `P3-T049` 验收与两处缺陷修复，**尚未 commit / push / 合并 `main`**）
- 批次状态：`P3-E11` 已收口；无 `In Progress` / `Ready` 任务
- 下一候选：**`v1.1` 批次 B — DocFabric 双端 MCP Server**（尚未登记，需用户明确调度后再规划/立项，不自动开始）

## 1. 当前进度摘要

`P3-E11` 六项 Issue 已全部完成并通过真实隔离全栈两轮联合验收：

1. `P3-T044`（[证据](../evidence/P3-T044.md)）：OpenAPI `0.96.0` / `272` 操作、迁移 `0003_site_seo_and_redirects.sql`（`142` 表 / `42` 个 `z_core_change` 触发器）。
2. `P3-T045`（[证据](../evidence/P3-T045.md)）：Core 分发设置、301/302/307/308 CRUD、500 条上限、DFS 环路/保留路径校验、O(1) resolve 与 `scheduleSiteInvalidation`。
3. `P3-T046`（[证据](../evidence/P3-T046.md)）：共享 `@docfabric/kdoc-renderer/markdown`、站点 `robots.txt` / `sitemap.xml` / SEO Meta / JSON-LD / 301 运行时。
4. `P3-T047`（[证据](../evidence/P3-T047.md)）：`/llms.txt`、`/llms-full.txt`（UTF-8 文档边界截断）、单页 `*.md`、受限站鉴权、阅读页「复制为 Markdown」与 `DOCFABRIC_RENDERER_MODE=export` 静态导出。
5. `P3-T048`（[证据](../evidence/P3-T048.md)）：管理端「SEO 与 AI 分发」、路径重定向 CRUD/导出、导航改 slug 一键补 301。
6. `P3-T049`（[证据](../evidence/P3-T049.md) · [报告](../evidence/P3-T049-report.json)）：一次性 PostgreSQL 17.2 + RustFS + Meilisearch v1.55 + 真实 Go Core（内嵌 `/admin/`）+ Go Worker + 多站点 `site-renderer` + Playwright Chromium & `@axe-core/playwright`；连续两轮 `round-1` + `round-2` 全绿（`36/36` × 2 = `72` checks，`0 unverified`，`0 pageErrors`，axe 0 critical/serious）；`0002→0003` 全部 140 张既有表 `md5(row_to_json)` 多集逐字节一致；S2～S7 全覆盖且修复两处真实缺陷（V3 `generatedAt` 缺失、导航 slug 301 缺少 Locale 前缀）；根级门禁全部 `exit 0`。

## 2. 关键代码与契约锚点

- 契约与迁移：
  - [`api/openapi.yaml`](../../../api/openapi.yaml)（`0.96.0` / `272` 操作）
  - [`backend/migrations/0003_site_seo_and_redirects.sql`](../../../backend/migrations/0003_site_seo_and_redirects.sql)
  - [`packages/publication-schema/schema-v3.json`](../../../packages/publication-schema/schema-v3.json)（可选 `generatedAt`）
- Core / 运行时：
  - [`backend/internal/core/site_distribution.go`](../../../backend/internal/core/site_distribution.go)
  - [`backend/internal/core/site_redirects.go`](../../../backend/internal/core/site_redirects.go)
  - [`backend/internal/core/runtime_resolve.go`](../../../backend/internal/core/runtime_resolve.go)
  - [`backend/internal/core/publications.go`](../../../backend/internal/core/publications.go)（写 `generatedAt`）
  - [`backend/internal/publicationcontract/v3.go`](../../../backend/internal/publicationcontract/v3.go)
- Reader / Admin：
  - [`apps/site-renderer/src/lib/seo.ts`](../../../apps/site-renderer/src/lib/seo.ts)
  - [`apps/site-renderer/src/lib/aiDistribution.ts`](../../../apps/site-renderer/src/lib/aiDistribution.ts)
  - [`apps/site-renderer/src/middleware.ts`](../../../apps/site-renderer/src/middleware.ts)
  - [`apps/admin-web/src/services/siteDistributionService.ts`](../../../apps/admin-web/src/services/siteDistributionService.ts)
  - [`apps/admin-web/src/components/sites/SiteSettingsDistributionSection.tsx`](../../../apps/admin-web/src/components/sites/SiteSettingsDistributionSection.tsx)
  - [`apps/admin-web/src/components/sites/SiteRedirectsSection.tsx`](../../../apps/admin-web/src/components/sites/SiteRedirectsSection.tsx)
  - [`apps/admin-web/src/components/sites/SiteNavigationTab.tsx`](../../../apps/admin-web/src/components/sites/SiteNavigationTab.tsx)
- 验收证据：
  - [`docs/issues/evidence/P3-T049-acceptance.mjs`](../evidence/P3-T049-acceptance.mjs)
  - [`docs/issues/evidence/P3-T049-report.json`](../evidence/P3-T049-report.json)
  - [`docs/issues/evidence/P3-T049.md`](../evidence/P3-T049.md)

## 3. 非目标与不可破坏边界

- **不自动 push / merge / 部署**：当前改动仍在本地工作区；分支合并、推送与发布需用户明确调度。
- **不重开历史门禁**：`P0-EXIT`～`P8-EXIT` 与 `P3-EXIT` 的既有判决保持。
- **不自动开始批次 B**：`v1.1` 批次 B（双端 MCP Server）尚未登记；下一会话只能按用户授权先做规划/登记，不得直接实现或扩大契约。
- **保持既有安全边界**：读者 MCP 必须绑定 Active Publication 与受限站实时鉴权；管理 MCP 复用 API Token + RBAC，写操作只能进草稿/提审，不得直接激活线上站点。
- **工具链前置**：运行根命令前设置 `PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH"`、`GOTOOLCHAIN=local`。
- **验收截图不入库**：`docs/issues/evidence/screenshots/P3-T049/` 留作人工抽检，按 `.gitignore` 忽略。

## 4. 下一会话可直接复制的启动提示词

```text
请严格遵守 AGENTS.md 与 docs/README.md 的分层阅读协议，先行读取：
1. docs/issues/registry.json（确认 P3-E11 / P3-T044～P3-T049 均为 Done，且无 Ready/In Progress 任务）
2. docs/issues/handoffs/P3-E11-closeout-next-session.md
3. docs/issues/evidence/P3-T049.md 与 docs/issues/evidence/P3-T049-report.json
4. docs/plans/ROADMAP.md 的 v1.1 批次 B（双端 MCP Server）章节

当前分支为 codex/p3-e11-seo-redirects-ai（P3-E11 已本地完成并通过连续两轮真实隔离全栈验收与全仓根级门禁；尚未 commit / push / 合并 main；运行 Go/根命令请前置 PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH" GOTOOLCHAIN=local）。

下一候选为 v1.1 批次 B「DocFabric 双端 MCP Server」，但尚未登记。请先向我确认下一步调度指令：
- 若授权规划批次 B：按 ADR/Spec 先行原则完成 MCP 安全边界、读者侧 /{mountPrefix}/_mcp 与管理侧 /mcp/v1 的契约、鉴权、工具清单与分阶段任务拆解，登记 registry.json；在获进一步实现授权前不要写产品代码。
- 若授权先合并/推送当前分支：等待我明确指令后再执行，不得自动 push 或合并 main。
在获明确授权前不要自动开始实现、扩大契约或重开历史门禁。
```

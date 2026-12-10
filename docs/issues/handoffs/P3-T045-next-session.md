# Next Session Handoff — P3-T045（Core 站点分发设置、301 重定向 CRUD、环路校验与内部解析失效）

- 交接生成时间：2026-12-10
- 当前分支：`codex/p3-e11-seo-redirects-ai`
- 前置完成任务：[`P3-T044`](../phase-3/P3-T044.md)（已于 2026-12-10 标记 `Done` / `self_review_passed`，证据见 [`P3-T044.md`](../evidence/P3-T044.md)）
- 当前候选任务：[`P3-T045`](../phase-3/P3-T045.md)（当前状态 `Ready`，可与 [`P3-T046`](../phase-3/P3-T046.md) 并行开发，等待用户授权启动）

## 1. 当前进度摘要

- `P3-T044` 已完成 OpenAPI `0.95.0 → 0.96.0`（272 操作）、`RuntimeEntrypointResolution` 可选字段（`distribution`、`redirect`）、双端 Go/TS codegen、PostgreSQL 前向迁移 `0003_site_seo_and_redirects.sql`（3 迁移 / 142 表 / 42 `z_core_change`）以及 6 个 `501` 路由存根。
- `scripts/core-integration.mjs` 当前通过 `runtimePendingOperations` 闭集豁免了 6 个 `P3-T044` 新操作，待 `P3-T045` 实现完毕后删除该豁免并实现 `272/272` 零豁免全覆盖。

## 2. 关键代码与契约锚点

- OpenAPI 契约与生成接口：
  - [`api/openapi.yaml`](../../../api/openapi.yaml)（`0.96.0`：`getSiteDistributionSettings`、`replaceSiteDistributionSettings`、`listSiteRedirects`、`createSiteRedirect`、`updateSiteRedirect`、`deleteSiteRedirect`、`RuntimeEntrypointResolution`、`SITE_REDIRECT_CONFLICT`、`SITE_REDIRECT_CYCLE`、`SITE_REDIRECT_LIMIT_EXCEEDED`）
  - [`backend/internal/coreapi/api.gen.go`](../../../backend/internal/coreapi/api.gen.go)（对应 6 个 strict server request/response 模型）
- 数据库迁移表结构：
  - [`backend/migrations/0003_site_seo_and_redirects.sql`](../../../backend/migrations/0003_site_seo_and_redirects.sql)（`public.site_distribution_settings`、`public.site_redirects`、`site_redirects_site_updated_idx`）
- 后端待实现与参考文件：
  - [`backend/internal/core/site_distribution.go`](../../../backend/internal/core/site_distribution.go) & [`site_redirects.go`](../../../backend/internal/core/site_redirects.go)（当前为 `501 ErrNotImplemented` 存根）
  - [`backend/internal/core/runtime_resolve.go`](../../../backend/internal/core/runtime_resolve.go)（补充 `site_distribution_settings` 缺行默认读回与 `site_redirects` O(1) `(site_id, inner_path)` 命中拼合 `mountPrefix`）
  - 参考既有实现：[`backend/internal/core/site_entrypoints.go`](../../../backend/internal/core/site_entrypoints.go)（`canManageSiteEntrypoints`、归档与掩码）、[`backend/internal/core/site_theme.go`](../../../backend/internal/core/site_theme.go)（强 `ETag`/`If-Match` upsert）、[`backend/internal/core/drawings.go`](../../../backend/internal/core/drawings.go)（基于 `outbox_events` 的 `Idempotency-Key` 24h 回放，因 `0003` 无独立 `_requests` 表）、[`backend/internal/core/runtime_invalidate.go`](../../../backend/internal/core/runtime_invalidate.go)（`scheduleSiteInvalidation`）
  - [`backend/internal/core/projects_http.go`](../../../backend/internal/core/projects_http.go)（需将 6 条站点分布/重定向路由接入 `ProjectHandler` 路由表与请求体读取）
  - [`scripts/core-integration.mjs`](../../../scripts/core-integration.mjs) & `backend/internal/server/`（删除 `runtimePendingOperations` 豁免并补齐真实 Go HTTP 集成测试）

## 3. 非目标与重要约束

- **严禁修改** `@docfabric/kdoc-renderer`、`apps/site-renderer` 或 `apps/admin-web`（归 `P3-T046`～`P3-T048`）。
- **严禁修改** OpenAPI `0.96.0` 路由签名或历史迁移 `0001`～`0003` 表结构（除非发现契约阻塞并经审批）。
- 严格执行：
  - `robotsExtraRules` 只允许 `#` 注释、`User-agent:`、`Allow:`、`Disallow:`、`Crawl-delay:` 行，禁止 `Sitemap:` 与未知指令（`422 VALIDATION_FAILED /robotsExtraRules`）；`llmsFullMaxBytes` 范围 `[65536, 10485760]`；
  - `site_redirects` 每站上限 `500` 条（`422 SITE_REDIRECT_LIMIT_EXCEEDED`）；`sourcePath` 归一化（去空白、去尾斜杠、禁止 `/` 与全部保留前缀/后缀如 `/_auth`/`/robots.txt`/`/sitemap.xml`/`/llms.txt`/`/llms-full.txt`/`/search`/`*.md`）；`targetPath` 拦截 `javascript:`/`data:`/`vbscript:`/`//`；DFS 环路检测拒绝自环与多跳环（`422 SITE_REDIRECT_CYCLE` 并定位 `/targetPath`）；
  - 事务内写操作写入审计/事件（注意 `core-integration.mjs` 要求 `core.change.v1` 只覆盖冻结的 40 种 `kind`，因此幂等/专用审计事件请沿用 `drawings.go` 的非 `core.change.v1` 事件或独立结构，切勿破坏 `core.change.v1` 闭集断言！）并在提交后推送 `scheduleSiteInvalidation`。

## 4. 下一会话启动提示词（可直接复制）

```text
请严格遵守 AGENTS.md 与 docs/README.md 的分层阅读协议，先行读取：
1. docs/issues/registry.json（确认 P3-T044 为 Done，P3-T045 为 Ready）
2. docs/issues/phase-3/P3-T045.md 与 docs/issues/handoffs/P3-T045-next-session.md
3. docs/adr/ADR-068-seo-redirects-and-ai-ready-distribution.md（§D1、§D2）与 docs/design/seo-redirects-and-ai-ready-spec.md（§1～§3）

目标：在当前分支 `codex/p3-e11-seo-redirects-ai` 认领并完成 P3-T045（Core 站点分发设置、301 重定向 CRUD、环路校验与内部解析失效）：
1. 在 `backend/internal/core/projects_http.go` 接入 6 条分发设置与重定向路由，在 `site_distribution.go` 与 `site_redirects.go` 替换 501 存根，实现：
   - 缺行默认读回与首次 PUT upsert、强 ETag `If-Match`（428/412）、`canManageSiteEntrypoints`（403）、归档冻结（409 ARCHIVED）、非成员/跨组织 404 掩码；
   - `robotsExtraRules` 语法白名单校验（禁止 `Sitemap:`）、`llmsFullMaxBytes` 边界；
   - `Idempotency-Key` 24h 回放（参考 `drawings.go`）、单站 500 条上限（422 `SITE_REDIRECT_LIMIT_EXCEEDED`）、路径规范化与保留路径拦截、唯一冲突（409 `SITE_REDIRECT_CONFLICT`）、DFS 自环/多跳环检测（422 `SITE_REDIRECT_CYCLE` 定位 `/targetPath`）；
   - 变更提交后调用 `scheduleSiteInvalidation` 推送渲染器失效。
2. 更新 `backend/internal/core/runtime_resolve.go`，查询 `site_distribution_settings`（缺行默认）并按 `(site_id, inner_path)` O(1) 命中 `site_redirects` 拼合 `mountPrefix` 填入 `RuntimeEntrypointResolution.{distribution,redirect}`。
3. 更新 `backend/internal/server/server_test.go`（替换 501 断言为真实集成覆盖），移除 `scripts/core-integration.mjs` 中的 `runtimePendingOperations` 豁免并补齐 `272/272` 零豁免集成测试。
4. 约束：不修改 `@docfabric/kdoc-renderer`、`apps/site-renderer`、`apps/admin-web` 与 `0001`～`0003` 迁移；Go 命令前置 `PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH" GOTOOLCHAIN=local`。跑通 `pnpm core:integration`、`go test -count=1 ./internal/core/... ./internal/server/...`、`pnpm validate-contracts`、`pnpm codegen:check`、`pnpm lint`、`pnpm test`、`pnpm build`，更新 Execution Record / evidence / registry / P3-T047 交接提示词后本地提交代码（不要 push）。
```

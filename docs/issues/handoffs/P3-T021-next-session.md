# P3-T021 Next Session Handoff — `site-renderer` 升级为无状态多站点统一运行时与不可变缓存

- 生成时间：2026-11-19
- 当前分支：`codex/site-runtime-delivery`
- 前置完成基线：`P3-T020` Done / `self_review_passed`（代码提交 `497b21f5fd11714c61c0d19316ce210954e3ff13`）
- 目标任务：[P3-T021](../phase-3/P3-T021.md)（`P3-E05` Stage B-1）
- 后续接力顺序：`P3-T021 → P3-T022 → P3-T023 → P3-T024 → P3-T025`

## 1. P3-T020 已交付基线摘要

1. **OpenAPI `0.72.0` 与类型生成（187 operations）**：
   - `GET /api/v1/internal/runtime/resolve?host=...&path=...`（`resolveRuntimeEntrypoint`）：仅接受 `X-DocFabric-Renderer-Token`（对应 `DOCFABRIC_RENDERER_SECRET`），返回 `{ matched: true, entrypointId, siteId, organizationId, mountPrefix, servingState, accessMode, activePublicationId, activeBuildId, canonicalBaseUrl }`；未匹配活跃已验证入口返回 `404`。
   - Core 在 `checkOrganizationSiteRuntimeHealth` 中请求 `{internalUrl}/_healthz`（超时 3s，禁重定向，期望 HTTP 200 且 JSON `{"status":"ok","mode":"...","version":"..."}`）。
   - Core 在激活、回滚、显式停用、入口验证/设主/撤销与更新站点 `slug` 事务提交后，异步向绑定运行时的 `{internalUrl}/_internal/invalidate` 发送 `POST` JSON `{"siteId":"...","reason":"..."}`（携带请求头 `X-DocFabric-Renderer-Token`）。
2. **数据库迁移 `0052` 与 Core API**：
   - `site_runtimes`、`sites.{organization_id,slug}`、`site_entrypoints.{runtime_id,kind,scheme,is_primary,verification_token}` 已就绪并通过 `pnpm db:smoke` 与 `pnpm db:constraints`。
   - `packages/core-client/src/schema.gen.ts` 已包含 `0.72.0` 全部生成类型。

## 2. P3-T021 执行范围与关键要求

1. **运行模式收敛（`apps/site-renderer`）**：
   - **Multi-Site Server（默认）**：配置 `DOCFABRIC_CORE_URL` + `DOCFABRIC_RENDERER_SECRET` 时无需 `DOCFABRIC_SITE_ID`，单个实例按请求 `(Host, URL)` 动态服务多个站点；
   - **Offline Fixture Demo**：显式 `DOCFABRIC_RENDERER_MODE=fixture`（或无 `DOCFABRIC_CORE_URL` 时兼容 `DOCFABRIC_FIXTURE=normal|hide|fallback`）保持 AirPLM 离线演示与模板单测；
   - **Static SSG Export（保留）**：显式 `DOCFABRIC_RENDERER_MODE=export` + `DOCFABRIC_SITE_ID` + `DOCFABRIC_CORE_URL` 保留单站点纯静态构建导出能力；Transition 期若显式传入 `DOCFABRIC_SITE_ID` 且未启用多站点模式，兼容既有单站点回归脚本（`scripts/site-reader-core.mjs` / `scripts/developer-portal-core.mjs`）。
2. **内部探针与失效端点**：
   - `GET /_healthz`：返回 `200` JSON `{"status":"ok","mode":"multi-site","version":"0.72.0"}`（`Cache-Control: no-store`）；
   - `POST /_internal/invalidate`：常量时间比对 `X-DocFabric-Renderer-Token` 与 `DOCFABRIC_RENDERER_SECRET`（缺失或不匹配返回 `401`），按请求体 `{"siteId":"...","reason":"..."}` 清除该站点短期 `resolve` 路由缓存（及可选关联状态），返回 `204` 或 `200`。
3. **动态路由解析、`withMountPrefix` 与 Public 不可变物化缓存**：
   - 实现 2~5s 短期内存 TTL 路由解析缓存 + Core `GET /api/v1/internal/runtime/resolve` 调用；未匹配、`servingState !== "serving"` 或无 `activePublicationId`/`activeBuildId` 时统一返回同形 `404` HTML（不泄露站点是否存在或内部状态）；
   - 实现 `withMountPrefix(mountPrefix, innerPath)` 与 `stripMountPrefix(mountPrefix, pathname)`：全站链接（首页、导航树 `NavTree.astro`、面包屑、Previous/Next、语言切换、搜索表单 action、API/FAQ 索引、资产路径 `/_pub/{buildId}/...`、跨站链接 `/_docfabric/follow/{handle}`）统一拼接 `mountPrefix`，并兼容历史上非 `/` `SiteDraft.basePath` 的冻结快照；
   - `accessMode === "public"` 时按 `${siteId}:${activePublicationId}:${activeBuildId}` 与 Single-Flight 并发合并按需拉取并校验 SHA-256 摘要，物化至 `.cache/docfabric-publications/${buildId}/`（含 `.verified` 标记），校验失败不写入缓存并返回通用 `503`。
   - 注：同源网关（`/_gateway/search`、`/_gateway/analytics/*`、`/_auth/*`、`/_docfabric/follow|arrive` 透明代理、公开 HTML 彻底移除 `siteId`/`coreBaseUrl`、受限站点 401 双登录页）如在 `P3-T021` 先行铺设路由骨架亦可，完整闭环与验收归 `P3-T022`。

## 3. 定向验证与控本要求（严禁全仓高强度跑批）

- **仅跑本项定向验证**：
  - `apps/site-renderer` 下执行 TypeScript 类型检查、新增/既有单元测试与构建检查（如 `pnpm --dir apps/site-renderer test`、`pnpm --dir apps/site-renderer build`，若命令含 Go/契约检查则前置 `PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH"`）。
- **明确免跑（统一留待 `P3-T025` 收口）**：
  - 不跑根级全仓 `pnpm lint` / `pnpm test` / `pnpm build`；
  - 不跑 `pnpm db:smoke` / `pnpm db:constraints`、`backend/` Go 测试、全量 49 套 `pnpm core:integration`、`server:smoke`、`worker:smoke`；
  - 不跑 `apps/admin-web` 及浏览器测试；不另建大体积 `*-commands.json` 台账。

## 4. 下一会话可直接复制的启动提示词

```text
在 /Users/xiaogang/github/jacktea/DocFabric 仅执行 P3-T021「site-renderer 升级为无状态多站点统一运行时与不可变缓存」（P3-E05 Stage B-1）。不要自动执行后续任务。

先按分层协议阅读：AGENTS.md、docs/README.md、STATUS.md、PLAN.md、docs/issues/README.md、docs/issues/registry.json、docs/issues/phase-3/README.md、docs/issues/phase-3/P3-T020.md、docs/issues/phase-3/P3-T021.md、docs/issues/handoffs/P3-T021-next-session.md、docs/plans/site-runtime-delivery-plan.md、docs/design/site-runtime-and-entrypoints-spec.md、docs/adr/ADR-053-unified-site-runtime-and-entrypoints.md。

核对 Git 与基线：执行 `git status --short --branch` 与 `git rev-parse HEAD`，确认当前位于分支 `codex/site-runtime-delivery` 且前置依赖 `P3-T020` 在 `docs/issues/registry.json` 中为 `Done`。绝不 reset、覆盖或清理其他任务工作。只将 `P3-T021` 由 `Planned → Ready → In Progress`，登记 Owner 与精确基线。

按 P3-T021 与 Spec §4 实施以下核心工作：
1. 运行模式收敛（`apps/site-renderer`）：
   - 默认启动为 Multi-Site Server 模式（读取 `DOCFABRIC_CORE_URL` 与 `DOCFABRIC_RENDERER_SECRET`，无需预设 `DOCFABRIC_SITE_ID`）；
   - 保留 `DOCFABRIC_RENDERER_MODE=fixture`（及 `DOCFABRIC_FIXTURE=normal|hide|fallback`）离线演示模式，以及 `DOCFABRIC_RENDERER_MODE=export` + `DOCFABRIC_SITE_ID` 单站静态 SSG 导出模式（Transition 期显式传 `DOCFABRIC_SITE_ID` 且未启用多站点模式时兼容既有单站回归脚本）。
2. 内部健康探针与缓存失效接口：
   - `GET /_healthz` 返回 `200 {"status":"ok","mode":"multi-site","version":"0.72.0"}`；
   - `POST /_internal/invalidate` 严格校验 `X-DocFabric-Renderer-Token`（与 `DOCFABRIC_RENDERER_SECRET` 常量时间比对，缺失或错误返回 401），清理对应 `siteId` / `buildId` 的路由解析缓存，返回 204/200。
3. 多站点路由解析、`withMountPrefix` 与 Public 不可变物化缓存：
   - Middleware 按 `(host, pathname)` 查询 2~5s 内存 TTL 缓存，未命中时带 `X-DocFabric-Renderer-Token` 调用 Core `GET /api/v1/internal/runtime/resolve?host=...&path=...`；未匹配、`servingState !== "serving"` 或无 `activePublicationId`/`activeBuildId` 时统一返回同形 404 HTML；
   - 实现 `withMountPrefix(mountPrefix, innerPath)` 与 `stripMountPrefix(mountPrefix, pathname)`，贯通全站页面、导航树、面包屑、上下篇、语言切换、搜索、FAQ/API 索引、资产 `/_pub/{buildId}/...` 与跨站链接 `/_docfabric/follow/{handle}`，并兼容历史非 `/` `SiteDraft.basePath` 快照；
   - `accessMode === "public"` 时按 `${siteId}:${activePublicationId}:${activeBuildId}` 与 Single-Flight 并发合并拉取并完整校验 SHA-256 后物化至 `.cache/docfabric-publications/${buildId}/`（带 `.verified` 标记），校验失败不写入缓存并返回通用 503；激活/回滚切换 `activeBuildId` 或收到 `/_internal/invalidate` 后零人工重建立即切换。

验证与控本要求（严禁无关高强度全仓跑批）：
- 若执行含 Go/契约命令须前置 `PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH"`。
- **仅跑本项定向验证**：`apps/site-renderer` 下的单测与构建验证（涵括 resolve 缓存与失效、mountPrefix 路由拼接与剥离、Single-Flight 物化与 SHA-256 校验失败拒绝、已停用/未激活同形 404、fixture/export 兼容测试）。
- **明确免跑（统一留待 P3-T025 收口）**：不要运行根级全仓 `pnpm lint`/`test`/`build`、`pnpm db:smoke`/`db:constraints`、`backend/` Go 测试、全量 49 套 `pnpm core:integration`、`apps/admin-web`、`server:smoke`、`worker:smoke` 及浏览器测试；无需另建大体积 `*-commands.json` 台账，直接将命令/退出码精炼写入 P3-T021 的 Execution Record。

交付与接力交接：
- 完成后先标 Review，单独自审范围、差异、定向验证与依赖（注明自审，非独立审查）后再标 Done；同步 P3-T021 Execution Record、`docs/issues/registry.json`、`docs/issues/phase-3/README.md` 与 `STATUS.md`。只做本地提交，不 push/merge/deploy。
- 【接力交接必做】按 P3-E05 顺序（P3-T020 → P3-T021 → P3-T022 → P3-T023 → P3-T024 → P3-T025），基于实际提交 SHA 创建 `docs/issues/handoffs/P3-T022-next-session.md`（延续「仅跑本项定向验证 + 明确免跑项（留 P3-T025）」原则），并在回复末尾输出下一任务 `P3-T022` 的完整可复制开始提示词。
```

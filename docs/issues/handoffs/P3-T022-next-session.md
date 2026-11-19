# P3-T022 Next Session Handoff — 读者端全链路同源网关与受限站点本地账号登录

- 生成时间：2026-11-19
- 当前分支：`codex/site-runtime-delivery`
- 前置完成基线：`P3-T021` Done / `self_review_passed`（实现提交 `512ddef98ea8ac0458226cd7a3cc858a3ed41547`）
- 目标任务：[P3-T022](../phase-3/P3-T022.md)（`P3-E05` Stage B-2）
- 后续接力顺序：`P3-T022 → P3-T023 → P3-T024 → P3-T025`

## 1. P3-T021 已交付基线摘要（供 P3-T022 直接复用）

1. **运行模式（`apps/site-renderer/src/lib/runtime.ts`、`astro.config.mjs`）**
   - 默认 multi-site server：`DOCFABRIC_CORE_URL` + `DOCFABRIC_RENDERER_SECRET`（≥16 字符），无需 `DOCFABRIC_SITE_ID`；
   - `DOCFABRIC_RENDERER_MODE=fixture|export` 与 `DOCFABRIC_SITE_MODE=private`（legacy 单站 SSR）保持；
   - `DOCFABRIC_RENDERER_RESOLVE_TTL_MS`（2000～5000）、`DOCFABRIC_RENDERER_CACHE_DIR`。
2. **解析与缓存（`src/lib/multiSiteCache.ts`、`src/middleware.ts`）**
   - `RuntimeResolver`：`(host, pathname)` 2～5s TTL 缓存、负缓存、按 `siteId`/`buildId` 失效；Core `GET /api/v1/internal/runtime/resolve`；
   - `PublicationMaterializer`：`${siteId}:${activePublicationId}:${activeBuildId}` single-flight、完整 SHA-256 校验、`.cache/docfabric-publications/{buildId}/` + `.verified`；
   - Public：ETag HTML + `/_pub/{buildId}/...` immutable 资源；未知/停用/无 head 统一通用 404；校验失败 503；
   - Restricted：逐请求透传 Cookie/Authorization、`no-store, private` + `Vary`，不进入公共缓存；
   - `GET /_healthz`（`mode=multi-site|private`，`version=0.72.0`）与 `POST /_internal/invalidate`（常量时间令牌校验）。
3. **mountPrefix（`src/lib/routes.ts` + 页面/组件）**
   - `normalizeMountPrefix` / `withMountPrefix`（保留 `#`/`?` 后缀）/ `stripMountPrefix` / `mountAssetPrefix`；
   - 首页、Header/NavTree、面包屑、FAQ/API、prev/next、语言切换、搜索表单、文档引用与跨站 `/_docfabric/follow/{handle}` 均已拼接前缀；
   - `ReaderSource.mountPrefix`（取代 `managedPrefix`）；legacy 非 `/` `basePath` 快照在匹配层兼容。

## 2. P3-T022 需要接线的现状与落点

1. **同源网关（当前缺口）**
   - `middleware.ts` 的 `multiSiteRequest` 在 `innerPath`（已剥离 `mountPrefix`）分发：`/_pub/*` 已实现；`_gateway`、`_docfabric`、`_auth` 目前落到页面分支并返回通用 404（P3-T021 明确留待本任务）。
   - Public 站点当前 `search.astro` / `ReaderLayout.astro` 不构造搜索/分析配置（`config=null`），因此公开页显示「当前运行模式未接入搜索服务 / 反馈服务」；本任务需改为**同源相对路径**配置（如 `searchEndpoint`、`analyticsEndpoint`，均带 `mountPrefix`），公开 HTML 继续零 `siteId`/`coreBaseUrl`。
   - Restricted 站点当前仍走 legacy 同源代理路径 `/api/v1/public/sites/{siteId}/(search|analytics/*)`（`private.ts` 的 `isPrivateSearchPath` / `isPrivateAnalyticsPath`），`search.ts`/`readerAnalytics.ts` 已支持 `mountPrefix`；本任务需迁移到 `{mountPrefix}/_gateway/*` 并保留 no-store/凭证透传语义。
2. **跨站导航透明代理**
   - `KDocRenderer` 已生成带 `mountPrefix` 的 `/_docfabric/follow/{handle}`；需在 middleware 代理 `follow`/`arrive` 到 Core 根路由 `ServeCrossSiteNavigation`，保留 `Host`、完整路径、本域凭证、状态码、`Location`、`no-store`、`no-referrer` 与单次 ticket 语义。
3. **受限站点 401 本地登录**
   - `src/lib/private.ts` 的 `denialHtml`/`loginUrl` 仍只有 OIDC SSO 入口；需增加用户名/邮箱 + 密码表单、`{mountPrefix}/_auth/login`、`/_auth/login/organization`、`/_auth/oidc/{organizationId}/authorize`、`/_auth/oidc/callback`、`/_auth/logout` 同源代理，把 Core `Set-Cookie`（`docfabric_session`，HttpOnly）改 Path/Domain 后回种当前站点域，登录成功 303 回原站内路径。
   - 红线：401/403 页面绝不输出站点名、标题、路由、计数或受限组；`returnTo` 仅允许站内同源相对路径（拒绝外部 URL / `//host` / `\` 变体）；多组织选择只回显可选组织。
4. **兼容边界**
   - SSG `export` 模式仍可显式跨域直连（现有 `remoteReaderConfig` 路径）；不要改 `apps/admin-web`。
   - 不要弱化 P7-T004/P3-T021 的 restricted 零缓存与 public 同形 404 语义。

## 3. 定向验证与控本要求（严禁全仓高强度跑批）

- **仅跑本项定向验证**（`apps/site-renderer`）：
  - `pnpm --dir apps/site-renderer lint`（prettier + `tsc --noEmit`）；
  - `pnpm --dir apps/site-renderer test`（新增 `/_gateway/*`、`/_docfabric/*`、`_auth` returnTo/Set-Cookie 单测与公开 HTML 零内部标识断言）；
  - `pnpm --dir apps/site-renderer build`；如需 multi-site/export 构建验证，按 P3-T021 的方式用本地 mock Core 或既有脚本；
  - 若改动涉及 `backend/` Go 文件，仅跑对应 `go test -run ...`（前置 `PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH"`）。
- **明确免跑（留 `P3-T025` 收口）**：不跑根级全仓 `pnpm lint`/`test`/`build`、`db:smoke`/`db:constraints`、全量 49 套 `pnpm core:integration`、`apps/admin-web`、`server:smoke`、`worker:smoke`、Chromium E2E；不另建大体积 `*-commands.json` 台账，命令与退出码直接写入 P3-T022 Execution Record。

## 4. 下一会话可直接复制的启动提示词

```text
在 /Users/xiaogang/github/jacktea/DocFabric 仅执行 P3-T022「读者端全链路同源网关与受限站点本地账号登录」（P3-E05 Stage B-2）。不要自动执行后续任务。

先按分层协议阅读：AGENTS.md、docs/README.md、STATUS.md、PLAN.md、docs/issues/README.md、docs/issues/registry.json、docs/issues/phase-3/README.md、docs/issues/phase-3/P3-T020.md、docs/issues/phase-3/P3-T021.md、docs/issues/phase-3/P3-T022.md、docs/issues/handoffs/P3-T022-next-session.md、docs/design/site-runtime-and-entrypoints-spec.md（§4.5–§4.6）、docs/adr/ADR-053-unified-site-runtime-and-entrypoints.md、docs/adr/ADR-041-private-site-runtime-access.md、docs/adr/ADR-043-local-accounts-console-sessions.md、docs/adr/ADR-049-cross-site-document-links.md。

核对 Git 与基线：执行 `git status --short --branch` 与 `git rev-parse HEAD`，确认当前位于分支 `codex/site-runtime-delivery`，且 `P3-T021`、`P3-T022` 依赖（`P3-T021`、`P7-T009`、`P8-EXIT`）在 `docs/issues/registry.json` 中均为 `Done`。绝不 reset、覆盖或清理其他任务工作。只将 `P3-T022` 由 `Planned → Ready → In Progress`，登记 Owner 与精确基线。

按 P3-T022 与 Spec §4.2/§4.5/§4.6 实施：
1. 同源搜索/分析网关：在 `apps/site-renderer/src/middleware.ts` 已剥离 `mountPrefix` 的 `innerPath` 上实现 `/_gateway/search`、`/_gateway/analytics/page-views`、`/_gateway/analytics/feedback` 服务端代理（Public 忽略凭证，Restricted 透传 Cookie/Authorization + no-store + Vary），并更新 `ReaderLayout.astro`、`search.astro`、`src/lib/search.ts`、`src/lib/readerAnalytics.ts`：默认 multi-site 公开 HTML 与内联 JSON **零 `siteId` / 零 `coreBaseUrl`**，只写带 `mountPrefix` 的同源相对 endpoint。
2. 跨站受管导航透明代理：拦截 `{mountPrefix}/_docfabric/follow/{handle}` 与 `arrive/{ticket}`，转发原始 Host、完整路径与本域凭证到 Core `ServeCrossSiteNavigation`，原样保留状态码、Location、`Cache-Control: no-store`、`Referrer-Policy: no-referrer` 与安全跳转/单次消费语义。
3. 受限站点 401 本地账号同源登录：保留 OIDC SSO，增加用户名/邮箱 + 密码表单与 `{mountPrefix}/_auth/login`、`/_auth/login/organization`、`/_auth/oidc/...`、`/_auth/logout` 同源代理；将 Core 签发的 HttpOnly `docfabric_session` Cookie 回种当前站点域，成功后 303 回原站内路径，严格拒绝外部/协议相对 `returnTo`；多组织选择只回显可选组织；401/403 页面保持零站点信息泄露。
4. 补充定向测试（网关转发与状态/Cookie/头保真、公开 HTML 零内部标识、auth returnTo 与多组织、跨站 follow/arrive）；如使用 mock Core，保持与 P3-T021 相同的本地行为真实 mock（不要访问真实数据库/RustFS/Meili）。

验证与控本要求（严禁无关高强度全仓跑批）：
- 若执行含 Go/契约命令须前置 `PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH"`。
- **仅跑本项定向验证**：`apps/site-renderer` 下的 `pnpm lint`、`pnpm test`、`pnpm build`（含新增网关/登录/零标识单测）；如改动 backend 仅跑对应 `go test -run ...`。
- **明确免跑（统一留待 P3-T025 收口）**：不要运行根级全仓 `pnpm lint`/`test`/`build`、`pnpm db:smoke`/`db:constraints`、`backend/` 全量 Go 测试、全量 49 套 `pnpm core:integration`、`apps/admin-web`、`server:smoke`、`worker:smoke` 及浏览器测试；无需另建大体积 `*-commands.json` 台账，直接将命令/退出码精炼写入 P3-T022 的 Execution Record。

交付与接力交接：
- 完成后先标 Review，单独自审范围、差异、定向验证与依赖（注明自审，非独立审查）后再标 Done；同步 P3-T022 Execution Record、`docs/issues/registry.json`、`docs/issues/phase-3/README.md` 与 `STATUS.md`。只做本地提交，不 push/merge/deploy。
- 【接力交接必做】按 P3-E05 顺序（P3-T020 → P3-T021 → P3-T022 → P3-T023 → P3-T024 → P3-T025），基于实际提交 SHA 创建 `docs/issues/handoffs/P3-T023-next-session.md`（延续「仅跑本项定向验证 + 明确免跑项（留 P3-T025）」原则），并在回复末尾输出下一任务 `P3-T023` 的完整可复制开始提示词。
```

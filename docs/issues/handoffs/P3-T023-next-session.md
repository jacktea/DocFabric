# P3-T023 Next Session Handoff — 管理端组织设置：站点渲染器管理与健康诊断

- 生成时间：2026-11-20
- 当前分支：`codex/site-runtime-delivery`
- 前置完成基线：`P3-T022` Done / `self_review_passed`（实现提交 `335cb17d42ff9fa5d759a7dcb4cde0f8aa73c77c` + 收口提交 `e0b9f88`（403 通用拒绝用例与文档同步））
- 目标任务：[P3-T023](../phase-3/P3-T023.md)（`P3-E05` Stage C-1）
- 后续接力顺序：`P3-T023 → P3-T024 → P3-T025`

## 1. P3-T022 已交付基线摘要（供 P3-T023 直接复用）

1. **同源网关（`apps/site-renderer/src/lib/sameOriginGateway.ts`、`coreTransport.ts`、`middleware.ts`）**
   - `{mountPrefix}/_gateway/search`、`/_gateway/analytics/{page-views,feedback}` 服务端代理 Core；Public 丢弃凭证，Restricted 透传 `Cookie`/`Authorization` 并固定 `no-store` + `Vary`。
   - `{mountPrefix}/_docfabric/follow|arrive` 转发原始 `Host`、完整路径与凭证到 Core 根路由，保留 303/`Location`/`no-store`/`no-referrer`/单次 ticket。
   - 公开读者 HTML 仅序列化带 `mountPrefix` 的 `searchEndpoint`/`analyticsEndpoint`，multi-site 的 document/search/API 页面 0 处 `siteId`/`coreBaseUrl`；显式 SSG `export` 仍可跨域直连。
2. **受限站点登录（`src/lib/authGateway.ts`）**
   - 401 页面同时提供 OIDC SSO 与本地「用户名或邮箱 + 密码」表单；`/_auth/{login,login/organization,logout,oidc/{org}/authorize,oidc/callback}` 同源代理 Core。
   - Core `docfabric_session` 去除 `Domain`、回写为当前 `mountPrefix` 的 host-only `Path`；成功 303 仅回站内相对 `returnTo`；多组织选择只回显组织名称；403/404/503 保持通用拒绝。
3. **验证基线**
   - `apps/site-renderer`: `pnpm lint` / `pnpm test`（104 tests，17 项 P3-T022） / `pnpm build` 全部 exit 0；真实 Renderer 进程 + 行为真实本地 mock Core，无真实 DB/RustFS/Meili。
   - 契约零变更（OpenAPI 仍 `0.72.0` / 187 操作、迁移 `0052` / 130 表）。

## 2. P3-T023 需要接线的现状与落点

1. **Core 合同已就绪（OpenAPI 0.72.0）**
   - `listOrganizationSiteRuntimes` / `createOrganizationSiteRuntime` / `getOrganizationSiteRuntime` / `updateOrganizationSiteRuntime` / `checkOrganizationSiteRuntimeHealth`；
   - `SiteRuntime`：`runtimeId`、`organizationId`、`name`、`kind`（`managed_multi_site|external_static`）、`publicBaseUrl`、`routingMode`（`path|subdomain`）、`internalUrl`（非管理员为 `null`）、`isDefault`、`state`、`siteCount`、时间戳；
   - `UpdateSiteRuntime` 需精确 `If-Match`（强 ETag），412 为并发冲突；409 `DEFAULT_RUNTIME_REQUIRED`/`SiteRuntimeConflict`；创建需 `Idempotency-Key`（24h）。
   - `packages/core-client/src/schema.gen.ts` 已含这些 operation，可直接用 `components["schemas"]["SiteRuntime"]` 等类型，无需重新生成。
2. **管理端现状（尚未实现 P3-T023）**
   - `apps/admin-web/src/fixtures/mockData.ts` 的 `ORG_NAV_ITEMS` 当前只有 `projects/teams/members/integrations/tokens/settings`；需在 `settings` 分组新增 `runtimes`（如 `id/path: "runtimes"`，`icon` 用现有 material 图标）。
   - `apps/admin-web/src/App.tsx` 的 `organizationNav()` 按 `ORG_NAV_ITEMS.path` 解析 `#/org/<segment>`，视图分发在 `activeOrgNav === ...` 分支；需新增 `activeOrgNav === "runtimes"` 分支，保留 `organizationSettingsLeave` 的离页守卫模式。
   - 组织视图基线：[`OrganizationSettings.tsx`](../../../apps/admin-web/src/components/organizations/OrganizationSettings.tsx)、[`OrganizationMembersView.tsx`](../../../apps/admin-web/src/components/organizations/OrganizationMembersView.tsx)、[`OrgSidebar.tsx`](../../../apps/admin-web/src/components/layout/OrgSidebar.tsx)。
   - 服务模式参考 [`organizationProfileService.ts`](../../../apps/admin-web/src/services/organizationProfileService.ts)（`createCoreClient` + `apiFetch`、`Response` 的 ETag 强校验、typed Problem），以及 [`organizationMemberService.ts`](../../../apps/admin-web/src/services/organizationMemberService.ts)（fixture/demo 与真实服务双实现）。
3. **UI 模板与既有约束（P2-E16/P2-E17 已收口）**
   - 使用 `@docfabric/ui` shadcn 原语与 `ListPage` / `SettingsPage` / `Section` / `StatusBadge` / `AsyncState` / `CopyableId` / `OverlayFocusRestorer` / `ConfirmAction` 页面模式；不要新造一套样式。
   - 组织管理员才可新建/编辑/设默认/停用，且才可见 `internalUrl`；普通成员只读列表，`internalUrl` 必须不显示（服务端也已返回 `null`，前端仍要防御性掩码）。
   - 412 必须保留未保存输入并提示重载；对话框关闭后恢复焦点；1440px 与 390px 无横向溢出。
   - 所有探活只调用 Core `checkOrganizationSiteRuntimeHealth`，浏览器绝不直连 `internalUrl`。
4. **演示模式**
   - 管理端 fixture/demo 模式（`demo=fixture` 等）需给出可控的运行时列表/探活结果，但不能把 fixture 通过当成真实 Core 集成；真实 Core 路径默认走 `siteRuntimeService.ts`。

## 3. 定向验证与控本要求（严禁全仓高强度跑批）

- **仅跑本项定向验证**（`apps/admin-web`）：
  - `pnpm --dir apps/admin-web lint`；
  - `pnpm --dir apps/admin-web test`（新增 `siteRuntimeService` 与 `OrganizationSiteRuntimesView` 单测：权限掩码、412 保留输入、探活状态、焦点恢复、390px/1440px）；
  - `pnpm --dir apps/admin-web build`。
  - 若改动 `packages/ui` 或 core-client 类型，再跑对应包定向命令；本任务不预期修改 `backend/`/OpenAPI/迁移。
- **明确免跑（留 `P3-T025` 收口）**：不跑根级全仓 `pnpm lint`/`test`/`build`、`db:smoke`/`db:constraints`、`backend/` 全量 Go 测试、全量 49 套 `pnpm core:integration`、`apps/site-renderer` 全量回归、`server:smoke`、`worker:smoke` 与 Playwright/Chromium E2E；不另建大体积 `*-commands.json` 台账，命令与退出码直接写入 P3-T023 Execution Record。
- 若执行含 Go/契约命令须前置 `PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH"`；本任务原则上不需要。

## 4. 下一会话可直接复制的启动提示词

```text
在 /Users/xiaogang/github/jacktea/DocFabric 仅执行 P3-T023「管理端组织设置：站点渲染器（Site Runtimes）管理与健康诊断」（P3-E05 Stage C-1）。不要自动执行后续任务。

先按分层协议阅读：AGENTS.md、docs/README.md、STATUS.md、PLAN.md、docs/issues/README.md、docs/issues/registry.json、docs/issues/phase-3/README.md、docs/issues/phase-3/P3-T020.md、docs/issues/phase-3/P3-T022.md、docs/issues/phase-3/P3-T023.md、docs/issues/handoffs/P3-T023-next-session.md、docs/design/site-runtime-and-entrypoints-spec.md（§5.1、§5.4）、docs/adr/ADR-053-unified-site-runtime-and-entrypoints.md、docs/adr/ADR-051-admin-ui-system.md。

核对 Git 与基线：执行 `git status --short --branch` 与 `git rev-parse HEAD`，确认当前位于分支 `codex/site-runtime-delivery`，且 `P3-T023` 依赖（`P3-T020`、`P2-T067`）在 `docs/issues/registry.json` 中均为 `Done`。绝不 reset、覆盖或清理其他任务工作。只将 `P3-T023` 由 `Planned → Ready → In Progress`，登记 Owner 与精确基线。

按 P3-T023 与 Spec §5.1/§5.4 实施：
1. 新增 `apps/admin-web/src/services/siteRuntimeService.ts`，基于 `@docfabric/core-client` 0.72.0 的 SiteRuntime 操作（list/get/create/update/health-check），保留强 ETag 与 401/403/404/409/412/422 问题码映射；fixture/demo 提供可控演示数据，但不替代真实 Core 路径。
2. 在组织导航设置组新增「站点渲染器」（`runtimes`）并接入 `App.tsx` 路由与 `OrganizationSettings` 关联引导；新建 `OrganizationSiteRuntimesView.tsx`，沿用 `ListPage`/`SettingsPage`/`Section`/`StatusBadge`/`AsyncState`/`CopyableId`/`OverlayFocusRestorer`/`ConfirmAction` 与 `@docfabric/ui` 原语。
3. 视图覆盖：运行时列表与默认标识、新建/编辑（`If-Match` 412 保留输入并支持重载）、设默认/停用确认、一键健康探活（在线延迟/模式/版本/诊断码）、部署环境变量折叠指引（`DOCFABRIC_CORE_URL` + `DOCFABRIC_RENDERER_SECRET`，说明多站共享无需逐站 `SITE_ID`）。
4. 严格权限掩码：仅组织管理员可写并可见 `internalUrl`；普通成员只读且界面/响应均不暴露内网拓扑；浏览器绝不直连 `internalUrl`（探活只走 Core）。
5. 补充定向测试（服务层与视图：权限掩码、412 保留输入、探活状态、焦点恢复、1440px/390px 无横向溢出），并同步 P3-T023 Execution Record。

验证与控本要求（严禁无关高强度全仓跑批）：
- **仅跑本项定向验证**：`apps/admin-web` 下的 `pnpm lint`、`pnpm test`、`pnpm build`；如改动后端/契约才跑对应定向 `go test -run ...` 与 `pnpm validate-contracts`。
- **明确免跑（统一留待 P3-T025 收口）**：不要运行根级全仓 `pnpm lint`/`test`/`build`、`pnpm db:smoke`/`db:constraints`、`backend/` 全量 Go 测试、全量 49 套 `pnpm core:integration`、`apps/site-renderer` 全量回归、`server:smoke`、`worker:smoke` 及浏览器 E2E；无需另建大体积 `*-commands.json` 台账，直接将命令/退出码精炼写入 P3-T023 的 Execution Record。

交付与接力交接：
- 完成后先标 Review，单独自审范围、差异、定向验证与依赖（注明自审，非独立审查）后再标 Done；同步 P3-T023 Execution Record、`docs/issues/registry.json`、`docs/issues/phase-3/README.md` 与 `STATUS.md`。只做本地提交，不 push/merge/deploy。
- 【接力交接必做】按 P3-E05 顺序（P3-T020 → P3-T021 → P3-T022 → P3-T023 → P3-T024 → P3-T025），基于实际提交 SHA 创建 `docs/issues/handoffs/P3-T024-next-session.md`（延续「仅跑本项定向验证 + 明确免跑项（留 P3-T025）」原则），并在回复末尾输出下一任务 `P3-T024` 的完整可复制开始提示词。
```

# P3-T024 Next Session Handoff — 管理端站点域名入口配置与全链路「访问真实站点」直达闭环

- 生成时间：2026-11-20
- 当前分支：`codex/site-runtime-delivery`
- 前置完成基线：`P3-T023` Done / `self_review_passed`（实现提交 `ba8b17cec9effa0b2ab8962c0de81fc8bc9b4b6d`；本 handoff 所在收口提交紧随其后）
- 目标任务：[P3-T024](../phase-3/P3-T024.md)（`P3-E05` Stage C-2）
- 后续接力顺序：`P3-T024 → P3-T025`

## 1. P3-T023 已交付基线摘要（供 P3-T024 直接复用）

1. **组织运行时服务（`apps/admin-web/src/services/siteRuntimeService.ts`）**
   - `HttpSiteRuntimeService` 基于 `@docfabric/core-client`（OpenAPI `0.72.0`）实现 `list/get/create/update/checkHealth`；`get/create/update` 返回 `{ runtime, etag }`，只接受强 ETag（`/^"[^"]*"$/`），创建带 `Idempotency-Key`，更新带精确 `If-Match`。
   - 可直接复用：`maskSiteRuntimeForViewer` / `visibleInternalUrl`（成员掩码）、`describeSiteRuntimeProblem`（401/403/404/409/412/422/428 文案）、`describeRuntimeHealth`、`SiteRuntimeError`、`runtimeDraftFrom` 等。
   - 注意：`SiteRuntimeList` 无 ETag；需要 `If-Match` 的写入必须先 `get` 单个运行时。
2. **组织视图（`apps/admin-web/src/components/organizations/OrganizationSiteRuntimesView.tsx`）**
   - 组织设置新增 `runtimes` 导航（`ORG_NAV_ITEMS`，`icon: "hub"`）与 `App.tsx` `activeOrgNav === "runtimes"` 分支；`canManage={demo || session.role === "administrator"}`。
   - 已建立的页面模式：`ListPage`/`Section`/`AsyncState`/`StatusBadge`/`CopyableId`/`OverlayFocusRestorer`/`ConfirmAction` + `@docfabric/ui` Dialog/Field/Input/Switch；412 保留草稿、确认式重载、关闭未保存输入二次确认、`aria-live` 探活播报与 `min-w-0`/`flex-wrap` 响应式结构。
   - 组织设置 aside 已自动出现站点渲染器链接并说明「站点访问入口归各站点的『域名与入口』」——正是 P3-T024 的目标页签。
3. **验证基线**
   - `apps/admin-web`: `pnpm lint` exit 0（158 TSX inventory）、`pnpm test` exit 0（**541/541**，P3-T023 11 项）、`pnpm build` exit 0。
   - `packages/core-client`: 已执行 `pnpm build` 刷新未跟踪 `dist`（含 0.72.0 `SiteRuntime`/`SiteEntrypoint` 类型）；若在新会话中 types 缺失，重新构建该包即可，dist 不进 git。
   - 契约零变更：OpenAPI 仍 `0.72.0` / 187 操作、迁移 `0052` / 130 表。
   - 真实浏览器 1440/390、axe 与真实 Core 412/探活验收留 `P3-T025`。

## 2. P3-T024 需要接线的现状与落点

1. **正式合同已就绪（无需新契约）**
   - 站点级操作：`listSiteEntrypoints`、`createSiteEntrypoint`、`verifySiteEntrypoint`、`setSitePrimaryEntrypoint`、`revokeSiteEntrypoint`、`updateSiteSlug`；组织运行时操作同上。
   - `Site` 读模型 Additive：`slug`、`primaryEntrypoint`（`entrypointId`/`url`/`scheme`/`host`/`basePath`/`kind`/`runtimeId`/`runtimeName`/`runtimeKind`/`verified`）、`servingReady`。
   - `SiteEntrypoint`：`state`（active/revoked，撤销不可逆且 `(host, basePath)` 不可复用）、`isPrimary` 原子唯一、`verified`、`kind`（managed_default/custom_domain/external）。
2. **管理端现状**
   - [`siteService.ts`](../../../apps/admin-web/src/services/siteService.ts) 目前只有 `HttpSiteService`（542 行级别，无 fixture 变体），`Site`/`SiteDraft` 类型已来自 core-client；需以同样模式追加 `SiteEntrypoint`/`slug` 操作，保留现有 `Tagged`、`SiteRequestError` 语义。
   - 站点页签：[`SiteManagementView.tsx`](../../../apps/admin-web/src/components/sites/SiteManagementView.tsx) 的 `SITE_TABS`（约第 68 行）在 `access` 与 `settings` 之间插 `entrypoints`「域名与入口」；现有深链 `setInitialSiteTab`/tab 切换需同步（P2-T063 的 siteTab 深链重应用逻辑）。
   - 「访问真实站点」触点：[`SiteManagementView.tsx`](../../../apps/admin-web/src/components/sites/SiteManagementView.tsx) 头部与列表行、[`ProjectOverviewView.tsx`](../../../apps/admin-web/src/components/overview/ProjectOverviewView.tsx)「发布站点」卡（当前读 `canonicalUrl`）、[`SitePublicationTab.tsx`](../../../apps/admin-web/src/components/sites/SitePublicationTab.tsx) 当前线上/激活/回滚成功区（约 184 行刷新 live pointer 之后）。
   - 原「设置」Tab 的 `canonicalUrl` 文案改为「SEO 规范链接覆写（可选，留空自动使用主入口地址）」。
3. **权限与边界**
   - 写入口仅项目管理员或当前站点负责人；普通 viewer/editor 只读但可点「访问真实站点」；归档项目冻结写入（复用站点/项目归档判定）。
   - 5 种状态：`servingReady === true` → 可点击外链 + 复制；未激活 → 禁用并提示先激活；`servingState === "deactivated"` → 禁用「线上访问服务已停用」；`primaryEntrypoint === null` → 引导「域名与入口」；运行时探活异常 → 仍可打开但展示非阻断警告。
   - `OpenLiveSiteButton` 必须 `target="_blank" rel="noopener noreferrer"`，URL 只取 `primaryEntrypoint.url`（绝不使用 `canonicalUrl` 或 `SiteDraft.basePath`）。
4. **412 与焦点**
   - `slug` / 入口写入需要强 ETag；删除/撤销必须 `ConfirmAction` 明示「撤销不可逆且旧域名不可再绑定」。412 保留本地输入，提供最新表示对照与确认重载；Dialog/抽屉关闭用 `OverlayFocusRestorer` 恢复焦点。
5. **演示模式**
   - `?demo=fixture` 需提供可控的 `SiteEntrypoint`/`slug` 演示数据（可像 P3-T023 的 Fixture 服务一样实现 `demo` 布尔接口），但真实 Core 路径默认仍走 `HttpSiteService`，fixture 通过不得称为真实集成。

## 3. 定向验证与控本要求（严禁全仓高强度跑批）

- **仅跑本项定向验证**（`apps/admin-web`）：
  - `pnpm --dir apps/admin-web lint`；
  - `pnpm --dir apps/admin-web test`（新增 `SiteEntrypointsTab`、`OpenLiveSiteButton`、5 状态渲染、412 保留输入、不可逆撤销确认、权限/归档禁用、焦点恢复与 390px 结构断言）；
  - `pnpm --dir apps/admin-web build`。
  - 若新增/引用 core-client 0.72.0 类型而 `dist` 缺失，先跑 `pnpm --dir packages/core-client build`（dist 未跟踪）；本任务不预期修改 `backend/`/OpenAPI/迁移。
- **明确免跑（留 `P3-T025` 收口）**：不跑根级全仓 `pnpm lint`/`test`/`build`、`db:smoke`/`db:constraints`、`backend/` 全量 Go 测试、全量 `pnpm core:integration`、`apps/site-renderer` 全量回归、`server:smoke`、`worker:smoke` 与 Playwright/Chromium E2E；不另建大体积 `*-commands.json`，命令/退出码精炼写入 P3-T024 Execution Record。
- 若执行 Go/契约命令须前置 `PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH"`；本任务原则上不需要。

## 4. 下一会话可直接复制的启动提示词

```text
在 /Users/xiaogang/github/jacktea/DocFabric 仅执行 P3-T024「管理端站点域名入口配置与全链路『访问真实站点』直达闭环」（P3-E05 Stage C-2）。不要自动执行后续任务。

先按分层协议阅读：AGENTS.md、docs/README.md、STATUS.md、PLAN.md、docs/issues/README.md、docs/issues/registry.json、docs/issues/phase-3/README.md、docs/issues/phase-3/P3-T020.md、docs/issues/phase-3/P3-T023.md、docs/issues/phase-3/P3-T024.md、docs/issues/handoffs/P3-T024-next-session.md、docs/design/site-runtime-and-entrypoints-spec.md（§5.2、§5.3、§5.4）、docs/adr/ADR-053-unified-site-runtime-and-entrypoints.md、docs/adr/ADR-049-cross-site-document-links.md、docs/adr/ADR-051-admin-ui-system.md。

核对 Git 与基线：执行 `git status --short --branch` 与 `git rev-parse HEAD`，确认当前位于分支 `codex/site-runtime-delivery`，且 `P3-T024` 依赖（`P3-T020`、`P3-T023`、`P2-T067`）在 `docs/issues/registry.json` 中均为 `Done`。绝不 reset、覆盖或清理其他任务工作。只将 `P3-T024` 由 `Planned → Ready → In Progress` 并登记 Owner 与精确基线。

按 P3-T024 与 Spec §5.2/§5.3/§5.4 实施：
1. 扩充 `apps/admin-web/src/services/siteService.ts`：消费 core-client 0.72.0 的 `listSiteEntrypoints`/`createSiteEntrypoint`/`verifySiteEntrypoint`/`setSitePrimaryEntrypoint`/`revokeSiteEntrypoint`/`updateSiteSlug` 及 `Site.slug`/`site.primaryEntrypoint`/`site.servingReady`，保留强 ETag 与 401/403/404/409/412/422 问题码映射；如需要可增加 fixture/demo 服务但不替代真实 Core。
2. 在 `SiteManagementView.tsx` 的 `SITE_TABS` 「访问与鉴权」与「设置」之间新增 `{ id: "entrypoints", label: "域名与入口", icon: "language" }` 并接入深链/概览/设置的引导；新建 `SiteEntrypointsTab.tsx`：展示/复制/打开默认托管地址，受强 ETag 编辑 `slug`（明确新旧入口防接管替换语义、不改历史快照），切换所选 `SiteRuntime`（复用 P3-T023 的 `SiteRuntimeService` 选择器），列出活跃/待验证/已撤销入口（可折叠历史），添加自定义域名/外部静态地址、验证、设为唯一主入口、`ConfirmAction` 不可逆撤销；`external_static` 时展示 SSG 导出命令与激活快照 `#N`。将「设置」Tab `canonicalUrl` 文案改为「SEO 规范链接覆写（可选，留空自动使用主入口地址）」。
3. 新建共享 `<OpenLiveSiteButton />` 并接入 4 个触点：站点详情头部 Action Bar、站点列表行操作、项目总览「发布站点」卡、`SitePublicationTab` 当前线上/激活/回滚成功反馈区。严格覆盖 5 种状态（`servingReady` 可点 + 复制；未激活禁用并指引；已停用禁用；无主入口引导到「域名与入口」；运行时异常旁路警告）；仅使用 `primaryEntrypoint.url`，`target="_blank" rel="noopener noreferrer"`。
4. 权限与安全：仅项目管理员或当前站点负责人可写 `slug`/入口；普通成员只读但可用外链；归档项目冻结写入。412 保留本地输入并支持核对/确认重载；不可逆撤销二次确认；Dialog/抽屉关闭后恢复焦点；1440px/390px 无横向溢出。
5. 补充定向测试（服务层与视图：入口生命周期、5 种访问状态、412 保留输入、撤销确认、权限/归档禁用、焦点恢复、390px/1440px 结构断言），并同步 P3-T024 Execution Record。

验证与控本要求（严禁无关高强度全仓跑批）：
- **仅跑本项定向验证**：`apps/admin-web` 下的 `pnpm lint`、`pnpm test`、`pnpm build`；若需要 core-client 0.72.0 类型则先 `pnpm --dir packages/core-client build`（dist 未跟踪）；如改动后端/契约才跑对应定向 `go test -run ...` 与 `pnpm validate-contracts`。
- **明确免跑（统一留待 P3-T025 收口）**：不要运行根级全仓 `pnpm lint`/`test`/`build`、`pnpm db:smoke`/`db:constraints`、`backend/` 全量 Go 测试、全量 49 套 `pnpm core:integration`、`apps/site-renderer` 全量回归、`server:smoke`、`worker:smoke` 及浏览器 E2E；无需另建大体积 `*-commands.json` 台账，直接将命令/退出码精炼写入 P3-T024 的 Execution Record。

交付与接力交接：
- 完成后先标 Review，单独自审范围、差异、定向验证与依赖（注明自审，非独立审查）后再标 Done；同步 P3-T024 Execution Record、`docs/issues/registry.json`、`docs/issues/phase-3/README.md` 与 `STATUS.md`。只做本地提交，不 push/merge/deploy。
- 【接力交接必做】按 P3-E05 顺序（P3-T020 → P3-T021 → P3-T022 → P3-T023 → P3-T024 → P3-T025），基于实际提交 SHA 创建 `docs/issues/handoffs/P3-T025-next-session.md`（延续「仅跑本项定向验证 + 明确免跑项（留 P3-T025）」原则），并在回复末尾输出下一任务 `P3-T025` 的完整可复制开始提示词。
```

# P3-T025 Next Session Handoff — 统一站点运行时全栈联合验收、本地工作流与文档收口

- 生成时间：2026-11-20
- 当前分支：`codex/site-runtime-delivery`
- 前置完成基线：`P3-T024` Done / `self_review_passed`（实现提交 `3c8c173adb7f6fd472a7af6a4f1a6ae2a85f03f2`；本 handoff 所在收口提交紧随其后）
- 目标任务：[P3-T025](../phase-3/P3-T025.md)（`P3-E05` Stage D / 阶段收口）
- 后续：`P3-T025` 为 `P3-E05` 最后一项，完成后按 GATES 口径评估 `P3-E05` 收口；不重开历史 Gate。

## 1. P3-T020～P3-T024 已交付基线摘要（供 P3-T025 直接验收）

1. **契约与迁移（P3-T020）**：OpenAPI `0.72.0` / 187 操作、迁移 `0052`（52 迁移 / 130 表）；组织级 `SiteRuntime` 5 操作、站点级 `SiteEntrypoint` 5 操作 + `updateSiteSlug`、`Site` Additive `slug`/`primaryEntrypoint`/`servingReady`、令牌保护的 `GET /api/v1/internal/runtime/resolve`；Core 在激活/回滚/停用/入口变更后异步 `/_internal/invalidate`。
2. **Renderer（P3-T021/P3-T022）**：`apps/site-renderer` 默认无状态多站点 server（仅 `DOCFABRIC_CORE_URL` + `DOCFABRIC_RENDERER_SECRET`，无需 `SITE_ID`）；`/_healthz`、令牌失效端点、2～5s 解析缓存、Public SHA-256 single-flight 物化与 `/_pub` immutable 缓存、Restricted 逐请求零缓存；`{mountPrefix}/_gateway/{search,analytics/*}` 与 `/_docfabric/follow|arrive` 同源网关；受限 401 OIDC+本地用户名/邮箱登录、多组织选择、站内 `returnTo`；managed 公开 HTML 零 `siteId`/`coreBaseUrl`。
3. **组织运行时 UI（P3-T023）**：组织设置「站点渲染器」路由/视图、真实 `@docfabric/core-client` `SiteRuntime` 服务、强 `If-Match`、`Idempotency-Key`、Core 侧探活、成员只读且 `internalUrl` 双重掩码、412 保留输入；`apps/admin-web` lint 0 / 541 tests / build 0。
4. **站点入口与直达闭环（P3-T024）**：
   - `apps/admin-web/src/services/siteService.ts` 新增 `SiteEntrypointService`/`HttpSiteEntrypointService` 与 `FixtureSiteEntrypointService`；消费 `0.72.0` 六项站点级操作，create 发送 `Idempotency-Key` 并只接受强 ETag，slug 更新发送精确 `If-Match`；
   - 「域名与入口」页签（`SITE_TABS` 的 `access` 与 `settings` 之间，`language` 图标）：slug 强 ETag 编辑 + 412 本地输入保留/对照/确认重载、运行时列表与 `managed_default` 新建、活跃/待验证入口、折叠已撤销历史、HTTP 校验/管理员确认/设主/`ConfirmAction` 不可逆撤销、`external_static` 导出命令与激活快照 `#N`、Core `checkHealth` 异常旁路告警；
   - 共享 `OpenLiveSiteButton` 已接入站点头部 Action Bar、列表行、项目总览「发布站点」卡、发布「当前线上」与激活/回滚成功反馈；只取 `primaryEntrypoint.url`，覆盖 ready/未激活/已停用/缺主入口/运行时异常，`target="_blank" rel="noopener noreferrer"`；
   - 权限：项目管理员或当前站点负责人可写，普通成员只读仍可外链，归档项目冻结；`canonicalUrl` 文案改为「SEO 规范链接覆写（可选，留空自动使用主入口地址）」。
   - 验证基线：`apps/admin-web` lint 0（prettier + tsc + 160 TSX inventory）/ `pnpm test` **552/552**（11 项 P3-T024）/ `pnpm build` 0。
5. **已接受的局限（P3-T025 不得当作已完成）**：
   - 未调用真实 Core/PostgreSQL/RustFS/Meilisearch；服务层仅以真实 `core-client` 请求形状 + mock `fetch` 验证，fixture 是离线演示，不等于真实集成；
   - 未运行真实浏览器 1440px/390px、`@axe-core/playwright`、真实 412/键盘焦点、运行时离线告警与 SSG 导出实测；
   - 管理端站点详情仍默认走 `HttpSiteService`；仅入口服务支持 fixture 注入，`?demo=fixture` 尚无完整离线站点数据源；
   - 契约零变更：OpenAPI 仍 `0.72.0` / 187 操作、迁移仍 `0052` / 130 表；`packages/core-client/dist` 未跟踪，若类型缺失重建即可。

## 2. P3-T025 需要完成的工作

1. **本地工作流文档**：`.env.example` 增加 `DOCFABRIC_RENDERER_PUBLIC_URL`、`DOCFABRIC_RENDERER_INTERNAL_URL`、`DOCFABRIC_RENDERER_ROUTING_MODE`（`path` 默认）、`DOCFABRIC_RENDERER_SECRET`、`DOCFABRIC_RENDERER_ALLOW_LOOPBACK`；根 `README.md` 与 `apps/site-renderer/README.md` 的四进程启动指南明确「单实例服务全部站点、无需逐站 `SITE_ID`」，保留显式 `fixture` / `export` 模式说明。
2. **单一全栈 E2E 脚本**：`scripts/site-runtime-e2e.mjs`（一次性隔离 PostgreSQL/RustFS/Meilisearch + 真实 Core/Worker/Admin/单一 Renderer + Chromium），覆盖 P3-T025 Scope 的 6 组场景：多站同跑+后台直达、公开 HTML 零内部标识+同源网关、激活/回滚/停用即时生效、受限本地登录与撤权即时 403、开箱即用跨站跳转、入口防接管+SSG/fixture 回归+axe/1440/390 响应式。
3. **全量收口验证**：按 P3-T025 Validation 执行根级 `pnpm lint`/`test`/`build`/`validate-contracts`/`codegen:check`、`pnpm db:smoke`/`db:constraints`/`core:integration`、`node scripts/site-runtime-e2e.mjs`。这是 `P3-E05` 唯一授权的全量收口，不得在更早任务重复跑批；本项也不向后续任务递延免跑项。Go 命令前置 `PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH"`。
4. **证据与状态**：产出 `docs/issues/evidence/P3-T025.md` 与 `P3-T025-commands.json`（工作目录/命令/退出码/用例矩阵/未验证项）；同步 `docs/design/site-runtime-and-entrypoints-spec.md`、`docs/plans/site-runtime-delivery-plan.md`、`STATUS.md`、`docs/issues/registry.json`、`docs/issues/phase-3/README.md`；若独立核对 P8-EXIT Portal 标识冲突的解决事实，只记录可核对运行事实，不改写历史 Gate 结论。
5. **交付纪律**：只做本地提交，不 push/merge/deploy；先标 Review，复核范围、差异、全量证据与依赖后标 Done（注明自审或独立审查）；完成后报告 `P3-E05` 收口结论与剩余风险。

## 3. 下一会话可直接复制的启动提示词

```text
在 /Users/xiaogang/github/jacktea/DocFabric 仅执行 P3-T025「统一站点运行时全栈联合验收、本地工作流与文档收口」（P3-E05 Stage D / 最后一项）。不要自动执行其他后续任务。

先按分层协议阅读：AGENTS.md、docs/README.md、STATUS.md、PLAN.md、docs/issues/README.md、docs/issues/registry.json、docs/issues/phase-3/README.md、docs/issues/phase-3/P3-T025.md、docs/issues/handoffs/P3-T025-next-session.md、docs/design/site-runtime-and-entrypoints-spec.md、docs/adr/ADR-053-unified-site-runtime-and-entrypoints.md、docs/adr/ADR-049-cross-site-document-links.md、docs/adr/ADR-051-admin-ui-system.md。

核对 Git 与基线：执行 `git status --short --branch` 与 `git rev-parse HEAD`，确认当前位于分支 `codex/site-runtime-delivery`，且 `P3-T025` 依赖（`P3-T022`、`P3-T024`）在 `docs/issues/registry.json` 中均为 `Done`。绝不 reset、覆盖或清理其他任务工作。只将 `P3-T025` 由 `Planned → Ready → In Progress` 并登记 Owner 与精确基线。

按 P3-T025 Scope 实施：
1. 更新 `.env.example`、根 `README.md`、`apps/site-renderer/README.md`：多站点单实例无需逐站 `DOCFABRIC_SITE_ID`；补齐 `DOCFABRIC_RENDERER_{PUBLIC_URL,INTERNAL_URL,ROUTING_MODE,SECRET,ALLOW_LOOPBACK}` 开发默认值与说明；保留 `fixture`/`export` 模式。
2. 新建 `scripts/site-runtime-e2e.mjs`（真实一次性隔离 PG/RustFS/Meilisearch + 真实 Core/Worker/Admin/单一 Renderer + Chromium）：覆盖多站同跑与后台「访问真实站点」直达、公开 HTML 零 `siteId`/`coreBaseUrl` 与 `/_gateway/*` 搜索/PV/反馈、激活/回滚/停用不重启即时生效、受限 401 零泄露+本地账号同源登录+撤权即时 403+`no-store`/`Vary`、`/_docfabric/follow|arrive/*` 开箱即用跨站跳转、slug/入口防接管+`DOCFABRIC_RENDERER_MODE=export`/`fixture` 关键回归+`@axe-core/playwright` 0 违规+1440px/390px 无横向溢出。
3. 执行 P3-T025 Validation 的全量收口验证（本项是 P3-E05 唯一全量跑批，不得向后续任务递延）：根级 `pnpm lint`、`pnpm test`、`pnpm build`、`pnpm validate-contracts`、`pnpm codegen:check`；`pnpm db:smoke`、`pnpm db:constraints`、`pnpm core:integration`；`node scripts/site-runtime-e2e.mjs`。Go 命令前置 `PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH"`。若真实环境不可用，如实记为未验证，不写“通过”。
4. 产出 `docs/issues/evidence/P3-T025.md` 与 `P3-T025-commands.json`，记录工作目录/命令/退出码/用例矩阵/未验证项；同步 `docs/design/site-runtime-and-entrypoints-spec.md`、`docs/plans/site-runtime-delivery-plan.md`、`STATUS.md`、`docs/issues/registry.json`、`docs/issues/phase-3/README.md` 的 P3-E05 收口状态；不改写 `P3-EXIT`/`P7-EXIT`/`P8-EXIT` 历史结论，不宣称 V1 发布就绪自动通过。
5. 完成后先标 Review，单独自审范围、差异、全量证据与依赖（注明自审，非独立审查）后再标 Done；只做本地提交，不 push/merge/deploy；最终报告 P3-E05 收口结论、命令退出码与未验证/风险项。

注意：P3-T024 已交付的已知局限（真实 Core/浏览器未验、fixture 非集成证据、`?demo=fixture` 无完整站点数据源）必须由本项真实全栈运行覆盖或如实登记；不得用源码不变量测试替代真实浏览器/全栈证据，也不得把 fixture 通过称为真实集成。
```

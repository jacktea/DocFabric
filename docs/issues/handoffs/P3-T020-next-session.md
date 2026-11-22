# 下一会话提示词：P3-T020

```text
在 /Users/xiaogang/github/jacktea/DocFabric 仅执行 P3-T020「站点运行时（SiteRuntime）与受管入口契约、迁移与 Core API」（P3-E05 Stage A）。不要自动执行后续任务。

先按分层协议阅读：AGENTS.md、docs/README.md、STATUS.md、PLAN.md、docs/issues/README.md、docs/issues/registry.json、docs/issues/phase-3/README.md、docs/issues/phase-3/P3-T020.md、docs/plans/site-runtime-delivery-plan.md、docs/design/site-runtime-and-entrypoints-spec.md、docs/adr/ADR-053-unified-site-runtime-and-entrypoints.md，以及 P3-EXIT、P3-T018、P7-EXIT、P2-T073 的最终 Done 证据。

核对 Git 与基线：执行 `git status --short --branch` 与 `git rev-parse HEAD`。保留已有未提交的 P3-E05 规划文档，绝不 reset、覆盖或清理其他任务工作。若当前位于 main，新建并切换到分支 `codex/site-runtime-delivery`。复核 registry.json 中前置依赖 P3-EXIT、P3-T018、P7-EXIT、P2-T073 均为 Done 后，只将 P3-T020 由 Planned → Ready → In Progress，登记 Owner 与精确基线。

本项基于当前基线（OpenAPI 0.71.0 / 迁移 0051）实施以下核心工作：
1. 正式 OpenAPI 合同与事件契约（Additive 0.72.0）：
   - 扩展 `api/openapi.yaml`、`api/PROTOCOL.md`、`api/fixtures/{cases,protocol}.json`、`scripts/openapi-contract.mjs` 与 `api/events/` 元数据变更事件契约：
     - 组织级 SiteRuntime：`listOrganizationSiteRuntimes`、`createOrganizationSiteRuntime`、`getOrganizationSiteRuntime`、`updateOrganizationSiteRuntime`、`checkOrganizationSiteRuntimeHealth`；
     - 站点级 Entrypoint 与 Slug：`listSiteEntrypoints`、`createSiteEntrypoint`、`verifySiteEntrypoint`、`setSitePrimaryEntrypoint`、`revokeSiteEntrypoint`、`updateSiteSlug`；
     - `Site` 读模型 Additive 字段：`slug`、`primaryEntrypoint`、`servingReady`；
     - 内部运行时解析：`resolveRuntimeEntrypoint`（`GET /api/v1/internal/runtime/resolve`，使用专用 `rendererTokenAuth` 请求头 `X-DocFabric-Renderer-Token`，不接受匿名或用户会话）。
   - 执行 `pnpm codegen` 并确认 `pnpm codegen:check` 与 `pnpm validate-contracts` 通过。
2. 数据库正向增量迁移（`backend/migrations/0052_site_runtimes_and_entrypoints.sql` 并同步 `manifest.json`）：
   - 新建 `site_runtimes` 表（`rt_...` 短 ID）、部分唯一索引（每组织最多一条活跃默认运行时）及组织级审计表分支；
   - `sites` 表新增 `organization_id`（由触发器从 `projects.organization_id` 填充并禁止篡改）与同组织唯一 `slug`（正则 `^[a-z0-9]+(-[a-z0-9]+)*$`，存量回填并兼容 `site_create_requests` / `site_list_snapshots`）；
   - Additive 扩展 `site_entrypoints`（`runtime_id`、`kind`、`scheme`、`is_primary` 部分唯一索引、`verification_token`），严守迁移 `0045` 防域名接管触发器（禁止 DELETE 与改绑），回填历史记录并接入 `core_capture_change('site_entrypoint')`。
3. Core 配置、服务与安全边界：
   - `backend/internal/server/config.go` 解析 `DOCFABRIC_RENDERER_PUBLIC_URL`、`DOCFABRIC_RENDERER_INTERNAL_URL`、`DOCFABRIC_RENDERER_ROUTING_MODE`、`DOCFABRIC_RENDERER_SECRET`、`DOCFABRIC_RENDERER_ALLOW_LOOPBACK`，启动时按需引导/同步默认运行时；
   - 实现 `SiteRuntime` CRUD（强 ETag 412、幂等键、非组织管理员响应隐藏 `internalUrl`、SSRF 协议/网段/禁用重定向校验及 `/_healthz` 探活）；
   - 实现 `createSite` 自动分配组织唯一 `slug` 与 `managed_default` 入口，`SiteEntrypoint` 防域名接管/原子主入口/归档冻结，`updateSiteSlug` 原子新建并不可逆撤销旧默认入口；
   - 实现 `/api/v1/internal/runtime/resolve` 严格令牌鉴权与只读路由元数据返回（绝不泄露草稿或正文）；激活/回滚/停用/入口变更提交后异步推送 `/_internal/invalidate`；兼容更新 `cross_site_navigation.go` 与 `backend/cmd/site-entrypoint/main.go`。

验证与控本要求（严禁无关高强度全仓跑批）：
- 本机默认 PATH `go` 为 1.26.10，含 Go/契约检查的命令前置 `PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH"`。
- **仅跑本项定向验证**：
  - 契约与迁移：`pnpm codegen:check`、`pnpm validate-contracts`、`pnpm db:smoke`、`pnpm db:constraints`；
  - Go 定向测试（`backend/`）：`go vet ./...`、`go build ./...`、以及精准定向子测试 `go test ./internal/core/... ./internal/server -run 'TestSiteRuntime|TestSiteEntrypoint|TestRuntimeResolve|TestSite|TestCrossSite'`（覆盖本次新增单测/集成与受影响用例）。
- **明确免跑（统一留待 P3-T025 收口）**：不要运行根级全仓 `pnpm lint`/`test`/`build`、全量 49 套 `pnpm core:integration`、`apps/admin-web`、`apps/site-renderer`、`server:smoke`、`worker:smoke` 及浏览器测试；也无需另造大体积 `*-commands.json` 台账，直接将命令/退出码精炼写入 P3-T020 的 Execution Record。

交付与接力交接：
- 完成后先标 Review，单独自审范围、差异、定向验证与依赖（注明自审，非独立审查）后再标 Done；同步 P3-T020 Execution Record、`docs/issues/registry.json`、`docs/issues/phase-3/README.md` 与 `STATUS.md`。只做本地提交，不 push/merge/deploy。
- 【接力交接必做】在收口完成时，按 P3-E05 顺序（P3-T020 → P3-T021 → P3-T022 → P3-T023 → P3-T024 → P3-T025），基于本次实际提交 SHA 与契约结果，创建 `docs/issues/handoffs/P3-T021-next-session.md`（同样坚持「仅跑本项定向验证 + 明确免跑项（留 P3-T025）」原则），并在回复末尾输出下一任务 `P3-T021` 的完整可复制开始提示词（同时延续该接力交接与控本原则，直至 P3-T025 全部完成为止）。
```

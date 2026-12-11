# Next Session Handoff — `P3-T064`（Webhook 订阅与投递契约底座）

- 交接生成时间：2026-12-11
- 当前分支：`codex/v1.1-batch-d`（本地，未 push）
- 当前基线：`7ba400e3`（`P3-T063` 立项冻结与登记提交）
- 批次状态：`P3-E14` 已立项；`P3-T063` Done / `self_review_passed`；`P3-T064` Ready（已获用户批次授权）

## 1. 当前进度摘要

- 用户 2026-12-11 完成 4 项范围拍板（Organization + Project 双层订阅、首期全量 5 类渠道、4 类业务事件 + 可选全量原始事件订阅、`codex/v1.1-batch-d` 仅本地提交）。
- [ADR-071](../../adr/ADR-071-outbound-webhooks-and-notifications.md)、[功能规格](../../design/outbound-webhooks-spec.md)、[实施计划](../../plans/outbound-webhooks-plan.md) 已冻结；`P3-E14` 与 7 项已登记 registry（308 issues / 77 epics）与 Phase 3 README。
- 未写任何产品代码；`api/openapi.yaml`、`backend/migrations/*`、`backend/internal/*`、`apps/*`、`packages/*` 均未修改。
- 改动前基线四项门禁（`toolchain:check` / `validate-contracts` / `codegen:check` / `lint`）退出码均为 `0`。

## 2. 本任务目标与关键锚点

- **迁移 `0005_outbound_webhooks.sql`**（`0001`～`0004` 逐字节不变）：
  - `webhook_subscriptions`（含 `event_filters jsonb {"business":[...],"raw":bool}`、`secret_encrypted` 正则约束、`metadata_version`、组织级 `project_id IS NULL`）；
  - `webhook_deliveries`（`UNIQUE (subscription_id, event_id)`、`state IN ('pending','succeeded','dead')`、`available_at/attempts/max_attempts/error_code` 等）；
  - `notification_smtp_settings`（组织级 1:1、`security IN ('starttls','tls','none')`）；
  - `z_webhook_fanout` 触发器 + `webhook_fanout()`（同事务分发、`ON CONFLICT DO NOTHING`）；
  - `organization_change_audit` / `organization_change_outbox` operation 白名单扩展；同步 `manifest.json` 与 `README.md`。
- **OpenAPI `0.98.0`**：Spec §4.1 的 18 个操作（组织 10 / 项目 8）、schema、错误码；`pnpm codegen` 刷新 `backend/internal/coreapi/api.gen.go`、`packages/core-client/src/schema.gen.ts`、`tools/codegen/manifest.json`；`api/fixtures/{cases,protocol}.json` 追加配对用例（**不得新增 fixture 文件**，目录白名单被 `scripts/openapi-contract.mjs:1154-1159` 硬断言）。
- **Core API**：订阅 CRUD（两层）、投递记录查询、SMTP 配置读写、一键测试入队、权限守卫（组织管理员 / `projectAdminGovernance`）、归档冻结、审计写入。
- **密文与 SSRF 复用**：`ai.SealSecret`/`OpenSecret`（`backend/internal/ai/secrets.go:20-73`）扩展独立 AAD `docfabric-notify-v1`；`validateRuntimeURLSSRF`/`newSSRFSafeHTTPClient`（`backend/internal/core/site_runtimes.go:66-78`）。
- **门禁期望值同步**：`scripts/db-smoke.mjs`（迁移列表 / `145` 表 / `expectedTables` / 升级探针）、`scripts/openapi-contract.test.mjs`（`0.98.0` / `290` 操作）、`scripts/db-constraints.mjs`（如涉及）。
- 规格：[outbound-webhooks-spec.md](../../design/outbound-webhooks-spec.md) §1、§4、§7；ADR-071 §D1/D2/D4/D6。

## 3. 非目标与约束

- 不实现投递循环、渠道适配器与事件发射点（归 `P3-T065`～`P3-T067`）；测试投递只入队不投递。
- 不实现管理端 UI（归 `P3-T068`）；不修改既有 272 个操作的语义。
- 不新增 Go/前端依赖；不引入新基础设施；不 push、不合并 `main`。
- Go 工具链前置：`PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH" GOTOOLCHAIN=local`。
- 数据库门禁脚本会启动一次性 PostgreSQL 容器；端口由脚本动态分配。

## 4. 下一会话启动提示词（可直接复制）

```text
请严格遵守 AGENTS.md 与 docs/README.md 的分层阅读协议，读取 docs/issues/registry.json、docs/issues/phase-3/P3-T064.md、docs/issues/handoffs/P3-T064-next-session.md、docs/design/outbound-webhooks-spec.md §1/§4/§7 与 docs/adr/ADR-071-outbound-webhooks-and-notifications.md §D1/D2/D4/D6。

执行 P3-T064：交付迁移 0005_outbound_webhooks.sql（三张表 + z_webhook_fanout 分发触发器 + 组织审计白名单扩展，0001～0004 逐字节不变）、OpenAPI 0.98.0（Spec §4.1 的 18 个操作）与双端生成物及 api/fixtures 配对用例（不得新增 fixture 文件）、Core 订阅/投递记录/SMTP 配置 API 与权限/归档/审计、secret 密文（独立 AAD docfabric-notify-v1）与掩码、目标 URL 的 SSRF 写入校验，并同步 db-smoke / openapi-contract.test.mjs 期望值。完成后运行 pnpm validate-contracts / codegen:check / db:smoke / db:constraints / core:integration / lint 与 Go 单测，编写证据与 P3-T065 交接，更新 registry 与 phase README，并仅在 codex/v1.1-batch-d 本地提交；不要 push、不要合并 main。前置 PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH" GOTOOLCHAIN=local。
```

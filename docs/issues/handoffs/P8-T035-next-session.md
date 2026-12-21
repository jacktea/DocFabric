# P8-T035 下一会话交接提示词（`v1.2-A` / `P8-E11` 首发任务）

## 进度摘要

- 阶段 1 首发批次 **`v1.2-C`（`P2-E34`）** 已全部 **Done / `self_review_passed`（自审）**，并已合并 `main@dadd0100` 且随 `v1.0.12-beta.5`（`f9141bca`）推送 `origin/main`（当前 `main` 与 `origin/main` 同步、工作区干净）。
- 阶段 1 第二批次 **`v1.2-A`（可观测性与企业生产运维 / `P8-E11`）** 已于 2026-12-20 经用户拍板全部 7 项决策后在分支 **`codex/v1.2a-observability-ops`**（基于 `main@dadd0100`）完成立项并冻结：
  - [ADR-080](../../adr/ADR-080-observability-audit-dlq-and-backup-ops.md)
  - [observability-and-production-ops-spec.md](../../design/observability-and-production-ops-spec.md)
  - [observability-and-production-ops-plan.md](../../plans/observability-and-production-ops-plan.md)
  - Epic `P8-E11`（`P8-T035`～`P8-T040`）已登记至 `docs/issues/registry.json`、`docs/issues/phase-8/README.md` 与 `docs/issues/DEPENDENCIES.md`。
- **`P8-T035`** 当前状态为 **`Ready`**（待用户明确调度后认领开工）；`P8-T036`～`P8-T040` 为 **`Planned`**。

## 代码与契约锚点

- **分支与基线**：`codex/v1.2a-observability-ops`（基于 `main@dadd0100` / tag `v1.0.12-beta.5`）。
- **OpenAPI 基线**：`api/openapi.yaml` **`0.106.0`**（**318 操作** / `1023` contract cases / `2333` protocol cases）→ 目标 **`0.107.0`**（**330 操作**，向后兼容新增 12 操作 + `WebhookDelivery` 可选 `replayCount`/`lastReplayedAt`）。
- **Events 基线**：Core Events **`44` source kinds / `118` mutation operations**；需同步更新 `api/events/organization-profile-change.schema.json`（及必要 fixtures）补齐 5 项组织级运维审计操作枚举。
- **迁移基线**：`backend/migrations/manifest.json` 止于 `0018_editorial_productivity.sql`（18 迁移 / **135 public 表** / **45 `z_core_change`**）→ 新增前向迁移 **`0019_observability_audit_dlq.sql`**（19 迁移 / **136 public 表** / **`45` `z_core_change`**；新增 `ops_replay_requests`，扩展 `outbox_events` / `webhook_deliveries` 列与索引、`core_change_audit` / `organization_change_audit` 查询索引与白名单）。
- **高危冻结断言文件清单（`P8-T035` 必同步核对）**：
  - `backend/internal/openapiimport/normalized_test.go`（operations `318 → 330`）
  - `scripts/openapi-contract.test.mjs`（operations / cases 数）
  - `scripts/api-protocol.test.mjs`（cases / sequences 数）
  - `scripts/search-projection-contract.test.mjs`（`coreKinds` / `coreOperations`，若变动）
  - `scripts/db-migrate.test.mjs`、`scripts/db-smoke.mjs`、`scripts/db-constraints.mjs`（迁移清单 `0019`、表数 `135 → 136`、触发器保持 `45`）
- **关键既有文件锚点**：`backend/migrations/0001_core.sql`（`outbox_events`/`core_change_audit`/`organization_change_audit`）、`backend/migrations/0005_outbound_webhooks.sql`（`webhook_deliveries` 与 `organization_change_audit_operation_check` 既有 9 项白名单）、`backend/migrations/0008_analytics_incremental_and_cleanup_indexes.sql`（`core_change_immutable` 函数）、`backend/internal/worker/history_cleanup.go`（`*_requests` 自动清理发现）、`backend/internal/core/webhook_deliveries.go`。
- **代码生成与存根**：`backend/internal/coreapi/*.gen.go`、`backend/internal/codegenspike/replay.gen.go`、`packages/core-client/src/schema.gen.ts`、`tools/codegen/manifest.json`；为 12 个新操作补齐 `ErrNotImplemented`（501）存根供 `P8-T037` 实现。

## 非目标边界

- 不修改历史迁移 `0001..0018` 任何字节。
- 不实现业务 handler、`history_cleanup` 修复、`outbox.go` `discarded_at IS NULL` 过滤、`/metrics` 监听、前端 UI 或备份恢复脚本（分别归 `P8-T036`～`P8-T039`）。
- 不修改 [ADR-071](../../adr/ADR-071-outbound-webhooks-and-notifications.md) 既有 8 类业务通知枚举，不放宽 `UNIQUE (subscription_id, event_id)`。
- **外键与 `ON DELETE SET NULL` 陷阱**：`outbox_events.last_replayed_by_user_id`、`outbox_events.discarded_by_user_id` 与 `webhook_deliveries.last_replayed_by_user_id` 均为 `ON DELETE SET NULL`，**严禁**与对应时间戳列写等价空 CHECK（避免删用户触发违背 CHECK）。
- 不把组织成员/团队/OIDC/API Token/登录审计并入 `v1.2-A`（留归 `v1.2-B`）。
- 不修改历史门禁 `P0-EXIT`～`P8-EXIT`；未经用户授权不执行 `git push`、合并 `main`、打 tag 或发布。

## 可直接复制的下一会话启动提示词

```text
请认领并执行 DocFabric 本地 Issue P8-T035（P8-E11 / v1.2-A 契约与迁移底座）。

开始前按 docs/README.md 分层加载：
- AGENTS.md
- docs/issues/registry.json（确认 P8-T035 为 Ready，依赖 P2-T163 与 P8-T034 均已 Done）
- docs/issues/phase-8/P8-T035.md
- docs/issues/handoffs/P8-T035-next-session.md
- docs/adr/ADR-080-observability-audit-dlq-and-backup-ops.md
- docs/design/observability-and-production-ops-spec.md（§2、§3）

目标与边界：
- 分支：codex/v1.2a-observability-ops（基于 main@dadd0100 / v1.0.12-beta.5；当前工作区应干净）
- 将 api/openapi.yaml 从 0.106.0（318 操作）向后兼容增量升至 0.107.0（330 操作），新增 12 个操作（组织/项目审计查询与导出、组织 Outbox DLQ 查询/单条重放/批量重放/核销、组织/项目 Webhook 失败投递单条/批量重放）及 WebhookDelivery 的 replayCount/lastReplayedAt，同步 codegen、501 存根、api/PROTOCOL.md 与 fixtures
- 同步 api/events/organization-profile-change.schema.json 扩展 5 项运维审计操作枚举（不改动 ADR-071 8 类业务通知枚举）
- 新增前向迁移 backend/migrations/0019_observability_audit_dlq.sql（19 迁移 / 136 表 / z_core_change 保持 45，绝不修改 0001..0018 任何字节）与 manifest.json；严格遵守 Spec §2.1/§2.2 约束（*_by_user_id 为 ON DELETE SET NULL，禁止与时间戳列写等空 CHECK）；新增 ops_replay_requests（含 completed_at）并扩展 organization_change_audit_operation_check 至 14 项
- 同步全部高危冻结断言（normalized_test.go、openapi-contract.test.mjs、api-protocol.test.mjs、search-projection-contract.test.mjs 若变动、db-migrate.test.mjs、db-smoke.mjs、db-constraints.mjs）
- 运行 Go/pnpm 命令前设置 PATH="$HOME/.go/go1.25.5/bin:$PATH" GOTOOLCHAIN=local
- 完成后运行 db-migrate.test.mjs、db:smoke、db:constraints、toolchain:check、validate-contracts、codegen:check、go test ./internal/openapiimport ./internal/coreapi 与 pnpm lint，按 AGENTS.md 记录 Execution Record、证据文件 docs/issues/evidence/P8-T035.md 与自审状态，并生成 P8-T036/P8-T037/P8-T039 交接提示词。不要实现业务 handler/UI/metrics/备份脚本，不要 push、合并 main 或打 tag。
```

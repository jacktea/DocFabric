# P8-T037 下一会话交接提示词（`v1.2-A` / `P8-E11` 审计查询/导出、Outbox DLQ 与 Webhook 重放后端及清理修复）

## 进度摘要

- `P8-E11`（`v1.2-A`）已冻结 [ADR-080](../../adr/ADR-080-observability-audit-dlq-and-backup-ops.md) · [Spec](../../design/observability-and-production-ops-spec.md) · [Plan](../../plans/observability-and-production-ops-plan.md)。
- 依赖 **`P8-T035` 已 Done / `self_review_passed`（自审）**：OpenAPI `0.107.0`（330 操作 / 1047 contract cases / 2437 protocol cases / 55 sequences）、Go/TS codegen、`api/events/organization-profile-change.schema.json` 5 项运维审计操作枚举、迁移 `0019_observability_audit_dlq.sql`（19 迁移 / 136 表 / 45 `z_core_change`）已冻结；12 个新操作当前在 `backend/internal/core/observability_ops_stubs.go` 中为 `ErrNotImplemented`（501）存根。证据见 [P8-T035.md](../evidence/P8-T035.md)。
- `P8-T036`（三进程 Prometheus `/metrics` 隔离端点与 Grafana 看板/告警模板）已收口 **Done / `self_review_passed`（自审）**：独立默认关闭 listener、Go `observability` 包与 server/worker 指标接线、Renderer 纯 TS Exposition 0.0.4、`deploy/observability/` 看板/告警及 Compose 内网 `expose` 已落地；证据见 [P8-T036.md](../evidence/P8-T036.md)。**本任务不要修改或破坏 metrics 接线、`DOCFABRIC_METRICS_*` 配置与 `deploy/observability/`。**
- `P8-T037` 当前为 **`Planned`**（依赖 `P8-T035` 已满足），Owner 未分配，等待用户明确调度后认领开工；`P8-T038` 依赖本任务，仍为 `Planned`。

## 代码与契约锚点

- 分支：`codex/v1.2a-observability-ops`（基于 `main@dadd0100` / `v1.0.12-beta.5`）；保留工作区已有修改，不 reset。
- 正式契约（0.107.0，已冻结）：
  - 审计查询/导出：`listOrganizationAuditLogs`、`exportOrganizationAuditLogs`、`listProjectAuditLogs`、`exportProjectAuditLogs`；共享 Schema `AuditLogEntry`/`AuditLogList`/`AuditLogScope`；导出 `format=csv|json`、硬上限 10,000、`422 AUDIT_EXPORT_LIMIT_EXCEEDED`、`Content-Disposition`、`Cache-Control: no-store` + `X-Content-Type-Options: nosniff`；
  - Outbox DLQ：`listOrganizationOutboxDlq`、`replayOrganizationOutboxDlqEvent`、`bulkReplayOrganizationOutboxDlq`、`discardOrganizationOutboxDlqEvent`；Schema `OutboxDlqEvent`/`OutboxDlqList`/`OutboxDlqReplayResult`/`DiscardOutboxDlqRequest`/`OpsBulkResult`；强 `Idempotency-Key`；`409 OUTBOX_REPLAY_UNSUPPORTED_EVENT`、`409 OUTBOX_EVENT_NOT_DEAD`、`409 ARCHIVED`、`409 IDEMPOTENCY_KEY_REUSED`；
  - Webhook 重放：`replayOrganizationWebhookDelivery`、`bulkReplayOrganizationWebhookDeliveries`、`replayProjectWebhookDelivery`、`bulkReplayProjectWebhookDeliveries`；Schema `WebhookDeliveryReplayResult`/`OpsBulkResult`；`409 SUBSCRIPTION_DISABLED`、`409 WEBHOOK_DELIVERY_NOT_REPLAYABLE`、`409 ARCHIVED`；`WebhookDelivery` 回填可选 `replayCount`/`lastReplayedAt`。
- 迁移 `0019` 已落库的列与约束：
  - `outbox_events`: `replay_count`, `last_replayed_at`, `last_replayed_by_user_id` (`ON DELETE SET NULL`), `discarded_at`, `discarded_by_user_id` (`ON DELETE SET NULL`), `discard_reason`；索引 `outbox_events_dlq_idx` / `outbox_events_core_audit_target_idx`；CHECK `outbox_events_replay_state_check`、`outbox_events_discard_state_check`、`outbox_events_discard_unprocessed_check`。
  - `webhook_deliveries`: `replay_count`, `last_replayed_at`, `last_replayed_by_user_id` (`ON DELETE SET NULL`)；索引 `webhook_deliveries_org_state_created_idx` / `webhook_deliveries_project_state_created_idx`；保持 `UNIQUE (subscription_id, event_id)`。
  - `organization_change_audit_operation_check` 14 项；`ops_replay_requests` 主键 `(principal_id, scope_key, operation, request_key)`、operation CHECK 5 项、status 2xx CHECK、body object CHECK、`completed_at` 索引（自动进入 `history_cleanup` 30 天 `*_requests` 清理）。
- 待替换存根：`backend/internal/core/observability_ops_stubs.go`（12 方法）；需新增 `backend/internal/core/audit_logs.go`、`outbox_dlq.go` 并扩展 `webhook_deliveries.go`、`http_routes.go`（query 白名单、路由接线、流式导出响应头）。
- 清理/Worker 锚点：`backend/internal/worker/history_cleanup.go`（`outbox:processed` 清理 SQL 增加 `AND NOT EXISTS (SELECT 1 FROM public.core_change_audit a WHERE a.event_id = outbox_events.id)`）；`backend/internal/worker/outbox.go`（`ClaimNextFiltered` / `ClaimBatchWithLeaseFiltered` 增加 `AND discarded_at IS NULL`）。
- 既有可复用锚点：`backend/internal/core/webhook_deliveries.go`、`webhook_subscriptions.go`、`permissions.go`、`keyset_cursor.go`、`site_preview.go`/`outbox_events` payload 读取模式；`backend/internal/core/http_kernel.go`、`projects_http.go`；`scripts/db-constraints.mjs` 中的 0019 约束用例。
- 可重放分类白名单（Spec §3.2 / ADR-080 D3）：`outbox.probe`、`notification.event.v1`（仅 ack，不二次扇出）、非 `publication_build` 创建的 `core.change.v1` 可重放；`ai.job.v1`→`AI_JOB_TERMINAL`、`transfer.job.v1`→`TRANSFER_JOB_TERMINAL`、`core.change.v1 + publication_build create`→`PUBLICATION_BUILD_TERMINAL`、未知类型→`UNKNOWN_EVENT_TYPE` 全部 fail-closed。

## 非目标边界

- 不修改 `api/openapi.yaml`、契约 Schema、`api/events/*` 或历史迁移 `0001..0019`（契约已由 `P8-T035` 冻结；如发现契约缺口记录具体文件/冲突点并暂停该处实现上报）。
- 不实现前端 UI（归 `P8-T038`）、Prometheus `/metrics`（已由 `P8-T036` 完成）或备份恢复脚本（归 `P8-T039`）。
- 不扩展 ADR-071 的 8 类业务通知枚举；不放宽 `UNIQUE (subscription_id, event_id)`；不向审计/导出响应或 DLQ 列表泄露正文、批注正文、密钥、Webhook URL、收件人邮箱、Token/Cookie 或原始 `payload`。
- 不把组织成员/团队/OIDC/API Token/登录审计并入本任务（留 `v1.2-B`）；不修改历史门禁；未经用户授权不 `git push`、合并 `main`、打 tag 或发布。

## 可直接复制的下一会话启动提示词

```text
请认领并执行 DocFabric 本地 Issue P8-T037（P8-E11 / v1.2-A 审计日志查询与流式导出、Outbox DLQ 与 Webhook 重放后端及清理修复）。

开始前按 docs/README.md 分层加载：
- AGENTS.md
- docs/issues/registry.json（确认 P8-T037 为 Planned/可认领且 P8-T035、P8-T036 已 Done）
- docs/issues/phase-8/P8-T037.md
- docs/issues/handoffs/P8-T037-next-session.md
- docs/adr/ADR-080-observability-audit-dlq-and-backup-ops.md
- docs/design/observability-and-production-ops-spec.md（§2.5、§3）
- docs/issues/evidence/P8-T035.md

目标与边界：
- 分支 codex/v1.2a-observability-ops（基于 main@dadd0100 / v1.0.12-beta.5）；保留工作区已有修改，不 reset。
- 基于已冻结 OpenAPI 0.107.0 与迁移 0019，替换 backend/internal/core/observability_ops_stubs.go 中 12 个 501 存根，实现：
  1) 组织/项目审计日志查询（无状态签名 Keyset 游标、严格鉴权 403/404、归档只读、合并两账本/项目 core_change_audit JOIN outbox 安全元数据）与同步流式 CSV/JSON 导出（10,000 硬上限 422 AUDIT_EXPORT_LIMIT_EXCEEDED、CSV 公式注入转义、每次导出写 audit-log-export 审计、零正文/密钥/URL/收件人）；
  2) 组织 Outbox DLQ 查询/单条重放/批量重放（≤50，逐条独立短事务部分成功）/显式核销（reason 1..500），权威 classifyOutboxReplayability 白名单与 409 OUTBOX_REPLAY_UNSUPPORTED_EVENT / OUTBOX_EVENT_NOT_DEAD / ARCHIVED，强 Idempotency-Key 写 ops_replay_requests 与审计；
  3) 组织/项目 Webhook 失败投递单条/批量重放（≤50，原地重置 dead 非测试、replay_count/last_replayed_at/last_replayed_by_user_id、兼容 UNIQUE(subscription_id,event_id)、409 SUBSCRIPTION_DISABLED / WEBHOOK_DELIVERY_NOT_REPLAYABLE / ARCHIVED、项目级掩码组织订阅）；
  4) worker/history_cleanup.go 的 outbox:processed 清理增加 NOT EXISTS core_change_audit 外键防撞；worker/outbox.go 两个 claim 增加 AND discarded_at IS NULL。
- 接线 http_routes.go 查询参数白名单与路由，补齐响应头 Cache-Control: no-store、X-Content-Type-Options: nosniff、导出 Content-Disposition；WebhookDelivery 列表回填 replayCount/lastReplayedAt。
- 不实现 UI/备份脚本（metrics 已由 P8-T036 完成，不要修改 metrics 接线/`DOCFABRIC_METRICS_*`/deploy/observability）；不修改 OpenAPI/events/历史迁移 0001..0019；不改 ADR-071 8 类业务通知枚举；不 push/合并 main/打 tag/发布。
- 运行 Go/pnpm 命令前设置 PATH="$HOME/.go/go1.25.5/bin:$PATH" GOTOOLCHAIN=local。
- 完成后运行 P8-T037.md 列出的 go test ./internal/core ./internal/worker、pnpm core:integration（330/330 零豁免）、pnpm worker:smoke、pnpm lint && pnpm test；按 AGENTS.md 记录 Execution Record、证据 docs/issues/evidence/P8-T037.md 与自审状态，并生成 P8-T038 / 后续交接提示词。
```

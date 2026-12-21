# P8-T038 下一会话交接提示词（`v1.2-A` / `P8-E11` 管理台审计日志、后台队列与 Webhook 投递重放 UI）

## 进度摘要

- `P8-E11`（`v1.2-A` 可观测性与企业生产运维）已冻结 [ADR-080](../../adr/ADR-080-observability-audit-dlq-and-backup-ops.md) · [Spec](../../design/observability-and-production-ops-spec.md) · [Plan](../../plans/observability-and-production-ops-plan.md)。
- 依赖 **`P8-T035` 已 Done / `self_review_passed`（自审）**：OpenAPI `0.107.0`（330 操作）、Go/TS codegen、迁移 `0019_observability_audit_dlq.sql`（19 迁移 / 136 表 / 45 `z_core_change`）已冻结；证据见 [P8-T035.md](../evidence/P8-T035.md)。
- `P8-T036`（三进程 Prometheus `/metrics` 与 Grafana 看板/告警模板）已 Done（[证据](../evidence/P8-T036.md)）。
- **`P8-T037` 已收口 Done / `self_review_passed`（自审）**：12 个运维操作后端（审计查询与 CSV/JSON 流式导出、Outbox DLQ 分类重放/核销、Webhook 失败投递原地重放）与 `history_cleanup`/Outbox Claim 清理修复已落地，`pnpm core:integration` 330/330 零豁免、`pnpm worker:smoke`/`lint`/`test` 全绿（[证据](../evidence/P8-T037.md)）。
- `P8-T038` 当前为 **`Planned`**（依赖 `P8-T037` 已满足），Owner 未分配，等待用户明确调度后认领开工；`P8-T039` 仍为 `Planned` 可并行，`P8-T040` 为批次收口。

## 代码与契约锚点

- 分支：`codex/v1.2a-observability-ops`（基于 `main@dadd0100` / `v1.0.12-beta.5`）；保留工作区已有修改，不 reset。
- 后端已冻结/已交付契约与实现（本任务只消费，不修改）：
  - 审计查询/导出：`GET /organizations/{organizationId}/audit-logs`、`GET /organizations/{organizationId}/audit-logs/export`、`GET /projects/{projectId}/audit-logs`、`GET /projects/{projectId}/audit-logs/export`；参数 `scope=all|organization|project`、`projectId`、`actorId`、`operation`、`targetKind`、`targetId`、`mutationId`、`from`、`to`、`cursor`、`limit`（列表）/必填 `format=csv|json`（导出）；`AuditLogEntry`/`AuditLogList`，签名 Keyset `INVALID_CURSOR`，导出 `422 AUDIT_EXPORT_LIMIT_EXCEEDED`，响应头 `Cache-Control: no-store` + `X-Content-Type-Options: nosniff` + 导出 `Content-Disposition`；实现见 `backend/internal/core/audit_logs.go`。
  - Outbox DLQ：`GET /organizations/{organizationId}/outbox-dlq`（`state=dead|discarded|all`、`projectId`、`eventType`、`targetKind`、`replayable`、`from`、`to`、`cursor`、`limit`）、`POST /organizations/{organizationId}/outbox-dlq/{eventId}/replay`、`POST /organizations/{organizationId}/outbox-dlq/bulk-replay`（`{eventIds}` 1..50 去重）、`POST /organizations/{organizationId}/outbox-dlq/{eventId}/discard`（`{reason}` 1..500）；所有 POST 强 `Idempotency-Key`；错误码 `409 OUTBOX_REPLAY_UNSUPPORTED_EVENT`（带 `nonReplayableReason`）、`409 OUTBOX_EVENT_NOT_DEAD`、`409 ARCHIVED`、`409 IDEMPOTENCY_KEY_REUSED`/`IDEMPOTENCY_IN_PROGRESS`；批量 `200` + `OpsBulkResult{action,total,succeeded,failed,items[]}`；实现见 `backend/internal/core/outbox_dlq.go`。
  - Webhook 重放：`POST /organizations/{organizationId}/webhook-deliveries/{deliveryId}/replay`、`POST /organizations/{organizationId}/webhook-deliveries/bulk-replay`、`POST /projects/{projectId}/webhook-deliveries/{deliveryId}/replay`、`POST /projects/{projectId}/webhook-deliveries/bulk-replay`（`{deliveryIds}` 1..50 去重）；强 `Idempotency-Key`；错误码 `409 SUBSCRIPTION_DISABLED`、`409 WEBHOOK_DELIVERY_NOT_REPLAYABLE`、`409 ARCHIVED`、批量逐条 `404` 掩码；`WebhookDelivery` 列表已回填可选 `replayCount`/`lastReplayedAt`；实现见 `backend/internal/core/webhook_deliveries.go`。
  - OpenAPI/codegen 0.107.0：`api/openapi.yaml`、`packages/core-client/src/schema.gen.ts` 已含全部 Schema/路径；http 路由/查询白名单见 `backend/internal/core/http_routes.go`；错误目录见 `domain_errors.go`。
- 管理台既有锚点：`apps/admin-web/src/constants/navigation.ts`（`ORG_NAV_ITEMS` / `PROJECT_NAV_ITEMS` 与权限裁剪）、`apps/admin-web/src/AppRoot.tsx`（懒加载路由）、`apps/admin-web/src/components/notifications/`（既有组织/项目通知与投递记录表）、`apps/admin-web/src/services/webhookService.ts`（投递列表/测试服务）、`apps/admin-web/src/components/patterns/` 与 `components/common/listStates.ts`（加载/空/错/403 状态与设计系统语义 Token）。
- 设计规格锚点：[Spec §5](../../design/observability-and-production-ops-spec.md)（页面×状态验收矩阵、批量部分成功回执与保留失败项勾选、1440×900 / 390×844、axe AA critical/serious 为 0）、[P8-T038.md](../phase-8/P8-T038.md) 的 Deliverables/Acceptance/Validation 与 [ADR-080](../../adr/ADR-080-observability-audit-dlq-and-backup-ops.md) D5。

## 非目标边界

- 不修改后端 API / OpenAPI / codegen / `api/events/*` / 迁移 `0001..0019` / `backend/internal/core/*`（如需后端缺陷修复，先记录具体文件与冲突点上报，不在本 UI 任务内发明接口）。
- 不实现或改动 `/metrics` 接线/`DOCFABRIC_METRICS_*`/`deploy/observability/`（归 P8-T036）；不实现备份恢复脚本（归 P8-T039）；不改动 `ProjectQuickSearch.tsx`/`CommandPalette.tsx` 既有快捷键契约。
- 不向用户暴露原始 SQL/S3 桶/密钥/正文/完整 Webhook URL/收件人/Tokens；不可重放 Outbox 项禁用重放并展示关闭枚举原因与业务入口引导；严格遵循冻结设计系统 Token 与批准原型纠正。
- 未经用户授权不 `git push`、合并 `main`、打 tag 或发布。

## 可直接复制的下一会话启动提示词

```text
请认领并执行 DocFabric 本地 Issue P8-T038（P8-E11 / v1.2-A 管理台「审计日志」「后台队列（Outbox DLQ）」与 Webhook 投递重放 UI）。

开始前按 docs/README.md 分层加载：
- AGENTS.md
- docs/issues/registry.json（确认 P8-T038 为 Planned/可认领且 P8-T037 已 Done）
- docs/issues/phase-8/P8-T038.md
- docs/issues/handoffs/P8-T038-next-session.md
- docs/adr/ADR-080-observability-audit-dlq-and-backup-ops.md（D5）
- docs/design/observability-and-production-ops-spec.md（§5，及 §3 后端契约锚点）
- docs/issues/evidence/P8-T037.md

目标与边界：
- 分支 codex/v1.2a-observability-ops（基于 main@dadd0100 / v1.0.12-beta.5）；保留工作区已有修改，不 reset。
- 按 P8-T038.md Scope 落地管理台 UI：导航（ORG_NAV_ITEMS settings 新增「审计日志」「后台队列」，PROJECT_NAV_ITEMS management 新增「审计日志」，按权限精准呈现并懒加载路由）；新增 auditLogService/outboxDlqService 与扩展 webhookService（走生成契约与 AbortSignal）；新增 AuditLogsView（范围切换、多维筛选、无状态分页、安全元数据详情抽屉、CSV/JSON 导出及 422 AUDIT_EXPORT_LIMIT_EXCEEDED 缩小窗口提示、归档只读可导出）；新增 OutboxDlqView（dead/discarded/all 页签、筛选、脱敏错误详情、可重放项单条/≤50 批量重放逐条回执与失败项保留勾选、不可重放项禁用并展示原因与引导、显式核销必填原因 ≤500）；增强既有组织/项目通知投递记录表（仅 dead 且非测试开放单条/≤50 批量重放，展示 replayCount/lastReplayedAt，处理归档/禁用订阅/部分成功明细与失败项保留勾选）。
- 完整覆盖加载/空/错/403/归档只读/批量部分成功/422 超限单测与无障碍/响应式验收（1440×900 与 390×844，设计系统语义 Token，axe AA critical/serious=0）；运行 pnpm --dir apps/admin-web test、pnpm --dir apps/admin-web build、pnpm lint。
- 不修改 OpenAPI/events/迁移 0001..0019 或后端 core 实现（发现后端缺陷先记录并上报）；不改 metrics/DOCFABRIC_METRICS_*/deploy/observability、不实现备份脚本（P8-T039）；不暴露正文/密钥/URL/收件人/Token；不 push/合并 main/打 tag/发布。
- 完成后按 AGENTS.md 记录 Execution Record、证据 docs/issues/evidence/P8-T038.md 与自审状态，并生成下一交接提示词。
```

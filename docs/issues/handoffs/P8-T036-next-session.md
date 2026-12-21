# P8-T036 下一会话交接提示词（`v1.2-A` / `P8-E11` 三进程 Prometheus `/metrics` 与 Grafana 看板/告警模板）

## 进度摘要

- `P8-E11`（`v1.2-A` 可观测性与企业生产运维）已立项冻结：[ADR-080](../../adr/ADR-080-observability-audit-dlq-and-backup-ops.md) · [Spec](../../design/observability-and-production-ops-spec.md) · [Plan](../../plans/observability-and-production-ops-plan.md)。
- 依赖 **`P8-T035` 已 Done / `self_review_passed`（自审）**：OpenAPI `0.107.0`（330 操作 / 1047 contract cases / 2437 protocol cases / 55 sequences）、Go/TS codegen、501 存根与迁移 `0019_observability_audit_dlq.sql`（19 迁移 / 136 表 / 45 `z_core_change`）已冻结；证据见 [P8-T035.md](../evidence/P8-T035.md)。
- `P8-T036` 当前为 **`Planned`**（依赖 `P8-T035` 已满足），Owner 未分配，等待用户明确调度后认领开工；`P8-T037` / `P8-T039` 可并行，均保持 `Planned`。

## 代码与契约锚点

- 分支：`codex/v1.2a-observability-ops`（基于 `main@dadd0100` / `v1.0.12-beta.5`）；保留工作区已有修改，不 reset。
- 契约/迁移基线：`api/openapi.yaml` `0.107.0`（330 操作）；`backend/migrations/manifest.json` 止于 `0019_observability_audit_dlq.sql`（19 迁移 / 136 public 表 / 45 `z_core_change`）。
- 关键既有实现：
  - `backend/internal/server/server.go`、`config.go`（`NewRouter` 主 `8080` mux，只允许将 `/metrics` 挂到独立 listener，绝不挂入主 mux）；
  - `backend/internal/worker/worker.go`、`config.go`、`roles.go`、`outbox.go`、`webhook_deliveries.go`、`publication_builds.go`、`history_cleanup.go`（Worker 角色 `projection`/`heavy`/`all`）；
  - `backend/internal/search/` 与 `backend/internal/storage/`（DB 快照采集需要遵循连接池/PgBouncer `transaction` 兼容约束）；
  - `apps/site-renderer/src/middleware.ts` / 独立入口（运行时零第三方 `node_modules`，禁止引入 `prom-client`）；
  - `deploy/compose.prod.yaml`、`deploy/compose.scale.yaml`、`deploy/.env.example` 与 `deploy/README.md` 运维文档锚点。
- 规格锚点：[Spec §4](../../design/observability-and-production-ops-spec.md)（`DOCFABRIC_METRICS_ADDR` 默认为空关闭、`DOCFABRIC_METRICS_TOKEN` 可选 Bearer、15s TTL 低基数 DB 快照、指标矩阵与 `deploy/observability/` 交付物）。
- 迁移 `0019` 已提供 DLQ/Webhook 重放辅助列与索引；`P8-T036` 的 DLQ 指标过滤必须使用 `processed_at IS NULL AND discarded_at IS NULL AND attempts >= max_attempts`（注意 `outbox_events` 无 `max_attempts` 列，按 Worker 配置口径），且不更改 OpenAPI 与迁移（归 `P8-T035`）。

## 非目标边界

- 不修改 `api/openapi.yaml`、`api/fixtures/*`、`api/PROTOCOL.md`、历史迁移 `0001..0019` 或 `z_core_change` 触发器。
- 不在 `8080` / `4321` 公网/管理面端口暴露 `/metrics`；不在 `site-renderer` 引入任何 npm runtime 依赖；不引入 Kafka/Redis/常驻 Prometheus/Grafana 必需服务。
- 指标 Label 禁止包含 `organization_id`、`project_id`、`site_id`、`document_id`、`user_id`、`subscription_id` 或原始 URL/查询参数等高基数业务值。
- 不实现审计查询/导出、DLQ/Webhook 重放 handler 或备份恢复脚本（分别归 `P8-T037` / `P8-T039`）。
- 不修改历史门禁 `P0-EXIT`～`P8-EXIT`；未经用户授权不 `git push`、合并 `main`、打 tag 或发布。

## 可直接复制的下一会话启动提示词

```text
请认领并执行 DocFabric 本地 Issue P8-T036（P8-E11 / v1.2-A 三进程 Prometheus /metrics 隔离端点与 Grafana 看板/告警模板）。

开始前按 docs/README.md 分层加载：
- AGENTS.md
- docs/issues/registry.json（确认 P8-T036 为 Planned/可认领且 P8-T035 已 Done）
- docs/issues/phase-8/P8-T036.md
- docs/issues/handoffs/P8-T036-next-session.md
- docs/adr/ADR-080-observability-audit-dlq-and-backup-ops.md
- docs/design/observability-and-production-ops-spec.md（§4，及 §1 不可破坏边界）

目标与边界：
- 分支 codex/v1.2a-observability-ops（基于 main@dadd0100 / v1.0.12-beta.5）；保留工作区已有修改，不 reset。
- 为 docfabric-server（8080）、docfabric-worker（projection/heavy/all 角色，无 8080）与 site-renderer（4321，零第三方 runtime 依赖）实现默认关闭的独立 /metrics 监听（DOCFABRIC_METRICS_ADDR 默认为空；可选 DOCFABRIC_METRICS_TOKEN Bearer 恒定时间鉴权、Cache-Control: no-store）；绝不挂入 8080/4321 公网或管理面路由。
- Go 侧引入 github.com/prometheus/client_golang，交付 server/worker 的 HTTP、pgxpool、PostgreSQL 锁等待/超时（55P03/40P01）、Outbox 堆积/最老滞后/DLQ（processed_at IS NULL AND discarded_at IS NULL AND attempts >= max_attempts）、Worker 租约失活 fenced/重试、Webhook 投递、Publication 构建、AI 429/Token 指标；DB 快照采集器带 15s TTL 缓存且兼容 PgBouncer transaction；
- site-renderer 用纯 TypeScript Prometheus Exposition 0.0.4 格式化器 + node:http 独立 listener，零新增 npm runtime 依赖；
- 交付 deploy/observability/{prometheus.example.yml,alerts.yml,grafana/docfabric-overview.json,grafana/docfabric-worker-ops.json,README.md} 与 compose 文件中的可选内网 expose/变量说明（默认关闭）。
- 严守 Spec §4.2 指标名称与零高基数 Label 约束；不修改 OpenAPI/迁移（归 P8-T035），不实现审计/DLQ 重放/备份脚本，不 push/合并 main/打 tag/发布。
- 运行 Go/pnpm 命令前设置 PATH="$HOME/.go/go1.25.5/bin:$PATH" GOTOOLCHAIN=local。
- 完成后运行 P8-T036.md 列出的 Go/渲染器/契约校验与 pnpm lint/test/build，按 AGENTS.md 记录 Execution Record、证据文件 docs/issues/evidence/P8-T036.md 与自审状态，并生成下一交接提示词。
```

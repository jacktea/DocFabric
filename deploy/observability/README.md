# DocFabric 可观测性交付包（`deploy/observability/`）

本目录是 `P8-T036`（`v1.2-A` / `P8-E11`）交付的 Prometheus / Grafana 开箱即用模板。它不引入 Prometheus、Grafana 或任何常驻监控依赖；三应用单元默认完全关闭指标监听，只有显式配置后才在内网监听独立端口。

## 隔离与安全边界

- 三个进程各自通过进程环境变量启用：
  - `DOCFABRIC_METRICS_ADDR`：默认为空（关闭）。开启时绑定独立内部地址，推荐 `0.0.0.0:9090`（server）、`0.0.0.0:9091`（worker，含 `projection` / `heavy` / `all` 角色）与 `0.0.0.0:9464`（site-renderer）。
  - `DOCFABRIC_METRICS_TOKEN`：可选 Bearer Token；配置后缺失或错误 Token 返回 `401`，比较使用恒定时间算法。
  - `DOCFABRIC_METRICS_DB_CACHE_TTL`：server / worker 的 DB 快照内存缓存 TTL，默认 `15s`，允许 `5s`～`5m`。
- `/metrics` **绝不**挂入 `8080` 公网/管理面（Core）或 `4321`（site-renderer）路由。独立端口只响应 `GET/HEAD /metrics`，其他路径 `404`、其他方法 `405`，所有响应带 `Cache-Control: no-store`。
- Compose 只使用内网 `expose`，绝不添加公网 `ports:` 映射。`DOCFABRIC_METRICS_ADDR` 默认留空；设置后指标端口仅在 Compose 网络可达，由同一网络内的 Prometheus 抓取。
- 严禁把 `organization_id`、`project_id`、`site_id`、`document_id`、`user_id`、`subscription_id` 或原始 URL/查询参数作为 Label；本交付的所有 Label 均为封闭低基数枚举（路由模板、SQLSTATE、事件类型、状态、通道、分区等）。

## 指标矩阵（与 Spec §4.2 对齐）

### `docfabric-server`

- `docfabric_server_http_requests_total{method,route,status_class}`
- `docfabric_server_http_request_duration_seconds{method,route}`
- `docfabric_server_http_requests_in_flight`
- `docfabric_server_db_pool_total_conns` / `_acquired_conns` / `_idle_conns` / `_max_conns` / `_acquire_duration_seconds`
- `docfabric_server_db_errors_total{sqlstate}`（仅 `55P03`、`40P01`、`57014`、`08xxx`、`other`）
- `docfabric_server_ai_requests_total{feature,status}` / `docfabric_server_ai_tokens_total{feature,direction}`
  - `status="rate_limited"` 对应运行态 HTTP 429 限流；`direction` 为 `prompt|completion`。
- 官方 `go_*` / `process_*` collector。

### `docfabric-worker`

- `docfabric_worker_outbox_events_pending{partition}` / `docfabric_worker_outbox_oldest_pending_age_seconds{partition}` / `docfabric_worker_outbox_dlq_events{partition}`（`partition=projection|heavy`，15s TTL DB 快照）
  - DLQ 精确过滤：`processed_at IS NULL AND discarded_at IS NULL AND attempts >= max_attempts`（`outbox_events` 无 `max_attempts` 列，按 Worker 配置的 `DOCFABRIC_WORKER_MAX_ATTEMPTS` 口径）。
- `docfabric_worker_outbox_events_processed_total{event_type,outcome}` / `docfabric_worker_outbox_event_duration_seconds{event_type}`
- `docfabric_worker_lease_fenced_total{loop}`（`loop=outbox|webhook|ai_job|transfer_job`）
- `docfabric_worker_webhook_deliveries_pending` / `_dead` / `docfabric_worker_webhook_deliveries_total{channel,outcome}` / `docfabric_worker_webhook_delivery_duration_seconds{channel}`
- `docfabric_worker_publication_builds_total{outcome}` / `docfabric_worker_publication_build_duration_seconds`
- `docfabric_worker_db_lock_waiters`（键于 `pg_stat_activity` 的单条短查询，兼容 PgBouncer `transaction`；失败时降级并记 `docfabric_worker_db_collector_errors_total{collector}`）
- `docfabric_worker_ai_jobs_total{status}` / `docfabric_worker_transfer_jobs_total{direction,status}` / `docfabric_worker_ai_usage_tokens_24h{direction}`
- `docfabric_worker_db_collector_errors_total{collector}`
- 官方 `go_*` / `process_*` collector。

DB 快照型指标全部由单条短读查询在独立 cached snapshot collector 中采集，连续抓取在 TTL 窗口内只查询数据库一次；查询不依赖会话级状态，兼容 `DOCFABRIC_DB_POOL_MODE=transaction` / PgBouncer transaction pooling。

### `site-renderer`（纯 TypeScript，零新增 npm runtime 依赖）

- `docfabric_renderer_http_requests_total{mode,method,status_class}`（`mode=public|restricted|control|other`）
- `docfabric_renderer_http_request_duration_seconds{mode}`
- `docfabric_renderer_materializer_cache_total{result}` / `docfabric_renderer_materializer_duration_seconds`
- `docfabric_renderer_resolver_cache_total{result}`
- `docfabric_renderer_core_proxy_errors_total{target}`（`resolve|publication|payload|resource|search|analytics|ai_ask|auth`）
- `docfabric_renderer_process_resident_memory_bytes` / `docfabric_renderer_process_uptime_seconds`
- Exposition 格式为 Prometheus `0.0.4` 文本，独立 `node:http` 监听，不由 `4321` 公共路由提供。

## Docker Compose 接入

`deploy/compose.prod.yaml` 与 `deploy/compose.scale.yaml` 已预留可选环境变量与内网 `expose`（默认关闭，无公网 `ports`）。在 `deploy/.env` 中按需启用（不要提交真实 Token）：

```dotenv
DOCFABRIC_SERVER_METRICS_ADDR=0.0.0.0:9090
DOCFABRIC_WORKER_METRICS_ADDR=0.0.0.0:9091
DOCFABRIC_RENDERER_METRICS_ADDR=0.0.0.0:9464
# 可选：启用 Bearer Token 时，Prometheus 也需挂载同一 Token 文件
DOCFABRIC_METRICS_TOKEN=
DOCFABRIC_METRICS_DB_CACHE_TTL=15s
```

留空（默认）时三进程均不启动指标端口。Compose 只声明 `expose`：
`server:9090`、`worker:9091`、`renderer:9464`（scale 模式下 `worker-projection`/`worker-heavy` 同用容器内 `:9091`）。

将 Prometheus 接入同一 network，并加载本目录模板：

```bash
prometheus --config.file=/etc/prometheus/prometheus.yml
# 将 prometheus.example.yml 复制为 prometheus.yml，按实际 DNS/发布名调整 targets
# 将 alerts.yml 放到 rule_files 指向的位置
# Prometheus UI 导入 grafana/docfabric-overview.json 与 grafana/docfabric-worker-ops.json
```

若启用 Token，请使用只读 Secret 挂载文件并取消 `authorization.credentials_file` 注释。

## 告警模板调参

`alerts.yml` 提供以下起步规则：

- Outbox 堆积 / 最老滞后 / DLQ 非零 / 新增死信；
- Webhook 死信；
- Worker 租约失联（fenced）；
- PostgreSQL 锁等待飙升与 DB collector 降级；
- Publication 构建失败与耗时长尾；
- 服务端 AI 429 比例与 HTTP 5xx；
- SQLSTATE `55P03`/`40P01`；
- Renderer 物化失败与 Core 代理错误。

生产接入时按业务流量与 SLO 调整阈值和 `for` 时长；告警表达式使用低基数枚举与模板聚合，不依赖高基数标签。

## 本地验证

```bash
# Go 单测（cwd=backend，前置 Go 1.27.5 与 GOTOOLCHAIN=local）
go test -count=1 ./internal/observability ./internal/server ./internal/worker

# site-renderer 零依赖指标模块单测与构建
pnpm --dir apps/site-renderer test
pnpm --dir apps/site-renderer build

# YAML / JSON / PromQL 语法校验（若本机有 promtool）
promtool check rules deploy/observability/alerts.yml
```

# 可观测性与企业生产运维规格（`v1.2-A` / `P8-E11`）

- Status: **Approved Spec / Implemented（2026-12-20 立项冻结；[`P8-T035`](../issues/phase-8/P8-T035.md) 契约与迁移底座、[`P8-T036`](../issues/phase-8/P8-T036.md) 三进程 `/metrics`、[`P8-T037`](../issues/phase-8/P8-T037.md) 审计查询/导出·DLQ/Webhook 重放后端与清理修复、[`P8-T038`](../issues/phase-8/P8-T038.md) 管理台审计/DLQ/Webhook 重放 UI、[`P8-T039`](../issues/phase-8/P8-T039.md) 三件套一致性备份校验恢复、[`P8-T040`](../issues/phase-8/P8-T040.md) 全闭环隔离栈验收与真实灾备演练全部 Done / `self_review_passed`（自审），Spec §7 验收矩阵已实测通过）**
- Date: 2026-12-20
- ADR: [ADR-080](../adr/ADR-080-observability-audit-dlq-and-backup-ops.md)
- Plan: [observability-and-production-ops-plan.md](../plans/observability-and-production-ops-plan.md)
- Target Contracts: OpenAPI **`0.107.0`**（基线 `0.106.0` / **318 操作** → **330 操作**，向后兼容增量）、前向迁移 **`0019_observability_audit_dlq.sql`**（基线 `0018` / **135 public 表 / 45 `z_core_change`** → **136 public 表 / 45 `z_core_change`**）、Core Events（基线 **44 source kinds / 118 mutation operations** → **44 source kinds / 121 mutation operations**，增补项目级运维审计事件 `audit-log-export`、`webhook-delivery-replay`、`webhook-delivery-bulk-replay`）

---

## 1. 产品目标与不可破坏边界

面向自托管企业生产运维团队，补齐四大运维闭环：**Prometheus `/metrics` 与 Grafana 看板/告警模板**、**管理端审计日志查询与 CSV/JSON 合规导出**、**通用 Outbox DLQ 与 Webhook 失败投递可视化及重放**、**PostgreSQL + RustFS + Meilisearch 三件套一致性备份、校验与恢复演练**。

不可破坏边界：

1. **零新增重基础设施**：不引入 Kafka、Redis 或独立监控/备份守护集群；维持 [ADR-054](../adr/ADR-054-console-embedding-and-deployment-packaging.md) 三应用单元部署形态。
2. **`/metrics` 默认隔离**：不挂载至 `8080`/`4321` 公网/管理面入口；`DOCFABRIC_METRICS_ADDR` 默认为空（关闭），开启时仅在容器内网 `expose` 并支持可选 `DOCFABRIC_METRICS_TOKEN` Bearer 鉴权。
3. **零正文与秘密泄露**：审计查询/导出、Outbox DLQ 列表/详情、Webhook 重放响应与 `/metrics` Label 均禁止泄露文档正文、批注正文、密钥、Webhook URL、收件人邮箱、Token/Cookie 或高基数业务 ID。
4. **不破坏 [ADR-071](../adr/ADR-071-outbound-webhooks-and-notifications.md) 既有 8 类业务通知枚举**。
5. **编校批准与线上发布分离不可绕过**：任何重放、核销或恢复流程不得绕过人工审阅或自动激活线上站点。
6. **历史基线冻结**：历史迁移 `0001..0018` 逐字节不改；不重开历史 `P0-EXIT`～`P8-EXIT` 门禁判定。
7. **用户态 CLI 边界**：`docfabric` 客户端 CLI 保持零 DB/S3 直连凭证边界，运维直连能力收口于 `docfabric-worker` 子命令与 `deploy/scripts/docfabric-backup.sh`。

---

## 2. 数据库增量设计（planned `0019_observability_audit_dlq.sql`）

> 历史迁移 `0001..0018` 逐字节冻结不改；`0019` 仅做前向增量变更，且不改动 `core_change_immutable` 保护的任何列。

### 2.1 `outbox_events` DLQ 辅助列与索引

```sql
ALTER TABLE public.outbox_events
  ADD COLUMN replay_count integer NOT NULL DEFAULT 0,
  ADD COLUMN last_replayed_at timestamp with time zone,
  ADD COLUMN last_replayed_by_user_id public.core_id REFERENCES public.users(id) ON DELETE SET NULL,
  ADD COLUMN discarded_at timestamp with time zone,
  ADD COLUMN discarded_by_user_id public.core_id REFERENCES public.users(id) ON DELETE SET NULL,
  ADD COLUMN discard_reason text;

ALTER TABLE public.outbox_events
  ADD CONSTRAINT outbox_events_replay_count_check CHECK (replay_count >= 0),
  ADD CONSTRAINT outbox_events_replay_state_check
    CHECK ((last_replayed_at IS NULL) = (replay_count = 0)),
  ADD CONSTRAINT outbox_events_discard_reason_check
    CHECK (discard_reason IS NULL OR (char_length(btrim(discard_reason)) >= 1 AND char_length(discard_reason) <= 500)),
  ADD CONSTRAINT outbox_events_discard_state_check
    CHECK ((discarded_at IS NULL) = (discard_reason IS NULL)),
  ADD CONSTRAINT outbox_events_discard_unprocessed_check
    CHECK (discarded_at IS NULL OR processed_at IS NULL);

-- 活跃死信队列筛选与 Keyset 排序索引
CREATE INDEX outbox_events_dlq_idx
  ON public.outbox_events (occurred_at DESC, id DESC)
  WHERE processed_at IS NULL AND discarded_at IS NULL AND attempts > 0;

-- 按目标类型/ID 关联审计或 DLQ 检索的辅助索引
CREATE INDEX outbox_events_core_audit_target_idx
  ON public.outbox_events (project_id, (payload->'target'->>'kind'), (payload->'target'->>'id'), occurred_at DESC, id DESC)
  WHERE event_type = 'core.change.v1';
```

> **外键与 `ON DELETE SET NULL` 陷阱**：`last_replayed_by_user_id` 与 `discarded_by_user_id` 均为 `ON DELETE SET NULL`，**严禁**与 `last_replayed_at` / `discarded_at` 编写 `(col IS NULL) = (ts IS NULL)` 等价 CHECK，否则删除用户触发级联置空时会报 CHECK 违规；展示层遇 `NULL` 统一回退为 `'已移除成员'`。

### 2.2 `webhook_deliveries` 重放计数列与索引

```sql
ALTER TABLE public.webhook_deliveries
  ADD COLUMN replay_count integer NOT NULL DEFAULT 0,
  ADD COLUMN last_replayed_at timestamp with time zone,
  ADD COLUMN last_replayed_by_user_id public.core_id REFERENCES public.users(id) ON DELETE SET NULL;

ALTER TABLE public.webhook_deliveries
  ADD CONSTRAINT webhook_deliveries_replay_count_check CHECK (replay_count >= 0),
  ADD CONSTRAINT webhook_deliveries_replay_state_check
    CHECK ((last_replayed_at IS NULL) = (replay_count = 0));

CREATE INDEX webhook_deliveries_org_state_created_idx
  ON public.webhook_deliveries (organization_id, state, created_at DESC, id DESC);

CREATE INDEX webhook_deliveries_project_state_created_idx
  ON public.webhook_deliveries (project_id, state, created_at DESC, id DESC)
  WHERE project_id IS NOT NULL;
```

- 同理，`last_replayed_by_user_id` 不与 `last_replayed_at` 做等空 CHECK；`UNIQUE (subscription_id, event_id)` 保持不变。

### 2.3 双审计表查询索引与运维操作白名单

```sql
-- core_change_audit（项目级）查询索引
CREATE INDEX core_change_audit_project_time_desc_idx
  ON public.core_change_audit (project_id, occurred_at DESC, event_id DESC);
CREATE INDEX core_change_audit_project_actor_time_idx
  ON public.core_change_audit (project_id, actor_id, occurred_at DESC, event_id DESC);
CREATE INDEX core_change_audit_project_op_time_idx
  ON public.core_change_audit (project_id, operation, occurred_at DESC, event_id DESC);
CREATE INDEX core_change_audit_project_mutation_idx
  ON public.core_change_audit (project_id, mutation_id);

-- organization_change_audit（组织级）查询索引
CREATE INDEX organization_change_audit_org_time_desc_idx
  ON public.organization_change_audit (organization_id, occurred_at DESC, event_id DESC);
CREATE INDEX organization_change_audit_org_actor_time_idx
  ON public.organization_change_audit (organization_id, actor_id, occurred_at DESC, event_id DESC);
CREATE INDEX organization_change_audit_org_op_time_idx
  ON public.organization_change_audit (organization_id, operation, occurred_at DESC, event_id DESC);

-- 扩展组织级审计白名单（保留既有 9 项 + 新增 5 项运维操作）
ALTER TABLE public.organization_change_audit
  DROP CONSTRAINT organization_change_audit_operation_check;

ALTER TABLE public.organization_change_audit
  ADD CONSTRAINT organization_change_audit_operation_check CHECK (operation = ANY (ARRAY[
    'organization-profile-update'::text,
    'site-runtime-create'::text,
    'site-runtime-update'::text,
    'notification-subscription-create'::text,
    'notification-subscription-update'::text,
    'notification-subscription-delete'::text,
    'notification-subscription-rotate'::text,
    'notification-subscription-test'::text,
    'notification-smtp-settings-update'::text,
    'audit-log-export'::text,
    'outbox-dlq-replay'::text,
    'outbox-dlq-discard'::text,
    'webhook-delivery-replay'::text,
    'webhook-delivery-bulk-replay'::text
  ]));
```

### 2.4 运维重放/核销幂等表 `public.ops_replay_requests`

```sql
CREATE TABLE public.ops_replay_requests (
  principal_id public.core_id NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  scope_key text NOT NULL,
  operation text NOT NULL,
  request_key text NOT NULL,
  fingerprint text NOT NULL,
  response_status integer NOT NULL,
  response_body jsonb NOT NULL,
  completed_at timestamp with time zone NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT ops_replay_requests_pkey PRIMARY KEY (principal_id, scope_key, operation, request_key),
  CONSTRAINT ops_replay_requests_operation_check CHECK (operation = ANY (ARRAY[
    'outbox-dlq-replay'::text,
    'outbox-dlq-bulk-replay'::text,
    'outbox-dlq-discard'::text,
    'webhook-delivery-replay'::text,
    'webhook-delivery-bulk-replay'::text
  ])),
  CONSTRAINT ops_replay_requests_status_check CHECK (response_status >= 200 AND response_status <= 299),
  CONSTRAINT ops_replay_requests_body_check CHECK (jsonb_typeof(response_body) = 'object'::text)
);

CREATE INDEX ops_replay_requests_completed_idx
  ON public.ops_replay_requests (completed_at);
```

- 命名以 `_requests` 结尾且含 `completed_at` 列，自动被 `worker/history_cleanup.go` 的 catalog 发现机制纳入 30 天保留清理，无需额外任务。
- 表数量变化：`135 → 136`；`z_core_change` 触发器数量维持 **`45`** 不变。

### 2.5 Worker 兼容性修订（`P8-T037` 实施）

1. `backend/internal/worker/history_cleanup.go`：`outbox:processed` 清理 `WITH expired AS (...)` 增加 `AND NOT EXISTS (SELECT 1 FROM public.core_change_audit a WHERE a.event_id = outbox_events.id)`，消除满 30 天后撞 `core_change_audit_event_id_fkey` 的外键失败，永久保留审计所需的 `outbox_events` 安全元数据。
2. `backend/internal/worker/outbox.go`：`ClaimNextFiltered` 与 `ClaimBatchWithLeaseFiltered` 均增加 `AND discarded_at IS NULL`，确保已核销死信绝不会被 Worker 再次认领。

---

## 3. OpenAPI `0.107.0` 契约增量设计（planned，318 → 330 操作）

### 3.1 新增 12 个操作清单

| #   | Method & Path                                                                 | OperationId                               | 权限与并发                                         | 核心语义与关键错误码                                                                                                                                                                                                                                                                                                 |
| --- | ----------------------------------------------------------------------------- | ----------------------------------------- | -------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | `GET /organizations/{organizationId}/audit-logs`                              | `listOrganizationAuditLogs`               | 仅组织管理员（非管理员 `403`，跨组织 `404`）       | 合并查询组织级 + 全组织项目级审计（`scope=all\|organization\|project`、`projectId`、`actorId`、`operation`、`targetKind`、`targetId`、`mutationId`、`from`、`to`、`limit` 1..100、`cursor`）；无状态 Keyset 游标（篡改/变更 `400 INVALID_CURSOR`）                                                                   |
| 2   | `GET /organizations/{organizationId}/audit-logs/export`                       | `exportOrganizationAuditLogs`             | 仅组织管理员                                       | 同上筛选参数 + 必填 `format=csv\|json`；同步流式导出，硬上限 `10,000` 条（超限 `422 AUDIT_EXPORT_LIMIT_EXCEEDED`），CSV 公式注入转义，每次导出写入 `audit-log-export` 审计                                                                                                                                           |
| 3   | `GET /projects/{projectId}/audit-logs`                                        | `listProjectAuditLogs`                    | 项目管理员或组织管理员（其他 `403`，跨组织 `404`） | 仅查询本项目 `core_change_audit` JOIN `outbox_events` 安全元数据；归档项目可读；无状态 Keyset 游标                                                                                                                                                                                                                   |
| 4   | `GET /projects/{projectId}/audit-logs/export`                                 | `exportProjectAuditLogs`                  | 项目管理员或组织管理员                             | 同上筛选 + `format=csv\|json`；硬上限 `10,000` 条（`422 AUDIT_EXPORT_LIMIT_EXCEEDED`）；归档项目允许导出留存；写审计                                                                                                                                                                                                 |
| 5   | `GET /organizations/{organizationId}/outbox-dlq`                              | `listOrganizationOutboxDlq`               | 仅组织管理员                                       | 查询组织下各项目死信（`processed_at IS NULL AND attempts >= max_attempts`，默认 `state=dead` 排除已核销，可选 `state=dead\|discarded\|all`、`projectId`、`eventType`、`targetKind`、`replayable`、`from`、`to`、`cursor`）；返回脱敏 `lastError`、`replayable` 与 `nonReplayableReason`，绝不返回原始 `payload` 正文 |
| 6   | `POST /organizations/{organizationId}/outbox-dlq/{eventId}/replay`            | `replayOrganizationOutboxDlqEvent`        | 仅组织管理员；强 `Idempotency-Key`                 | 单条重放可安全重放事件（`attempts=0`, `available_at=clock_timestamp()`, `replay_count+1`）；禁重放事件 `409 OUTBOX_REPLAY_UNSUPPORTED_EVENT`；非死信或已处理/核销 `409 OUTBOX_EVENT_NOT_DEAD`；项目归档 `409 ARCHIVED`；幂等冲突 `409 IDEMPOTENCY_KEY_REUSED`；写 `outbox-dlq-replay` 审计                           |
| 7   | `POST /organizations/{organizationId}/outbox-dlq/bulk-replay`                 | `bulkReplayOrganizationOutboxDlq`         | 仅组织管理员；强 `Idempotency-Key`                 | 单次 `eventIds` 1..50；逐条独立短事务，返回 `200 OK` 与 `{ action: "replay", succeeded, failed, items[] }`（禁重放/归档/非死信逐条如实返回错误码，不整批回滚）；写审计                                                                                                                                               |
| 8   | `POST /organizations/{organizationId}/outbox-dlq/{eventId}/discard`           | `discardOrganizationOutboxDlqEvent`       | 仅组织管理员；强 `Idempotency-Key`                 | 请求体 `{ reason: string (1..500) }`；将死信标记 `discarded_at`/`discarded_by_user_id`/`discard_reason`（不删除 `outbox_events` 行、不触碰业务表）；非死信 `409 OUTBOX_EVENT_NOT_DEAD`；写 `outbox-dlq-discard` 审计                                                                                                 |
| 9   | `POST /organizations/{organizationId}/webhook-deliveries/{deliveryId}/replay` | `replayOrganizationWebhookDelivery`       | 仅组织管理员；强 `Idempotency-Key`                 | 原地重置 `state='dead' AND is_test=false` 投递为 `pending`；禁用订阅 `409 SUBSCRIPTION_DISABLED`；非 `dead` 或 `is_test=true` `409 WEBHOOK_DELIVERY_NOT_REPLAYABLE`；归档项目 `409 ARCHIVED`；写 `webhook-delivery-replay` 审计                                                                                      |
| 10  | `POST /organizations/{organizationId}/webhook-deliveries/bulk-replay`         | `bulkReplayOrganizationWebhookDeliveries` | 仅组织管理员；强 `Idempotency-Key`                 | 单次 `deliveryIds` 1..50；逐条独立短事务与部分成功明细 `{ action: "replay", succeeded, failed, items[] }`；写 `webhook-delivery-bulk-replay` 审计                                                                                                                                                                    |
| 11  | `POST /projects/{projectId}/webhook-deliveries/{deliveryId}/replay`           | `replayProjectWebhookDelivery`            | 项目管理员或组织管理员；强 `Idempotency-Key`       | 仅限本项目作用域订阅的 `dead` 非测试投递（组织级订阅返回 `404` 掩码）；其余语义与错误码同 #9                                                                                                                                                                                                                         |
| 12  | `POST /projects/{projectId}/webhook-deliveries/bulk-replay`                   | `bulkReplayProjectWebhookDeliveries`      | 项目管理员或组织管理员；强 `Idempotency-Key`       | 单次 `deliveryIds` 1..50；仅限本项目作用域订阅；逐条独立短事务与部分成功明细；写审计                                                                                                                                                                                                                                 |

### 3.2 既有 Schema 增量与核心枚举

- `WebhookDelivery` 向后兼容新增可选字段：`replayCount`（integer ≥ 0）、`lastReplayedAt`（date-time | null）。
- 新增共享 Schema：`AuditLogEntry`、`AuditLogList`、`AuditLogScope`、`OutboxDlqEvent`、`OutboxDlqList`、`OutboxDlqReplayResult`、`DiscardOutboxDlqRequest`、`OpsBulkItemResult`、`OpsBulkResult`（含 `succeeded`/`failed`/`items[]`）、`WebhookDeliveryReplayResult`。
- Outbox DLQ 可重放白名单判定（后端权威函数 `classifyOutboxReplayability`）：
  - **可重放（`replayable: true`）**：`event_type = 'outbox.probe'`、`notification.event.v1`（仅重跑 ack，不二次触发扇出）、或 `event_type = 'core.change.v1'` 且不属于 `publication_build` 创建事件（即幂等搜索/Chunk 投影与元数据失效提示事件）。
  - **禁止原地重放（`replayable: false`）**：
    - `event_type = 'ai.job.v1'`（`nonReplayableReason: "AI_JOB_TERMINAL"` — 请从 AI 任务入口重新发起）
    - `event_type = 'transfer.job.v1'`（`nonReplayableReason: "TRANSFER_JOB_TERMINAL"` — 请从导入导出入口重新发起）
    - `event_type = 'core.change.v1'` 且 `target.kind = 'publication_build'` 且 `operation = 'publication-build-create'` 且 `change = 'created'`（`nonReplayableReason: "PUBLICATION_BUILD_TERMINAL"` — 构建任务已置终态，请由站点管理员从发布页手动新建候选构建，严禁原地重放绕过人工核查）
    - 其余未知 `event_type` 默认 `replayable: false`（`UNKNOWN_EVENT_TYPE`），fail-closed。
- 审计信封契约同步：更新 `api/events/organization-profile-change.schema.json`（及必要 fixture / 枚举测试）覆盖 5 项组织级运维审计操作；项目级沿用 `core.change.v1`（预标 `processed_at` 避免触发 Worker/Webhook 扇出，仅存安全元数据无正文/URL/密钥）。

### 3.3 响应安全与缓存头

- 全部新增 `GET`/`POST` 响应统一携带 `Cache-Control: no-store`、`X-Content-Type-Options: nosniff`。
- 导出接口附加 `Content-Disposition: attachment; filename="docfabric-audit-<scope>-<YYYYMMDD>.<csv|json>"`。

---

## 4. Prometheus `/metrics` 指标矩阵、看板与告警模板

### 4.1 环境变量与隔离协议

| 环境变量                         | 适用进程                              | 默认值                       | 说明                                                                                 |
| -------------------------------- | ------------------------------------- | ---------------------------- | ------------------------------------------------------------------------------------ |
| `DOCFABRIC_METRICS_ADDR`         | `server` / `worker` / `site-renderer` | `""`（关闭）                 | 独立内部监听地址（如 `0.0.0.0:9090` / `:9091` / `:9464`），禁止与 `8080`/`4321` 复用 |
| `DOCFABRIC_METRICS_TOKEN`        | `server` / `worker` / `site-renderer` | `""`（无鉴权，依赖内网隔离） | 可选 Bearer Token，配置后使用恒定时间比对，缺失或不匹配返回 `401`                    |
| `DOCFABRIC_METRICS_DB_CACHE_TTL` | `server` / `worker`                   | `15s`                        | DB 快照采集器内存缓存 TTL（`5s`～`5m`），避免高频 scrape 放大 DB 负载                |

- 仅允许 `GET`/`HEAD` `/metrics`（其他路径 `404`，其他方法 `405`），恒带 `Cache-Control: no-store`。
- `deploy/compose.prod.yaml` 与 `deploy/compose.scale.yaml` 默认注释/可选配置仅 `expose`，**不**在 `ports:` 中映射至宿主机公网。

### 4.2 核心低基数指标清单（禁业务 ID / 原始 URL Label）

- **`docfabric-server`（命名空间 `docfabric_server_`）**：
  - `http_requests_total{method, route, status_class}`（Counter，使用路由模板而非真实路径）
  - `http_request_duration_seconds{method, route}`（Histogram）
  - `http_requests_in_flight`（Gauge）
  - `db_pool_total_conns` / `db_pool_acquired_conns` / `db_pool_idle_conns` / `db_pool_max_conns` / `db_pool_acquire_duration_seconds`（Gauge/Counter，读自 `pgxpool.Stat()`）
  - `db_errors_total{sqlstate}`（Counter，仅限 `55P03`、`40P01`、`57014`、`08xxx`、`other` 封闭枚举）
  - `ai_requests_total{feature, status}` / `ai_tokens_total{feature, direction}`（Counter，`direction=prompt|completion`，来自运行态成功/429 计数）
  - `process_*` / `go_*`（官方 collector）
- **`docfabric-worker`（命名空间 `docfabric_worker_`）**：
  - `outbox_events_pending{partition}`（Gauge，`partition=projection|heavy`，15s TTL 缓存）
  - `outbox_oldest_pending_age_seconds{partition}`（Gauge）
  - `outbox_dlq_events{partition}`（Gauge，仅计 `processed_at IS NULL AND discarded_at IS NULL AND attempts >= max_attempts`）
  - `outbox_events_processed_total{event_type, outcome}`（Counter，`outcome=succeeded|retried|dead_lettered|cancelled`）
  - `outbox_event_duration_seconds{event_type}`（Histogram）
  - `lease_fenced_total{loop}`（Counter，`loop=outbox|webhook|ai_job|transfer_job`）
  - `webhook_deliveries_pending` / `webhook_deliveries_dead`（Gauge，15s TTL 缓存）
  - `webhook_deliveries_total{channel, outcome}` / `webhook_delivery_duration_seconds{channel}`（Counter/Histogram）
  - `publication_builds_total{outcome}` / `publication_build_duration_seconds`（Counter/Histogram）
  - `db_lock_waiters`（Gauge，15s TTL 缓存，仅 `session` 模式或兼容 `pg_stat_activity` 查询；无权限/失败时优雅降级记 `db_collector_errors_total`）
  - `ai_jobs_total{status}` / `transfer_jobs_total{direction, status}` / `ai_usage_tokens_24h{direction}`（或直接运行态 Counter + 15s 缓存 `ai_usage_events` 近 5 分钟聚合，避免重复全表扫）
  - `process_*` / `go_*`（官方 collector）
- **`site-renderer`（命名空间 `docfabric_renderer_`，纯 TS 零第三方依赖）**：
  - `http_requests_total{mode, method, status_class}`（Counter，`mode=public|restricted|control|other`）
  - `http_request_duration_seconds{mode}`（Histogram，固定 bucket）
  - `materializer_cache_total{result}`（Counter，`result=hit|miss|error`）
  - `materializer_duration_seconds`（Histogram）
  - `resolver_cache_total{result}`（Counter，`result=hit|miss|stale|error`）
  - `core_proxy_errors_total{target}`（Counter，`target=resolve|publication|payload|resource|search|analytics|ai_ask|auth`）
  - `process_resident_memory_bytes` / `process_uptime_seconds`（Gauge，读自 `process.memoryUsage()` / `process.uptime()`）

### 4.3 `deploy/observability/` 交付物

- `prometheus.example.yml`：三进程内网 scrape 配置模板（含 Bearer Token 文件参考）。
- `alerts.yml`：Prometheus Alerting Rules 模板（Outbox 堆积/滞后超阈值、Outbox DLQ > 0、Webhook 死信增长、Worker 租约失活、PG 锁等待飙升、Publication 构建失败/耗时异常、AI `429` 比例过高、Renderer 缓存物化失败或 Core 代理 5xx）。
- `grafana/docfabric-overview.json`：系统总览看板（HTTP QPS/P95/5xx、连接池、Renderer 缓存与代理、关键告警态）。
- `grafana/docfabric-worker-ops.json`：Worker / Outbox DLQ / Webhook / 构建 / AI 专项看板。
- `README.md`：安全接入、内网隔离、可选 Docker Compose 挂载与告警调参指南。

---

## 5. 管理台交互与页面×状态验收矩阵

### 5.1 导航入口与组件落位

| 页面 / 增强      | 路由与入口                                                                   | 权限                   | 关键交互与防错要求                                                                                                                                                                                                         |
| ---------------- | ---------------------------------------------------------------------------- | ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 组织「审计日志」 | `#/org/audit-logs`（`ORG_NAV_ITEMS` `settings` 分组）                        | 仅组织管理员           | 范围切换（全部/组织级/指定项目）、操作者/操作类型/目标类型/目标 ID/时间范围/追踪 ID 筛选、无状态分页、侧滑详情抽屉（仅安全元数据，无正文/密钥）、导出 CSV/JSON（超 10,000 条明确展示 422 提示缩小窗口）                    |
| 项目「审计日志」 | `#/projects/{projectId}/audit-logs`（`PROJECT_NAV_ITEMS` `management` 分组） | 项目管理员或组织管理员 | 仅展示本项目操作；已归档项目保持只读可查、可导出                                                                                                                                                                           |
| 组织「后台队列」 | `#/org/outbox-dlq`（`ORG_NAV_ITEMS` `settings` 分组）                        | 仅组织管理员           | 状态切换（待处理死信/已核销/全部）、项目/事件类型/可重放性筛选、脱敏错误摘要弹窗、可重放项单条/批量勾选重放（≤50，逐条明细回执、失败项保留勾选）、不可重放项按钮禁用并明确展示原因与引导、显式核销弹窗（必填原因 ≤500 字） |
| 通知投递重放增强 | 既有 `#/org/notifications` 与 `#/projects/{id}/notifications` 投递记录表     | 跟随对应作用域管理权   | 仅 `state === 'dead' && !isTest` 行显示「重放」与可选复选框；顶部批量操作栏支持「批量重放（≤50）」并回显部分成功明细；归档项目与禁用订阅给出明确禁用/错误原因                                                              |

### 5.2 页面×状态与无障碍验收

- 每页完整覆盖：**加载态（skeleton）/ 空态 / 网络错误重试 / 403 越权拒绝态（不发起敏感请求、不渲染元数据）/ 归档项目只读态 / 批量部分成功明细与失败项保留勾选**。
- 严格遵循设计系统语义 Token、零内部技术术语泄露（审计/队列页面面向管理员，采用清晰中文运维术语如「后台事件」「待重试」「已核销」并附简洁说明，避免泄露 SQL/S3 桶密钥）。
- 1440×900 与 390×844 响应式零横向溢出；Playwright + `@axe-core/playwright`（`wcag2a/wcag2aa/wcag21a/wcag21aa`）critical/serious 为 `0`；完整键盘可达与焦点归还。

---

## 6. 三件套一致性备份、校验与恢复协议

### 6.1 `docfabric-worker` 内置运维子命令

在 `backend/cmd/worker/main.go` 路由新增 4 个子命令（需同时在 `backend/internal/storage` 增加分页 `ListObjectsV2` 方法，仅读写 env 配置、不启动常驻轮询循环）：

1. **`rebuild-search [--all | --project <id> | --site <id>] [--chunks] [--json]`**
   - 复用既有 `search.ReconcileProject`、`search.ReconcileSite`；`--all` 遍历所有未删除项目与拥有活跃发布的站点逐一重建；`--chunks` 可选重建管理/读者 AI Chunk 向量索引。
   - 严守双索引物理隔离（[ADR-005](../adr/ADR-005-search-projection.md)）。
2. **`object-backup --out <dir> [--concurrency N] [--json]`**
   - 流式列举 `DOCFABRIC_S3_BUCKET`（及 `DOCFABRIC_S3_PREFIX`）下全部对象，按内容安全路径落盘到 `<dir>/objects/`，同步计算 SHA-256 与字节数，生成 `<dir>/objects-manifest.json`（含 `key`、`sizeBytes`、`sha256`、`mediaType`，**不含任何密钥**）。
3. **`object-restore --in <dir> [--concurrency N] [--json]`**
   - 校验 `<dir>/objects-manifest.json` 中每个本地文件的字节数与 SHA-256 后，按 `ADR-074` 原则**先于数据库元数据/搜索恢复**幂等流式上传至目标 S3 桶。
4. **`backup-verify --dir <dir> [--json]`**
   - 在已恢复或只读直连目标 PG 的情况下（或仅离线校验文件 + 通过临时 DB 连接核验）：
     - 离线核验 `backup-manifest.json` 与 `objects-manifest.json` 全部文件 SHA-256 与 `postgres.dump` 校验和；
     - 在线核验 `schema_migrations` 版本与 manifest 一致，并比对 **5 张强引用对象表**（`asset_versions.object_key`、`drawing_revisions.{schema,svg,png}_object_key`、`publication_build_artifacts.object_key`、`mermaid_render_cache.object_key`、未过期导出 `document_transfer_jobs.artifact_storage_key`）在对象归档清单中的 **100% 存在性与 SHA-256 精确匹配**。

### 6.2 `deploy/scripts/docfabric-backup.sh` 宿主机编排脚本

纯 Bash（`set -euo pipefail`），零宿主机 Node/Go/awscli 依赖，支持两种模式（`compose` 对接 `deploy/compose.prod.yaml` / `direct` 对接外部托管 PG/S3/Meili）：

- **`backup --out <dir>`**：
  1. 校验目标目录权限与磁盘空间；
  2. 执行 `pg_dump -Fc --no-owner --no-acl` 生成 `postgres.dump`（并在备份期间记录 `schema_migrations` 最大版本与核心表行数摘要，不持有长时间业务写锁）；
  3. 调用 `docfabric-worker object-backup --out <dir>` 归档 RustFS 对象与 `objects-manifest.json`；
  4. 记录 Meilisearch `/version` 与索引名元数据（**不依赖 Meili 二进制快照作真源**）；
  5. 汇总生成 `backup-manifest.json`（含格式版本、创建时间、PG 版本、schema 版本、表行数摘要、各文件 SHA-256、总校验和；**严禁写入任何密码、API Key、Secret Key**）。
- **`verify --dir <dir> [--online-db]`**：
  - 校验 `backup-manifest.json` 总校验和与全部文件 SHA-256；可选 `--online-db` 通过 `docfabric-worker backup-verify` 校验 PG 5 张引用表覆盖率。
- **`restore --dir <dir> --confirm-destructive`**：
  - 未传入 `--confirm-destructive` 时立即 exit 2 拒绝；
  - 执行前提醒/校验应用停写；
  - `object-restore` 恢复 RustFS 对象（对象先于元数据）；
  - `pg_restore --clean --if-exists --no-owner --no-acl` 恢复 PG 数据库；
  - 执行 `docfabric-worker backup-verify --dir <dir>` 复核引用 100% 完备；
  - 执行 `docfabric-worker rebuild-search --all` 重建管理端与读者端 Meilisearch 双索引并验证 `/health`；
  - 输出恢复核查清单（提示恢复 `server`/`worker`/`renderer` 后复核 `/readyz` 与 `/_healthz`）。

---

## 7. 全栈验收矩阵（`P8-T040` 执行）

1. **升级演练（`0018 → 0019`）**：存量种子含活跃 `core_change_audit`、`outbox_events`（含已处理超过 30 天且带审计配对的行、死信投影行、死信构建行）、`webhook_deliveries`（`dead`/`succeeded`/测试行）；两次重放 `0019` 验证幂等、136 表 / 45 触发器、历史行零丢失、外键与 `ON DELETE SET NULL` 删用户不违背 CHECK、执行 `history_cleanup` 不再报 FK 错误且保留审计关联元数据。
2. **三进程 `/metrics` 隔离抓取**：确认默认关闭时端口不可达；开启并配 `DOCFABRIC_METRICS_TOKEN` 时 `8080`/`4321` 无 `/metrics`、内部端口无 Token `401`、带 Token `200`、Prometheus 文本格式合法、全部核心指标存在且零高基数业务 ID Label、15s 缓存生效。
3. **审计 / DLQ / Webhook 重放 API + Playwright 浏览器闭环**：
   - 组织管理员与项目管理员权限矩阵（非管理员 `403`、跨组织 `404`、项目级禁看组织级订阅/审计）；
   - 审计查询多维筛选、Keyset 游标防篡改、`format=csv` 防公式注入转义、`format=json`、10,000+ 构造超限返回 `422 AUDIT_EXPORT_LIMIT_EXCEEDED`、导出自身写审计、零正文/密钥/URL 泄露；
   - Webhook `dead` 非测试投递单条与批量重放（含禁用订阅 `409`、测试投递 `409`、归档项目 `409`、幂等重放、部分成功保留勾选、真实 Worker 重投成功）；
   - Outbox DLQ 投影死信重放并被 Worker 消费、`publication_build`/`ai.job.v1`/`transfer.job.v1` 禁重放 `409`、显式 `discard` 后 Worker 不再认领、Active Publication 快照全程零漂移；
   - 1440×900 与 390×844 axe AA critical/serious 为 `0`、0 `pageerror`。
4. **三件套真实灾备恢复演练**：一次性隔离容器写入文档/Asset/Drawing/Publication/活跃站点与双端索引 → `docfabric-backup.sh backup` → `verify` → **清空 PG 库、清空 RustFS 桶、清空 Meilisearch 索引** → `restore --confirm-destructive` → 复核 Asset/Drawing/Publication 字节哈希一致、管理端按权搜索与读者端公开搜索双索引隔离且结果正确。
5. **10 项根级门禁全绿**：`toolchain:check`、`validate-contracts`、`codegen:check`、`db:smoke`、`db:constraints`、`core:integration`（330/330 零豁免）、`worker:smoke`、`lint`、`test`、`build`。

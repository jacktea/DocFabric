# ADR-080 — 可观测性与企业生产运维：隔离 `/metrics`、双账本审计查询导出、Outbox DLQ/Webhook 重放与三件套一致性备份恢复

- Status: **Accepted / Implemented**（2026-12-20 用户确认 `v1.2-A` 全部 7 项立项决策并授权文档立项，新建分支 `codex/v1.2a-observability-ops`，基线 `main@dadd0100` / `v1.0.12-beta.5`；2026-12-21 `P8-T040` 完成全闭环隔离栈验收、`0018→0019` 升级与真实灾备恢复演练，`P8-E11` 全部 6 项 `P8-T035`～`P8-T040` 已 **Done / `self_review_passed`（自审）**，分支改动保留在工作区待用户授权合并/发布）
- Date: 2026-12-20
- Scope: `api/openapi.yaml`（planned `0.107.0`）、`backend/migrations/0019_observability_audit_dlq.sql`（planned）、`backend/internal/{core,worker,server,storage}`、`apps/site-renderer`、`apps/admin-web`、`deploy/observability/`、`deploy/scripts/`
- Extends: [ADR-005](ADR-005-search-projection.md)（可重建搜索投影）、[ADR-010](ADR-010-effective-permissions.md)（四类角色矩阵）、[ADR-019](ADR-019-core-change-events-audit.md)（事务级配对审计账本）、[ADR-054](ADR-054-console-embedding-and-deployment-packaging.md)（三应用单元部署）、[ADR-071](ADR-071-outbound-webhooks-and-notifications.md)（Outbound Webhooks 与 8 类业务通知枚举）、[ADR-073](ADR-073-stateless-keyset-list-pagination.md)（无状态签名 Keyset 分页）、[ADR-074](ADR-074-conditional-get-and-out-of-transaction-object-io.md)（短事务与对象先于元数据写）
- Spec: [observability-and-production-ops-spec.md](../design/observability-and-production-ops-spec.md)
- Plan: [observability-and-production-ops-plan.md](../plans/observability-and-production-ops-plan.md)
- Epic: [P8-E11](../issues/phase-8/README.md#p8-e11)（`P8-T035`～`P8-T040`）

---

## Context

`v1.2-C`（`P2-E34`，高频编校与审阅工作流提效）已收口合并至 `main@dadd0100` 并随 `v1.0.12-beta.5` 推送预发布；阶段 1 下一优先批次 **`v1.2-A`（可观测性与企业生产运维）**聚焦企业生产自托管的四个真实缺口：

1. **缺乏指标暴露、看板与告警模板**：`docfabric-server`（`:8080`）、`docfabric-worker`（无 HTTP 端口）与 `site-renderer`（`:4321`，运行时零第三方 `node_modules`、arm64 258.0 MB / amd64 238.4 MB）均无 Prometheus `/metrics` 端点，也无预置 Grafana 看板和告警规则；`backend/go.mod` 当前不含 Prometheus 客户端库。
2. **审计账本只写不可读，且存在 30 天清理外键冲突隐患**：`core_change_audit`（项目级 45 张业务表、118 项操作，与 `outbox_events` 1:1 配对）和 `organization_change_audit`（组织级，当前白名单 9 项操作）虽已事务级不可变落库，但管理端无查询/导出入口。同时，`core_change_audit_event_id_fkey` 指向 `outbox_events(id)`（无 `ON DELETE CASCADE`），而 `backend/internal/worker/history_cleanup.go` 在 30 天后尝试 `DELETE FROM outbox_events WHERE processed_at < cutoff`——线上运行满 30 天后，带审计配对的 `core.change.v1` 行将触发外键约束错误，导致清理任务持续失败。
3. **Outbox DLQ 与 Webhook 死信缺少运维可视化与重放**：`outbox_events` 死信（`processed_at IS NULL AND attempts >= max_attempts`）无查询、核销或重放通道；且 `publication_build` 创建、`ai.job.v1`、`transfer.job.v1` 死信后已由 `DeadBuildFinalizer`/`DeadAIJobFinalizer` 将业务作业置为终态 `failed`，盲目原地重放会造成状态分裂或误触发站点发布。`webhook_deliveries` 受 `UNIQUE (subscription_id, event_id)` 约束，仅有查询列表与一键测试，缺少单条/批量重放能力。
4. **三件套缺少一致性备份、校验与恢复演练**：`docfabric-server` 为 distroless（无 shell/无 `pg_dump`），`docfabric-worker` 为 `debian:bookworm-slim`（无 `pg_dump`），且 `admin-search-rebuild` / `reader-search-rebuild` 独立二进制尚未打入容器镜像；企业缺乏覆盖 PostgreSQL + RustFS 对象引用完备性 + Meilisearch 投影重建的一键备份、离线校验与可重复恢复演练方案。

---

## Decisions

### D1. 独立隔离 `/metrics` 端点、严格低基数与轻依赖原则

- 三个应用单元（`docfabric-server`、`docfabric-worker` 含 `projection`/`heavy`/`all` 角色、`site-renderer`）各自通过可选环境变量 `DOCFABRIC_METRICS_ADDR` 启动**独立内部监听端口**暴露 `GET /metrics`：
  - **默认为空即默认关闭**，开启时推荐容器内网绑定（`0.0.0.0:9090` / `0.0.0.0:9091` / `0.0.0.0:9464`），**绝不**挂载至 `8080` 或 `4321` 公网/管理面入口，Compose 编排仅 `expose` 不对外映射公网端口。
  - 支持可选 `DOCFABRIC_METRICS_TOKEN` Bearer 鉴权（恒定时间比对，响应固定 `Cache-Control: no-store`）。
- **依赖边界**：
  - Go 侧（`server` / `worker`）引入官方 `github.com/prometheus/client_golang`，提供标准 Go runtime/process 指标、HTTP、pgxpool、PostgreSQL 锁等待/超时（`55P03`/`40P01`）、Outbox 堆积/最老滞后/DLQ、Worker 租约失活（`fenced`）/重试/耗时、Webhook 投递成败与 DLQ、Publication 构建耗时与状态、AI `429` 与 Token 消耗。
  - DB 快照型采集器（如 Outbox/Webhook 队列深度、最老未处理时间、PG 锁等待、近窗口 AI 汇总）必须带**短缓存 TTL（默认 `15s`）**并使用短只读查询，防止高频抓取压垮数据库连接池，并兼容 PgBouncer `transaction` 模式。
  - `site-renderer` 采用**纯 TypeScript 零第三方 runtime 依赖**的 Prometheus Exposition `0.0.4` 格式化器与 Node 原生 `node:http` 内部监听，守住 `P3-T082`/`P3-T084` 零额外 `node_modules` 与 arm64 `258.0 MB` / amd64 `238.4 MB` 镜像体积基线。
- **严格低基数**：任何指标 Label 均禁止出现 `organization_id`、`project_id`、`site_id`、`document_id`、`user_id`、`subscription_id` 或原始 URL/查询参数。
- 在 `deploy/observability/` 交付可导入的 Grafana JSON 看板（系统总览 + Worker/Outbox/AI 专项）、Prometheus Alerting Rules YAML、`prometheus.example.yml` 与安全接入说明。

### D2. 双不可变审计账本查询、同步流式导出与 30 天清理外键冲突修复

- 消费既有 `core_change_audit`（项目级 45 张业务表 / 118 项操作，JOIN `outbox_events` 获取无正文元数据 `target`/`change`/`versions`）与 `organization_change_audit`（组织级）。
- 迁移 `0019` 补齐审计查询覆盖索引，并扩展 `organization_change_audit_operation_check` 白名单，新增本次 5 项运维审计操作：`audit-log-export`、`outbox-dlq-replay`、`outbox-dlq-discard`、`webhook-delivery-replay`、`webhook-delivery-bulk-replay`（项目级同步记入 `core_change_audit` + 预标 `processed_at` 的 `core.change.v1` 信封）。
- **修复 30 天清理外键冲突**：`worker/history_cleanup.go` 的 `outbox:processed` 清理 SQL 增加 `AND NOT EXISTS (SELECT 1 FROM public.core_change_audit a WHERE a.event_id = outbox_events.id)`，零修改 `core_change_audit` 不可变行、零停机锁表风险，确保历史审计记录永久保留 `target`/`change`/`versions` 关联且 `history_cleanup` 不再报外键错误。
- **范围克制**：组织成员增删、团队变更、OIDC 配置、API Token 创建/撤销与登录事件的审计补录留归下一批次 `v1.2-B`（企业身份与细粒度安全）统一完成。
- **两级查询与同步流式导出**：
  - 组织级（仅组织管理员，覆盖本组织审计 + 全组织下项目审计）与项目级（项目管理员或组织管理员，仅限本项目 `core_change_audit`）均采用无状态签名 Keyset 分页（[ADR-073](ADR-073-stateless-keyset-list-pagination.md)），非管理员 `403`，跨组织掩码 `404`。
  - 同步流式导出硬上限 **`10,000` 条**（超限返回 `422 AUDIT_EXPORT_LIMIT_EXCEEDED` 并提示缩小时间窗口或筛选条件，绝不静默截断）；支持 `format=csv`（`text/csv; charset=utf-8`，对以 `=`, `+`, `-`, `@`, `\t`, `\r` 开头的单元格执行公式注入转义）与 `format=json`（`application/json; charset=utf-8`）；已归档项目允许只读查询与导出留存；每次导出均写入事务级审计；严格禁止输出正文、批注正文、密钥、Webhook URL、收件人邮箱或 Token/Cookie。

### D3. Webhook 原地重置重放与 Outbox DLQ 分类重放/核销

- **Webhook 失败投递重放（原地重置）**：
  - 对 `state = 'dead' AND is_test = false` 的投递行执行**原地重置**：`state = 'pending'`, `attempts = 0`, `available_at = clock_timestamp()`, `completed_at = NULL`, `error_code = NULL`, `error_message = NULL`, `response_status = NULL`, `duration_ms = NULL`, `replay_count = replay_count + 1`, `last_replayed_at = clock_timestamp()`, `last_replayed_by_user_id = actor`，天然兼容 `UNIQUE (subscription_id, event_id)` 且避免同事件多行膨胀。
  - 重放前强校验：订阅存在且 `enabled = true`（禁用返回 `409 SUBSCRIPTION_DISABLED`）、所属项目未归档（归档返回 `409 ARCHIVED`）、HTTP 目标满足 SSRF 策略 / SMTP 可用。
  - 支持单条与批量（单次 ≤ `50` 条，逐条独立短事务与部分成功明细，强 `Idempotency-Key`）；所有重放均写入审计；严守 [ADR-071](ADR-071-outbound-webhooks-and-notifications.md) 既有 8 类业务通知枚举不变。
- **通用 Outbox DLQ（分类重放 + 显式核销）**：
  - 范围仅覆盖 `outbox_events` 死信（`processed_at IS NULL AND discarded_at IS NULL AND attempts >= max_attempts`）。
  - `outbox_events` 新增 `replay_count`、`last_replayed_at`、`last_replayed_by_user_id`、`discarded_at`、`discarded_by_user_id`、`discard_reason` 六列及索引，不修改受 `core_change_immutable` 保护的不可变列（`id`/`project_id`/`event_type`/`aggregate_id`/`payload`/`occurred_at`）。Worker 所有认领 SQL 补 `AND discarded_at IS NULL`。
  - **外键与 `ON DELETE SET NULL` 约束纪律**：`outbox_events.last_replayed_by_user_id`、`outbox_events.discarded_by_user_id` 与 `webhook_deliveries.last_replayed_by_user_id` 使用 `REFERENCES public.users(id) ON DELETE SET NULL`，**禁止**与对应时间戳列写 `(col IS NULL) = (ts IS NULL)` 等价 CHECK（避免删用户触发 `ON DELETE SET NULL` 违背 CHECK）；仅约束 `(last_replayed_at IS NULL) = (replay_count = 0)`、`(discarded_at IS NULL) = (discard_reason IS NULL)` 与 `discarded_at IS NULL OR processed_at IS NULL`。
  - **安全重放边界**：仅允许对**幂等投影/无副作用事件**执行重放；对 `publication_build`（创建）、`ai.job.v1`、`transfer.job.v1` 等已由 finalizer 置终态 `failed` 的事件**禁止原地重放**（返回 `409 OUTBOX_REPLAY_UNSUPPORTED_EVENT`，仅允许查看脱敏错误摘要与显式 `discard` 核销并指引从业务入口重新发起），彻底杜绝绕过人工审阅或意外激活线上站点。
  - 仅组织管理员可查询与操作；单条/批量（≤ `50` 条）与核销均强制 `Idempotency-Key` 并写审计。
- **幂等存储**：迁移 `0019` 新增 `public.ops_replay_requests`（含 `completed_at` 列，自动接入 `history_cleanup.go` 的 `*_requests` 30 天发现清理），public 表总数 `135 → 136`，`z_core_change` 保持 `45` 不变。

### D4. PostgreSQL + RustFS + Meilisearch 三件套一致性备份、校验与恢复

- 遵循 [ADR-005](ADR-005-search-projection.md)（Meilisearch 是可重建投影）与 [ADR-074](ADR-074-conditional-get-and-out-of-transaction-object-io.md)（对象先于元数据写），PostgreSQL 与 RustFS 为唯二权威真源。
- 在 `docfabric-worker` 内置 4 个运维子命令（复用既有 `storage.Client`（增量支持 `ListObjectsV2`）+ `pgx` + `search.Meili`，随既有容器镜像分发，无额外依赖）：
  - `docfabric-worker rebuild-search [--all | --project <id> | --site <id>] [--chunks] [--json]`
  - `docfabric-worker object-backup --out <dir>`
  - `docfabric-worker object-restore --in <dir>`
  - `docfabric-worker backup-verify --dir <dir>`（核对归档完整性、对象 SHA-256 及 PG 全部强引用对象表 100% 覆盖：`asset_versions`、`drawing_revisions`、`publication_build_artifacts`、`mermaid_render_cache` 及未过期导出 `document_transfer_jobs`）
- 宿主机提供纯 Bash 编排脚本 `deploy/scripts/docfabric-backup.sh`（仅依赖 `bash` + `docker compose` 或本机 `pg_dump`/`pg_restore`，零宿主机 Node/Go/awscli 依赖，兼容 `deploy/compose.prod.yaml` 与外部托管 PG/S3/Meili）：`backup` / `verify` / `restore --confirm-destructive`。
- **安全边界**：凭证仅通过环境变量或文件读取，绝不写入 `backup-manifest.json` 或日志；`restore` 强制要求显式破坏性确认参数；用户态 `docfabric` CLI 保持“纯 HTTP API 客户端、零 DB/S3 直连凭证”边界不变。

### D5. 管理台入口与严格鉴权

- 组织侧栏（`ORG_NAV_ITEMS` 的 `settings` 分组）新增「审计日志」（`#/org/audit-logs`）与「后台队列」（`#/org/outbox-dlq`，仅组织管理员可见/可用）。
- 项目侧栏（`PROJECT_NAV_ITEMS` 的 `management` 分组）新增「审计日志」（`#/projects/{projectId}/audit-logs`，仅项目管理员/组织管理员可见/可用）。
- Webhook 失败投递单条/批量重放直接增强现有组织「通知与 Webhooks」与项目「通知」页的投递记录表，不额外新增重复页面。

### D6. 零新增重基础设施与历史基线冻结

- 不引入 Kafka、Redis 或独立可观测/备份守护集群，维持 [ADR-054](ADR-054-console-embedding-and-deployment-packaging.md) 三应用单元部署形态。
- 历史迁移 `0001..0018` 逐字节冻结，不修改既有已发布校验和。
- 不重开历史 `P0-EXIT`～`P8-EXIT` 门禁判定。

---

## Consequences

### Positive

- 补齐生产部署必需的监控告警、合规审计查询/导出、死信处置与灾备恢复演练闭环，同时守住零 Kafka/Redis、`site-renderer` 零额外运行时依赖与 `docfabric` CLI 最小权限边界。
- 提前根除运行满 30 天后 `history_cleanup` 删除已处理 `outbox_events` 撞 `core_change_audit_event_id_fkey` 的潜伏生产故障。
- 恢复后强制按真源重建 Meilisearch 双索引并验证物理隔离，规避搜索引擎快照跨版本不兼容风险。

### Trade-offs & Risks

- 同步流式导出上限 `10,000` 条；超大时间跨度的年度审计合规归档须按时间窗分片导出（如需后台异步归档，可后续独立演进）。
- 组织成员/团队/OIDC/API Token/登录审计暂不在本批次范围，审计查询页需诚实标示当前覆盖范围并留待 `v1.2-B` 补齐。
- 新增 `github.com/prometheus/client_golang` 会温和增加 Go 二进制与 `go.mod`/`go.sum` 体积；需在 `P8-T036` 如实记录镜像体积增量。

---

## Alternatives Considered

1. **在 `8080`/`4321` 公网端口直接暴露 `/metrics`**：否决。增加公网探测与信息泄露面，独立内部端口默认关闭且支持可选 Bearer Token 更符合企业安全基线。
2. **在 `site-renderer` 引入 `prom-client` 等 npm 依赖**：否决。破坏 `P3-T082`/`P3-T084` 运行时零外部 `node_modules` 裁剪成果；纯 TS 格式化 Exposition `0.0.4` 仅百余行且零风险。
3. **本批次同步将成员/团队/OIDC/Token/登录纳入 `organization_change_audit`**：否决。过度耦合身份域并扩大改动面，按用户确认留归 `v1.2-B` 统一补齐。
4. **审计导出采用类似 `transfer_jobs` 的异步 RustFS 任务**：否决作为首期方案。同步流式 + `10,000` 硬上限零临时对象与额外状态机，覆盖绝大部分合规检索诉求。
5. **Webhook 重放改用新增子投递行（放宽 `UNIQUE(subscription_id, event_id)`）**：否决。破坏幂等分发不变量并放大查询行膨胀；原地重置并递增 `replay_count` 更简洁可控。
6. **允许原地重放 `publication_build`/`ai.job.v1`/`transfer.job.v1` 死信**：否决。业务任务行已置终态 `failed`，原地重放会导致状态机分裂甚至潜在误触站点发布。
7. **把 `backup`/`verify`/`restore` 塞进用户态 `docfabric` CLI**：否决。污染纯 HTTP API 客户端定位，并将高危直连 DB/S3 凭证引入开发者/Agent CLI；内置至 `docfabric-worker` + 纯 Bash 编排脚本更贴合无源码生产部署。

---

## Follow-ups

- 功能设计规格：[observability-and-production-ops-spec.md](../design/observability-and-production-ops-spec.md)
- 实施计划：[observability-and-production-ops-plan.md](../plans/observability-and-production-ops-plan.md)
- 任务批次：[P8-E11](../issues/phase-8/README.md#p8-e11)（`P8-T035`～`P8-T040` 全部 Done / `self_review_passed`（自审）；全闭环验收证据见 [P8-T040.md](../issues/evidence/P8-T040.md) · [P8-T040-report.json](../issues/evidence/P8-T040-report.json)，下一优先批次 `v1.2-B` 收口交接见 [P8-E11-closeout-next-session.md](../issues/handoffs/P8-E11-closeout-next-session.md)）

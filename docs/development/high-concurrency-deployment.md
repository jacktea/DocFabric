# 高并发多副本部署与数据库治理基线（P8-T033）

本文档定义 DocFabric 面向百人至千人并发编辑的无状态水平扩展拓扑、PgBouncer Transaction Pooling 连接池兼容基线、快慢 Worker 角色拆分策略、`outbox_events` / `core_change_audit` 按时间分区演进方案，以及管理端高频只读接口只读副本路由与写后一致性保护规范。

---

## 1. 无状态多副本 Core 与 PgBouncer Transaction Pooling

### 1.1 协议兼容矩阵与启动参数约束

Core Server 与 Worker 的事务内上下文（`set_config('docfabric.actor_id', ..., true)`、`set_config('docfabric.operation', ..., true)`、`set_config('docfabric.mutation_id', ..., true)`、`set_config('docfabric.precomputed_wc_meta', ..., true)`、`set_config('docfabric.purge_confirmed', ..., true)`、`SET LOCAL lock_timeout` 与 `pg_advisory_xact_lock`）均严格绑定单个事务生命周期，**但以下两类路径仍依赖会话级连接**：

1. **数据库迁移器（`docfabric-server migrate` / `DOCFABRIC_AUTO_MIGRATE=true`）**：执行跨多步 DDL 的长事务与会话级参数初始化，必须直连 PostgreSQL 主库（`PGPORT=5432`）。
2. **`publication` 与 `maintenance` Worker 角色**：`publication_builds` 与 `analytics.retention` 持有跨事务阶段的会话级 `pg_advisory_lock`（用于防止同一构建/保留聚合任务并发重入），因此禁止接入事务级连接池。

当进程启用 `DOCFABRIC_DB_POOL_MODE=transaction` 时，运行时会执行两项主动配置守卫与 Fail-fast 保护：

| 环境变量                                | 默认值                                                                | `transaction` 模式允许值                             | 说明                                                                                                                                                                                                 |
| --------------------------------------- | --------------------------------------------------------------------- | ---------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DOCFABRIC_DB_POOL_MODE`                | `session`                                                             | `transaction`                                        | `transaction` 模式下自动剥离 `statement_timeout`、`lock_timeout`、`idle_in_transaction_session_timeout` 启动参数，避免 PgBouncer 拒绝建连                                                            |
| `DOCFABRIC_DB_QUERY_EXEC_MODE`          | `auto`（`session`→`cache_statement`，`transaction`→`cache_describe`） | `cache_describe`、`exec`、`simple_protocol`          | `cache_describe` 仅缓存参数与结果类型描述，使用 pgx 无名单往返扩展协议（`Parse+Bind+Execute`），零命名 prepared statement 冲突；显式配置 `cache_statement` 或 `describe_exec` 将在启动时立即报错退出 |
| `DOCFABRIC_AUTO_MIGRATE`                | `false`                                                               | `false`                                              | `transaction` 模式下设为 `true` 会在启动时立即拒绝                                                                                                                                                   |
| `DOCFABRIC_DB_MAX_CONNS`                | Server `25` / Worker 按角色估算                                       | 按预算调优（如 Server `20`，Projection Worker `10`） | 限制单副本客户端池上限                                                                                                                                                                               |
| `DOCFABRIC_DB_MAX_CONN_LIFETIME_JITTER` | `0s`                                                                  | 建议 `1m`～`3m`                                      | 打散多副本在 `MAX_CONN_LIFETIME` 到期时的同步重连尖刺                                                                                                                                                |
| `DOCFABRIC_DB_HEALTH_CHECK_PERIOD`      | `1m`                                                                  | `30s`～`1m`                                          | 后台巡检空闲池健康状态                                                                                                                                                                               |

### 1.2 PostgreSQL 角色级超时与 PgBouncer 建议配置

由于 `transaction` 模式不在客户端连接启动包中传递 `statement_timeout` / `lock_timeout` / `idle_in_transaction_session_timeout`，运维应在 PostgreSQL 侧为应用角色设置同等保护（由 `pg_roles` 在后端连接建立时自动生效），并在 PgBouncer（参见 [pgbouncer.ini.example](../../deploy/pgbouncer/pgbouncer.ini.example)）侧设置匹配超时：

```sql
ALTER ROLE docfabric_app SET statement_timeout = '30s';
ALTER ROLE docfabric_app SET lock_timeout = '10s';
ALTER ROLE docfabric_app SET idle_in_transaction_session_timeout = '30s';
```

### 1.3 连接预算模型（100 / 500 / 1,000 并发编辑）

设 PostgreSQL 主库 `max_connections` 为 $C_{\text{pg}}$（预留 10～15 个给 `postgres` 运维/迁移/复制连接），则安全约束为：

$$
\text{PgBouncer } (\text{default\_pool\_size} + \text{reserve\_pool\_size}) + \sum (\text{worker-heavy } \text{DOCFABRIC\_DB\_MAX\_CONNS}) + C_{\text{admin}} \le C_{\text{pg}}
$$

| 并发编辑规模 | Core 副本数 × `DB_MAX_CONNS`          | `worker-projection` 副本 × `DB_MAX_CONNS` | `worker-heavy` 副本 × `DB_MAX_CONNS`（直连 PG） | PgBouncer `default_pool_size` / `reserve` / `max_client_conn` | PostgreSQL `max_connections` |
| ------------ | ------------------------------------- | ----------------------------------------- | ----------------------------------------------- | ------------------------------------------------------------- | ---------------------------- |
| 100 并发     | `2 × 15`（入 PgBouncer = 30）         | `1 × 8`（入 PgBouncer = 8）               | `1 × 10`（直连 = 10）                           | `20` / `5` / `200`                                            | `100`                        |
| 500 并发     | `3 × 20`（入 PgBouncer = 60）         | `2 × 10`（入 PgBouncer = 20）             | `1 × 12`（直连 = 12）                           | `35` / `10` / `400`                                           | `150`                        |
| 1,000+ 并发  | `4～6 × 20`（入 PgBouncer = 80～120） | `2～3 × 10`（入 PgBouncer = 20～30）      | `1～2 × 12`（直连 = 12～24）                    | `50` / `15` / `600`                                           | `200`                        |

> **关键原则**：单副本多开的客户侧连接数（如 6 × 20 + 3 × 10 = 150）由 PgBouncer 复用为 PostgreSQL 后端 **50 个事务级并发连接**，确保后端连接池既吃满 CPU 核心又不引发上下文切换与锁表抖动。

---

## 2. Worker 快慢职责隔离与扩缩容

通过环境变量 `DOCFABRIC_WORKER_ROLES` 可将单体 Worker（默认 `all`）拆分为独立扩缩容的两个职责组，也可按子角色自由组合（逗号分隔：`projection`、`publication`、`transfer`、`ai`、`webhook`、`maintenance`、`heavy`、`all`）：

| 角色组                                                                         | 消费范围与后台循环                                                                                                                                                                                                                                               | 数据库接入                       | 必需外部依赖                                                | 隔离机制                                                                                                               |
| ------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------- | ----------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `projection`（低延迟搜索投影组）                                               | `outbox_events` 仅认领非重型事件（`document*`、`faq*`、`api_definition*`、`space*`、`editorial_decision`、站点激活/回滚/停用、`outbox.probe`、`notification.event.v1`）；运行管理端搜索批合并投影、读者端搜索投影、`admin_chunk_projection_queue` 纯 DB 延迟入队 | **经 PgBouncer (`transaction`)** | PostgreSQL + Meilisearch（**无需 S3 / Typst / AI 密钥**）   | 遇到读者触发 `reader_chunk` 时仅写 `ai_chunk_projection_inbox`（`attempts=0`），不发起任何外部 Embedding 请求          |
| `heavy`（慢任务/高资源组，等价 `publication,transfer,ai,webhook,maintenance`） | `outbox_events` 仅认领 `publication_build`（创建）、`ai.job.v1`、`transfer.job.v1`；运行 `AIJobScheduler`、`RunAdminChunkDelayQueue`、`RunChunkProjectionRetry`、`TransferScheduler`（Typst PDF/ZIP 导出导入）、Webhook 投递、过期扫描与所有清理/保留任务        | **直连 PostgreSQL (`session`)**  | PostgreSQL + RustFS/S3 + Meilisearch + Typst + AI/OIDC 密钥 | 即使大空间 Typst PDF 导出或 10 万文档 Publication 构建占满 `heavy` 槽位，`projection` 仍以毫秒级延迟持续更新管理端搜索 |

### 2.1 Outbox 严格互斥完备二分

`projection` 与 `heavy` 在 SQL 层使用严格互斥且完备的 `WHERE` 谓词划分 `outbox_events`：

- **`heavy` 谓词**：`event_type IN ('ai.job.v1', 'transfer.job.v1')` 或 `(event_type = 'core.change.v1' AND target.kind = 'publication_build' AND operation = 'publication-build-create' AND change = 'created')`。
- **`projection` 谓词**：上述 `heavy` 谓词的严格补集（`NOT (...)`）。
- 任一合规或异常 `outbox_events` 行均**有且仅有**一个组能够认领并推进或死信，杜绝漏单与跨组重复认领。

### 2.2 `compose.scale.yaml` 快速启停

参考 [deploy/compose.scale.yaml](../../deploy/compose.scale.yaml)：

```sh
docker compose -f compose.prod.yaml -f compose.scale.yaml up -d --wait
```

使用 `--scale` 或 `.env` 调整 `DOCFABRIC_SERVER_REPLICAS`、`DOCFABRIC_WORKER_PROJECTION_REPLICAS` 与 `DOCFABRIC_WORKER_HEAVY_REPLICAS`。

---

## 3. `outbox_events` 与 `core_change_audit` 按时间分区演进方案

当前冻结迁移（`0001`～`0013`）中，`public.outbox_events` 与 `public.core_change_audit` 均为普通堆表。千人以上规模下若日增百万级事件，依赖 `HistoryCleanup` 的分批 `DELETE` 会周期性产生大量死元组与索引膨胀；**建议在独立演进迁移中切换为按月或按周 `RANGE (occurred_at)` 声明式分区，以 `DROP`/`DETACH PARTITION CONCURRENTLY` 替代批量删除**。

### 3.1 必须先处置的现有约束（基于冻结 Schema）

根据 [0001_core.sql](../../backend/migrations/0001_core.sql) 与 [0005_outbound_webhooks.sql](../../backend/migrations/0005_outbound_webhooks.sql) 的真实定义，迁移至分区表前必须处理以下约束：

1. **复合主键要求**：PostgreSQL 要求分区表的所有 `PRIMARY KEY` / `UNIQUE` 约束必须包含分区键 `occurred_at`：
   - `outbox_events` 主键需从 `(id)` 演进为 `(id, occurred_at)`（或由全局幂等表保证 `id` 单月/全域唯一）。
   - `core_change_audit` 主键需从 `(event_id)` 演进为 `(event_id, occurred_at)`。
2. **跨表外键处置**：当前存在两条指向 `outbox_events(id)` 的外键：
   - `core_change_audit_event_id_fkey`（`core_change_audit(event_id) REFERENCES outbox_events(id)`）：同在 `core_capture_change()` 事务内写入同一个 `occurred_at`，可将外键改为复合外键 `(event_id, occurred_at) REFERENCES outbox_events(id, occurred_at)`（或在历史分区归档解绑时先行卸载对应月份的 `core_change_audit` 分区）。
   - `webhook_deliveries_event_id_fkey`（`webhook_deliveries(event_id) REFERENCES outbox_events(id) ON DELETE CASCADE`）：若只裁剪已处理且超过保留期的历史 `outbox_events` 分区，须先核对 `webhook_deliveries` 已无引用该分区的未完成记录，或将该外键演进为触发器/应用层引用校验以便 `outbox_events` 独立按窗口淘汰历史分区。
3. **触发器与局部索引**：
   - PostgreSQL 17 支持在分区父表上定义 `AFTER INSERT` 触发器（如 `z_webhook_fanout`）与 `BEFORE UPDATE OR DELETE` 不可变触发器（`core_change_audit_immutable` / `core_change_envelope_immutable`），新建子分区自动继承。
   - 局部索引 `outbox_events_pending ON (available_at, id) WHERE (processed_at IS NULL)` 在按月分区后自动成为每个活跃分区的局部索引，活跃扫描集稳定在当期分区内。

### 3.2 分区键、窗口与零停机切换运维步骤

1. **分区粒度**：按 `occurred_at` 按**月**（高写入组织可按**周**）执行 `PARTITION BY RANGE (occurred_at)`，同时维护至少提前 2 个周期的未来分区（如 `p_2027_01`、`p_2027_02`）与一个兜底 `DEFAULT` 分区（防止未预建未来分区导致核心写事务报错）。
2. **分区级数据生命周期**：
   - **卸载前检查清单**：确认目标历史分区不存在未完成行（`processed_at IS NULL AND attempts < 5` 为 `0`，`5` 为 `DOCFABRIC_WORKER_MAX_ATTEMPTS` 运行时默认值，表结构本身不含 `max_attempts` 列）；按 ADR-030 要求，若存在死信行（`processed_at IS NULL AND attempts >= 5`）需先导出/归档或显式核销后再解绑。
   - **无锁淘汰**：
     ```sql
     ALTER TABLE outbox_events DETACH PARTITION outbox_events_2026_10 CONCURRENTLY;
     -- 视合规要求备份至对象存储后删除，零大批量 DELETE WAL 尖峰
     DROP TABLE outbox_events_2026_10;
     ```
   - `core_change_audit` 为不可变合规审计账本：仅通过 `DETACH PARTITION CONCURRENTLY` 归档冷分区（不得直接 `DELETE`），按组织审计保留年限在对象存储归档后决定清理周期。
3. **分区前过渡期调优（当前堆表适用）**：
   - 在未实施分区前，保持 `worker-heavy`（`maintenance`）每日执行 `HistoryCleanup`（每批 `5000` 行，遵循 `DOCFABRIC_HISTORY_RETENTION_DAYS` 默认 30 天）。
   - 为 `outbox_events` 配置紧凑的自动清理以回收已处理行空间：
     ```sql
     ALTER TABLE public.outbox_events SET (
       autovacuum_vacuum_scale_factor = 0.02,
       autovacuum_analyze_scale_factor = 0.02,
       autovacuum_vacuum_cost_limit = 1000
     );
     ```

---

## 4. 管理端高频只读接口只读副本路由与写后一致性基线

> **当前代码状态声明**：当前 Core Server 仍仅持有单个主库连接池（`newPool`）。本节定义千人以上进一步扩展读吞吐时引入只读副本（Read Replica）双池路由的运维拓扑与一致性边界，未经独立变更接入第二连接池前不自动生效。

### 4.1 路由分级表（可下推读 vs 强制主库）

| 请求类别                       | 示例端点 / 查询                                                                                                                       | 是否可路由只读副本                       | 理由                                                                 |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- | -------------------------------------------------------------------- |
| 统计聚合 / 历史报表            | `GET /projects/{projectId}/analytics/*`、`GET /projects/{projectId}/governance/*`（无实时写后令牌）                                   | **可路由只读副本**                       | 允许百毫秒级异步复制延迟，扫描代价较高                               |
| 大型只读列表与树浏览           | `GET /projects/{projectId}/documents`、`GET /spaces/{spaceId}/nodes`、`GET /projects/{projectId}/search` 的 PostgreSQL 权限与实体水合 | **条件可路由**（受写后主库保护窗口门控） | 读频次最高，须配合写后读己所写（RYOW）保护                           |
| 写接口与条件乐观锁入口         | 全部 `POST` / `PUT` / `PATCH` / `DELETE`、`/auth/*` 登录/会话变更                                                                     | **强制主库**                             | 需行锁、写入或校验绝对最新 `metadata_version`/`working_copy_version` |
| 权限判定临界态与编辑锁定前读取 | `GET /documents/{id}/draft`（编辑器打开/冲突刷新）、权限变更后紧邻查询                                                                | **强制主库**                             | 避免主从复制延迟误报旧 `ETag` 导致假 `412` 冲突或旧授权短暂残留      |

### 4.2 写后读己所写（RYOW）与复制延迟熔断基线

1. **会话/主体写后短窗口主库路由**：任意认证主体（`user_id`）完成一次成功写请求（`2xx`）后，服务端/网关在短窗口（推荐 `3s`～`5s`，或携带响应 `X-DocFabric-Write-LSN` 通过 `pg_last_wal_replay_lsn()` 校验）内将该主体的读请求强制粘滞到主库池，保证用户刚建的文档、刚重命名的目录或刚撤回的权限立刻可见。
2. **复制延迟自动回落主库**：只读池健康检查周期性结合 WAL 接收与回放位点判定真实延迟（`CASE WHEN pg_last_wal_receive_lsn() IS DISTINCT FROM pg_last_wal_replay_lsn() THEN EXTRACT(EPOCH FROM (now() - pg_last_xact_replay_timestamp())) ELSE 0 END`）；一旦滞后超过阈值（如 `> 2s`）或副本不可达，立即熔断回落主库池（防止主库写空闲期误触发回落），保证可用性与一致性边界。
3. **PostgreSQL 副本与 `pgbouncer-ro` 参数基线**：
   - 主库与只读副本间配置流复制槽（Physical Replication Slot），防止长查询导致 WAL 被回收。
   - 副本开启 `hot_standby_feedback = on`（避免长分析查询被频繁冲突取消），`max_standby_streaming_delay = 30s` 匹配 `statement_timeout`。
   - 为只读副本前置独立 `pgbouncer-ro`（同样使用 `POOL_MODE=transaction`、`MAX_PREPARED_STATEMENTS=0` 与 `DOCFABRIC_DB_QUERY_EXEC_MODE=cache_describe`）。

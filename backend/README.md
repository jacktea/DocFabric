# Backend

Go Modular Monolith 的 module 入口为 `github.com/jacktea/DocFabric/backend`，由根目录 `go.work` 引用。

## 目录与模块边界

| 目录                                                         | 用途与当前交付                                                                                                                                                  |
| ------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cmd/server/`                                                | Core HTTP Server 进程入口（P0-T014 骨架）：配置、日志、health、数据库连接与优雅退出                                                                             |
| `cmd/worker/`                                                | Outbox Worker 进程入口（P0-T015 骨架）：领取/成功/失败记录、重试与关停                                                                                          |
| `internal/server/`                                           | Server 运行时：config 加载/校验、slog JSON 日志、`/healthz` `/readyz`、pgxpool 连接、路由组装、信号驱动的 graceful shutdown                                     |
| `internal/worker/`                                           | Worker 运行时：config 加载/校验、slog JSON 日志、Outbox 存储操作（`FOR UPDATE SKIP LOCKED` 领取、processed/attempts/last_error 记录）、领取循环与 probe handler |
| `internal/core/`                                             | Knowledge Core 模块边界（ADR-002）：绑定 T011 生成的 Core strict interface，全部 15 操作如实返回 not implemented，不伪造业务响应                                |
| `internal/coreapi/`                                          | T011 生成的 Core OpenAPI 绑定（严格接口、模型与路由），字节由 `pnpm codegen:check` 保护，不手改                                                                 |
| `internal/kdoc/`                                             | KDoc 共享 validator 与 current-version migration                                                                                                                |
| `internal/codegenspike/`                                     | T011 的 fixture-only transport probe（非业务服务）                                                                                                              |
| `cmd/kdocvalidate/`、`cmd/kdocmigrate/`、`cmd/codegenspike/` | KDoc/迁移跨端比对与 codegen spike 入口                                                                                                                          |
| `migrations/`                                                | 首批 PostgreSQL Migration 与存储层数据约束（P0-T012/T013）及 outbox `last_error` 列（P0-T015 `0004_outbox_worker.sql`）                                         |

业务端点、权限与发布归 Phase 1+。

## Server 骨架（P0-T014）

```sh
go build -o docfabric-server ./cmd/server   # 或由 pnpm build 覆盖编译
DOCFABRIC_SERVER_ADDR=127.0.0.1:8080 \
PGHOST=127.0.0.1 PGPORT=5432 PGUSER=postgres PGDATABASE=docfabric \
  ./docfabric-server
```

- 配置全部来自环境变量；错误在进程退出前输出明确原因并 exit 1，不静默使用意外默认值。
  - 必填：`PGHOST`、`PGUSER`、`PGDATABASE`（无默认，缺失/空白即拒绝）。
  - 可选：`PGPORT`（默认 5432）、`PGCONNECT_TIMEOUT`（秒，默认 5）、
    `PGPASSWORD`/`PGPASSFILE`/`PGSSLMODE`/`PGAPPNAME` 等 libpq 变量由驱动直接读取，
    `DOCFABRIC_SERVER_ADDR`（默认 `127.0.0.1:8080`，端口 0 表示随机）、
    `DOCFABRIC_SERVER_READ_HEADER_TIMEOUT`/`DOCFABRIC_SERVER_SHUTDOWN_TIMEOUT`
    （默认各 10s）、`DOCFABRIC_LOG_LEVEL`（debug|info|warn|error，默认 info）。
  - 数据库连接为标准 libpq 语义，与迁移工具链同一套环境变量；密码不进入配置结构、不写日志。
- 日志为 stdout 的 slog JSON；启动输出监听地址，连接/关闭事件可追溯。
- 路由：`GET /healthz`（存活，不触库）、`GET /readyz`（就绪，实测数据库 ping）、
  `/api/v1/*` 挂载 T011 生成的 Core strict handler（OpenAPI server base path）。
- `/api/v1` 全部 15 个业务操作返回 501 与明确缺口说明——这是骨架的诚实信号，不是合同声明的
  状态；problem+json、428、权限 masking 与真实业务归后续任务。请求绑定失败保持生成器默认
  text/plain 400（T011 已注明非业务适配）。
- 退出：SIGINT/SIGTERM 触发有限时长的排水并关闭数据库连接池，正常退出 0；再次信号强制退出
  130/143；配置/连接失败 1。

数据库驱动为 `github.com/jackc/pgx/v5`（精确固定版本，理由与验收见 P0-T014 执行记录）：
Go 标准库没有 PostgreSQL 驱动，pgx v5 纯 Go、按 libpq 语义读取上述环境变量，与迁移工具链约定一致。

## Worker 骨架（P0-T015）

```sh
go build -o docfabric-worker ./cmd/worker   # 或由 pnpm build 覆盖编译
PGHOST=127.0.0.1 PGPORT=5432 PGUSER=postgres PGDATABASE=docfabric \
  ./docfabric-worker
```

- 配置全部来自环境变量；数据库变量与 server 完全同集（必填 `PGHOST`/`PGUSER`/
  `PGDATABASE`，可选 `PGPORT`/`PGCONNECT_TIMEOUT` 及其余 libpq 变量）。Worker 专属可选：
  `DOCFABRIC_WORKER_POLL_INTERVAL`（默认 1s）、`DOCFABRIC_WORKER_MAX_ATTEMPTS`（默认 5，
  ≥1）、`DOCFABRIC_WORKER_RETRY_BACKOFF`（默认 1s，指数退避基数）、
  `DOCFABRIC_WORKER_SHUTDOWN_TIMEOUT`（默认 10s）；`DOCFABRIC_LOG_LEVEL` 与 server 共用
  语义。配置错误在退出前点名变量并 exit 1。
- 领取语义：每个事件在**同一数据库事务**内 `SELECT ... FOR UPDATE SKIP LOCKED` 领取、
  处理并落账——并发 worker 不会同时持有同一事件；成功提交 `processed_at`（并清空
  `last_error`），失败提交 `attempts+1`、`last_error` 与按指数退避推迟的 `available_at`。
  投递是 **at-least-once**：worker 崩溃时事务回滚、事件重新可见，不承诺 exactly-once。
- 状态由存储字段推导：`processed_at` 非空=已处理；`attempts` 达到上限且未处理=死信
  （留在原地、不再领取）；`available_at` 未到=等待重试。无独立状态列。
- 事件类型分派：骨架只注册 `outbox.probe`（probe handler 仅记录日志，无业务语义）。
  未注册类型如实失败并按上述重试/死信路径处理，不静默丢弃、不伪装成功；业务 producer、
  搜索索引器与站点构建器归后续 Phase。
- 关停：SIGINT/SIGTERM 停止领取新事件，等在途事件结束后退出 0；超出
  `DOCFABRIC_WORKER_SHUTDOWN_TIMEOUT` 时在途事务随进程中止、事件保持待处理并 exit 1；
  第二信号立即 130/143。连接池以 `application_name=docfabric-worker` 标识。

## 验证

`pnpm server:smoke`（需 Docker）在一次性 PostgreSQL 17.2 容器（与迁移 manifest 同镜像摘要，
仅发布 127.0.0.1 随机端口、匿名卷、finally 清理）上应用全部迁移后运行真实 server 二进制：
验证配置错误诊断、不可达数据库拒绝、`/healthz`/`/readyz`、业务端点 501/400 分流、真实连接存在、
SIGTERM 优雅退出 0 以及退出后 `pg_stat_activity` 无残留连接。Go 单元测试覆盖配置校验、
health 处理器与 strict interface 适配，随 `pnpm test` 执行。

`pnpm worker:smoke`（需 Docker）在同样的隔离容器上应用全部迁移后验证：配置错误诊断、
不可达数据库拒绝、真实数据库 Go worker 测试（`DOCFABRIC_WORKER_DB_TEST=1` 门控的领取/
成功、重试+退避、死信与并发恰好一次领取——未设门控时这些测试显式 skip，`pnpm test`
不需要 Docker）、双会话 psql 的 `FOR UPDATE SKIP LOCKED` 锁边界（锁定行被跳过、回滚后
重新可见），以及真实 worker 二进制的启动/领取/probe 成功/未注册类型失败重试至死信/
双 worker 并发消费各恰好一次/SIGTERM 后在途事件完成且零残留连接。Go 单元测试（配置、
退避、错误消息边界）随 `pnpm test` 执行。

阶段要求见 [Phase 0](../docs/plans/PHASE-0.md)；工具链入口见[本地工具链](../docs/development/toolchain.md)。

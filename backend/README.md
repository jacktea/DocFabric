# Backend

Go Modular Monolith 的 module 入口为 `github.com/jacktea/DocFabric/backend`，由根目录 `go.work` 引用。

## 目录与模块边界

| 目录                   | 用途与当前交付                                                                                                                   |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `cmd/server/`          | Core HTTP Server 进程入口（P0-T014 骨架）：配置、日志、health、数据库连接与优雅退出                                                 |
| `internal/server/`     | Server 运行时：config 加载/校验、slog JSON 日志、`/healthz` `/readyz`、pgxpool 连接、路由组装、信号驱动的 graceful shutdown           |
| `internal/core/`       | Knowledge Core 模块边界（ADR-002）：绑定 T011 生成的 Core strict interface，全部 15 操作如实返回 not implemented，不伪造业务响应 |
| `internal/coreapi/`    | T011 生成的 Core OpenAPI 绑定（严格接口、模型与路由），字节由 `pnpm codegen:check` 保护，不手改                                    |
| `internal/kdoc/`       | KDoc 共享 validator 与 current-version migration                                                                                  |
| `internal/codegenspike/` | T011 的 fixture-only transport probe（非业务服务）                                                                              |
| `cmd/kdocvalidate/`、`cmd/kdocmigrate/`、`cmd/codegenspike/` | KDoc/迁移跨端比对与 codegen spike 入口                                            |
| `migrations/`          | 首批 PostgreSQL Migration 与存储层数据约束（P0-T012/T013）                                                                       |

Worker 骨架由 P0-T015 交付；业务端点、权限与发布归 Phase 1+。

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

## 验证

`pnpm server:smoke`（需 Docker）在一次性 PostgreSQL 17.2 容器（与迁移 manifest 同镜像摘要，
仅发布 127.0.0.1 随机端口、匿名卷、finally 清理）上应用全部迁移后运行真实 server 二进制：
验证配置错误诊断、不可达数据库拒绝、`/healthz`/`/readyz`、业务端点 501/400 分流、真实连接存在、
SIGTERM 优雅退出 0 以及退出后 `pg_stat_activity` 无残留连接。Go 单元测试覆盖配置校验、
health 处理器与 strict interface 适配，随 `pnpm test` 执行。

阶段要求见 [Phase 0](../docs/plans/PHASE-0.md)；工具链入口见[本地工具链](../docs/development/toolchain.md)。

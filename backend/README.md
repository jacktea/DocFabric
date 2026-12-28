# Backend

P3-T006 adds the selective Publication builder on OpenAPI 0.17.0 (72 operations),
migration 0021 (21 migrations / 58 tables). Worker now requires the same S3
environment as Core and consumes only publication-build-create / publication_build
Core events; other business events still fail/retry/dead-letter. See
[ADR-023](../docs/adr/ADR-023-publication-build-candidates.md). Candidates package
frozen manifests and exact resource bytes; they never activate Sites. Historical
Phase 1 counts and probe-only descriptions below describe that delivery boundary.

P1-T012 adds a reproducible cross-module API journey to `pnpm core:integration`:
12 real PostgreSQL/HTTP/RustFS suites, 1260 captured responses covering all 49
operations, and 477 paired Core events/audits. It preserves the original eleven
suites and fixes four snapshot lists to use the protocol's ASCII identity order
independently of database locale. See [joint evidence](../docs/issues/evidence/P1-T012.md).
No HTTP contract, generated binding, migration or production Worker handler changes.

P1-T011 adds authenticated transactional Core change notifications and immutable
audit under [ADR-019](../docs/adr/ADR-019-core-change-events-audit.md), with the
[private V1 event contract](../api/events/README.md). Forward 0015 brings **15
migrations / 43 tables**. HTTP OpenAPI remains 0.11.0 / 49 operations. The Worker
still registers only `outbox.probe`: real Core events fail/retry/dead-letter until
a real future business consumer exists. No indexing or publication is claimed.

P1-T008 adds the Project Snippet library and exact consumer validation under
[ADR-018](../docs/adr/ADR-018-snippet-revisions-references.md): independent drafts,
immutable revisions, explicit approval/archive and ACL-filtered Document locations.
OpenAPI 0.11.0 has 49 implemented operations. Forward 0014 brings the manifest to
14 migrations / 42 tables; old 0014 predecessors remain byte-identical.

Go Modular Monolith 的 module 入口为 `github.com/jacktea/DocFabric/backend`（依赖外部模块 `github.com/jacktea/kdoc`）。

## 目录与模块边界

| 目录                                                         | 用途与当前交付                                                                                                                                                                                                                                                                                                                  |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cmd/server/`                                                | Core HTTP Server 进程入口（P0-T014 骨架）：配置、日志、health、数据库连接与优雅退出                                                                                                                                                                                                                                             |
| `cmd/worker/`                                                | Outbox Worker 进程入口（P0-T015 骨架）：领取/成功/失败记录、重试与关停                                                                                                                                                                                                                                                          |
| `internal/server/`                                           | Server 运行时：config 加载/校验、slog JSON 日志、`/healthz` `/readyz`、pgxpool 连接、路由组装、信号驱动的 graceful shutdown                                                                                                                                                                                                     |
| `internal/worker/`                                           | Worker 运行时：config 加载/校验、slog JSON 日志、Outbox 存储操作（`FOR UPDATE SKIP LOCKED` 领取、processed/attempts/last_error 记录）、领取循环与 probe handler                                                                                                                                                                 |
| `internal/core/`                                             | Knowledge Core 模块边界（ADR-002）：绑定生成的 Core strict interface；P1-T001～T006 实现 Project/权限/Space/Collection/版本/Document/WorkingCopy/Revision/编校操作，P1-T007 实现 Project 级 Asset 库（创建/列表/读取/默认 AltText、追加不可变版本、精确版本字节读取，ADR-017）；OpenAPI 0.10.0 的 39 个操作均有 PostgreSQL 实现 |
| `internal/storage/`                                          | S3 兼容对象存储边界（P1-T007）：零依赖 SigV4 path-style 客户端（bucket head/create、object put/get/head/delete），凭证只来自环境；RustFS / MinIO / S3 可互换                                                                                                                                                                    |
| `internal/coreapi/`                                          | T011 生成的 Core OpenAPI 绑定（严格接口、模型与路由），字节由 `pnpm codegen:check` 保护，不手改                                                                                                                                                                                                                                 |
| `internal/kdoc/`                                             | KDoc 共享 validator 与 current-version migration                                                                                                                                                                                                                                                                                |
| `internal/codegenspike/`                                     | T011 的 fixture-only transport probe（非业务服务）                                                                                                                                                                                                                                                                              |
| `cmd/codegenspike/`                                          | codegen spike 入口                                                                                                                                                                                                                                                                                                              |
| `migrations/`                                                | PostgreSQL v1.0 基线迁移 `0001_core.sql`（由发布前 `0001`–`0070` 合并生成，含 137 张 public 表与 42 个 `z_core_change` 触发器，发布后严格执行前向增量迁移）                                                                                                                                                                            |

P1-T001 的项目 API、T010 的有效权限、T002 的双归档、T003 的 Collection 结构与 membership、T004～T006 的 Document/WorkingCopy/Revision/编校、T007 的 Asset、T008 的 Snippet、T009 的产品版本和 T011 的事务变更/审计均已实现；发布与业务事件消费者归后续 Phase。上表内旧交付阶段标记保留历史范围，当前合同为 OpenAPI 0.11.0 的 49 个操作。

## Server 骨架（P0-T014）

```sh
go build -o docfabric-server ./cmd/server   # 或由 pnpm build 覆盖编译
DOCFABRIC_SERVER_ADDR=127.0.0.1:8080 \
PGHOST=127.0.0.1 PGPORT=5432 PGUSER=postgres PGDATABASE=docfabric \
AWS_ENDPOINT_URL_S3=http://127.0.0.1:9000 AWS_ACCESS_KEY_ID=docfabric AWS_SECRET_ACCESS_KEY=docfabric-rustfs-dev \
DOCFABRIC_S3_BUCKET=docfabric \
  ./docfabric-server
```

- 配置全部来自环境变量；错误在进程退出前输出明确原因并 exit 1，不静默使用意外默认值。
  - 必填：`PGHOST`、`PGUSER`、`PGDATABASE`（无默认，缺失/空白即拒绝）。
  - 必填（P1-T007 起）：`AWS_ENDPOINT_URL_S3`（或 `AWS_ENDPOINT_URL`）、`AWS_ACCESS_KEY_ID`、
    `AWS_SECRET_ACCESS_KEY`、`DOCFABRIC_S3_BUCKET`；可选 `AWS_REGION`（默认 `us-east-1`）、
    `DOCFABRIC_S3_PREFIX`（相对键前缀，以 `/` 结尾）、`DOCFABRIC_S3_TIMEOUT`（默认 30s）。
    启动时先 HEAD 桶、缺失才创建；5xx/连接失败在超时内有界重试，403 等明确拒绝立即退出。
    密钥只在内存用于签名，不进配置日志。
  - 可选：`PGPORT`（默认 5432）、`PGCONNECT_TIMEOUT`（秒，默认 5）、
    `PGPASSWORD`/`PGPASSFILE`/`PGSSLMODE`/`PGAPPNAME` 等 libpq 变量由驱动直接读取，
    `DOCFABRIC_SERVER_ADDR`（默认 `127.0.0.1:8080`，端口 0 表示随机）、
    `DOCFABRIC_SERVER_READ_HEADER_TIMEOUT`/`DOCFABRIC_SERVER_SHUTDOWN_TIMEOUT`
    （默认各 10s）、`DOCFABRIC_LOG_LEVEL`（debug|info|warn|error，默认 info）。
  - 数据库连接为标准 libpq 语义，与迁移工具链同一套环境变量；密码不进入配置结构、不写日志。
- 日志为 stdout 的 slog JSON；启动输出监听地址，连接/关闭事件可追溯。
- 路由：`GET /healthz`（存活，不触库）、`GET /readyz`（就绪，实测数据库 ping 与 Asset 桶 HEAD，返回 `database`/`storage` 两项）、
  `/api/v1/*` 挂载 T011 生成的 Core strict handler（OpenAPI server base path）。
- P1-T001 的四个 Project 操作使用真实 PostgreSQL 身份、授权、problem+json、ETag、cursor 和幂等状态；P1-T010 另实现两个权限操作；P1-T002 实现六个 Space 生命周期操作（列表/创建/详情/改名/双归档）；P1-T003 实现四个 Collection 结构操作与 `getDocument`/`updateDocument` membership 替换；P1-T009/T004/T005/T006 实现产品版本、Document 创建/列表、WorkingCopy 与精确 Revision/编校；P1-T007 实现八个 Asset 操作（对象字节写入先于元数据、同事务提交、失败清理，存储故障 503 `STORAGE_UNAVAILABLE`）。无 pool 的 P0 兼容测试保持骨架行为，不是生产模式。
- 退出：SIGINT/SIGTERM 触发有限时长的排水并关闭数据库连接池，正常退出 0；再次信号强制退出
  130/143；配置/连接失败 1。

数据库驱动为 `github.com/jackc/pgx/v5`（精确固定版本，理由与验收见 P0-T014 执行记录）：
Go 标准库没有 PostgreSQL 驱动，pgx v5 纯 Go、按 libpq 语义读取上述环境变量，与迁移工具链约定一致。

## P1-T001 初始身份与 Project API

先按根 README 配置 PG\* 并运行 `pnpm db:migrate`，应用库升级到 0005。运维人员在 `backend/` 执行（新凭证默认 24h；输出只在成功提交后出现一次，保存在安全位置，不写入仓库或日志）：

```sh
go run ./cmd/identity-bootstrap --user-id operator --organization-id example-org \
  --display-name Operator --organization-name Example \
  --email operator@example.com
```

输出包含 principalId、organizationId、bearerToken、expiresAt；若省略 `--password`，还会输出一次 `initialPassword` 供首次控制台登录（首次登录强制修改）。以后第三方集成仍以 `Authorization: Bearer <bearerToken>` 调用 `/api/v1`；管理端使用邮箱+密码（或组织 OIDC）登录并持有 HttpOnly `docfabric_session` cookie。CLI 显式初始化本组织管理员关系，但不加入任何已有 Project；对既有用户可用同一命令补邮箱/重置密码（受控恢复）。它需要可信数据库运维权限，不是注册接口；数据库仅存凭证 SHA-256 摘要和 Argon2id 密码哈希。撤销 bearer 通过运维 SQL 将 `identity_credentials.revoked_at` 设为当前时间；停用账号/重置密码可由组织管理员在控制台执行。非本机 HTTP 使用 TLS；没有默认用户、信任身份头或隐式全项目管理员。

| Operation                      | 输入与行为                                                                                                      |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------- |
| GET /projects?organizationId=… | 显式组织成员范围与 Project membership 交集；limit/cursor 快照分页，无 total count                               |
| POST /projects                 | 组织 administrator，Idempotency-Key，organizationId/name/defaultLocale，可选 template=blank；创建者只加入新项目 |
| GET /projects/{projectId}      | 四角色显式项目成员且仍为组织成员；返回服务端 authorization 与强 ETag                                            |
| PATCH /projects/{projectId}    | 项目 administrator、未归档、强 If-Match；更新 name/defaultLocale/defaultProductVersionId                        |

blank 模板只初始化空项目，不创建 Space/Site/Document 或永久类型。默认产品版本可空，非空必须属于本项目，设置更新不会改写既有内容。完整动作与身份决定见 [ADR-009](../docs/adr/ADR-009-initial-identity.md)。P1-T001 身份引导本身不实现浏览器登录或 OIDC/SSO；P1-T010 现通过下述正式权限 API 实现直接角色关系与继承/例外，发布业务仍未交付。

`pnpm core:integration` 从仓库根运行，创建一次性 PostgreSQL 17.2（仅 loopback 随机端口），实测 P0→P1 升级、真实引导 CLI、两个 HTTP 服务实例及事务并发；每个合同声明状态的实际响应重新经过正式 OpenAPI 校验（另有一次故意注入的 500 用于事务回滚验收）。普通 `pnpm test` 不代替此项真实库验证；CI 的 migration-smoke job 也执行该命令。snapshot 15 分钟到期，创建结果 24 小时后不可再当原请求重放；列表请求清理过期 snapshot，运维可定期清理已过期的 snapshot/创建记录。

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
  `DOCFABRIC_WORKER_SHUTDOWN_TIMEOUT`（默认 10s）、
  `DOCFABRIC_ANALYTICS_RETENTION_INTERVAL`（P8-T004 访问/反馈日聚合与 90 天原始明细清理的
  周期，默认 1h；启动时先执行一次）；`DOCFABRIC_LOG_LEVEL` 与 server 共用
  语义。配置错误在退出前点名变量并 exit 1。
- 领取语义：每个事件在**同一数据库事务**内 `SELECT ... FOR UPDATE SKIP LOCKED` 领取、
  处理并落账——并发 worker 不会同时持有同一事件；成功提交 `processed_at`（并清空
  `last_error`），失败提交 `attempts+1`、`last_error` 与按指数退避推迟的 `available_at`。
  投递是 **at-least-once**：worker 崩溃时事务回滚、事件重新可见，不承诺 exactly-once。
- 状态由存储字段推导：`processed_at` 非空=已处理；`attempts` 达到上限且未处理=死信
  （留在原地、不再领取）；`available_at` 未到=等待重试。无独立状态列。
- 事件类型分派：`outbox.probe` 加选择性 `core.change.v1` 站点构建消费者。
  仅 `publication_build` / `publication-build-create` 被消费；其余业务类型继续如实失败、
  重试与死信。构建阶段与最终制品/inbox 在消费者事务中提交，外层 claim 后提交；崩溃间隙
  由持久 event-ID inbox 去重。Worker 需要与 Core 相同的 S3 配置；搜索消费者仍属后续阶段。
- 关停：SIGINT/SIGTERM 停止领取新事件，等在途事件结束后退出 0；超出
  `DOCFABRIC_WORKER_SHUTDOWN_TIMEOUT` 时在途事务随进程中止、事件保持待处理并 exit 1；
  第二信号立即 130/143。连接池以 `application_name=docfabric-worker` 标识。

## 验证

`pnpm server:smoke`（需 Docker）在一次性 PostgreSQL 17.2 容器（与迁移 manifest 同镜像摘要，
仅发布 127.0.0.1 随机端口、匿名卷、finally 清理）上应用全部迁移后运行真实 server 二进制：
验证配置错误诊断、不可达数据库拒绝、`/healthz`/`/readyz`、项目与 Document 未认证 401 分流、真实连接存在、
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

## P1-T010 基础有效权限

按 [ADR-010](../docs/adr/ADR-010-effective-permissions.md)，四角色对应动作在服务端合成；Space 为 inherit/restricted，Document 为 inherit/custom，Project 管理员始终保留治理。组织角色不会自动成为项目角色。GET `/api/v1/projects/{projectId}/permissions` 返回请求者的直接/继承来源和动作；可带 spaceId、documentId 及 action。PUT 同路径仅接受 userId、role（null 移除直接角色）和可选 mode；需要有效管理权限、未归档范围和 GET 返回的 If-Match。赋予角色前目标须有 Organization admission；Space/Document 授权另须有该 Project membership。移除失效授权不要求目标仍为成员。最后合资格 Project 管理员的移除/降权由真实数据库保护，撤销 credential 仍可运维执行。数据库不把新旧历史项目自动补成有管理员。

权限事务以 Organization generation 行锁串行，保守保证 cursor、ETag 与授权变更一致；这不是性能或大规模吞吐验证。仍未实现的 7 个业务操作在拒绝路径执行同一策略，允许路径仍返回 501。将来业务实现必须在自己的提交事务内复用策略，不能把预检查当成授权凭据。`pnpm core:integration` 运行实际 HTTP、双实例和一次性 PostgreSQL 正反例（P1-T003 后 424 条真实响应经正式 OpenAPI 校验）；WorkingCopy/Revision 编辑审核、Document 创建与聚合列表、UI、Team/SSO 和真实发布由各自任务完成。

## P1-T003 Collection 结构与 membership

`internal/core/collections.go` 实现四个 Collection 结构操作与 Document membership 读改（[ADR-012](../docs/adr/ADR-012-collection-structure-membership.md)）：`listCollections`（15 分钟权限 generation 快照 cursor，受限 Space 同形 404）、`createCollection`（Idempotency-Key + 24 小时路径去重重放，`collection_create_requests`）、`getCollection`/`updateCollection`（强 If-Match 绑定 `collections.metadata_version` 表示；改名/移动/排序在一个事务内密集重排受影响兄弟组并轮换其令牌；环/跨 Space 父级统一 422）、`getDocument`/`updateDocument`（Document 作用域 read/edit + 同 Space/Primary 校验 + `documents.metadata_version` If-Match 整集替换 membership；清空 membership 不触碰 identity）。结构治理为 Project administrator 专属；归档 Space/Project 冻结结构写与 membership 写、读取保持。迁移 0008 见 [migrations README](migrations/README.md#p1-t003-forward-collection-structure-migration)。P1-T004 拥有 Document 创建/列表/聚合。

## P3-T007 authenticated draft preview

OpenAPI 0.18.0 adds createSitePreview, getSitePreview, createSitePreviewBuild and getSitePreviewAssetContent. Preview creation generates its own immutable Publication in one transaction; only administrators/current admitted Site owners can read or queue it. Reads compute expiry from configuration, permission and conservative Project-wide content context. The guarded queue rejects PREVIEW_STALE; it never activates. Pinned Asset bytes are authenticated and digest-verified against the snapshot. No extra runtime settings or public preview server exists. See [ADR-024](../docs/adr/ADR-024-site-draft-preview.md) and [verification](../docs/issues/evidence/P3-T007.md).

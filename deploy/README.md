# 本地开发基础设施（Docker Compose）

由 [P0-T018](../docs/issues/phase-0/P0-T018.md) 交付。默认 profile 为三个基础设施服务，不多不少：

| 服务        | 镜像（按 digest 固定）                                                         | 版本    | 127.0.0.1 端口 | 用途            |
| ----------- | ------------------------------------------------------------------------------ | ------- | -------------- | --------------- |
| PostgreSQL  | `postgres@sha256:3267c5…`（与 `backend/migrations/manifest.json` 同一 digest） | 17.2    | 5432           | 业务真源        |
| RustFS      | `rustfs/rustfs@sha256:9ca955…`                                                 | 1.0.3   | 9000（S3 API） | S3 兼容对象存储 |
| Meilisearch | `getmeili/meilisearch@sha256:ff5466…`                                          | v1.55.0 | 7700           | 可重建搜索投影  |

可选 `--profile apps` 在同一网络上追加三个应用单元（`server` / `worker` / `renderer`，见[应用 profile](#应用-profile一条命令拉起三单元p3-t029)）；没有该 profile 时栈的行为与 P0-T018 完全一致。

已知限制：RustFS 1.0.3 镜像接受 `--console-enable` / `RUSTFS_CONSOLE_ENABLE` 但实际不启动 Web 控制台（实测 9001 与 9000 同为 S3 API），本栈因此只发布 9000；镜像升级时再评估控制台。

- 2026-10-19 人工决定：本地基础设施以 RustFS（S3 兼容）替代 MinIO；S3 兼容边界不变，生产仍为 S3 兼容对象存储（ADR-002 已注记）。
- 非目标：Redis/Kafka（Phase 0 不引入）、Kubernetes/Helm/CI 发布流水线、HTTPS 终止与证书管理。默认 profile 是本地开发栈；`apps` profile 只提供可自托管的编排起点，不因它引入上述未交付能力。

## 文件

- [compose.yaml](compose.yaml) — 项目名固定 `docfabric-dev`；默认三个基础设施服务，`apps` profile 追加三个应用单元；镜像、端口、卷、健康检查与环境变量约定。
- [compose.prod.yaml](compose.prod.yaml) — **无源码自托管模板**；直接引用预构建镜像（无 `build:` 上下文、无宿主机脚本挂载），通过一次性 `migrate` 服务（`docfabric-server migrate --ensure-app-role`）自动完成 Schema 初始化与前向升级后再启动 `server` / `worker`。
- [compose.scale.yaml](compose.scale.yaml) — **水平扩展覆盖编排（P8-T033）**；在 `compose.prod.yaml` 基础上追加 `pgbouncer`（Transaction Pooling）、多副本无状态 `server`、低延迟 `worker-projection` 与慢任务 `worker-heavy`。
- [scripts/docfabric-backup.sh](scripts/docfabric-backup.sh) 与 [BACKUP-RESTORE.md](BACKUP-RESTORE.md) — **三件套一致性备份、校验与灾备恢复编排（P8-T039）**；纯 Bash 脚本对接 `docfabric-worker` 内置 `object-backup` / `object-restore` / `backup-verify` / `rebuild-search` 子命令，支持 `compose` 与 `direct` 双模式，Runbook 含停写窗口、RPO/RTO 建议与演练步骤。
- [pgbouncer/pgbouncer.ini.example](pgbouncer/pgbouncer.ini.example) — PgBouncer Transaction Pooling 参考配置模板。
- [install.sh](install.sh) — **无源码一键安装/升级脚本**；仅依赖 Docker + Compose v2，自动生成随机密钥 `.env`、初始化 `compose.yaml`、执行迁移、启动全栈与引导首个管理员（`install` / `upgrade` / `bootstrap-admin` / `uninstall` / `status`）。
- [docker/](docker/) — 应用镜像定义：[backend.Dockerfile](docker/backend.Dockerfile)（`server` / `worker` 两个 target，server 内嵌 `/admin` 与内嵌迁移 SQL）与 [site-renderer.Dockerfile](docker/site-renderer.Dockerfile)（多阶段、非 root）。
- [.env.example](.env.example) — 环境变量样例（基础设施 + `apps` profile）。全部为非秘密开发占位值；`deploy/.env`（gitignored）可覆盖，禁止提交真实秘密。
- [postgres/init/01-app-role.sh](postgres/init/01-app-role.sh) — 首次初始化空数据卷时创建最小权限应用角色（登录 + public schema DML）。仅运行一次；重建角色需显式 `down -v`。（`compose.prod.yaml` 改由 `migrate --ensure-app-role` 幂等完成此步。）

## 启动

前置：Docker（含 Compose v2）。全部命令在仓库根目录执行。

```sh
# 1) （可选）生成覆盖文件；跳过则使用 compose 内置的同一组开发默认值
cp deploy/.env.example deploy/.env

# 2) 启动并等待全部健康检查通过
docker compose -f deploy/compose.yaml up -d --wait

# 3) 确认三个服务均 healthy
docker compose -f deploy/compose.yaml ps
```

端口如被占用，在 `deploy/.env` 覆盖 `POSTGRES_HOST_PORT` / `RUSTFS_HOST_PORT` / `MEILISEARCH_HOST_PORT` 后重启。所有端口只绑定 `127.0.0.1`。

## 初始化与迁移约定

- Compose 只提供空数据库与角色。Schema 一律由版本化迁移 runner 建立（单一路径，不在 initdb 中展开迁移）：

  ```sh
  DOCFABRIC_DB_CONTAINER=docfabric-dev-postgres-1 PGDATABASE=docfabric pnpm db:migrate
  ```

  容器内以 `postgres` 超级用户执行（名称固定），与既有 smoke 验证路径一致。

- 应用角色 `docfabric_app` 由 init 脚本在首次初始化时创建，仅授予 public schema 的 DML 权限；迁移建立的表通过 `ALTER DEFAULT PRIVILEGES` 对其可见。
- Meilisearch 的索引由后续阶段的应用代码按需创建；RustFS 的 Asset 桶自 P1-T007 起由 Core server 启动时按需创建（先 HEAD，缺失才 PUT），本栈不预置业务对象。

## 应用连接

应用入口读取同一组值（与 `deploy/.env` 一致；Go 进程按 libpq 约定读取数据库变量，按 AWS SDK 约定读取对象存储变量）：

```sh
PGHOST=127.0.0.1 \
PGPORT=5432 \
PGUSER=docfabric_app \
PGPASSWORD=docfabric-dev-app \
PGDATABASE=docfabric \
AWS_ENDPOINT_URL_S3=http://127.0.0.1:9000 \
AWS_ACCESS_KEY_ID=docfabric \
AWS_SECRET_ACCESS_KEY=docfabric-rustfs-dev \
DOCFABRIC_S3_BUCKET=docfabric \
go run ./cmd/server   # cwd=backend/；/readyz 同时报告 database 与 storage 就绪
```

Worker（`go run ./cmd/worker`）只使用 libpq 变量。Core server 自 P1-T007 起必须配置 RustFS/S3 兼容对象存储（缺失变量或桶不可达均 exit 1 并指明变量/端点），用于不可变 Asset 版本字节；`AWS_ACCESS_KEY_ID`/`AWS_SECRET_ACCESS_KEY` 须与 `RUSTFS_ACCESS_KEY`/`RUSTFS_SECRET_KEY` 一致，端点端口与 `RUSTFS_HOST_PORT` 一致。RustFS 的 `/health` 早于 S3 API 就绪返回 200，server 在配置超时内对 5xx/连接失败做有界重试。Meilisearch 的应用消费方在 Phase 4 接入；当前就绪性通过 `/health` 端点与健康检查验证（均带密钥约定的开发占位值，见 [.env.example](.env.example)）。

## 应用 profile：一条命令拉起三单元（P3-T029）

`--profile apps` 在既有三基础设施之上追加三个应用单元，组成 [ADR-054](../docs/adr/ADR-054-console-embedding-and-deployment-packaging.md) 定义的「三个可启动单元」形态（交付口径见[部署打包 Spec](../docs/design/deployment-packaging-spec.md)）：

| 服务     | 镜像（同一构建上下文）                              | 端口（默认 127.0.0.1）       | 健康检查                                                |
| -------- | --------------------------------------------------- | ---------------------------- | ------------------------------------------------------- |
| server   | `docfabric/docfabric-server:local`（内嵌 `/admin`） | `8080` → `/admin/` `/api/v1` | 二进制自探 `GET /readyz`                                |
| worker   | `docfabric/docfabric-worker:local`                  | 无 HTTP 端口                 | 二进制自探 PostgreSQL（`docfabric-worker healthcheck`） |
| renderer | `docfabric/site-renderer:local`（非 root `node`）   | `4321`                       | 容器内 `fetch http://127.0.0.1:4321/_healthz`           |

三个单元都与基础设施同网（服务名 `postgres` / `rustfs` / `meilisearch` 即内网地址）；`server` 等待基础设施与 `renderer` healthy 后启动，`worker` 等待三个基础设施 healthy。

### 首次启动

```sh
# 1) 生成本地覆盖文件并替换密钥（deploy/.env 已被 gitignore）
cp deploy/.env.example deploy/.env
#    DOCFABRIC_RENDERER_SECRET 可用容器内二进制生成（只写到 stdout，不落盘）：
docker compose -f deploy/compose.yaml --profile apps run --rm --no-deps server gen-secret

# 2) 首次启动：先在空库上完成版本化迁移，再一条命令拉起六服务
#    （server/worker 启动时会校验 public.schema_migrations 是否与内嵌迁移一致，
#     缺失或落后即报错 exit 1；因此首次初始化必须让迁移先于应用执行）
docker compose -f deploy/compose.yaml --profile apps up -d --wait postgres rustfs meilisearch
DOCFABRIC_DB_CONTAINER=docfabric-dev-postgres-1 PGDATABASE=docfabric pnpm db:migrate
docker compose -f deploy/compose.yaml --profile apps up -d --build --wait
docker compose -f deploy/compose.yaml --profile apps ps

# 3) 首个组织管理员（可信运维命令，也可直接用容器内的 docfabric-server bootstrap-admin）
docker compose -f deploy/compose.yaml --profile apps exec server \
  /usr/local/bin/docfabric-server bootstrap-admin \
  --user-id admin --organization-id acme --display-name "Admin" \
  --organization-name "Acme" --email admin@example.com --password '<至少 8 位>'
```

## 无源码一键安装与升级

最终用户在目标主机上**无需下载仓库源码、无需安装 Go / Node.js / pnpm**（仅需 Docker + Compose v2）：

```sh
# 一键安装（自动拉取预构建镜像、生成随机密钥 .env、执行迁移建表并引导管理员）
curl -fsSL https://raw.githubusercontent.com/jacktea/DocFabric/main/deploy/install.sh | bash

# 后续无源码升级（拉取新镜像，Compose 自动先跑 migrate 完成前向 DDL 再重启应用）
curl -fsSL https://raw.githubusercontent.com/jacktea/DocFabric/main/deploy/install.sh | bash -s -- upgrade
# 或直接在安装目录执行：cd docfabric && docker compose pull && docker compose up -d --wait
```

- `docfabric-server`（以及 `docfabric-worker`）已内嵌 `backend/migrations/` 的有序 SQL 与 SHA-256 校验清单：
  - 正常启动时执行**只读 Schema 版本校验**，若未初始化或版本落后，立即输出明确错误并 `exit 1`。
  - 一次性 `migrate` 服务（`docfabric-server migrate --ensure-app-role`）在 `server` / `worker` 启动前以高权限角色幂等执行建表/前向增量迁移并授予最小权限应用角色 `docfabric_app`；常驻 `server` / `worker` 仍仅持 DML 权限。
  - 若使用单机极简场景（DB 账号自身具备 DDL 权限），可显式设置 `DOCFABRIC_AUTO_MIGRATE=true` 让 `server` 启动时自动执行内嵌迁移（默认 `false`）。

浏览器打开 `http://localhost:8080/admin/`（server 内嵌管理端），登录后即可建站、配置来源、构建激活，并从「访问真实站点 ↗」打开 `http://localhost:4321/s/<slug>`。

- 首次初始化的顺序是 **基础设施 → 迁移 → 应用**；schema 建立后，日常/重启只需 `docker compose -f deploy/compose.yaml --profile apps up -d --wait` 一条命令（六服务全部 healthy）。
- **局域网访问**：默认所有端口只绑 `127.0.0.1`（保守姿态，公网 VM 安全）。交互式安装会询问「是否允许局域网设备访问」，确认后自动设 `DOCFABRIC_APPS_BIND=0.0.0.0`、把 `DOCFABRIC_RENDERER_PUBLIC_URL` 推导为本机局域网 IP，并因 http 非 localhost 自动关闭会话 cookie 的 Secure 标记；显式 `--bind` / `--public-url` 不会被覆盖。非交互（`--yes` / 管道）安装保持环回默认，安装结束会打印「仅本机可访问」提示及改法。注意 `DOCFABRIC_APPS_BIND` 同时管控 server(8080) 与 renderer(4321)，设为 `0.0.0.0` 时管理端也对局域网开放。
- 迁移与首个管理员是**显式**步骤：`/readyz` 只报告数据库与对象存储连通性，不代表 schema 已迁移或已有管理员。
- `DOCFABRIC_RENDERER_PUBLIC_URL`（`deploy/.env`）必须等于浏览器实际访问 renderer 的 origin（含端口）；托管入口按 Host 精确匹配，改端口/域名时必须同时改它并重新 `up -d`。
- `DOCFABRIC_RENDERER_INTERNAL_URL` 固定为 `http://renderer:4321`，走容器网络；因此生产默认 `DOCFABRIC_RENDERER_ALLOW_LOOPBACK=false` 不需要放开环回。把它改成 `http://127.0.0.1:4321` 会被 SSRF 守卫拒绝（这正是该守卫的正例场景）。

### 高并发水平扩展拓扑（PgBouncer + 多副本 + 快慢 Worker，P8-T033）

面向百人～千人级并发编辑部署，可将 [compose.scale.yaml](compose.scale.yaml) 叠置于 [compose.prod.yaml](compose.prod.yaml) 之上启动：

```sh
docker compose -f compose.prod.yaml -f compose.scale.yaml up -d --wait
```

- **事务级连接池（PgBouncer）**：`pgbouncer` 运行在 `transaction` 模式（`MAX_PREPARED_STATEMENTS=0`）；多副本 `server` 与 `worker-projection` 经 `pgbouncer:6432` 接入，启用 `DOCFABRIC_DB_POOL_MODE=transaction` 与 `DOCFABRIC_DB_QUERY_EXEC_MODE=cache_describe`（自动剔除 `statement_timeout` 等启动参数，改由角色级 `ALTER ROLE` 与 PgBouncer 超时控制，参考 [pgbouncer.ini.example](pgbouncer/pgbouncer.ini.example)）。
- **快慢 Worker 隔离**：`worker-projection`（`DOCFABRIC_WORKER_ROLES=projection`，无需 S3 凭证）专责管理/读者搜索投影与 `admin_chunk_projection_queue` 延迟入队；`worker-heavy`（`DOCFABRIC_WORKER_ROLES=heavy`，直连 `postgres:5432` `session` 模式）专责 Publication 构建、Typst PDF/ZIP 导出、AI 作业/向量重试、Webhook 与周期清理。
- **连接预算、事件表时间分区与只读副本运维规范**：详见 [高并发多副本部署与数据库治理基线](../docs/development/high-concurrency-deployment.md)。

### 升级停机窗口（`0004` → `0017`）

- 迁移运行器把**全部待应用迁移放在同一个事务**（`docfabric-server migrate` / `scripts/db-migrate.mjs`），迁移文件内禁止事务控制；`CREATE INDEX CONCURRENTLY` 与分批回填因此都不适用于既有迁移。从已发布的 `v1.0.6`（`0004`）基线升级到当前 `0017`（其中 `0007` 为表结构扩展与索引构建，`0010` 新增轻量幂等索引与 `object_cleanup_tombstones` 清理墓碑表，`0012`～`0016` 新增向量延迟队列、摘要列与轻触发器、原生包/DOCX 导出作业及导航上限调整，`0017` 物理删除已停用的 17 张 `*_list_snapshots` 表）时，`documents` 与 `document_working_copies` 从 `0007` 各自的 `ALTER TABLE` 起被排他锁住直到提交，其余建索引的表在 `CREATE INDEX` 期间阻塞写。
- 实测（2026-12-13，PG 17.2，正文平均 6.5KB）：约 960 万行 / 5.26GB / 10 万文档的库单事务升级 **51.1 秒**（其中 `0007` 48.2 秒，WAL 约 480MB）；约 192 万行 / 2 万文档的库 **6.0 秒**（WAL 约 96MB）。保守按「每 10 万文档约 1 分钟」估算停机窗口，并预留迁移前的长事务等待时间。
- 升级期间旧实例若仍在服务，文档读/草稿写会在其 `lock_timeout`（默认 10 秒）后被取消（`55P03`），其它表读 P99 约 20ms。因此**升级必须显式停机**，不要让 `migrate` 与旧 `server`/`worker` 并行：

```sh
cd <install-dir>
docker compose pull
docker compose stop server worker          # 停止旧实例，避免请求落在迁移窗口
docker compose up -d migrate --wait        # 一次性 migrate 完成前向 DDL
docker compose up -d --wait                # 启动新版本 server / worker / renderer
```

- 迁移前确认没有长事务（长读事务会持 `documents` 的共享锁，使 `ALTER TABLE` 排队，并让排队期间新到的普通读也被阻塞）；迁移失败会整体回滚且库保持升级前的版本（实测 `lock_timeout=5s` 时 5.0 秒干净回滚、`schema_migrations` 保持不变、无列/索引残留），可修复原因后重试。升级前请备份数据库并确认 WAL 磁盘余量（10 万文档规模约需 0.5GB WAL）。

### 发布与镜像构建前检查单

在本地直接构建/运行 `docfabric-server`、打包发行二进制或准备发布分支前，请逐项核对：

1. **刷新内嵌管理控制台（`pnpm console:embed`）**：
   - `backend/internal/console/dist/` 处于 `.gitignore`；仅执行 `pnpm build` 或 `go build ./...` **不会**自动检测并更新 `docfabric-server` 内嵌的 `/admin` 前端资产。
   - 每当修改 `apps/admin-web` 或 `packages/*` 后，构建服务端或验证 `/admin/` 前必须显式执行：
     ```sh
     pnpm console:embed
     ```
     该命令会构建 `@docfabric/admin-web`（base `/admin/`）、同步资产到 `backend/internal/console/dist/` 并执行 `go build ./...` 校验嵌入编译。
2. **确认迁移序与停机窗口**：仅允许前向增量迁移（不得修改 `0001`～`0017` 已发布校验和）；包含 `0007` 的存量升级需遵循上方「停止旧实例 → `migrate` → 启动新版本」顺序并预留 WAL 空间与停机窗口。
3. **验证代理与密钥配置**：确认已配置非泛化私网的 `DOCFABRIC_TRUSTED_PROXIES`、`DOCFABRIC_OIDC_SECRET_KEY`（32 字节 hex）与 `DOCFABRIC_RENDERER_SECRET`，且不暴露直连渲染器端口（见下节）。
4. **本地验证发布镜像可构建（构建期自检，P3-T083）**：发布前至少本地构建一次 `docfabric-site-renderer` 镜像，确认 Dockerfile `runtime-deps` 阶段在 `pnpm deploy --prod` 之后的裁剪与自检通过；`scripts/renderer-runtime-deps.mjs prune --external sharp` 裁掉不可达依赖，`smoke` 会实际启动裁剪后的 `dist/server/entry.mjs` 并断言 `/_healthz` 与未知站点 fail-closed `404`，任一步失败都会让镜像构建失败（Release 流水线构建同一 Dockerfile，主分支 CI 不常驻构建镜像，因此这一步是发布前必做门禁）：
   ```sh
   # 当前宿主架构（本机为 arm64）
   docker build -f deploy/docker/site-renderer.Dockerfile -t docfabric/site-renderer:release-check .
   docker image inspect docfabric/site-renderer:release-check \
     --format '{{.Config.User}} {{.Size}}'

   # 交叉验证 linux/amd64（需要 buildx + QEMU）
   docker buildx build --platform linux/amd64 --load \
     -f deploy/docker/site-renderer.Dockerfile \
     -t docfabric/site-renderer:release-check-amd64 .
   docker image inspect docfabric/site-renderer:release-check-amd64 \
     --format '{{.Config.User}} {{.Size}}'
   ```
   - 期望 `User` 为 `node`（非 root）；体积按 `docker image inspect .Size`（解压后，十进制 MB = bytes / 1,000,000）与 [P3-T082 证据](../docs/issues/evidence/P3-T082.md) / [P3-T084 证据](../docs/issues/evidence/P3-T084.md) 基线核对：site-renderer Astro 7 基线 **arm64 258.0 MB（258,028,994 B）/ amd64 238.4 MB（238,433,885 B）**（较 P3-T082 Astro 5 基线 257.0 MB / 237.4 MB 均仅 +1.06 MB）。体积明显上涨或构建日志缺少 `renderer-runtime-deps: smoke ok` 时先排查层变化，再继续发布。
   - Release 流水线（`.github/workflows/release-images.yml`）构建并推送三个镜像（server / worker / site-renderer）后，会把每个镜像 `linux/amd64` / `linux/arm64` 的解压体积与压缩 manifest 体积写入该次运行的 Job Summary，发布后可直接与本次本地核对值对照。可选的 `RENDERER_IMAGE_MAX_MB` repo variable（默认未设置）启用后会在 `docfabric-site-renderer` 解压体积超阈值时发出 non-blocking `::warning::` 与 Summary 提示（不阻断发布）。
5. **全仓根门禁**：确认 `pnpm toolchain:check && pnpm validate-contracts && pnpm codegen:check && pnpm db:smoke && pnpm db:constraints && pnpm worker:smoke && pnpm lint && pnpm test && pnpm build && pnpm core:integration` 全部通过（退出码 `0`）。

### renderer 转发 IP 的信任前提

- `server` 与 `site-renderer` 都从 `X-Forwarded-For` 推导客户端 IP。Astro standalone 下 `clientAddress` 本身来自 `X-Forwarded-For` 首跳，应用层**拿不到套接字对端**，无法自行识别“绕过代理直连”的请求。
- 因此 renderer 端口（默认 `4321`）只能经可信反向代理访问；反代必须**追加或覆盖** `X-Forwarded-For`，不得原样透传客户端自带的头。
- 配置 `DOCFABRIC_TRUSTED_PROXIES`（逗号分隔 IP/CIDR，server 与 renderer 同一变量）：配置后解析器自右向左跳过可信代理，取最右侧首个不可信 hop；未配置时带有 `X-Forwarded-For` 的请求一律不采信该头（客户端 IP 记为空）。把过宽网段（如整个私网）列入可信代理、或不设反代直接暴露 renderer 端口，都会让限流、匿名会话与审计看到的客户端 IP 可被伪造。
- 不用自定义 Node 启动器注入真实对端来替代上述约束：那需要替换 Astro standalone 的启动方式（独立设计变更），当前以“renderer 只能经可信反代访问且反代追加/覆盖 XFF”的部署前提代替。
- `DOCFABRIC_RENDERER_SECRET` 同一个值注入 server 与 renderer 两端；轮换 = 同时改两端并重新部署（ADR-054 不做在线轮换/界面配置）。
- 干净的离线验收脚本：`node scripts/compose-apps-e2e.mjs`（见 [P3-T029 证据](../docs/issues/evidence/P3-T029.md)），它用独立 compose 项目名与宿主端口，不触碰默认开发栈的数据卷。
- **卸载与重装**：`install.sh uninstall` 只停删容器/网络，命名数据卷**保留**（同目录重装即复用旧数据）；`uninstall --purge-data` 连数据卷一起删（不可逆，交互终端需确认，脚本须加 `--yes`）。彻底从零重装：`install.sh uninstall --dir <dir> --purge-data` → `rm -rf <dir>` → 重新 `install`。

### 拓扑与反向代理

- **拓扑 A（单域名同源）**：前置反代（Caddy/Nginx/Traefik 等，不在本目录）终止 TLS，把 `/admin`、`/api/v1` 与站点路径转发到 `127.0.0.1:8080` / `127.0.0.1:4321`；`DOCFABRIC_RENDERER_PUBLIC_URL` 用该公网 origin。
- **拓扑 B（多品牌独立域名）**：反代必须保留浏览器原始 `Host` 转发到 renderer，并把各域名的 `DOCFABRIC_RENDERER_PUBLIC_URL` 对应的 `(Host, path)` 与站点入口对齐；HTTPS 终止、DNS 与证书仍归前置反代。
- 端口默认只绑定 `127.0.0.1`。需要直接从网络访问时用 `DOCFABRIC_APPS_BIND=0.0.0.0`（同时确认主机防火墙），并在前面补 HTTPS。

`stop` / `down` 对应用与基础设施一视同仁：只停/删容器，命名卷保留；`down -v` 仍是唯一破坏性清卷入口，仅限人工显式执行。应用层没有独立持久化：renderer 的 `/_pub` 物化缓存写在容器 `/tmp`（可随时重建），业务数据全部在 PostgreSQL / RustFS。

## docfabric CLI 制品与部署内下载（P3-T077 / ADR-076）

- `docfabric-server` 镜像内置 `linux` / `macOS` / `Windows` × `amd64` / `arm64` 六个 `docfabric` 静态二进制与 `VERSION`（`/opt/docfabric/cli`，未压缩约 42 MB），由 `scripts/cli-dist.sh` 产出，与 GitHub Release 附件同版本。
- 下载入口：管理端「API 令牌」页「docfabric CLI 下载」区块，以及两处 MCP stdio 指引内的同款列表。API 为 `GET /api/v1/cli/downloads`（清单）与 `GET /api/v1/cli/downloads/{fileName}`（原始字节），任意已认证主体可读（含 `read_only` 令牌），未知文件名掩码 `404`，响应统一 `Cache-Control: no-store`。
- 下载后先核对区块展示的 SHA-256（可从 Release 的 `SHA256SUMS` 交叉验证），再 `chmod +x` 安装到 PATH。
- 可选环境变量 `DOCFABRIC_CLI_DIST_DIR`（默认 `/opt/docfabric/cli`）可覆盖目录，便于用卷挂载替换制品；目录缺失（例如从源码构建的 server）时清单返回 `available: false`、下载返回 `404`，绝不阻止启动。

## 停止与数据生命周期

| 命令                                            | 容器/网络 | 数据卷   |
| ----------------------------------------------- | --------- | -------- |
| `docker compose -f deploy/compose.yaml stop`    | 停止保留  | 保留     |
| `docker compose -f deploy/compose.yaml down`    | 删除重建  | **保留** |
| `docker compose -f deploy/compose.yaml down -v` | 删除      | **删除** |

- 常规启停只使用 `stop` / `down`：两者都不删除数据，命名卷 `docfabric-dev_pgdata` / `_rustfsdata` / `_rustfslogs` / `_meilidata` 在 `down` 后保留，`up` 自动复用。
- `down -v` 是唯一的破坏性重置入口，**仅限人工显式执行**；任何脚本/任务不得运行它。执行后 init 脚本会在下一次 `up` 对空卷重新运行。
- 项目名 `docfabric-dev` 与仓库内 smoke 使用的随机一次性容器、其他项目的容器/卷完全隔离；`down` 不会触碰非本栈数据。

## 排障

- `docker compose -f deploy/compose.yaml logs <service>` 查看单个服务日志；健康检查命令见 compose.yaml（PostgreSQL `pg_isready`，RustFS/Meilisearch `curl /health`）。
- Meilisearch `MEILI_ENV=development` 且禁用分析；`/health` 恒为公开，其余端点需 `MEILI_MASTER_KEY`（样例为开发占位值，生产模式强制 ≥16 字节密钥）。
- RustFS 使用 `RUSTFS_ACCESS_KEY` / `RUSTFS_SECRET_KEY` 认证；本栈固定 path-style S3 访问（`RUSTFS_SERVER_DOMAINS` 未设置）。1.0.3 镜像的控制台旗标不生效（见上），需图形界面时用任意 S3 兼容客户端（如 `mc`、S3 Browser）指向 `http://127.0.0.1:9000`。

### P3-T006 Worker storage and candidates

The Worker now reads the same AWS endpoint/region/credentials and
DOCFABRIC_S3_BUCKET/PREFIX/TIMEOUT as Core (export the existing root `.env`
before `go run ./backend/cmd/worker`, or run `go run ./cmd/worker` from backend).
No new credentials or external model are needed. The running Core creates/checks
the shared bucket. Worker consumes only admitted Publication build events; other
Core event kinds retain retry/dead-letter behavior. Missing/corrupt resource bytes
and failed artifact writes become retained failed candidates. Database delivery
failures use Outbox retry. Successful candidates wait for a later explicit
activation; S3 orphan cleanup after crashed uploads remains future retention work.

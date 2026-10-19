# 本地开发基础设施（Docker Compose）

由 [P0-T018](../docs/issues/phase-0/P0-T018.md) 交付。三个服务，不多不少：

| 服务        | 镜像（按 digest 固定）                                                                | 版本    | 127.0.0.1 端口                 | 用途             |
| ----------- | ------------------------------------------------------------------------------------- | ------- | ------------------------------ | ---------------- |
| PostgreSQL  | `postgres@sha256:3267c5…`（与 `backend/migrations/manifest.json` 同一 digest）          | 17.2    | 5432                           | 业务真源         |
| RustFS      | `rustfs/rustfs@sha256:9ca955…`                                                         | 1.0.3   | 9000（S3 API）                 | S3 兼容对象存储  |
| Meilisearch | `getmeili/meilisearch@sha256:ff5466…`                                                  | v1.55.0 | 7700                           | 可重建搜索投影   |

已知限制：RustFS 1.0.3 镜像接受 `--console-enable` / `RUSTFS_CONSOLE_ENABLE` 但实际不启动 Web 控制台（实测 9001 与 9000 同为 S3 API），本栈因此只发布 9000；镜像升级时再评估控制台。

- 2026-10-19 人工决定：本地基础设施以 RustFS（S3 兼容）替代 MinIO；S3 兼容边界不变，生产仍为 S3 兼容对象存储（ADR-002 已注记）。
- 非目标：Redis/Kafka（Phase 0 不引入）、生产部署、实际发布或额外服务。本目录不是生产部署配置。

## 文件

- [compose.yaml](compose.yaml) — 项目名固定 `docfabric-dev`；镜像、端口、卷、健康检查与环境变量约定。
- [.env.example](.env.example) — 环境变量样例。全部为非秘密开发占位值；`deploy/.env`（gitignored）可覆盖，禁止提交真实秘密。
- [postgres/init/01-app-role.sh](postgres/init/01-app-role.sh) — 首次初始化空数据卷时创建最小权限应用角色（登录 + public schema DML）。仅运行一次；重建角色需显式 `down -v`。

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
- Meilisearch / RustFS 的索引与桶由后续阶段的应用代码按需创建，本栈不预置业务对象。

## 应用连接

应用入口读取同一组值（与 `deploy/.env` 一致；Go 进程按 libpq 约定读取环境变量）：

```sh
PGHOST=127.0.0.1 \
PGPORT=5432 \
PGUSER=docfabric_app \
PGPASSWORD=docfabric-dev-app \
PGDATABASE=docfabric \
go run ./cmd/server   # cwd=backend/；/healthz、/readyz 就绪即连接成功
```

Worker（`go run ./cmd/worker`）使用相同的 libpq 变量。Meilisearch 与 RustFS 的应用消费方在后续阶段接入；当前就绪性通过 `/health` 端点与健康检查验证（均带密钥约定的开发占位值，见 [.env.example](.env.example)）。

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

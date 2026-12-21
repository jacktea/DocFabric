# 本地开发工作流

本文从根 README 迁出。目标是新开发者克隆仓库后，只依赖仓库内文档即可完成从环境准备到全部入口启动、健康检查与退出；无需阅读任何聊天记录。除注明 cwd 外，全部命令在仓库根目录执行。

仓库结构、技术选型与应用入口边界见[仓库结构与技术栈](./workspace.md)；自托管部署（一键安装、生产 compose、反代拓扑、升级停机窗口）见 [deploy/README.md](../../deploy/README.md)，本文不重复。

当前四个入口的边界：Core Server 实现正式 OpenAPI 契约的业务操作与事务变更 producer（契约版本与操作数以 [api/openapi.yaml](../../api/openapi.yaml) 为准，含匿名公开 Reader 读取操作）；Outbox Worker 选择性消费发布构建、搜索投影等业务事件，业务事件真实失败/重试/死信；Admin Web 模块默认读取真实 Core（离线演示显式开启）；Site Renderer 默认是单个无状态多站点服务端：只需 `DOCFABRIC_CORE_URL` 与 `DOCFABRIC_RENDERER_SECRET`，按请求解析站点与主入口，服务全部公开与受限站点，并在后台激活/回滚/停用后自动切换（无需逐站 `SITE_ID`、无需重启或重建）。本工作流验证入口启动、健康与退出，业务验证另见各 Issue 的真实集成证据。

## 1. 前置工具

| 工具                | 固定版本 | 版本来源                            |
| ------------------- | -------- | ----------------------------------- |
| Go                  | 1.27.5   | 根 `.go-version`                    |
| Node                | 24.12.0  | 根 `.node-version`                  |
| pnpm                | 12.21.0  | 根 `package.json#packageManager`    |
| Docker + Compose v2 | 任意近期 | `docker compose version` 可执行即可 |

安装方法见[工具链说明](./toolchain.md)。Docker 仅第 3 步与 smoke 需要；不使用 Docker 时对应步骤如实标记为未验证。

## 2. 安装依赖并核对工具链

```sh
pnpm install --frozen-lockfile
pnpm toolchain:check
```

## 3. 启动本地基础设施（PostgreSQL / RustFS / Meilisearch）

```sh
docker compose -f deploy/compose.yaml up -d --wait
docker compose -f deploy/compose.yaml ps   # 三个服务均应 healthy
```

- 端口默认仅绑定 `127.0.0.1`：PostgreSQL 5432、RustFS（S3 API）9000、Meilisearch 7700。
- 宿主端口被占用时：`cp deploy/.env.example deploy/.env`，覆盖对应 `*_HOST_PORT` 后重新 `up`；细节、停止与数据卷约定见 [deploy/README.md](../../deploy/README.md)。

## 4. 初始化数据库 Schema（版本化迁移）

```sh
DOCFABRIC_DB_CONTAINER=docfabric-dev-postgres-1 PGDATABASE=docfabric pnpm db:migrate
```

在 Compose 容器内以 `postgres` 超级用户建立全部版本化迁移；重复执行为无操作（no-op），可安全重跑。

## 5. 配置应用进程环境变量

```sh
cp .env.example .env        # 然后按需调整；.env 已被 gitignore，不得提交
set -a && . ./.env && set +a
```

- 根 [.env.example](../../.env.example) 是 **Go 应用进程**（server/worker）与站点渲染进程的输入样例；基础设施容器自身的变量在 [deploy/.env.example](../../deploy/.env.example)。两处必须一致，尤其 `PGPORT` 必须等于 `deploy/.env` 的 `POSTGRES_HOST_PORT`（默认 5432），`AWS_ACCESS_KEY_ID`/`AWS_SECRET_ACCESS_KEY` 必须等于 `RUSTFS_ACCESS_KEY`/`RUSTFS_SECRET_KEY`，`AWS_ENDPOINT_URL_S3` 端口等于 `RUSTFS_HOST_PORT`（默认 9000）。
- Go 进程**不会**解析 `.env` 文件，必须先 source（或逐变量传入）；server 必填 `PGHOST`/`PGUSER`/`PGDATABASE` 与 `AWS_ENDPOINT_URL_S3`/`AWS_ACCESS_KEY_ID`/`AWS_SECRET_ACCESS_KEY`/`DOCFABRIC_S3_BUCKET`（Asset 桶启动时按需创建）；worker 必填数据库变量与 `DOCFABRIC_MEILISEARCH_URL`/`DOCFABRIC_MEILISEARCH_API_KEY`；缺失/空白即 exit 1 并点名变量。
- 默认 Renderer 工作流另有五项（模板已给开发默认值）：`DOCFABRIC_RENDERER_PUBLIC_URL`（如 `http://localhost:4321`）、`DOCFABRIC_RENDERER_INTERNAL_URL`（Core 探活与失效推送用的内网地址，如 `http://127.0.0.1:4321`）、`DOCFABRIC_RENDERER_SECRET`（≥16 字符的共享内部令牌，Core 与 Renderer 必须一致）、`DOCFABRIC_RENDERER_ALLOW_LOOPBACK=true`（仅本地允许环回目标）以及 `DOCFABRIC_CORE_URL`（仅 Renderer 读取，指向 Core API 基址）。Core 启动时按 `PUBLIC_URL` 为组织自动引导/同步默认 `SiteRuntime`；`ROUTING_MODE` 默认 `path`（`{publicBaseUrl}/s/{slug}`），可选 `subdomain`。未配置这些变量时 Core 不引导运行时，Renderer 也无法进入多站点模式。

## 6. 启动应用入口（每个入口一个终端）

Go 进程先编译为二进制再运行（`bin/` 已被 gitignore；`go run` 不转发 SIGTERM，脚本化启停验证请使用二进制，见故障定位）：

```sh
cd backend
go build -o bin/docfabric-server ./cmd/server
go build -o bin/docfabric-worker ./cmd/worker
cd ..
```

| 入口          | cwd        | 命令                                | 地址/端口               | 预期                                                                                                                                                    |
| ------------- | ---------- | ----------------------------------- | ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Core Server   | `backend/` | `./bin/docfabric-server`            | `127.0.0.1:8080`        | `/healthz` 200（存活）；`/readyz` 实测数据库与对象存储；`/api/v1` 正式契约操作已实现                                                                    |
| Outbox Worker | `backend/` | `./bin/docfabric-worker`            | 无 HTTP 端口            | JSON 日志显示数据库连接与领取循环启动；`outbox.probe` 保留，业务事件按类型选择性消费                                                                    |
| Admin Web     | 仓库根     | `pnpm --dir apps/admin-web dev`     | `http://127.0.0.1:5173` | Vite dev server；默认读取真实 Core，离线演示需显式开启                                                                                                  |
| Site Renderer | 仓库根     | `pnpm --dir apps/site-renderer dev` | `http://localhost:4321` | Astro dev server；默认无状态多站点运行时，一个进程服务全部站点，启动只需 `DOCFABRIC_CORE_URL` + `DOCFABRIC_RENDERER_SECRET`（无需 `DOCFABRIC_SITE_ID`） |

健康与页面检查：

```sh
curl -fsS http://127.0.0.1:8080/healthz
curl -fsS http://127.0.0.1:8080/readyz      # {"status":"ready","database":"up"} 即数据库连通
curl -fsS http://127.0.0.1:5173 >/dev/null && echo admin-web ok
curl -fsS http://localhost:4321/_healthz    # {"status":"ok","mode":"multi-site",...} 即渲染器就绪
```

管理端与 Renderer 的正确使用顺序：在 Admin Web 新建站点、配置来源并构建激活后，点击页面上的「访问真实站点 ↗」，即打开该站点主入口 `http://localhost:4321/s/<site-slug>`；同一个 Renderer 进程同时服务其它站点（包括受限站点），无需为每个站点复制环境变量、另起进程或重建。

注意：Astro dev 默认只绑定 IPv6 回环（`[::1]:4321`），用 `localhost` 访问；`http://127.0.0.1:4321` 会连接失败，需要时可用 `pnpm --dir apps/site-renderer dev --host 127.0.0.1` 指定（不要加 `--`，pnpm 会吞掉该参数）。若使用 `dev --host 127.0.0.1`，需同步把 `DOCFABRIC_RENDERER_PUBLIC_URL` 改为 `http://127.0.0.1:4321` 并重建默认入口，因为托管入口按 Host 精确匹配。

浏览器可打开两个前端 URL 查看；Admin Web 默认连接真实 Core、离线演示为显式入口；Renderer 默认服务真实已激活发布，离线 AirPLM 演示需显式 `DOCFABRIC_RENDERER_MODE=fixture`。首次 Go 编译与 `astro dev` 首次内容同步需要等待数秒属正常。

## 7. smoke 验证（可选；需 Docker，使用一次性容器，与第 3 步的栈互不影响）

```sh
pnpm db:smoke          # 迁移在真实隔离 PostgreSQL 17.2 空库执行
pnpm db:constraints    # 数据约束正反例（空库 + 升级库双路径）
pnpm server:smoke      # 真实 server 二进制：health/未认证 401 分流/SIGTERM 优雅退出/零残留连接
pnpm worker:smoke      # 真实 worker 二进制：领取/重试/死信/并发恰好一次/优雅退出
```

根级脚本职责速览：`pnpm format` 负责格式化；lint 保留 checkJs/noEmit、Go 格式/vet 与逐包检查；test 包含合同、双端共享矩阵和实际 TS client → Go strict HTTP fixture 验证；validate-contracts 检查正式 Schema、资源、OpenAPI/协议并重新生成比较字节；build 真实执行 TS 子包编译与 `go build ./...`；`pnpm codegen` 更新生成物，`pnpm codegen:check` 只比较。这些 smoke 只验证入口与基础设施行为，不证明业务授权、事务并发、持久化幂等或发布；新增内容缺少检查配置仍失败。Go 运行时固定 1.27.5，语言最低要求为 1.27.0。

## 8. 停止与退出

- server/worker `Ctrl+C`（SIGINT/SIGTERM）：优雅排水并关闭连接池，**退出码 0**（日志出现 `shutdown complete`）。
- 前端两个 dev 进程 `Ctrl+C`：dev server 由信号终止，shell 显示 130/143 属正常，不是错误；进程与端口随之释放（pnpm 会向 vite/astro 子进程转发信号，无遗留）。
- 基础设施：`docker compose -f deploy/compose.yaml stop`（或 `down`）——两者都**保留**数据卷，下次 `up` 复用；`down -v` 是唯一破坏性清卷入口，仅限人工显式执行，任何脚本不得运行。

## 9. 故障定位

- **`go run` 与信号**：`go run` 不把 SIGTERM 转发给子进程——终止 `go run` 包装进程会遗留真实服务进程继续占端口。交互终端的 `Ctrl+C`（SIGINT 到整个前台进程组）可以正常停止；脚本化/精确退出码验证一律使用第 6 步编译出的二进制。
- **端口被占用**（server 8080、Vite 5173、Astro 4321 或基础设施端口）：基础设施端口按第 3 步在 `deploy/.env` 覆盖，并同步修改 `.env` 的 `PGPORT`；server 地址经 `DOCFABRIC_SERVER_ADDR` 覆盖（如 `127.0.0.1:8081`），改后同步 curl 目标；Astro 的访问地址用 `localhost`（见第 6 步注意事项）；遗留进程用 `lsof -i :8080` 定位后终止。
- **服务不健康**：`docker compose -f deploy/compose.yaml logs <service>`；健康检查命令见 `deploy/compose.yaml`。
- **server/worker 启动即 exit 1**：日志点名缺失或非法变量（必填 `PGHOST`/`PGUSER`/`PGDATABASE`；`PGPORT` 须为 1–65535 数字；server 另需 `AWS_ENDPOINT_URL_S3`/`AWS_ACCESS_KEY_ID`/`AWS_SECRET_ACCESS_KEY`/`DOCFABRIC_S3_BUCKET`，worker 另需 `DOCFABRIC_MEILISEARCH_URL`/`DOCFABRIC_MEILISEARCH_API_KEY`）；数据库或对象存储不可达同样 exit 1（后者点名端点与桶），先确认第 3 步三服务 healthy、第 4 步迁移已执行、`PGPORT`/对象存储变量与 `deploy/.env` 一致。
- **`/readyz` 非 200**：`{"status":"unavailable"}` 时按 `database`/`storage` 字段与日志中的错误排查连接参数。
- **工具链版本不符**：`pnpm toolchain:check` 点名偏差项，按[工具链说明](./toolchain.md)安装固定版本。
- **Meilisearch / RustFS**：Meilisearch 本地就绪性只经 Compose 健康检查验证（除 `/health` 外需开发密钥），应用消费方为搜索投影与读者搜索；RustFS 由 Core server 消费（Asset 版本字节），其 `/health` 早于 S3 API 就绪，server 启动会在超时内重试。

## 生产构建：内嵌管理端 `/admin`（P3-T028）

`docfabric-server` 可以把 admin-web 生产产物经 `go:embed` 编进二进制，直接在 `/admin/` 同源托管（决策与否决记录见 [ADR-054](../adr/ADR-054-console-embedding-and-deployment-packaging.md)）。自托管部署因此不再需要为「同源 `/api/v1`」单独编写反代规则。

```sh
pnpm --dir apps/admin-web lint && pnpm --dir apps/admin-web test   # 前端回归（默认构建仍是根 base）
pnpm console:embed                                                # /admin/ base 构建 → 同步后端 embed 目录 → go build ./...
```

- `pnpm console:embed` 串联「`pnpm --dir apps/admin-web build`（注入 `DOCFABRIC_ADMIN_BASE=/admin/`）→ 同步 `backend/internal/console/dist/` → `cd backend && go build ./...`」；`--skip-go` 只刷新产物。生成内容不入库，仓库仅提交 `backend/internal/console/dist/.gitignore` 标记。
- 未执行前端构建时裸 `go build ./...` 仍通过；此时 `GET /admin/` 返回「管理端产物未嵌入」占位页，提示运行 `pnpm console:embed`。
- 内嵌后启动 `./bin/docfabric-server`，浏览器直接打开 `http://127.0.0.1:8080/admin/`：未登录跳登录页，登录、保存、幂等创建等写请求与 `/api/v1` 同源，不再需要 Vite dev server。`DOCFABRIC_CONSOLE_ORIGINS` 仍只用于额外放行外部托管前端源（如 dev server 5173）；同源 `/admin` 请求始终放行。
- 缓存口径：`/admin/assets/` 下内容哈希资源为 `Cache-Control: public, max-age=31536000, immutable`（配内容 ETag，可 304），`index.html` 与未知路径的 SPA fallback 为 `no-store`；`/admin` 303 到 `/admin/`。
- 独立静态托管（拓扑 B，`admin.<domain>` 反代 `apps/admin-web/dist`）继续可用：默认 `pnpm --dir apps/admin-web build` 产物仍是根 base，与 embed 构建互不影响，dev server（5173）体验不变。
- 发布镜像内的管理端产物在镜像构建阶段注入（server 镜像构建时执行 `pnpm console:embed --skip-go`），因此自托管不依赖宿主机上 gitignored 的 `backend/internal/console/dist`；完整部署流程见 [deploy/README.md](../../deploy/README.md)。

# DocFabric CLI 与 CI/CD 集成

- Status: **P3-E13**（Go CLI 与 CI/CD 集成）
- ADR: [ADR-070](../adr/ADR-070-go-cli-and-ci-integration.md)
- Spec: [cli-and-ci-spec.md](../design/cli-and-ci-spec.md)
- Plan: [cli-and-ci-plan.md](../plans/cli-and-ci-plan.md)
- 冻结契约：OpenAPI `0.97.0` / 272 操作；双端 MCP `/mcp/v1`、`/{mountPrefix}/_mcp`

`docfabric` 是仅使用 Go 标准库的单静态二进制，作为 DocFabric Core API 与 MCP 的瘦客户端。它不读取 Git 历史、不创建 PR、不批准/激活/回滚/删除任何内容；所有写操作仍受服务端 API Token 范围与 RBAC 约束。

---

## 1. 构建与安装

```bash
cd backend
CGO_ENABLED=0 go build -trimpath \
  -ldflags "-s -w -X main.version=$(git rev-parse --short HEAD)" \
  -o docfabric ./cmd/docfabric
install -m 0755 docfabric /usr/local/bin/docfabric
docfabric --version
```

- Go 版本：仓库 `.go-version`（当前 `1.25.5`）。
- 无 Node/Python/Git 运行时依赖；可交叉编译 `linux/amd64`、`linux/arm64`、`darwin/arm64` 等。
- 源码入口：`backend/cmd/docfabric`。

### 1.1 预编译制品（部署内下载与 GitHub Release）

- `docfabric-server` 镜像内置全部平台二进制（`/opt/docfabric/cli`）。任意已登录成员可在管理端「API 令牌 → docfabric CLI 下载」直接下载，或调用 `GET /api/v1/cli/downloads`（清单：平台、大小、SHA-256）与 `GET /api/v1/cli/downloads/{fileName}`（原始字节）。
- GitHub Release（`v*` tag）附件提供同版本的同名二进制与 `SHA256SUMS`；镜像内文件与附件由同一脚本、同一版本构建。
- 六个目标：`linux` / `darwin` / `windows` × `amd64` / `arm64`（`CGO_ENABLED=0` 静态链接）。平台矩阵唯一来源为 `scripts/cli-dist.sh <输出目录> [版本]`，CI、Release 与镜像构建共用；脚本固定 `-trimpath -buildvcs=false`，因此带 `.git` 的 CI checkout 与不含 `.git` 的 Docker 构建产出**相同字节**，部署内页面显示的 SHA-256 可直接与 Release 的 `SHA256SUMS` 互验。
- 下载后先核对 SHA-256，再 `chmod +x` 安装为 `docfabric`（Windows 重命名为 `docfabric.exe`）并放入 PATH。

---

## 2. 配置与凭证

### 2.1 优先级

1. 命令行 flag（`--base-url`、`--token-file`、命令参数）；
2. 环境变量（`DOCFABRIC_BASE_URL`、`DOCFABRIC_TOKEN`、`DOCFABRIC_CONFIG`）；
3. 配置文件（默认 `$XDG_CONFIG_HOME/docfabric/config.json` 或 `~/.config/docfabric/config.json`）。

### 2.2 配置文件示例

```json
{
  "baseUrl": "https://docs.example.com",
  "tokenFile": "/run/secrets/docfabric-token",
  "projectId": "prj_...",
  "spaceId": "spc_...",
  "siteId": "sit_...",
  "publicationId": "pub_...",
  "locale": "zh-CN",
  "audience": "Internal",
  "parentNodeId": null,
  "apiSlug": "product-api",
  "apiName": "Product API"
}
```

- 配置文件不接受未知字段；Token 不写入配置文件，只接受 `DOCFABRIC_TOKEN` 或 `tokenFile`。
- `baseUrl` 可写 `https://docs.example.com` 或已含 `/api/v1` 的地址；CLI 自动归一化。
- Token 需要在组织「API 令牌」页创建。CI 建议使用 `read_only` 令牌做预检/只读，`read_write` 令牌仅用于确实需要写草稿的流水线。

### 2.3 退出码

| 退出码 | 含义 |
| ---: | --- |
| `0` | 成功（含候选构建成功；激活仍需人工操作） |
| `1` | 远端/传输/运行时失败；异步任务失败 |
| `2` | 用法、配置或本地文件错误 |
| `3` | 远端校验拒绝（`422`） |
| `4` | 认证/授权失败（`401`/`403`） |
| `5` | 冲突或前置条件失败（`409`/`410`/`412`/`428`） |
| `6` | 异步轮询超时 |

---

## 3. 命令示例

### 3.1 `api push`

```bash
# 只读预检
docfabric api push --file api/openapi.yaml --project prj_123 \
  --slug product-api --preflight-only

# 首次创建身份并导入修订
docfabric api push --file api/openapi.yaml --project prj_123 \
  --slug product-api --name "Product API" --create

# 后续更新（同一身份）
docfabric api push --file api/openapi.yaml --api-definition api_123
```

- 只导入不可变 DefinitionRevision；不创建 Publication、不批准、不激活。
- `--create` 仅在 slug 不存在时创建身份；避免拼写错误静默创建重复身份。

### 3.2 `doc sync`

```bash
# 单篇 Markdown 草稿
docfabric doc sync docs/quickstart.md --space spc_123 \
  --locale zh-CN --audience Internal --title "Quickstart"

# 目录（CLI 确定性打包为 ZIP）
docfabric doc sync docs/ --space spc_123 --locale zh-CN --parent-node fld_123

# 只预览，不写入
docfabric doc sync docs/ --space spc_123 --locale zh-CN --dry-run
```

- 默认两阶段：`previewSpaceImport` → `commitSpaceImport`；单文件同步返回草稿 Document，归档轮询 `TransferJob`。
- 只新增草稿/导入任务；不覆盖、不删除、不镜像、不提审、不批准、不发布。
- 目录打包仅包含 `.md` 与图片，跳过点文件、`.git`、`node_modules`、`dist`、`build`、符号链接；排序与时间戳固定。

### 3.3 `site build`

```bash
# 对最新 Publication 创建候选构建并等待
docfabric site build --site sit_123 --publication latest

# 只创建，不等待
docfabric site build --site sit_123 --publication pub_123 --no-wait
```

- 只创建候选构建；成功仍为 pending activation。
- CLI 不调用激活、回滚、停用或删除接口。

### 3.4 `mcp`

```bash
# 管理侧（Bearer Token 必填）
DOCFABRIC_TOKEN=... docfabric mcp --endpoint https://docs.example.com/mcp/v1

# 公开读者站（无需 Token）
docfabric mcp --endpoint https://docs.example.com/_mcp

# 受限读者站（有权限成员 Token）
DOCFABRIC_TOKEN=... docfabric mcp --endpoint https://docs.example.com/help/_mcp
```

`mcp` 从 stdin 读取 NDJSON JSON-RPC，向 stdout 写响应；日志写 stderr。IDE/桌面 Agent 配置示例：

```json
{
  "mcpServers": {
    "docfabric-admin": {
      "command": "/usr/local/bin/docfabric",
      "args": ["mcp", "--endpoint", "https://docs.example.com/mcp/v1"],
      "env": { "DOCFABRIC_TOKEN": "<YOUR_API_TOKEN>" }
    },
    "docfabric-reader": {
      "command": "/usr/local/bin/docfabric",
      "args": ["mcp", "--endpoint", "https://docs.example.com/_mcp"]
    }
  }
}
```

管理端「API 令牌 → 管理侧 MCP 接入指引」与站点「SEO 与 AI 分发 → 读者侧 MCP 接入」都提供「接入方式」切换：`HTTP 直连（推荐）` 是上面的 `url` + `headers` 形态，`stdio 命令` 是 `command: "docfabric"` + `args: ["mcp", "--endpoint", ...]`（需令牌时用 `env.DOCFABRIC_TOKEN`）。两者连接的是**同一个**服务端端点——服务端只有无状态 Streamable HTTP，stdio 只是给仅支持 stdio 的客户端兜底，权限范围与审批红线完全一致；指引内直接给出当前部署的 CLI 下载入口。

---

## 4. GitHub Actions

仓库内模板：

- `.github/workflows/cli-ci.yml`：`gofmt`、`go vet`、`go test`、`go build`（路径过滤 `backend/cmd/docfabric/**`），并用 `scripts/cli-dist.sh` 交叉构建六平台，产物 `docfabric-cli-<sha>` 保留 14 天、可从该次运行页下载。
- `.github/workflows/release-images.yml`：`v*` tag 时并行构建同一平台矩阵，把二进制与 `SHA256SUMS` 附到 GitHub Release（重跑会刷新附件），并以相同脚本把制品打进 `docfabric-server` 镜像供部署内下载。
- `.github/workflows/docfabric-publish.yml`：`workflow_dispatch` 手动运行一个命令。

配置：

1. Settings → Secrets and variables → Actions → New repository secret：
   - `DOCFABRIC_BASE_URL`：如 `https://docs.example.com`；
   - `DOCFABRIC_TOKEN`：API Token（建议 `read_write` 仅用于写草稿的流水线）。
2. Actions → **DocFabric publish (manual)** → Run workflow：
   - `operation`: `api-push` / `doc-sync` / `site-build`；
   - 按操作填写 `file`、`project_id`/`api_slug`、`space_id`、`site_id`/`publication_id`；
   - `dry_run=true` 时 `api-push` 仅 preflight、`doc-sync` 仅 preview；`site-build` 无 dry-run，会拒绝。

模板不包含批准、激活、回滚、删除或权限变更步骤；Token 仅通过 Secrets → 环境变量注入，不写入命令行。

---

## 5. Gitea Actions

仓库内模板：

- `.gitea/workflows/cli-ci.yml`：与 GitHub 相同的六平台构建，并以 `actions/upload-artifact@v3` 保留产物（按 runner 版本调整 action 版本）；
- `.gitea/workflows/docfabric-publish.yml`。

配置：

1. 仓库 Settings → Actions → Secrets：新增 `DOCFABRIC_BASE_URL`、`DOCFABRIC_TOKEN`；
2. 确保 Gitea 已启用 Actions 并注册 `act_runner`（Docker 或 host 模式）；
3. Actions → **DocFabric publish (manual)** → Run workflow，输入项与 GitHub 模板一致。

Gitea 模板使用 `${{ gitea.sha }}` 注入版本；若 runner 对 `actions/setup-go@v5` 或 `actions/checkout@v4` 版本有兼容性要求，按 runner 版本调整 action 版本，命令语义不变。

---

## 6. 安全与边界

- CLI 永不批准/驳回修订、永不激活/回滚/停用站点、永不删除/清空回收站、永不管理权限/令牌/密钥。
- `doc sync` 只落草稿/导入任务；`site build` 只创建候选构建；`api push` 只追加不可变 DefinitionRevision。
- `read_only` Token 在服务端 `/api/v1/*` 与 `/mcp/v1` 双重阻断写操作；CLI 如实透传 `403`（退出码 `4`）。
- `--json` 输出不包含 Token、`Authorization`、Cookie 或完整请求体。
- MCP 桥接不读取浏览器 Cookie、不自动重试写请求、不缓存工具结果。

---

## 7. 常见问题

| 现象 | 排查 |
| --- | --- |
| `401` / 退出码 `4` | 检查 `DOCFABRIC_TOKEN` 或 `--token-file`；管理侧 `/mcp/v1` 只接受 Bearer |
| `403` / 退出码 `4` | Token 为 `read_only` 却执行写命令，或成员无目标 Space 权限 |
| `422` / 退出码 `3` | OpenAPI 阻止性诊断、归档 blocked 或参数非法；查看 stderr/`--json` details |
| `409` / 退出码 `5` | 归档 Project/Space、幂等冲突或前置条件不满足 |
| `412` | 文档/设置乐观锁冲突；重新读取后重试 |
| 归档导入超时 | 增大 `--timeout`；检查 Worker 与对象存储 |
| MCP 无输出 | 确认输入为 NDJSON；通知本身不产生 stdout；查看 stderr |

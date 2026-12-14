# DocFabric CLI 与 CI/CD 集成

- Status: **P3-E13**（Go CLI 与 CI/CD 集成）
- ADR: [ADR-070](../adr/ADR-070-go-cli-and-ci-integration.md)
- Spec: [cli-and-ci-spec.md](../design/cli-and-ci-spec.md)
- Plan: [cli-and-ci-plan.md](../plans/cli-and-ci-plan.md)
- 冻结契约：OpenAPI `0.104.0` / 295 操作；双端 MCP `/mcp/v1`、`/{mountPrefix}/_mcp`

`docfabric` 是仅使用 Go 标准库的单静态二进制，作为 DocFabric Core API 与 MCP 的瘦客户端。它不读取 Git 历史、不创建 PR、不批准/激活/回滚/删除任何内容；所有写操作仍受服务端 API Token 范围与 RBAC 约束。二进制内嵌 DocFabric Agent Skill，`docfabric agent install` 用一条命令完成 Agent 接入（见 [3.6](#36-agent)）。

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

### 1.2 首次运行（二进制未签名）

CLI 制品不做代码签名与公证。浏览器下载的文件首次运行会被系统拦截，按平台处理一次即可，CLI 不会自动执行这些步骤：

| 平台 | 处理 |
| --- | --- |
| macOS | 去除隔离属性后再安装：`xattr -d com.apple.quarantine ./docfabric-<os>-<arch>` |
| Windows | 首次运行出现「Windows 已保护你的电脑」时选「更多信息 → 仍要运行」 |
| Linux | 无额外步骤 |

管理端「API 令牌 → 管理侧 MCP 接入指引」的「一条命令安装」卡片内嵌同一份下载列表（默认收起，展开后对每个平台给出同样的提示）。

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

### 3.5 `asset upload`

```bash
# 上传本地图片或 PDF 到项目素材库
docfabric asset upload ./hero.png --project prj_123 --alt "产品界面截图"
```

- 一般文件 ≤ 8 MiB；`.gif` 与 `.avif` 先在本机转成 PNG 再上传（原文件 ≤ 64 MiB，转换后 ≤ 8 MiB；`.avif` 需要 `sips`、`avifdec`、`magick` 或 `ffmpeg` 之一）。
- 素材按 SHA-256 去重，已存在时返回已有素材。可选 `--name`、`--alt`（≤ 2000 字节）、`--folder`、`--idempotency-key`。

### 3.6 `agent`

```bash
# 一条命令安装 Agent Skill、写入本机配置并注册 MCP（stdio 桥接），按提示粘贴 API 令牌
docfabric agent install --base-url https://docs.example.com

# 复查部署地址、令牌范围、工具集以及 skill 与链接是否完好
docfabric agent doctor

# 清理 skill、链接与 MCP 注册；--purge 同时删除本命令写入的令牌文件与对应配置项
docfabric agent uninstall --purge
```

`agent install` 依次做五件事：

1. 把内嵌的 Agent Skill 写入 `~/.agents/skills/docfabric/`（Codex 等原生读取），并为根目录已存在的客户端建相对符号链接：Claude Code、ZCode、Cursor、Gemini CLI、GitHub Copilot CLI、OpenCode、Windsurf、Goose。符号链接不可用（Windows 未开开发者模式）时回退为复制。目标位置已有非 DocFabric 的同名 skill 时拒绝覆盖（退出码 `5`）。
2. 读-改-写 `~/.config/docfabric/config.json`，只设置 `baseUrl` 与 `tokenFile`，其余字段原样保留。
3. 令牌写入配置目录下的 `token`（权限 `0600`）。令牌可来自 `--token-stdin`、全局 `--token-file`、`DOCFABRIC_TOKEN` 或配置文件已有的 `tokenFile`；**不接受以命令行参数传入**。环境变量里的令牌也会落盘，因为桥接进程由 Agent 客户端启动，不继承用户 shell 的环境。
4. 对已安装且提供官方命令的客户端（Claude Code、Codex、Gemini CLI、pi）依次执行其 `mcp remove docfabric` 与 `mcp add`，注册 `docfabric` 可执行文件的**绝对路径**与 `--endpoint <部署地址>/mcp/v1`；Agent 客户端的配置里不含令牌。其余客户端只输出可粘贴的 `mcpServers` 片段，CLI 不解析、不改写任何客户端配置文件。`--client a,b` 限定客户端，`--no-register` 跳过注册，`--skills-dir` 覆盖 skill 目录。
5. 向 `/mcp/v1` 执行 `initialize` + `tools/list` 自检，报告服务端版本、令牌范围与工具数，并提示部署与 CLI 的工具集差异（`--no-verify` 跳过）。

Skill 设为只由用户显式调用，不由模型自动触发：Claude Code 读 `SKILL.md` 的 `disable-model-invocation: true`（输入 `/docfabric` 加载）；Codex 读 skill 目录内的 `agents/openai.yaml`（`policy.allow_implicit_invocation: false`，输入 `$docfabric` 加载）。MCP 工具不受影响。前者不属于 Agent Skills 开放标准，官方校验器 `skills-ref validate` 因此报未知字段；没有对应开关的客户端行为不变。

安装清单 `~/.config/docfabric/agent-install.json` 记录 skill 位置、链接与注册情况，供 `doctor` 与 `uninstall` 使用，不含令牌。`401` / `403` 返回退出码 `4`。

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
- `agent install` 只调用各 Agent 客户端官方的 `mcp add` / `mcp remove`，不改写其配置文件；令牌只经标准输入、文件或环境变量提供，永不进入命令行参数、输出或 Agent 客户端配置；非 DocFabric 的同名 skill 与非本命令写入的令牌文件一律不覆盖、不删除。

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
| macOS 提示无法验证开发者 | 浏览器下载的文件带隔离属性，按 [1.2](#12-首次运行二进制未签名) 执行 `xattr -d com.apple.quarantine` |
| `agent install` 退出码 `4` | 令牌无效或已吊销：重新签发后用 `--token-stdin` 粘贴，再运行 `docfabric agent doctor` |
| `agent install` 退出码 `5` | 目标位置已有非 DocFabric 的同名 skill；移走它或改用 `--skills-dir` |

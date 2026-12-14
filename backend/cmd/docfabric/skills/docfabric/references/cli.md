# docfabric CLI 参考

`docfabric` 是单文件静态程序。CLI 只做 MCP 工具覆盖不到的事：目录批量导入、本地文件上传、OpenAPI 导入与站点候选构建。它和 MCP 一样只调用正式契约，不提供批准、激活、回滚、删除或权限管理。

## 配置与凭证

优先级从高到低：

1. 命令行 flag：`--base-url`、`--token-file`，以及各命令自己的参数。
2. 环境变量：`DOCFABRIC_BASE_URL`、`DOCFABRIC_TOKEN`、`DOCFABRIC_CONFIG`。
3. 配置文件：`~/.config/docfabric/config.json`（或 `$XDG_CONFIG_HOME/docfabric/config.json`）。

- `--base-url` 可写 `https://docs.example.com` 或已含 `/api/v1` 的地址，CLI 自动归一化。
- 令牌只从 `DOCFABRIC_TOKEN` 或令牌文件读取，不写进配置文件正文，也不要作为命令行参数传入。
- 经 `docfabric agent install` 安装后，配置文件已含 `baseUrl` 与相对路径的 `tokenFile`，通常无需再传 flag。
- 全局 flag：`--config <path>`、`--base-url <url>`、`--token-file <path>`、`--json`、`--quiet`。

## doc sync — 导入 Markdown、ZIP 或目录为草稿

```text
docfabric doc sync <file-or-directory> [flags]
  --space <id>               目标 Space ID（或 config spaceId）
  --locale <locale>          目标语言变体（或 config locale）
  --audience <Audience>      Public/Customer/Partner/Internal/Private（默认 Internal）
  --parent-node <id>         目标父节点 ID（默认 Space 根）
  --position <n>             单文件时的兄弟位置
  --title <title>            单文件标题
  --slug <slug>              单文件 slug
  --import-external-images   传输 http(s) 图片（默认开启）
  --dry-run                  只预览，不写入
  --timeout <duration>       归档任务等待上限（默认 10m）
  --interval <duration>      归档任务轮询间隔（默认 2s）
  --idempotency-key <key>    提交用的固定幂等键
```

- 参数可以是单个 `.md`、单个 `.zip`，或一个目录。目录由 CLI 确定性打包，只收 `.md` 与图片，跳过点文件、`.git`、`node_modules`、`dist`、`build` 与符号链接。
- 默认两阶段：先预览再提交；`--dry-run` 只预览。单文件立即返回草稿文档；目录与 ZIP 提交后返回导入任务，CLI 轮询到终态。
- 只新增草稿与导入任务：不覆盖、不删除、不做镜像，也不提审、不批准、不发布。重复导入会产生重复草稿。

## asset upload — 上传本地图片或 PDF 到项目素材库

```text
docfabric asset upload <file-path> --project <projectId> [flags]
  --project <id>            目标 Project ID（或 config projectId）
  --name <name>             素材显示名与文件名
  --alt <text>              默认替代文本（≤ 2000 字节）
  --folder <id>             同项目内的素材目录 ID
  --idempotency-key <key>   固定幂等键（16..128 位 [A-Za-z0-9_-]）
```

- 一般文件 ≤ 8 MiB。`.gif` 与 `.avif` 先在本机转成 PNG 再上传：原文件 ≤ 64 MiB，转换后 ≤ 8 MiB；`.avif` 需要本机装有 `sips`、`avifdec`、`magick` 或 `ffmpeg` 之一，否则报错并提示安装。
- 素材按 SHA-256 去重，已存在时返回已有素材。

## api push — 导入 OpenAPI 为不可变修订

```text
docfabric api push [flags]
  --file <path>             OpenAPI 文档（默认 openapi.yaml）
  --project <id>            Project ID（按 slug 解析时必填）
  --api-definition <id>     API 定义 ID
  --slug <slug>             API 定义 slug
  --name <name>             创建身份时的显示名
  --create                  slug 不存在时创建身份
  --preflight-only          只校验，不导入修订
  --idempotency-key <key>   导入用的固定幂等键
```

- 只追加不可变 DefinitionRevision；不创建 Publication，不批准，不激活。
- `--create` 只在 slug 不存在时创建身份，避免拼错 slug 时静默建出重复定义。
- 文件须为有效 UTF-8，大小 1 字节到 8 MiB。

## site build — 创建候选构建并等待

```text
docfabric site build [flags]
  --site <id>                Site ID（或 config siteId）
  --publication <id|latest>  Publication ID，或按 snapshotNo 取最新（或 config publicationId）
  --retry-of <buildId>       重试某次构建
  --no-wait                  创建后立即返回，不等待
  --timeout <duration>       等待上限（默认 10m）
  --interval <duration>      轮询间隔（默认 2s）
  --idempotency-key <key>    固定幂等键
```

- 只创建候选构建。构建成功后仍是待激活状态，激活需要人工在管理端操作。

## mcp — 把远程 MCP 端点桥接为本地 stdio

```text
docfabric mcp --endpoint <url> [flags]
  --endpoint <url>           远程 MCP HTTP 端点
  --api-base-url <url>       Core REST 根地址（默认取配置或由端点推导）
  --header 'Name: Value'     追加请求头（可重复；不能用于 Authorization）
  --timeout <duration>       单次请求超时（默认 60s）
```

这个命令由 Agent 客户端作为 MCP 服务器启动，从标准输入读换行分隔的 JSON-RPC，向标准输出写响应。不需要手工运行；`docfabric agent install` 会替客户端注册它。

## agent — 安装与维护 Agent 接入

```text
docfabric agent install --base-url <url> [--token-stdin] [--client a,b] [--no-register] [--skills-dir <path>] [--no-verify]
docfabric agent doctor
docfabric agent uninstall [--purge]
```

- `install`：把 skill 装到 `~/.agents/skills/docfabric/`，为已安装的 Agent 客户端建链接，写入配置与令牌文件，注册 MCP 服务器并自检。
- `doctor`：复查部署地址、令牌范围、服务端版本、可见工具数以及 skill 与链接是否完好。
- `uninstall`：按安装清单清理；`--purge` 同时删除令牌文件。

## 退出码

| 退出码 | 含义 |
| ---: | --- |
| `0` | 成功 |
| `1` | 远端、传输或运行时失败；异步任务失败 |
| `2` | 用法、配置或本地文件错误 |
| `3` | 远端校验拒绝（`422`） |
| `4` | 认证或授权失败（`401` / `403`） |
| `5` | 冲突或前置条件失败（`409` / `410` / `412` / `428`） |
| `6` | 异步轮询超时 |

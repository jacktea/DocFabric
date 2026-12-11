# DocFabric Go CLI 与 CI/CD 集成功能规格（`P3-E13`）

- Status: **Implemented — Done**（2026-12-11；`P3-T056`～`P3-T062` 全部交付并通过两轮真实隔离全栈验收，证据 [P3-T062](../issues/evidence/P3-T062.md)）
- ADR: [ADR-070](../adr/ADR-070-go-cli-and-ci-integration.md)
- Scope: 单静态二进制 Go CLI `docfabric`（`backend/cmd/docfabric`，仅标准库）、`api push`、`doc sync`、`site build`、`docfabric mcp` HTTP→stdio 桥接，以及 GitHub Actions / Gitea 模板。冻结基线为 OpenAPI `0.97.0` / 272 操作与双端 MCP；不修改服务端契约、迁移或产品语义。

---

## 1. 命令总览

```text
docfabric [global flags] <command> [command flags] [args]

Commands:
  api push    同步一份 OpenAPI 文档为 API 定义修订
  doc sync    将 Markdown / ZIP 导入指定 Space 草稿
  site build  触发站点 Publication 候选构建并轮询结果
  mcp         将远端 MCP HTTP 端点桥接为本地 stdio
  version     输出 CLI 版本（等价 --version）
  help        输出帮助
```

### 1.1 全局 flag

| Flag | 环境变量 | 说明 |
| --- | --- | --- |
| `--config <path>` | `DOCFABRIC_CONFIG` | 配置文件路径；缺省 `$XDG_CONFIG_HOME/docfabric/config.json` 或 `~/.config/docfabric/config.json` |
| `--base-url <url>` | `DOCFABRIC_BASE_URL` | Core 根地址，支持 `https://host` 或已含 `/api/v1` 的地址 |
| `--token-file <path>` | — | 读取 Bearer Token 的文件；优先级高于 `DOCFABRIC_TOKEN` |
| — | `DOCFABRIC_TOKEN` | Bearer Token；与 `--token-file` 二选一 |
| `--json` | — | 所有命令输出单个 JSON 文档到 stdout；日志与进度写 stderr |
| `--quiet` | — | 抑制非错误进度输出（不抑制 `--json` 结果） |
| `--version` | — | 输出 `docfabric <version>` 并退出 `0` |
| `--help` | — | 输出帮助并退出 `0` |

- 全局 flag 可出现在子命令前后；子命令同名 flag 覆盖全局值。
- `--json` 与 `--quiet` 可同时使用：stdout 仍输出结果 JSON。
- 任何命令不得把 Token、`Authorization` 头、完整请求体或 Cookie 写入日志。

### 1.2 配置文件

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

- 未知字段拒绝（防止拼写错误静默生效）。
- 配置文件不存在时不报错；仅当命令缺少必需值时提示可用 flag/env。
- `tokenFile` 指向的文件必须可读且非空；Token 读取后去除首尾空白。
- 相对 `tokenFile` 路径相对于配置文件所在目录解析。

### 1.3 退出码

| 退出码 | 含义 |
| ---: | --- |
| `0` | 成功（含“构建成功仍 pending activation”） |
| `1` | 远端/传输/运行时失败；异步任务 `failed` / `cancelled` / `expired` |
| `2` | 用法、配置或本地文件错误 |
| `3` | 远端校验拒绝（HTTP `422`，含 OpenAPI 阻止性诊断与归档导入 `blocked`） |
| `4` | 认证/授权失败（HTTP `401` / `403`） |
| `5` | 冲突或前置条件失败（HTTP `409` / `410` / `412` / `428`） |
| `6` | 异步轮询超时 |

### 1.4 错误输出

- 默认（人类可读）：
  ```text
  error: API_DEFINITION_IMPORT_BLOCKED: API definition import blocked (traceId=...)
    /paths: missing required field "responses"
  ```
- `--json`：
  ```json
  {
    "ok": false,
    "error": {
      "code": "API_DEFINITION_IMPORT_BLOCKED",
      "message": "...",
      "status": 422,
      "traceId": "...",
      "details": {}
    }
  }
  ```
- 网络错误映射为 `code: "NETWORK_ERROR"`，`status: 0`；超时映射为 `code: "TIMEOUT"`。
- 远端返回 HTML 或非 JSON 时，只保留 HTTP 状态与截断后的安全摘要，绝不回显 Token。

---

## 2. HTTP 客户端约定

1. **Base URL**：
   - `https://host` → `https://host/api/v1`；
   - `https://host/` → `https://host/api/v1`；
   - `https://host/api/v1` → 原样（去除末尾 `/`）；
   - `https://host/prefix` → `https://host/prefix/api/v1`；
   - `https://host/prefix/api/v1` → 原样。
   - 拒绝 `http://` 以外的 scheme、userinfo、query、fragment（本地 `localhost` 允许 `http`）。
2. **请求头**：
   - `Authorization: Bearer <token>`（有 Token 时）；
   - `Accept: application/json`（MCP 桥接为 `application/json, text/event-stream`）；
   - `User-Agent: docfabric-cli/<version>`;
   - 写请求按契约携带 `Idempotency-Key`，条件写携带 `If-Match`。
3. **超时**：单请求默认 `60s`；`doc sync` / `site build` 的轮询 GET 使用 `30s`；总轮询时限由 `--timeout` 控制（默认 `10m`）。
4. **重试**：POST/PUT/PATCH/DELETE 不自动重试；轮询 GET 遇到网络错误、`429`、`5xx` 时按 `--interval` 重试直到总时限。`429` 优先遵循 `Retry-After`（上限 `30s`）。
5. **Idempotency-Key**：未显式提供时，每次命令运行生成一个 UUID v4；同一命令内的重试复用同一个 key。用户可用 `--idempotency-key` 固定以便安全重放。

---

## 3. `api push`

### 3.1 用法

```text
docfabric api push --file openapi.yaml --project <projectId> \
  (--api-definition <apiDefinitionId> | --slug <slug>) \
  [--name <displayName>] [--create] [--preflight-only] \
  [--idempotency-key <key>]
```

### 3.2 参数

| Flag | 必需 | 默认 | 说明 |
| --- | :---: | --- | --- |
| `--file` | 否 | `openapi.yaml` | UTF-8 OpenAPI 3.0.x/3.1.x 文件 |
| `--project` | 是* | 配置 `projectId` | Project ID |
| `--api-definition` | 二选一 | 配置 `apiDefinitionId` | 直接指定 API 定义 ID |
| `--slug` | 二选一 | 配置 `apiSlug` | 按 slug 查找 API 定义 |
| `--name` | 否 | `--slug` | `--create` 时使用的显示名 |
| `--create` | 否 | `false` | slug 不存在时创建 API 定义身份 |
| `--preflight-only` | 否 | `false` | 只做只读预检，不写修订 |
| `--idempotency-key` | 否 | 自动 UUID | 固定幂等键 |

\* `--project` 在按 slug 查找/创建时必需；直接给 `--api-definition` 时可从配置省略（仍需组织/权限由服务端判定）。

### 3.3 流程

1. 读取文件：非空、≤ `8,388,608` 字节、合法 UTF-8；计算 SHA-256。
2. 解析 API 定义身份：
   - `--api-definition` 直接使用；
   - 否则 `GET /projects/{projectId}/api-definitions?lifecycle=active&limit=100` 分页查找 `slug` 精确匹配；
   - 未找到且 `--create=false`：退出 `2`，提示“未找到；如首次推送请加 `--create`”；
   - 未找到且 `--create=true`：`POST /projects/{projectId}/api-definitions`（`slug`、`name`、可选 `description`），使用返回的 `apiDefinitionId`。
3. `POST /api-definitions/{id}/revisions/preflight`（请求体 `{"document": "<utf8>"}`）：
   - `canImport=false`：打印 `validation.diagnostics`，退出 `3`；
   - `--preflight-only`：打印 `sourceFormat`、`openapiVersion`、`apiVersion`、`stats`、`validation`、`nextRevision`、`comparison`，退出 `0`。
4. `POST /api-definitions/{id}/revisions`（同一 `document`，`Idempotency-Key`）：
   - `201`：输出修订摘要，退出 `0`；
   - `422`：打印 `validation.diagnostics` 与 `traceId`，退出 `3`；
   - `409`：归档/幂等冲突，退出 `5`。
5. **不调用** `archiveApiDefinition`、任何 Publication/激活/审批接口。

### 3.4 输出

人类可读：

```text
api push: API definition "product-api" (api_123)
  revision: 7
  openapi:  3.1.0
  version:  2026.12
  sha256:   abcd...
  validation: valid (0 errors, 2 warnings, 1 suggestion)
  bytes:    48213
  note:     revision imported; no publication or activation was changed
```

`--json`：

```json
{
  "ok": true,
  "command": "api.push",
  "apiDefinitionId": "api_123",
  "revision": 7,
  "apiVersion": "2026.12",
  "openapiVersion": "3.1.0",
  "sourceFormat": "openapi3",
  "byteSize": 48213,
  "sha256": "abcd...",
  "validation": { "state": "valid", "errorCount": 0, "warningCount": 2, "suggestionCount": 1 },
  "createdIdentity": false,
  "preflightOnly": false
}
```

---

## 4. `doc sync`

### 4.1 用法

```text
docfabric doc sync <file-or-directory> --space <spaceId> \
  [--locale <locale>] [--audience <Audience>] \
  [--parent-node <nodeId>] [--position <n>] \
  [--title <title>] [--slug <slug>] \
  [--import-external-images=true|false] \
  [--dry-run] [--timeout <duration>] [--interval <duration>] \
  [--idempotency-key <key>]
```

### 4.2 输入形态

| 输入 | 行为 |
| --- | --- |
| `*.md` | 单文件预览 + 单文件提交；`--title` 缺省用 `suggestedTitle` |
| `*.zip` | 归档预览 + `previewJobId` 提交；CLI 先做 ZIP 可读性与路径安全检查 |
| 目录 | CLI 确定性打包为 ZIP（写入临时文件）后按归档处理 |
| 其他 | 本地拒绝，退出 `2` |

#### 目录打包规则

1. 递归收集，保持相对路径；条目按路径字典序写入，时间戳固定为 `1980-01-01T00:00:00Z`，保证同一内容生成稳定 ZIP。
2. 包含：`.md`、`.png`、`.jpg`、`.jpeg`、`.gif`、`.webp`、`.svg`。
3. 跳过：点文件/点目录、`.git/`、`node_modules/`、`dist/`、`build/`、符号链接、空目录。
4. 路径必须是相对路径、不含 `..`、不以 `/` 开头；CLI 本地拒绝路径穿越。
5. 本地上限（早于服务端校验）：单个 `.md` `20 MiB`、归档压缩后 `100 MiB`、总条目 `20,000`、文档 `500`、图片 `2,000`、展开后 `512 MiB`；超过退出 `2`。服务端仍按正式契约做最终校验。
6. 目录内容直接位于 ZIP 根；是否需要顶层目录由用户目录结构决定；放置位置由 `--parent-node` 控制。

### 4.3 预览

- `POST /spaces/{spaceId}/import/preview`，`multipart/form-data`：
  - `file`：文件字节；
  - `fileName`：原始文件名（目录输入为 `<目录名>.zip`）；
  - `contentSha256`：可选客户端摘要（CLI 计算后发送）。
- 单文件预览（`mode=single`）：输出 `format`、`suggestedTitle`、`images` 数量、`warnings`、`sourceSha256`、`byteSize`。
- 归档预览（`mode=archive`）：
  - `state=ready`：输出 `previewJobId`、`expiresAt`、`documentCount`、`folderCount`、`imageCount`、`linkStats`、`warnings`；
  - `state=blocked`：输出 `blockingErrors`，退出 `3`，**不提交**。
- `--dry-run`：预览后退出；单文件 `0`，归档 `ready` 为 `0`、`blocked` 为 `3`。

### 4.4 提交

- 单文件：
  - `POST /spaces/{spaceId}/import/commit`，`multipart/form-data`：
    - `source=single_file`
    - `file`、`fileName`、`sourceSha256`、`title`
    - `locale`、`audience`、`parentNodeId`（根为空字符串）、`position`（可选）
    - `slug`（可选）、`assetFolderId`（可选）、`importExternalImages`（可选）
  - 返回 `201 ImportedDocument`；输出 `documentId`、`title`、`slug`、`parentNodeId`、`position`、`workingCopyVersion`（即草稿 ETag）、`warnings`。
- 归档：
  - `POST /spaces/{spaceId}/import/commit`，`multipart/form-data`：
    - `source=archive_preview`
    - `previewJobId`
    - `locale`、`audience`、`parentNodeId`（根为空字符串）
    - `importExternalImages`（可选）
  - 返回 `202 TransferJob`；CLI 轮询 `GET /transfer-jobs/{jobId}`：
    - `pending_confirm` / `queued` / `running`：继续；
    - `succeeded`：输出 `importResult`（folders/documents/assets/links/warnings），退出 `0`；
    - `failed` / `cancelled` / `expired`：输出 `errorCode` / `errorMessage`，退出 `1`；
    - 超时：退出 `6`。
- **不调用**任何 Revision、提审、批准、发布或删除接口。

### 4.5 输出

人类可读（单文件）：

```text
doc sync: previewed 1 Markdown document (sha256=...)
  title:  Quickstart
  images: 2
  warnings: external_image_skipped
doc sync: created draft document doc_123
  locale: en
  workingCopyVersion: 1
  note: draft only; no Revision, review or publication was created
```

`--json`：

```json
{
  "ok": true,
  "command": "doc.sync",
  "mode": "single",
  "preview": { "format": "markdown", "suggestedTitle": "Quickstart", "images": 2, "warnings": [] },
  "document": {
    "documentId": "doc_123",
    "title": "Quickstart",
    "slug": "quickstart",
    "parentNodeId": null,
    "position": 1,
    "workingCopyVersion": 1,
    "warnings": []
  }
}
```

归档 `--json` 输出 `mode: "archive"`、`preview`、`job`（最终 `TransferJob`）与 `importResult`。

---

## 5. `site build`

### 5.1 用法

```text
docfabric site build --site <siteId> \
  [--publication <publicationId|latest>] \
  [--retry-of <buildId>] [--no-wait] \
  [--timeout <duration>] [--interval <duration>] \
  [--idempotency-key <key>]
```

### 5.2 参数与解析

- `--site` 必需（或配置 `siteId`）。
- `--publication` 缺省读取配置 `publicationId`；`latest` 时：
  - 分页 `GET /sites/{siteId}/publications?limit=100`，取 `snapshotNo` 最大者；
  - 无 Publication 时退出 `2`，提示先创建 Publication。
- `--retry-of` 对应请求体 `retryOf`；缺省 `null`。

### 5.3 流程

1. `POST /sites/{siteId}/publications/{publicationId}/builds`，请求体 `{"retryOf": <id|null>}`，`Idempotency-Key`。
2. `--no-wait`：输出 `buildId`、`publicationId`、初始 `state`，退出 `0`。
3. 轮询 `GET /sites/{siteId}/builds/{buildId}`：
   - `queued` / `resolving` / `validating` / `building`：继续；
   - `succeeded`：输出 `buildId`、`buildNo`、`warnings`、`artifact`，退出 `0`；
   - `failed`：输出 `error`、`warnings`，退出 `1`；
   - 超时：退出 `6`。
4. **不调用** `activateSitePublication`、`createSiteActivationBuild`、`rollbackSitePublication`。

### 5.4 输出

```text
site build: created build bld_123 (publication pub_456)
  state: building
site build: succeeded bld_123 (buildNo=12)
  warnings: locale_fallback
  note: candidate build only; activation remains a separate manual action
```

`--json`：

```json
{
  "ok": true,
  "command": "site.build",
  "siteId": "sit_1",
  "publicationId": "pub_1",
  "buildId": "bld_1",
  "buildNo": 12,
  "state": "succeeded",
  "warnings": ["locale_fallback"],
  "error": null,
  "artifact": { "manifestSha256": "...", "byteSize": 12345 },
  "activationChanged": false
}
```

---

## 6. `docfabric mcp`

### 6.1 用法

```text
docfabric mcp --endpoint <url> [--header 'Name: Value']... [--timeout <duration>]
```

- `--endpoint` 必需；绝对 `http(s)` URL，例如：
  - `https://docs.example.com/mcp/v1`（管理侧，必须 Bearer Token）
  - `https://docs.example.com/_mcp` 或 `https://docs.example.com/help/_mcp`（读者侧；受限站需 Bearer Token）
- Token 读取顺序：`--token-file` → `DOCFABRIC_TOKEN`；无 Token 时也可桥接公开读者站。
- `--header` 可重复，用于额外静态头；禁止覆盖 `Authorization`（需要鉴权请用 Token 选项）。
- `--timeout` 单请求超时，默认 `60s`。

### 6.2 stdio 协议

- 输入：stdin 按行读取 JSON-RPC 2.0 消息；空行忽略；单行上限 `16 MiB`。
- 输出：stdout 每条消息一行紧凑 JSON；不得输出其他内容。
- 通知（对象无 `id` 键）：远端 `202`/`204` 时无输出；远端返回 JSON-RPC error 时仅写 stderr。
- 请求（含 `id`，包括 `id: null`）：原样输出远端 JSON 响应。
- 批量数组：原样转发；远端返回的批量错误响应原样输出。
- EOF：退出 `0`；stdin 读取错误：stderr 报错，退出 `1`。

### 6.3 HTTP 适配

- 请求头：`Content-Type: application/json`、`Accept: application/json, text/event-stream`、`Authorization: Bearer <token>`（如有）、自定义头、缓存的 `Mcp-Session-Id`（如有）。
- 响应：
  - `application/json`：读取单条 JSON 响应；
  - `text/event-stream`：解析 `data:` 行，按空行分隔事件，逐个输出其中的 JSON 负载；
  - `202` / `204`：无响应体；
  - 其他 `2xx` 且空体：无输出。
- 非 `2xx`：
  - 有请求 `id` 时输出：
    ```json
    {
      "jsonrpc": "2.0",
      "id": "<原 id>",
      "error": {
        "code": -32000,
        "message": "HTTP 401 Unauthorized",
        "data": { "status": 401, "code": "UNAUTHENTICATED", "traceId": "..." }
      }
    }
    ```
  - 无 `id` 时只写 stderr。
  - `401` 错误信息附带“检查 DOCFABRIC_TOKEN / --token-file”提示；不输出响应头或 Cookie。
- 若远端响应带 `Mcp-Session-Id`，桥接器保存并在后续请求中回传。
- 不自动重试任何请求；不做工具级缓存或结果改写。

### 6.4 客户端配置示例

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

---

## 7. CI/CD 模板

### 7.1 GitHub Actions

| 文件 | 触发 | 内容 |
| --- | --- | --- |
| `.github/workflows/cli-ci.yml` | `push` / `pull_request`（`backend/cmd/docfabric/**`、`backend/go.mod`、workflow 自身） | 安装 Go 1.25.5，`gofmt -l`、`go vet ./cmd/docfabric/...`、`go test ./cmd/docfabric/...`、`go build ./cmd/docfabric` |
| `.github/workflows/docfabric-publish.yml` | `workflow_dispatch` | 输入 `operation`（`api-push` / `doc-sync` / `site-build`）、`file`、`space-id`、`site-id`、`publication-id`；Secrets `DOCFABRIC_BASE_URL`、`DOCFABRIC_TOKEN`；构建 CLI 后执行 |

### 7.2 Gitea Actions

| 文件 | 触发 | 内容 |
| --- | --- | --- |
| `.gitea/workflows/cli-ci.yml` | `push` / `pull_request` | 同 GitHub CI，使用 `gitea` 上下文注入版本 |
| `.gitea/workflows/docfabric-publish.yml` | `workflow_dispatch` | 同 GitHub publish，使用 Gitea Secrets |

- 两个平台均通过 `env: DOCFABRIC_TOKEN: ${{ secrets.DOCFABRIC_TOKEN }}` 注入令牌；命令行不出现 Token。
- 发布工作流只执行用户选择的单个命令；失败时以 CLI 退出码失败，不吞错。
- 模板不包含批准、激活、回滚、删除或权限变更步骤。

---

## 8. 验收矩阵（`P3-T062` 必测）

| 场景 | 断言 |
| --- | --- |
| S1 构建与帮助 | `go build ./cmd/docfabric` 成功；`--version`、`--help` 退出 `0`；二进制无 CGO/外部运行时依赖 |
| S2 `api push` 预检 | 合法 OpenAPI 预检 `canImport=true`，不新增修订；非法文档退出 `3` 且无写入 |
| S3 `api push` 提交 | 新修订号递增、`sha256` 与本地一致、`validation` 正确；同 `Idempotency-Key` 重放不重复；`read_only` Token 返回 `403` 退出 `4` |
| S4 `doc sync` 单文件 | `--dry-run` 零写入；提交后创建草稿 Document，`workingCopyVersion` 可用；零 Revision、零提审、零发布 |
| S5 `doc sync` 归档 | 目录/ZIP 预览 `ready`；提交后 Worker 完成，`importResult` 计数正确；`blocked` 归档退出 `3` 且不提交；超时退出 `6` |
| S6 `site build` | 候选构建 `succeeded`；`--json` 中 `activationChanged=false`；构建前后 Active Publication 不变；`failed`/超时退出码正确 |
| S7 `mcp` 管理侧 | 通过 stdio 完成 `initialize`、`tools/list`、`tools/call`；`read_only` 只见 11 个只读工具；写工具返回 `TOKEN_SCOPE_READ_ONLY`；stdout 无日志污染 |
| S8 `mcp` 读者侧 | 公开站完成 `initialize`、`tools/list`、`get_site_info`；受限站无 Token 时错误封套包含 `401`，有 Token 时成功；通知无 stdout 输出 |
| S9 CI 模板 | GitHub/Gitea YAML 可解析；命令构建与单元测试实际通过；模板不含批准/激活/回滚/删除步骤 |
| S10 根级门禁 | 全部 10 条根级命令退出码 `0`，`core:integration` `272/272` 零豁免；两轮隔离验收 `0` fail / `0` unverified |

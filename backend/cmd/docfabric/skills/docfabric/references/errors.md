# 错误码与退出码

## MCP 工具错误

工具调用失败时 `isError` 为 `true`，`structuredContent.code` 给出错误码，`structuredContent.retryable` 表示原样重试是否有意义。

| 错误码 | 含义 | 处置 |
| --- | --- | --- |
| `PRECONDITION_FAILED` | `etag` 与当前草稿不一致，草稿已被他人修改 | 重新 `get_document` 或 `get_faq` 取最新 `etag`，合并改动后重试。响应的 `details.currentEtag` 是当前值，但不要跳过重读直接套用——需要先看清别人改了什么 |
| `LOSSY_OVERWRITE_REQUIRES_CONFIRMATION` | 整篇覆写会丢弃无法经 Markdown 往返的富块 | `details.lossyBlocks` 列出受影响类型（`drawingBlock`、`snippetRef`、`documentRef`、`apiRef`）。未经用户明确同意不要传 `confirmLossyOverwrite: true` |
| `TOKEN_SCOPE_READ_ONLY` | 令牌是只读范围 | 告知用户需要读写令牌。没有其他写入口 |
| `NOT_FOUND` | 资源不存在，或无权访问而被掩码 | 重新核对 ID 是否来自查询结果；不要换 ID 试探 |
| `FORBIDDEN` | 没有执行该操作的权限 | 告知用户需要哪种权限；不要尝试其他写入口 |
| `ARCHIVED` | 项目或空间已归档，写入被冻结 | 告知用户；归档内容只能阅读 |
| `VALIDATION_FAILED` | 入参不合法 | 按 `details` 中的字段错误修正后重试 |
| `SEARCH_UNAVAILABLE` | 搜索索引暂不可用 | 稍后重试，或改用 `get_space_tree` 逐层浏览 |
| `RATE_LIMITED` | 请求过于频繁 | 等待后重试；批量任务降低并发 |
| `INTERNAL_ERROR` | 服务端内部错误 | 可重试一次；持续出现时反馈给部署管理员 |

JSON-RPC 层的错误（`-32602` 入参不合法、`-32000` 传输或 HTTP 错误）不是工具结果：检查入参结构，或确认部署地址与令牌。

## HTTP 状态

| 状态 | 含义 |
| ---: | --- |
| `401` | 令牌缺失或无效 |
| `403` | 令牌为 `read_only` 却调用了写工具，或成员无目标空间权限 |
| `404` | 端点不存在：检查部署地址与挂载前缀 |
| `413` | 请求体超过上限（管理侧 1 MiB）；本地文件改用 `upload_local_asset` |
| `415` | `Content-Type` 或 `Accept` 不被接受 |

## CLI 退出码

| 退出码 | 含义 | 处置 |
| ---: | --- | --- |
| `0` | 成功 | `site build` 成功仍表示待激活，不代表已上线 |
| `1` | 远端、传输或运行时失败；异步任务失败 | 查看 stderr 或 `--json` 输出中的 `error`；带上 `traceId` 反馈 |
| `2` | 用法、配置或本地文件错误 | 检查 flag、`DOCFABRIC_BASE_URL`、令牌来源与本地文件路径 |
| `3` | 远端校验拒绝（`422`） | `doc sync --dry-run` 的阻断性错误、OpenAPI 阻断性诊断或归档内容被拦截；按 `details` 修正内容 |
| `4` | 认证或授权失败（`401` / `403`） | 令牌缺失、过期，或只读令牌执行了写命令 |
| `5` | 冲突或前置条件失败（`409` / `410` / `412` / `428`） | 目标已归档、幂等冲突或乐观锁冲突；重新读取后重试 |
| `6` | 异步轮询超时 | 导入或构建仍在后台进行；增大 `--timeout` 或稍后用 MCP 查询结果，不要直接重复提交 |

## 本地文件上传的常见失败

- `file does not exist` / `not_regular_file`：`filePath` 必须是运行 `docfabric mcp` 的那台机器上的真实普通文件路径。
- `file_too_large`：一般文件上限 8 MiB；`.gif` 与 `.avif` 原文件上限 64 MiB，转换后仍须 ≤ 8 MiB。
- `avif_transcode_failed` 或提示找不到转换器：本机需要 `sips`、`avifdec`、`magick` 或 `ffmpeg` 之一。

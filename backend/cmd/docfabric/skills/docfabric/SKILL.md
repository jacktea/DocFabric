---
name: docfabric
description: "通过 DocFabric 管理侧 MCP 与 docfabric CLI 操作自部署的 DocFabric 知识库——探查知识空间与目录树、检索文档/FAQ/API 定义、起草或更新文档草稿与 FAQ、上传图片素材、提交人工审核，以及批量导入 Markdown、推送 OpenAPI、创建站点候选构建。Use when the user asks to read, search, draft, import, sync or organize content in DocFabric, or mentions DocFabric 知识空间、文档草稿、FAQ、API 定义、素材、提审 or site build."
compatibility: "Requires the docfabric CLI on this machine (provides the docfabric mcp stdio bridge and the doc sync, api push, site build and asset upload commands) and a DocFabric API token."
disable-model-invocation: true
metadata:
  author: docfabric
---

# DocFabric

DocFabric 是自部署的知识库与文档发布平台。你可以通过管理侧 MCP 工具读写它，并用 `docfabric` CLI 处理 MCP 不适合的批量与文件类任务。MCP 工具名在客户端通常带前缀（如 `mcp__docfabric__list_projects`），下文一律省略前缀。

## 0. 开始之前

- 能运行 CLI 时先执行 `docfabric agent doctor`：确认部署地址、令牌范围、服务端版本与可见工具数。不能运行 CLI 时，调用 `list_projects` 作为最小连通性检查。
- 令牌分两种范围：`read_only` 只能查询；写操作会返回 `TOKEN_SCOPE_READ_ONLY`。遇到它就告诉用户需要读写令牌，不要寻找替代路径。
- 所有 ID（`projectId`、`spaceId`、`documentId`、`nodeId`、`assetId` 等）必须来自查询结果或写操作的返回值。拿不到就说明缺什么，不要猜测或拼造。

## 1. 能力边界

- 写操作只会产生：容器（Project / Space / 文件夹）、素材、草稿（WorkingCopy）、批注，以及提交人工审核（`in_review`）。
- 永远不做：批准或驳回修订、激活 / 回滚 / 停用站点、删除任何内容、管理权限 / 令牌 / 密钥。CLI 也不提供这些能力，不要尝试绕过。
- 提审不等于发布。`submit_document_for_review` 与 `submit_faq_for_review` 只把一个精确的修订交给人工审核；上线需要审核人在管理端批准并激活站点。
- `docfabric site build` 只创建候选构建，成功后仍需人工激活。

## 2. 任务路由

| 任务 | 入口 |
| --- | --- |
| 找到 Project、Space 与目录结构 | `list_projects` → `list_spaces` → `get_space_tree` |
| 跨全部编校状态搜索内容 | `search_admin` |
| 读一篇文档、取当前 `etag` | `get_document` |
| 读文档的批注，或新增批注、回复批注 | `list_document_annotations` / `add_document_annotation` |
| 新建或更新单篇文档草稿 | `create_document_draft` / `update_document_draft` |
| 新建 Project 或 Space | `create_project`（需组织管理员）/ `create_space`（需项目管理员） |
| 批量导入目录、ZIP 或带图片的多篇文档 | CLI：`docfabric doc sync` |
| 上传图片或 PDF | `upload_local_asset`（本地文件）/ `upload_asset`（小文件）/ `import_asset_from_url`（网址） |
| FAQ 查询、起草、提审 | `list_faqs` / `get_faq` / `upsert_faq_draft` / `submit_faq_for_review` |
| 导入或读取 OpenAPI 定义 | CLI：`docfabric api push`；读取用 `get_api_contract` |
| 站点候选构建 | CLI：`docfabric site build` |
| 过期、坏链、待复审等治理问题 | `get_project_governance` |

什么时候改用 CLI：

- **目录或 ZIP 批量导入**：逐篇调用 MCP 工具既慢又容易在图片上出错，用 `docfabric doc sync`。
- **本地文件上传**：MCP 请求体上限 1 MiB。本地图片或 PDF 不超过 8 MiB 时用 `upload_local_asset`；更大或不方便走 MCP 时用 `docfabric asset upload`。
- **OpenAPI 导入与站点构建**：MCP 没有对应工具，只能用 CLI。

其余任务一律用 MCP 工具：入参有 schema 校验，权限与审计和 Web 端一致。

## 3. 核心工作流

### 3.1 探查

1. `list_projects` 得到 `projectId`。
2. `list_spaces`（`projectId`）得到 `spaceId`。
3. `get_space_tree`（`spaceId`，必要时带 `locale`）得到目录树；每个节点带 `nodeId` 与 `kind`（`folder` 或 `document`），后续作为 `parentNodeId` 使用。

需要按内容定位时用 `search_admin`（`projectId` + `query`），它能搜到草稿、审核中等全部编校状态。

### 3.2 单篇文档：新建或更新

1. 用 `get_space_tree` 确定父节点，按第 5 节判断该挂在哪个节点下。
2. 正文含图片时先按第 4 节上传素材，拿到 `assetId`。
3. 新建：`create_document_draft`（`spaceId`、`title`、`markdown`，可选 `parentNodeId`、`position`、`locale`、`audience`、`assetRefs`）。
4. 更新：先 `get_document`（`documentId`，必要时带 `locale`）取当前 `etag`，并查看返回的 `lossyBlocks`：
   - `lossyBlocks` 非空说明草稿里有画板、复用内容、文档引用或 API 引用块，这些内容无法经 Markdown 往返。只有用户明确同意丢弃时才传 `confirmLossyOverwrite: true`，否则放弃整篇覆写并告知用户。
   - 再 `update_document_draft`（`documentId`、`etag`、`markdown`，可选 `title`、`locale`、`assetRefs`）。
5. 用户要求送审时 `submit_document_for_review`（`documentId`、`etag`，可选 `note`）。`etag` 必须是当前值：每次写入后都会变化，提审前重新 `get_document` 获取。

### 3.3 批量导入目录

```bash
docfabric doc sync <目录> --space <spaceId> --locale <locale> --parent-node <nodeId> --dry-run
docfabric doc sync <目录> --space <spaceId> --locale <locale> --parent-node <nodeId>
```

- 先用 `--dry-run` 看预览，把阻断性错误（退出码 `3`）反馈给用户，不要强行提交。
- `doc sync` 只新增文档，不覆盖、不删除、不做镜像。重复导入同一目录会产生重复草稿：导入前先 `get_space_tree` 核对，已存在的文档改用 `update_document_draft`。
- 目录模式提交后返回导入任务，CLI 会轮询到终态；结束后用 `get_space_tree` 核对结果。
- 导入后如需送审，逐篇 `get_document` 取 `etag`，再 `submit_document_for_review`。

### 3.4 FAQ

1. 新建：`upsert_faq_draft`（`projectId`、`question`、`answerMarkdown`，可选 `locale`、`audience`）。
2. 更新：先 `get_faq`（`faqId`）取 `etag` 与 `lossyBlocks`，再 `upsert_faq_draft` 并带上 `faqId` 与 `etag`。覆盖含富块的草稿同样需要 `confirmLossyOverwrite: true`。
3. 送审：`submit_faq_for_review`（`faqId`、`etag`）。

### 3.5 API 定义与站点构建

- 导入：`docfabric api push --file openapi.yaml --project <projectId> --slug <slug> --preflight-only` 先预检；通过后去掉 `--preflight-only`，首次导入加 `--name` 与 `--create`，后续用 `--api-definition <id>`。
- 读取：`list_api_definitions` 找到定义，`get_api_contract` 读某个修订。
- 构建：`docfabric site build --site <siteId> --publication latest`。只产出候选构建，向用户说明仍需人工激活。

## 4. 图片与素材

| 场景 | 用法 | 限制 |
| --- | --- | --- |
| 本地文件 | `upload_local_asset`（`projectId`、`filePath`） | 一般文件 ≤ 8 MiB；`.gif` 与 `.avif` 先在本机转成 PNG（原文件 ≤ 64 MiB，转换后 ≤ 8 MiB）；`.avif` 需要本机装有 `sips`、`avifdec`、`magick` 或 `ffmpeg` 之一；`filePath` 是运行 `docfabric mcp` 的那台机器上的路径 |
| 已有字节 | `upload_asset`（`projectId`、`name`、`mediaType`、`contentBase64`） | 整个请求 ≤ 1 MiB |
| 网络图片 | `import_asset_from_url`（`projectId`、`url`） | 服务端做 SSRF 校验，被策略拦截的地址会失败 |
| 命令行 | `docfabric asset upload <文件> --project <projectId>` | 适合不走 MCP 的场景，大小限制同 `upload_local_asset` |

- 上传前可用 `list_assets`（`projectId` + `sha256`）查询是否已存在，避免重复；素材按 SHA-256 去重。
- `get_asset`（`assetId`）读取素材元数据与最新版本。
- 在 Markdown 中引用：`![说明](docfabric://asset/<assetId>)`；或保留相对路径并用 `assetRefs` 映射，如 `{"./imgs/hero.png": "<assetId>"}`。

## 5. 目录树建模

空间内是单父级树，最深 10 层。`folder` 只能位于空间根或其他 `folder` 下，绝不能建在 `document` 下。

- 某一章自身有导语或正文（如 `README.md`、`index.md`）：把它建成文档，子章节挂在它下面（`parentNodeId` 为该文档的 `nodeId`）。
- 纯分组、自身没有正文：用 `create_space_folder`（`spaceId`、`name`，可选 `parentNodeId`、`position`）。
- `position` 是从 1 开始的兄弟序号，省略时追加到末尾。

## 6. 出错时

| 返回 | 含义 | 做法 |
| --- | --- | --- |
| `PRECONDITION_FAILED` | `etag` 过期，草稿已被别人修改 | 重新 `get_document` / `get_faq` 取最新 `etag`，合并改动后重试 |
| `LOSSY_OVERWRITE_REQUIRES_CONFIRMATION` | 覆写会丢失富块 | 见 3.2；未经用户同意不要传 `confirmLossyOverwrite` |
| `TOKEN_SCOPE_READ_ONLY` | 令牌是只读范围 | 告知用户需要读写令牌 |
| `NOT_FOUND` | 资源不存在或无权访问 | 重新核对 ID 与权限；不要换 ID 试探 |
| `FORBIDDEN` | 没有操作权限 | 告知用户需要哪种权限；不要尝试其他写入口 |
| `ARCHIVED` | 项目或空间已归档 | 告知用户归档冻结了写入 |
| `VALIDATION_FAILED` | 入参不合法 | 按 `details` 修正后重试 |
| `SEARCH_UNAVAILABLE` | 搜索索引暂不可用 | 稍后重试，或改用 `get_space_tree` 逐层浏览 |
| `RATE_LIMITED` | 请求过于频繁 | 等待后重试，批量任务降低并发 |
| CLI 退出码非 `0` | 见参考 | 按 `references/errors.md` 的退出码表处置 |

完整说明见 [references/errors.md](references/errors.md)。

## 7. 回复用户时

- 写操作后报告返回的 `documentId` / `faqId` / `assetId` 与当前状态（草稿或 `in_review`），并写明尚未发布、需要人工审核。
- 批量导入、覆写含富块的草稿、送审这类影响面大的操作，先说明会影响的范围，再执行。
- 没有权限或信息不足时直接说明缺什么，不要用推测填充结果。

## 参考资料

- [references/admin-tools.md](references/admin-tools.md)：全部工具的入参速查
- [references/cli.md](references/cli.md)：CLI 命令、flag 与配置
- [references/errors.md](references/errors.md)：错误码与退出码

# 管理侧 MCP 工具速查

管理侧端点 `<部署地址>/mcp/v1`，仅接受 Bearer 令牌。下表与客户端 `tools/list` 返回的 schema 一致；入参以 schema 为准，这里只帮助快速选工具。全部列表类工具用 `cursor` 翻页，响应中的 `nextCursor` 为空表示到底。

- **只读工具**（`read_only` 与 `read_write` 令牌都可用）：共 14 个。
- **写工具**（仅 `read_write` 令牌）：共 11 个，只产生容器、素材、草稿、批注或提审。
- **桥接工具**：`upload_local_asset` 只在经 `docfabric mcp` 接入且令牌为 `read_write` 时出现。

## 只读工具

| 工具 | 用途 | 必填 | 可选 |
| --- | --- | --- | --- |
| `list_organizations` | 列出令牌可访问的组织 | 无 | 无 |
| `list_projects` | 列出令牌范围内可读的项目 | 无 | `organizationId`、`limit`（1..100，默认 50）、`cursor` |
| `list_spaces` | 列出项目内可读的知识空间 | `projectId` | `limit`（1..100，默认 50）、`cursor` |
| `get_space_tree` | 读取空间的单父级目录树，返回每个节点的 `nodeId` 与 `kind` | `spaceId` | `locale`（只影响显示标题） |
| `search_admin` | 在项目内跨全部编校状态搜索，结果按权限裁剪 | `projectId`、`query` | `spaceId`、`kind`（`document` / `faq` / `api_contract` / `snippet`）、`categoryId`（仅 FAQ）、`editorialState`（`draft` / `in_review` / `approved` / `archived`）、`locale`、`limit`（1..50，默认 20）、`offset`（0..10000） |
| `get_document` | 读文档元数据、当前草稿的强 `etag`、编校状态、Markdown 导出与 `lossyBlocks` | `documentId` | `locale` |
| `list_document_annotations` | 列出文档的行内批注线程与评论 | `documentId` | `locale`、`status`（`open` / `resolved` / `all`，默认 `all`） |
| `list_faqs` | 列出项目的 FAQ 及其分类与语言变体摘要 | `projectId` | `categoryId`、`limit`（1..100，默认 50）、`cursor` |
| `get_faq` | 读 FAQ 的问题、草稿 Markdown、强 `etag`、编校状态、`lossyBlocks`、分类与关联文档 | `faqId` | `locale` |
| `get_project_governance` | 读项目治理看板：待复审、过期、坏链、无负责人等 | `projectId` | `spaceId`、`issueType`（逗号分隔：`needs_review` / `expired` / `broken` / `unassigned`）、`ownerUserId`（或 `unassigned`）、`editorialState`、`sort`（`urgency` / `broken_desc` / `review_date_asc` / `expiration_date_asc`，默认 `urgency`）、`limit`（1..50）、`cursor` |
| `list_api_definitions` | 列出 API 定义及其最新修订摘要 | `projectId` | `lifecycle`（`active` / `archived` / `all`，默认 `active`）、`limit`（1..100，默认 50）、`cursor` |
| `get_api_contract` | 读某个 API 定义修订的规范化只读契约 | `apiDefinitionId` | `revision`（省略为最新修订） |
| `list_assets` | 列出项目的有效素材，可按目录或 SHA-256 过滤（用于去重） | `projectId` | `folderId`、`sha256`（64 位十六进制）、`limit`（1..100，默认 50）、`cursor` |
| `get_asset` | 读素材元数据、最新不可变版本摘要、SHA-256 与强 `etag` | `assetId` | 无 |

## 写工具

`audience` 取值：`Public`、`Customer`、`Partner`、`Internal`、`Private`（大小写不敏感）。`idempotencyKey` 为 16..128 位 `[A-Za-z0-9_-]`，用于安全重试。

| 工具 | 用途 | 必填 | 可选 |
| --- | --- | --- | --- |
| `create_project` | 在组织内新建项目（需组织管理员） | `organizationId`、`name`、`defaultLocale` | `idempotencyKey` |
| `create_space` | 在项目内新建知识空间（需项目管理员） | `projectId`、`name` | `slug`、`description`、`defaultLocale`、`defaultAudience`、`ownerUserId`、`ownerTeamId`、`coverImageAssetId`、`idempotencyKey` |
| `create_space_folder` | 在空间树里新建文件夹（最深 10 层；只能位于根或另一文件夹下） | `spaceId`、`name` | `parentNodeId`、`slug`、`position`、`idempotencyKey` |
| `create_document_draft` | 新建文档与初始草稿 | `spaceId`、`title`、`markdown` | `parentNodeId`、`position`（从 1 起，省略追加到末尾）、`slug`（省略自动分配）、`locale`（默认空间或项目默认语言）、`audience`（默认空间默认值）、`assetRefs` |
| `update_document_draft` | 用 Markdown 替换现有草稿，乐观锁 | `documentId`、`etag`、`markdown` | `locale`、`title`（省略保留原标题）、`confirmLossyOverwrite`、`assetRefs` |
| `submit_document_for_review` | 把当前草稿快照为精确修订并提交人工审核 | `documentId`、`etag` | `locale`、`note` |
| `add_document_annotation` | 新建行内批注线程，或回复已有线程；不改草稿与 `etag` | `documentId`、`body`（1..4000 字符） | `locale`、`threadId`（有值则为回复）、`blockId`、`quote`、`mentionedUserIds` |
| `upsert_faq_draft` | 新建 FAQ，或替换现有 FAQ 草稿 | `projectId`、`question`、`answerMarkdown` | `faqId`（有值即为更新）、`etag`（提供 `faqId` 时必填）、`locale`、`audience`、`confirmLossyOverwrite` |
| `submit_faq_for_review` | 把 FAQ 当前草稿快照为精确修订并提交人工审核 | `faqId`、`etag` | `locale`、`note` |
| `import_asset_from_url` | 抓取网络图片创建素材，按 SHA-256 去重 | `projectId`、`url` | `name`、`defaultAltText`（≤ 2000 字符）、`folderId`、`idempotencyKey` |
| `upload_asset` | 上传 base64 编码的小图片或 PDF，按 SHA-256 去重 | `projectId`、`name`、`mediaType`、`contentBase64` | `defaultAltText`（≤ 2000 字符）、`folderId`、`idempotencyKey` |

`upload_asset` 的 `mediaType` 取值：`image/png`、`image/jpeg`、`image/webp`、`image/svg+xml`、`application/pdf`。

## 桥接工具

| 工具 | 用途 | 必填 | 可选 |
| --- | --- | --- | --- |
| `upload_local_asset` | 从运行 `docfabric mcp` 的机器上传本地图片或 PDF，文件内容不经过模型 | `projectId`、`filePath` | `name`、`defaultAltText`（≤ 2000 字节）、`folderId`、`idempotencyKey` |

## 字段说明

- **`etag`**：草稿的强 ETag，由 `get_document` / `get_faq` 返回，写入与提审时必须回传当前值。每次写入后都会变化。
- **`lossyBlocks`**：`get_document` / `get_faq` 返回的字段，列出草稿中无法经 Markdown 往返的富块类型：`drawingBlock`、`snippetRef`、`documentRef`、`apiRef`。非空时整篇覆写必须带 `confirmLossyOverwrite: true`。
- **`parentNodeId`**：`get_space_tree` 返回的节点 ID。传文档节点表示「文档套文档」，传文件夹节点表示挂在文件夹下，省略表示空间根。
- **`assetRefs`**：对象，键为 Markdown 里图片的相对路径（如 `./imgs/hero.png`），值为已有的 `assetId`。
- **`locale`**：BCP-47 语言标签（如 `zh-CN`、`en`）。省略时取空间或项目默认语言，或第一个已有变体。

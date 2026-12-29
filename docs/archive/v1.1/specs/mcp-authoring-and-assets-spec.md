# DocFabric 管理侧 MCP 建模、素材能力与本地传图功能规格（`P3-E15`）

- Status: **Implemented & Verified — `P3-E15` Closed Out**（2026-12-12 `P3-T070`～`P3-T074` 全部 Done / `self_review_passed`，两轮真实隔离全栈验收与 10 项根级门禁通过，见 [P3-T074 证据](../issues/evidence/P3-T074.md)）
- ADR: [ADR-072](../adr/ADR-072-mcp-authoring-and-asset-ingestion.md)
- 沿用基线：OpenAPI `0.98.0`（290 操作不变）、迁移 `0001`～`0005`（146 表不变）、无状态 Streamable HTTP MCP 协议（[mcp-server-spec.md](./mcp-server-spec.md)）。

---

## 1. MCP `initialize.instructions` 与树模型指引

### 1.1 `mcp.Server` 扩展（`backend/internal/mcp/server.go`）
- `ServerConfig` 新增可选字段 `Instructions string`。
- `handleInitialize` 在构造返回结果时，若 `strings.TrimSpace(s.cfg.Instructions) != ""`，在 `result` 顶层返回 `"instructions": s.cfg.Instructions`。
- 读者侧 `/{mountPrefix}/_mcp` 不设置（保持 `initialize` 响应不变）；管理侧 `/mcp/v1` 返回以下精简明确的结构化指引（要点）：
  1. **权限与草稿红线**：写操作仅创建容器、素材或 `WorkingCopy` 草稿与提交审阅，绝不批准或发布上线；
  2. **Space 树建模规则（最多 10 层）**：
     - **文档套文档（父 Document + 子 Document）**：传入父文档返回的 `nodeId` 作为子文档 `parentNodeId`。当某一章/节本身含有引言、导读或正文（如 `README.md`、`index.md`、`0.md`）时使用，读者点击父节点可直接阅读正文且侧栏可展开子节；
     - **目录套文档（Folder + Document / 子 Folder）**：先用 `create_space_folder` 建目录再传其 `nodeId` 作为 `parentNodeId`。当节点仅作纯结构分组（无正文）或**下面仍需继续创建子 Folder** 时使用；
     - **强约束**：`folder` 只能挂载在 Space 根或已有 `folder` 下，**严禁在 `document` 节点下创建 `folder`**；
  3. **图片引用规则**：本地图片优先调用 `upload_local_asset`（本地 `docfabric mcp` 桥接提供）或 `upload_asset`（小图）/ `import_asset_from_url` 获取 `assetId`，再在 `create_document_draft` / `update_document_draft` 中通过 `docfabric://asset/{assetId}` 或 `assetRefs` 绑定为正式 KDoc 图片块。

### 1.2 工具描述自解释加固
- `create_space_folder`：`description` 明确“仅可在 Space 根或 `kind='folder'` 节点下创建，严禁挂在 `document` 节点下；若章节本身包含正文请直接建父 Document 再挂子 Document”。
- `create_document_draft`：`parentNodeId` 参数说明明确“`folder` 或 `document` 节点的 `nodeId`（来自 `get_space_tree` / `create_space_folder` / `create_document_draft`）；传 `folder` 为目录套文档，传 `document` 为文档套文档；省略则挂于根节点”。
- `get_space_tree`：`description` 明确返回节点的 `nodeId` 与 `kind`（`folder` / `document`）可直接用于后续挂载 `parentNodeId`。

---

## 2. 管理侧 `/mcp/v1` 新增与增强工具清单

> 所有工具保持既有 Bearer-only 鉴权、Token `OrganizationScope` 跨组织掩码（`NOT_FOUND`）、`read_only` 写拦截（`tools/list` 隐藏 + `tools/call` 返 `TOKEN_SCOPE_READ_ONLY`）、`core_change_audit` 事务审计（`docfabric.operation = 'mcp.<tool>'`）以及红线禁词约束。

### 2.1 新增只读工具（3 个）

| 工具名 | 入参 Schema | 权限与过滤 | 返回要点 |
| --- | --- | --- | --- |
| `list_organizations` | `{}`（严格无未知字段） | 仅返回当前主体有成员关系的组织；若 Token 绑定 `OrganizationScope`，仅返回该组织 | `{ items: [{ organizationId, name, description, role, createdAt }] }` |
| `list_assets` | `{ projectId: string, folderId?: string, sha256?: string (64位十六进制), limit?: 1..100, cursor?: string }` | 需目标 Project 可读权限；跨组织返回 `NOT_FOUND` | `{ items: [{ assetId, projectId, folderId, name, defaultAltText, currentVersion, latestMediaType, latestByteSize, latestSha256, etag }], nextCursor }` |
| `get_asset` | `{ assetId: string }` | 需所属 Project 可读权限；已清理/无权返回 `NOT_FOUND` | `{ assetId, projectId, folderId, name, defaultAltText, currentVersion, latestVersion: { version, mediaType, byteSize, sha256, createdAt }, etag }` |

### 2.2 新增受控写工具（5 个，仅 `read_write` Token 可见可用）

| 工具名 | 核心入参 | 权限与校验规则 | 返回要点 |
| --- | --- | --- | --- |
| `create_project` | `{ organizationId: string, name: string, defaultLocale: string, idempotencyKey?: string }` | 需目标组织 `administrator` 角色；复用 Core `project_create_requests` 幂等与自动授予创建者项目 `administrator` | `{ projectId, organizationId, seq, slug, name, defaultLocale, etag }` |
| `create_space` | `{ projectId: string, name: string, slug?: string, description?: string, defaultLocale?: string, defaultAudience?: "Public"\|"Customer"\|"Partner"\|"Internal"\|"Private"\|..., ownerUserId?: string, ownerTeamId?: string, coverImageAssetId?: string, idempotencyKey?: string }` | 需 Project `administrator` 角色且 Project 未归档；复用 `space_create_requests` 幂等与 slug 分配 | `{ spaceId, projectId, slug, name, defaultLocale, defaultAudience, etag }` |
| `create_space_folder` | `{ spaceId: string, name: string, parentNodeId?: string, slug?: string, position?: integer (>=1), idempotencyKey?: string }` | 需 Space 树编辑权限（`canManageSpaceTree`）且未归档；`parentNodeId` 为空或同 Space `folder`（若为 `document` 返回 `VALIDATION_FAILED`）；受 10 层树深与 `space_folder_create_requests` 幂等约束 | `{ nodeId, spaceId, kind: "folder", parentNodeId, position, name, slug, etag }` |
| `import_asset_from_url` | `{ projectId: string, url: string, name?: string, defaultAltText?: string, folderId?: string, idempotencyKey?: string }` | 需 Project `edit` 权限（`assetEdit`）且未归档；先按拉取后字节 `sha256` 在同 Project 活跃素材查重（命中直接复用）；复用 SSRF 客户端与 `validateAndNormalizeFetchedImage` | `{ assetId, projectId, version, name, mediaType, byteSize, sha256, etag, reused }` |
| `upload_asset` | `{ projectId: string, name: string, mediaType: string, contentBase64: string, defaultAltText?: string, folderId?: string, idempotencyKey?: string }` | 需 Project `edit` 权限且未归档；受 `/mcp/v1` `1 MiB` 总请求体限制（适合小图）；严格校验 `base64` 与 `validateAdminMedia`（PNG/JPEG/WebP/SVG/PDF）；按同 Project `sha256` 去重 | `{ assetId, projectId, version, name, mediaType, byteSize, sha256, etag, reused }` |

### 2.3 既有文档草稿工具增强（2 个）

1. **`create_document_draft`** 新增可选参数：
   - `position?: integer (>=1)`：支持将新文档插入到同父节点列表的指定 1-based 位置（越界返回 `VALIDATION_FAILED`；省略则追加到末尾），便于 AI Agent 按章节目录顺序建树；
   - `assetRefs?: Record<string, string>`：映射表 `{ "<markdown-image-ref>": "<assetId>" }`，将正文内引用（含相对路径、空格路径、`<img src=...>` 提取结果）绑定为正式 KDoc `image` 节点。
2. **`update_document_draft`** 新增可选参数：
   - `assetRefs?: Record<string, string>`：同上（保持强 `etag`、`If-Match` 冲突返回 `PRECONDITION_FAILED` 与富块覆写确认 `confirmLossyOverwrite`）。
3. **统一 `assetId` 安全校验（两工具共用）**：
   - 正文通过 `docfabric://asset/{assetId}` 直接引用或通过 `assetRefs` 映射的每一个 `assetId`，必须在同一 Core 事务内校验属于目标 `project_id` 且未被标记清理/删除；任意跨项目或不存在的 `assetId` 拒绝写入并返回 `NOT_FOUND` 或 `VALIDATION_FAILED`（绝不泄露跨项目素材是否存在）。

---

## 3. `transfer/markdown` 通用解析增强

1. **安全提取 `<img ...>`（`backend/internal/transfer/markdown/parse.go`）**：
   - **块级 `HTMLBlock`**：识别仅由单个 `<img ...>`（及可选 `<br>` / `<br/>` / 空白）构成的块，解析其属性提取 `src`（支持双引号、单引号或无引号属性）与 `alt`；对 `width`/`height`/`class`/`style`/`on*` 等属性一律忽略，不发 `html_stripped` 误告警；若含多标签混合块或危险协议（`javascript:`、`data:`），保持现有剥离与告警逻辑。
   - **行内 `RawHTML`**：识别行内 `<img ...>` 自闭合/开标签并转为 `trailingBlocks` 图片节点（与现有 Markdown `*ast.Image` 一致）。
2. **路径规范化与 `docfabric://asset/{assetId}` 识别**：
   - `handleImage(dest, alt)` 识别前缀 `docfabric://asset/`：校验后缀符合 `idPattern` 后生成对应 `ImportImageRef`，由 Core 校验绑定为 KDoc `image` 节点；
   - 对非 `http(s)://` 且非 `docfabric://asset/` 的路径，在进入 `ResolveLocalImage` / `assetRefs` 查找前兼容原始路径与 `url.PathUnescape` 解码路径（支持 `./imgs/hero (1).png` 与 `./imgs/hero%20(1).png` 等价匹配）。
3. **KDoc `image` 节点结构不变**：仍为 `{ "type": "image", "id": "<blockId>", "attrs": { "assetId": "<realAssetId>", "altText": "..." } }`。

---

## 4. 本地 `docfabric` CLI 与 `docfabric mcp` 桥接扩展

### 4.1 保持纯标准库单静态二进制
- `backend/cmd/docfabric` 继续不引入任何第三方库（[go.mod](file:///Users/xiaogang/github/jacktea/DocFabric/backend/go.mod) 零变更），支持 `CGO_ENABLED=0` 构建。

### 4.2 `docfabric mcp` 本地桥接工具 `upload_local_asset`
- **Core REST Base URL 解析**：若显式传入 `--api-base-url`（或配置 `baseUrl` / `DOCFABRIC_BASE_URL`），直接使用并归一化到 `/api/v1`；否则从 `--endpoint` 剥离尾部 `/mcp/v1`（若存在）后拼接 `/api/v1`。
- **`tools/list` 注入条件**：仅当 `endpoint` 为管理侧（非 `/_mcp`）且上游返回的 `tools` 中存在写工具（如 `upload_asset` 或 `create_document_draft`）时，在返回的 `tools` 数组注入 `upload_local_asset` 定义；当使用 `read_only` Token 或读者侧 `/_mcp` 时**绝对不注入**。
- **`tools/call` 本地拦截执行**：
  - 入参 Schema：`{ projectId: string (必填), filePath: string (必填), name?: string, defaultAltText?: string, folderId?: string, idempotencyKey?: string }`，严格禁止未知字段；
  - 执行流：
    1. 读取本地常规文件 `filePath`（拒绝目录、设备文件、空文件、不存在文件）；
    2. 媒体格式探测与 `.avif` 本地转码：
       - 若扩展名为 `.avif` 或文件头含 `ftypavif`/`ftypavis`，自动探测宿主机可用工具按优先级转码为 PNG（macOS `/usr/bin/sips -s format png` → `avifdec` → `magick` → `ffmpeg`）；转码产物落临时文件读取并立即清理；若宿主机无可用转换器，返回结构化工具错误 `code: "UNSUPPORTED_MEDIA_TYPE"`（附清晰安装建议）；
       - 非 `.avif` 允许 PNG、JPEG、WebP、SVG、PDF（及 GIF 自动兼容策略），校验解码后大小 `<= 8 MiB`；
    3. 计算字节 `sha256`，先通过上游 `/mcp/v1` 调用 `list_assets(projectId, sha256)` 查重；命中则直接返回 `{ assetId, projectId, version, name, mediaType, byteSize, sha256, etag, reused: true }`；
    4. 未命中则构造 `POST {apiBaseUrl}/projects/{projectId}/assets`（携带 Bearer Token、`Idempotency-Key`、`validation: "adminMedia"`、`content` base64）上传，返回 `{ assetId, projectId, version, name, mediaType, byteSize, sha256, etag, reused: false }`。

### 4.3 `docfabric asset upload` 通用 CLI 子命令
- 用法：`docfabric asset upload <file-path> --project <projectId> [--name <name>] [--alt <text>] [--folder <folderId>] [--idempotency-key <key>] [--json]`
- 与 `upload_local_asset` 共享同一套本地读盘、`.avif` 转码、SHA-256 查重与 REST 上传函数；支持退出码 `0..5` 与 `--json` 输出；Token 绝不回显。

---

## 5. 验收测试矩阵（`P3-T074`）

1. **S1 协议引导与红线静态回归**：验证 `initialize.instructions` 存在且读者侧不变；验证 `/mcp/v1` 注册表仍不包含任何 `approve`/`reject`/`activate`/`rollback`/`deactivate`/`purge`/`delete`/`permission`/`role`/`member`/`token`/`oidc`/`secret` 子串；验证 `read_only` Token 在直连 `/mcp/v1` 与经过 `docfabric mcp` 桥接时均隐藏 `upload_local_asset` 与所有写工具，强调用均拒写。
2. **S2 Markdown `<img>` 与 `docfabric://asset/` 单元测试**：覆盖块级/行内 `<img src=... alt=... width=.../>` 提取、恶意 `<script>`/`javascript:` 拦截、空格路径 `./imgs/hero (1).png`、`assetRefs` 绑定及跨项目 `assetId` 越权拒绝。
3. **S3 容器与素材 MCP 工具集成测试**：`list_organizations` → `create_project` → `create_space` → `create_space_folder`（含 `document` 下禁止建 `folder` 负向断言、10 层深度上限、幂等重放）→ `list_assets` / `get_asset` / `upload_asset` / `import_asset_from_url`（含 SHA-256 去重与 `core_change_audit` 审计记录 `mcp.<tool>`）。
4. **S4 `docfabric mcp` 本地传图与 `.avif` 转码测试**：单测覆盖 `upload_local_asset` 注入/隐藏、`read_only` 隔离、SHA-256 查重复用、`.avif` 转码成功与无转换器错误封套、`8 MiB` 超限拒收、`docfabric asset upload` CLI 退出码。
5. **S5 真实全栈 + `/Users/xiaogang/github/MDE` 轻量典型样本验收（两轮隔离）**：
   - 在真实隔离栈（PostgreSQL + RustFS + Meilisearch + Core + Worker + `site-renderer` + `docfabric`）下，由调用方经 `docfabric mcp` 完成以下 **4 本代表性轻量书目 + 1 张大图** 导入草稿并验证管理端浏览与站点预览/渲染：
     1. `kamil`（2 篇，10 图，`644 KB`）：建独立 Project + Space，基础闭环；
     2. `pattern-hatching`（34 篇，30 图，`6.7 MB`）：`<img src="img/cover.webp" .../>` 解析，同时验证「目录套文档」与「文档套文档」（`ch1/0.md` 挂 `ch1/1.md`～`ch1/2.md`）；
     3. `auto-test`（16 篇，81 图，`12 MB`）：空格路径（`./imgs/hero (1).png`）、跨目录相对图（`../tools/img/mf.jpg`）、`.png`/`.jpg`/`.svg` 混合；
     4. `rest/api-design-patterns`（属于 `rest/`，约 `12 MB` 范围内）：嵌套子书 + `cover.avif` 本地转码入库与预览；
     5. 抽测单张大图 `code/imgs/fig-ch30-0.png`（`6.8 MB`）：验证 `upload_local_asset` 突破 `/mcp/v1` `1 MiB` 限制完整入库并绑定文档。
   - 验证全部仅落 `WorkingCopy` 草稿（`document_revisions` 为 `0`，无自动批准或上线），且全仓根级门禁全绿。

---

## 6. 明确非目标（Non-goals）

- 不实现绑定 `/Users/xiaogang/github/MDE` 或任何特定本地目录约定的专用扫描/导入命令；
- 不修改 OpenAPI `0.98.0` 操作数或新增数据库迁移；
- 不在 `/mcp/v1` 开放批准、发布、回滚、删除或权限写操作；
- 不修改读者侧 `/_mcp` 协议行为；
- 不在 Core 直接放行原生 `.avif` 字节入库。

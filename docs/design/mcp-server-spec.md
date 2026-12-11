# DocFabric 双端 MCP Server 功能规格（`P3-E12`）

- Status: **Implemented — Done**（2026-12-11；`P3-T050`～`P3-T055` 全部交付并通过两轮真实隔离全栈验收，证据 [P3-T055](../issues/evidence/P3-T055.md) · [报告](../issues/evidence/P3-T055-report.json)）
- ADR: [ADR-069](../adr/ADR-069-dual-mcp-server.md)
- Scope: 迁移 `0004_mcp_and_token_scopes.sql`、OpenAPI `0.97.0`、Core 只读 API 令牌全局守卫、Go 无状态管理侧 MCP（`/mcp/v1`）、`site-renderer` 无状态读者侧 MCP（`/{mountPrefix}/_mcp`）、共享协议 fixtures（`api/fixtures/mcp-protocol.json`）及管理端轻量接入 UI。

---

## 1. 传输层与 JSON-RPC 2.0 协议矩阵

双端 MCP Server（`/{mountPrefix}/_mcp` 与 `/mcp/v1`）均实现**无状态 Streamable HTTP**，不引入第三方 MCP SDK 进程或 Redis/SSE 状态库。

### 1.1 HTTP 方法、头信息与包体边界

| 维度 | 管理侧 `/mcp/v1`（Go `docfabric-server`） | 读者侧 `/{mountPrefix}/_mcp`（TS `site-renderer`） |
| --- | --- | --- |
| 请求方法 | 仅 `POST`；`GET` / `DELETE` / `PUT` / `PATCH` 一律 `405` + `Allow: POST` | 同左 |
| `OPTIONS` 预检 | 不开启通配符 CORS（同源或客户端直连） | 公开站可不开放跨源凭证；受限站禁通配 CORS |
| `Content-Type` | 媒体类型主值必须为 `application/json`，否则 `415 Unsupported Media Type` | 同左 |
| `Accept` | 允许 `application/json`、`application/json, text/event-stream`、`*/*` 或省略；始终返回 `application/json` | 同左 |
| 最大请求体 | `1 MiB`（`1,048,576` 字节），超限返回 `413 Payload Too Large` | `128 KiB`（`131,072` 字节），超限返回 `413 Payload Too Large` |
| JSON-RPC 批量数组 | 不支持；顶层为 `[...]` 返回 HTTP `200` + JSON-RPC `-32600 Invalid Request` | 同左 |
| Notification（无 `id`） | 校验为合法 JSON-RPC 2.0 通知（如 `notifications/initialized`）后返回 `202 Accepted`（空体） | 同左 |
| 会话头 `Mcp-Session-Id` | 不下发、不要求；客户端即使携带也保持无状态幂等处理 | 同左 |
| 安全响应头 | `Cache-Control: no-store`、`X-Content-Type-Options: nosniff` | 公开：`Cache-Control: no-store`、`X-Content-Type-Options: nosniff`；受限追加 `no-store, private`、`Vary: Cookie, Authorization`、`X-Robots-Tag: noindex, nofollow` |

### 1.2 版本号协商与基础 JSON-RPC 方法

- **支持协议版本**：`["2025-06-18", "2025-03-26"]`（默认首选 `"2025-06-18"`）。
- `initialize`：
  - 若 `params.protocolVersion` 在支持列表内，原样回显该版本；否则回显 `"2025-06-18"`；
  - 返回 `capabilities`：管理侧 `{ tools: { listChanged: false } }`；读者侧 `{ tools: { listChanged: false }, resources: { subscribe: false, listChanged: false } }`；
  - 返回 `serverInfo`：管理侧 `{ name: "docfabric-admin-mcp", version: "0.97.0" }`；读者侧 `{ name: "docfabric-reader-mcp", version: "0.97.0" }`（禁止携带 `siteId` / `projectId` / `organizationId`）。
- `notifications/initialized`（或 `notifications/cancelled`）：返回 `202 Accepted`。
- `ping`：返回 `{}`。
- `tools/list`：返回当前主体可见的工具列表（无分页需求，单次完整返回；每个工具含 `name`、`description`、`inputSchema`、`annotations`）。
- `tools/call`：校验 `params.name`（未知工具返回 `-32602 Invalid params` 或在工具未授权/被只读令牌隐藏时返回 `isError: true` + `code: "TOKEN_SCOPE_READ_ONLY"` / `"TOOL_NOT_FOUND"`）与 `params.arguments`（须为 JSON 对象）。
- `resources/list` / `resources/read`：仅读者侧声明；管理侧调用返回 `-32601 Method not found`。

### 1.3 三层错误模型

1. **HTTP 传输与鉴权错误**：
   - `401 Unauthorized`（`WWW-Authenticate: Bearer`）：未提供凭证、凭证无效/过期/撤销、携带 Cookie 调用 `/mcp/v1`、停用用户、受限站未登录；
   - `403 Forbidden`：受限站已登录但无 Project 有效读权限、或 `read_only` Bearer 令牌访问 REST `/api/v1/*` 写接口、`must_change_password` 阻断；
   - `404 Not Found`：站点不存在、未激活/已停用、或（已通过鉴权的）站点关闭了 `mcpEnabled`；
   - `405 Method Not Allowed`（`Allow: POST`）、`413 Payload Too Large`、`415 Unsupported Media Type`。
2. **JSON-RPC 协议错误（HTTP `200`，`{ "jsonrpc": "2.0", "id": ..., "error": { "code", "message", "data" } }`）**：
   - `-32700` Parse error：非法 JSON；
   - `-32600` Invalid Request：非 `jsonrpc: "2.0"`、批量数组、缺合法 `method`；
   - `-32601` Method not found：未知 JSON-RPC 方法（或管理侧调用 `resources/*`）；
   - `-32602` Invalid params：`params` 类型错误、缺失/非法工具参数名；
   - `-32603` Internal error：未预期服务端故障（禁止泄露堆栈或内部 SQL）。
3. **MCP 工具执行错误（HTTP `200`，`result.isError: true`）**：
   - `content`: `[{ type: "text", text: JSON.stringify(errObj) }]`
   - `structuredContent`: `errObj = { code, message, retryable, details? }`
   - 典型业务错误码：`NOT_FOUND`（跨组织/无权目标统一掩码）、`FORBIDDEN`、`TOKEN_SCOPE_READ_ONLY`、`ARCHIVED`（项目/空间归档）、`PRECONDITION_FAILED`（`etag` 不匹配，附 `details.currentEtag`）、`LOSSY_OVERWRITE_REQUIRES_CONFIRMATION`（附 `details.lossyBlocks`）、`VALIDATION_FAILED`、`SEARCH_UNAVAILABLE`、`RATE_LIMITED`。

---

## 2. 双端安全与隔离矩阵

### 2.1 读者侧 `/{mountPrefix}/_mcp` 响应矩阵

| 场景 | `GET` / `DELETE` | `POST` 未认证 | `POST` 无项目权限 | `POST` 已授权 / 公开 |
| --- | --- | --- | --- | --- |
| 公开站 + `mcpEnabled=true` + 已激活 | `405`（`Allow: POST`） | `200`（匿名可读） | — | `200` |
| 公开站 + `mcpEnabled=false` | `405` | `404` | — | `404` |
| 受限站 + 无论 `mcpEnabled` 为何 | `405` | `401`（`WWW-Authenticate: Bearer`，**零泄露**） | `403`（**零泄露**） | `mcpEnabled ? 200 : 404` |
| 站点未激活 / 已停用 / 入口不存在 | `404` | `404` | `404` | `404` |

- 受限站点 **401 不返回 HTML 登录页**，而是返回标准 JSON 问题体（`{ code: "UNAUTHENTICATED", status: 401, title: "Authentication required" }`）与 `WWW-Authenticate: Bearer`，保障 MCP 客户端清晰识别鉴权失败。
- 公开站点 `robots.txt` 在现有默认禁止列表（`/_auth/`、`/_gateway/`、`/search`）后追加 `Disallow: /_mcp`。
- `site_redirects` 将 `/_mcp` 加入保留前缀，防止任何站点创建覆盖或劫持 `/_mcp` 的重定向。

### 2.2 管理侧 `/mcp/v1` 与全局 `read_only` 令牌矩阵

| 凭证形态 | `/mcp/v1` `tools/list` | `/mcp/v1` 只读工具 | `/mcp/v1` 写工具 | `/api/v1/*` `GET/HEAD` | `/api/v1/*` 写操作 |
| --- | --- | --- | --- | --- | --- |
| 仅 `docfabric_session` Cookie（无 Bearer） | `401`（拒收 Cookie） | `401` | `401` | 现有控制台行为 | 现有控制台行为 |
| 撤销 / 过期 / 停用用户 Bearer | `401` | `401` | `401` | `401` | `401` |
| `must_change_password = true` Bearer | `401` / 阻断 | 阻断 | 阻断 | 现有行为 | 现有行为 |
| `read_only` Bearer Token | 仅返回 **11 个只读工具** | 按组织与实时 RBAC 放行 | `isError: true` + `TOKEN_SCOPE_READ_ONLY` | 按组织与实时 RBAC 放行 | **`403 FORBIDDEN`** |
| `read_write` Bearer Token（含存量令牌） | 返回 **17 个工具**（11 读 + 6 写） | 按组织与实时 RBAC 放行 | 按组织与实时 RBAC + 归档/乐观锁/富块守卫 | 按组织与实时 RBAC 放行 | 按组织与实时 RBAC 放行 |

---

## 3. 读者侧 MCP 工具与资源清单（`/{mountPrefix}/_mcp`）

数据源：**仅当前 Site 的 Active Publication Manifest、已校验 Payload 与 `/api/v1/public/sites/{siteId}/search`**；零 `WorkingCopy`、零批注、零内部 ID（`siteId`/`projectId`/`organizationId`）。

### 3.1 只读工具清单（6 个）

1. **`get_site_info`**
   - 入参：`{}`（无必填字段）
   - 返回：`{ name, description, defaultLocale, locales, templateId, capabilities: { hasFaq, hasApi, searchEnabled }, llmsTxtAvailable }`
2. **`list_navigation`**
   - 入参：`{ locale?: string }`（可选 Locale，缺省取站点 `defaultLocale`）
   - 返回：`{ locale, fallbackApplied, sections: Array<{ title, items: Array<{ title, route, kind, children? }> }> }`
3. **`search_docs`**
   - 入参：`{ query: string (min 1, max 200), locale?: string, kind?: "document" | "faq" | "api", limit?: integer (1..20, default 10) }`
   - 行为：透传请求至 Core `GET /api/v1/public/sites/{siteId}/search`（受限站透传凭证；公开站不带凭证），将命中结果映射为 `{ total, searchMode, items: Array<{ kind, title, route, locale, snippet, categoryName? }> }`
4. **`get_page`**
   - 入参：`{ route: string (min 1, max 512), includeFrontmatter?: boolean (default false) }`
   - 行为：按标准化路由（自动剥去/容忍可选 `.md` 后缀与 `mountPrefix` 归一化）匹配当前 Active Publication 中的 Document / FAQ / API / 索引页，复用 `renderMarkdownPage` 序列化正文；找不到返回 `isError: true` + `NOT_FOUND`
   - 返回：`{ kind, title, route, locale, updatedAt?, markdown }`
5. **`list_faqs`**
   - 入参：`{ locale?: string, category?: string, limit?: integer (1..50, default 20), offset?: integer (>=0, default 0) }`
   - 返回：`{ total, categories: Array<{ key, name, count }>, items: Array<{ title, route, locale, summary, categories }> }`
6. **`get_api_operation`**
   - 入参：`{ route?: string, operationId?: string, method?: string, path?: string }`（至少提供 `route` 或 `operationId` 或 `(method + path)`）
   - 行为：从 Active Publication 的冻结 `ApiPayload` 读取单个操作契约详情与请求/响应结构；不暴露源 OpenAPI 原文以外的任何后台信息
   - 返回：`{ apiTitle, apiVersion, route, method, path, operationId, summary, deprecated, parameters, requestBody, responses }`

### 3.2 只读资源（`resources/list` & `resources/read`）

- `docfabric://site/llms.txt`（`mimeType: "text/plain"`）：当 `distribution.llmsTxtEnabled` 为真时返回与 `/llms.txt` 一致内容；关闭时 `resources/read` 返回 `NOT_FOUND`。
- `docfabric://page/{route}`（`mimeType: "text/markdown"`）：当 `distribution.markdownEndpointsEnabled` 为真时返回对应页面完整 Markdown（含 frontmatter）；关闭或页面不存在返回 `NOT_FOUND`。

---

## 4. 管理侧 MCP 工具清单（`/mcp/v1`）

### 4.1 11 个只读工具（`read_only` 与 `read_write` 令牌均可用，受实时组织范围与 RBAC 过滤）

| 工具名 | 核心入参 | 复用领域边界与返回要点 |
| --- | --- | --- |
| `list_projects` | `{ limit?: 1..100, cursor?: string }` | 仅当前令牌 `OrganizationScope` 内且有读权限的 Project：`{ items: [{ projectId, seq, slug, name, archivedAt }], nextCursor }` |
| `list_spaces` | `{ projectId: string, limit?: 1..100, cursor?: string }` | 权限过滤 Space 列表：`{ items: [{ spaceId, seq, slug, name, defaultLocale, archivedAt }], nextCursor }` |
| `get_space_tree` | `{ spaceId: string, locale?: string }` | 统一单父级树（`folder` + `document`）：`{ spaceId, defaultLocale, nodes: [{ nodeId, parentNodeId, kind, title, slug, documentId?, editorialState?, sortOrder }] }` |
| `search_admin` | `{ projectId: string, query: string, spaceId?: string, editorialState?: string, locale?: string, limit?: 1..50 }` | 调用物理隔离的管理端 Meilisearch 索引，严格按 Space/Document 实时 `read` 权限裁剪（绝不泄露无权标题或计数） |
| `get_document` | `{ documentId: string, locale?: string, includeKdoc?: boolean }` | 返回元数据、当前 `WorkingCopy` 的 `etag`（供后续 `update_document_draft` 传参）、`editorialState`、Markdown 导出正文（复用 `transfer/markdown`）以及富块摘要 `lossyBlocks: string[]`（标注是否含 `drawingBlock`/`snippetRef`/`documentRef`/`apiRef`） |
| `list_document_annotations` | `{ documentId: string, locale?: string, status?: "open"\|"resolved" }` | 复用 [ADR-062](./ADR-062-document-inline-annotations-and-comments.md) 外置批注列表与锚点/评论详情 |
| `list_faqs` | `{ projectId: string, categoryId?: string, limit?: 1..100, cursor?: string }` | 返回项目 FAQ 条目列表及分类/状态元数据 |
| `get_faq` | `{ faqId: string, locale?: string }` | 返回 FAQ 问答正文（Markdown）、`etag`、审核状态与关联分类/文档摘要 |
| `get_project_governance` | `{ projectId: string, spaceId?: string, issueType?: string, limit?: 1..50, cursor?: string }` | 复用 [ADR-046](./ADR-046-project-governance-dashboard.md) 治理汇总与掩码清单 |
| `list_api_definitions` | `{ projectId: string, lifecycle?: "active"\|"archived", limit?: 1..100, cursor?: string }` | 返回项目 API 定义与最新修订号 |
| `get_api_contract` | `{ apiDefinitionId: string, revision?: integer }` | 返回只读规范化 API 契约（复用 `ADR-037`） |

### 4.2 6 个受控写工具（仅 `read_write` 令牌可见可用，强权限 + 归档冻结 + 事务审计）

| 工具名 | 核心入参 | 强约束与返回 |
| --- | --- | --- |
| `create_document_draft` | `{ spaceId: string, title: string, markdown: string, parentNodeId?: string, slug?: string, locale?: string, audience?: "public"\|"internal"\|"restricted" }` | 需目标 Space `edit` 权限且 Project/Space 未归档；`markdown` 经 `transfer/markdown.Parse` 校验转 KDoc V1；返回 `{ documentId, nodeId, locale, etag, warnings }` |
| `update_document_draft` | `{ documentId: string, etag: string, markdown: string, locale?: string, title?: string, confirmLossyOverwrite?: boolean }` | 需 `edit` 权限；强制比对 `WorkingCopy` 强 `etag`（失败 `PRECONDITION_FAILED` 附当前 `etag`）；若现有草稿含 `drawingBlock`/`snippetRef`/`documentRef`/`apiRef` 且未传 `confirmLossyOverwrite: true` 则拒写并返 `LOSSY_OVERWRITE_REQUIRES_CONFIRMATION`；经 `markdown.Parse` 落 KDoc V1，返回 `{ documentId, locale, etag, warnings, overwrittenRichBlocks }` |
| `submit_document_for_review` | `{ documentId: string, etag: string, locale?: string, note?: string }` | 需 `edit` 权限；先校验 `etag` 与当前 `WorkingCopy` 一致，按现有事务创建精确 `Revision` 并从 `draft` 提交至 `in_review`（**绝不自动批准**）；返回 `{ documentId, locale, revision, editorialState: "in_review" }` |
| `add_document_annotation` | `{ documentId: string, locale?: string, body: string, threadId?: string, blockId?: string, quote?: string }` | 复用 [ADR-062](./ADR-062-document-inline-annotations-and-comments.md)：`viewer`+ 可创建/回复，`threadId` 存在时追加回复，否则按 `blockId`/`quote`（可为空整篇/整块）新建 `open` 批注；不修改 `WorkingCopy` 与 `etag`；禁止绕过 `@mention` 权限校验 |
| `upsert_faq_draft` | `{ projectId: string, faqId?: string, etag?: string, question: string, answerMarkdown: string, locale?: string, confirmLossyOverwrite?: boolean }` | `faqId` 为空时新建 FAQ + 首篇草稿；非空时必填 `etag` 且执行相同的富块覆写确认保护；经 `markdown.Parse` 转 KDoc V1；返回 `{ faqId, locale, etag, warnings }` |
| `submit_faq_for_review` | `{ faqId: string, etag: string, locale?: string, note?: string }` | 校验 `etag` 并创建精确 FAQ Revision 提交 `in_review`（**绝不自动批准**） |

- **写操作事务审计**：上述 6 个写工具均在 `projectOperation` 同等事务模型下执行，调用 `set_config('docfabric.actor_id', principal.UserID, true)`、`set_config('docfabric.operation', 'mcp.<tool>', true)` 与随机 `mutation_id`，触发 `core_change_audit` 与正常 Outbox 事件（如管理搜索索引更新），**严禁绕过数据库审计上下文直接写入**。
- **红线禁令**：管理侧 MCP 工具注册表静态与集成测试共同断言绝不包含任何包含 `approve`、`reject`、`activate`、`rollback`、`deactivate`、`purge`、`delete`、`permission`、`role`、`member`、`token`、`oidc`、`secret` 的工具名。

---

## 5. OpenAPI `0.97.0` 与前向迁移 `0004` 增量规格

### 5.1 迁移 `backend/migrations/0004_mcp_and_token_scopes.sql`

```sql
-- Forward migration 0004: Reader MCP toggle and API token access scopes (ADR-069 / P3-T050).
-- Preserves 0001_core.sql, 0002_drawings.sql, and 0003_site_seo_and_redirects.sql byte-for-byte;
-- keeps 142 tables and 42 z_core_change triggers unchanged.

ALTER TABLE public.site_distribution_settings
    ADD COLUMN mcp_enabled boolean DEFAULT true NOT NULL;

ALTER TABLE public.identity_credentials
    ADD COLUMN access_scope text DEFAULT 'read_write'::text NOT NULL,
    ADD CONSTRAINT identity_credentials_access_scope_check
        CHECK (access_scope = ANY (ARRAY['read_only'::text, 'read_write'::text]));
```

### 5.2 OpenAPI `0.97.0`（272 操作不变）

- 新增 Schema：`ApiTokenAccessScope: { type: string, enum: [read_only, read_write] }`
- `OrganizationApiToken`：`required` 增加 `accessScope`，`properties.accessScope: { $ref: "#/components/schemas/ApiTokenAccessScope" }`
- `CreateOrganizationApiToken`：`properties.accessScope: { $ref: "#/components/schemas/ApiTokenAccessScope" }`（可选，服务端默认值 `read_write`）
- `SiteDistributionSettings`、`ReplaceSiteDistributionSettings`、`RuntimeSiteDistribution`：各增加必填 `mcpEnabled: { type: boolean }`。

---

## 6. 管理端轻量接入 UI 规格（`admin-web`）

严格遵循 `P2-E30` UI 卫生守卫（零过渡类、AA 对比度、`1440×900` & `390×844` 明暗双主题零横向溢出、焦点闭环）：

1. **站点「设置 → SEO 与 AI 分发」（`SiteSettingsDistributionSection.tsx`）**：
   - 开关组新增 `Switch`：「启用读者侧只读 MCP（`/_mcp`）」（`mcpEnabled`），支持实时脏状态检测、强 `If-Match` 保存与 `412` 保留用户输入；
   - 新增「读者侧 MCP 接入地址与客户端配置」只读卡片：
     - 展示当前站点解析出的只读端点（优先使用站点首选入口或平台托管入口 + `/_mcp`，无在线入口时明确提示「需先发布并绑定可用访问入口」）；
     - 公开站输出无鉴权 `mcpServers` JSON；受限站输出带 `"headers": { "Authorization": "Bearer <YOUR_API_TOKEN>" }` 的 JSON 模板并提示仅限有权成员凭证；
     - 提供「复制配置」按钮及 `aria-live="polite"` 状态播报。
2. **组织「API 令牌」（`ApiTokensView.tsx`）**：
   - 新建令牌弹窗增加「权限范围（`accessScope`）」单选/选择器：`read_write`（读写，默认）与 `read_only`（只读 — 仅允许读取 `/api/v1` 与调用 `/mcp/v1` 只读工具，禁止任何写入操作）；
   - 令牌列表表格新增「权限范围」列（`StatusBadge`：`读写` / `只读`）；
   - 页面底部新增可折叠「管理侧 MCP 接入指引」面板：展示当前控制台同源 `<origin>/mcp/v1` 端点、安全边界提示（仅接受 Bearer Token、写操作只落草稿/提审不直发线上）与一键复制 JSON 配置片段（绝不向导回填任何历史明文 Token）。

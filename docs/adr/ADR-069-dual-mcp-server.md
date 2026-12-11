# ADR-069 — DocFabric 双端 MCP Server（读者侧 `/_mcp` 与管理侧 `/mcp/v1`）

- Status: **Accepted**（2026-12-11 用户完成 4 项边界拍板；尚未开始代码实现）
- Date: 2026-12-11
- Scope: 迁移 `0004_mcp_and_token_scopes.sql`（保持 142 表与 42 个 `z_core_change` 触发器不变，保持 `0001`～`0003` 逐字节不变）、OpenAPI `0.96.0 → 0.97.0`（272 操作不变，向后兼容字段扩展）、Go 无状态 MCP 内核（`backend/internal/mcp/`）与管理侧 `/mcp/v1`、TS 无状态读者侧 MCP（`apps/site-renderer/src/lib/readerMcp.ts` 与 `/{mountPrefix}/_mcp`）、共享 MCP 协议 fixtures（`api/fixtures/mcp-protocol.json`）及管理端轻量接入 UI；计划批次 `P3-E12`（`P3-T050`～`P3-T055`）。

---

## Context

在完成 `v1.1` 批次 A（`P3-E11`：站点 SEO、301 重定向与 AI-Ready 静态分发，[ADR-068](./ADR-068-seo-redirects-and-ai-ready-distribution.md)）后，DocFabric 已经能够通过 `/llms.txt`、`/llms-full.txt` 与单页 `*.md` 向爬虫和开发者提供纯文本分发。但在主流 AI IDE（Cursor / Windsurf / Claude Code / VS Code Copilot）与自动化研发工作流场景中，仅靠静态文件仍存在两类断点：

1. **读者侧缺少交互式结构化检索与精确取页入口**：外部助手难以按站点导航结构探索目录、精准调用混合检索、按路由/语言获取单页 Markdown 正文、过滤 FAQ 列表或读取单个 OpenAPI 操作契约；且受限站点（`accessMode: restricted`）必须复用站点实时鉴权，绝不能泄露未授权内容。
2. **管理侧缺少受控写作与协同审核通道**：团队希望通过本地/远端 AI Agent 直接盘点知识空间、检索全编校状态、读取批注、起草或更新文档/FAQ 草稿、补充批注并发起「提交审阅」，同时必须严守 DocFabric 核心产品语义——AI 写入只进草稿并强制强 `If-Match` 乐观锁与富块损毁确认，绝不绕过人工审阅直接批准修订或激活线上站点；全链路必须携带真实操作者身份写入事务级审计日志，并支持签发只读 API 令牌实现最小权限隔离。

在 2026-12-11 的拍板中，用户明确确认了以下 4 项核心设计边界：

1. **传输协议形态**：采用**无状态 Streamable HTTP**（`POST` JSON-RPC 2.0 返回 `application/json`，`notifications/*` 返回 `202 Accepted`，`GET` / `DELETE` 返回 `405 Method Not Allowed` + `Allow: POST`），零新外部依赖、零服务端会话态，天然支持多副本水平扩展。
2. **读者侧 MCP 开关与保留路径**：在 `site_distribution_settings` 新增 `mcp_enabled boolean NOT NULL DEFAULT true`（前向迁移 `0004_mcp_and_token_scopes.sql`），站点可逐站即时启停；将 `/_mcp` 纳入 `site_redirects` 保留前缀与 `robots.txt` 默认 `Disallow: /_mcp`；受限站点**先实时鉴权再检查 `mcp_enabled`**，未认证 401、无权 403、零泄露。
3. **管理侧认证与 API 令牌能力边界**：`/mcp/v1` **仅接受 Bearer API Token**（明确拒收 `docfabric_session` Cookie 防 CSRF）；扩展 `identity_credentials` 新增 `access_scope text NOT NULL DEFAULT 'read_write' CHECK (access_scope IN ('read_only', 'read_write'))`（存量令牌自动兼容 `read_write`），`read_only` 令牌不仅在 `/mcp/v1` 隐藏写工具并服务端拒写，也在 Core `/api/v1/*` 全部写入口全局阻断非安全写操作。
4. **管理端轻量接入 UI 与富块覆写保护**：不新增站点或组织顶级页签（遵守 `P2-E30` UI 卫生守卫），在站点「设置 → SEO 与 AI 分发」补齐读者 MCP 开关与一键复制配置，在组织「API 令牌」页补齐权限级别选择与「管理侧 MCP 接入指引」；Markdown 更新文档/FAQ 草稿时若现有草稿含 `drawingBlock` / `snippetRef` / `documentRef` / `apiRef`，默认拦截并要求显式 `confirmLossyOverwrite: true` 后方可执行覆盖。

---

## Decision

### D1. 数据库前向迁移 `0004_mcp_and_token_scopes.sql`（142 表不变、零历史修改）

保持 [0001_core.sql](../../backend/migrations/0001_core.sql)、[0002_drawings.sql](../../backend/migrations/0002_drawings.sql) 与 [0003_site_seo_and_redirects.sql](../../backend/migrations/0003_site_seo_and_redirects.sql) 逐字节不变，保持 142 张表与 42 个 `z_core_change` 触发器不变，仅以增量列扩展两张既有配置/凭证表：

1. **`public.site_distribution_settings` 新增列**：
   - `mcp_enabled boolean NOT NULL DEFAULT true`
   - **零存量回填升级**：既有 Site 在 `site_distribution_settings` 缺行时，Core 读模型与内部解析默认返回 `mcpEnabled: true`；首次 `PUT` 时原子 upsert。
2. **`public.identity_credentials` 新增列与约束**：
   - `access_scope text NOT NULL DEFAULT 'read_write'`
   - `CONSTRAINT identity_credentials_access_scope_check CHECK (access_scope IN ('read_only', 'read_write'))`
   - 存量正式令牌与未显式指定 `accessScope` 的新建请求自动获得 `'read_write'`；内部/历史逻辑不破坏。

### D2. OpenAPI `0.96.0 → 0.97.0`（272 操作不变）与全局只读令牌守卫

1. **向后兼容扩展既有 REST Schema**（不增删 REST 操作数量，维持 272 个操作）：
   - 新增枚举：`ApiTokenAccessScope`（`"read_only" | "read_write"`）。
   - `OrganizationApiToken` 新增必填属性 `accessScope: ApiTokenAccessScope`。
   - `CreateOrganizationApiToken` 新增可选属性 `accessScope?: ApiTokenAccessScope`（省略时默认为 `"read_write"`，不破坏存量客户端）。
   - `SiteDistributionSettings`、`ReplaceSiteDistributionSettings`、`RuntimeSiteDistribution` 各自新增必填属性 `mcpEnabled: boolean`。
2. **独立 MCP 协议契约与共享 Fixtures**：
   - `/mcp/v1`（`docfabric-server`）与 `/{mountPrefix}/_mcp`（`site-renderer`）采用 MCP JSON-RPC 2.0 Streamable HTTP 协议，独立于 OpenAPI 272 个 REST 操作路径。
   - 新增共享契约校验固件 `api/fixtures/mcp-protocol.json`，约束 Go `backend/internal/mcp` 与 TypeScript `apps/site-renderer/src/lib/readerMcp.ts` 的请求解析、方法分发、版本号协商、HTTP 降级码与 JSON-RPC / `isError` 错误封套完全一致。
3. **全局只读 API 令牌守卫**：
   - `readRequestPrincipal` 解析并携带 `authPrincipal.AccessScope`（`read_only` / `read_write`）。
   - 对所有持 `read_only` Bearer Token 访问 `/api/v1/*` 的非安全方法（`POST`/`PUT`/`PATCH`/`DELETE`，含标准路由、`ImportHTTP`、`AI` 写/流式生成操作）统一在鉴权与入口边界返回 `403 FORBIDDEN`（先完成鉴权与组织归属校验，避免未认证越权探测）；`read_only` 令牌不得绕过 `/mcp/v1` 直接调用 REST 写接口篡改内容。

### D3. 共享无状态 Streamable HTTP 协议轮廓

双端 MCP Server 严格采用统一无状态轮廓：

1. **方法与响应码**：
   - 仅支持 `POST`（`Content-Type` 媒体类型主值必须为 `application/json`，否则 `415 Unsupported Media Type`）；
   - `GET` / `DELETE` / 其余方法返回 `405 Method Not Allowed`，携带 `Allow: POST` 与 `Cache-Control: no-store`；
   - 请求体超限返回 `413 Payload Too Large`（管理侧上限 `1 MiB`，读者侧上限 `128 KiB`）；
   - JSON-RPC 通知（无 `id` 字段，如 `notifications/initialized`）校验通过后返回 `202 Accepted` 空响应体；
   - JSON-RPC 请求（含 `id`）返回 `200 OK` + `Content-Type: application/json; charset=utf-8`（单条响应；不开启 SSE 流，不签发 `Mcp-Session-Id`）；不接受 JSON-RPC 批量数组（返回 JSON-RPC `-32600 Invalid Request`）。
2. **协议版本协商与基础方法**：
   - 支持协议版本 `2025-06-18` 与 `2025-03-26`；`initialize` 若客户端请求其一则原样回显，否则降级回显服务器首选 `2025-06-18`；
   - 支持 `initialize`、`notifications/initialized`、`ping`、`tools/list`、`tools/call`；读者侧额外支持 `resources/list`、`resources/read`。
3. **三层错误模型**：
   - **传输与鉴权错误**：HTTP `401`/`403`/`404`/`405`/`413`/`415`；
   - **协议语法/方法错误**：HTTP `200` + JSON-RPC `error`（`-32700` Parse error、`-32600` Invalid Request、`-32601` Method not found、`-32602` Invalid params、`-32603` Internal error）；
   - **业务与工具执行错误**：HTTP `200` + JSON-RPC `result`（`isError: true`，`structuredContent` 与 `content[0].text` 均携带结构化 `{ code, message, retryable, details }`，便于 Agent 精准纠偏如 `412` 重读或 `LOSSY_OVERWRITE_REQUIRES_CONFIRMATION`）。

### D4. 读者侧只读 MCP（`/{mountPrefix}/_mcp`）

1. **路由优先级与保留路径**：
   - 在 `apps/site-renderer/src/middleware.ts` 的 `multiSiteRequest` 与 `handlePrivateRequest` 中，**置于 `isStaticAsset` 与 `redirect` 下发之前**精确匹配 `innerPath === "/_mcp"`（不误拦截下级路径，避免被 `isStaticAsset` 或动态路由误处理）。
   - `site_redirects.go` 将 `/_mcp` 加入 `reservedRedirectPrefixes`（禁止创建覆盖或劫持 `/_mcp` 的重定向规则，`422 VALIDATION_FAILED`）。
   - `seo.ts` 在公开可收录站点的 `robots.txt` 默认规则追加 `Disallow: /_mcp`（受限站与全站禁收站已为 `Disallow: /`）。
2. **受限站点零泄露防线（鉴权先于开关检查）**：
   - 若 `accessMode === "restricted"`：必须先执行 `fetchPrivatePublication` 实时鉴权；未登录返回 `401` + `WWW-Authenticate: Bearer`（JSON 问题或空白拒答，不返回 HTML 登录壳以免破坏 MCP 客户端解析），无项目有效权限返回 `403`，**两类均严禁泄露 `mcpEnabled` 状态、站点名称或内容**；鉴权通过后若 `mcpEnabled === false` 返回 `404`。
   - 所有受限响应强制 `Cache-Control: no-store, private`、`Vary: Cookie, Authorization`、`X-Robots-Tag: noindex, nofollow`。
3. **只读数据边界与工具集（6 工具 + Resources）**：
   - 严格绑定当前 Site 的 **Active Publication Manifest 与已验证不可变 Payload**，复用 `@docfabric/kdoc-renderer/markdown` 序列化器与 Core `/api/v1/public/sites/{siteId}/search`（确保检索与阅读物理隔离，零草稿/零批注泄露，零 `siteId`/`projectId`/`organizationId` 内部标识泄露）。
   - 工具清单（全部标记 `readOnlyHint: true, destructiveHint: false, idempotentHint: true`）：
     `get_site_info`、`list_navigation`、`search_docs`、`get_page`、`list_faqs`、`get_api_operation`。
   - 资源清单：`resources/list` 与 `resources/read` 暴露 `docfabric://site/llms.txt` 与 `docfabric://page/{route}`（与 `/llms.txt`、`*.md` 共享生成逻辑，受对应开关/Active Publication 控制）。

### D5. 管理侧受控读写 MCP（`docfabric-server` 暴露 `/mcp/v1`）

1. **挂载与强制 Bearer-only 鉴权**：
   - 在 `backend/internal/server/server.go` 挂载 `/mcp/v1`（精确路径匹配，不经过 `publicReaderCORS` 放开跨域通配）。
   - 仅解析 `Authorization: Bearer <token>` 校验 `identity_credentials`（`revoked_at IS NULL AND expires_at > clock_timestamp()` 且用户 `status = 'active'`，`must_change_password = false`）；**明确忽略并拒收 `docfabric_session` Cookie**（即使浏览器同源携带 Cookie 也返回 `401` + `WWW-Authenticate: Bearer`，彻底免疫 CSRF）。
   - 令牌所绑定的 `OrganizationScope`（非空时）严格限制所有项目/空间/文档/FAQ/API 查询与写入仅可见该组织资源，跨组织目标统一掩码 `NOT_FOUND`（零存在泄露）。
2. **只读与受控写工具集（11 只读 + 6 受控写）**：
   - **11 个只读工具**（全部 `readOnlyHint: true`）：`list_projects`、`list_spaces`、`get_space_tree`、`search_admin`、`get_document`、`list_document_annotations`、`list_faqs`、`get_faq`、`get_project_governance`、`list_api_definitions`、`get_api_contract`。
   - **6 个受控写工具**：`create_document_draft`、`update_document_draft`、`submit_document_for_review`、`add_document_annotation`、`upsert_faq_draft`、`submit_faq_for_review`。
   - **`read_only` 令牌行为**：`tools/list` **仅返回 11 个只读工具**（隐藏 6 个写工具）；若客户端强行 `tools/call` 任一写工具，服务端返回 `isError: true` + `code: "TOKEN_SCOPE_READ_ONLY"`（对应 HTTP REST 写入口返回 `403 FORBIDDEN`）。
3. **Markdown 写入、乐观锁、富块保护与审计铁律**：
   - `create_document_draft` / `update_document_draft` / `upsert_faq_draft` 接受标准 Markdown 文本（可选标题），由服务端调用 `backend/internal/transfer/markdown.Parse` 校验并转换为合法 KDoc V1（禁止任意 HTML、保留或生成合法 `blockId`），再写入 `WorkingCopy` / 创建草稿。
   - `update_document_draft` 与更新已有 FAQ 草稿强制必填 `etag`（对应 `If-Match` 强校验），不匹配返回 `isError: true` + `code: "PRECONDITION_FAILED"`（附当前最新 `etag` 提示重读）；`add_document_annotation` 复用 [ADR-062](./ADR-062-document-inline-annotations-and-comments.md) 外置锚点机制，不修改 `WorkingCopy` 也不触发 `etag` 变更。
   - **富块覆写保护**：当 `update_document_draft` 或更新既有 FAQ 草稿时，服务端先递归扫描目标现有 KDoc `WorkingCopy` 正文；若检测到包含 `drawingBlock`、`snippetRef`、`documentRef` 或 `apiRef`（无法经纯 Markdown 无损往返的块），且调用方未传 `confirmLossyOverwrite: true`，则拒绝写入并返回 `isError: true` + `code: "LOSSY_OVERWRITE_REQUIRES_CONFIRMATION"` 及 `lossyBlocks` 统计列表；仅在 `confirmLossyOverwrite: true` 时覆盖并返回转换 `warnings`。
   - **事务级审计**：所有写工具通过 Core 事务执行，设置 `docfabric.actor_id = principal.UserID` 与 `docfabric.operation = 'mcp.<tool_name>'`（如 `mcp.update_document_draft`），写入不可变 `core_change_audit`。
   - **红线禁令**：`/mcp/v1` 永不注册 `approve` / `reject` 修订、永不注册 `activate` / `rollback` / `deactivate` 站点、永不注册彻底删除/清空回收站、永不注册 RBAC 授权/OIDC/API Token/AI 密钥修改工具。

### D6. 管理端信息架构（严格遵守 `P2-E30` UI 卫生守卫）

不新增任何站点或组织级顶级导航页签：

1. **站点「设置 → SEO 与 AI 分发」**（`SiteSettingsDistributionSection`）：
   - 在 AI-Ready 分发开关组补充 `mcpEnabled` 开关（「启用读者侧只读 MCP 端点（`/_mcp`）」），纳入现有 `dirty` 追踪、强 `If-Match` 保存与 `412` 保留输入流程；
   - 展示只读「读者侧 MCP 端点与配置片段」卡片（自动拼装当前站点的首选入口 URL + `/_mcp`；当站点 `accessMode === "restricted"` 时附带 `Authorization: Bearer <token>` 占位提示；提供一键复制标准 `mcpServers` JSON 配置）。
2. **组织「API 令牌」页**（`ApiTokensView`）：
   - 新建令牌表单新增权限级别单选（`read_write` 读写〔默认〕 / `read_only` 只读，明确标注「适合只读管理 MCP 检索与排查」）；
   - 令牌列表表格新增权限级别徽标列；
   - 页面底部新增可折叠「管理侧 MCP 接入指引」卡片（展示 `<origin>/mcp/v1` 端点地址、只读/受控读写边界说明与一键复制 Cursor / Claude Desktop `mcpServers` JSON 配置片段）。

### D7. 备选方案与否决记录

1. **采用有状态 Streamable HTTP（`Mcp-Session-Id` + 长连接 SSE 推送）**：被否决。DocFabric 明确零额外基础设施（不引入 Redis 共享会话），多副本部署下有状态会话需要粘性路由或共享状态表；无状态请求/响应模式完全覆盖同步工具调用且零运维负担。
2. **不扩展 `identity_credentials.access_scope`，仅依赖令牌所属用户实时 RBAC**：被否决。管理员/编辑经常需要给外部 AI 助手或分析脚本签发“借用我本人身份读全部可见文档、但绝对不能改草稿”的只读凭证，缺少 Token 级降权会导致越写风险无法收口。
3. **复用 `markdown_endpoints_enabled` 控制读者侧 `/_mcp`**：被否决。站点管理员可能希望对外开放 `/llms.txt` 与 `*.md` 给搜索引擎/静态抓取，或单独禁用 `/_mcp` 动态检索入口，独立 `mcp_enabled` 开关成本极低且职责清晰。
4. **允许 `/mcp/v1` 复用浏览器 `docfabric_session` Cookie**：被否决。浏览器自动附带 Cookie 易受跨站请求利用且不符合 MCP 客户端 Bearer 接入模型；强制 Bearer-only 从源头隔离 CSRF。
5. **在 `/mcp/v1` 暴露 `approve_revision` 或 `activate_site_publication` 工具**：被否决。违背 [ROADMAP.md](../plans/ROADMAP.md) §2 第 2 条核心红线：AI/Agent 写操作只能停留在草稿与「提交审阅」，线上发布与审批权严格保留给人审。

---

## Consequences

- **正向收益**：DocFabric 具备标准化的双端 MCP 能力——读者端可直接被 AI IDE/Agent 安全检索消费，管理端可让 Agent 在人工审批红线与乐观锁保护内参与文档起草、批注与提审，同时通过 `read_only` Token 与富块保护守住生产安全底线。
- **架构与回归边界**：
  - 所有 `/api/v1/*` 写入口均必须覆盖 `read_only` Token 拒写回归测试（防止绕过 MCP）；
  - 受限站点 `/_mcp` 必须验证「未认证 401 先于 `mcpEnabled` 判断」，防止状态探测；
  - 管理侧写工具必须验证「零批准/零激活/零彻底删除」与「`core_change_audit` 真实记录 `actor_id` + `mcp.<tool>`」。

---

## Follow-ups

- 功能规格：[mcp-server-spec.md](../design/mcp-server-spec.md)
- 实施计划：[mcp-server-plan.md](../plans/mcp-server-plan.md)
- 任务拆解：`P3-E12`（[P3-T050](../issues/phase-3/P3-T050.md) ～ [P3-T055](../issues/phase-3/P3-T055.md)）
- 首项就绪交接：[P3-T050-next-session.md](../issues/handoffs/P3-T050-next-session.md)

# ADR-068 — 站点 SEO 基础设施、实时 301 重定向与 AI-Ready 分发

- Status: **Accepted**（2026-12-10 用户完成 4 项边界拍板；尚未开始代码实现）
- Date: 2026-12-10
- Scope: 站点分发设置（`site_distribution_settings`）、Site 级实时路径重定向（`site_redirects`）、读者端自动 SEO 元数据 / `sitemap.xml` / `robots.txt`、AI-Ready 静态分发（`/llms.txt`、`/llms-full.txt`、单页 `*.md` 与阅读页「复制为 Markdown」）、共享只读 `@docfabric/kdoc-renderer/markdown` 序列化器及管理端配置界面；计划批次 `P3-E11`（`P3-T044`～`P3-T049`）。

---

## Context

截至 `v1.0.5`，DocFabric 已具备无状态多站点渲染器（[ADR-053](./ADR-053-unified-site-runtime-and-entrypoints.md)）、5 套站点模板与阅读增强（[ADR-058](./ADR-058-site-templates-appearance-and-reader-ux.md)）、以及完整的 Core/Go 离线导出流水线（[ADR-061](./ADR-061-document-import-export-and-typst-publishing.md)）。但在真实文档站上线与 AI Agent 检索消费场景下，仍存在四类刚性缺口：

1. **传统搜索引擎基础缺失**：读者站点缺少 `sitemap.xml`、`robots.txt`、Canonical、OpenGraph 与 JSON-LD 结构化数据，公开文档难被搜索引擎与社交卡片正确索引。
2. **目录/Slug 重构后外链 404**：修改导航路径或文档 Slug 后缺乏站点级 301 重定向管理，若强制绑定 Publication 重建则无法第一时间抢救线上 404。
3. **缺少 AI-Ready 纯文本分发接口**：外部大模型爬虫与开发者（Cursor / Claude / ChatGPT）直接抓取 HTML 存在大量导航壳噪音；站点尚未提供标准 `/llms.txt`、`/llms-full.txt`、单页 `*.md` 及「复制为 Markdown」操作。
4. **受限站点（`accessMode: restricted`）边界需严格防泄露**：受限内容绝不能进入搜索引擎索引或未认证泄露，同时又需要让已授权内部成员或持有凭证的 Agent 正常消费其 `/llms.txt` 与 `*.md` 页面。

在 2026-12-10 的拍板中，用户明确了以下 4 项核心决定：
1. **301 重定向独立实时生效**（不绑进 Publication 快照，通过缓存失效即时生效；静态导出附带 `_redirects` 与 Nginx 片段）。
2. **受限站点**：`robots.txt` 固定 `Disallow: /`、`sitemap.xml` 返回 `404`；`/llms.txt`、`/llms-full.txt`、单页 `*.md` 与「复制为 Markdown」**复用受限站实时鉴权**；受限站重定向**必须在鉴权通过后下发**。
3. **`/llms-full.txt` 开关与上限**：默认开启，提供站点级开关与体量上限（默认 `2 MiB = 2,097,152` 字节，范围 `64 KiB .. 10 MiB`），超限安全截断并附索引提示。
4. **SEO 元数据自动派生**：基于站点/文档/FAQ 既有字段自动生成，暂不引入逐篇文档的自定义 `seoTitle` / `seoDescription` / `noindex` 表单字段。

---

## Decision

### D1. 数据库前向迁移 `0003_site_seo_and_redirects.sql`（140 → 142 表）

保持 [0001_core.sql](../../backend/migrations/0001_core.sql) 与 [0002_drawings.sql](../../backend/migrations/0002_drawings.sql) 逐字节不变、42 个 `z_core_change` 触发器不变，新增两张独立配置表：

1. **`public.site_distribution_settings`**（1:1 附着 `sites.id`，`ON DELETE CASCADE`）
   - 字段：`site_id`（PK, FK → `sites.id`）、`robots_disallow_all boolean NOT NULL DEFAULT false`、`robots_extra_rules text NOT NULL DEFAULT ''`、`llms_txt_enabled boolean NOT NULL DEFAULT true`、`llms_full_txt_enabled boolean NOT NULL DEFAULT true`、`llms_full_max_bytes integer NOT NULL DEFAULT 2097152`、`markdown_endpoints_enabled boolean NOT NULL DEFAULT true`、`metadata_version public.core_token NOT NULL`、`created_at`、`updated_at`。
   - 约束：`char_length(robots_extra_rules) <= 4000`、`llms_full_max_bytes BETWEEN 65536 AND 10485760`。
   - **零存量回填升级**：既有 Site 缺行时 Core 读模型与内部解析默认返回 `{ robotsDisallowAll: false, robotsExtraRules: "", llmsTxtEnabled: true, llmsFullTxtEnabled: true, llmsFullMaxBytes: 2097152, markdownEndpointsEnabled: true }`，首次 `PUT` 时原子 upsert 并生成真实 `metadata_version`。

2. **`public.site_redirects`**（站点级路径重定向表，`ON DELETE CASCADE`）
   - 字段：`id public.core_id PK`、`site_id public.core_id NOT NULL`、`source_path text NOT NULL`、`target_path text NOT NULL`、`status_code smallint NOT NULL DEFAULT 301`、`note text NOT NULL DEFAULT ''`、`metadata_version public.core_token NOT NULL`、`created_by_user_id public.core_id`、`created_at`、`updated_at`。
   - 约束：`UNIQUE (site_id, source_path)`、`status_code IN (301, 302, 307, 308)`、`source_path <> target_path`、`char_length(source_path) BETWEEN 1 AND 512`、`char_length(target_path) BETWEEN 1 AND 1024`、`char_length(note) <= 200`。
   - 索引：`CREATE INDEX site_redirects_site_updated_idx ON public.site_redirects (site_id, updated_at DESC, id)`。
   - Core 业务不变量：每站最多 `500` 条重定向；`source_path` 必须为站点内规范化路径（以 `/` 开头、禁止 `..`/`?`/`#`/`\`/连续斜杠/尾斜杠、禁止 `/` 根路径与 `/_auth`、`/_gateway`、`/_pub`、`/_internal`、`/_healthz`、`/_docfabric`、`/.well-known`、`/robots.txt`、`/sitemap.xml`、`/llms.txt`、`/llms-full.txt`、`/search`、`/search-index.json`、以及 `*.md` 后缀保留路径）；`target_path` 仅允许站内 `/...` 路径或 `https://`/`http://` 绝对 URL（禁止 `javascript:`/`data:`/`vbscript:`/`//`）；**创建与更新强制 DFS 环路检测**（含自环与跨多条站内跳转形成的闭环，拒绝 `422 SITE_REDIRECT_CYCLE`）；Project 归档禁止写入（`409 ARCHIVED`）。

### D2. OpenAPI `0.95.0 → 0.96.0` 与内部运行时解析扩展

1. **新增 6 个管理端操作**（`api/openapi.yaml`，266 → 272 操作）：
   - `GET /api/v1/sites/{siteId}/distribution-settings`（`getSiteDistributionSettings`）：Project `read` 即可查看；返回当前生效配置与强 `ETag`。
   - `PUT /api/v1/sites/{siteId}/distribution-settings`（`replaceSiteDistributionSettings`）：站点负责人或项目管理员（`canManageSiteEntrypoints`），强 `If-Match`，`robotsExtraRules` 只允许受控 `User-agent:` / `Allow:` / `Disallow:` / `Crawl-delay:` 行与 `#` 注释（禁止注入 `Sitemap:`，防冲突或伪造）。
   - `GET /api/v1/sites/{siteId}/redirects`（`listSiteRedirects`）：Project `read`，按创建时间/路径有序返回分页列表与总量。
   - `POST /api/v1/sites/{siteId}/redirects`（`createSiteRedirect`）：站点负责人或项目管理员，必填 `Idempotency-Key`（24h 回放）。
   - `PATCH /api/v1/sites/{siteId}/redirects/{redirectId}`（`updateSiteRedirect`）：站点负责人或项目管理员，强 `If-Match`。
   - `DELETE /api/v1/sites/{siteId}/redirects/{redirectId}`（`deleteSiteRedirect`）：站点负责人或项目管理员，强 `If-Match`。

2. **扩展内部解析 `RuntimeEntrypointResolution`**（向后兼容可选字段，不破坏已有 Renderer 客户端）：
   - `distribution?: SiteDistributionSummary`（随站点分辨率返回，供 `site-renderer` 控制 `robots.txt` / `llms.txt` / `llms-full.txt` / `*.md`）。
   - `redirect?: { statusCode: 301|302|307|308, location: string }`：Core 的 `resolveRuntimeEntrypoint` 在确定匹配的 `entrypoint` 后，按 `(site_id, inner_path)` 在 `site_redirects` 唯一索引上执行 **O(1)** 精确查询，并把相对 `target_path` 拼合 `mountPrefix` 形成最终 `location`。渲染器无需拉取或缓存全量 500 条重定向表。
   - **实时失效**：修改 `site_distribution_settings` 或增删改 `site_redirects` 提交后，事务内调用既有 `scheduleSiteInvalidation(siteID, "distribution_updated" | "redirect_updated")` 推送 `/_internal/invalidate`，清零多站点 `RuntimeResolver` 2～5s 缓存，实现秒级生效。

3. **保持 Publication Schema V1/V2/V3 零变更**：
   - 已有历史 Publication Manifest 无需重构即可获得 SEO、301 重定向与 AI-Ready 分发能力；`manifest.generatedAt` 作为 `sitemap.xml` `<lastmod>` 锚点，`canonicalBaseUrl` 来自 `RuntimeEntrypoint.canonicalBaseUrl`（支持静态导出时通过环境变量 `DOCFABRIC_SITE_BASE_URL` 显式提供）。

### D3. `site-renderer` 路由优先级、安全防线与响应矩阵

1. **绕开 `isStaticAsset` 扩展名误判**：
   - `apps/site-renderer/src/middleware.ts` 现有 `isStaticAsset` 正则 `/\.[A-Za-z0-9]+$/` 会把 `/robots.txt`、`/sitemap.xml`、`/llms.txt`、`/llms-full.txt` 与 `/*.md` 误判为静态文件而交给 `next()` 产生 404。
   - 在 `multiSiteRequest` 与 `handlePrivateRequest` 中，**在 `isStaticAsset` 检查之前**按以下精确优先级分发：
     1. `/_internal/*`、`/ _healthz`（控制面）
     2. `/_auth/*`、`/ _gateway/*`、`/ _pub/*`（网关与发布资源）
     3. **受限站点鉴权门槛**：若 `accessMode === "restricted"`，先识别 `/robots.txt`（固定 `Disallow: /`，允许未登录爬行器知晓禁收）、`/sitemap.xml`（固定 `404`）；其余所有请求（含 `redirect` 下发、`/llms.txt`、`/llms-full.txt`、`*.md` 与 HTML 页面）**必须先完成 `fetchPrivatePublication` 实时鉴权**，未授权严格返回 `401/403`，禁止泄露重定向目标或 Markdown 正文。
     4. **301/302 重定向命中**（公开站此时下发；受限站鉴权通过后下发）：公开站响应带 `Cache-Control: public, max-age=300`（短缓存，防止 301 被浏览器永久缓存导致规则修改后无法纠偏）与 `X-Robots-Tag` 继承安全头；受限站带 `no-store, private` + `Vary: Cookie, Authorization`。
     5. **SEO & AI-Ready 端点**：`/robots.txt`、`/sitemap.xml`、`/llms.txt`、`/llms-full.txt` 与以 `.md` 结尾且剥去 `.md` 后匹配当前 Manifest 有效页面的路由（`GET`/`HEAD`）。

2. **公开站 vs 受限站响应矩阵**：

| 端点 | 公开可收录（默认） | 公开禁收（`robotsDisallowAll=true`） | 受限站（未登录/无权） | 受限站（已授权） | 未激活 / 已停用 |
| --- | --- | --- | --- | --- | --- |
| `/robots.txt` | `200 text/plain`；允许抓取 + `Sitemap:` + 自定义追加行 | `200 text/plain`：`Disallow: /`（无 `Sitemap:`） | `200 text/plain`：`Disallow: /` | `200 text/plain`：`Disallow: /` | `404` |
| `/sitemap.xml` | `200 application/xml`（含全部 document/faq/api 规范 URL） | `404` | `404` | `404` | `404` |
| `/llms.txt` | `200 text/plain; charset=utf-8`（受 `llmsTxtEnabled` 控制，关则 `404`） | `200`（同左） | `401 / 403`（零泄露） | `200`（`no-store, private` + `Vary` + `X-Robots-Tag: noindex, nofollow`） | `404` |
| `/llms-full.txt` | `200 text/plain; charset=utf-8`（受开关与 `llmsFullMaxBytes` 约束，超限截断 + `X-DocFabric-Truncated: true`） | `200`（同左） | `401 / 403` | `200`（`no-store, private` + 上限截断） | `404` |
| `<page>.md` | `200 text/markdown; charset=utf-8`（受 `markdownEndpointsEnabled` 控制） | `200`（同左） | `401 / 403` | `200`（`no-store, private` + `Vary` + `X-Robots-Tag: noindex, nofollow`） | `404` |
| 命中 `site_redirects` | `301/302/307/308`（`max-age=300`） | 同左 | `401 / 403`（鉴权前不跳） | `301/302/307/308`（`no-store, private`） | `404` |

3. **AI-Ready 零额外泄露与精简范围**：
   - `/llms.txt`、`/llms-full.txt` 与 `*.md` **仅从当前 Active Publication Manifest 派生**（含文档、FAQ、API Reference）；严禁读取 `WorkingCopy` 或批注；受限站已授权返回后同样携带 `X-Robots-Tag: noindex, nofollow`。
   - 单页 `*.md` 含精简 YAML frontmatter（`title`、`route`、`locale`、`updatedAt`、`url`）+ 标题与规范 Markdown 正文；单页 Markdown 正文与「复制为 Markdown」共享同一序列化函数，保证所见即所拷。
   - **纯静态导出模式（`DOCFABRIC_RENDERER_MODE=export`）**：在 `dist/` 下同步输出 `robots.txt`、`sitemap.xml`（需配置 `DOCFABRIC_SITE_BASE_URL` 才输出绝对 URL，未配置则省略 `sitemap.xml` 并在 `robots.txt` 不写 `Sitemap:`）、`llms.txt`、`llms-full.txt`、`<page>.md`（首页映射为 `/index.md`），并在构建结束按需从 Core 拉取（或由管理端/CLI 导出）生成标准 `_redirects` 文件。

### D4. 共享只读 Markdown 序列化器 `@docfabric/kdoc-renderer/markdown`

- 遵循 [packages/kdoc-markdown/README.md](../../packages/kdoc-markdown/README.md) 职责边界：Go `backend/internal/transfer/markdown` 仍是导入/导出的唯一权威实现；本包新增子路径导出 `@docfabric/kdoc-renderer/markdown`，专为**读者端在线 AI-Ready 分发与浏览器端「复制为 Markdown」**服务，不写入任何存储制品，也不修改 KDoc Schema。
- 纯函数签名 `renderKdocToMarkdown(docOrNodes, options)`（Browser + Node 同构、零 DOM 依赖）：
  - 复用 `numbering.ts` 与 `resolveExcerpt` / `resolveAsset` 模式：支持 20+ 类 KDoc 块（含 `P2-E31` 多级标题编号、分栏 `columns` 顺序展开、嵌套容器 `callout`/`steps`/`tabs`/`details`、冻结 `snippetRef`、V2/V3 `excerpts[]` 摘录、不可用摘录中性占位、`drawingBlock` 文本/图链、文档内 `documentLink` 重写为 `.md` 或目标绝对/挂载链接、`apiRef` 端点摘要）。
  - 浏览器端阅读页「复制为 Markdown」仅在 `markdownEndpointsEnabled` 为真且页面为文档/FAQ/API 页时展示，点击后复用客户端或直接拉取同一 Markdown 文本写入剪贴板（零弹窗、带 `aria-live` 状态播报与图标切换反馈，受限站仅在当前已授权会话下可触发）。

### D5. 管理端信息架构（遵循 `P2-E30` 收敛约束）

不新增站点顶栏页签（继续保持 `SITE_TABS` 9 个页签）：
1. **站点「设置」页签**：将 `settingsSubTab` 由 `"draft" | "ai"` 扩展为 `"draft" | "ai" | "distribution"`（「基础设置 | AI 问答 | SEO 与 AI 分发」），承载 `robotsDisallowAll`、`robotsExtraRules`（受控语法实时预校验提示）、`llmsTxtEnabled`、`llmsFullTxtEnabled`、`llmsFullMaxBytes`（滑块/数值，默认 2 MiB）、`markdownEndpointsEnabled`，强 `If-Match` 保存与 412 冲突重载。
2. **站点「域名与入口」页签**：新增「路径重定向（301/302）」分区（位于入口列表下方），提供列表、新建/编辑弹窗、状态码选择（301 推荐 / 302 / 307 / 308）、`sourcePath` / `targetPath` / 备注表单、422 环路错误精确字段定位、强 `If-Match` 删除确认与一键复制 Cloudflare `_redirects` / Nginx `location` 配置片段弹窗。
3. **站点「导航」页签改 slug 智能建议**：当管理员修改已有导航页 `slug` 并保存成功时，若新旧内路径不同且旧路径尚无重定向，弹出非阻断确认提示（`ConfirmAction` / 内联提示条），允许一键创建 `oldInnerPath -> newInnerPath` 的 `301` 重定向（站点负责人/管理员可见，归档时隐藏）。

### D6. 备选方案与否决记录

1. **将 301 重定向放进 Publication Manifest 随构建冻结**：被否决。上线后修复坏链和迁址需要秒级响应，强制等待站点全量重建并激活时延过高；但保留纯静态导出附带 `_redirects` 的能力兼顾托管方案。
2. **`resolveRuntimeEntrypoint` 全量下发站点所有 500 条重定向规则**：被否决。绝大多数页面请求不命中重定向，全量下发会膨胀内部 resolve 响应体并加重 Node 内存与解析缓存；改为数据库 `UNIQUE (site_id, source_path)` O(1) 精确查询，仅在命中时随 resolve 返回单条 `{ statusCode, location }`。
3. **受限站点先下发 301 重定向再在目标页鉴权**：被否决。未登录攻击者可通过探测已知 URL 是否返回 301 枚举受限站内部目录结构与真实目标路径。
4. **本期在文档/FAQ 元数据面板新增自定义 SEO 字段**：被否决。自动派生已覆盖 90% 场景且保持 KDoc/Document 元数据模型简洁；后续如确实需要精细微调再另立小批次增量扩展。

---

## Consequences

- **正向收益**：DocFabric 站点完整补齐 SEO 收录、防 404 迁址与 AI-Ready（`llms.txt` / `*.md`）分发能力，零新增部署组件与基础设施，旧 Publication 无需重建即可实时生效。
- **架构与回归边界**：所有涉及 `.xml` / `.txt` / `.md` 的中间件路由必须经过静态资源前缀守卫与受限站鉴权前移测试；管理端不得突破 `P2-E30` UI  hygiene 守卫（零过渡类、无障碍对比度 AA、`1440/390` 零溢出）。

---

## Follow-ups

- 功能规格：[seo-redirects-and-ai-ready-spec.md](../design/seo-redirects-and-ai-ready-spec.md)
- 实施计划：[seo-redirects-and-ai-ready-plan.md](../plans/seo-redirects-and-ai-ready-plan.md)
- 任务拆解：`P3-E11`（[P3-T044](../issues/phase-3/P3-T044.md) ～ [P3-T049](../issues/phase-3/P3-T049.md)）
- 首项就绪交接：[P3-T044-next-session.md](../issues/handoffs/P3-T044-next-session.md)

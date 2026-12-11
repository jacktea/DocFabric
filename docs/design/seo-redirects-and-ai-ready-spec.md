# SEO、301 重定向与 AI-Ready 分发功能规格（`P3-E11`）

- Status: **Approved Design Baseline — Implemented and accepted**（2026-12-10 冻结；2026-12-11 由 `P3-E11` / `P3-T049` 双轮真实全栈验收通过，证据 [P3-T049](../issues/evidence/P3-T049.md)）
- Scope: `site-renderer`（公开/受限/静态导出）、`@docfabric/kdoc-renderer/markdown`、Core API、PostgreSQL 迁移 `0003`、`admin-web` 站点配置界面。

---

## 1. 角色与权限边界

| 能力 | 读权限（`Project read`） | 写权限（`administrator` 或站点 `ownerUserId`） | 归档项目（`archived`） |
| --- | --- | --- | --- |
| 查看「SEO 与 AI 分发」配置 | 允许 | 允许 | 只读 |
| 修改「SEO 与 AI 分发」配置 | `403 FORBIDDEN` | 允许（强 `If-Match`） | `409 ARCHIVED` |
| 查看重定向规则与导出 `_redirects` / Nginx | 允许 | 允许 | 允许（只读） |
| 新增 / 编辑 / 删除重定向规则 | `403 FORBIDDEN` | 允许（强 `If-Match` / `Idempotency-Key`） | `409 ARCHIVED` |
| 读者端访问公开站点 SEO/AI 端点 | 匿名公开 | — | 保留已上线站点访问 |
| 读者端访问受限站点 AI 端点 | 必须登录且具备 Site 有效读权限 | — | `401 / 403` 防泄露 |

---

## 2. 站点分发设置（`SiteDistributionSettings`）

### 2.1 字段与校验规则

| 字段 | 类型 | 默认值 | 校验边界 |
| --- | --- | --- | --- |
| `robotsDisallowAll` | `boolean` | `false` | — |
| `robotsExtraRules` | `string` | `""` | 长度 `<= 4000`；换行符统一 `\n`；非空行仅允许 `#...` 注释、`User-agent:`、`Allow:`、`Disallow:`、`Crawl-delay:`（数字）；**禁止 `Sitemap:` 行**（`422 VALIDATION_FAILED` `/robotsExtraRules`） |
| `llmsTxtEnabled` | `boolean` | `true` | — |
| `llmsFullTxtEnabled` | `boolean` | `true` | — |
| `llmsFullMaxBytes` | `integer` | `2097152`（2 MiB） | `[65536, 10485760]`（64 KiB .. 10 MiB） |
| `markdownEndpointsEnabled` | `boolean` | `true` | — |

### 2.2 `robots.txt` 生成规则

- **公开可收录站点**（`accessMode === "public"` 且 `robotsDisallowAll === false`）：
  ```text
  User-agent: *
  Allow: /
  Disallow: /_auth/
  Disallow: /_gateway/
  Disallow: /search

  # (若 robotsExtraRules 非空，按行附加已校验规则)
  Sitemap: https://<host><mountPrefix>/sitemap.xml
  ```
- **公开禁收站点**（`robotsDisallowAll === true`）或 **受限站点**（`accessMode === "restricted"`）：
  ```text
  User-agent: *
  Disallow: /
  ```
  注：受限站点忽略 `robotsExtraRules` 与 `Sitemap:`，固定输出以上两行。
- **未配置 `canonicalBaseUrl` 的纯静态导出**（无 `DOCFABRIC_SITE_BASE_URL`）：省略 `Sitemap:` 行与 `sitemap.xml` 文件。

### 2.3 `sitemap.xml` 生成规则

- 仅对 `accessMode === "public" && !robotsDisallowAll` 站点返回 `200 application/xml; charset=utf-8`；其余返回 `404`。
- 收录范围：站点首页（`<canonicalBaseUrl>/`）、全部 `manifest.documents[].route`、全部有内容的 `faqIndexRoute` 与 `manifest.faqs[].route`、全部有内容的 `apiIndexRoute` 与 `manifest.apis[].route`。
- 排除路径：`/search`、`404`、`_auth/*`、`_gateway/*`、`_pub/*`、重定向源路径、以及所有 `*.md` / `/llms*.txt` 端点。
- `<loc>` 使用 `canonicalBaseUrl` + `route` 严格 XML 转义；`<lastmod>` 取 `manifest.generatedAt`（ISO-8601 UTC）。

---

## 3. 实时路径重定向（`SiteRedirect`）

### 3.1 路径归一化与校验

- `sourcePath`（站点内相对路径，**不含 `mountPrefix`**）：
  - 入库前去首尾空白，必须以 `/` 开头、不含连续 `//`、不含 `?`/`#`/`\`/`..`、非根路径 `/` 时去掉末尾 `/`。
  - 禁止路径：`/`、`/search`、`/search-index.json`、`/robots.txt`、`/sitemap.xml`、`/llms.txt`、`/llms-full.txt`、`*.md`、以及前缀 `/_auth`、`/_gateway`、`/_pub`、`/_internal`、`/_healthz`、`/_docfabric`、`/.well-known`。
  - 唯一性：`UNIQUE (site_id, source_path)`，冲突返回 `409 SITE_REDIRECT_CONFLICT`。
  - 单站数量上限：`500` 条（超出返回 `422 SITE_REDIRECT_LIMIT_EXCEEDED`）。
- `targetPath`：
  - 允许规范化站点内路径（以 `/` 开头、不含 `//`、不含 `javascript:` 等协议）或合法 `http://` / `https://` 绝对 URL。
  - 不可与 `sourcePath` 相等（`422 VALIDATION_FAILED` `/targetPath`）。
- `statusCode`：闭合枚举 `301`（默认，永久重定向）、`302`、`307`、`308`。
- **环路检测**：创建/更新时沿着站内 `targetPath`（剥除 `?`/`#` 后匹配站内规则）做 DFS 追踪（深度上限 500），命中回环立刻拒绝 `422 SITE_REDIRECT_CYCLE` 并定位 `/targetPath`。

### 3.2 运行时重定向执行顺序

- **查询参数保留**：若请求为 `GET /docs/old?utm_source=x`，重定向 `Location` 为 `<location>?utm_source=x`（若 `targetPath` 自带 query，仅在其无 query 时透传原 query 或按标准合并）。
- **受限站点防探测**：即使 `resolve` 命中了 `redirect`，在 `accessMode === "restricted"` 下仍须先通过 `fetchPrivatePublication` 实时鉴权；未登录返回 `401` 登录页，无权限返回 `403`，已授权再返回对应 `301/302/307/308`（带 `no-store, private` + `Vary: Cookie, Authorization`）。
- **静态导出适配**：管理端提供「导出静态重定向配置」只读预览与一键复制：
  - Cloudflare Pages / Netlify `_redirects` 格式：`<mountPrefix><sourcePath> <targetLocation> <statusCode>`
  - Nginx `location = <mountPrefix><sourcePath> { return <statusCode> <targetLocation>; }`

---

## 4. 页面级 SEO 元数据与 JSON-LD

在 [ReaderLayout.astro](../../apps/site-renderer/src/layouts/ReaderLayout.astro) `<head>` 自动输出（受限站仅保留基础 `<title>` 与 `<meta name="robots" content="noindex, nofollow">`）：

1. `<link rel="canonical" href="<canonicalBaseUrl><innerPath>">`（公开站输出；静态导出无 Base URL 时省略）。
2. `<meta name="description" content="...">`：Document 取首个非空文本段落/列表纯文本摘要（≤160 字符）；FAQ 取问题+首段答案摘要；API 页取 Operation `summary` 或规范简介；首页取 `appearance.hero.subtitle || appearance.brandSubtitle`。
3. `<meta property="og:title|og:description|og:type|og:url|og:site_name|og:image">` 与 `<meta name="twitter:card|twitter:title|twitter:description">`（`og:image` 复用站点冻结 Logo/品牌图）。
4. `<link rel="alternate" type="text/markdown" title="Markdown" href="<page>.md">`（当 `markdownEndpointsEnabled === true` 且为 Document/FAQ/API/首页时输出）。
5. `<script type="application/ld+json">`（安全 JSON 转义 `</` 为 `\u003c/` 防 XSS）：
   - 首页：`WebSite`
   - Document 页：`TechArticle` + `BreadcrumbList`
   - FAQ 详情/索引页：`FAQPage`

---

## 5. AI-Ready 分发与「复制为 Markdown」

### 5.1 `/llms.txt` 输出规范

```markdown
# <Site Name>

> <Site Brand Subtitle / Summary>

- Base URL: <canonicalBaseUrl>
- Default Locale: <defaultLocale>

## Documents
- [<Doc Title>](<canonicalBaseUrl><route>.md): <excerpt <= 140 chars>

## FAQs
- [<Question>](<canonicalBaseUrl><faqRoute>.md)

## API Reference
- [<API Name>](<canonicalBaseUrl><apiRoute>.md)
```

### 5.2 `/llms-full.txt` 与体量上限

- 按「默认语种优先（或全目标语种分组）→ 导航树顺序 → 文档 → FAQ → API」依次拼接单页完整 Markdown，篇间以 `\n\n---\n\n` 分隔。
- 严格计算 UTF-8 字节长度：在加入下一篇完整文档前检查 `currentBytes + nextDocBytes + footerReserve <= llmsFullMaxBytes`。
- 一旦超出上限，**不在文档中间截断**，立即停止追加并输出截断提示尾注（列出未收录页面的 `.md` 索引提示），同时响应头返回 `X-DocFabric-Truncated: true`、`X-DocFabric-Included-Pages: N`、`X-DocFabric-Total-Pages: M`。

### 5.3 单页 `*.md` 端点与「复制为 Markdown」

- 路由映射：
  - `/index.md` → 站点概览 + 导航索引 Markdown
  - `<document.route>.md` → YAML frontmatter（`title`、`route`、`locale`、`updatedAt`、`url`）+ `# <title>\n\n` + `@docfabric/kdoc-renderer/markdown` 渲染正文
  - `<faq.route>.md` → YAML frontmatter + `# <question>\n\n` + 答案 Markdown + 关联文档列表
  - `<api.route>.md` → YAML frontmatter + 端点列表（Method/Path/Summary/Parameters/Responses 摘要）
  - 兼容历史 `basePath` 路由与尾斜杠规范化（`/guide/intro.md` 命中 `/guide/intro`）。
- **页面「复制为 Markdown」按钮**：
  - 位于文章页头部操作区（紧邻标题元信息行右侧，桌面与 `390px` 移动端均不溢出），受 `markdownEndpointsEnabled` 控制显示/隐藏。
  - 点击后读取内联/按需获取的对应 Markdown 文本写入 `navigator.clipboard.writeText`，按钮文案/图标临时切换为「已复制 Markdown」（`role="status"` `aria-live="polite"` 播报）；若浏览器禁用剪贴板则降级提示并支持打开 `*.md` 视图。
  - 双语壳支持（`zh-CN` / `en`）：跟随 `readerI18n.ts` 字典。

---

## 6. 管理端 UI 交互矩阵

1. **「设置 → SEO 与 AI 分发」子页签**（`SiteSettingsDistributionSection`）：
   - 表单控件：总禁收开关（开启时高亮提示将隐藏 `sitemap.xml` 并 `Disallow: /`）、`robotsExtraRules` 文本域（即时提示不允许 `Sitemap:`）、`/llms.txt` 开关、`/llms-full.txt` 开关、全量大小上限数字输入（含 KiB/MiB 友好换算标注）、`*.md` 与「复制为 Markdown」开关。
   - 状态覆盖：Loading 骨架、成员只读态（管理员/站点负责人可保存）、归档 Project 禁用写操作、强 `If-Match` `412` 保留当前输入并提示重载、键盘焦点与 `1440/390` 明暗双主题 `axe 0`。
2. **「域名与入口 → 路径重定向」分区**（`SiteRedirectsSection`）：
   - 工具栏：搜索（按源路径/目标路径过滤）、「导出配置」只读弹窗（`_redirects` / Nginx）、管理员/站点负责人「添加重定向」。
   - 表格：`源路径`、`目标路径`、`状态码`（301/302/307/308 徽标）、`备注`、`操作（编辑 / 删除）`。
   - 校验反馈：环路 `422 SITE_REDIRECT_CYCLE` 与冲突 `409 SITE_REDIRECT_CONFLICT` 内联精确报到表单对应字段。
3. **「导航 → 改 slug 自动补 301」提示**：
   - 保存站点导航成功后，前端对比保存前与保存后的既有导航节点（按稳定 `nodeId` 或 `documentId` 映射）：对所有旧内路径发生改变且当前尚未存在同 `sourcePath` 重定向的页面，展示非阻断提示条/弹窗，默认勾选生成 `301` 规则并支持一键创建或跳过。

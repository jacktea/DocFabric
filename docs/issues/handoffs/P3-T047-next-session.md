# Next Session Handoff — P3-T047（Reader AI-Ready 端点（`llms.txt` / `*.md`）、受限鉴权、「复制为 Markdown」与静态导出）

- 交接生成时间：2026-12-10
- 当前分支：`codex/p3-e11-seo-redirects-ai`
- 前置完成任务：[`P3-T044`](../phase-3/P3-T044.md)（`Done`）、[`P3-T045`](../phase-3/P3-T045.md)（`Done`，证据见 [`P3-T045.md`](../evidence/P3-T045.md)）、[`P3-T046`](../phase-3/P3-T046.md)（已于 2026-12-10 标记 `Done` / `self_review_passed`，证据见 [`P3-T046.md`](../evidence/P3-T046.md)）
- 当前依赖状态：[`P3-T047`](../phase-3/P3-T047.md) 依赖 `P3-T045` 与 `P3-T046`（均**已 Done**），现已转为 **`Ready`** 待用户授权启动；另一分支可并行推进 [`P3-T048`](../phase-3/P3-T048.md)（当前亦为 **`Ready`**）。

## 1. 当前进度摘要

- `P3-T045` 已完成 OpenAPI `0.96.0` 全部 6 个管理端操作与内部 `resolveRuntimeEntrypoint` 的完整 Go Core 运行时：
  - `GET /api/v1/internal/runtime/resolve` 现已稳定返回 `distribution`（`site_distribution_settings`，缺行返回 `robotsDisallowAll: false`、`robotsExtraRules: ""`、`llmsTxtEnabled: true`、`llmsFullTxtEnabled: true`、`llmsFullMaxBytes: 2097152`、`markdownEndpointsEnabled: true`）与 `redirect`（O(1) 命中 `(site_id, source_path)` 并拼合 `mountPrefix` 形成 `location`）。
  - 修改分发设置或增删改重定向规则提交后，Core 已自动推送 `scheduleSiteInvalidation(siteID, "distribution_updated" | "redirect_updated")` 至多站点渲染器 `/_internal/invalidate`。
  - `SiteRedirect` schema 已补充强 `etag` 字段（`pnpm codegen` 已同步至 `@docfabric/core-client`），供后续 `P3-T048` 列表编辑/删除传递 `If-Match`。
- `P3-T046` 已完成 `@docfabric/kdoc-renderer/markdown` 序列化器与 `apps/site-renderer` SEO / 301 运行时：
  - [`packages/kdoc-renderer/src/markdown.ts`](../../../packages/kdoc-renderer/src/markdown.ts) 已通过 `"./markdown"` 子路径导出 `renderKdocToMarkdown`（支持 `documentLinkFormat: "markdown"` / `rewriteDocumentLinkHref`）、`extractKdocSummary` 与 `rewriteRouteToMarkdownHref`；
  - [`apps/site-renderer/src/lib/multiSiteCache.ts`](../../../apps/site-renderer/src/lib/multiSiteCache.ts) 与 `ReaderSource` 已解析并携带 `distribution`（含 `llmsTxtEnabled`、`llmsFullTxtEnabled`、`llmsFullMaxBytes`、`markdownEndpointsEnabled`）及 `canonicalBaseUrl`（支持 `DOCFABRIC_SITE_BASE_URL`）；
  - [`apps/site-renderer/src/lib/seo.ts`](../../../apps/site-renderer/src/lib/seo.ts) 与 [`apps/site-renderer/src/middleware.ts`](../../../apps/site-renderer/src/middleware.ts) 已落地 `isStaticAsset` 放行、`/robots.txt`、`/sitemap.xml` 与公开/受限 301 分发，可直接复用并扩展 AI-Ready 端点（`/llms.txt`、`/llms-full.txt` 与 `*.md`）。

## 2. 关键代码与契约锚点

- 契约与 Core 解析实现：
  - [`api/openapi.yaml`](../../../api/openapi.yaml)（`RuntimeEntrypointResolution`、`RuntimeSiteDistribution`、`RuntimeRedirectDirective`）
  - [`backend/internal/core/runtime_resolve.go`](../../../backend/internal/core/runtime_resolve.go)
- `P3-T046` 已交付锚点：
  - [`packages/kdoc-renderer/src/markdown.ts`](../../../packages/kdoc-renderer/src/markdown.ts)（`renderKdocToMarkdown`、`extractKdocSummary`、`rewriteRouteToMarkdownHref`）
  - [`apps/site-renderer/src/lib/multiSiteCache.ts`](../../../apps/site-renderer/src/lib/multiSiteCache.ts)、[`apps/site-renderer/src/lib/seo.ts`](../../../apps/site-renderer/src/lib/seo.ts)、[`apps/site-renderer/src/middleware.ts`](../../../apps/site-renderer/src/middleware.ts)
- `P3-T047` 目标改造文件：
  - `apps/site-renderer/src/lib/aiDistribution.ts`（新建 `/llms.txt`、`/llms-full.txt` 与单页 `*.md` 生成器）
  - [`apps/site-renderer/src/middleware.ts`](../../../apps/site-renderer/src/middleware.ts)（在 `isStaticAsset` 前分发 `/llms.txt`、`/llms-full.txt` 与 `*.md`）
  - [`apps/site-renderer/src/components/DocumentArticle.astro`](../../../apps/site-renderer/src/components/DocumentArticle.astro)、[`apps/site-renderer/src/layouts/ReaderLayout.astro`](../../../apps/site-renderer/src/layouts/ReaderLayout.astro)、[`apps/site-renderer/src/lib/readerI18n.ts`](../../../apps/site-renderer/src/lib/readerI18n.ts)、[`apps/site-renderer/src/lib/readerInteractions.ts`](../../../apps/site-renderer/src/lib/readerInteractions.ts)（「复制为 Markdown」按钮与双语交互）
  - `apps/site-renderer` 静态导出脚本/管线（`DOCFABRIC_RENDERER_MODE=export` 输出 `robots.txt`、`sitemap.xml`、`llms.txt`、`llms-full.txt`、`*.md` 与 `_redirects`）

## 3. 非目标与重要约束

- **严禁修改** Core Go 业务代码、OpenAPI 契约、`0001`～`0003` 迁移或 `apps/admin-web`（归 `P3-T048`）。
- **安全与权限边界**：
  - `/llms.txt`、`/llms-full.txt` 与 `*.md` 仅允许从 Active Publication Manifest 派生，严禁读取或泄露任何草稿（`WorkingCopy`）或批注；
  - 受限站点（`accessMode === "restricted"`）未登录或无权时必须返回 `401/403` 零泄露；已授权响应必须携带 `Cache-Control: no-store, private`、`Vary: Cookie, Authorization` 与 `X-Robots-Tag: noindex, nofollow`；
  - `/llms-full.txt` 按 UTF-8 字节精确核对 `llmsFullMaxBytes`，**严禁在文档中间截断**，超限在文档边界停止并附加剩余 `.md` 索引提示与 `X-DocFabric-Truncated: true` / `X-DocFabric-Included-Pages` / `X-DocFabric-Total-Pages` 响应头；
  - 站点开关（`llmsTxtEnabled` / `llmsFullTxtEnabled` / `markdownEndpointsEnabled`）关闭时对应端点必须返回 `404`，且阅读页隐藏「复制为 Markdown」按钮；
  - UI 必须通过 `apps/site-renderer` 单测与 `test:geometry`（`1440/390` 明暗双主题零溢出、对比度 AA）。

## 4. 下一会话启动提示词（可直接复制）

```text
请严格遵守 AGENTS.md 与 docs/README.md 的分层阅读协议，先行读取：
1. docs/issues/registry.json（确认 P3-T045 与 P3-T046 均为 Done，P3-T047 已 Ready）
2. docs/issues/phase-3/P3-T047.md 与 docs/issues/handoffs/P3-T047-next-session.md
3. docs/adr/ADR-068-seo-redirects-and-ai-ready-distribution.md（§D3、§D4）与 docs/design/seo-redirects-and-ai-ready-spec.md（§2、§5）

目标：在当前分支 `codex/p3-e11-seo-redirects-ai` 认领并完成 P3-T047（Reader AI-Ready 端点、受限鉴权、「复制为 Markdown」与静态导出）：
1. 新增 `apps/site-renderer/src/lib/aiDistribution.ts`，基于 Active Publication Manifest 与 `@docfabric/kdoc-renderer/markdown` 实现：
   - `/llms.txt`（站点名、简介、默认语种、Documents / FAQs / API Reference 目录与 `<canonicalBaseUrl><route>.md` 链接）；
   - `/llms-full.txt`（按默认语种优先 → 导航树顺序 → 文档 → FAQ → API 拼接完整 Markdown，严格按 UTF-8 字节检查 `llmsFullMaxBytes` 仅在文档边界截断，附尾注与 `X-DocFabric-Truncated` / `X-DocFabric-Included-Pages` / `X-DocFabric-Total-Pages` 响应头）；
   - `<page>.md`（含 `/index.md`，YAML frontmatter + 规范 Markdown，支持文档/FAQ/API 与历史 `basePath` 归一化匹配）。
2. 更新 `apps/site-renderer/src/middleware.ts`：在 `isStaticAsset` 检查之前分发 `/llms.txt`、`/llms-full.txt` 与 `*.md`；尊重三项分布开关（关闭返 404）；公开站复用 `publicPageHeaders` ETag/304；受限站先经 `fetchPrivatePublication` 实时鉴权（401/403 零泄露），授权后带 `no-store, private`、`Vary: Cookie, Authorization` 与 `X-Robots-Tag: noindex, nofollow`。
3. 在 `DocumentArticle.astro`、`ReaderLayout.astro`（FAQ/API 页）、`readerI18n.ts`（`zh-CN` / `en`）与 `readerInteractions.ts` 新增「复制为 Markdown」按钮（受 `markdownEndpointsEnabled` 控制，带 `aria-live="polite"` 状态播报、图标反馈与剪贴板降级，桌面/390px 移动端不溢出）。
4. 更新 `DOCFABRIC_RENDERER_MODE=export` 静态导出管线，同步生成 `robots.txt`、`sitemap.xml`（仅当 `DOCFABRIC_SITE_BASE_URL` 有效）、`llms.txt`、`llms-full.txt`、`*.md` 与 `_redirects`。
5. 约束：不修改 Core Go 代码、OpenAPI 或 `apps/admin-web`。跑通 `pnpm --dir apps/site-renderer lint && pnpm --dir apps/site-renderer test && pnpm --dir apps/site-renderer run test:geometry` 以及根级 `pnpm lint && pnpm test && pnpm build`（Go 命令前置 `PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH" GOTOOLCHAIN=local`），更新 Execution Record / evidence / registry 并生成 `P3-T049`（或下一可执行项）交接提示词后本地提交代码（不要 push）。
```

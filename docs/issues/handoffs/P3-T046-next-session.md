# Next Session Handoff — P3-T046（共享 `@docfabric/kdoc-renderer/markdown` 序列化器与站点 SEO / 301 运行时）

- 交接生成时间：2026-12-10
- 当前分支：`codex/p3-e11-seo-redirects-ai`
- 前置完成任务：[`P3-T044`](../phase-3/P3-T044.md)（已于 2026-12-10 标记 `Done` / `self_review_passed`，证据见 [`P3-T044.md`](../evidence/P3-T044.md)）
- 当前候选任务：[`P3-T046`](../phase-3/P3-T046.md)（当前状态 `Ready`，可与 [`P3-T045`](../phase-3/P3-T045.md) 并行开发，等待用户授权启动）

## 1. 当前进度摘要

- `P3-T044` 已完成 OpenAPI `0.95.0 → 0.96.0`、向后兼容扩展 `RuntimeEntrypointResolution`（新增可选 `distribution` 与 `redirect`）、TS 类型生成物 [`packages/core-client/src/schema.gen.ts`](../../../packages/core-client/src/schema.gen.ts) 与数据库迁移 `0003`。
- `apps/site-renderer`、`packages/kdoc-renderer` 与 `packages/publication-schema` 尚未改动，现阶段可直接按 `ADR-068` §D3、§D4 开展纯前端包与渲染器中间件/SEO 实现。

## 2. 关键代码与契约锚点

- 契约与类型：
  - [`api/openapi.yaml`](../../../api/openapi.yaml)（`RuntimeEntrypointResolution`、`RuntimeSiteDistribution`、`RuntimeRedirectDirective`）
  - [`packages/core-client/src/schema.gen.ts`](../../../packages/core-client/src/schema.gen.ts)
- 共享渲染器锚点：
  - [`packages/kdoc-renderer/package.json`](../../../packages/kdoc-renderer/package.json)（新增 `"./markdown"` 子路径导出）
  - [`packages/kdoc-renderer/src/render.ts`](../../../packages/kdoc-renderer/src/render.ts)、[`numbering.ts`](../../../packages/kdoc-renderer/src/numbering.ts)、[`nestingNormalize.ts`](../../../packages/kdoc-renderer/src/nestingNormalize.ts)
  - [`packages/kdoc-markdown/README.md`](../../../packages/kdoc-markdown/README.md)（职责边界：Go `transfer/markdown` 仍是导入/导出权威，本扩展仅作只读在线分发与复制）
- 站点渲染器锚点：
  - [`apps/site-renderer/src/lib/multiSiteCache.ts`](../../../apps/site-renderer/src/lib/multiSiteCache.ts)（向后兼容解析 `RuntimeEntrypoint.distribution` 与 `redirect`，缺省回退默认值）
  - [`apps/site-renderer/src/middleware.ts`](../../../apps/site-renderer/src/middleware.ts)（必须在 `isStaticAsset` 检查之前拦截 `/robots.txt`、`/sitemap.xml` 与 `redirect`；受限站鉴权前移防探测）
  - [`apps/site-renderer/src/layouts/ReaderLayout.astro`](../../../apps/site-renderer/src/layouts/ReaderLayout.astro)、[`src/pages/index.astro`](../../../apps/site-renderer/src/pages/index.astro)、[`src/pages/[...slug].astro`](../../../apps/site-renderer/src/pages/[...slug].astro)

## 3. 非目标与重要约束

- **严禁实现** `/llms.txt`、`/llms-full.txt`、单页 `*.md` 端点、阅读页「复制为 Markdown」按钮与静态导出 `_redirects`（归 [`P3-T047`](../phase-3/P3-T047.md)）。
- **严禁修改** Core Go 业务代码、`apps/admin-web` 与 `packages/publication-schema/*.json`。
- **安全红线**：
  - 受限站点（`accessMode === "restricted"`）`/robots.txt` 固定 `Disallow: /`、`/sitemap.xml` 固定 `404`；未登录/无权访问命中重定向的路径**绝不能在鉴权前下发 301/302 或泄露目标 URL**（必须先经 `fetchPrivatePublication` 实时鉴权）；
  - 公开站 301 下发 `Cache-Control: public, max-age=300` 并保留原始 query 参数；JSON-LD 内嵌 `<script type="application/ld+json">` 必须将 `</` 转义为 `\u003c/` 防 XSS；
  - `@docfabric/kdoc-renderer/markdown` 保持同构纯函数（零 DOM 依赖）。

## 4. 下一会话启动提示词（可直接复制）

```text
请严格遵守 AGENTS.md 与 docs/README.md 的分层阅读协议，先行读取：
1. docs/issues/registry.json（确认 P3-T044 为 Done，P3-T046 为 Ready）
2. docs/issues/phase-3/P3-T046.md 与 docs/issues/handoffs/P3-T046-next-session.md
3. docs/adr/ADR-068-seo-redirects-and-ai-ready-distribution.md（§D3、§D4）与 docs/design/seo-redirects-and-ai-ready-spec.md（§2～§4）

目标：在当前分支 `codex/p3-e11-seo-redirects-ai` 认领并完成 P3-T046（共享 @docfabric/kdoc-renderer/markdown 序列化器与站点 SEO / 301 运行时）：
1. 在 `packages/kdoc-renderer` 新增 `./markdown` 子路径导出（`src/markdown.ts` + 单元测试），导出无 DOM 依赖纯函数 `renderKdocToMarkdown` 与 `extractKdocSummary`，完整支持 KDoc V1 20+ 类块（含 P2-E31 多级标题编号、分栏、嵌套容器、冻结 snippetRef、V2/V3 excerpts[] 与不可用中性占位、drawingBlock、documentLink 重写、apiRef 摘要）及全部 marks。
2. 在 `apps/site-renderer`：
   - 扩展 `src/lib/multiSiteCache.ts` 向后兼容解析可选 `distribution` 与 `redirect`；
   - 新增 `src/lib/seo.ts` 生成 `robots.txt`、`sitemap.xml`（严格 XML 转义、`lastmod`、禁收/受限返回 404）、Canonical / OpenGraph / Twitter Card / `alternate text/markdown` / JSON-LD（`</` 转义）；
   - 更新 `ReaderLayout.astro`、`index.astro`、`[...slug].astro`（受限站仅保留基础 title 与 `noindex, nofollow`）；
   - 更新 `src/middleware.ts`：在 `isStaticAsset` 之前精确分发 `/robots.txt`、`/sitemap.xml` 与 `redirect`（公开站 `max-age=300` + query 透传；受限站必须在 `fetchPrivatePublication` 鉴权通过后才可下发 301，禁止未登录泄露目标）。
3. 补齐 `packages/kdoc-renderer` 与 `apps/site-renderer` 单测，跑通 `pnpm --dir packages/kdoc-renderer lint && pnpm --dir packages/kdoc-renderer test`、`pnpm --dir apps/site-renderer lint && pnpm --dir apps/site-renderer test` 以及根级 `pnpm lint && pnpm test && pnpm build`（Go 命令前置 `PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH" GOTOOLCHAIN=local`），更新 Execution Record / evidence / registry 并生成或同步 `P3-T047` 交接提示词后本地提交代码（不要 push）。
```

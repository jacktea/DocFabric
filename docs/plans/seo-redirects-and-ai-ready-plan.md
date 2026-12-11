# P3-E11 实施计划：站点 SEO、301 重定向与 AI-Ready 静态分发

- Date: 2026-12-10
- Epic: `P3-E11`（Phase 3 退出后扩展，不重开历史 `P3-EXIT`）
- ADR: [ADR-068](../adr/ADR-068-seo-redirects-and-ai-ready-distribution.md)
- Spec: [seo-redirects-and-ai-ready-spec.md](../design/seo-redirects-and-ai-ready-spec.md)
- Status: **Completed**（2026-12-11；`P3-T044`～`P3-T049` 全部 `Done` / `self_review_passed`；双轮真实全栈验收 `72` checks / `0` unverified / `0` pageerror，证据 [P3-T049](../issues/evidence/P3-T049.md)）

---

## 1. 任务拆解与并行拓扑

```mermaid
flowchart LR
    T044["P3-T044<br/>契约 0.96.0 + 迁移 0003"]
    T045["P3-T045<br/>Core 设置/重定向/解析/失效"]
    T046["P3-T046<br/>@docfabric/kdoc-renderer/markdown + SEO/301"]
    T047["P3-T047<br/>AI-Ready 端点 + 复制按钮 + 导出"]
    T048["P3-T048<br/>Admin 分发设置 + 重定向 UI"]
    T049["P3-T049<br/>真实隔离全栈联合验收与收口"]

    T044 --> T045
    T044 --> T046
    T045 --> T047
    T046 --> T047
    T045 --> T048
    T047 --> T049
    T048 --> T049
```

1. **[P3-T044](../issues/phase-3/P3-T044.md)**（`Done` / `self_review_passed`；证据 [P3-T044](../issues/evidence/P3-T044.md)）：OpenAPI `0.95.0 → 0.96.0`、协议用例与 fixtures、Go/TS codegen、前向迁移 `0003_site_seo_and_redirects.sql`（140 → 142 表），6 个新端点返回诚实 `501`。
2. **[P3-T045](../issues/phase-3/P3-T045.md)**（`Done` / `self_review_passed`；证据 [P3-T045](../issues/evidence/P3-T045.md)）：Core 分发设置 upsert/ETag、重定向 CRUD + 环路检测 + 500 条限制 + 保留路径校验、`resolveRuntimeEntrypoint` O(1) 命中与 `scheduleSiteInvalidation` 推送、`core:integration` 全操作覆盖。
3. **[P3-T046](../issues/phase-3/P3-T046.md)**（`Done` / `self_review_passed`；证据 [P3-T046](../issues/evidence/P3-T046.md)）：`@docfabric/kdoc-renderer/markdown` 完整 20+ 块只读序列化器；`site-renderer` 页面 SEO Meta / JSON-LD、`sitemap.xml`、`robots.txt` 与 301 重定向中间件（含受限站鉴权前移）。
4. **[P3-T047](../issues/phase-3/P3-T047.md)**（`Done` / `self_review_passed`；证据 [P3-T047](../issues/evidence/P3-T047.md)）：`site-renderer` `/llms.txt`、`/llms-full.txt`（体量上限与安全截断）、单页 `*.md`（含 FAQ/API/首页）、受限站鉴权守卫、阅读页「复制为 Markdown」与静态导出 `_redirects`/SEO 文件。
5. **[P3-T048](../issues/phase-3/P3-T048.md)**（`Done` / `self_review_passed`；证据 [P3-T048](../issues/evidence/P3-T048.md)）：`admin-web` 接入 `@docfabric/core-client` `0.96.0`，交付「设置 → SEO 与 AI 分发」子页签、「域名与入口 → 路径重定向」CRUD + `_redirects`/Nginx 导出弹窗、以及「导航 → 改 slug 一键补 301」建议流程（严格遵守 `P2-E30` UI 卫生守卫）。
6. **[P3-T049](../issues/phase-3/P3-T049.md)**（`Done` / `self_review_passed`；证据 [P3-T049](../issues/evidence/P3-T049.md)）：一次性隔离 PostgreSQL 17.2（空库 `0001..0003` + `0002 → 0003` 存量逐字节无损升级演练）+ RustFS + Meilisearch + 真实 Go Core（内嵌 `/admin/`）+ Go Worker + 多站点 `site-renderer` + Playwright Chromium & `@axe-core/playwright` 连续两轮联合验收并收口 `P3-E11`。

---

## 2. 全栈联合验收场景清单（`P3-T049` 必测）

- **S1 数据库与迁移演练**：空库 `0001..0003`（142 表 / 42 `z_core_change`）与 `0002 → 0003` 存量 140 表逐字节 md5 无损升级 + 缺行默认读回。
- **S2 公开站点 SEO**：`robots.txt`、`sitemap.xml`（含 document/faq/api 与 `<lastmod>`）、HTML `canonical` / `og:*` / `JSON-LD` / `alternate text/markdown`；开启 `robotsDisallowAll` 后无需重建即时生效（`robots.txt` 变 `Disallow: /`，`sitemap.xml` 变 `404`）。
- **S3 实时 301/302 重定向**：在 Admin 创建 `301` 规则并验证不重启 Renderer 秒级生效、query 保留、环路/保留路径被 Core 拒绝 `422`、删除后恢复原路由/404；导航改 slug 一键补 301 全链路。
- **S4 AI-Ready 分发与体量截断**：`/llms.txt`、`/llms-full.txt`（测满阈值截断 + `X-DocFabric-Truncated: true`）、单页 `*.md`（含表格/公式/分栏/编号/代码块/摘录/画板/FAQ/API）及阅读页「复制为 Markdown」真实剪贴板与 `aria-live` 反馈；开关关闭后即时 `404`。
- **S5 受限站点零泄露防线**：受限站 `robots.txt` 固定 `Disallow: /`、`sitemap.xml` 为 `404`；未登录访问受限站 301 源路径、`/llms.txt`、`/llms-full.txt`、`<page>.md` 全部返回 `401`（不泄露重定向目标与正文）；本地登录后正常返回且携带 `no-store, private` + `Vary: Cookie, Authorization` + `X-Robots-Tag: noindex, nofollow`；撤权即时 `403`。
- **S6 静态导出回归**：`DOCFABRIC_RENDERER_MODE=export` 生成完整 `sitemap.xml`、`robots.txt`、`llms.txt`、`llms-full.txt`、`*.md` 与 `_redirects`。
- **S7 管理端权限、并发与 UI 矩阵**：`viewer`/`editor` 非负责人只读、归档 `409 ARCHIVED`、强 `If-Match` `412` 保留表单输入、`1440×900` / `390×844` × 明暗双主题 `0` 横向溢出、`@axe-core/playwright` `0` critical/serious。
- **S8 全仓门禁**：`toolchain:check`、`validate-contracts`、`codegen:check`、`db:smoke`、`db:constraints`、`core:integration`（272/272 操作零豁免）、`lint`、`test`、`build` 全部 exit `0`。

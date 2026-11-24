# P3-T040 下一会话交接与启动提示词

> 用法：在新会话中直接粘贴下方「下一会话启动提示词」代码块即可授权并启动 `P3-T040`。
>
> **前置完成说明**：`P3-T038` 与 `P3-T039` 均已完成（`Done / self_review_passed`）；完成 `P3-T040` 后将同时解锁 `P3-T041` 与 `P3-T042`。

## 当前进度摘要

- **分支与基线**：`codex/site-templates-and-ux`（含 `P3-T038` 交付 `acd2f76b`、`c6c33312` 及 `P3-T039` 交付提交，本地提交未 push；`main@b0831e83` 已同步 `origin/main`）。
- **前置任务状态**：
  - `P3-T038`（`acd2f76b`，**Done / `self_review_passed`**，[证据](../evidence/P3-T038.md)）：已完成 Publication V3 `$defs.theme` 可选字段（`presetKey`、`darkTokens`、`appearance`）与 `packages/publication-schema/fixtures/v3/*` 外观正反 fixtures（保持 `schema: "publication", version: 3` 不升 V4，V1/V2/FAQ 逐字节不变），以及 OpenAPI `0.81.0` 和迁移 `0061`。
  - `P3-T039`（**Done / `self_review_passed`**，[证据](../evidence/P3-T039.md)）：已完成 Core 5 套模板浅/深 WCAG AA 默认色板、暗色自定义 `brandPrimary` 对比度自适应、`SiteAppearance` 校验/同项目安全图片绑定与原子 `replaceSiteTheme`、构建期 Logo/DarkLogo/Favicon 精确版本冻结与 V3 `theme.darkTokens` / `theme.appearance` 写入，并通过 `core:integration`、`validate-contracts`、`lint`、`test`、`build`。

## 下一任务（P3-T040）代码锚点与实施提醒

- **目标文档与视觉基线**：
  - 按 `AGENTS.md` 分层阅读协议加载 `docs/issues/registry.json`（`P3-T040`）→ `docs/issues/phase-3/P3-T040.md` → `docs/adr/ADR-058-site-templates-appearance-and-reader-ux.md` → `docs/design/site-templates-spec.md` → `docs/plans/site-templates-plan.md`；
  - 视觉样板与配色参考：`docs/design/site-templates-prototype/`（`index.html`、`preview.html`、`tokens.css`、`styles.css`、`data.js`、`app.js`）；
  - 设计与状态冻结基线：`docs/design/decisions.md`、`docs/design/REVIEW-INDEX.md`、`docs/design/STATE-ACCEPTANCE-MATRIX.md`。
- **关键代码锚点**：
  - **`packages/kdoc-renderer`**：
    - `packages/kdoc-renderer/src/render.ts`（`case "codeBlock"`）：为代码块补充零外部 CDN 依赖的轻量词法语法高亮（支持常见语言 `ts/js/tsx/go/json/yaml/bash/sql/html/css` 及未知语言安全纯文本回退），输出语义 `tok-*` `<span>` 并维持 HTML/XSS 安全转义；
    - `packages/kdoc-renderer/src/styles.css`、`types.ts`、`tests/render.test.ts`：升级代码块浅/深双模式窗体、Callout / Steps / Tabs / 表格（`tabular-nums`）与 Excerpt Popover 在双模式下的样式与对比度。
  - **`apps/site-renderer`**：
    - `apps/site-renderer/src/types.ts`：在 `PublicationManifestV1` / `V3` 与主题类型上支持可选 `theme.presetKey`、`theme.darkTokens` 与 `theme.appearance`；
    - `apps/site-renderer/src/lib/site.ts`（`themeVars()` / `themeStyle()` 等）与 `src/lib/routes.ts`：落实 5 套模板默认浅/深色板兜底、副标题/推荐宽度/首页模式回退，确保缺失 `appearance` / `darkTokens` 的历史 V1/V2/旧 V3 快照确定性兼容；
    - `apps/site-renderer/src/lib/loader.ts`（`readerAssetUrl()`）与 `src/lib/multiSiteCache.ts`：通过既有 `assetPrefix` / `/{mountPrefix}/_pub/...` 机制安全渲染冻结 Logo、DarkLogo 与 Favicon，受限站点绝不泄露 `siteId` / `coreBaseUrl` 或绕过鉴权缓存头；
    - `apps/site-renderer/src/layouts/ReaderLayout.astro`、`src/components/Header.astro`、`src/components/Footer.astro`、`src/styles/reader.css`、`src/styles/api.css`：`<head>` 内联无闪烁明暗初始化脚本（`colorMode ∈ {"light","dark","system"}` + `localStorage` 偏好记忆）、顶栏三态切换按钮、公告条、安全校验后的顶栏外链（≤5）、多列页脚、基于 `manifest.apis.length > 0` / `manifest.faqs.length > 0` 的动态导航显隐；
    - `apps/site-renderer/src/pages/index.astro`、`src/pages/[...slug].astro`、`src/components/ApiReference.astro`、`src/components/ApiCatalog.astro`：落实 5 套模板（`help-center`、`developer-portal`、`internal-knowledge`、`partner-portal`、`blank`）差异化概览首页与正文排版、`homeMode = "first-doc"` 首篇文档直达与无文档回退、无 API/FAQ 优雅降级、双模式 API 参考页与统一升级的 `/{locale}/faq` 页面（分类计数胶囊筛选、页内过滤、修订元数据与关联文档直达）；
    - `apps/site-renderer/src/tests/*.test.ts`：补全 5 模板、双模式 CSS 变量、V1/V2/旧 V3 兼容、`first-doc`、无 API/FAQ 降级、外链安全拦截与受限响应头单元测试。
- **Go 工具链提示**：若运行仓库根脚本涉及 Go 校验，请显式前置 `PATH="/Users/xiaogang/.go/go1.25.5/bin:$PATH"`。
- **非目标**：
  - 不实现可折叠文档树交互、`Cmd/Ctrl+K` 弹层、TOC Scrollspy + `#` 锚点复制或正文图片 Lightbox（归 `P3-T041`）。
  - 不修改管理端 `apps/admin-web` UI（归 `P3-T042`）或后端 Go Core/Worker 代码（归 `P3-T039`）。

---

## 下一会话启动提示词（可直接复制使用）

```markdown
执行 **P3-T040**（共享渲染器双模式代码高亮与 `site-renderer` 5 套模板布局重构，`P3-E10` / 依赖 `P3-T038` 已 Done）。用户粘贴本提示词即授权将 `P3-T040` 从 `Planned` 复核转入 `Ready` → `In Progress`，在分支 `codex/site-templates-and-ux` 推进（若 `P3-T039` 正在同一本地目录并发运行，请先核对 Git 状态并在独立 worktree 或等待其提交后再同目录推进，**本地提交，不 push**）。

按 `AGENTS.md` 分层阅读协议加载：`docs/issues/registry.json` 的 `P3-T040` 条目 → `docs/issues/phase-3/P3-T040.md` → `docs/adr/ADR-058-site-templates-appearance-and-reader-ux.md` → `docs/design/site-templates-spec.md` → `docs/plans/site-templates-plan.md` → `docs/issues/handoffs/P3-T040-next-session.md`（同步参照样板 `docs/design/site-templates-prototype/` 与冻结基线 `docs/design/{decisions,REVIEW-INDEX,STATE-ACCEPTANCE-MATRIX}.md`）。先在 `registry.json` 与 `P3-T040.md` Execution Record 登记认领（Owner、开始状态 `In Progress`、基线分支与 commit）。

## 上游基线提醒

1. `P3-T038`（`acd2f76b`，`docs/issues/evidence/P3-T038.md`）已在 `packages/publication-schema/schema-v3.json` 的 `$defs.theme` 落地可选 `presetKey`、`darkTokens`、`appearance`（支持安全 URL、外链上限与精确 `{ assetId, version, resourcePath }` 资产引用），并保留 V1/V2/旧 V3 快照 100% 兼容。
2. 遵循产品核心不变量：无自定义 CSS/JS 注入；受限站点维持 `Cache-Control: no-store, private`、`Vary` 与同源鉴权，HTML 与内联数据绝不泄露内部 `siteId` / `coreBaseUrl` 或未授权资产。
3. 严守任务边界：不提前实现 `P3-T041`（可折叠文档树、`Cmd/Ctrl+K` 检索弹层、Scrollspy + 锚点复制、Lightbox），不修改 `apps/admin-web`（`P3-T042`）或后端 Core/Worker（`P3-T039`）。

## 推进要求

1. 在 `packages/kdoc-renderer` 实现零外部 CDN 依赖的代码块词法高亮（覆盖常见语言及安全纯文本回退）与浅/深双模式正文组件样式精修（代码块、Callout、Steps、Tabs、`tabular-nums` 表格、Excerpt Popover），保持全部 XSS 转义与现有测试通过。
2. 在 `apps/site-renderer` 消费 `manifest.theme.name`、`darkTokens` 与 `appearance`：落地 5 套模板差异化概览首页与正文排版（含 `homeMode = "first-doc"` 首篇文档直达/回退与无 API/FAQ 降级）、`<head>` 内联无闪烁明暗三态脚本与顶栏切换器、冻结 Logo/DarkLogo/Favicon 与品牌副标题/公告条/安全外链/多列页脚、动态主导航显隐、双模式 API 参考页与统一升级的 `/{locale}/faq` 页面，确保 V1 / V2 / 旧 V3 快照与 `mountPrefix` 零回归。
3. 补齐并跑通包级与全仓校验：`pnpm --filter @docfabric/kdoc-renderer lint && pnpm --filter @docfabric/kdoc-renderer test && pnpm --filter @docfabric/kdoc-renderer build`、`pnpm --filter @docfabric/site-renderer lint && pnpm --filter @docfabric/site-renderer test && pnpm --filter @docfabric/site-renderer build`，以及仓库根 `PATH="/Users/xiaogang/.go/go1.25.5/bin:$PATH" pnpm validate-contracts && pnpm lint && pnpm test && pnpm build`（全部退出码 0）。
4. 完成后将实测工作目录、命令、退出码与观测结果写入 `docs/issues/evidence/P3-T040.md`，同步 `P3-T040.md` Execution Record、`registry.json`（先 `Review`，自审后 `Done`）与 `docs/issues/phase-3/README.md`；按 `AGENTS.md` 为下一候选任务 `P3-T041` 生成 `docs/issues/handoffs/P3-T041-next-session.md`（若 `P3-T039` 亦已完成则在提示词中标明后续可协同解锁 `P3-T042`）并在交付末尾附上可直接复制的启动提示词，最后仅暂存本任务文件本地提交（不 push）。
```

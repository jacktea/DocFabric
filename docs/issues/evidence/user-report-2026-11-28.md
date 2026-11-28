# 用户直报 2026-11-28（site-renderer 外壳国际化 / 语言切换器 / Dev Toolbar）

## 范围

用户直报三项，均属 `apps/site-renderer` 读者端与共享渲染器的呈现层修复，无契约、无迁移、无后端变更：

1. **截图中的悬浮胶囊是什么，正式部署如何删除**：该组件是 Astro Dev Toolbar
   （Astro logo / 检查 / 审计 / 设置四个图标）。它只由 `astro dev` 的开发管线注入
   （`astro/dist/vite-plugin-astro-server/pipeline.js` 判定 `runtimeMode === "development"`），
   `astro build`、fixture 静态导出、`export` 单站导出、multi-site 容器镜像里的
   `dist/server/entry.mjs` 都不会生成它。本次在 `astro.config.mjs` 显式声明
   `devToolbar: { enabled: process.env.DOCFABRIC_DEV_TOOLBAR === "1" }`，默认关闭，
   避免本地/演示环境误把它当成站点组件；生产侧无需任何额外操作。
2. **外壳没有国际化**：内容多语言，但顶栏、文档树、TOC、面包屑、搜索页、FAQ/API 页
   框架、AI 问答抽屉、空态与错误文案、模板预设副标题/Hero、共享渲染器块级文案
   （Callout 标题、代码复制、引用徽标、"此图片引用不可用"）全部是写死中文。
3. **语言切换器是原生 select，样式不好看**：原实现只在 `select` 上加边框与内边距，
   浏览器默认下拉外观、字体与箭头都未收敛，与搜索框、明暗切换不在同一视觉体系。

## 交付

### 1. Dev Toolbar

- `apps/site-renderer/astro.config.mjs`：`devToolbar.enabled` 由 `DOCFABRIC_DEV_TOOLBAR`
  显式开启，默认 `false`。
- 验证：`astro build` 产物（`dist/index.html`、`dist/en/v1/getting-started/index.html`）
  grep `astro-dev-toolbar` 为 0；`astro dev --port 4399` 实测 DOM 中
  `astro-dev-toolbar` 元素与 `dev-toolbar` 脚本均为 `false`。

### 2. 读者外壳国际化（shell i18n）

- 新增 `apps/site-renderer/src/lib/readerI18n.ts`：`en` / `zh-CN` 两份**同形**字典
  （类型由 `Widen<typeof en>` 约束，任一语言少键或类型不符都会编译失败），
  `resolveUiLocale()` 把 `zh` / `zh-Hans` / `zh-TW` 等统一映射到 `zh-CN`，其余回落 `en`；
  `UI_LOCALE_DATA_ATTR` / `uiLocaleOf()` 供浏览器脚本读取同一 Locale。
- 新增 `apps/site-renderer/src/lib/templateCopy.ts`：5 套模板的 label / defaultSubtitle /
  Hero 中英文案，`resolveSiteAppearance()` 按**站点默认 Locale** 取值，
  `footer.copyright` 留空由外壳本地化回退，不再写死中文。
- 新增 `packages/kdoc-renderer/src/labels.ts`：`KdocUiLabels` + 中英两套块级文案，
  经 `KdocRenderOptions.labels` 注入；默认中文（编辑器 / 管理台行为不变），
  读者页按外壳 Locale 注入。共享渲染器不再内联中文常量。
- 改造面：`Header`（导航、搜索、AI 入口、明暗切换、语言切换、抽屉按钮）、
  `Footer`、`NavTree` + `navTree.ts`（标题、折叠 aria、不可用提示）、`TOC`、
  `DocumentArticle`（修订/受众/语言/上下篇）、`ReaderFeedback`（含客户端状态文案）、
  `ReaderLayout`（skip link、公告、抽屉、面包屑、回退横幅、快速搜索、AI 抽屉、Lightbox、
  明暗模式提示、复制反馈）、`ApiReference` / `ApiCatalog`（含筛选计数、复制反馈）、
  `pages/index.astro`（5 套模板文案）、`pages/search.astro`（含运行时渲染的筛选/分页/命中徽标）、
  `pages/[...slug].astro`（FAQ 列表/详情、API 面包屑）、`pages/404.astro`、`lib/api.ts`
  （安全语义、约束标签、状态码、示例注释）、`lib/readerInteractions.ts`（快速搜索状态机、
  AI 抽屉、锚点复制、灯箱）、`lib/readerQa.ts`、`lib/quickSearch.ts`、`lib/search.ts`。
- 外壳 Locale = **页面目标 Locale**：回退页（zh 目标 / en 正文）仍用中文外壳并保留
  "未翻译（显式回退）"横幅，`<html lang>` 继续反映实际正文语言（已有真实栈断言不变）。

### 3. 语言切换器视觉收敛

- `Header.astro`：地球图标 + 原生 `<select>`（保留真实控件语义，真实栈脚本仍按
  `.locale-switcher [data-locale-select]` 操作）+ 自绘 chevron；`aria-label`/`title`
  用 `Intl.DisplayNames` 在当前 Locale 下拼出语言名（如"切换语言（当前 英语）"）。
- `reader.css`：`.locale-switcher` 与 `.search-box` / `.color-mode-toggle` 同高（34px）、
  同边框、同圆角、同 hover/focus 环；`select` 去掉 `appearance`，宽度按内容在
  `2.9rem–6.4rem` 之间收敛并 `ellipsis`（避免首页"（暂无翻译）"把控件撑宽 90px）；
  窄屏（≤768 / ≤520px）隐藏地球图标并收紧宽度；`forced-colors` 下回退系统描边。

### 4. 验收暴露的既有缺陷修复（同页）

- `ApiReference.astro`：`role="tablist"` 内混入复制按钮（axe `aria-required-children`
  critical，6 处）；已将复制按钮移出 tablist 并用 `.api-code-bar` 包裹。
- 同一页 14–21 处横向滚动区（`.api-table-scroll`、`.api-code`、`.api-primary-code`）
  缺键盘可达性（axe `scrollable-region-focusable` serious）；补齐 `tabindex="0"`。
- 修复后 8 页面 × 2 视口 × 2 主题 = 32 组合，`@axe-core/playwright` **0 critical / 0 serious**。

## 验证

| 命令 | 结果 |
| --- | --- |
| `pnpm --dir apps/site-renderer lint` | exit 0（prettier + tsc） |
| `pnpm --dir apps/site-renderer test` | 196/196 pass（新增 `src/tests/reader-i18n.test.ts` 7 例） |
| `pnpm --dir apps/site-renderer exec astro build` | exit 0，10 pages |
| `pnpm --dir packages/kdoc-renderer lint` / `test` | exit 0 / 49 pass |
| `pnpm --dir apps/admin-web lint` / `test` | exit 0 / 671 pass |
| 本地静态服务器 + Playwright（1440/390 × light/dark，8 页面） | axe 0 critical / 0 serious |
| `astro dev --port 4399`（dark 关闭前后） | 无 `astro-dev-toolbar` 元素与脚本 |

产物抽查：`dist/en/v1/*` 正文页中文残留 0（此前 3 处）；
`dist/en/v1/api-users` 仅剩契约作者文案（Tag 名）为中文，框架文案已英文。

## 真实栈脚本同步

外壳语言改变后，按中文断言的脚本同步为"按站点默认 Locale 断言"：
`scripts/site-reader-core.mjs`、`scripts/developer-portal-core.mjs`、
`scripts/faq-publication-core.mjs`（三处站点默认 Locale 均为 `en`）。
`scripts/p3-t043-site-templates-e2e.mjs`、`scripts/p2-t079-*` 的读者断言均为
**内容**文案（作者数据）或 `zh-CN` 默认站点，未改动。

## 未验证 / 边界

- 未在本机重跑上述真实栈 E2E（需要隔离 PostgreSQL + RustFS + Meilisearch + 真实 Core）；
  仅静态构建 + Playwright 渲染验证，脚本改动按同语义替换断言。
- `admin-web` 站点预览（`PreviewReader.tsx`）不在本次范围，仍为中文外壳。
- 新增语言（如 `ja-JP` 站点）外壳回落英文，符合"未提供该语言外壳即用英文"的取舍；
  若后续要扩展外壳语言，只需在 `readerI18n.ts` 增加一份同形字典。

## 追加（同一批）页脚排版自适应

同一次用户直报还指出页脚版式问题：所有模板都是「左品牌块 + 右单列链接」的固定两栏，
`space-between` 把小站点推到画布两端，中间留出大块空白。已在同一分支修复，
详见 [user-report-2026-11-28-footer](./user-report-2026-11-28-footer.md)：
新增 `apps/site-renderer/src/lib/footer.ts`（`resolveFooterLayout()`），页脚按内容量在
`footer-compact`（品牌块 + 紧邻的一行链接，同基线）与 `footer-columns`（带标题的分栏）
之间自动切换，作者配置的 `appearance.footer.columns` 优先；模式判定读全站各 Locale 的
最大值，切换语言不跳动。`docs/design/site-templates-spec.md` 新增 §4.4。

site-renderer 现为 203 tests / lint 0 / build 0；6 页面 × 3 视口 × 明暗 axe 0 critical/serious；
4 页面 × 5 视口（1440/1024/768/390/320）零横向溢出。

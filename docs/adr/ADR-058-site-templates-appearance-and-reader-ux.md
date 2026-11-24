# ADR-058 — 站点模板体系（5 套双模式预设）、受控外观配置与读者端阅读体验升级

- Status: **Accepted**（2026-11-24 用户通过 `/grill-me` 对齐 7 项设计共识、评审并确认离线视觉样板 `docs/design/site-templates-prototype/` 及“站点文档树父节点可折叠”规则，并正式同意立项 `P3-E10`）
- Date: 2026-11-24
- Scope: Knowledge Core 5 套模板双模式默认色板与受控外观（`SiteAppearance`）、PostgreSQL 前向迁移 `0061`、OpenAPI `0.81.0`、Publication V3 可选 `theme.appearance` 扩展与历史 V1/V2/V3 兼容、`@docfabric/kdoc-renderer` 双模式代码语法高亮、`apps/site-renderer` 5 套差异化布局与阅读体验（明暗模式 / `Cmd+K` / Scrollspy + 锚点复制 / Lightbox / 可折叠文档树 / 动态顶栏与无来源降级）、`apps/admin-web`「主题与模板」收口
- Amends: [ADR-003](ADR-003-publication-manifest.md)、[ADR-007](ADR-007-renderer-isolation.md)、[ADR-020](ADR-020-site-draft-governance.md)、[ADR-022](ADR-022-publication-snapshot-generation.md)、[ADR-053](ADR-053-unified-site-runtime-and-entrypoints.md)
- Upstream: [ADR-005](ADR-005-search-projection.md)、[ADR-034](ADR-034-faq-publication-sources-and-reader.md)、[ADR-038](ADR-038-api-publication-payload.md)、[ADR-041](ADR-041-private-site-runtime-access.md)、[ADR-056](ADR-056-space-unified-tree-and-authoring.md)、[ADR-057](ADR-057-retire-product-versions-and-publication-v3.md)

---

## Context

`P3-T004`、`P3-T010` 与 `P3-E05`～`P3-E09` 已跑通多站点无状态渲染运行时、受管入口与 Publication V3 链路，但站点“最后一公里”的呈现质感与可配置能力存在明显短板：

1. **5 套声明模板名实不符**：Core（`backend/internal/core/site_theme.go`）与 Admin（`siteTheme.ts`）虽声明了 `help-center`、`developer-portal`、`internal-knowledge`、`partner-portal`、`blank` 五套模板，但全部共用同一份 `themeBaseline`（`#4338CA`）且渲染端 [ReaderLayout.astro](../../apps/site-renderer/src/layouts/ReaderLayout.astro) / [index.astro](../../apps/site-renderer/src/pages/index.astro) 完全忽略 `manifest.theme.name`，导致无论选择哪种模板都渲染为同一套“帮助中心”写死文案与单调样式。
2. **缺乏站点品牌与明暗呈现基线**：Site 无法设置站点 Logo / Favicon、品牌副标题、首页 Hero 文案、可选公告条、顶栏外链或页脚版权，也缺少浅色/深色/跟随系统三态支持；同时当站点未发布 FAQ 时首页仍展示尴尬的空提示。
3. **读者端基础阅读体验缺口**：当前正文代码块缺少语法高亮，右侧目录缺少滚动联动（Scrollspy）与章节锚点快捷复制，缺少全局 `Cmd/Ctrl+K` 快捷检索弹层与图片点击放大灯箱（Lightbox），且左侧文档树无法按 Folder 或父文档折叠子树。
4. **后台入口割裂**：切换模板预设藏在站点「设置」页的裸文本输入框，无法与「主题」页签中的配色覆盖、外观配置和实时预览协同。

基于 2026-11-24 的设计对齐与离线视觉样板验证，在不违背 DocFabric 核心边界（无自定义 CSS/JS/主题市场、Site 模板不变成永久硬编码 Site Type、内容编校与发布快照严格分离、历史 Publication V1/V2/V3 可读可回滚）的前提下，正式立项本批次。

---

## Decision

### D1. 落实 5 套声明模板骨架与独立双模式色板

- 保留既有 5 个 `themePreset` / `CreateSiteTemplate` 枚举值，零破坏兼容既有 API、数据库草稿与历史快照：
  - `help-center`（帮助中心）：点阵底纹居中搜索 Hero + 快捷话题芯片 + 3 列主题分类卡 + 精选 FAQ 手风琴 + 技术支持尾条；
  - `developer-portal`（开发者门户）：非对称双栏工程 Hero（左侧引导+可选 CLI 命令条；右侧实时 API 端点速查卡）+ 核心工程指南网格 + API 契约清单表 + 工程高对比代码窗与双栏 API 参考页；
  - `internal-knowledge`（内部知识库）：去营销 Hero 的高信息密度工作台（顶部集成搜索条 + 4 列常用入口 + 空间目录树总览 + 近期批准修订）；文档页展示完整面包屑与空间/修订/受众/日期元信息条；
  - `partner-portal`（合作伙伴门户）：松青色商务分栏 Hero（含快照交付资源统计卡）+ 按合作场景双列大卡 + 结构化多列页脚；
  - `blank`（极简空白）：纯净黑白灰与 1px 发丝线极简目录页，默认/推荐配合「直达首篇文档（`homeMode=first-doc`）」提供纯三栏无干扰阅读视图。
- **消除共享单色板**：Backend `site_theme.go` 为 5 套模板分别定义经过 WCAG AA 校验的浅色默认色板（`lightTokens`）与深色默认色板（`darkTokens`），并通过 `ThemePreset` / `SiteThemeResolutionV2` 对外暴露目录，作为 Admin 与 Renderer 的唯一真相源；对未识别旧预设名继续降级回退到冻结基线并标记 `recognized: false`。

### D2. 明暗模式（Light / Dark / System）与自定义品牌主色自适应

- 站点支持配置默认显示模式 `colorMode ∈ {"light", "dark", "system"}`（默认 `"light"`）；读者端顶栏内置浅色/深色/跟随系统切换按钮（使用浏览器本地存储记忆读者偏好，不涉及服务端写请求）。
- **覆写适配策略**：
  - 既有 8 色 `ThemeTokenOverrides` 继续作用于浅色模式（未覆写字段跟随所选模板的浅色默认色板）；
  - 当管理员覆盖了 `brandPrimary` 时，深色模式确定性计算相对亮度（WCAG luminance）并向高明度方向自动适配主色与按钮文字前景色，确保链接文本与主按钮在深色背景下的对比度 ≥ 4.5:1；其余 7 项深色表面与边框使用所选模板调校好的深色色阶，避免纯色反转导致脏灰或低对比。

### D3. 受控站点外观配置（`SiteAppearance`，零自定义 CSS/JS）

在严禁任意 HTML、CSS、JavaScript 或第三方主题包上传的前提下，新增封闭、强校验的受控外观结构体 `SiteAppearance`：

```text
SiteAppearance {
  colorMode:       "light" | "dark" | "system"
  homeMode:        "portal" | "first-doc"
  contentWidth:    "standard" | "wide"      // 760px vs 920px
  brandSubtitle:   string?                  // ≤ 60 chars；空值跟随模板副标题
  logoAssetId:     Id?                      // Project 级素材库图片资产
  darkLogoAssetId: Id?                      // 深色模式可选替换 Logo
  faviconAssetId:  Id?                      // Project 级素材库图标/图片资产
  announcement:    { enabled, text (≤ 160), linkLabel? (≤ 40), linkUrl? }?
  hero:            { title? (≤ 100), subtitle? (≤ 240), cliCommand? (≤ 160), quickTopics? (≤ 6) }?
  headerLinks:     Array<{ label (≤ 40), url }> // ≤ 5 项；仅允许站内相对路径 '/' 或 'https://' / 'http://'
  footer:          { copyright? (≤ 160), columns? (≤ 2 列, 每列 ≤ 6 项) }?
}
```

- **持久化与并发**：
  - 前向迁移 `0061_site_appearance.sql` 在 `site_theme` 表新增 `appearance jsonb NOT NULL DEFAULT '{}'::jsonb` 列，并新增闭合校验触发器检查顶层键与类型，继续保持原有 8 色 `overrides` 形态触发器与 `metadata_version` 强 ETag（`If-Match`）并发语义；
  - 未显式保存过 `site_theme` 的站点读时补全安全默认值，**禁止在站点草稿更新路径绕过 `If-Match` 或写入未声明字段**。
- **OpenAPI `0.81.0`（增量非破坏）**：
  - `SiteTheme`、`ReplaceSiteTheme`（可选 `presetKey`、`overrides`、`appearance`，允许同事务原子切换模板并决定保留或清空 8 色覆写）、`SiteThemeResolution` / `SiteThemeResolutionV2`（返回 `preset` 含 `lightTokens` / `darkTokens`、`appearance`、`effectiveTheme`、`activeAppearance`）；
  - 既有仅传 `{ overrides }` 的旧调用方保持 100% 向后兼容。
- **Asset 版本冻结不变量（冻结规则 #2）**：
  - 绑定 `logoAssetId` / `darkLogoAssetId` / `faviconAssetId` 时必须校验目标资产属于同一 `Project` 且为安全图片媒体类型（拒绝非图片附件与跨项目资产）；
  - 构建 Publication 快照时解析各外观资产当前精确 `version` 并写入 `manifest.assets[]` 与主题外观快照对象；后续素材库替换新版本或删除资产时，**绝不追写既有已构建/已激活 Publication 的 Logo/Favicon 字节**；
  - 若草稿引用的资产在构建前已被删除或不可用，构建期发出明确诊断告警并降级为默认品牌文字标识，不悄然崩溃。

### D4. Publication Manifest V3 向后兼容可选扩展

- 沿用 `P3-T037` 在 `packages/publication-schema/schema-v3.json` 中可选扩展 `children[]` 的成熟做法，在 `schema-v3.json` 的 `$defs.theme` 中以**可选字段**扩展：
  - `theme.presetKey` / `theme.darkTokens`（8 色深色最终解析令牌）；
  - `theme.appearance`（冻结的呈现外观，其中 `logoAssetId` 等同步携带着已冻结的精确 `(assetId, version)` 引用与资源路径）。
- 维持 `schema: "publication", version: 3` 不变（不升 V4）；`schema.json`（V1）与 `schema-v2.json`（V2）保持逐字节不变。
- **零损失兼容与回滚**：
  - 历史 V1、V2 与未含 `theme.appearance` 的既有 V3 快照保持 100% 可读、可索引、可逐字节复用制品回滚；
  - Renderer 对缺失 `appearance` 或 `darkTokens` 的历史快照确定性按 `manifest.theme.name`（若无则回退 `help-center`）推导默认外观与深色阶。

### D5. 概览页「80% 自动派生 + 20% 轻量覆写」与动态降级

- 概览页结构化内容（主题分类卡片、开发者快速指南与 API 契约清单表、内部知识库目录总览与近期批准修订、合作场景与快照资源概览、帮助中心精选 FAQ）**全部自动派生自 Publication Manifest**（`navigation`、`documents`、`apis`、`faqs`），**不设立独立的「首页搭建器」**，杜绝导航与首页数据漂移。
- **动态主导航与零空态降级**：
  - 顶栏主导航、移动抽屉与页脚入口按实际发布内容动态显隐：`API 参考` 仅在 `manifest.apis.length > 0` 时展示，`FAQ` 仅在 `manifest.faqs.length > 0` 时展示；取消“不可点灰掉占位”；
  - `help-center` 首页在 `faqs.length === 0` 时整块隐藏精选 FAQ 区块（并提供进入 `{locale}/faq` 的全部常见问题链接）；
  - `developer-portal` 首页在 `apis.length === 0` 时隐藏 API 契约清单表，并将 Hero 右侧速查卡优雅降级为从文档内容/快速入门派生的部署代码示例卡片。

### D6. 读者端交互增强与「父节点可折叠文档树」

1. **站点左侧文档树父节点折叠规则（桌面左侧栏与移动端抽屉一致）**：
   - **Folder / 分组父节点（`NavigationGroup`，含源自 Space `folder` 的子树分组）**：节点本身不对应文档页面，**仅支持折叠/展开**；整行渲染为可聚焦 `<button>`，携带 `aria-expanded` 与 `aria-controls` 及方向指示箭头。
   - **文档父节点（含非空 `children[]` 的 `NavigationPage`）**：节点自身对应一篇已发布文档且拥有子文档，采用**双控件行**：
     - 标题链接（`<a href="...">`）：点击直接打开该父文档页面；
     - 独立折叠按钮（`<button aria-expanded="..." aria-controls="..." aria-label="展开或折叠 <标题> 的子文档">`）：点击仅切换该文档子树的展开/折叠状态，**绝不触发页面导航**。
   - **叶子文档节点**：仅保留打开链接，无折叠控件。
   - **默认展开与活动页保护**：初始默认展开，用户在当前会话折叠/展开状态保持在页面本地状态或 `sessionStorage`；通过路由、搜索、面包屑或上下篇进入某子文档时，**自动展开该文档的全部祖先节点**，确保当前激活项在目录树中可见。
2. **4 项基础阅读交互**：
   - **`Cmd/Ctrl+K` 全局快速检索弹层**：受管/SSR 模式复用同源 `/{mountPrefix}/_gateway/search`（受限站点严格透传登录态并维持 401/403 零泄露，严禁越权或引入草稿）；静态导出 / 离线 fixture 回退基于当前 `PublicationManifest` 的客户端本地检索；支持键盘 ↑↓ 选择、Enter 跳转与 Esc 恢复焦点。
   - **TOC Scrollspy + 标题锚点复制**：基于 `IntersectionObserver` 实时高亮右侧目录当前所在章节，文档 H2–H4 标题旁提供 `#` 锚点复制按钮及屏幕阅读器状态反馈。
   - **双模式代码语法高亮**：在 `@docfabric/kdoc-renderer`（服务端/构建期共享渲染管线）落地轻量零大体积客户端依赖的词法高亮（支持常见语言及回退），同时适配浅色与深色阅读窗体。
   - **正文图片 Lightbox 放大灯箱**：点击已发布的 `figure / image` 图片打开高对比度居中放大预览（含 AltText 说明），支持 Esc 与背景点击关闭并恢复焦点至原触发图片按钮。

### D7. 管理端「主题与模板」统一配置体验

- 将站点详情「主题」页签升级为 **「主题与模板」**，统一承载：模板可视化卡片（切换模板时若存在 8 色自定义覆写，弹出明确选择「保留当前自定义配色」或「重置为新模板默认色板」）、受控外观配置（明暗模式 / 首页模式 / 阅读宽度 / Logo 与 Favicon 素材库选择 / 公告条 / Hero / 顶栏外链 / 页脚）、8 色 Token 覆写与对比度报告、以及随所选模板动态切换结构与明暗/桌面移动视口的实时预览。
- 站点「设置」页移除裸文本 `themePreset` 输入框（改为只读引导链接至「主题与模板」页签），保留站点基本标识、Locale 策略与停用管理。

---

## Consequences

### Positive
- 彻底兑现既有 5 套站点模板产品承诺，显著提升对外 Help Center、Developer Portal、Partner Portal 与内部 Wiki 的最终呈现水准。
- 严格遵循“80% 自动派生 + 20% 受控外观”与“无自定义 CSS/JS”，兼顾美观度、安全性（防 XSS / 防受限泄露）与管理端极简心智。
- 向后兼容 Publication V1/V2/V3 历史快照与前向增量 OpenAPI `0.81.0`，不破坏既有发布原子性、回滚与双索引物理隔离。

### Trade-offs & Risks
- `site_theme` 引入 `appearance jsonb` 与资产版本绑定后，构建期需校验引用的资产是否仍存活；已通过“缺失时告警并安全降级品牌文字、已有快照永久冻结版本”化解。
- 代码高亮与 Lightbox 若采用重型浏览器端运行时会增大静态站包体，因此决定在共享 `kdoc-renderer` 编译/渲染期输出轻量 Token HTML，客户端脚本保持极小体积与渐进增强。

---

## Alternatives Considered

1. **在 Admin 新增独立的「首页拖拽搭建器」与自定义 HTML/CSS 注入**：被否决。与 [PLAN.md](../../PLAN.md) §9（不做自定义 Theme Marketplace 与复杂低代码）冲突，且会造成导航与首页两套数据漂移并引入安全风险。
2. **为此批次另立 Publication V4**：被否决。本次仅对 `theme` 节点进行可选字段增量扩展（`appearance` / `darkTokens`），沿用 `P3-T037` 的 V3 兼容演进策略，可避免大量历史测试与多版本封套维护成本。
3. **文档树父节点点击标题同时展开并跳转**：被否决。用户明确要求“Folder 只能折叠，父文档既可打开也可折叠”；双控件拆分确保用户只想预览下级目录时不意外离开当前阅读页。

---

## Follow-ups

- 冻结视觉样板基线：[docs/design/site-templates-prototype/](../design/site-templates-prototype/)
- 功能规格：[docs/design/site-templates-spec.md](../design/site-templates-spec.md)
- 实施计划与迁移草案：[docs/plans/site-templates-plan.md](../plans/site-templates-plan.md)
- 规划批次 `P3-E10`（`P3-T038`～`P3-T043`）：首项任务 `P3-T038` 就绪待授权开工。

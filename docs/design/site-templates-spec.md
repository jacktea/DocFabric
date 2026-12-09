# 站点模板体系、受控外观与读者端阅读体验 — 功能规格（Spec）

- 状态：**Implemented（批次 `P3-E10` 已交付并联合验收收口，2026-11-25；2026-12-09 `P2-E30` 阅读网格与模板减噪一致性收敛已全部完成）**（2026-11-24 通过 `/grill-me` 锁定 7 项设计共识、完成离线样板评审并登记批次 `P3-E10`；`P3-T038`～`P3-T043` 六项全部 Done，真实栈联合验收证据 [P3-T043](../issues/evidence/P3-T043.md)；`P2-T140`/`P2-T143` 读者端 `760px` 阅读流与 5 模板降噪及硬守卫收口见 [P2-T140](../issues/evidence/P2-T140.md) 与 [P2-T143](../issues/evidence/P2-T143.md)）
- 关联决策：[ADR-058](../adr/ADR-058-site-templates-appearance-and-reader-ux.md)
- 实施计划：[site-templates-plan.md](../plans/site-templates-plan.md)
- 视觉样板基线：[docs/design/site-templates-prototype/](site-templates-prototype/)（[工作台](site-templates-prototype/index.html) · [纯净预览页](site-templates-prototype/preview.html)）

---

## 1. 总体原则与产品不变量

1. **模板是呈现基线与初始化预设，不是永久 Site Type**：延续 [PLAN.md](../../PLAN.md) 与 [decisions.md](decisions.md) 冻结边界，Site 始终只归属 `Project`，随时可在管理端切换 `themePreset`，且切换仅影响草稿，不修改已激活 Publication。
2. **零自定义 CSS / JS / 主题上传**：所有外观能力均通过强校验的封闭配置对象 `SiteAppearance` 与 8 色 `ThemeTokenOverrides` 表达，禁止任意 `<script>`、`<style>`、`javascript:` URL 或外部 CDN 脚本注入。
3. **80% 结构自动派生 + 20% 受控覆写**：不设立独立的“首页拖拽搭建器”；各模板概览页里的分类卡、API 速查与契约表、内部目录总览与近期修订、合作资源统计与精选 FAQ 均自动派生自当前 Publication Manifest。
4. **内容编校与发布快照严格分离**：修改模板、配色、Logo 或外观文案只保存至 `sites.draft` / `site_theme` 草稿；只有管理员显式触发快照构建并激活后，线上读者站才切换（且旧 V1/V2/V3 快照保持 100% 可读与逐字节回滚）。
5. **受限站点零泄露边界不放松**：`Cmd/Ctrl+K` 弹层、明暗切换、API/FAQ 动态导航与外观资源读取在受限站点中均须维持 `Cache-Control: no-store, private`、`Vary` 与同源网关鉴权，未登录/无权用户不可探测任何标题、数量或资产字节。

---

## 2. 五套模板骨架与双模式默认色板

### 2.1 布局骨架与自动派生规则

| 模板 Key | 定位与视觉气质 | 概览页（`homeMode = "portal"`）结构 | 文档页 / 导航特点 |
| --- | --- | --- | --- |
| `help-center` | 对外产品帮助中心（亲和清透） | 细点阵底纹居中搜索 Hero + 快捷话题芯片 + 3 列主题分类卡（源自 `homeGroups`）+ 精选 FAQ 手风琴（`manifest.faqs.length > 0` 时展示，含「浏览全部常见问题」入口）+ 技术支持引导条 | 宽敞 260px 左侧栏、舒适阅读行距 |
| `developer-portal` | 开发者文档与 API 门户（紧凑工程） | 非对称双栏工程 Hero（左侧定位文案 + 可选 CLI 复制条；右侧实时 `POST/GET` API 端点速查卡，无 API 时自动降级为文档部署代码示例卡）+ 核心工程指南网格 + API 契约清单表（`manifest.apis.length > 0` 时展示） | 紧凑 240px 侧栏、高对比深灰代码窗、双栏 API 参考页（左参数/Schema + 右粘性多语言示例与 JSON 响应） |
| `internal-knowledge` | 组织内部 Wiki（高信息密度） | **无营销大 Hero**：顶部工作台快捷搜索条 + 4 列常用入口卡片 + 双栏概览（左：空间目录树总览；右：按修订号/日期倒序的近期批准修订列表） | 248px 紧凑侧栏；正文顶部固定展示完整路径面包屑与精炼元信息条（空间、修订号、受众、更新日期） |
| `partner-portal` | 合作伙伴与生态门户（商务可信） | 商务分栏 Hero（左侧定位与主次按钮；右侧自动汇总当前快照的文档数/API 端点数/FAQ 条数/支持语言数）+ 2 列合作场景大卡（源自 `homeGroups`）+ 多列页脚 | 强调品牌 Logo、清晰交付场景分区与结构化页脚 |
| `blank` | 极简通用手册（低噪点纯阅读） | 克制的纯标题 + 1px 发丝线目录索引清单（推荐默认 `homeMode = "first-doc"` 直达首篇文档） | 纯净黑白灰、最少徽章与装饰、突出正文排版 |

### 2.2 五套模板浅/深双模式 WCAG AA 色板基线

> 所有预设色板均由后端 `site_theme.go` 统一定义并通过 OpenAPI `SiteThemeResolutionV2` 返回给 Admin 与 Renderer（消除前后端双份硬编码漂移）。

| 模板 Key | 浅色：`brandPrimary / pageBg / surfaceBg / border / textPrimary / textMuted` | 深色：`brandPrimary / pageBg / surfaceBg / border / textPrimary / textMuted` |
| --- | --- | --- |
| `help-center` | `#2563EB` / `#FFFFFF` / `#F8FAFC` / `#E2E8F0` / `#0F172A` / `#5B6B82` | `#60A5FA` / `#0B0F17` / `#111827` / `#263246` / `#F1F5F9` / `#94A3B8` |
| `developer-portal` | `#0F766E` / `#FFFFFF` / `#F7F9FA` / `#DCE3E8` / `#0F172A` / `#5A697D` | `#2DD4BF` / `#090D11` / `#0F141B` / `#25303F` / `#EDF2F7` / `#93A3B8` |
| `internal-knowledge` | `#4338CA` / `#FFFFFF` / `#FAFAFA` / `#E4E4E7` / `#18181B` / `#5F5F69` | `#818CF8` / `#0E0E11` / `#15151A` / `#2E2E38` / `#F4F4F5` / `#A1A1AA` |
| `partner-portal` | `#15614B` / `#FCFCFB` / `#F4F6F4` / `#DCE3DF` / `#1A2421` / `#52645D` | `#34D399` / `#0C1210` / `#121B18` / `#293A34` / `#ECF3F0` / `#91AAA0` |
| `blank` | `#111827` / `#FFFFFF` / `#FFFFFF` / `#E5E7EB` / `#111827` / `#59606D` | `#F4F4F5` / `#0A0A0A` / `#111111` / `#262626` / `#F4F4F5` / `#9CA3AF` |

### 2.3 明暗模式切换与品牌主色自适应规则

1. **三态默认与读者切换**：站点外观可设置默认 `colorMode`（`"light" | "dark" | "system"`，默认 `"light"`）；读者端页面 `<head>` 注入极小无闪烁初始化内联脚本读取读者本地偏好（`localStorage`，key 按站点作用域或渲染器作用域隔离）并解析 `system` 媒体查询，顶栏提供循环切换按钮。
2. **主色覆写暗色适配**：管理员在 `overrides.brandPrimary` 设置自定义 HEX 色值时：
   - 浅色模式直接使用 `overrides.brandPrimary` 作为实心按钮背景（自动选用白色或深色文字使对比度 ≥ 4.5:1），链接文字在对比度不足 4.5:1 时自动按相对亮度压暗；
   - 深色模式下由后端确定性计算并将 `overrides.brandPrimary` 向高明度方向混合提亮，直至与深色卡片背景对比度 ≥ 4.5:1，同时输出对应 `brandOnSolid`（深色前景色），随快照写入 `theme.darkTokens`。

---

## 3. 受控站点外观（`SiteAppearance`）字段与校验规则

| 字段路径 | 类型 / 约束 | 默认行为与校验规则 |
| --- | --- | --- |
| `colorMode` | `"light" \| "dark" \| "system"` | 默认 `"light"` |
| `homeMode` | `"portal" \| "first-doc"` | 默认按模板预设（`blank` 推荐 `"first-doc"`，其余 `"portal"`）；为 `"first-doc"` 时访问站点根路径 `/` 重定向或直接渲染该 Locale 导航第一篇可见文档（无文档时回退门户空态） |
| `contentWidth` | `"standard" \| "wide"` | `"standard"` = `760px`，`"wide"` = `920px`（`developer-portal` 推荐 `"wide"`，其余 `"standard"`） |
| `brandSubtitle` | `string \| null`（`≤ 60` 字符） | 留空时回退模板默认副标题（如“帮助中心”“开发者文档”）；替代此前写死的「帮助中心」字样 |
| `logoAssetId` / `darkLogoAssetId` / `faviconAssetId` | `Id \| null` | 必须属于当前 `Project`、未软删且媒体类型为安全图片（`image/png`, `image/jpeg`, `image/webp`, `image/svg+xml`, `image/x-icon`）；构建快照时解析精确最新 `version` 写入 `manifest.assets[]` 与主题快照；不传则呈现默认 SVG 品牌标识与首字母图标 |
| `announcement` | `{ enabled, text (≤160), linkLabel? (≤40), linkUrl? }` | `enabled=false` 或 `text` 为空时不渲染；`linkUrl` 仅允许站内 `/` 开头相对路径或 `http(s)://`，禁止 `javascript:` / `data:` |
| `hero` | `{ title? (≤100), subtitle? (≤240), cliCommand? (≤160), quickTopics? (≤6 项, `{ label, url }`) }` | 留空按 `{site.name}` 与模板文案派生；`cliCommand` 仅在 `developer-portal` 渲染 |
| `headerLinks` | `Array<{ label (≤40), url }>`（`≤ 5` 项） | 校验安全 URL；超 5 项返回 `422` |
| `footer` | `{ copyright? (≤160), columns? (≤2 列, `{ title (≤40), links (≤6 项) }`) }` | 页脚默认不渲染；`footer` 为 `null` 即不显示，配置后只呈现 `copyright` 与作者链接组，不派生任何内容（见 §4.4） |

---

## 4. 站点文档树折叠交互、动态导航与阅读增强

### 4.1 站点左侧文档树父节点可折叠规范（强制产品规则）

适用范围：`apps/site-renderer` 桌面左侧导航栏（`NavTree.astro`）与移动端抽屉导航（`#nav-drawer`），以及 `apps/admin-web` 站点预览读端（`PreviewReader.tsx`）。

| 节点类型 | DOM 与控件形态 | 点击 / 键盘交互 | 约束 |
| --- | --- | --- | --- |
| **Folder / 分组父节点**（`NavigationGroup` / 顶级分组 / 嵌套 Folder） | 整行渲染为 `<button type="button" class="nav-group-toggle" aria-expanded="true\|false" aria-controls="...">` + 线框旋转箭头 | 点击整行或按 `Enter` / `Space` 切换子树展开/折叠 | **只能折叠，不能打开**；节点本身不绑定路由 |
| **文档父节点**（含非空 `children[]` 的 `NavigationPage`） | 双控件行：`<a href="..." class="nav-link">` + 独立折叠按钮 `<button type="button" class="nav-branch-toggle" aria-expanded="true\|false" aria-controls="..." aria-label="展开或折叠 <标题> 的子文档">` | 点击标题链接打开该文档正文；点击折叠按钮仅切换子树显隐并保留按钮焦点 | 点击折叠按钮**绝不触发页面跳转**；两控件均需满足 ≥ 28×28px 点击目标与清晰焦点环 |
| **叶子文档节点**（无 `children` 的 `NavigationPage`） | 标准 `<a href="..." class="nav-link">` | 点击打开文档正文 | 无折叠按钮 |

- **默认态与活动项保护**：初始默认全展开；用户手动折叠/展开状态在客户端记住（按 `siteSlug/mountPrefix` + 节点 ID 存储于 `sessionStorage` 仅用于当前浏览器会话 UI 记忆）；通过任何路由进入某个子文档页面时，前端初始化逻辑必须自动将其所有祖先 Folder 与父文档置为展开态，防止当前激活文档（`aria-current="page"`）被折叠隐藏。

### 4.2 顶栏动态主导航与独立 FAQ 页面

- **读者外壳（chrome）语言**：Publication 只冻结内容语言；顶栏、文档树、TOC、搜索页、FAQ/API 页框架、问答抽屉与共享渲染器内部徽标必须按“页面正在阅读的 Locale”输出，而不是固定中文。实现集中在 `apps/site-renderer/src/lib/readerI18n.ts`（`en` / `zh-CN` 两份同形字典，中文变体统一 `zh-CN`，其余回落 `en`），`<html data-ui-locale>` 把同一 Locale 传给浏览器脚本；模板预设文案（副标题/Hero/模板标签）走 `src/lib/templateCopy.ts` 并跟随站点默认 Locale；共享渲染器的块级文案（Callout 标题、代码复制、引用徽标、块缺失提示）由 `packages/kdoc-renderer/src/labels.ts` 提供，读者页注入当前外壳语言，编辑器/管理台保持中文默认。
- 主导航顺序：`概览` · `产品文档`（有可见文档时）· `API 参考`（`manifest.apis.length > 0` 时）· `FAQ`（`manifest.faqs.length > 0` 时）。
- 当某类内容未发布（数量为 0）时，顶栏、移动抽屉与页脚均隐藏对应入口，不再渲染置灰不可点占位文字。
- `/{locale}/faq` 独立 FAQ 页面继承当前模板主题色板，提供分类计数胶囊筛选、页内关键词实时过滤（保持输入框焦点）、可展开问答卡片（含分类徽章、修订号、关联文档直达链接）与筛选空态重置。

### 4.3 四项基础阅读交互

1. **`Cmd/Ctrl+K` 全局快速搜索弹层**：
   - 顶栏搜索触发器携带 `⌘K` / `Ctrl+K` 键帽提示；支持全局快捷键唤起（在文本输入焦点内不抢占）。
   - 受管 / SSR 运行时直接请求同源 `/{mountPrefix}/_gateway/search`（受限站点沿用同源 Cookie 鉴权，返回 401 时提示登录，绝不兜底或泄露未授权数据）；静态导出 / 离线 fixture 模式下基于本地 manifest 检索文档、标题锚点、FAQ 与 API 端点。
   - 支持 ↑ / ↓ 高亮移动、Enter 直达页面或锚点、Esc 关闭并恢复焦点。
2. **TOC Scrollspy 与标题锚点复制**：
   - 正文右侧目录使用 `IntersectionObserver` 随滚动实时更新激活标题指示条；H2–H4 标题旁提供 `#` 锚点复制按钮，复制当前完整 URL + `#blockId` 并触发 `role="status"` 状态提示。
3. **双模式代码语法高亮**：
   - 由 `@docfabric/kdoc-renderer` 在构建/渲染期产出语义 Token `<span>`（支持 `ts/js/go/json/yaml/bash/sql/http` 等常见语言，未知语言安全转义为纯文本），零重型前端 JS 依赖；同时支持代码块头部语言徽章、行号可选与一键复制。
4. **正文图片 Lightbox 放大预览**：
   - 点击正文中非装饰性已发布图片打开 `<dialog>` / 高对比遮罩层放大预览（展示图片与当前上下文 `AltText`），支持 `Escape` 与背景点击关闭并自动将焦点还给原图片触发器。

---

### 4.4 页脚（按需开启，只呈现作者配置）

页脚**默认不渲染**。它只显示站点负责人在「主题与模板 → 页脚」勾选并填写的两样东西：版权声明与自己的链接组。
不从 Publication 派生任何内容——文章目录、FAQ/API 入口、站内搜索都不进入页脚，也不生成
「内容来自当前激活发布的不可变快照」这类技术文案。

| 配置状态 | 渲染结果 | 高度（1440 / 390） |
| --- | --- | --- |
| `appearance.footer = null`（默认） | **不渲染 `<footer>`** | 0 / 0 |
| 只有 `copyright` | 一行版权 | ~47 / 46px |
| `copyright` + 1 组链接 | 版权与链接同一行 | ~48 / 46px |
| `copyright` + 2 组带标题链接 | 版权居左、作者两列居右，**同一行**（`flex` + `space-between`） | ~115 / 144px |

判定在 `apps/site-renderer/src/lib/footer.ts` 的 `resolveFooterLayout()`：纯函数、只接受已通过校验的 `appearance.footer`，因此读者端、管理端预览与测试共用同一规则。

- 只有**两组都带标题**的链接组才渲染为分栏；一组（或某组没填标题）时全部链接拍平成一行，链接不因缺标题被丢弃。
- 同一目标只出现一次；最多 2 组（契约上限），单行最多 6 条（超出部分不渲染，`linkCount` 仍报告配置总数）。
- 版权为空且没有链接 → 视为未配置（`visible: false`）；版权为空但有链接 → 只显示链接，不伪造版权文字。
- `compact` 形态：版权与链接**左对齐并排**（`justify-content: flex-start`，基线对齐），不做两端撑开。
- `columns` 形态：版权**居左**、作者链接组**居右**，同一行内（`display: flex; justify-content: space-between`）；
  两组列标题即作者填写内容。版权过长时自身换行（`max-width: 22rem`），不挤压右侧。
- 页脚横向容器与 `.header-inner` 一致（1440px、左右 24px），不另立第三套网格。
- ≤768px：`columns` 改为纵向堆叠（版权在上、两列网格在下），窄屏没有并排空间；
  1440 / 1024 / 900 / 768 / 390 / 320 五档实测零横向溢出。

DOM 契约：`<footer class="site-footer footer-{compact|columns}" data-test="site-footer" data-footer-mode={mode}>`，
版权为 `.footer-copyright`，链接容器为 `<nav class="footer-cols">`（columns，含 `aria-label`）或 `<nav class="footer-links">`（compact），
链接分别为 `.footer-col-link` / `.footer-inline-link`。

管理端「主题与模板」提供 `显示站点页脚` 复选框（取消勾选即写回 `footer: null`，读者端立刻不再渲染页脚）；
勾选后可编辑版权声明（≤160 字符）、最多 2 组链接（每组标题 ≤40 字符、≤6 条，地址限站内 `/` 路径或 `https://`）。

---

## 5. 管理端「主题与模板」收口规范

1. 站点详情页原「主题」页签更名为 **「主题与模板」**（路径与 `SITE_TABS` 保持 `id: "theme"` 兼容深链）。
2. 页签布局自上而下/左右分栏组织：
   - **模板选择区**：5 套模板可视化布局卡片，清晰展示每套模板适用场景与浅/深色板预览；当存在已有自定义配色（`overriddenCount > 0`）并切换模板时，明确让用户选择「保留当前自定义配色」或「重置为新模板默认色板」。
   - **受控外观配置区**：明暗模式（浅/深/跟随系统）、首页模式（门户首页/直达首篇）、阅读宽度（标准/宽幅）、品牌副标题、Logo/深色 Logo/Favicon（调用项目素材库图片选择器）、公告条开关与文案、Hero 文案覆写（`developer-portal` 额外展示 CLI 命令框）、顶栏外链（≤5）、页脚版权与链接（≤2 列）。
   - **8 色 Token 覆写与对比度报告**：沿用现有颜色选择器与 WCAG 提示表，新增「深色模式自动适配提示」。
   - **动态实时预览窗**：随所选模板动态切换对应骨架与配色（支持桌面/移动与浅/深色预览切换），消费真实站点草稿标题与导航预览数据。
3. **「设置」页清理**：移除裸文本 `themePreset` 输入框，改为只读展示当前已选模板标签及「前往「主题与模板」调整 →」快捷跳转按钮。
4. **权限与状态不变量**：仅项目管理员或站点负责人可保存主题与外观草稿；普通成员只读查看；项目或站点归档时全部输入禁用；并发冲突（412 `If-Match`）保留本地所有编辑输入并提供确认重载。

## 6. 状态与无障碍验收准则

- 桌面 `1440×900` 与移动端 `390×844` 下 5 套模板 × 浅/深模式 ×（首页 / 文档页 / FAQ 页 / API 参考页）均无横向滚动溢出；
- `@axe-core/playwright` 对上述全部组合（含 `Cmd+K` 弹层、Lightbox、移动抽屉、可折叠树、管理端「主题与模板」页签）零 `critical` / `serious` 违规；
- 键盘仅通过 `Tab`、`Shift+Tab`、`Enter`、`Space`、`ArrowUp`/`ArrowDown`、`Escape` 即可完整操作文档树折叠、搜索弹层、Tabs 与灯箱并可预测地恢复焦点。

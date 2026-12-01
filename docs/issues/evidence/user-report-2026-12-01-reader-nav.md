# 用户直报 2026-12-01（站点文档目录树改 GitBook 风格高亮）

## 范围

用户直报：站点读者端左侧文档目录树的选中项带 `inset 2px` 品牌色左边条，观感不适；参照附件 GitBook 风格调整目录树，重点收敛高亮。

1. `apps/site-renderer/src/styles/reader.css` — 目录树选中态：
   - 删除 `box-shadow: inset 2px 0 var(--reader-brand)` 与附加投影；
   - 选中行改为 GitBook 式整行圆角胶囊：`background: var(--reader-selected)`、`color: var(--reader-brand-strong)`、`font-weight: 600`（浅色 5.99:1、深色 6.95:1，均过 AA）；
   - hover 从白色 `--reader-page` 改为 `--reader-elevated`，避免浅/深模式悬停跳色。
2. `apps/site-renderer/src/styles/reader.css` — 分组标题：
   - `nav-group-toggle` 改为 GitBook 式静态分组标签：11px / 700 / `letter-spacing: 0.06em` / `text-transform: uppercase` / 弱化墨色（浅色 8.48:1）。
   - 保留可折叠行为与 32px 点击目标（ADR-058 §D6.1、site-templates-spec §4.1 不变）。
3. 同类选中态收敛（同一视觉语言，避免整站残留左边条）：
   - `apps/site-renderer/src/styles/interactions.css` — 快速搜索 `[aria-selected="true"]` 去掉左边条，仅保留选中底色；hover 独立为 `--reader-elevated`。
   - `apps/site-renderer/src/styles/reader.css` — FAQ 分类筛选 `.active` 去掉左边条，选中底色改为 `--reader-selected`。

## 非目标

- 未改 `lib/navTree.ts` 的 DOM/ARIA 结构、折叠状态、路由与测试断言。
- 未加图标：Publication Manifest 的导航节点没有 icon/emoji 字段，新增图标需契约变更，不在本次范围。
- 未改 TOC 右侧滚动指示条（它是大纲导轨上的位置指示，不是行选中态）。
- 未改任何契约、服务端、fixture 或模板 token。

## 验证

| 项目 | 结果 |
| --- | --- |
| `pnpm --dir apps/site-renderer lint` | exit 0（prettier + tsc） |
| `pnpm --dir apps/site-renderer test` | 204 pass / 0 fail |
| 浏览器（fixture 4325 / 4326） | 1440 浅色 + 深色：选中项为品牌浅底胶囊、无左边条；分组标题大写弱化；390 抽屉同构；快速搜索选中项无左边条；FAQ 分类激活项为品牌浅底胶囊 |
| 对比度（浏览器计算值） | 浅色选中 5.99:1、深色选中 6.95:1、浅色分组标签 5.19:1、深色分组标签 6.92:1 |
| `node apps/site-renderer/src/tests/p3-t041-browser.scenario.ts` | 43 PASS / 5 FAIL；5 项均为既有基线失败，与本次 CSS 无关：D02/D10/D12 硬编码中文外壳文案而 fixture 输出英文；K02 为既有 `.reader-figure-trigger` 的 `label-content-name-mismatch`；S02 为既有静态构建 lightbox 触发器计数。目录树与模板矩阵的 axe 扫描全部 0 serious/critical（D17、M03、M07、M08、T 共 20 项） |

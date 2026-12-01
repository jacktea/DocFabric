# 用户直报 2026-12-01（站点「本页大纲」按 ui.html 风格调整）

## 范围

用户直报：站点读者端右侧「本页大纲」（TOC）按附件 ui.html 的 GitBook 风格优化。

1. `apps/site-renderer/src/components/TOC.astro`
   - 标题增加 13px 线性大纲图标（`aria-hidden`），保留原有 i18n 文案；移动抽屉标题仍由抽屉栏承担（原 `.toc-drawer .toc-title { display:none }` 不变）。
2. `apps/site-renderer/src/styles/reader.css`
   - `.toc-list`：1px 垂直引导线 + 4px 行距，去掉旧的左内边距；12px 字号。
   - `.toc-item`：2px 透明左边框 + `-1px` 负边距压住引导线；激活项只把边框换成品牌色 —— 与 ui.html 的 `border-l-2 -ml-px` 一致。
   - 删除原 `.toc-aside .toc-item.is-active::before` 的 3px 圆角浮条。
   - 链接：`padding: 6px 0 6px 12px`，默认弱化墨色；hover 仅加深文字（不再变品牌色）；激活项 `--reader-brand-strong` + 500 字重，无背景/胶囊。
   - 移动抽屉保持既有选中胶囊（无引导线）：`.toc-drawer .toc-item` 边框透明、链接 6px 圆角、选中 `--reader-selected` 背景。
   - 与已批准的原型 `docs/design/site-templates-prototype/styles.css` 的 `.toc-list/.toc-link`（2px 品牌边框、hover 文字加深、激活品牌墨色）一致。

## 非目标

- 未改 TOC 的标题收集、顺序、层级、Scrollspy 高亮或锚点跳转逻辑。
- 未改 TOC 文案（`t.toc.title` 仍为 “On this page / 本页内容”）。
- 未改右侧栏背景、宽度或移动抽屉的打开方式。

## 验证

| 项目 | 结果 |
| --- | --- |
| `pnpm --dir apps/site-renderer lint` | exit 0（prettier + tsc） |
| `pnpm --dir apps/site-renderer test` | 207 pass / 0 fail |
| 浏览器 1440 浅/深色（注入与 TOC.astro 同构的目录） | 激活项 2px 品牌左边框、品牌墨色、500 字重、无背景；非激活项透明边框 + 弱化墨色；引导线连续；H3/H4 缩进正常；标题图标显示 |
| 浏览器 390（注入抽屉同构目录） | 抽屉选中行保留品牌浅底胶囊，无引导线/左边框；标题由抽屉栏承担 |
| `node apps/site-renderer/src/tests/p3-t041-browser.scenario.ts` | 43 PASS / 5 FAIL（与 2026-12-01 既有基线一致：D02/D10/D12 中文文案预期、K02 既有 figure axe、S02 静态构建计数）；D09 Scrollspy 与目录指示条通过；guide 页与模板矩阵 axe 0 lower-impact，搜索页保留 1 项既有 lower-impact |

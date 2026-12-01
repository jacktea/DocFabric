# 用户直报 2026-12-01（站点文档目录树：长标题省略、拖拽调宽、面板折叠）

## 范围

用户直报站点读者端左侧文档目录树的三项体验优化，均在 `apps/site-renderer`：

1. **长标题单行省略 + 悬停全文**
   - `lib/navTree.ts`：页面链接/不可用节点/分组标题统一输出 `.nav-label`、`.nav-toggle-label` 与 `title`（不可用节点外层保留原因，内层标签带完整标题）。
   - `styles/reader.css`：两类标签 `white-space: nowrap; overflow: hidden; text-overflow: ellipsis`，行内 `min-width: 0`；移动抽屉共用同一套标签规则。
2. **桌面侧栏拖拽调宽**
   - `layouts/ReaderLayout.astro` 在桌面目录树与正文之间渲染 `role="separator"` 手柄（12px 热区，紧贴侧栏右缘，不遮挡侧栏滚动条）。
   - `lib/readerInteractions.ts` 新增 `mountNavLayout`：Pointer 拖拽、方向键 ±16px、Home/End、双击恢复模板默认宽度；宽度钳制在 200–460px。
   - 宽度按站点 `mountPrefix` 存 `localStorage`（`docfabric:reader:nav-width:<scope>`）；`<head>` 内联脚本在首帧前写入 `--reader-nav-w`，避免刷新闪回默认宽度。
3. **桌面侧栏折叠/展开（浮动按钮）**
   - `layouts/ReaderLayout.astro` 在目录树右侧的 `nav-resizer-shell`（`role="region"`，含拖拽手柄）内渲染浮动开关（`data-nav-panel-toggle`，`aria-controls="reader-nav"`，`aria-expanded` 同步），图标随状态切换；仅在存在桌面目录树时渲染。
   - 按钮为 `position: absolute`，外壳为 `position: sticky; top: 0`，滚动正文时按钮固定浮在侧栏右缘/正文左上角（截图箭头位置），不随正文滚走；折叠后外壳保留，按钮落到内容区左缘作为展开入口。
   - 折叠状态存 `localStorage`（`docfabric:reader:nav-panel:<scope>`），`<head>` 内联脚本首帧前设置 `data-nav-collapsed`；折叠后侧栏与拖拽线退出布局，正文占满宽度。
   - 开关在桌面目录树存在的宽度（`>= 769px`）即可用；移动端继续使用既有目录抽屉，`data-nav-collapsed` 不影响抽屉自身。顶栏不再承载该按钮，避免中等宽度顶栏拥挤。
- `lib/readerI18n.ts` 增加 4 条外壳文案（en / zh-CN）：`header.collapseNav`、`header.expandNav`、`layout.resizeNav`、`layout.resizeNavHint`。

## 非目标

- 未改 Publication 契约、Manifest、导航节点数据或折叠节点（树内 Folder）交互。
- 未改移动端目录抽屉的打开/关闭方式与布局。
- 未改右侧 TOC 的滚动指示条。

## 验证

| 项目 | 结果 |
| --- | --- |
| `pnpm --dir apps/site-renderer lint` | exit 0（prettier + tsc） |
| 定向测试 `p3-t041-nav-tree` + `p3-t041-reader-runtime` | 28 pass / 0 fail |
| `pnpm --dir apps/site-renderer test` | 207 pass / 0 fail（基线 204 + 新增 3 项） |
| 浏览器 1440 浅/深色 | 拖拽 260→360px 生效，刷新后保持 360px；方向键 360→328px；双击恢复 260px；浮动按钮位于侧栏右缘（x=侧栏宽+2，y≈72），正文滚动 150px 后按钮 y 不变；折叠后侧栏 `display:none`、正文占满、按钮落在左缘、`aria-expanded=false`/文案切换；刷新后折叠状态保持；再次点击展开 |
| 浏览器 900px | 浮动按钮可见（顶栏无按钮）；折叠/展开正常，折叠后正文占满；拖拽手柄可见 |
| 浏览器 390px | 目录抽屉正常打开，标签省略生效；浮动按钮与拖拽手柄隐藏 |
| 长标题注入验证 | `.nav-label` / `.nav-toggle-label` 均为 `text-overflow: ellipsis`、`scrollWidth > clientWidth`，行 `title` 保存完整标题 |
| axe（1440，文档页） | 0 violations；初次扫描发现 `.nav-resizer` 落在 landmark 外（`region`），已用带 `aria-label` 的 `role="region"` 外壳包裹，复扫通过 |
| `node apps/site-renderer/src/tests/p3-t041-browser.scenario.ts` | 43 PASS / 5 FAIL；5 项均为既有基线失败（D02/D10/D12 场景硬编码中文文案而页面输出英文、K02 既有 figure 的 `label-content-name-mismatch`、S02 既有静态构建 lightbox 计数）；文档页与 5 套模板在 1440/390、浅/深色下 axe 均 0 lower-impact，搜索页保留 1 项既有 lower-impact |

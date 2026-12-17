# KDoc Renderer

KDoc V1 的**唯一内容呈现层**。四端（编辑器只读预览、修订历史全文、站点草稿预览、发布站点读者端）共享这一套块结构、类名、降级文案与样式表；宿主只提供数据解析与主题变量。

## 导出

- `renderKdocHtml(nodes, options)`：KDoc 块数组 → 规范 HTML 字符串。调用方负责 `.kdoc-body` 容器。
- `htmlToKdoc(html, options)` / `kdocToHtml(doc, options)` / `kdocToHtmlAsync(doc, options)`（子路径 `./html`）：零 React、零 Tiptap 编辑运行时的 HTML ↔ KDoc 双向封闭 Schema 编解码器（含安全清洗、稳定 `blockId`、`P2-E28` 嵌套归一化与结构化 `KdocHtmlImportWarning` 降级告警）。
- `KdocResourceAdapter` 与内置策略工厂（子路径 `./resource`）：`createHostUploadResourceAdapter`（含 `createResourceAdapterFromPreviewHost` 桥接）、`createExternalUrlResourceAdapter`、`createInlineBase64ResourceAdapter` 与双轨图片引用适配（Core 默认 `asset-only`，独立嵌入模式支持 `external-allowed`）。
- `renderLatexToHtml(latex, options)`：使用 KaTeX（`trust: false`、`strict: false`、`output: "htmlAndMathml"`）安全渲染块级与行内 LaTeX 公式。
- `KdocRenderContext`：素材、附件、片段、文档引用、冻结摘录与嵌入的解析边界。片段经 `resolveSnippet` 返回新的 context 递归展开（默认深度上限 32）。附件卡片统一呈现「附件」标题栏 + 文件名 + `(mediaType, 人类可读大小)`（V3 发布快照可携带可选 `name`/`byteSize`；无该元数据或历史快照时安全退化为标题栏 + `mediaType`）。
- `resolveExcerpt(blockId)`：Publication V2 的 `documentRef` 冻结摘录。可用时渲染「段落引用」标记 + 浮层（标题、修订/Locale、冻结内容；目标在本 Publication 时附「打开原文」）；不可用时渲染中性「段落摘录不可用。」占位，不携带目标身份、标题或计数。返回 `null` 时回退到 `resolveDocument` 的 V1「相关文档」卡片。
- `attachExcerptPopovers(container)`：非 React 表面的共享浮层交互（hover/聚焦/点击或点按打开；Escape 与外部点击关闭并把焦点还给标记）。Admin 站点预览复用共享标记标记与内容渲染，但保留 React 事件处理。
- `blockHref` 可返回 `undefined`：来源正文没有该块时，`#blockId` 链接降级为作者文字，不产生悬空锚点。
- `collectBlockRefs(nodes)`：收集宿主需要预解析的引用块。
- `contract.ts`：颜色/透明度/边框/列宽/单元格底色的合同判定与 CSS 生成；admin 的 `color.ts`/`border.ts`/`tableDisplay.ts` 从这里 re-export，避免双份逻辑。
- `styles.css`：规范样式表，作用域 `.kdoc-body`；`--kdoc-*` 变量桥接 `--reader-*`（读者主题）与 `--preview-*`（站点预览主题），编辑器使用默认值。

## 浏览器端 Mermaid 渐进增强

核心图型（flowchart、sequence、state、class、ER、XY chart）由 `beautiful-mermaid` 在服务端与浏览器同步渲染；扩展图型（pie、gantt、mindmap、gitGraph、timeline 等）由浏览器端 `attachKdocMermaid` / `renderMermaidInBrowser` 动态加载官方 `mermaid` 完成。`mermaid` 因此声明为本包的 **devDependency**：动态 import 写在本包编译产物里，打包器从本包目录向上解析它，构建消费方 bundle 时需要本包 `node_modules` 里的 `mermaid`；生产安装（`pnpm deploy --prod`）不包含它，因为服务端 bundle 会把浏览器分支摇掉，浏览器端的那份已打包进消费方的客户端资源。

## 安全边界

- 所有文本与属性值转义；不输出原始 HTML。
- 冻结摘录正文以 `emitIds:false` + `emitBlockIds:false` 渲染，块 ID 不进入宿主页面 ID 空间；摘录内的 `link`/`documentLink` 在构建期与渲染期都被降级为文字。
- 链接只允许 `http(s)://`、`mailto:`、`#anchor`；非法值渲染为纯文本。
- mention 只渲染 `@` 中性标记，不暴露 `userId`。
- 图片/附件 URL 由宿主解析（发布快照 digest、预览 data URL、编辑器 Blob URL），渲染器不拼存储端点。

## 结构契约

块级类名：`kdoc-p`、`kdoc-heading`/`kdoc-h1..6`、`kdoc-blockquote`、`kdoc-code`、`kdoc-list`/`kdoc-list-item`、`kdoc-tasklist`/`kdoc-task`、`kdoc-steps`/`kdoc-step`、`kdoc-image`、`kdoc-attachment`、`kdoc-table-scroll`/`kdoc-table`/`kdoc-th`/`kdoc-td`、`kdoc-callout`、`kdoc-tabs`/`kdoc-tab`、`kdoc-details`、`kdoc-snippet`、`kdoc-ref-card`、`kdoc-missing`。

编辑器（Tiptap）保留编校能力，但 `renderHTML`/NodeView 输出同一组类名；只读预览与读者端像素一致，编辑态只额外显示作者 chrome（块手柄、气泡、选区、缩放）。

排版、块间距与未来扩展规范见 [KDoc 内容排版、块间距统一与编辑器扩展规范](../../docs/design/kdoc-editor/content-typography-and-block-spacing-standard.md)（Draft）。

## 命令

```bash
pnpm --dir packages/kdoc-renderer lint
pnpm --dir packages/kdoc-renderer test
pnpm --dir packages/kdoc-renderer build
```

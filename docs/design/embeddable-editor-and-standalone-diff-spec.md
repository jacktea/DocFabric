# 传统富文本模式、可嵌入编辑器与独立文档对比组件 — 功能规格

- 状态：**Implemented（2026-12-07 交付并收口 `P2-E29`：`P2-T132`～`P2-T137` 全部 `Done` / `self_review_passed`；开发分支 `codex/embeddable-editor-and-diff`）**
- 关联文档：[ADR-066](../adr/ADR-066-classic-editor-embeddable-components-and-standalone-diff.md) · [实施计划](../plans/embeddable-editor-and-diff-plan.md) · [Phase 2 目录](../issues/phase-2/README.md#p2-e29) · [KDoc Editor 规范](kdoc-editor/spec.md) · [文档差异对比重构规格](document-diff-redesign-spec.md)
- 契约影响：**零 OpenAPI 变更（保持 `0.95.0` / 266 操作）、零数据库迁移变更（保持 `0002` / 140 表）、零 KDoc V1 Core Schema 破坏性修改**。

---

## 1. 目标与适用场景

本规格面向三类场景交付统一、低耦合、跨框架可集成的内容编辑与对比组件体系：

1. **传统富文本编辑场景（Classic Mode）**：在 DocFabric 内部（Document / FAQ / Snippet）及外部业务表单/知识库中，为习惯 Word / 语雀 / 传统富文本工具栏的用户提供顶部固定工具栏体验，与现代块式模式共享同一 KDoc 内核与嵌套规则。
2. **外部系统可嵌入编辑器（Embeddable Editor）**：支持 React（18/19）、框架无关原生 JS（`mountKdocEditor`）与 Web Component（`<kdoc-editor>`）直接嵌入任意前端应用，提供自包含样式与 Shadow DOM 隔离、JSON + HTML 双向读写与降级回填告警、以及统一外部资源协议（自定义上传 / 外部 URL / Base64）。
3. **外部系统独立可集成文档对比（Standalone `@docfabric/kdoc-diff`）**：将语义级多视图文档对比能力独立拆包，零 Tiptap 编辑运行时、零 `@docfabric/ui`/Tailwind 强依赖，支持外部宿主直接传入两版 KDoc JSON、Tiptap JSON 或 HTML 字符串，开箱即用融合/并排/Markdown 源码三视图、章节大纲、变更步进与全屏对比。

---

## 2. 包边界与公共 API 架构

### 2.1 包拓扑与依赖红线

```text
@docfabric/kdoc-tiptap ──┐
                         ├──▶ @docfabric/kdoc-diff（纯 TS 对比核心 + HTML 归一化 + 自包含 React/Vanilla/WC）
@docfabric/kdoc-renderer ┤         ▲
                         │         │（薄重导出兼容 + 共享 HTML 编解码/资源接口）
                         └──▶ @docfabric/kdoc-editor（编辑内核 + Block/Classic 双外壳 + React/Vanilla/WC）
                                   ▲
                                   │
                            apps/admin-web（消费 @docfabric/kdoc-editor 与 @docfabric/kdoc-diff）
```

| 包 | 必须禁止的依赖 | 样式策略 | 导出形态 |
| :--- | :--- | :--- | :--- |
| **`@docfabric/kdoc-diff`** | `@tiptap/react`、`@tiptap/pm`、`@docfabric/ui`、Tailwind 运行时、`apps/admin-web`、`window.location` | 独立 `styles.css` + `--kdoc-diff-*` CSS 变量（回退至 `--console-*` 或默认色板）；WC 模式使用 Shadow DOM | `.`（React）、`./core`（零 React 纯 TS）、`./vanilla`（`mountKdocDiff`）、`./web-component`（`<kdoc-diff>`）、`./styles.css` |
| **`@docfabric/kdoc-editor`** | 外部嵌入入口不得强依赖宿主 Tailwind 或 `@docfabric/ui` 全局样式；不得引用 `apps/admin-web` 或 `window.location` | 自包含 `styles.css` + `theme.css` + `--kdoc-editor-*` 令牌；WC 模式使用 Shadow DOM | `.`（React `KdocEditor`）、`./core`（零 DOM 核心）、`./react`（内部小部件与向后兼容重导出）、`./vanilla`（`mountKdocEditor`）、`./web-component`（`<kdoc-editor>`）、`./styles.css`、`./theme.css` |

---

## 3. HTML ↔ KDoc 双向编解码与降级回填规格

### 3.1 HTML → KDoc 解析器（`htmlToKdoc`）

1. **安全净化层（Fail-Closed）**：
   - 彻底移除 `<script>`、`<style>`、`<iframe>`、`<object>`、`<embed>`、`<form>`、`<input>`、`<button>`、`<textarea>`、`<select>`、`<svg>`、`<video>`、`<audio>`、`<canvas>`、`<meta>`、`<link>`、`<base>`、`<noscript>`、`<template>`；
   - 清除全部 `on*` 事件属性、`srcdoc`、`javascript:` / `vbscript:` 协议；
   - 链接仅接受安全 `http:`、`https:`、`mailto:` 与合法块锚点 `#<id>`。
2. **结构化映射表**：
   - 标题 `<h1>`–`<h6>` → `heading`（`level: 1..6`）
   - 段落 `<p>` / 纯文本容器 `<div>` → `paragraph`（支持安全 `text-align`、`indent`）
   - 列表 `<ul>`/`<ol>`/`<li>` 与任务列表 `<input type="checkbox">` → `bulletList` / `orderedList` / `taskList`
   - 表格 `<table>`/`<thead>`/`<tbody>`/`<tr>`/`<th>`/`<td>` → `table`（保留 `colspan`/`rowspan`、`colwidth`、安全单元格背景色与对齐）
   - 引用 `<blockquote>` → `blockquote`；折叠 `<details>` + `<summary>` → `details`
   - 代码块 `<pre><code>`（含 `language-*`）→ `codeBlock`；分割线 `<hr>` → `divider`
   - 图片 `<img>` → 按 `imageSourceMode` 与 `resourceAdapter` 映射：
     - `external-allowed`：安全 `https://` 或白名单 `data:image/*` 写入外部图片引用（保留 `altText`、`width`/`height`、`align`）；
     - `asset-only`：携带已知 `data-asset-id` 时还原 `assetId`，其余外部图片触发 `importExternalImage` 队列或记录 `image_dropped_asset_only` 告警。
   - 行内格式：`<strong>`/`<b>` → `bold`，`<em>`/`<i>` → `italic`，`<u>` → `underline`，`<s>`/`<del>` → `strike`，`<code>` → `code`，`<mark>` → `highlight`，`<a>` → `link`，安全 `color` / `font-size` → `textStyle`。
3. **不变量归一化**：
   - 自动为每个块分配文档内唯一稳定 `blockId`；
   - 调用与 `P2-E28` 同源的嵌套规则归一化（展平非法 `table`-in-`table`、`tabs`-in-`tabs` 与结构深度 > 3 的容器）；
   - 空输入返回带单个空 `paragraph` 的合法文档。
4. **结构化降级告警（`KdocHtmlImportWarning`）**：
   ```ts
   export type KdocHtmlImportWarningCode =
     | "unsafe_element_stripped"
     | "unsupported_element_unwrapped"
     | "unsupported_style_dropped"
     | "unsafe_href_stripped"
     | "nested_table_flattened"
     | "nested_tabs_flattened"
     | "max_nesting_depth_flattened"
     | "image_dropped_asset_only"
     | "image_src_rejected";

   export interface KdocHtmlImportWarning {
     code: KdocHtmlImportWarningCode;
     tag?: string;
     detail?: string;
     count: number;
   }
   ```

### 3.2 KDoc → HTML 序列化器（`kdocToHtml`）

- 复用 `@docfabric/kdoc-renderer` 的 `renderKdocHtml`，支持同步与异步两套入口：
  - `kdocToHtml(doc, options?)`：直接解析外部 `src` 或同步 `resourceAdapter` 映射，零 Promise 开销；
  - `kdocToHtmlAsync(doc, { resourceAdapter, ...options })`：并发预解析所有 `assetId` / 外部资源后调用 `renderKdocHtml` 输出可直接展示的语义 HTML。
- 保证往返幂等性：由 `kdocToHtml` 导出的标准 HTML 再经 `htmlToKdoc` 回填，核心块结构、表格网格、列表层级、行内 Marks 与安全图片引用保持等价且 `warnings` 为空。

---

## 4. 统一外部资源接口（`KdocResourceAdapter`）规格

### 4.1 统一接口定义

```ts
export interface KdocImageRef {
  assetId?: string;
  assetVersion?: number;
  src?: string;
  altText?: string;
}

export interface KdocResolvedImage {
  status: "ready" | "unavailable" | "denied" | "failed";
  src?: string;
  altText?: string;
  name?: string;
  mediaType?: string;
  width?: number;
  height?: number;
  release?: () => void;
}

export interface KdocUploadedImage {
  assetId?: string;
  assetVersion?: number;
  src?: string;
  altText?: string;
  mediaType?: string;
  width?: number;
  height?: number;
}

export interface KdocResourceAdapter {
  /** 图片来源策略：DocFabric Core 强制 "asset-only"；外部集成可选 "external-allowed"。 */
  imageSourceMode?: "asset-only" | "external-allowed";
  resolveImage(ref: KdocImageRef, signal?: AbortSignal): KdocResolvedImage | Promise<KdocResolvedImage>;
  uploadImage?(file: File, signal?: AbortSignal): Promise<KdocUploadedImage>;
  importExternalImage?(input: { url: string; altText?: string }, signal?: AbortSignal): Promise<KdocUploadedImage | null>;
  resolveAttachment?(ref: { assetId: string; assetVersion?: number }, signal?: AbortSignal): Promise<{
    name: string;
    mediaType?: string;
    byteSize?: number;
    href?: string;
  } | null>;
  resolveDocumentTitle?(documentId: string, locale: string): Promise<{ title: string } | null>;
  resolveSnippet?(snippetId: string, locale: string, revision: number): Promise<{ name?: string; body: { content: unknown[] } } | null>;
  resolveDrawing?(drawingId: string, version: number, signal?: AbortSignal): Promise<{ src: string; title?: string } | null>;
}
```

### 4.2 三类内置开箱策略工厂

| 工厂函数 | 目标宿主 | 上传 / 粘贴图片行为 | 图片持久化字段 | 安全约束 |
| :--- | :--- | :--- | :--- | :--- |
| **`createHostUploadResourceAdapter`** | DocFabric `admin-web` / 有独立文件服务的外部系统 | 调用宿主 `upload` / `importExternal` 入库，返回 `assetId`（或托管 URL） | `assetId`（或可选 `src`） | 沿用 `MAX_UPLOAD_BYTES`（8 MiB）与 MIME 白名单 |
| **`createExternalUrlResourceAdapter`** | 仅存外链 URL 的外部系统 | 支持「插入图片 URL」与粘贴外链直连；本地文件可选交由 `uploadImage` 或明确提示不支持本地直传 | `src`（安全 `https://` 或可选同源相对路径） | 严格禁止 `javascript:`、`file:`、非图片协议与 SVG 外链脚本风险配置 |
| **`createInlineBase64ResourceAdapter`** | 轻量无后端表单 / 本地演示 | 本地选图、拖入或粘贴图片直接 `FileReader` 编码为 `data:image/*;base64,...` | `src`（`data:image/*;base64,...`） | 默认上限 `2 MiB`（可配），仅允许光栅图片 `png/jpeg/gif/webp/avif`（默认拒绝 `image/svg+xml` 防 XSS） |

> **DocFabric 兼容桥接**：提供 `createResourceAdapterFromPreviewHost(previewHost, options)`，使既有 `admin-web` 零破坏平滑适配新接口；外部嵌入场景无需传入 `imageDisplay`/`attachmentDisplay`/`previewHost`，缺省即可直接挂载编辑。

---

## 5. 传统富文本模式（Classic Mode）交互规格

### 5.1 布局与视觉结构

- **外框容器**：`.kdoc-editor-shell[data-variant="classic"]` 自带圆角边框、独立顶部吸顶工具栏（`.kdoc-classic-toolbar`）与正文画布（`.kdoc-classic-canvas`），**不要求宿主提供 `.editor-page` 与 48px/64px 左侧块轨留白**。
- **双模式差异对照**：

| 维度 | 块式模式（`variant="block"`） | 传统富文本模式（`variant="classic"`） |
| :--- | :--- | :--- |
| 顶部固定工具栏 | 无 | 有（`role="toolbar"`，分组分隔，窄屏自动折行或收入「更多」菜单） |
| 左侧块轨（`+` / 6 点拖拽） | 开启（含容器内双轨） | 默认关闭（可按 `chrome` 覆写） |
| `/` 斜杠命令 | 默认开启 | 默认关闭（可通过 `chrome.slashMenu: true` 开启） |
| 选区气泡 | 默认开启 | 默认开启（与块式共享同一浮动选区气泡；可通过 `chrome.selectionBubble: false` 关闭并回退到顶栏） |
| 容器内操作 | 内外双轨 `+` 与菜单 | 保留浮动组件快捷工具栏（`details`/`tabs`/`callout` 等），同时顶部工具栏按 `nestingPolicy` 实时启用/禁用合法插块与删块命令；`chrome.blockToolbar: false` 时回退到顶栏上下文槽 |
| 表格操作 | `TableInsertGuide` + `TablePopToolbar` | 顶栏表格下拉（网格插表）+ `TableInsertGuide` 行列导轨 + 列/行选择浮层 `TablePopToolbar`（合并拆分、边框/底色、表头行/列切换、均分列宽、删行列/删表）；表格操作由表格自身承担，**不再重复渲染顶栏上下文表格条**；`chrome.tableGuide: false` 时回退为仅顶栏表格条（无浮动导轨） |

> 表格插入网格选择器按触发器与视口剩余空间翻转/夹取（下方不足时翻到上方，左右夹取到视口内），并随页面滚动重新定位。

> 2026-12-08 默认值调整：`variant="classic"` 仅默认关闭块左侧 `+`、块操作手柄与拖拽排序（`blockRail` / `blockMenu` / `drag`）以及 `/` 斜杠菜单（`slashMenu`）；`selectionBubble`、`blockToolbar`、`tableGuide` 默认开启。宿主可用 `chrome` 单独关闭任一浮动交互，关闭后回退到顶栏对应能力。

> 零 Tailwind 自持样式架构：`packages/kdoc-editor/src/core/styles.css` 由 `scripts/generate-kdoc-editor-styles.mjs` 从 `packages/kdoc-editor/src/core/styles/01-primitives.css` ～ `06-classic-shell.css` 确定性合并并对齐 Prettier 生成（同步生成 `src/web-component/shadowCss.ts`；`package.json` 暴露 `generate:styles` 与 `check:styles` 并接入 `lint`）。`01-primitives.css` 位于首位且禁止 `@layer` 与 `:where(.kdoc-ui-*)` 降权，全部内部 TSX 使用纯语义类名（禁止 Tailwind utility、`tw-animate-css`、`console-palette`；`apps/admin-web/src/index.css` 不再 `@source` 扫描编辑器源码）。所有 React 浮层/下拉/弹窗/取色器经 `<KdocEditorPortal>` 统一标注 `data-kdoc-editor-portal=""` 与 `data-kdoc-editor-theme`（行内数学浮层经 `resolvePortalContainer` 同步标记），Light DOM 默认不传 `theme` 时继承宿主外观，显式 `theme="light"` 使用纯字面量浅色令牌覆盖暗黑宿主。独立无 `.editor-page` 的 `variant="block"` 通过 `.kdoc-editor-shell[data-has-rail="true"]`（`!disabled && chromeOptions.blockRail`）自持左侧轨留白与顶部外置手柄空间（只读/预览态为 `data-has-rail="false"` 零留白）。

> Shadow DOM 数学渲染：`<kdoc-editor>` / `<kdoc-diff>` 的 shadow 样式内嵌 KaTeX 布局规则（`katex.min.css` 去掉 `@font-face`），组件连接时再向宿主 `document.head` 注入一次内嵌 woff2 data URL 的 `@font-face`（Shadow DOM 规范忽略 shadow tree 内的 `@font-face`）。生成物为 `packages/kdoc-renderer/src/katexAssets.ts`，用 `node scripts/generate-katex-assets.mjs write|check` 与安装的 katex 版本同步；若只注入字体而缺少布局规则，`.katex-mathml` 无障碍副本不会被视觉隐藏，公式会出现两份（HTML 版 + 纯文本 MathML）。

### 5.2 工具栏分组与能力预设

1. **`classic-standard`（默认经典预设）**：
   - 历史：撤销、重做
   - 块级样式下拉：正文、标题 1～4（可配至 6）
   - 行内格式：粗体、斜体、下划线、删除线、行内代码、文字颜色、背景高亮、字号、清除格式
   - 段落排版：左/中/右/两端对齐、减少/增加缩进
   - 列表与基础块：无序列表、有序列表、任务列表、引用、分割线
   - 媒体与链接：插入/编辑链接、插入图片（按 `resourceAdapter` 自动呈现「上传图片 / 图片 URL / 素材库」）、插入表格（网格选择器）
2. **`classic-full`（全量 KDoc 经典预设）**：
   - 包含 `classic-standard` 全部项 + 「插入组件」分组下拉：提示框（`callout`）、折叠块（`details`）、标签页（`tabs`）、步骤（`steps`）、代码块（`codeBlock`）、数学公式（`mathBlock`）、Mermaid 图表（`mermaidBlock`）、附件（`attachment`，受宿主能力控制）及宿主开放的扩展块。
3. **嵌套约束联动**：
   - 所有插入与转换按钮实时绑定 `canInsertBlockKindAt(state, anchorPos, kind)`：光标在表格单元格内时「表格」按钮禁用（带 `aria-disabled` + tooltip 说明），在 `tabs` 内时「标签页」禁用，结构深度达到 3 时所有 6 类结构容器按钮禁用；
   - 无障碍与键盘可达性：工具栏支持 `ArrowLeft`/`ArrowRight` 漫游焦点、所有图标按钮具备 `aria-label` 与 `aria-pressed` 激活态、弹层按 `Escape` 关闭并恢复焦点。

---

## 6. 独立文档对比组件（`@docfabric/kdoc-diff`）规格

### 6.1 统一输入与选项契约

```ts
export type KdocDiffSideInput =
  | { label: string; format: "kdoc"; content: KDocDocument }
  | { label: string; format: "tiptap"; content: TiptapDocument | readonly JSONContent[] }
  | { label: string; format: "html"; content: string }
  | { label: string; blocks: readonly JSONContent[] }; // 向后兼容现有调用

export interface KdocDiffProps {
  left: KdocDiffSideInput;
  right: KdocDiffSideInput;
  defaultViewMode?: "unified" | "split" | "source";
  viewMode?: string;
  onViewModeChange?: (mode: string) => void;
  enableSimilarityMatch?: boolean;
  collapseUnchanged?: boolean;
  fullscreenMode?: "internal" | "controlled";
  isFullscreen?: boolean;
  onFullscreenChange?: (fullscreen: boolean) => void;
  headerExtraViews?: readonly KdocDiffHeaderExtraView[];
  /** 统一外部资源适配器（外部系统首选；缺省支持直接渲染外部图片 URL/Base64）。 */
  resourceAdapter?: KdocResourceAdapter | null;
  /** 可选直接映射表或兼容旧版 previewHost。 */
  resolveAssets?: (refs: KdocDiffAssetRefs) => Promise<KdocDiffResolvedAssets>;
  previewHost?: KdocPreviewHost | KdocPreviewHostRef | null;
  highlightedBlockId?: string | null;
  locale?: string; // "zh" | "en"
  emptyCopy?: string;
  onImportWarnings?: (side: "left" | "right", warnings: readonly KdocHtmlImportWarning[]) => void;
  className?: string;
}
```

### 6.2 完整能力清单（内外一致、无阉割）

- **三视图无缝切换**：`融合对比（unified）`、`并排对比（split）`、`源码对比（source，规范 Markdown Diff）` + 可选宿主 `headerExtraViews`；
- **导航与专注**：章节大纲目录、变更统计徽章（新增/删除/修改/移动）、吸顶变更步进器（`↑/↓`、`k/j` 快捷键，输入态自动跳过）、未变更长上下文折叠与按需展开、内置全屏浮层与宿主受控全屏；
- **全块语义对齐**：表格二维单元格对齐与重构兜底、列表/嵌套容器（`details`/`tabs`/`callout`/`steps`）下钻对比、代码块语法高亮、KaTeX 公式、Mermaid 图表、图片（支持 `assetId` 与外部 `src` 双轨缩略图与尺寸变更徽章）与画板对比；
- **零 `@docfabric/ui` 依赖**：内部按钮、分段切换器、徽章与图标全部使用包内自包含语义组件与 SVG 数据，明暗双主题与 `1440×900` / `390×844` 下 0 横向溢出、WCAG AA 对比度达标、`@axe-core/playwright` 0 critical/serious。

---

## 7. 跨框架集成形态（React / 原生 JS / Web Component）

### 7.1 框架无关原生挂载（`./vanilla`）

- **`mountKdocEditor(target: HTMLElement, options: MountKdocEditorOptions)`**：
  - 接收 `variant`、`preset`、`value` / `html`、`resourceAdapter`、`locale`、`theme`（`"light" | "dark" | "auto"`）、`readOnly`、`onChange`、`onImportWarnings` 等；
  - 返回句柄：`getValue(): { kdoc, html }`、`getHtmlAsync()`、`setValue(input)`、`setHtml(html)`、`setVariant(v)`、`setReadOnly(b)`、`focus()`、`undo()`、`redo()`、`destroy()`。
- **`mountKdocDiff(target: HTMLElement, options: MountKdocDiffOptions)`**：
  - 接收 `left`、`right`、`viewMode`、`locale`、`theme`、`resourceAdapter`、`collapseUnchanged`、`onViewModeChange` 等；
  - 返回句柄：`update(nextOptions)`、`setViewMode(mode)`、`setFullscreen(open)`、`getStats()`、`destroy()`。

### 7.2 Web Component（`./web-component`）

- **`<kdoc-editor>`**：
  - 支持属性：`variant`、`preset`、`locale`、`theme`、`readonly`、`placeholder`、`image-source-mode`；
  - 支持 JS Property：`value`（KDoc/Tiptap）、`html`、`resourceAdapter`、`chrome`；
  - 派发标准 `CustomEvent`：`kdoc-change`（`detail: { kdoc, html }`）、`kdoc-import-warnings`、`kdoc-ready`；
  - 样式通过 Shadow DOM（`attachShadow({ mode: "open" })`）内置注入，外部宿主全局重置 CSS（如 `* { margin: 0 }`、Bootstrap、Element Plus、Ant Design）不破坏编辑器排版，支持通过 CSS Custom Properties（`--kdoc-editor-*`）穿透定制主题色。
- **`<kdoc-diff>`**：
  - 支持属性：`view-mode`、`locale`、`theme`、`collapse-unchanged`、`fullscreen-mode`；
  - 支持 JS Property：`left`、`right`、`resourceAdapter`；
  - 派发 `kdoc-diff-mode-change`、`kdoc-diff-fullscreen-change`、`kdoc-diff-import-warnings`；
  - 同样采用 Shadow DOM 隔离，内部全屏、折叠交互与大纲滚动均在 Shadow Root 内闭合且焦点管理正常。

---

## 8. DocFabric `admin-web` 内部回接要求

1. **6 大对比入口全面切换 `@docfabric/kdoc-diff`**：
   - `ContentReviewWorkbench.tsx`、`ContentConflictDialog.tsx`、`DocumentAiModal.tsx`、`VariantTranslationModal.tsx`、`ImportOverwriteModal.tsx` 直接消费 `@docfabric/kdoc-diff`；保持既有标题/受众差异、审校「只读全文」扩展标签与 `zenMode` 受控全屏零回归。
2. **编辑器「块式 / 传统富文本」布局切换**：
   - 在 `DocumentEditor`、`FaqEditorView` 与 `SnippetEditorView` 顶栏/设置区提供轻量模式切换控件（默认保持 `"block"` 不改变老用户习惯，切换为 `"classic"` 时使用 `classic-full` + 对应宿主 `restriction`，并按 `localStorage` 记住用户偏好）；
   - 切换模式不丢失未保存草稿、不触发多余脏状态变更、不干扰划词批注高亮与 AI 写作浮层。
3. **UI 边界守卫对齐**：
   - 更新 `apps/admin-web/scripts/check-ui-boundaries.mjs`，确保 `apps/admin-web` 自身继续严格使用 `@docfabric/ui`，同时合法认可 `packages/kdoc-diff` 与 `packages/kdoc-editor` 的自包含跨框架 UI 原语边界。

---

## 9. 非目标（Out of Scope）

1. **零后端与契约变更**：不新增/修改任何 OpenAPI 操作（保持 `0.95.0`）、不新增数据库迁移（保持 `0002`）、不放宽 DocFabric Core 写时校验对 `image.attrs.assetId` 的强约束。
2. **不实现公共 npm 远程自动发版流水线**：本批次完成 monorepo 包结构、自包含构建产物、类型声明与跨框架外部宿主实测闭环；是否发布至公网 npm/私有 registry 由后续发布任务授权决定。
3. **不开发 Vue / Angular / Svelte 官方二次封装包**：通过标准 `./vanilla` 与 `./web-component` 覆盖非 React 生态，后续按需再补框架薄壳。
4. **不涉及 Yjs 实时协同（`P9-E01`）**，不展开全量表格表尾自由拖拽手势重构。

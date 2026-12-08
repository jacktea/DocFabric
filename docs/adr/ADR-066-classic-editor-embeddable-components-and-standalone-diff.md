# ADR-066 — 传统富文本模式、跨框架可嵌入编辑器与独立可集成文档对比组件

- Status: **Accepted**（2026-12-07 经 `/grill-me` 7 项架构与产品边界对齐确认，并在新分支 `codex/embeddable-editor-and-diff` 启动 `P2-E29` 立项规划）
- Date: 2026-12-07
- Scope: 独立文档对比包 `@docfabric/kdoc-diff`（纯逻辑 Diff/HTML 渲染、React、`mountKdocDiff`、`<kdoc-diff>` Web Component）、`@docfabric/kdoc-editor` 传统富文本交互模式（`variant="classic"` / `ClassicToolbar` / `classic-standard` & `classic-full` 能力预设）与跨框架可嵌入打包（React、`mountKdocEditor`、`<kdoc-editor>` Web Component + Shadow DOM 样式隔离）、JSON + HTML 双向封闭 Schema 编解码与降级回填告警、统一 `KdocResourceAdapter` 外部资源协议（宿主上传 / 外部 URL / Base64 三策略），以及 `apps/admin-web` 全站对比入口迁移与块式/传统编辑布局切换（**零 OpenAPI 变更、零数据库迁移变更、零 KDoc V1 Core 契约破坏**）
- Upstream: [ADR-001](ADR-001-kdoc-stable-contract.md)、[ADR-017](ADR-017-assets-versions-alttext.md)、[ADR-065](ADR-065-nested-container-blocks-authoring-and-export.md)、[KDoc Editor 规范](../design/kdoc-editor/spec.md)、[文档差异对比重构规格](../design/document-diff-redesign-spec.md)

---

## Context

`P2-E28`（[ADR-065](ADR-065-nested-container-blocks-authoring-and-export.md)）完成后，`@docfabric/kdoc-editor` 已在 `src/core/` 沉淀出零 DOM 的嵌套规则内核（`nestingPolicy.ts`）、任意深度插删块命令与浮层可见性隔离机制；同时 `P2-E23` 沉淀了全组件语义级多视图对比引擎（`diff.ts`、`diffRender.ts`、`kdocToMarkdown.ts`、`KdocDiffView.tsx`）。

然而，面向「传统富文本用户」与「外部业务系统独立集成（包括独立嵌入编辑器、以及独立嵌入文档对比能力）」两类高优先场景，当前架构存在五处结构性耦合：

1. **交互外壳单一且耦合过重**：`packages/kdoc-editor/src/react/KdocEditor.tsx` 超过 5,100 行，仅提供现代“左侧块轨 + 斜杠菜单 + 选区气泡”一种形态，缺乏面向传统办公/表单作者的顶部固定格式化工具栏模式（Classic Mode）。
2. **文档对比能力被锁在编辑器重包内**：`KdocDiffView.tsx` 与 `diff.ts`/`diffRender.ts` 当前寄生在 `@docfabric/kdoc-editor/react` 下；外部系统若只需要“双版本富文本对比”能力（如审批流、工单修订、外部 CMS 版本核对），被迫引入整套 Tiptap/ProseMirror 编辑运行时与 DocFabric 内部服务接口（`KdocPreviewHost`）。
3. **样式与 UI 原语强耦合内部控制台**：`KdocEditor.tsx` 与 `KdocDiffView.tsx` 直接依赖 `@docfabric/ui`（Radix UI + Tailwind CSS 实用类），并要求外部宿主挂载 `.editor-page` 与 `--console-*` 变量；非 React 宿主（Vue / Angular / 原生 JS）或未配置 Tailwind 的 React 宿主无法直接嵌入。
4. **缺少面向外部系统的 HTML ↔ KDoc 双向编解码契约**：外部系统普遍同时需要“KDoc 结构化 JSON”与“可直接展示/回填的 HTML”，且经常存在历史富文本 HTML 需导入编辑或参与双版本对比；当前仅有粘贴片段级 `clipboardPaste.ts`，缺少整篇文档级 HTML 导入、结构化降级告警与统一双向输出 API。
5. **图片资源硬绑定 DocFabric 内部 `assetId` 体系**：`KdocEditorProps` 强制要求传入 `imageDisplay`、`attachmentDisplay`、`previewHost`，且 KDoc Core Schema 要求 `image.attrs.assetId` 必填。没有 DocFabric Asset 后端的外部系统无法开箱使用外部图片 URL（`https://`）、Base64（`data:image/*`）或自定义文件上传服务。

---

## Decision

### D1. 包边界拆分与跨框架三位一体分发

1. **新增独立包 `@docfabric/kdoc-diff`（`packages/kdoc-diff`）**：
   - 职责：独立承载 KDoc 结构化 Diff 算法（迁移自 `packages/kdoc-editor/src/core/diff.ts`、`diffRender.ts`、`kdocToMarkdown.ts`）、HTML 输入归一化适配、自包含 Diff UI（融合 / 并排 / Markdown 源码三视图、章节大纲、变更步进、上下文折叠、内置/受控全屏）与跨框架入口。
   - 依赖红线：**零 `@tiptap/react` / `@tiptap/pm` 编辑运行时依赖、零 `@docfabric/ui` / Tailwind 强依赖**；仅依赖 `@docfabric/kdoc-renderer`、`@docfabric/kdoc-tiptap`（及共享纯 TS 编解码/资源类型），`react`/`react-dom` 作为可选 `peerDependencies`（纯核心 `./core` 入口零 React 依赖，可在 Node/SSR/任意前端框架运行）。
   - 子路径导出：
     - `@docfabric/kdoc-diff`：React `KdocDiffView` + 核心类型；
     - `@docfabric/kdoc-diff/core`：纯逻辑 `buildKdocDocumentDiff`、`buildKdocSourceDiff`、`renderBlockDiffHtml`、`renderSourceDiffHtml`、`renderSplitSideBlockHtml`、`normalizeDiffInput`；
     - `@docfabric/kdoc-diff/vanilla`：框架无关命令式挂载 `mountKdocDiff(target, options)`（返回 `{ update, setViewMode, setFullscreen, destroy }`）；
     - `@docfabric/kdoc-diff/web-component`：注册 `<kdoc-diff>` 自定义元素（Shadow DOM 样式隔离 + property/attribute/CustomEvent 桥接）；
     - `@docfabric/kdoc-diff/styles.css`：自包含样式与 `--kdoc-diff-*` 设计令牌。
   - 向后兼容：`@docfabric/kdoc-editor/react` 与 `@docfabric/kdoc-editor/core` 短期保留指向 `@docfabric/kdoc-diff` 的薄重导出，确保过渡期既有测试与调用零破坏。
2. **`@docfabric/kdoc-editor` 升级为可嵌入双模式编辑器包**：
   - 在保持包根 `KdocEditor` 向后兼容的基础上，新增框架无关挂载与自定义元素子路径：
     - `@docfabric/kdoc-editor/vanilla`：`mountKdocEditor(target, options)`（返回 `{ getValue, setValue, setHtml, setVariant, focus, undo, redo, destroy }`）；
     - `@docfabric/kdoc-editor/web-component`：注册 `<kdoc-editor>` 自定义元素（Shadow DOM + `adoptedStyleSheets` / scoped `<style>` 彻底隔离外部 CSS 污染）；
     - `@docfabric/kdoc-editor/styles.css` 与 `@docfabric/kdoc-editor/theme.css`：自包含全部工具栏、弹层、节点视图与按钮/输入原语样式，**外部使用不再要求宿主配置 Tailwind CSS 或安装 `@docfabric/ui`**。
   - React 兼容范围声明支持 React 18 / 19（`peerDependencies: ">=18.2.0 <20"`，通过原生挂载/独立组件包边界避免版本耦合）。

### D2. 传统富文本模式（Classic Mode）与双外壳拆分

1. **外壳拆分（禁止继续膨胀 `KdocEditor.tsx`）**：
   - 将编辑器外壳明确拆分为：
     - 共享编辑器核心 Hook 与扩展层（`useKdocEditor`、`extensions.ts`、`nestingPolicy.ts`、任意深度插删改命令、可见性守卫、资源适配器）；
     - `BlockEditorShell`：保持既有现代块式体验（左侧内外双轨 `+` / 手柄、拖拽排序、斜杠菜单、选区气泡）；
     - `ClassicEditorShell` + `ClassicToolbar`：顶部固定（sticky/docked）传统富文本工具栏，全部操作复用 `src/core/` 命令层与 `nestingPolicy` 实时禁用/隐藏非法嵌套按钮。
2. **布局变体与能力预设**：
   - `KdocEditorProps` 新增 `variant?: "block" | "classic"`（默认 `"block"`，保持既有调用零破坏）与 `preset?: "classic-standard" | "classic-full"`：
     - `variant="classic"` 默认关闭 `blockRail` / `blockMenu` / `drag`（块左侧 `+`、块操作手柄与拖拽排序）与 `slashMenu`；`selectionBubble`、`blockToolbar`、`tableGuide` 默认开启（2026-12-08 增补，见文末 Addendum），无需宿主预留 48px/64px 左侧块轨边距；
     - **`classic-standard`（通用富文本预设）**：覆盖段落、H1–H4、加粗/斜体/下划线/删除线/行内代码、字号/文字颜色/高亮、对齐与缩进、无序/有序/任务列表、引用、分割线、链接、表格（含行列增删/合并拆分/表头/均匀列宽等刚需快捷操作）、图片、撤销/重做与清除格式；屏蔽 DocFabric 内部专属块（`snippetRef`/`documentRef`/`apiRef`/`drawingBlock`）；
     - **`classic-full`（全量 KDoc 预设）**：在标准工具栏基础上增加「插入组件」分组下拉，开放 `callout`、`details`、`tabs`、`steps`、`codeBlock`、`mathBlock`、`mermaidBlock`、`attachment` 等全部 KDoc 高级块（受 `nestingPolicy` 与宿主 `restriction` 实时约束）。
   - 支持宿主在编辑期无损切换 `variant`（不重建底层 KDoc 文档语义，保留当前内容与滚动焦点）。

### D3. JSON + HTML 双向编解码器与确定性降级回填

1. **坚守 KDoc V1 为唯一内核权威格式**：严禁将任意原始 HTML 持久化为编辑器内部状态（延续 [ADR-001](ADR-001-kdoc-stable-contract.md) 与 `AGENTS.md` 红线）。
2. **共享纯逻辑 HTML ↔ KDoc 编解码模块（供 `@docfabric/kdoc-editor` 与 `@docfabric/kdoc-diff` 共同消费）**：
   - **`htmlToKdoc(html, options)`**：
     - 在隔离 DOM / 解析器中先执行安全清洗（剥离 `<script>`/`<style>`/`<iframe>`/`<form>`/`<object>`/`<embed>`、`on*` 事件属性与非法协议 `javascript:`/`vbscript:`）；
     - 依据封闭 KDoc Schema 映射块级与行内语义（`h1`–`h6`、`p`、`ul`/`ol`/taskList、`table` 含 `colspan`/`rowspan`/对齐/背景色、`blockquote`、`pre>code`、`details>summary`、`hr`、`img`、`a`、`strong`/`em`/`u`/`s`/`code`/`mark`/`span[style]`），自动补齐稳定 `blockId` 并执行 `P2-E28` 嵌套规则归一化（自动展平嵌套 `table`/`tabs` 及超深容器，确保产出 100% 合法）；
     - 对所有被剥离或降级的元素/属性生成结构化 **`KdocHtmlImportWarning[]`**（含 `code`、`tag`、`reason`、`count`），供外部宿主决定提示或审计，做到透明降级回填、不静默破坏。
   - **`kdocToHtml(doc, options)`**：
     - 基于 `@docfabric/kdoc-renderer` 的 `renderKdocHtml` 结合 `KdocResourceAdapter` 生成干净、语义化、无脚本污染的标准 HTML；支持同步模式（同步资源解析器或直连外部 URL/Base64）与异步模式（需异步解析宿主 Asset URL 时）。
3. **编辑器与对比组件输入/输出契约**：
   - 可嵌入编辑器支持 `defaultValue` / `value` 传入 `KDocDocument`、`TiptapDocument` 或 `html` 字符串（`inputFormat?: "kdoc" | "tiptap" | "html"`），并在 `onImportWarnings` 回调降级告警；
   - 提供 `onChange` 与句柄方法 `getValue(): { kdoc, html }` / `getHtmlAsync()` / `setHtml(html)`，满足外部系统“同时存 JSON 与 HTML”或“仅用 HTML 表单字段回填”两类集成模式。

### D4. 统一 `KdocResourceAdapter` 外部资源接口与双轨图片引用

1. **统一资源适配器抽象（替代对 `imageDisplay`/`attachmentDisplay`/`previewHost` 的强制依赖）**：
   - 定义框架无关接口 `KdocResourceAdapter`，作为外部可嵌入编辑器与 `@docfabric/kdoc-diff` 的唯一资源扩展点：
     - `resolveImage(ref: KdocImageRef): KdocResolvedImage | Promise<KdocResolvedImage>`
     - `uploadImage?(file: File, context?: KdocUploadContext): Promise<KdocUploadedImage>`
     - `importExternalImage?(input: { url: string; altText?: string }): Promise<KdocUploadedImage | null>`
     - `resolveAttachment?(ref: KdocAttachmentRef): KdocResolvedAttachment | Promise<KdocResolvedAttachment>`
     - 可选扩展解析器：`resolveDocumentTitle`、`resolveSnippet`、`resolveDrawing`、`resolveApiRef`（仅 DocFabric 或有对应域模型的宿主按需注入）。
   - 内置三类开箱即用策略工厂：
     1. **`createHostUploadResourceAdapter`**（宿主持久化策略：对接 DocFabric `KdocAssetService`/`uploadImage` 或外部 OSS/S3 上传端点）；
     2. **`createExternalUrlResourceAdapter`**（纯外部 URL 直连策略：校验 `https://` / 允许的同源相对路径后直接以 `src` 呈现与导出，零后端依赖）；
     3. **`createInlineBase64ResourceAdapter`**（Base64 内联兜底策略：限制白名单图片 MIME `png/jpeg/gif/webp/avif` 与可配置体积上限默认 `2 MiB`，本地转 `data:image/*;base64,...`，拒绝 SVG 脚本注入）。
2. **双轨图片引用与 DocFabric Core 零破坏不变量**：
   - **DocFabric 内部 Core 契约不动**：`packages/kdoc-schema/schema.json`、`scripts/kdoc-validator.mjs` 与 `backend/internal/kdoc/kdoc.go` **保持 `image.attrs.assetId` 必填与 `additionalProperties: false`**；任何进入 DocFabric Core 持久化/发布的文档依然 100% 走 Project Asset 生命周期，绝不存入未入库外链或 Base64。
   - **外部嵌入扩展模式（`imageSourceMode?: "asset-only" | "external-allowed"`）**：
     - DocFabric 内部默认 `"asset-only"`，与既有行为 100% 一致；
     - 外部独立集成启用 `"external-allowed"` 时，`@docfabric/kdoc-editor` 与 `@docfabric/kdoc-diff` 允许 `image` 节点携带受控安全 `src`（`https://` 或白名单 `data:image/*`）作为 `EmbedKdocDocument` 的合法外部图片引用（无 `assetId` 时亦可独立渲染、编辑缩放、Diff 对比与双向 HTML 导出）；若外部文档后续需要导入 DocFabric Core，由导入链路通过 `importExternalImage` / `uploadImage` 转存为标准 `assetId` 后落库。

### D5. 独立文档对比全能力分发与 `admin-web` 内部回接

1. **`@docfabric/kdoc-diff` 全能力外部可用**：
   - 支持双边输入 `KdocDiffSideInput`：`{ label: string; format?: "kdoc" | "tiptap" | "html"; content: KDocDocument | TiptapDocument | readonly JSONContent[] | string }`（向后兼容 `{ label, blocks }`）；
   - 保留完整三视图（融合 / 并排 / Markdown 源码）、章节大纲、变更步进（`↑/↓` / `k/j`）、上下文折叠、相似度二次配对、内置全屏与受控全屏、多语言（`zh`/`en`）与外部 `resourceAdapter` / `resolveAssets`；零 `KdocPreviewHost` 强制要求。
2. **DocFabric `admin-web` 回接**：
   - 将 `apps/admin-web` 全部 6 处 `KdocDiffView` 引用（`ContentReviewWorkbench`、`ContentConflictDialog`、`DocumentAiModal`、`VariantTranslationModal`、`ImportOverwriteModal` 及关联测试）统一迁移至 `@docfabric/kdoc-diff`；
   - 在 `DocumentEditor`、`FaqEditorView` 与 `SnippetEditorView` 顶栏/视图控制区增加轻量的「块式 / 传统工具栏」切换入口（本地持久化用户编辑习惯，不改动后端接口与文档数据格式）；
   - 同步更新 `apps/admin-web/scripts/check-ui-boundaries.mjs`，明确 `packages/kdoc-diff` 与 `packages/kdoc-editor` 自包含嵌入式 UI 原语的合法边界，保持 `apps/admin-web` 自身严格遵循 `@docfabric/ui` 规范。

---

## Consequences

- **正面收益**：
  - 外部系统（React / Vue / 原生 JS / Web Component）可以“按需零侵入”独立集成 **传统/块式双模式富文本编辑器**，也可以“零编辑运行时负担”独立集成 **文档语义级多视图对比组件**；
  - 解决传统富文本用户对块式编辑器上手门槛高的痛点，同时与现代块模式共享 100% 相同的 KDoc 内核、嵌套容器约束与多格式导出能力；
  - 严格守住 DocFabric Core 的零 OpenAPI 变更、零迁移变更与 `assetId` 安全不变量。
- **代价与权衡**：
  - 解除 `@docfabric/kdoc-editor` 与 `@docfabric/kdoc-diff` 对 `@docfabric/ui` / Tailwind 的硬依赖，需要在包内维护一套精简、语义化、无障碍达标的内部基础控件样式（按钮、工具栏下拉、弹层、徽章），并在 DocFabric 内通过 `--console-*` → `--kdoc-editor-*` / `--kdoc-diff-*` 令牌映射保持视觉一致；
  - HTML → KDoc 属于封闭 Schema 降级解析，不能像任意 DOM 富文本那样 100% 保留冷门 CSS 布局，但通过结构化 `KdocHtmlImportWarning` 让降级透明可控，换取跨平台（Web/PDF/DOCX/EPUB/Diff）长期一致性。

---

## Alternatives Considered

1. **在 `@docfabric/kdoc-editor` 内仅增加 `/diff` 子路径，不拆独立包 `@docfabric/kdoc-diff`**：被否决。同包安装仍会把 `@tiptap/core`、`@tiptap/pm`、`@tiptap/react` 写入外部宿主依赖树，无法实现真正轻量的独立文档对比集成。
2. **修改 `packages/kdoc-schema/schema.json` 放开 `image.attrs.assetId` 必填**：被否决。会牵连 `ValidateIntegrity`、Publication 资产冻结、Go 端 `schema.gen.go` 与 127+ 共享契约用例，且会削弱 DocFabric Core 内部的素材资产边界；采用“Core 保持 `asset-only` 强约束 + 嵌入适配层双轨 `external-allowed`”更安全、零契约扰动。
3. **在 HTML 模式直接存储任意 raw HTML DOM**：被否决。违背 [ADR-001](ADR-001-kdoc-stable-contract.md) 与 `AGENTS.md`（禁止任意 HTML 成为领域格式），且会直接破坏结构化语义 Diff 与安全防 XSS 不变量。
4. **用 iframe 沙箱作为唯一跨框架方案**：被否决。iframe 在自动高度、弹窗/下拉视口溢出、键盘焦点与表单集成上体验较差；采用 React + `mount` + Web Component（Shadow DOM）能兼顾原生交互体验与样式隔离。

---

## Follow-ups

- 功能规格：[embeddable-editor-and-standalone-diff-spec.md](../design/embeddable-editor-and-standalone-diff-spec.md)
- 实施计划：[embeddable-editor-and-diff-plan.md](../plans/embeddable-editor-and-diff-plan.md)
- 实施批次：`P2-E29`（[P2-T132](../issues/phase-2/P2-T132.md)～[P2-T137](../issues/phase-2/P2-T137.md)）
- 后续延展方向：独立 npm 公共/私有仓库自动发版流水线、Vue/Svelte 薄包装示例与 Phase 9 `P9-E01`（Yjs 实时协同）。

---

## Addendum 2026-12-08 — 传统模式恢复浮动交互（仅保留块轨/手柄/拖拽关闭）

**背景**：初版 `variant="classic"` 为突出「纯顶部工具栏」形态，默认同时关闭了选区气泡、表格行列导轨/列选择浮层与组件块浮动工具栏。真实使用中，划词格式、表格行列操作与 `callout`/`details`/`tabs` 等组件快捷操作仍依赖浮动反馈；仅靠顶栏会显著增加操作路径，且与现代块式模式的行为不一致。

**决策**：`variant="classic"` 继续保留顶部固定 `ClassicToolbar`，并默认恢复以下浮动交互：

- `selectionBubble`：划词浮动气泡（文本/链接/表格/图片/批注）；
- `blockToolbar`：组件块浮动快捷工具栏（`callout`/`details`/`tabs`/`steps`/`formula`/`mermaid`/`attachment`/`snippetRef` 等）；
- `tableGuide`：表格外缘行列导轨、列/行选择浮层 `TablePopToolbar` 与插入/拖拽辅助控件。

仅默认关闭块左侧 `+`、块操作手柄与拖拽排序（`blockRail` / `blockMenu` / `drag`）以及 `/` 斜杠菜单（`slashMenu`）。宿主仍可通过 `chrome` 逐项关闭：`selectionBubble: false` 回退顶栏图片条与块上下文槽，`blockToolbar: false` 回退 `ClassicToolbar` 上下文槽，`tableGuide: false` 回退仅顶栏表格条。

**收益**：传统模式与现代块式共享同一套浮动操作心智，减少格式/表格/组件操作路径；`classic-standard` / `classic-full` 预设、嵌套约束与顶部工具栏能力不变。**代价**：浮动工具栏需与吸顶 `ClassicToolbar` 做碰撞避让（选区气泡上方冲突时翻转到下方），并需在验收中同时覆盖浮动交互与 `chrome` 关闭后的回退路径。

**影响**：`KdocEditorChrome` 新增 `blockToolbar` / `tableGuide`；`ClassicToolbar` 新增 `showImageContextBar`（当浮动图片气泡启用时避免顶栏图片条重复）与 `showTableContextBar`（`tableGuide` 开启时隐藏重复的顶栏表格条，仅 `tableGuide:false` 回退）。验收宿主页与 S1/S5 用例已补充文本气泡、表格导轨/浮层、组件块浮条、图片气泡与顶栏无重复的断言。零 Tailwind 宿主暴露的样式缺口通过 `packages/kdoc-editor/src/core/styles.css` 末尾的**作用域限定 Tailwind utility 兼容层**修复（同时嵌入 Shadow DOM `shadowCss.ts`，语义色映射 `--kdoc-editor-*`），确保 `TablePopToolbar`、`TableGridPicker`、`TableInsertGuide`、图片气泡与 `block-toolbar` 上下文内容在外部宿主中保持与 admin 一致的水平布局；`TableInsertGuide` 监听页面滚动重算坐标，`TableGridPicker` 按视口剩余空间翻转/夹取。

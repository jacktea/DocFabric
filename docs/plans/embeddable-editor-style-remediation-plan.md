# 可嵌入编辑器（`@docfabric/kdoc-editor`）样式体系根因分析与五阶段整改计划

- 日期：2026-12-08
- 分支：`codex/embeddable-editor-and-diff`
- 归属批次：`P2-E29`（[ADR-066](../adr/ADR-066-classic-editor-embeddable-components-and-standalone-diff.md) / [embeddable-editor-and-diff-plan.md](embeddable-editor-and-diff-plan.md) 后续收口修复）
- 关联文档：[ADR-066](../adr/ADR-066-classic-editor-embeddable-components-and-standalone-diff.md) · [功能规格](../design/embeddable-editor-and-standalone-diff-spec.md) · [文档地图](../README.md)
- 文档状态：**已评审修订（Reviewed & Revised）** — 已结合当前代码基线完成跨 Agent 评审与方案修订，待确认后按五阶段一次性推进落地并提交至当前分支 `codex/embeddable-editor-and-diff`。

---

## 1. 背景与当前工作区状态

在 `P2-E29` 迭代中，团队已将 `@docfabric/kdoc-editor` 从 `@docfabric/ui` 与 Radix 剥离，并交付了 `variant="block"`（块式，系统内默认形态）与 `variant="classic"`（传统顶部工具栏，外部可嵌入优先形态），同时提供了 React、Vanilla DOM（`mountKdocEditor`）与 Shadow DOM Web Component（`<kdoc-editor>`）三种接入形态，以及独立的纯语义对比包 `@docfabric/kdoc-diff`。

然而，在「脱离宿主 Tailwind」「恢复 `classic` 模式浮动交互（2026-12-08 Addendum）」「引入 Shadow DOM Web Component」后，编辑器接连出现多起样式回归（提交 `56b13dfd`、`d3a2c838`、`8aca5958`、`981b0afe` 及最新提交 `9ec9f59c` 引入的 3,670 行兼容补丁）。

### 1.1 最新基线提交（`9ec9f59c`）改动盘点

当前基线提交 `9ec9f59c`（`feat: restore classic mode floating interactions and add zero-tailwind host styles`）包含的 15 个文件改动可分为两类，**整改时必须区别对待**：

| 类别 | 文件 | 处理原则 |
| :--- | :--- | :--- |
| **有价值的交互/坐标/规格修复（必须保留）** | `packages/kdoc-editor/src/react/KdocEditor.tsx`、`BlockEditorShell.tsx`、`chrome/ClassicToolbar.tsx`、`chrome/TableInsertGuide.tsx`、`chrome/TablePopToolbar.tsx`、`tests/react/classicEditorShell.test.ts`、`tests/react/kdocEditorNestedContainers.test.ts`、`docs/adr/ADR-066-*.md`、`docs/design/embeddable-editor-and-standalone-diff-spec.md`、`docs/issues/phase-2/P2-T134.md`、`docs/issues/evidence/P2-T137*` | **完整保留**其行为修复（classic 模式默认恢复 `selectionBubble`/`blockToolbar`/`tableGuide`、`TableInsertGuide` 随滚动重定位、`TableGridPicker` 视口翻转夹取等）。 |
| **临时救火式样式兼容补丁（本次整改替换）** | `packages/kdoc-editor/src/core/styles.css`（末尾新增的 5198–8864 行 3,670 行 Tailwind utility 兼容层）、`packages/kdoc-editor/src/web-component/shadowCss.ts`（同步镜像） | **彻底清除**：通过组件样式纯语义化消除产生这 3,670 行补丁的根因。 |

---

## 2. 现有样式架构与外部接入契约梳理

### 2.1 当前四层样式处理方式

1. **内容呈现层（全端唯一权威）**：`packages/kdoc-renderer/src/styles.css`（1,435 行）
   - 顶部 `@import "katex/dist/katex.min.css"`；所有正文排版限定在 `.kdoc-body` 下，定义 `--kdoc-*` 变量（优先回退读取 `--reader-*` 与 `--preview-*`）。
2. **编辑器主题令牌与桥接层**：`packages/kdoc-editor/src/core/theme.css`（430 行）
   - 在 `:where([data-kdoc-editor], .kdoc-editor-portals, .kdoc-floating-cards, ...)` 上定义 `--kdoc-editor-*` 语义色板（优先读取 `--console-*`，缺省时自带亮/暗默认色板）。
   - 通过 `:where(...) .kdoc-body` 将 `--kdoc-editor-*` 桥接到 `--kdoc-*`。
3. **编辑器交互与原语样式层**：`packages/kdoc-editor/src/core/styles.css`（当前 8,864 行）
   - 第 10 行声明 `@layer properties, theme, base, components, utilities;`，第 11–12 行 `@import` 渲染器与主题样式；
   - 1–4166 行：块轨、气泡、节点视图等未分层规则；
   - 4167–4457 行：Classic 外壳与工具栏规则（`.kdoc-editor-shell[data-variant="classic"]`、`.kdoc-classic-toolbar`、`.kdoc-classic-canvas`）；
   - 4475–5196 行：`@layer components` 包裹的自研原语 `.kdoc-ui-*`（来自 `EditorPrimitives.tsx`）；
   - 5198–8864 行：生成的零 Tailwind 宿主兼容层（未分层）。
4. **Shadow DOM 与系统内宿主层**：
   - **Web Component**：`packages/kdoc-editor/src/web-component/shadowCss.ts` 手工/测试校验同步拼接 `KDOC_KATEX_SHADOW_CSS` + 渲染器 + 主题 + 编辑器 CSS，`connectedCallback` 注入 `ShadowRoot` 并通过 `ensureKdocKatexFonts(this.ownerDocument)` 将 `@font-face` 注入宿主 `<head>`。
   - **系统内（`apps/admin-web`）**：`apps/admin-web/src/index.css` 引入 Tailwind v4 与 `@docfabric/ui/styles/tokens.css`（注入 `--console-*`），第 10 行使用 `@source "../../../packages/kdoc-editor/src/**/*.{ts,tsx}"` 扫描编辑器源码；同时通过 `.editor-workspace .editor-canvas .editor-page` 提供纸面样式、三档宽度与 `block` 左侧 `64px` 留白（`classic` 通过 `:has(.kdoc-editor-shell[data-variant="classic"])` 取消左侧 64px 留白）。

### 2.2 两种形态与外部系统接入方式（现状与预期）

`variant="block"` 与 `variant="classic"` 底层共享同一 `<KdocEditor>` 内核（`BlockEditorShell` / `ClassicEditorShell`），**理论上两者都应支持被外部系统零侵入集成**；外部接入分为三种技术形态：

| 接入形态 | 入口与样式引入 | 数据与资源接口 | 现状差异 |
| :--- | :--- | :--- | :--- |
| **React 18.2+ / 19** | `import "@docfabric/kdoc-editor/styles.css";` + `<KdocEditor />` | `valueFormat="kdoc" \| "tiptap" \| "html"`，`onValueChange` 同步产出 `{ kdoc, tiptap, html }`；`imageSourceMode="external-allowed"` + `resourceAdapter`（`createExternalUrlResourceAdapter` / `createInlineBase64ResourceAdapter` / `createHostUploadResourceAdapter`） | `classic` 开箱即用；`block` 若开启左侧块轨需要宿主自配 `.editor-page` 与 `padding-left >= 48px`，否则句柄被裁切。 |
| **Vanilla DOM**（Vue / Svelte / Angular / 原生 JS） | `import "@docfabric/kdoc-editor/styles.css";` + `mountKdocEditor(target, opts)` | 同上，通过实例句柄 `getValue()` / `setValue()` / `setHtml()` / `setVariant()` / `destroy()` 交互 | 同上。 |
| **Web Component（Shadow DOM）** | `import "@docfabric/kdoc-editor/web-component";` + `<kdoc-editor>`（无需引入 CSS） | attribute + property 传参，监听 `kdoc-ready`、`kdoc-change`、`kdoc-import-warnings` 穿透事件 | 样式隔离最强，但 ShadowRoot 内依赖 `shadowCss.ts` 镜像，Portal 必须落入 ShadowRoot 内部节点，KaTeX 字体需注入宿主 `<head>`。 |

---

## 3. 样式问题反复出现的根本原因（结构性设计债）

对比同期拆出且几乎零样式回归的 `@docfabric/kdoc-diff`（`KdocDiffView.tsx` 100% 使用语义类名 `.kdoc-diff-*`，零 Tailwind utility 类），`@docfabric/kdoc-editor` 剥离时只拆掉了组件库导入（`@docfabric/ui` / Radix），**并未完成样式去 Tailwind 化与作用域收敛**，导致了以下 5 项结构性缺陷：

### 缺陷 1：React Chrome 仍残留 213 处 Tailwind utility 类，被迫引入 3,670 行兼容补丁
经静态扫描 `packages/kdoc-editor/src`，编辑器 TSX 中仍存在大量 Tailwind utility 类（`flex`、`gap-*`、`bg-white`、`border-border`、`text-slate-*`、`w-*`、`h-*`、`animate-in` 等）：
- `src/react/chrome/ColorPickerPanels.tsx`：46 行含 Tailwind 类（大量硬编码 `bg-white`、`border-slate-200`、`text-slate-400/500`）
- `src/react/KdocEditor.tsx`：45 行（块上下文槽位、气泡字号菜单、图片/块工具栏分隔符、引用选择器列表）
- `src/react/chrome/AiAuthoringPanel.tsx`：51 行（面板头部、上下文提示条、控制网格、Tab 栏与提示徽章）
- `src/react/chrome/TablePopToolbar.tsx`：28 行（浮条本体、下拉菜单与分隔线）
- `src/react/chrome/TableInsertGuide.tsx`：19 行（行列轨道条、拖拽插行列手柄、`bg-[#bbbfc3]`、`hover:bg-primary/90` 等）
- `src/react/chrome/BorderPanel.tsx`：21 行（面板与预设网格、`border-slate-100` / `bg-slate-50`）
- `src/react/chrome/TableGridPicker.tsx`：6 行（网格插表浮层）
- `src/react/BlockEditorShell.tsx`：2 处实用类（L1542 `text-slate-400 text-xs px-1 py-0.5`、L1583 `absolute z-50`）
- `src/react/chrome/EditorDialog.tsx`：L69–70 仍残留宿主类 `console-palette` 与 `shadow-2xl`

**为什么问题反复被掩盖又爆发？**
1. 系统内 `apps/admin-web/src/index.css:10` 配置了 `@source "../../../packages/kdoc-editor/src/**/*.{ts,tsx}"`，Tailwind v4 自动把编辑器里的实用类编译进管理端 CSS，使开发期完全察觉不到样式缺失。
2. 当在零 Tailwind 外部宿主下验证（特别是恢复 `classic` 浮动工具栏与表格导轨后），这些浮层瞬间失去布局与边框；临时把生成的 3,670 行 Tailwind utility CSS 塞进 `styles.css` 末尾后，又出现了：
   - **缺失动画类**：`TableGridPicker.tsx:41`、`TablePopToolbar.tsx:241/332/460`、`KdocEditor.tsx:3419` 使用的 `tw-animate-css` 类（`animate-in`、`fade-in`、`zoom-in-95`）在 `styles.css` 中完全不存在；
   - **颜色变量重复覆盖补丁**：兼容层第 5206–5262 行生成了固定浅色的 `--color-slate-50: oklch(...)` / `--color-white: #fff`，不得不在第 8842–8864 行再手写一段映射块覆写成 `--kdoc-editor-*`。

### 缺陷 2：CSS `@layer` 顺序冲突与未分层/分层规则混战
1. **注入顺序陷阱（提交 `d3a2c838`）**：`admin-web` 通过组件 JS `import "@docfabric/kdoc-editor/styles.css"` 引入样式，常早于 `apps/admin-web/src/index.css` 注入。此前 `styles.css` 先声明了 `@layer components` 而未在顶部预声明全序，导致后注入的 Tailwind `@layer base`（Preflight：`border-width: 0; background-color: transparent;`）优先级高于 `@layer components`，直接压垮了 `.kdoc-ui-switch`、`.kdoc-ui-btn`、`.kdoc-ui-textarea`。
2. **三层混合与自相矛盾**：目前 `styles.css` 顶部写了 `@layer properties, theme, base, components, utilities;`（L10），但 1–4457 行是**未分层**、4475–5196 行在 **`@layer components`**、5198–8864 行兼容层又是**未分层**（且 L5205 重复写了一次 `@layer properties;`）。在标准 CSS Cascade 中，未分层规则永远压过所有 `@layer`；同时一旦外部宿主自己使用了不同顺序的 `@layer` 或全局 reset，这种层序假设依旧脆弱。
3. **原语复用尺寸冲突（提交 `8aca5958`）**：`ImageLightbox.tsx` 把全屏背景遮罩（`.image-lightbox-backdrop`）套在了 `<Button variant="ghost">` 上，`.kdoc-ui-btn--size-default` 的 `height: 34px` 覆盖了 `inset: 0` 的纵向拉伸，导致遮罩塌缩。

### 缺陷 3：Portal 容器分裂、暗黑主题漏透传与 Shadow DOM 边界漏洞
1. **Light DOM 下 Portal 主题断链**：`EditorPrimitives.tsx` 的 `SelectContent` 与 `DialogContent` 读取 `KdocEditorThemeContext` 并向 Portal 根写入 `data-kdoc-editor-theme`，但 `ColorPickerPanels.tsx:640-653` 渲染的 `.kdoc-floating-cards` **既未读取 `KdocEditorThemeContext`，也未写入 `data-kdoc-editor-theme`**。外部 Light DOM 宿主只配置 `<KdocEditor theme="dark" />` 时，取色/边框面板仍读取浅色默认值。
2. **`theme` 默认值 `"light"`、缺漏的 `auto` 暗黑令牌与显式 `"light"` 覆盖缺失**：`KdocEditor.tsx:536` 将 `theme` 默认写为 `"light"`，并在第 3865 行无条件输出 `data-kdoc-editor-theme={theme}`；而系统内 `admin-web`（`DocumentEditor` / `FaqEditorView` / `SnippetEditorView`）并未向 `<KdocEditor>` 传 `theme` prop，全靠 `theme.css:159-178` 利用 `:where([data-console-appearance="dark"], ...) :where(...)` 与 `:where([data-kdoc-editor], ...)` 同为 0 特异度、靠源码顺序覆写才勉强在暗黑下生效。同时，经核查 `theme.css` 还存在两处缺口：① `theme.css:383-418` 的 `auto`（`@media (prefers-color-scheme: dark)`）暗黑分支漏掉了 20+ 个块级与批注语义令牌（quote / inline-code / step / callout / snippet / mark / annotation 等）；② 缺少显式 `[data-kdoc-editor-theme="light"]` 浅色复位规则，暗黑宿主下即便显式传 `<KdocEditor theme="light" />` 仍会被祖先染黑。
3. **Shadow DOM 下 `EditorDialog` 焦点恢复与 `DialogContent` 重复且错位**：自研 `EditorPrimitives.tsx:701-741` 的 `DialogContent` 已通过 `getActiveElementInRoot(portalContainer ?? document)` 正确捕获并在 unmount 时恢复焦点；但 `EditorDialog.tsx:39-56 & 76-82` 仍保留了早期适配 Radix 的冗余逻辑，在 render 阶段读 `getActiveElementInRoot(document)` 并用 `event.preventDefault()` 拦截了 `DialogContent` 的恢复逻辑，导致在 `<kdoc-editor>` 内打开弹窗时记录的焦点锚点是宿主 `<kdoc-editor>` 元素而非内部触发按钮。
4. **行内公式与链接预览弹层挂载协议不统一**：`mathNodeView.ts:645-648 / 766-770` 优先向 `[data-kdoc-editor]` 内挂载，回退时才找 `resolvePortalContainer(this.dom)`，缺乏统一的 Portal 主题/属性协议；`LinkPreviewPopover.tsx` 目前内联渲染在 `.kdoc-editor-shell` 内（`KdocEditor.tsx:4147-4159`），未走 Portal，外部宿主祖先若存在 `transform`/`filter`/`contain` 会破坏其 `position: fixed` 定位。
5. **易漏白名单**：`theme.css` 与 `styles.css` 需要同步维护长串作用域选择器（`[data-kdoc-editor], .kdoc-editor-portals, .kdoc-floating-cards, .kdoc-ui-select-content, .kdoc-ui-dialog-overlay, .kdoc-ui-dialog-content, .kdoc-link-popover, .kdoc-math-inline-popover`），新增任一浮层都很容易遗漏。

### 缺陷 4：定位坐标系与形态耦合（强假设 `.editor-page`）
- `KdocEditor.tsx:512`、`BlockEditorShell.tsx:156`、`DocumentToc.tsx:31-32` 均通过 `.closest(".editor-page")` 查找浮层坐标系与右侧外边距，而 `styles.css:4172-4178` 不得不用 `.kdoc-editor-shell { position: relative }` 与 `.editor-page .kdoc-editor-shell { position: static }` 来回切换定位包含块。
- 外部系统集成 `variant="block"`（开启左侧块轨 `+`/手柄）时，若不按内部约定的 `.editor-page` 结构包壳并手动给 `padding-left >= 48px`，块轨就会溢出或被外层 `overflow: hidden` 裁掉；即“系统内集成”和“外部集成”尚未在 `block` 形态上达到同等的开箱即用。

### 缺陷 5：单文件 CSS 巨石（8,864 行）与人工同步风险
- `styles.css` 膨胀到近九千行，且 `shadowCss.ts` 需要全量内嵌（还要注意去掉 `@import`、保留 `KDOC_KATEX_SHADOW_CSS` 并同步向宿主 `<head>` 注入 `@font-face`），人工修改任一文件都容易破坏同步或误改优先级，只能在跑单测时事后报错。

---

## 4. 五阶段一次性整改方案

### Phase 1：彻底清除组件 Tailwind 依赖与 3,670 行兼容层（对标 `kdoc-diff`）

1. **改写所有编辑器 TSX 为纯语义类名（零 Tailwind utility）**：
   - 将前述 9 个文件共 213 处 Tailwind 类与 `console-palette` 全部替换为语义类（建议前缀统一在 `.kdoc-editor-*` / `.kdoc-ui-*` / `.kdoc-color-*` / `.kdoc-border-*` / `.kdoc-table-*` / `.kdoc-ai-*`）：
     - `ColorPickerPanels.tsx`：新增 `.kdoc-color-panel`、`.kdoc-color-section-title`、`.kdoc-color-swatch-grid`、`.kdoc-color-swatch`、`.kdoc-color-hsv`、`.kdoc-color-hsv-cursor`、`.kdoc-color-slider-row`、`.kdoc-color-inputs` 等，全部使用 `--kdoc-editor-*` 令牌替换 `slate-*` 与 `#fff`。
     - `BorderPanel.tsx`：新增 `.kdoc-border-panel`、`.kdoc-border-head`、`.kdoc-border-row`、`.kdoc-border-chip`、`.kdoc-border-preview` 等。
     - `TablePopToolbar.tsx` & `TableGridPicker.tsx`：改为 `.kdoc-table-pop`、`.kdoc-table-pop-sep`、`.kdoc-table-pop-menu`、`.kdoc-table-pop-item`、`.kdoc-table-grid-picker`、`.kdoc-table-grid-matrix`、`.kdoc-table-grid-cell`，并用 CSS `@keyframes kdoc-pop-in` 替代失效的 `animate-in`/`fade-in`/`zoom-in-95`。
     - `TableInsertGuide.tsx`：改为 `.kdoc-table-guide`、`.kdoc-table-guide-corner`、`.kdoc-table-guide-col-tray`、`.kdoc-table-guide-row-tray`、`.kdoc-table-guide-handle`、`.kdoc-table-guide-insert-btn` 等（注意保持 8px 行列轨道尺寸，同步更新 `uiPolishRegressions.test.ts`）。
     - `AiAuthoringPanel.tsx`：改为 `.kdoc-ai-direct-bar`、`.kdoc-ai-head`、`.kdoc-ai-context`、`.kdoc-ai-controls`、`.kdoc-ai-tabs`、`.kdoc-ai-preview` 等；在 `Button` / `Badge` 原语上补充轻量语义尺寸/状态变体（如 `size="2xs"` 或语义修饰类），不再靠外部 `h-6` / `px-2` 覆盖。
     - `KdocEditor.tsx` & `BlockEditorShell.tsx`：清理块上下文工具栏、气泡字号下拉菜单、斜杠空态提示、表选择器容器及引用弹窗内的 Tailwind 类。
     - `EditorDialog.tsx`：删除 `console-palette` 与 `shadow-2xl`。
     - `ImageLightbox.tsx`：`.image-lightbox-backdrop` 改用原生 `<button type="button" className="image-lightbox-backdrop">` 消除高度冲突（不再需要用 `height: auto` 去中和 `.kdoc-ui-btn--size-default`）。

2. **清理 CSS 分层、明确原语前置顺序并删除兼容补丁**：
   - 删除 `styles.css` 第 5198–8864 行（3,670 行 Tailwind 兼容层及重复 `@layer properties;` / `--color-slate-*`）以及第 10 行 `@layer properties, theme, base, components, utilities;` 与 `@layer components` 包裹；
   - **全部采用未分层的常规类选择器（特异度 `(0,1,0)`），不使用 `:where(...)` 降特异度**：未分层天然优先于宿主 Tailwind v4 的 `@layer base` Preflight，彻底免疫 CSS 注入顺序差异；同时保持 `(0,1,0)` 而不是 `:where(...)` 的 `(0,0,0)`，防止传统非 `@layer` 宿主的全局标签规则（如 `button { background: ...; padding: ... }` `(0,0,1)`）反向覆盖编辑器控件；
   - **原语样式必须前置声明**：去 `@layer components` 后，`.kdoc-ui-*` 原语定义必须位于专用组件样式（`.editor-icon-button`、`.block-handle-btn`、`.editor-toc-pill`、`.kdoc-classic-select-btn` 等）之前，确保同特异度下专用组件自然覆盖通用原语；
   - 在 `[data-kdoc-editor]`、`[data-kdoc-editor-portal]` 及 `.kdoc-ui-*` / `.kdoc-classic-*` / `.editor-bubble` 等控件基类上显式补齐易受宿主 reset 污染的属性重置（`box-sizing: border-box`、`font: inherit`、`margin: 0`、`border`、`background`、`padding`）。

3. **切断 `admin-web` Tailwind 扫描并锁死静态门禁**：
   - 删除 `apps/admin-web/src/index.css:10` 的 `@source "../../../packages/kdoc-editor/src/**/*.{ts,tsx}"`；
   - 更新 `apps/admin-web/src/tests/tailwind-v4-migration.test.ts`：反转断言强制验证 `admin-web/src/index.css` **不得**扫描 `packages/kdoc-editor`；保留该测试对 `admin-web` 自身的 Tailwind v3 废弃语法校验；
   - 在 `packages/kdoc-editor/tests/boundary.test.ts` 新增静态门禁：提取 `packages/kdoc-editor/src/**/*.{ts,tsx}` 中 `className`/`class=`（含静态字符串与模板字面量静态片段）并按空白拆词校验，禁止 Tailwind utility token、`tw-animate-css` 类（`animate-in`/`fade-in`/`zoom-in-*`/`duration-*`）与宿主类 `console-palette`，同时避开合法语义前缀（`kdoc-*`、`editor-*`、`block-*`、`image-*`、`table-*`、`attachment-*`、`context-*`、`tiptap`、`is-*`、`tone-*`）确保零误报。

---

### Phase 2：统一 Portal 包装器与 Theme / Shadow DOM 链路

1. **新增 `<KdocEditorPortal>` 原语**（`packages/kdoc-editor/src/react/chrome/EditorPrimitives.tsx`）：
   - 统一使用 `useKdocEditorPortalContainer(anchorEl)`（Shadow DOM 落入 `[data-kdoc-editor-portals]`，Light DOM 落入 `ownerDocument.body`）；
   - 统一读取 `KdocEditorThemeContext`，并在传送根节点稳定输出 `data-kdoc-editor-portal=""` 与 `data-kdoc-editor-theme={resolvedTheme}`（可选附带 `className` 与定位 `style`）。
2. **全量接入所有浮层与清理冗余焦点恢复**：
   - `SelectContent`、`DialogContent`、`ColorPickerPanels` 的 `FloatingCardsPortal`（`.kdoc-floating-cards`）统一由 `<KdocEditorPortal>` 渲染——直接修复外部 Light DOM 下 `<KdocEditor theme="dark" />` 取色/边框面板暗色失效的问题；同步评估并将 `LinkPreviewPopover` 接入 `<KdocEditorPortal>`，避免外部宿主 `transform`/`contain` 破坏其 `position: fixed`；
   - 清理 `EditorDialog.tsx:39-56 & 76-82`：移除早期适配 Radix 遗留的 `restoreRef`（render 阶段读 `document`）及拦截性的 `onCloseAutoFocus`，直接交由自研 `DialogContent`（已使用 `getActiveElementInRoot(portalContainer ?? document)`）统一管理打开聚焦与关闭焦点还原；
   - `mathNodeView.ts` 挂载 `kdoc-math-inline-popover` 时统一走 `resolvePortalContainer(dom)`，同步读取祖先 `[data-kdoc-editor]` 的 `data-kdoc-editor-theme` 并标注 `data-kdoc-editor-portal=""`（同时核查 `tests/core/math.test.ts` 对挂载父节点的断言）。
3. **Portal 主题继承、`theme` 缺省值与暗黑/`auto`/显式浅色规则闭环**：
   - `KdocEditor.tsx:536` 将 `theme` 默认值由 `"light"` 改为 `undefined`：未传 `theme` 时不输出 `data-kdoc-editor-theme` 属性（继承宿主外观，Light 宿主回退默认浅色、`admin-web` 暗黑继续匹配 `[data-console-appearance="dark"]`）；仅宿主显式传入 `"light" | "dark" | "auto"` 时输出 `data-kdoc-editor-theme={theme}` 并透传至 `KdocEditorThemeContext`；
   - `<kdoc-editor>` Web Component（`src/web-component/index.ts`）因 Shadow DOM 边界无法通过后代选择器匹配宿主 `[data-console-appearance="dark"]`，继续保持明确属性控制（默认 `"light"`，支持 `theme="light" | "dark" | "auto"`）；
   - 补齐 `theme.css` 两处缺口并收敛顶层选择器：
     - 将顶层明/暗/自动变量选择器收敛为以 `[data-kdoc-editor]`、`[data-kdoc-editor-portal]` 及必要的系统内兼容根（`.snippet-body-preview`、`.kdoc-diff`、`[data-slot="dialog-content"]`、`.editor-workspace`）为主；
     - 补齐 `@media (prefers-color-scheme: dark)` 下 `data-kdoc-editor-theme="auto"` 分支缺失的 20+ 块级与批注语义令牌（与 `dark` 令牌表保持 100% 一致，建议由 Phase 4 脚本或共享声明避免双份漂移）；
     - 新增显式 `[data-kdoc-editor-theme="light"]` 浅色复位规则（覆盖祖先 `[data-console-appearance="dark"]` / `[data-mode="dark"]`），确保暗黑宿主下显式指定 `<KdocEditor theme="light" />` 时正文与所有 Portal 均正确呈浅色；
     - 将 [tableNodeView.test.ts](../../packages/kdoc-editor/tests/core/tableNodeView.test.ts)（L320–327）与 [uiPolishRegressions.test.ts](../../packages/kdoc-editor/tests/core/uiPolishRegressions.test.ts)（L146–155）中对 `.kdoc-ui-select-content` / `.kdoc-ui-dialog-overlay` 的旧选择器正则迁移为校验 `[data-kdoc-editor-portal]` 统一规则 + DOM 实测各 Portal 节点属性。

---

### Phase 3：让 `.kdoc-editor-shell` 自持坐标系与 `block` 模式留白

让 `variant="block"` 与 `variant="classic"` 在外部系统具备同等的“零前提开箱即用”能力，同时不破坏 `admin-web` 既有纸面布局：

1. **统一内部舞台坐标系与左轨留白变量 `--kdoc-editor-rail-gutter`**：
   - 在 `KdocEditor.tsx` 的 `.kdoc-editor-shell` 上标记 `data-has-rail={hasRail ? "true" : "false"}`，其中 **`const hasRail = !disabled && chromeOptions.blockRail`**（与 `BlockEditorShell.tsx:1445` 块轨实际渲染条件严格一致，确保 `editable={false}` / `mode="preview"` 以及 `admin-web` 三个无 `.editor-page` 的只读 AI 预览弹窗 `DocumentAiModal` / `GenerateApiGuideModal` / `VariantTranslationModal` 不会出现多余左侧空白）。
   - 默认（无外层 `.editor-page` 的独立嵌入场景）：
     - `.kdoc-editor-shell` 保持 `position: relative`，内部浮层以 `.kdoc-editor-shell` 为包含块；
     - `.kdoc-editor-shell[data-has-rail="true"] > .editor-body` 默认设置 `padding-left: var(--kdoc-editor-rail-gutter, 64px)`（窄屏 `@media (max-width: 640px)` 收窄为 `52px`；`classic` 模式、只读/预览态或关闭 `blockRail` 时 `--kdoc-editor-rail-gutter: 0px`）。采用 `64px` 而非 `52px`，是因为 `.block-handle` 采用 `transform: translateX(-100%)`，普通块手柄含 focus ring 需 ~54px、表格第 1 列子块手柄位于 `tableLeft - 26` 再左移 ~36px（`52px` 会导致负坐标 `-10px` 裁切）；
     - 同步核验当文档**首块为表格**（外置 `[表格+6点]` 手柄位于 `outerBox.top - 34px`）或首块显示 `block-toolbar` 时，独立 `block` 形态是否需要提供可覆写的顶部安全留白（如 `--kdoc-editor-rail-top-gutter`），避免顶部手柄越出容器上缘。
   - 系统内（存在外层 `.editor-page` 纸面壳时，如 `admin-web`）：
     - `.editor-page .kdoc-editor-shell { position: static; --kdoc-editor-rail-gutter: 0px; }` —— 坐标系交还给 `.editor-page`，左留白继续由 `.editor-workspace .editor-canvas .editor-page`（64px / 移动端 52px）控制，`editor-paper-surface.test.ts` 与现有宽度切换（`standard`/`wide`/`full`）零扰动。
2. **核验 `stageOf`、`nestedBlockRail` 与 `DocumentToc` 坐标计算**：
   - `BlockEditorShell`、`blockRail.ts` 与 `nestedBlockRail.ts` 均基于 `rect - pageRect` 相对舞台计算，给 `.editor-body` 增加 `padding-left` 会同步右移 `block.left`/`tableLeft`/`cellLeft`，不会破坏双轨相对坐标；需重点复核 `nestedBlockRail.ts:479` 中 `Math.max(20, tableLeft - 26)` 在窄屏 `52px` 下的表现，确保不裁切；
   - `DocumentToc`（`DocumentToc.tsx:26-35`、`toc.ts:234-238`）在无 `.editor-page` 时 `rightGutter = 0 < 244`，自动切换为 `overlay: true` 右上角浮层模式，不受左留白影响；需在独立宿主开启 `chrome={{ toc: true }}` 时核验停靠与收起行为。
3. **同步更新包文档与规格**：
   - 更新 `packages/kdoc-editor/README.md` 与 `docs/design/embeddable-editor-and-standalone-diff-spec.md`，明确 `block` 与 `classic` 两种形态均支持零前置直接嵌入；`.editor-page` 仅为 `admin-web` 纸面外壳的可选容器。

---

### Phase 4：CSS 模块化拆分与构建期自动化产物同步

由于 `packages/kdoc-editor/package.json`（`"./styles.css": "./src/core/styles.css"`）、`admin-web` 与 15+ 测试文件（含 `P2-T137-acceptance.mjs`）直接消费 `packages/kdoc-editor/src/core/styles.css`：
1. **保留原导出路径零破坏，按“基础原语在前、专用组件在后”拆分可读偏文件（partials）**：
   - 新增 `packages/kdoc-editor/src/core/styles/` 目录（**严格按级联顺序编号**，确保去 `@layer` 后专用组件可覆盖 `.kdoc-ui-*` 原语）：
     - `01-primitives.css`（`.kdoc-sr-only` 与 `.kdoc-ui-*` 按钮、输入、开关、Select、Dialog 基础原语，**必须首位加载**）
     - `02-canvas-and-blocks.css`（编辑器舞台、空提示、占位符、NodeView 编辑 Chrome）
     - `03-handles-and-menus.css`（块轨手柄、`+`/块菜单、斜杠菜单、选区气泡、拖拽线）
     - `04-popovers-and-panels.css`（`kdoc-ai-panel`、`kdoc-link-popover`、`kdoc-math-inline-popover`、`ColorPickerPanels`、`BorderPanel`、图片裁剪/Lightbox）
     - `05-table-chrome.css`（`TableInsertGuide`、`TablePopToolbar`、`TableGridPicker`）
     - `06-classic-shell.css`（`.kdoc-editor-shell[data-variant="classic"]`、`.kdoc-classic-toolbar`、上下文快捷条）
2. **新增确定性生成器脚本并接入 npm scripts 与 lint 门禁**（例如 `scripts/generate-kdoc-editor-styles.mjs`）：
   - 在 `packages/kdoc-editor/package.json` 暴露 `generate:styles` 与 `check:styles` 脚本；
   - **`write` 模式**：按序拼接 `src/core/styles/*.css` 生成 `packages/kdoc-editor/src/core/styles.css`（顶部带 `@import "@docfabric/kdoc-renderer/styles.css";`、`@import "./theme.css";` 与醒目 `AUTO-GENERATED — DO NOT EDIT DIRECTLY` 注释头），并同步把 `KDOC_KATEX_SHADOW_CSS` + 展开的 `kdoc-renderer/src/styles.css` + `theme.css` + `styles/*.css` 生成为 `packages/kdoc-editor/src/web-component/shadowCss.ts`；**输出内容必须与 Prettier 规范 100% 对齐**（或 `write` 末尾自动过 Prettier），确保不会破坏 `pnpm lint` 的 `prettier --check`；
   - **`check` 模式**：校验 `styles.css` 与 `shadowCss.ts` 与源码偏文件 100% 一致（同时校验 `theme.css` 中 `dark` 与 `auto` 暗黑令牌完整同步），接入 `packages/kdoc-editor` 的 `lint` 脚本与 `stylesSync.test.ts`，防止开发者误改生成产物。

---

### Phase 5：测试守卫对齐与真实浏览器全链路验收

1. **单测与边界守卫更新**：
   - `packages/kdoc-editor/tests/boundary.test.ts`：新增零 Tailwind / 零 `tw-animate-css` / 零 `console-palette` 静态 token 门禁；
   - `packages/kdoc-editor/tests/core/uiPolishRegressions.test.ts`：1:1 承接既有防回归意图，去除旧实现耦合正则：
     - `TableInsertGuide`：校验新语义类 `.kdoc-table-guide-col-tray` / `.kdoc-table-guide-row-tray` CSS 维持 `8px` 轨道尺寸（`height: 8px; top: -8px` / `width: 8px; left: -8px`）；
     - `@layer` 断言：改为校验 `styles.css` 不含 `@layer` 声明，且 `.kdoc-ui-btn` 定义顺序早于 `.editor-icon-button` / `.kdoc-classic-select-btn`；
     - `ImageLightbox`：校验 `.image-lightbox-backdrop` 使用原生 `<button>` 而非 `<Button>`，且 CSS 保持 `position: absolute; inset: 0;` 无固定高度；
     - Portal 主题：校验 `theme.css` 涵盖 `[data-kdoc-editor-portal]` 明/暗/自动/显式浅色规则，并结合 DOM 测试验证 `SelectContent`/`DialogContent`/`FloatingCardsPortal` 属性；
   - `packages/kdoc-editor/tests/core/stylesSync.test.ts` & `theme.test.ts`：校验生成产物同步性、暗黑与 `auto` 令牌一致性及显式 `theme="light"` 覆写；
   - `apps/admin-web/src/tests/tailwind-v4-migration.test.ts`：保留对 `admin-web` 自身的校验，仅将 `@source` 断言反转为 **不扫描** `packages/kdoc-editor`；
   - 核验并保住 `apps/admin-web/src/tests/block-transform.test.ts`、`editor-blocks-edit-links.test.ts`、`editor-paper-surface.test.ts` 等既有正则测试通过（生成后 `styles.css` 仍保留 `.editor-bubble.is-idle`、`.kdoc-link-popover`、`.block-highlight` 等全部原有规则）。
2. **真实 Chromium 联合验收（扩展 `P2-T137`）**：
   - 在 `docs/issues/evidence/P2-T137-host.tsx` 与 `P2-T137-acceptance.mjs` 中：
     - 验证**零 Tailwind + 冲突全局 CSS 外部宿主**（含传统非 `@layer` 全局 `button { background: ...; padding: ... }` 规则）下 **`classic` 与 `block` 双形态** ×（React / `mountKdocEditor` / `<kdoc-editor>` Shadow DOM）× 明暗主题（含暗黑宿主下显式 `theme="light"`）× `1440×900` / `390×844`；
     - 实测计算样式与几何布局：独立宿主 `block` 模式左侧块轨（含**文档首块为表格时的外置表格手柄与表格第 1 列子块手柄**）`rect.left >= 0 && rect.top >= 0` 不被裁切、Light DOM `<KdocEditor theme="dark">` 打开取色器/边框面板验证计算背景色为深色非 `#fff`、Shadow DOM 内打开弹窗按 Esc 关闭验证焦点精准回到内部原按钮、表格导轨与 `TablePopToolbar` 横向布局、AI 面板开关/文本框在 Tailwind v4 宿主与零 Tailwind 宿主下的真实边框与背景、行内/块级 KaTeX 渲染；
     - 验证真实 `admin-web`（Document / FAQ / Snippet）`block` ↔ `classic` 切换、**三个只读 AI 预览弹窗（`DocumentAiModal` / `GenerateApiGuideModal` / `VariantTranslationModal`）无多余左侧 `64px` 留白**，以及 `@axe-core/playwright` 0 critical/serious。
3. **根级全量门禁与文档收口**：
   - 运行 `pnpm lint && pnpm test && pnpm build`（含 `kdoc-editor`、`kdoc-diff`、`admin-web`、`site-renderer` 及 Go 侧），以及 `P2-T137-acceptance.mjs` 完整验收；
   - 同步更新 `docs/issues/phase-2/P2-T137.md`、`docs/issues/evidence/P2-T137.md` 与相关规格说明后在 `codex/embeddable-editor-and-diff` 分支提交。

---

## 5. 评审决议记录（Review Decisions — 2026-12-08）

经结合 `9ec9f59c` 基线源码核查，对原 5 项关键设计决策形成如下最终裁决并已合入正文：

1. **CSS `@layer` 策略与原语加载顺序**：
   - **决议**：取消 `@layer components`，全量采用**未分层的常规类选择器（`(0,1,0)`）**，**禁止**使用 `:where(.kdoc-ui-btn)` 降为 `(0,0,0)`（否则会被传统非 `@layer` 宿主 `button { ... }` `(0,0,1)` 覆盖）；同时在控件基类显式补齐 `box-sizing`/`font`/`margin`/`border`/`background`/`padding` 重置。
   - **关键修正**：偏文件拆分时将原语前置为 **`01-primitives.css`**（而非原稿的 `06-primitives.css`），确保去 `@layer` 后专用组件类按源码顺序覆盖通用原语。
2. **Generated `styles.css` 路径兼容与 Prettier 对齐**：
   - **决议**：保留 `./src/core/styles.css` 导出路径零破坏；在 `package.json` 暴露 `generate:styles` / `check:styles`，并将 `--check` 同时接入 `pnpm lint` 与 `stylesSync.test.ts`；生成产物须带 `AUTO-GENERATED` 头注释且输出 100% 兼容 Prettier，避免破坏 `prettier --check`。
3. **Portal 主题继承、`theme` 缺省值与三态闭环**：
   - **决议**：`KdocEditor` 默认 `theme = undefined`（继承宿主，不硬写 `data-kdoc-editor-theme="light"`），显式传入 `"light" | "dark" | "auto"` 时写入并透传至 `KdocEditorThemeContext`；`<kdoc-editor>` Web Component 因 Shadow DOM 阻断宿主祖先匹配继续保持属性显式控制（默认 `"light"`）。
   - **补充修补**：同步补齐 `theme.css` 的 `auto` 暗黑分支漏掉的 20+ 令牌并新增 `[data-kdoc-editor-theme="light"]` 浅色复位规则；直接移除 `EditorDialog.tsx` 中冗余的 render 期 `restoreRef`，交由自研 `DialogContent` 统一管理焦点恢复。
4. **独立 `block` 形态自持留白与 `DocumentToc` 影响**：
   - **关键修正**：`hasRail` 必须收敛为 `!disabled && chromeOptions.blockRail`（避免破坏 `admin-web` 三个无 `.editor-page` 的只读 AI 预览弹窗及外部只读嵌入）；默认左留白由 `52px` 提升至 **`64px`**（窄屏 `<= 640px` 收窄至 `52px`），确保表格第 1 列子块手柄（`tableLeft - 26 - ~36px`）不溢出负坐标，并核验首块表格顶部手柄留白。
   - **核查结论**：`stageOf` / `nestedBlockRail` 基于 `rect - pageRect` 相对计算不会错位；`DocumentToc` 在无 `.editor-page` 时自动进入 `overlay: true`，不受左留白影响。
5. **现有正则护栏测试的迁移粒度**：
   - **决议**：按“原回归防护意图 1:1 承接”的原则迁移 `uiPolishRegressions.test.ts`、`tableNodeView.test.ts` 与 `tailwind-v4-migration.test.ts`（保留 `admin-web` 侧自身检查），并在 `packages/kdoc-editor/tests/boundary.test.ts` 收口零 Tailwind / 零 `tw-animate-css` / 零 `console-palette` 的静态 token 门禁。

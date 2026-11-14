# KDoc 内容排版、块间距统一与编辑器扩展规范（Standard & Plan）

- 状态：**Accepted / Active（规范已冻结生效，整改落地与多端一致性校验已通过）**
- 日期：2026-11-14
- 适用范围：`@docfabric/kdoc-renderer`、`@docfabric/kdoc-editor`、`apps/admin-web`（编辑态 / 修订全文 / 站点预览）、`apps/site-renderer`（发布站点读者端）
- 关联基线：[ADR-001](../../adr/ADR-001-kdoc-stable-contract.md)、[ADR-007](../../adr/ADR-007-renderer-isolation.md)、[P2-T034 四端统一渲染](../../issues/phase-2/P2-T034.md)、[KDoc Editor Spec](./spec.md)

---

## 1. 现状盘点与根因定位（已核实基线）

经过 P2-T034 收敛后，四端（编辑器、修订全文、草稿预览、发布读者端）已共享 [packages/kdoc-renderer/src/styles.css](../../../packages/kdoc-renderer/src/styles.css) 的 `.kdoc-body` 样式表，但在**块间距节奏**与**编辑态 DOM 结构**上仍存在四类已核实的不统一问题：

1. **块间隔数值与方向混用（无统一垂直节奏）**
   - 流式块采用**单向下边距**（`0 0 1.1rem`）：`.kdoc-p`、`.kdoc-list`、`.kdoc-tasklist`。
   - 容器/媒体块采用**上下对称边距**，但数值分散在 5 个无语义阶梯中：`1rem`（`.kdoc-attachment` / `.kdoc-missing`）、`1.1rem`（`.kdoc-blockquote` / `.kdoc-ref-card`）、`1.25rem`（`.kdoc-callout` / `.kdoc-code` / `.kdoc-steps` / `.kdoc-tabs` / `.kdoc-details` / `.kdoc-snippet` / `.kdoc-table-scroll`）、`1.4rem`（`.kdoc-image`）、`1.75rem`（`.kdoc-divider`）。
   - 标题采用**非对称边距**（`.kdoc-h1`..`h6`），导致“段落 → 标题”“标题 → 段落”“段落 ↔ 段落”“段落 ↔ 表格/图片”之间出现多重组合间距。
2. **编辑器内表格前后间距严重不对称（表格下方间距为 `0`）**
   - 共享样式表把 `margin: 1.25rem 0` 挂在 `.kdoc-table-scroll` / `.tableWrapper` 上，`.kdoc-table` 本身无外边距。
   - 静态渲染器 [render.ts](../../../packages/kdoc-renderer/src/render.ts#L353) 输出 `<div class="kdoc-table-scroll"><table class="kdoc-table">...`，上下均有 `1.25rem`。
   - 编辑器 [extensions.ts](../../../packages/kdoc-editor/src/core/extensions.ts#L698-L699) 未注册 `TableView` 也不包 `.kdoc-table-scroll`，直接渲染 `<table class="kdoc-table">`。叠加 Tailwind Preflight 后：表格上方全靠前一个 `.kdoc-p` 的 `margin-bottom: 1.1rem` 勉强撑开；**表格下方紧跟 `.kdoc-p` 时双方外边距均为 `0`，直接紧贴**；连续两张表格之间也为 `0`。
3. **编辑器内图片（`ImageNodeView`）下方多出固定空白与双重间距**
   - [ImageNodeView](../../../packages/kdoc-editor/src/core/imageNodeView.ts#L97-L99) 始终挂载 `<div class="image-block-caption">`，且 [editor/styles.css](../../../packages/kdoc-editor/src/core/styles.css#L219-L226) 固定给予 `margin-top: 0.5rem; min-height: 20px;`（未对 `:empty` 隐藏）。**无描述且未选中时，图片下方比上方平白多出约 `28px` 空白**，与预览/读者端（无 `alt` 不渲染 `<figcaption>`）不一致。
   - **有描述时**，外层 `.image-block-caption`（`margin-top: 0.5rem`）与内层 `.kdoc-image-caption`（`margin-top: 0.5rem`）叠加成 `1rem`（读者端只有 `0.5rem`）。
   - `.image-figure` 当前为 `display: inline-block`（位于 `line-height: 1.75` 的 `.image-block-body` 中），易产生匿名行框下沉间隙。
4. **嵌套容器与一致性检测盲区**
   - 表格单元格内 `.kdoc-td > .kdoc-p, .kdoc-th > .kdoc-p` 直接设 `margin: 0`，导致单元格内存在多个段落时段落间完全无间距（而 `blockquote` / `callout` / `step` / `tab` / `details` / `snippet` 仅对 `:last-child` 清零）。
   - 空文档占位提示 `.editor-body[data-empty="true"] .tiptap > p:first-child::before` 使用 `font-size: 14px`，与实际输入的正文 `1rem`（16px）存在首字跳变。
   - 现有走查脚本 [scripts/kdoc-render-consistency.mjs](../../../scripts/kdoc-render-consistency.mjs) 仅测量手动注入的静态 `PROBE_HTML`，**未测量编辑器真实挂载的 ProseMirror / NodeView 节点**（如无包裹的 `<table class="kdoc-table">` 与真实的 `ImageNodeView` / `AttachmentNodeView`），因此未能拦截上述漂移。

---

## 2. 核心架构原则（Normative Principles）

以下四条原则作为 DocFabric 编辑器与渲染器的长期强制约束：

1. **单一内容样式真源（Single Source of Truth）**
   - 所有正文排版规则（字体、字号、行高、颜色、边框、块级外边距、容器内边距）**唯一归属** `packages/kdoc-renderer/src/styles.css`，且全部限定在 `.kdoc-body` 作用域下。
   - `packages/kdoc-editor/src/core/styles.css` 仅保留**作者交互 chrome**（块轨 `.block-handle`、菜单 `.editor-menu`、气泡 `.editor-bubble`、角柄 `.image-resize-handle`、列宽拖拽 `.column-resize-handle`、虚拟末尾行 `.kdoc-trailing-line`、选区高亮等），**严禁定义独立的正文排版或块间距规则**。
2. **主题变量与结构解耦（Theme Token Boundary）**
   - 宿主（Admin 主题预览、Site Theme、Reader）仅允许覆写颜色与字体族 token（`--reader-*` / `--preview-*` → `--kdoc-*`），**禁止覆写任何块级盒模型、字号阶梯或垂直间距**。
3. **作者 Chrome 零布局偏移（Zero Layout Shift）**
   - 任何编辑态辅助 UI（悬浮手柄、角柄、选中边框、工具条、占位提示）必须采用 `position: absolute`、`outline` 或等高透明占位，**不得在未激活或空态时挤占正文文档流高度或改变块间距离**。
4. **真实 DOM 四端同构（Live DOM Parity）**
   - 编辑器对任意 KDoc 块的外层 DOM 结构（尤其是容器包装、边距承载节点）必须与 `renderKdocHtml` 保持盒模型等价；跨端一致性验证必须直接测量**编辑器真实 NodeView / ProseMirror DOM**，禁止仅靠人工拼接的静态 probe 替代。

---

## 3. 文本与内联排版规范（Typography Scale）

以根字号 `1rem`（默认浏览器基准 `16px`）作为排版基线，全部字号与行高通过 CSS 变量集中声明在 `.kdoc-body` 上：

| 类别                    | 规范类名                                                          | CSS Token / 目标值              | 行高 (`line-height`)       | 字重 (`font-weight`)        | 说明                                           |
| ----------------------- | ----------------------------------------------------------------- | ------------------------------- | -------------------------- | --------------------------- | ---------------------------------------------- |
| 正文基准                | `.kdoc-body`                                                      | `--kdoc-font-size: 1rem` (16px) | `--kdoc-line-height: 1.75` | `400`                       | 中文优先字体栈 `"Noto Sans SC", "PingFang SC"` |
| 正文段落                | `.kdoc-p`                                                         | 继承 (`1rem`)                   | 继承 (`1.75`)              | `400`                       | 支持 `align`、`indent`（每档 `2em`，1..6 档）  |
| 空文档提示              | `.tiptap > p:first-child::before`                                 | `font-size: inherit` (`1rem`)   | 继承 (`1.75`)              | `400`                       | 修复现行 `14px`，消除开始输入时的字号跳变      |
| H1                      | `.kdoc-h1`                                                        | `1.6rem` (25.6px)               | `--kdoc-heading-lh: 1.4`   | `650`                       | `scroll-margin-top: 4.5rem`                    |
| H2                      | `.kdoc-h2`                                                        | `1.375rem` (22px)               | `1.4`                      | `650`                       | 同上                                           |
| H3                      | `.kdoc-h3`                                                        | `1.125rem` (18px)               | `1.4`                      | `650`                       | 同上                                           |
| H4–H6                   | `.kdoc-h4`..`.kdoc-h6`                                            | `1rem` (16px)                   | `1.4`                      | `650`                       | 靠字重与上紧下松间距区分层级                   |
| 表格正文                | `.kdoc-table`                                                     | `0.875rem` (14px)               | 单元格内块 `1.5`           | 普通 `400` / 表头 `600`     | 表头底色 `var(--kdoc-container)`               |
| 代码块文本              | `.kdoc-code-text`                                                 | `0.8125rem` (13px)              | `1.55`                     | `400`                       | `var(--kdoc-mono)`                             |
| 行内代码                | `.kdoc-inline-code`                                               | `0.875em`                       | 继承                       | `400`                       | `padding: 0.08em 0.3em`，`border-radius: 4px`  |
| 受控文本样式            | `.kdoc-text-style`                                                | `12/14/16/20/24/28/32` px       | 继承                       | 继承                        | 封闭预设，仅色板 HEX 与整数 px（P2-T029）      |
| 图片描述 / 辅助标签     | `.kdoc-image-caption` / `.kdoc-callout-title` / `.kdoc-tab-label` | `0.8125rem` (13px)              | `1.5`                      | caption `400` / title `700` | 次级辅助信息                                   |
| 徽章 / 附件元数据 / `@` | `.kdoc-ref-badge` / `.kdoc-attachment-meta` / `.kdoc-mention`     | `0.6875rem`–`0.75rem`           | `1.5`                      | —                           | 紧凑元数据标签                                 |

---

## 4. 统一块间距与垂直节奏规范（Unified Block Spacing）

### 4.1 设计模型：「四级间距 Token + 分型边距方向 + 容器首尾归零」

为彻底解决“不同块前后间距不一致、表格下方间距归零、对称/单向混用导致视觉断层”的问题，规范将全部 19 类块归入 **4 个明确的间距 Token**（基于 `4px` / `0.25rem` 节奏，定义于 `.kdoc-body`）：

```css
.kdoc-body {
  --kdoc-gap-flow: 1rem; /* 16px：流式文本与列表块之间 */
  --kdoc-gap-block: 1.25rem; /* 20px：所有独立结构块、容器块、媒体块前后 */
  --kdoc-gap-section: 1.75rem; /* 28px：分隔线与章节大分隔 */
  --kdoc-gap-cell-flow: 0.5rem; /* 8px：表格单元格内多段落/多子块之间 */
}
```

> 注：如果需保留原有段落 `1.1rem` 的宽松度，可将 `--kdoc-gap-flow` 微调为 `1.05rem` 或 `1.1rem`，但**核心约束是所有同类块必须引用同一 Token，不再出现 `1rem / 1.1rem / 1.25rem / 1.4rem` 的无序碎片**。推荐按 `4px` 节奏收敛为 `1rem (16px)` / `1.25rem (20px)` / `1.75rem (28px)`。

### 4.2 边距方向铁律

1. **纯文本流式块（Flow Blocks）— 统一「单向下边距」**：
   - 适用：`paragraph`（`.kdoc-p`）、`bulletList` / `orderedList`（`.kdoc-list`）、`taskList`（`.kdoc-tasklist`）。
   - 规则：`margin: 0 0 var(--kdoc-gap-flow);`
   - 效果：文本 ↔ 文本 / 文本 ↔ 列表之间恒为 `1rem`。
2. **结构化容器 / 媒体 / 卡片块（Object / Media Blocks）— 统一「上下对称边距」**：
   - 适用：`table`（外层滚动容器 `.kdoc-table-scroll` / `.tableWrapper`）、`image`（`.kdoc-image`）、`codeBlock`（`.kdoc-code`）、`blockquote`（`.kdoc-blockquote`）、`callout`（`.kdoc-callout`）、`steps`（`.kdoc-steps`）、`tabs`（`.kdoc-tabs`）、`details`（`.kdoc-details`）、`snippetRef`（`.kdoc-snippet`）、`attachment`（`.kdoc-attachment`）、`documentRef` / `embed`（`.kdoc-ref-card`）、`missing`（`.kdoc-missing`）。
   - 规则：`margin: var(--kdoc-gap-block) 0;`（统一 `1.25rem 0`）。
   - 效果（依赖 CSS 垂直外边距折叠）：
     - **文本 → 表格 / 图片 / 代码 / Callout**：`max(1rem, 1.25rem) = 1.25rem`
     - **表格 / 图片 / 代码 / Callout → 文本**：`1.25rem + 0 = 1.25rem`（**前后严格对称！**）
     - **表格 ↔ 图片 / 媒体块 ↔ 媒体块**：`max(1.25rem, 1.25rem) = 1.25rem`（**不会翻倍为 `2.5rem`，也不会归零！**）
3. **标题块（Headings）— 统一「上松下紧（章节亲密性）」**：
   - `h1`：`margin: 1.75rem 0 0.75rem;`
   - `h2`：`margin: 1.5rem 0 0.65rem;`
   - `h3`：`margin: 1.35rem 0 0.55rem;`
   - `h4`–`h6`：`margin: 1.25rem 0 0.5rem;`
   - 效果：标题上方保留强呼吸感，下方紧贴其引导的正文；若标题下方直接放表格/图片，折叠后自动取 `max(0.75rem, 1.25rem) = 1.25rem`，视觉依然舒展。
4. **水平分隔线（Divider）**：
   - `.kdoc-divider`：`margin: var(--kdoc-gap-section) 0;`（`1.75rem 0`）。

### 4.3 相邻组合间距速查（优化后）

| 相邻组合（前 → 后）                 | 优化前（编辑器实际）                 | 优化后（四端统一）                     |
| ----------------------------------- | ------------------------------------ | -------------------------------------- |
| 段落 → 段落                         | `1.1rem` (17.6px)                    | `1rem` (16px)                          |
| 段落 → 表格                         | `1.1rem` (17.6px)                    | `1.25rem` (20px)                       |
| **表格 → 段落**                     | **`0`（Bug：直接粘连）**             | **`1.25rem` (20px)（与上方完全对称）** |
| **表格 → 表格**                     | **`0`（Bug：直接粘连）**             | **`1.25rem` (20px)**                   |
| 段落 → 无描述图片                   | `1.4rem` (22.4px)                    | `1.25rem` (20px)                       |
| **无描述图片 → 段落**               | **`1.4rem + ~28px 空 caption 占位`** | **`1.25rem` (20px)（与上方完全对称）** |
| **有描述图片内部（图 → 描述）**     | **`1rem`（双倍 margin）**            | **`0.5rem`（与读者端一致）**           |
| 段落 → 引用 / Callout / 代码 / 附件 | `1.1rem` / `1.25rem` / `1rem` 不等   | 统一 `1.25rem` (20px)                  |
| 表格单元格内 多段落之间             | `0`（被误清零）                      | `0.5rem` (8px)（末段归零）             |

### 4.4 根容器与嵌套容器首尾归零规则

为了避免容器首行多出上边距、末行底部叠加双倍留白：

1. **文档根节点**：
   - `.kdoc-body > :first-child { margin-top: 0; }`
   - 文档顶层末尾保留各块自身下边距，不对 `:last-child` 做条件特例清零：编辑器 `.tiptap` 末尾存在虚拟可点击行 `.kdoc-trailing-line`（预览只读态隐藏但仍占 DOM 末位），统一保留规则可确保同一末端块在编辑、预览、修订、读者端四端拥有完全相同的 computed `margin-bottom`，同时编辑态点击末尾行输入新段时不发生纵向跳变。
2. **所有嵌套容器块**（`.kdoc-blockquote`、`.kdoc-callout-body`、`.kdoc-list-item`、`.kdoc-task-body`、`.kdoc-step`、`.kdoc-tab`、`.kdoc-details`、`.kdoc-snippet-body`）：
   - 统一约定：
     - `> :first-child { margin-top: 0; }`（`details` 与 `tab` 对首块规则使用 `.kdoc-details-summary + *` 与 `.kdoc-tab-label + *`）
     - `> :last-child { margin-bottom: 0; }`
   - 嵌套子块之间的流式间距可按需要保留 `--kdoc-gap-flow`（列表项内相邻块可用 `0.35rem`–`0.5rem` 保持紧凑）。
3. **表格单元格内部（`.kdoc-td`, `.kdoc-th`）**：
   - 修正现行 `.kdoc-td > .kdoc-p { margin: 0 }` 一刀切的做法：
   - 改为 `margin: 0 0 var(--kdoc-gap-cell-flow);`（或全部直子块统一 `> :first-child { margin-top: 0; } > :last-child { margin-bottom: 0; }`），使单段表格保持紧凑，同时**多段落单元格保留清晰段距**。

---

## 5. 编辑态 DOM / NodeView 与 Chrome 隔离规范

### 5.1 表格（`table`）编辑态包裹同构规范

- **规范要求**：编辑器内 `table` 的外层 DOM 必须与静态渲染器保持一致的滚动与外边距容器（`.kdoc-table-scroll`），在 [extensions.ts](../../../packages/kdoc-editor/src/core/extensions.ts) 通过 `renderHTML` 输出：
  ```html
  <div class="kdoc-table-scroll">
    <table class="kdoc-table" data-block-id="..." style="...">
      <tbody>
        ...
      </tbody>
    </table>
  </div>
  ```
- **已同步适配的编辑态依赖**：
  1. [blockRail.ts](../../../packages/kdoc-editor/src/core/blockRail.ts#L41)：`dom.matches("table, .kdoc-table-scroll, ul, ol")` 兼容 `.kdoc-table-scroll` 包装器，确保左侧块手柄仍与首行 `td`/`th` 文字基线对齐。
  2. [TableInsertGuide.tsx](../../../packages/kdoc-editor/src/react/chrome/TableInsertGuide.tsx#L93-L99)：当 `view.nodeDOM($from.before(depth))` 返回 `.kdoc-table-scroll` 时回落读取内层 `querySelector("table")`。
  3. [kdoc-render-parity.test.ts](../../../apps/admin-web/src/tests/kdoc-render-parity.test.ts#L94-L105)：已移除 `kdoc-table-scroll` 豁免，强制要求编辑器与渲染器完全具备该包装类。

### 5.2 图片（`ImageNodeView`）盒模型与 Caption 规范

1. **空态零高度**：`.tiptap .image-block .image-block-caption:empty { display: none; }`（或仅在有 `altText`、处于选中占位态或处于输入态时才把 `.image-block-caption` 挂入 DOM / 设 `display: flex`）。未写描述且未选中时，底部不占任何高度。
2. **禁止双重 `margin-top`**：移除 `.tiptap .image-block .image-block-caption` 上的 `margin-top: 0.5rem; min-height: 20px;`，统一由子元素 `.kdoc-image-caption`（以及编辑态 `.image-caption-input`）承载 `margin-top: 0.5rem`，保证编辑器与读者端图文间距完全一致（均为 `0.5rem`）。
3. **块级布局与对齐**：`.image-block-body` 内 `.image-figure` 若继续用 `inline-block` 配合 `text-align` 对齐，需设 `line-height: 0` 在 wrapper 上并在 caption/placeholder 上恢复 `line-height: 1.5`，**或**改用 `display: flex; flex-direction: column; align-items: flex-start | center | flex-end;`，彻底消除匿名行框（strut）在图片底部产生的 `2px–4px` 基线缝隙。

### 5.3 附件（`AttachmentNodeView`）与引用块包裹规范

- `AttachmentNodeView`（[attachmentNodeView.ts](../../../packages/kdoc-editor/src/core/attachmentNodeView.ts#L46-L62)）外层 `div.reference-block.attachment-block` 应保持无 padding/border/overflow，或直接将 `.kdoc-attachment` 的块外边距职责放在 `this.dom` 上（注意 `this.dom` 与内层 `<a>`/`<div>` 的 `max-width: 560px` 对齐），避免父子双层盒子隔离 margin collapsing 或产生多余间距。
- `SnippetRefNodeView` 与 `DocumentRefNodeView`（[kdocRefNodeViews.ts](../../../packages/kdoc-editor/src/core/kdocRefNodeViews.ts)）已直接将 `.kdoc-snippet` / `.kdoc-ref-card` 挂在根节点，须保持该做法作为所有新 NodeView 的示范。

### 5.4 编辑期 Chrome 零布局偏移约束

- 选中态外框一律使用 `outline`（如 `.image-block-selected .image-wrapper`、`block-highlight`），禁止使用会改变盒尺寸的 `border` 增宽或 `padding` 变更。
- 悬浮手柄、角柄、气泡、斜杠菜单均不得作为流式元素插入 `.kdoc-body` 子树；`kdoc-trailing-line` 只出现在文档末尾且非空段落之后，[styles.css](../../../packages/kdoc-editor/src/core/styles.css#L100-L102) 已确保只读态 `display: none`。

---

## 6. 未来扩展编辑器能力的标准指引（Extension Governance Checklist）

今后向编辑器与 KDoc 体系新增任何**块类型（Block）**、**NodeView**、**Inline Mark** 或**显示属性（Display Attr）**，必须遵守以下 6 步流水线与准入清单：

### 6.1 强制交付链路

1. **契约先行（Schema）**：在 [packages/kdoc-schema/schema.json](../../../packages/kdoc-schema/schema.json) 与 `README.md` 定义封闭节点/属性（`additionalProperties: false`，缺省语义即省略，拒绝自由 CSS/HTML），补充正反例到 `fixtures/cases.json`，通过 TS 与 Go 双端校验器。
2. **无损转换（Adapter）**：在 `packages/kdoc-tiptap` 补齐双向映射与往返单测，确保块 ID 稳定不丢。
3. **单一呈现（Renderer）**：在 `packages/kdoc-renderer/src/render.ts` 实现 HTML 输出（全部文本/属性转义、链接白名单），在 `packages/kdoc-renderer/src/styles.css` 定义 `.kdoc-*` 规则并**显式归入第 4 节间距层级**。
4. **编辑态接入（Editor）**：
   - 在 `packages/kdoc-editor/src/core/extensions.ts` 输出与渲染器一致的类名与静态壳，并在 `toKdocInput` 剥离编辑态缺省/临时字段。
   - 若需独立 `NodeView`，根节点盒模型必须与 `render.ts` 对应节点一致；作者专属状态（如占位提示、操作按钮）不得在非激活态占高或透传到只读态。
   - 若受限场景（如 `FAQ_ANSWER_RESTRICTION`）不允许该块，须同步更新白名单与 `insertKinds`。
5. **跨端真机校验（Parity Gate）**：更新 `kdoc-render-parity.test.ts` 与 `scripts/kdoc-render-consistency.mjs`，在真实编辑器 DOM + 预览 + 修订 + 读者端四端校验计算样式 0 差异。
6. **文档与证据**：同步更新 `packages/kdoc-renderer/README.md` 类名列表与相关 Issue 证据。

### 6.2 评审必查 Checklist（PR / Issue 自审卡）

- [ ] 新块样式是否全部写在 `packages/kdoc-renderer/src/styles.css` 的 `.kdoc-body` 下？（`kdoc-editor/styles.css` 仅留交互 chrome）
- [ ] 新块的 `margin` 是否使用 `--kdoc-gap-*` Token，且符合“流式块单向下距 / 结构媒体块上下对称”规则？
- [ ] 若新块是容器块，是否包含 `> :first-child { margin-top: 0; }` 与 `> :last-child { margin-bottom: 0; }`？
- [ ] 编辑态根节点 DOM 嵌套是否与 `render.ts` 一致（有无多出或缺失外层 wrapper 导致 margin 丢失或失效）？
- [ ] NodeView 在空态/未选中态/只读态是否“零额外垂直高度、零作者操作外露”？
- [ ] 块轨（`blockRail.ts`）首行对齐、块菜单转换（`blockTransform.ts` / `blockMenu.ts`）、斜杠菜单（`slashMenu.ts`）是否都已兼容该块？
- [ ] `scripts/kdoc-render-consistency.mjs` 是否在**真实编辑器节点**上实测了该块前后的计算 `marginTop` / `marginBottom` / `fontSize` / `lineHeight`？

---

## 7. 整改落地记录与验证证据（Phase A–D Completed）

> 状态说明：Phase A–D 整改已完成并在本地完成四端实测；本规范已切换为 `Accepted / Active`。

| 阶段                                                   | 实际落地改动                                                                                                                                                                                                                                                                                                                                                           | 涉及文件                                                                                                                                                                                                                                                                                                                         | 状态   |
| ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| **Phase A：样式 Token 与四端节奏统一**                 | 1. `.kdoc-body` 声明 `--kdoc-gap-flow: 1rem` / `--kdoc-gap-block: 1.25rem` / `--kdoc-gap-section: 1.75rem` / `--kdoc-gap-cell-flow: 0.5rem`；<br>2. 统一 19 类块外边距与 `.kdoc-body > :first-child` / 嵌套容器首尾归零；<br>3. `.kdoc-td`/`.kdoc-th` 内段落与列表使用 `var(--kdoc-gap-cell-flow)` 且末块归零；<br>4. 修复空文档占位字号 `14px` → `inherit` (`1rem`)。 | [packages/kdoc-renderer/src/styles.css](../../../packages/kdoc-renderer/src/styles.css)<br>[packages/kdoc-editor/src/core/styles.css](../../../packages/kdoc-editor/src/core/styles.css)                                                                                                                                         | 已完成 |
| **Phase B：编辑器 DOM 同构修复（表格 / 图片 / 附件）** | 1. 编辑器 `table` 的 `renderHTML` 包装 `.kdoc-table-scroll` + `tbody`，并适配 `blockRail.ts` 与 `TableInsertGuide.tsx`；<br>2. `.image-block-caption:empty { display: none }` 消除空占位与双倍 `margin-top`，`.kdoc-image { line-height: 0 }` 消除 inline baseline 缝隙；<br>3. `.tiptap .attachment-block` 统一承担块级间距并将内层 `.kdoc-attachment` 外边距清零。   | [extensions.ts](../../../packages/kdoc-editor/src/core/extensions.ts)<br>[blockRail.ts](../../../packages/kdoc-editor/src/core/blockRail.ts)<br>[TableInsertGuide.tsx](../../../packages/kdoc-editor/src/react/chrome/TableInsertGuide.tsx)<br>[styles.css](../../../packages/kdoc-editor/src/core/styles.css)                   | 已完成 |
| **Phase C：一致性检验升级与回归门禁**                  | 1. 移除 `kdoc-render-parity.test.ts` 对 `kdoc-table-scroll` 的豁免，新增规范与 `spacingParity.test.ts` 回归；<br>2. 升级 `scripts/kdoc-render-consistency.mjs` 增加 `block-rhythm` 实测门禁（校验段落↔段落 `16px`、段落↔表格/无描述图/有描述图前后 `20px` 对称、图片无基线缝隙 `0px`、单元格多段 `8px` 且末段 `0px`）。                                              | [kdoc-render-parity.test.ts](../../../apps/admin-web/src/tests/kdoc-render-parity.test.ts)<br>[spacingParity.test.ts](../../../packages/kdoc-editor/tests/core/spacingParity.test.ts)<br>[kdoc-render-consistency.mjs](../../../scripts/kdoc-render-consistency.mjs)<br>[report.json](../../issues/evidence/P2-T034/report.json) | 已完成 |
| **Phase D：规范转正与文档同步**                        | 规范状态升级为 `Accepted / Active`，并与 `kdoc-renderer`、`kdoc-editor` README 互相链接。                                                                                                                                                                                                                                                                              | [content-typography-and-block-spacing-standard.md](./content-typography-and-block-spacing-standard.md)<br>[kdoc-renderer README](../../../packages/kdoc-renderer/README.md)<br>[kdoc-editor README](../../../packages/kdoc-editor/README.md)                                                                                     | 已完成 |

### 环境阻塞备注

- 本机环境安装的 Go 工具链版本为 `go1.26.10`，`pnpm validate-contracts` 因 `scripts/toolchain.mjs` 校验 `expected go1.25.5` 未执行 Go 侧校验（本次整改未修改任何 Schema / OpenAPI / Go 代码，TS 侧与样式/渲染全部受测包已构建并验证通过）。

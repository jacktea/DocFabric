# ADR-065 — 嵌套容器块交互闭环、写时语义约束与全链路导出治理

- Status: **Accepted**（2026-12-06 用户确认评估排布、表格单元格支持复杂块嵌套与 `table`/`tabs` 自嵌套禁令，并授权启动 `P2-E28` 立项规划）
- Date: 2026-12-06
- Scope: KDoc V1 嵌套容器块（`details`、`tabs`、`table`、`callout`、`steps`、`blockquote`、列表项）的写时语义约束（禁止 `table`-in-`table` 与 `tabs`-in-`tabs`、结构容器嵌套深度上限）、`@docfabric/kdoc-editor` 任意深度插入/删块/粘贴/拖放与浮层可见性隔离、`@docfabric/kdoc-renderer` 嵌套样式与交互作用域，以及 Markdown / DOCX / Typst PDF / EPUB 四条导出链路与往返导入的嵌套一致性（零 OpenAPI 变更、零数据库迁移变更）
- Upstream: [ADR-001](ADR-001-kdoc-stable-contract.md)、[ADR-003](ADR-003-publication-manifest.md)、[ADR-004](ADR-004-working-copy-revision.md)、[ADR-007](ADR-007-renderer-isolation.md)、[ADR-058](ADR-058-site-templates-appearance-and-reader-ux.md)、[ADR-061](ADR-061-document-import-export-and-typst-publishing.md)、[ADR-062](ADR-062-document-inline-annotations-and-comments.md)、[ADR-064](ADR-064-drawing-board-block.md)

---

## Context

DocFabric 的 KDoc V1 Schema（`packages/kdoc-schema/schema.json`）与编辑器扩展（`packages/kdoc-editor/src/core/extensions.ts`）从一开始就把 `details`、`tab`、`tableCell`、`tableHeader`、`callout`、`step`、`blockquote`、`listItem`、`taskItem` 的子内容定义为 `block+`。因此数据结构底层已经允许在折叠块、标签页、提示框、步骤、表格单元格内嵌入表格、代码块、图片、列表等复合块。

然而，实际作者使用与代码排查暴露出四类系统性断层：

1. **交互硬编码了“顶层块（`depth = 1`）”假设**：
   - `packages/kdoc-editor/src/core/blockRail.ts` 的 `blockPosAtY` 仅扫描 `doc.forEach` 顶层节点；`blockInsert.ts` 的 `selectionBlockPos` 固定返回 `$from.before(1)`；`blockMenu.ts` 的删除/复制/转换与 `dragReorder.ts` 也按顶层块工作。
   - 结果：左侧 `+` 入口与块菜单无法对容器内部子块生效，作者在 `details`/`tabs`/`tableCell` 内只能依赖复制粘贴来放入表格或复杂块，且删掉容器内最后一个子块（尤其是用 `prosemirror-tables` 的 `deleteTable` 删除容器内唯一表格）时会破坏 `block+` 约束或误删/卡住外层容器。
2. **嵌套浮层与可见性/样式冲突**：
   - `packages/kdoc-editor/src/react/chrome/TableInsertGuide.tsx` 的 `tableNearPoint` 扫描 `.tiptap table` 时未过滤隐藏/零尺寸祖先，导致 `<details>` 折叠（`!open`）或处于非激活 `.kdoc-tab`（`display: none`）时，鼠标经过容器附近依然会弹出表格外置行列导轨与 `+` 辅助 handler。
   - 嵌套表格的外挂圆点（`-24px`）与外层容器边框、内边距、横向滚动盒及顶层块轨手柄存在空间与事件冲突；`styles.css` 中 Tabs 面板显隐使用后代选择器，存在嵌套作用域穿透风险。
3. **缺少明确的非法嵌套边界**：
   - Schema 对 `block` 的递归无限制，导致 `table` 套 `table`、`tabs` 套 `tabs` 或极深层容器嵌套既没有在编辑期拦截，也没有在写时校验拒收，极易引发 UI 失控与 PDF/DOCX/Markdown 导出损坏。
4. **导出与往返导入在嵌套场景下存在隐患**：
   - **DOCX**（`backend/internal/transfer/docx/writer.go`）：`tableCell` 调用 `writeBlocks(b, slot.cell.Content, 0)` 传入 `indentTwips = 0`，内部若嵌 `callout`、`codeBlock`、`image`、`drawingBlock`，仍按整页宽 `maxContentWidthTwips` 计算宽度导致撑破单元格；容器末尾若紧跟 `<w:tbl>` 缺少尾部 `<w:p>` 会触发 Word 打开报错。
   - **Markdown**（`backend/internal/transfer/markdown/export.go` / `parse.go`）：`details` / `callout` 对子块逐行加 `> ` 前缀，内部嵌套 GFM 表格或围栏代码块时渲染易错位且无法干净往返导入；单元格内复杂块拍平后可能产生非法管道符或格式丢失。
   - **Typst PDF**（`backend/internal/transfer/typst/generator.go` / `template.typ`）：容器内嵌表格、`#df-figure`（依赖 `layout(avail => ...)`）以及表格单元格内出现 `heading` 污染 PDF 目录（`outline()`）等问题需系统治理。
   - **EPUB / 读者端 HTML**：需补齐容器内宽表横向滚动、5 模板明暗对比度与 `:scope >` 作用域隔离。

同时，本批次的底层交互抽象（任意深度光标锚点插入、安全删块、浮层可见性隔离、嵌套白名单判定）也是下一阶段 **传统富文本模式与可嵌入输入组件（P1 规划方向）** 的直接前置基础。

---

## Decision

### D1. 嵌套合法性规则（写时语义校验，保持历史数据 100% 兼容）

遵循 `P3-T032`（`documentRef.attrs.blockId`）确立的“Schema 结构层 + 写时语义层 + 存量完整性层（`ValidateIntegrity`）”分层原则，**不修改 `packages/kdoc-schema/schema.json` 的递归定义、不升 KDoc 版本、不改 OpenAPI 与数据库迁移**，而在三端写时校验器（`scripts/kdoc-validator.mjs`、`packages/kdoc-tiptap/src/index.ts`、`backend/internal/kdoc/kdoc.go`）中新增三条完全同构的语义规则（共享同一套 `packages/kdoc-schema/fixtures/cases.json` 校验矩阵）：

1. **禁止嵌套表格（`nested_table`）**：任意 `table` 的后代子树（无论直接置于 `tableCell`/`tableHeader`，还是间接经由 `details`/`callout`/`blockquote`/`steps`/`listItem`/`taskItem` 等）内**禁止**出现 `table`。
2. **禁止嵌套标签页（`nested_tabs`）**：任意 `tabs` 的后代子树（无论直接还是间接）内**禁止**出现 `tabs`。
3. **结构容器最大嵌套深度（`max_nesting_depth`，上限为 `3`）**：
   - 定义结构容器集合：`STRUCTURAL_CONTAINERS = { details, tabs, callout, steps, table, blockquote }`。
   - 顶层结构容器深度记为 `1`；其内部每嵌套一层上述结构容器深度 `+1`；任意节点的祖先结构容器深度超过 `3`（即第 `4` 层结构容器，例如 `details(1) → tabs(2) → callout(3) → table(4)`）在写时校验拒绝。
   - 普通列表（`bulletList`、`orderedList`、`taskList` 及 `listItem`/`taskItem`）**不计入**结构容器深度，保持既有 8 级嵌套列表与 Word 列表导入完全兼容。
4. **允许表格单元格内嵌复杂块**：在满足上述三条规则的前提下，`tableCell` 与 `tableHeader` 明确允许嵌入段落、标题、无序/有序/任务列表、代码块、引用、提示框（`callout`）、折叠块（`details`）、步骤（`steps`）、图片（`image`）、附件（`attachment`）、公式（`mathBlock`）、Mermaid（`mermaidBlock`）、画板（`drawingBlock`）及引用块等合法 KDoc 块（禁止再嵌 `table`；若外层已在 `tabs` 内则禁止再嵌 `tabs`）。
5. **存量数据向后兼容**：`backend/internal/kdoc/kdoc.go` 的 `ValidateIntegrity` 保持不拦截历史已存储的 Revision/Publication，确保历史快照只读查看、回滚与发布制品读取零破坏。

### D2. 编辑器嵌套交互模型（任意深度内核 + 容器内局部入口 + 编辑期前置拦截）

1. **统一“当前选区最深块锚点”与“嵌套白名单查询”**：
   - 在 `@docfabric/kdoc-editor/core` 抽离纯逻辑模块 `nestingPolicy.ts`（零 DOM 依赖，可同时服务于当前现代块编辑器与后续传统富文本工具栏）：
     - `ancestorsAt($pos)` / `structuralContainerDepth($pos)`：读取当前光标所在祖先容器链与结构容器深度；
     - `canInsertBlockKindAt(state, pos, kind)`：统一判定给定插入位置是否允许插入目标块（同时叠加宿主 `restriction` 与 D1 三条嵌套规则）；
     - `sanitizeFragmentForContainer(fragment, $targetPos, schema)`：对粘贴、拖放、Snippet 展开、块转换产物执行确定性净化——遇到被禁止的嵌套 `table` 或 `tabs` 或超深容器时，自动展开其内部合法子块（文本/段落/列表等）而非静默丢内容或产生不可保存的 422 文档。
2. **容器内子块的新增、编辑与安全删除**：
   - **块轨（`+` 与 `[类型图标 + 6点]` 手柄）升级为“内外双轨共存、相对子块左缘悬浮”模型（参考飞书文档嵌套块交互）**：
     - 顶层容器继续保留外层块手柄（锚定在容器左上角：`details` 对齐 `<summary>` 行、`tabs` 对齐 `.kdoc-tabs-bar`、`table` 位于行列导轨外侧左上角），负责整块容器的移动、复制、删除与容器外添加块；
     - 当光标或悬停落在容器（`details`、`tab`、`callout`、`step`、`blockquote`、`tableCell`/`tableHeader`）内部子块时，在 `.editor-page` 悬浮层相对该**子块自身的左缘与首行中心**渲染同源的块手柄（空段落显示 `+`，非空子块显示 `[类型图标 + 6点]`），不挤压正文流、不被表格/容器 `overflow` 裁切；
     - 点击容器内 `+` 直接复用统一的 `BlockHandleMenu`（基础 6 列图标网格 + 常用列表），按 `canInsertBlockKindAt` 动态隐藏/过滤当前上下文非法项（如表格单元格内不显示「表格」、标签页内不显示「标签页」、深度 3 隐藏结构容器），菜单打开期间在目标空段落呈现轻量插入锚点高亮反馈。
     - 当内层手柄与外层手柄或表格左侧行圆点坐标接近时（如表格第 1 行第 1 列或引用首行），通过确定性避让规则（容器外手柄上提至左上角或在操作内层子块时让位）确保零重叠、可点击。
   - **安全删块与删表保底**：
     - 改造 `deleteBlockTransaction` 与 `removeTable`：支持删除任意深度的目标子块（不仅限顶层）；当删除目标导致任意 `block+` 容器（`doc`、`details`、`tab`、`callout`、`step`、`tableCell`、`tableHeader`、`blockquote`、`listItem`、`taskItem`）即将变空时，在**同一事务**内原位补回一个带新 `blockId` 的空 `paragraph` 并将光标落入其中，保证 `Cmd/Ctrl+Z` 一步完整撤销且绝不误删外层容器。
3. **编辑期粘贴 / 拖放 / 块转换协同防线**：
   - 粘贴（`clipboardPaste.ts` / `markdownPaste.ts`）、内部块拖放（`dragReorder.ts`）、Snippet 副本插入/分离（`snippetCopy.ts`）、块转换（`blockTransform.ts`）均经过 `nestingPolicy.ts` 校验或降级，避免作者在编辑期拼出保存时才报 `422` 的文档。

### D3. 浮层可见性隔离与双端样式作用域

1. **统一的 DOM 可见性守卫（`isElementInteractable`）**：
   - 所有依赖坐标扫描的编辑态浮层（`TableInsertGuide`、`TablePopToolbar`、块轨测量 `measureBlock`、图片/画板/代码块上下文工具条）必须统一通过可见性守卫判定目标节点是否真实可见：
     - 拒绝 `el.closest("details:not([open])")` 内的任何元素（排除 `<summary>` 自身）；
     - 拒绝处于非激活 `.kdoc-tab`（`getComputedStyle(el).display === "none"` 或 `rect.width === 0 && rect.height === 0` 或 `getClientRects().length === 0`）内的任何元素；
     - 折叠 `details` 或切换 `tabs` 时立即派发轻量同步事件（或触发 `selectionUpdate`/ResizeObserver 清理），把选区移出隐藏区域（若光标仍在隐藏容器内）并瞬间卸载所有指向隐藏子块的浮层。
2. **嵌套容器内表格导轨与控件布局适配**：
   - 当表格位于容器（`details`/`tabs`/`callout`/`steps`/`blockquote`/`listItem`）内时，`TableInsertGuide` 的左侧行圆点与顶部列圆点收缩至容器安全区或采用紧凑偏移，且 `z-index` 严格分层（块轨 < 表格导轨 < 表格/选区气泡 < 下拉/取色面板），避免遮挡 `details` summary、`tabs` 顶栏与外层块手柄。
   - 修复 `packages/kdoc-editor/src/core/styles.css` 与 `packages/kdoc-renderer/src/styles.css`、`tabsBehavior.ts` 中的后代选择器，全部收紧为直接子代（`:scope >` / `>`），确保容器嵌套在明暗双主题与读者端 5 套模板下均无样式串扰、无横向溢出（表格独立保留 `.kdoc-table-scroll` 滚动）。

### D4. 全格式导出与导入往返的嵌套对齐

1. **DOCX（`backend/internal/transfer/docx/`）**：
   - 引入显式可用宽度上下文 `availWidthTwips` 贯穿 `writeBlocks` / `writeBlock`（替代只靠 `indentTwips` 推算）：进入 `tableCell` 时传递单元格真实可用宽度 `tcWidth - cellMargin`，进入 `callout`/`details`/`tabs`/`steps` 时按各自内边距递减，确保单元格/容器内嵌的 `callout`、`codeBlock`、`image`、`drawingBlock`、`mathBlock` 等精确贴合容器宽度、不撑破单元格。
   - 保证每个 `<w:tc>` 末尾在写出子块后若最后元素是 `<w:tbl>` 则补齐必需的尾随 `<w:p/>`，消除 OOXML 结构损坏风险。
   - 导入侧（`docx/parse.go`）：若外部 Word 文档包含嵌套表格，解析为 KDoc 时确定性降级展平内层表格内容并记录已有降级告警，确保能顺利通过写时校验导入。
2. **Markdown（`backend/internal/transfer/markdown/`）**：
   - 导出侧：对嵌套在 `details`/`callout`/`blockquote` 内的 GFM 表格与代码块保证规范换行与块级分隔；对 `tableCell` 内多块内容（列表、代码块、图片、段落）做确定性可读序列化与管道符转义，避免破坏外层 GFM 表格行结构；Space MD ZIP 往返场景保留 `details` / `callout` / `tabs` 内嵌表格与图片的结构可读性。
   - 导入侧（`markdown/parse.go`）：对齐 `details`/`callout` 引用块内嵌表格、列表、代码块的解析，并对解析产出的任意超深/非法嵌套执行确定性归一化。
3. **Typst PDF（`backend/internal/transfer/typst/`）**：
   - 表格单元格内嵌套的 `heading` 降级为加粗段落样式（不输出真实 Typst `=` heading），防止表格内标题污染整本 PDF 的大纲目录（`outline()`）和章节编号。
   - 表格单元格及容器内嵌套的 `image`、`drawingBlock`、`mermaidBlock`、`callout`、`codeBlock`、`details` 使用安全自适应宽度（避免 `#df-figure` 在 `auto` 列宽单元格中触发布局异常），`#df-details`/`#df-tab`/`#df-callout` 内嵌跨页长表保证可正常分页编译且无溢出。
4. **EPUB & 共享渲染器（`backend/internal/transfer/epub/`、`packages/kdoc-renderer/`）**：
   - 保持 XHTML 与 Reader HTML 的结构对称，补齐容器内表格、图片、代码块、提示框、折叠块在 EPUB 与 5 套站点模板（明暗双主题）下的排版间距与无障碍语义。

---

## Consequences

- **正面收益**：彻底消除“能粘不能加、删表卡死、折叠 `details` 冒出表格 handler”等高频真实痛点；通过写时语义校验从源头杜绝嵌套表格/嵌套标签页与无限递归；四条导出链路与读者端全面对齐；同时沉淀出干净的 `nestingPolicy` 与深度感知命令层，为下一阶段 **传统富文本模式与可嵌入组件（P1）** 直接铺平道路。
- **代价与权衡**：
  - 写时校验新增 3 条规则意味着若历史草稿中已经包含手贴进去的 `table`-in-`table` / `tabs`-in-`tabs` / 深度 ≥ 4 结构容器，作者再次保存该草稿前需先由编辑器引导或手动调整结构（已批准的 Historical Revision 与已发布 Publication 通过 `ValidateIntegrity` 保持 100% 只读兼容与可回滚）。
  - 编辑器块轨从“单层顶层块”升级为“深度感知”，需要仔细处理鼠标移动命中优先级与键盘焦点的防抖和回归测试，避免破坏既有 215+ `kdoc-editor` 单测与拖拽排序体验。

---

## Alternatives Considered

1. **直接在 `packages/kdoc-schema/schema.json` 用多套 `$defs`（如 `blockNoTable`、`blockNoTabs`、`blockDepth2`…）在 JSON Schema 层表达组合约束**：被否决。组合爆炸（`2 × 2 × 3` 组近乎重复的 `oneOf` 分支）会使 `schema.json` 膨胀数倍、破坏 `kdoc-tiptap` 代码生成简洁性，且会连带让历史 `ValidateIntegrity` 拒绝存量快照。采用与 `P3-T032` 同源的三端写时语义层方案更清晰、零历史破坏。
2. **仅允许在 `details`/`tabs` 内嵌套，禁止在 `tableCell` 内嵌复杂块**：被用户明确否决。用户确认表格单元格需支持内嵌复杂块（列表、图片、代码块、提示框等），仅禁止 `table`-in-`table` 与 `tabs`-in-`tabs`。
3. **放弃容器内 `+` 入口，只靠 `/` 斜杠菜单插入**：被否决。非技术作者与鼠标流用户高度依赖可见的 `+` 按钮与块菜单（删除/复制/添加块），单靠 `/` 无法解决容器内子块的删除与操作痛点。

---

## Follow-ups

- 功能规格：[nested-container-blocks-spec.md](../design/nested-container-blocks-spec.md)
- 实施计划：[nested-container-blocks-plan.md](../plans/nested-container-blocks-plan.md)
- 实施批次：`P2-E28`（[P2-T127](../issues/phase-2/P2-T127.md)～[P2-T131](../issues/phase-2/P2-T131.md)）
- 后续衔接方向（P1，待 `P2-E28` 收口后另行立项）：传统富文本交互模式与可嵌入外部系统的通用输入组件（跨框架优先 / React 生态先落地、JSON + HTML 双向输出与降级回填、外部 URL / Base64 图片及统一外部资源处理接口规范）。

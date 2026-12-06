# 嵌套容器块交互闭环、规则约束与全链路导出 — 功能规格

- 状态：**Done（2026-12-06 `P2-T127`～`P2-T131` 全部 Done / `self_review_passed`，分支 `codex/nested-container-blocks` 已收口；证据 [`P2-T131.md`](../issues/evidence/P2-T131.md)）**
- 关联文档：[ADR-065](../adr/ADR-065-nested-container-blocks-authoring-and-export.md) · [实施计划](../plans/nested-container-blocks-plan.md) · [Phase 2 目录](../issues/phase-2/README.md#p2-e28) · [KDoc Editor 规范](kdoc-editor/spec.md)
- 适用范围：Document、Snippet、FAQ 三类编辑器（共享 `@docfabric/kdoc-editor`）、`@docfabric/kdoc-renderer`、Admin 预览、`site-renderer` 读者端、以及 Markdown / DOCX / Typst PDF / EPUB 四条导出链路与导入解析器。

---

## 1. 目标与核心问题定义

当前 KDoc V1 Schema 已允许容器块内嵌 `block+`，但作者在实际编校与导出中遇到以下明确痛点：

1. 容器内部（`details`、`tabs`、`callout`、`steps`、`blockquote`、`tableCell`/`tableHeader`）无法通过可视化 `+` 入口新增子块，只能手动粘贴；
2. 粘贴进去的复杂子块（尤其是 `details` 内的 `table`）难以选中、修改与删除，删掉容器内唯一子块可能引发异常或误删外层容器；
3. `details` 折叠后或 `tabs` 切换到其他标签页后，鼠标 hover 经过容器区域仍会弹出被隐藏表格的外置行列导轨与 `+` 辅助 handler；
4. 容器内表格与外层容器存在样式、边距、滚动与浮层定位冲突；
5. 缺少 `table`-in-`table`、`tabs`-in-`tabs` 与过深嵌套的明确边界，且复杂嵌套在 Markdown / DOCX / Typst PDF / EPUB 导出与往返导入中容易出现排版错位或结构损坏。

本规格定义完整的嵌套规则矩阵、交互体验、浮层可见性隔离、样式规范与多格式导出行为。

---

## 2. 容器嵌套合法性矩阵与三端写时校验

### 2.1 容器分类

| 分类 | 包含节点 | 是否计入结构嵌套深度 |
| :--- | :--- | :--- |
| **结构容器（`STRUCTURAL_CONTAINERS`）** | `details`、`tabs`（经 `tab`）、`table`（经 `tableRow`→`tableCell`/`tableHeader`）、`callout`、`steps`（经 `step`）、`blockquote` | **是**（上限 **3 层**） |
| **列表容器** | `bulletList`、`orderedList`、`taskList`（经 `listItem`/`taskItem`） | **否**（保持既有最多 8 级列表兼容） |
| **普通/原子子块** | `paragraph`、`heading`、`codeBlock`、`divider`、`image`、`attachment`、`mathBlock`、`mermaidBlock`、`drawingBlock`、`snippetRef`、`documentRef`、`apiRef`、`embed` | 否（叶节点/文本块） |

### 2.2 三条强约束规则

| 规则 | 错误码（`Issue.Code`） | 语义定义 | 典型正例 | 典型反例 |
| :--- | :--- | :--- | :--- | :--- |
| **R1：禁止嵌套表格** | `nested_table` | 任意 `table` 的后代（直接或间接）中不得出现 `table` | `details → table`、`tabs → tab → table`、`callout → table` | `table → tableCell → table`、`table → tableCell → details → table` |
| **R2：禁止嵌套标签页** | `nested_tabs` | 任意 `tabs` 的后代（直接或间接）中不得出现 `tabs` | `details → tabs`、`table → tableCell → tabs`（若未超深） | `tabs → tab → tabs`、`tabs → tab → callout → tabs` |
| **R3：结构容器深度上限 3** | `max_nesting_depth` | 结构容器祖先嵌套层数不得超过 3 层（顶层结构容器深度 = 1） | `details(1) → callout(2) → table(3) → list → paragraph` | `details(1) → tabs(2) → callout(3) → table(4)` |

> **说明**：
> - `tableCell` / `tableHeader` 明确允许嵌入除 `table` 外的合法复杂块（含段落、标题、列表、任务列表、代码块、引用、提示框、折叠块、步骤、标签页（外层不在 `tabs` 且总深度 ≤ 3 时）、图片、附件、公式、Mermaid、画板等）。
> - FAQ / Snippet 等宿主已有的 `EditorBlockRestriction`（例如 FAQ 不开放 `documentRef`、Snippet 不开放自身递归）与上述规则取**交集**。

### 2.3 三端同构校验与存量兼容

1. **三端一致**：`scripts/kdoc-validator.mjs`、`packages/kdoc-tiptap/src/index.ts`、`backend/internal/kdoc/kdoc.go`（`Validate` 方法）实现完全一致的错误路径（指向违规子容器的 JSON Pointer）、错误码与错误文案模板，并由 `packages/kdoc-schema/fixtures/cases.json` 锁定跨语言一致性。
2. **存量兼容**：`backend/internal/kdoc/kdoc.go` 的 `ValidateIntegrity` 不启用 R1～R3 阻断，保障历史 Revision、既有 Publication 快照与回滚零破坏。

---

## 3. 编辑器嵌套交互规范（`@docfabric/kdoc-editor`）

### 3.1 任意深度光标插入与动态菜单过滤

1. **统一插入锚点**：
   - 顶层块轨 `+` 保持作用于对应顶层块；
   - **容器内插入入口**、`/` 斜杠菜单以及命令 API（以及未来的传统顶部工具栏）统一以**当前选区所在最深块**（`selectionInsertAnchor`）为锚点，在同一父容器内原位替换空段落或在其后插入新块，绝不越级跳出到文档顶层。
   - 原子块（`image`、`attachment`、`divider`、`mathBlock`、`mermaidBlock`、`drawingBlock`、`snippetRef`、`documentRef`）插在容器末尾时，在**同一父容器内**自动追加同级空段落并将光标落入其中，确保作者能继续在容器内输入或插入下一块。
2. **上下文感知的菜单过滤**：
   - 所有插入菜单（容器内 `+`、`/` 斜杠菜单、表格内插入）统一调用 `canInsertBlockKindAt(state, anchorPos, kind)`：
     - 光标位于 `table` 内时：隐藏或禁用「表格」项（带简短提示或直接过滤，保持与既有 `restriction` 一致）；
     - 光标位于 `tabs` 内时：隐藏或禁用「标签页」项；
     - 当前结构容器深度已达 `3` 时：隐藏或禁用所有 6 类结构容器项（仍可自由插入文本、标题、列表、代码块、图片、公式、图表、画板等非结构容器块）。

### 3.2 容器内子块可视化操作入口（参考飞书“内外双轨共存 + 相对子块左缘悬浮 `+`”模型）

解决“+ 只出现在一级块，容器内无法直观新增/删改子块”的问题，且**不新造第二套交互语言**，完全复用既有块轨手柄与 `BlockHandleMenu`：

1. **内外双轨共存与定位坐标**：
   - **外层顶层容器手柄**（`[容器类型图标 + 6点]`）：固定锚定在顶层容器的左上外缘（`details` 对齐 `<summary>` 行、`tabs` 对齐 `.kdoc-tabs-bar`、`table` 锚定在行列导轨外侧左上角），用于拖拽、复制、删除整个容器或在容器外上下方添加顶层块。
   - **内层子块悬浮手柄**（空段落为 `+`，非空子块/原子块/嵌套表格为 `[子块类型图标 + 6点]`）：当鼠标悬停或键盘光标位于展开容器（`details`、`tab`、`callout`、`step`、`blockquote`、`tableCell`/`tableHeader`）内部子块时，在 `.editor-page` 顶层悬浮层内按该**子块自身的 `DOMRect`（左缘向左偏移 + 首行基线居中）**渲染，不占文档流宽度、不被 `.kdoc-table-scroll` 或容器边框裁切。
   - **防碰撞避让规则**：
     - 表格场景：表格外层 `[表格图标 + 6点]` 锚定在行列导轨左上角外侧（高于第 1 行内容线），内层单元格 `+` 位于当前单元格文本左缘外侧（如第 2～N 列自然浮于左侧相邻列边界之上，第 1 列避开行圆点/外层手柄不产生重叠）；
     - 其余容器（`callout`/`blockquote`/`details`/`tabs`/`steps`）：内层子块手柄相对子块左缘紧贴悬浮，若坐标与外层手柄包围盒存在交集，激活态优先展示当前聚焦/悬停的子块手柄并收起或上移外层手柄，确保两者永不叠压。
2. **复用统一 `BlockHandleMenu` 与插入锚点高亮反馈**：
   - 点击内层空段落 `+` 时，在 `+` 按钮旁（自动视口翻转，不被容器裁切）弹出**与顶层完全同源的 `BlockHandleMenu`**（基础 6 列图标网格 + 常用列表），菜单项经 `canInsertBlockKindAt` 动态过滤（例如在 `tableCell` 内自动隐藏「表格」、在 `tabs` 内自动隐藏「标签页」、在深度 3 自动隐藏 6 类结构容器）；
   - 菜单打开期间，`+` 按钮保持按下/激活态，并在当前目标空段落（如目标单元格内）渲染一层轻量视图高亮占位（类似浅蓝圆角高亮条，纯 ProseMirror Decoration 不写 KDoc），让作者明确感知新块将落入哪一个单元格/容器槽位；
   - 点击内层非空子块/嵌套表格/原子块的 `[类型图标 + 6点]` 手柄，弹出同源块菜单，支持：**在上方添加块、在下方添加块、转换为（受嵌套规则过滤）、复制当前子块、删除当前子块**。
3. **容器内快捷退出机制**：
   - 保持在容器末尾按 `Enter` / 方向键或在顶层块手柄选择「在下方添加」可顺畅离开容器继续写顶层正文。

### 3.3 安全删除与容器保底不变量

1. **任意深度删块（`deleteBlockTransaction`）**：
   - 删除目标块时检查其直接父节点（`doc`、`details`、`tab`、`callout`、`step`、`tableCell`、`tableHeader`、`blockquote`、`listItem`、`taskItem`）；
   - 若删除后该父容器子块数量将变为 `0`，在同一 ProseMirror Transaction 内原位插入一个新的空 `paragraph`（分配新 `blockId`），并将光标置入该空段落内；
   - 绝不因删掉容器内唯一子块而连带删掉外层 `details`/`tab`/`callout`/`tableCell`。
2. **容器内删表（`removeTable`）**：
   - 无论通过表格气泡工具栏「删除整个表格」还是通过容器内子块菜单删除嵌套表格，均走与 `deleteBlockTransaction` 一致的单事务保底逻辑：若表格是 `details`/`tab`/`callout`/`step` 内唯一子块，删除表格后在容器内保留一个空段落并聚焦，且 `Cmd/Ctrl+Z` 一次撤销即可完整还原整张表格。
3. **粘贴、拖放与转换防线**：
   - **粘贴 / 拖放**：在 `table` 内粘贴包含 `table` 的内容、或在 `tabs` 内粘贴包含 `tabs` 的内容、或粘贴导致深度 > 3 时，自动解包/展平违规容器保留内部合法文本/子块，不阻断粘贴且产出 100% 可保存的合法 KDoc。
   - **块转换（`blockTransform`）**：当当前块已在深度 3 时，禁止转换为 `blockquote` / `callout` 等新增结构容器（菜单禁用 + 事务守卫）。
   - **内部块拖拽（`dragReorder`）**：保持顶层块拖拽语义清晰，禁止把包含 `table` 的块拖入另一个 `table` 内部、或把包含 `tabs` 的块拖入另一个 `tabs` 内部、或拖放导致深度 > 3。

---

## 4. 浮层可见性隔离与样式规范

### 4.1 可见性守卫不变量（根治折叠态 handler 泄露）

1. **隐藏祖先判定**：
   - `TableInsertGuide`、`TablePopToolbar`、图片缩放/菜单、代码块工具栏、局部块手柄在命中检测与渲染定位前，必须先通过共享函数 `isDomNodeVisibleInEditor(node, editorRoot)`：
     - 节点必须已挂载且在 `editorRoot` 内；
     - 不得位于任何折叠态 `details:not([open])` 的正文区（`.kdoc-details-body`）内；
     - 不得位于任何未激活 `.kdoc-tab` 或 `[hidden]` / `display: none` / `visibility: hidden` 祖先内；
     - 节点自身 `getBoundingClientRect()` 必须满足 `width > 0 && height > 0`。
2. **折叠与切页即时清理**：
   - `DetailsNodeView` 折叠（`open: true → false`）时，若当前选区或焦点落在该 `details` 内部，主动把选区收拢/移出该折叠块，并派发自定义视图同步事件，通知 `TableInsertGuide` / `TablePopToolbar` / 局部块手柄**同步清零卸载**，不残留上一帧浮层。
   - `TabsNodeView` 切换页签时同理：立即清理上一页签内任何已激活的表格导轨、选区气泡与局部手柄，并将选区安全切入新激活页签开头。

### 4.2 嵌套样式与布局治理（编辑器 + 共享渲染器 + 读者端）

1. **表格嵌入容器内的空间适配**：
   - 容器内（`.kdoc-details-body`、`.kdoc-tab-body`、`.kdoc-callout-body`、`.kdoc-step-body`、`blockquote`）中的表格保留 `.kdoc-table-scroll` 独立横向滚动；
   - 当表格在容器内时，为其预留顶部/左侧轻量导轨呼吸空间（或使用容器内紧凑偏移），确保 `TableInsertGuide` 的行列选择条与 `+` 圆点完整可见、可点击，不压住 `<summary>`、`.kdoc-tabs-bar` 或外层块手柄。
2. **选择器作用域收紧**：
   - `packages/kdoc-editor/src/core/styles.css` 与 `packages/kdoc-renderer/src/styles.css` 中 Tabs 显隐规则改用直接子代选择器（`.kdoc-tabs[data-kdoc-tabs-active="N"] > .kdoc-tabs-panels > .kdoc-tab:nth-child(...)`）；
   - `packages/kdoc-renderer/src/tabsBehavior.ts` 改为 `:scope > .kdoc-tabs-bar` 与 `:scope > .kdoc-tabs-panels`。
3. **表格单元格内嵌复杂块排版**：
   - `td`/`th` 内的 `p`、列表、`codeBlock`、`callout`、`details`、`image`、`drawingBlock` 采用紧凑垂直间距（首子块 `margin-top: 0`、末子块 `margin-bottom: 0`），图片/画板设置 `max-width: 100%; height: auto`，避免撑爆列宽或产生多余空白行。
4. **明暗主题与无障碍**：
   - 在 `1440×900` 与 `390×844`、明暗双主题及读者端 5 套站点模板下零横向溢出、`@axe-core/playwright` 0 critical/serious。

---

## 5. 全格式导出与往返导入嵌套规范

覆盖组合重点：`details / tabs / callout / steps / blockquote / listItem` 内嵌 `table / codeBlock / image / drawingBlock / mathBlock / list`，以及 `tableCell / tableHeader` 内嵌 `list / codeBlock / image / callout / details / heading / mathBlock`。

| 导出/导入链路 | 核心要求与修复点 |
| :--- | :--- |
| **DOCX 导出** (`backend/internal/transfer/docx/writer.go`) | 1. 传递显式 `availWidthTwips` 给所有子块，使 `tableCell`/`callout`/`details`/`tabs`/`steps` 内嵌的 `callout`、`codeBlock`、`image`、`drawingBlock`、`table` 宽度严格受限于父容器可用宽，不撑破单元格或页面边距；<br>2. 每个 `<w:tc>` 结束前若最后子块产出 `<w:tbl>`（如单元格内 `callout`/`codeBlock`）确保存在尾随 `<w:p/>`，严格符合 OOXML Schema；<br>3. `details`/`tabs`/`steps` 内嵌套 `table` 正确应用 `<w:tblInd>` 与列宽缩放。 |
| **DOCX 导入** (`backend/internal/transfer/docx/parse.go`) | 外部 Word 含嵌套表格时确定性展平内层表格内容并追加降级告警，不产出违反 R1 的 KDoc。 |
| **Typst PDF 导出** (`backend/internal/transfer/typst/`) | 1. `tableCell` 内的 `heading` 渲染为强调样式文本块（不发 `=` 真实标题），避免污染 PDF 目录与编号；<br>2. `tableCell` / 容器内的图片、画板、Mermaid 与公式采用安全自适应盒模型，避免在 `auto` 列宽下触发布局异常；<br>3. `details` / `tabs` / `callout` 内嵌跨页多行表格可正常分页编译通过（离线 `typst` 实测验证）。 |
| **Markdown 导出与往返** (`backend/internal/transfer/markdown/`) | 1. `details` / `callout` 内嵌表格、围栏代码块、多段列表时，正确处理引用前缀与空行边界，保证导出 Markdown 清晰可读且 `markdown/parse.go` 往返解析不丢失表格/代码块结构；<br>2. `tableCell` 内嵌多块（列表/代码/图片/提示框）确定性序列化并转义 `\|`，不破坏外层 GFM 表格列数；<br>3. `markdown/parse.go` 解析结果经嵌套规则归一化，防产生非法自嵌套或超深结构。 |
| **EPUB & Reader HTML** (`backend/internal/transfer/epub/` & `packages/kdoc-renderer/`) | 1. EPUB XHTML 与 CSS 补齐 `.df-details table`、`.df-tabs table`、`td .df-callout`、`td pre`、`td img` 紧凑样式与安全宽度；<br>2. `kdoc-renderer` 与 `site-renderer` 5 套模板完整渲染所有合法嵌套组合且目录/锚点/摘录/灯箱无回归。 |

---

## 6. 非目标（Out of Scope）

1. **不新增 OpenAPI 操作、不修改数据库迁移**：保持 OpenAPI `0.95.0`（266 操作）与迁移 `0002`（140 表）不变。
2. **不提前实现传统富文本模式与跨框架可嵌入组件**：该方向为下一阶段（P1）独立批次，但本批次在 `@docfabric/kdoc-editor/core` 沉淀的 `nestingPolicy`、任意深度插入/删块命令与可见性守卫将保持纯逻辑与 UI 解耦，供 P1 直接复用。
3. **不涉及 Yjs 实时协同（`P9-E01`）**。
4. **不改变既有 52 原型布局、编校审核状态机、权限矩阵或 Publication 不可变冻结语义**。

# ADR-067: 列表三级循环与重排、标题多级编号共存、分栏布局块及 WPS 导入链接修复

- Status: Accepted (2026-12-09 立项基线，随 `P2-E31` 落地)
- Date: 2026-12-09
- Related: [ADR-010](ADR-010-kdoc-domain-document-model.md) · [ADR-061](ADR-061-document-import-export-and-typst-publishing.md) · [ADR-065](ADR-065-nested-container-blocks-authoring-and-export.md) · [ADR-066](ADR-066-classic-editor-embeddable-components-and-standalone-diff.md)
- Plan: [docs/plans/editor-numbering-columns-and-wps-import-plan.md](../plans/editor-numbering-columns-and-wps-import-plan.md)
- Epic: [`P2-E31`](../issues/phase-2/README.md#p2-e31)（`P2-T144`～`P2-T149`）

## Context

在富文档编校与 Word 迁移场景中存在四类紧迫诉求：

1. **WPS `.docx` 超链接导入静默丢失**：实测用户提供的 WPS 导出样本 `Word导入导出测试.docx` 确认，WPS 在正文中并非总使用 `<w:hyperlink r:id="...">` + `document.xml.rels`，而是大量生成 OOXML 复杂域序列（`<w:fldChar w:fldCharType="begin"/>` → `<w:instrText> HYPERLINK "https://..." </w:instrText>` → `<w:fldChar w:fldCharType="separate"/>` → 多个可含 `<w:bookmarkStart/>` 的文本 run → `<w:fldChar w:fldCharType="end"/>`），并且使用数字型字符样式 ID（如 `styleId="11"` 对应 `FollowedHyperlink`、`styleId="12"` 对应 `Hyperlink`）。现有 `.docx` 解析器忽略 `fldChar`/`instrText`/`fldSimple` 且仅识别 `styleId == "Hyperlink"`，导致链接丢失或残留多余紫字/下划线 mark。
2. **有序列表任意项重排与列表三级循环样式**：
   - 有序列表需支持点击列表项前方数字弹出菜单，执行「开始新列表（重置为 1）」或「修改编号值（自定义正整数）」，例如将 `1,2,3,4` 的第 3 项改为 `1` 后变为 `1,2,1,2,3...`；
   - 嵌套列表需呈现规范的 **3 层循环**标记：有序列表按 `1. → a. → i. → 1.`（阿拉伯数字 → 小写字母 → 小写罗马数字）循环；无序列表按 `实心圆点 (disc) → 空心圆点 (circle) → 实心方块 (square) → 实心圆点` 循环。
3. **标题（Heading）与有序列表共存及多级自动编号与重排**：
   - 标题本身具有层级关系，用户需要为标题开启自动层级编号（一级 `1, 2, 3...`、二级 `1.1, 1.2, ..., 2.1, 2.2...`、三级 `1.1.1, 1.1.2...` 等），且允许对标题序号执行类似有序列表的自定义起始值与重排，同时不破坏 Heading 的块级结构、TOC 提取、块链接与搜索分块语义。
4. **横向一维分栏容器块**：
   - 既有 KDoc 块均只能纵向堆叠；需要一种类似 `table` 但纯横向一维的容器块，支持将多个异构块（例如两张表格、三张图片、图文并排）放置在同一行，同时兼顾嵌套边界、移动端响应式与全格式导出。

## Decisions

### D1. WPS `.docx` 链接解析补全（零 Schema 变更）

- 在 `backend/internal/transfer/docx/parse.go` 的段落行内流解析器引入支持嵌套的 OOXML 域状态机（`begin` → 收集拼接 `instrText` → `separate` → 带活动 `linkHref` 渲染结果 run → `end`），解析 `HYPERLINK` 指令（支持引号/无引号 URL、`\l` 锚点开关及 `\o`/`\t`/`\n` 等开关）。
- 补齐 `<w:fldSimple w:instr="...">` 支持；将 `<w:hyperlink>` 改为递归行内解析以兼容嵌套 `<w:smartTag>`/`<w:sdt>`/`<w:ins>`，并正确合并 `r:id` + `w:anchor` 及优先读取关系命名空间 `r:id`。
- `styles_parse.go` 在 `inHyperlink == true` 时同时按 `style.ID` 与 `style.Name` 匹配 `Hyperlink` / `FollowedHyperlink`，避免导入后出现冗余紫色/下划线行内 mark。
- 新增安全 URL 规范化（去首尾空白、协议小写、`www.` 补 `https://`、非法空格编码），仍严格通过 `transfer.IsSafeKDocLinkHref` 校验，阻断危险协议并保留 `ImportWarning`。

### D2. 有序列表重排复用 `orderedList.attrs.start` + 3 层循环样式（零 Schema 变更）

- **不新增列表节点或私有编号属性**：直接复用 KDoc V1 既有的 `orderedList.attrs.start`（`integer >= 1`）。
  - 对首项修改编号：原地更新 `orderedList.attrs.start`；
  - 对非首项点击「开始新列表」或「修改编号值 N」：在单事务中将该 `orderedList` 拆分为两个相邻 `orderedList`（前半段保持原 `id`/`start`，后半段新建 `id` 且 `start = 1` 或 `N`，所有 `listItem` 保留原 `id`）；
  - 当首项紧邻前置同级 `orderedList` 时，菜单提供「继续上一列表编号」一键合并回前列表。
- **3 层循环编号/符号规则**：
  - 有序列表按 `orderedDepth % 3`：`0 → decimal (1.)`，`1 → lower-alpha (a.)`，`2 → lower-roman (i.)`；
  - 无序列表按 `bulletDepth % 3`：`0 → disc (•)`，`1 → circle (◦)`，`2 → square (▪)`；
  - 编辑态为有序列表项提供可点击的 `contenteditable="false"` 编号槽（按当前层级与 `start + index` 精确渲染 `1.` / `a.` / `i.`，并严格不写 PM 管理的 `contentDOM` 属性），渲染器/读者端通过纯语义 HTML + CSS 循环选择器实现 100% 视觉同源。

### D3. Heading 多级编号采用 `heading.attrs` 可选扩展（向后兼容 KDoc V1）

- 不把标题塞进嵌套 `orderedList` 包裹全文（避免破坏顶层块拖拽、嵌套深度限制与 `backend/internal/search/chunker.go` 按顶层 `heading` 分块）。
- 在 `packages/kdoc-schema/schema.json` 的 `heading.attrs` 新增两个可选字段（缺省即省略，旧文档 100% 兼容）：
  - `numbering`（`boolean`）：保存边界仅 `true` 时写入，表示该标题启用多级编号；
  - `numberingStart`（`integer`, `minimum: 1`, `maximum: 9007199254740991`）：可选，覆盖该标题所在层级的当前计数值（如设为 `1` 重新开始或设为 `N` 自定义编号，后续同级顺延、下级重新从 `.1` 起算）。
- **全端统一编号算法**（纯函数，共享于 `kdoc-renderer`、`kdoc-editor`、TOC、`site-renderer`、`kdoc-diff` 与 Go 导出端）：
  - 按文档顺序维护 6 级计数器 `counters[0..5]`；仅 `numbering === true` 的标题参与计数与展示；
  - 遇到 `level = L` 且 `numbering === true`：若存在 `numberingStart`，置 `counters[L-1] = numberingStart`，否则 `counters[L-1] += 1`；重置 `counters[L..5] = 0`；上级尚未计数时补 `1`，拼接输出 `1`、`1.1`、`1.1.1`（无尾点）。
- **Heading 与有序列表共存交互**：
  - 光标在 `heading` 时点击工具栏「有序列表」或行首输入 `1. ` / `N. `，切换 `heading.attrs.numbering = true`（若输入 `N > 1` 同步设置 `numberingStart: N`），保留标题语义而非降级为普通列表；
  - 单行 `orderedList` 转为 `heading-1..4` 或在列表项行首输入 `# `，转为 `heading` 并自动开启 `numbering: true`；
  - 编辑态点击标题编号弹出与有序列表同构的下拉菜单：「重新开始编号（设为 1）」「修改编号值」「恢复自动续编」「取消标题编号」。

### D4. 新增横向一维分栏容器块 `columns` / `column`（向后兼容 KDoc V1）

- 在 `packages/kdoc-schema/schema.json` 新增：
  - `columns`（加入 `$defs.block.oneOf`）：`type: "columns"`, `id`, 可选 `attrs: { gap?: integer (0..64) }`, `content`: `column[]`（`minItems: 2`, `maxItems: 6`）；
  - `column`（内部子容器，不进入顶层 `block.oneOf`）：`type: "column"`, `id`, 可选 `attrs: { width?: integer (10..90) }`（百分比权重，省略为等宽）, `content`: `block[]`（`minItems: 1`）。
- 同步在 Go/TS 共享 Schema 校验器（`backend/internal/kdoc/kdoc.go`、`scripts/kdoc-validator.mjs`）补齐 `maxItems` 关键字支持（保持两端子集与错误消息逐字符一致）。
- **嵌套写时语义规则（扩展 ADR-065）**：
  - 将 `columns` 纳入 `STRUCTURAL_CONTAINERS`（计入最大 3 层嵌套深度）；
  - 禁止 `columns` 嵌套在 `columns` 内部（`nested_columns`）；
  - 禁止 `columns` 嵌套在 `table` 单元格内部（`columns_in_table` 或统一纳入写时嵌套规则，避免表格内多栏排版崩坏）；
  - **允许 `columns` 内嵌 `table`、`image`、`codeBlock`、列表、Callout 等合法块**（直接满足两张表格并排、三张图片并排等核心场景）；
  - `ValidateIntegrity` 继续排除写时嵌套约束以保护历史快照只读兼容。
- **响应与导出降级**：
  - 桌面端 CSS Grid 按列宽比例横向排列，每列设置 `min-width: 0` 防止宽表/大图撑破；窄屏（`<= 720px`）自动折行为单列纵向堆叠；
  - 导出对齐：DOCX 映射为无边框单行多列表格（按列宽占比分配 twips）、Typst 映射为 `#grid(columns: (...))`、EPUB 输出响应式多栏 XHTML、Markdown 使用 `:::columns` / `:::column` 容器语法并支持往返解析。

## Consequences

- **零数据库迁移、零 OpenAPI 路径增删**：`api/openapi.yaml` 仅因重新内联更新后的 `packages/kdoc-schema/schema.json` 产生确定性 Schema 定义更新（经 `pnpm codegen` 与 `kdoc-tiptap-codegen` 同步），数据库表结构、既有 REST 操作及 Publication V3 封套无需破坏性迁移。
- **向后兼容**：既有无 `numbering` 的 `heading` 与无 `columns` 的文档字节级兼容；历史快照、搜索索引与回滚不受影响。
- **需要同步的范围明确**：Schema/Validator（Go+TS）、`kdoc-tiptap`、`kdoc-renderer`（含 HTML Codec）、`kdoc-editor`（块式+传统两套壳）、`site-renderer`、`kdoc-diff`、`transfer/{docx,typst,epub,markdown}`、`backend/internal/ai/` 均纳入 `P2-E31` 的 6 个 Issue 闭环覆盖，无孤立死角。

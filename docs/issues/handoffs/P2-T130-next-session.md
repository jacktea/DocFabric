# Next Session Handoff — P2-T130

- **目标任务**：[P2-T130 — 全格式导出（DOCX / Typst PDF / Markdown / EPUB）与往返导入嵌套对齐](../phase-2/P2-T130.md)
- **所属 Epic**：`P2-E28`（[Phase 2 README](../phase-2/README.md#p2-e28)）
- **当前状态**：`Ready`（前置依赖 `P2-T127` 已 `Done` / `self_review_passed`；`P2-T128`、`P2-T129` 均已 `Done` / `self_review_passed`；工作分支 `codex/nested-container-blocks`，本地提交未 push）
- **参考契约与设计**：
  - [ADR-065 §D4](../../adr/ADR-065-nested-container-blocks-authoring-and-export.md)
  - [nested-container-blocks-spec.md §5](../../design/nested-container-blocks-spec.md)
  - [nested-container-blocks-plan.md §2、§4](../../plans/nested-container-blocks-plan.md)
  - 既有导出基线：[ADR-061](../../adr/ADR-061-document-import-export-and-typst-publishing.md) · [ADR-064 §D5](../../adr/ADR-064-drawing-board-block.md)

## 1. 当前进度摘要

- `P2-T127`（已 Done）：`packages/kdoc-schema/fixtures/` 127 项共享正反矩阵与 TS/Tiptap/Go 三端写时嵌套校验闭环（[P2-T127 证据](../evidence/P2-T127.md)）。
- `P2-T128`（已 Done）：`@docfabric/kdoc-editor` 零 DOM `nestingPolicy.ts`、任意深度插删与保底删表单步撤销、容器内双轨 `+`/手柄组件 `NestedBlockHandles.tsx` 与视图锚点高亮（[P2-T128 证据](../evidence/P2-T128.md)）。
- `P2-T129`（刚完成）：统一 DOM 可见性守卫 `domVisibility.ts`、`TableInsertGuide` / `TablePopToolbar` / `DetailsNodeView` / `TabsNodeView` 折叠与切页即时清理、容器内表格与内层 `+`/外置手柄防碰撞、`kdoc-editor`/`kdoc-renderer`/`site-renderer` 直接子代 Tabs 作用域、`.kdoc-table-scroll` 键盘可聚焦（`tabindex="0"`）及全包单测 + Playwright 28 组全矩阵（5 模板 × 明暗 × 1440/390）验证通过（[P2-T129 证据](../evidence/P2-T129.md)）。

## 2. P2-T130 代码与契约锚点

- **写时嵌套约束权威参考（Go 侧，只读复用）**：
  - `backend/internal/kdoc/`（`P2-T127` 已落地的写时嵌套校验与深度上限 3 / 禁止嵌套表与嵌套标签页逻辑，供导入归一化复用确保产出 KDoc 100% 通过 `kdoc.Validate`）。
- **DOCX 导出与导入（`backend/internal/transfer/docx/`）**：
  - `writer.go`：引入可用宽度上下文 `availWidthTwips`（`tableCell` 扣除单元格边距，`callout`/`details`/`tabs`/`steps`/`blockquote` 扣除各自边距），防止单元/容器内 `callout`/`codeBlock`/`image`/`drawingBlock`/`mathBlock`/`table` 撑破父容器；校验 `<w:tc>` 结尾，不得以 `<w:tbl>` 直接收尾（必要时补 `<w:p/>`）。
  - `parse.go`、`styles_parse.go`、`parse_test.go`、`docx_test.go`：导入外部 `.docx` 遇到 Word 嵌套表或超深容器时确定性展平内层结构保留文本/图片并记录既有降级告警。
- **Typst PDF 导出（`backend/internal/transfer/typst/`）**：
  - `generator.go`、`template.typ`、`typst_test.go`：增加 `inTableCell` / 容器嵌套深度上下文——`tableCell` 内 `heading` 渲染为强调样式文本而不输出原生 `=` 标题（防污染 `outline()` 目录与编号）；安全适配单元/容器内 `image`/`drawingBlock`/`mermaidBlock`/`mathBlock` 宽度；验证 `#df-details`/`#df-tab`/`#df-callout`/`#df-step` 内跨页长表分页与离线 `docfabric-worker` 镜像（`--network none`）真实编译。
- **Markdown 导出与往返解析（`backend/internal/transfer/markdown/`）**：
  - `export.go`、`parse.go`、`zip.go`、`zip_parse.go`、`markdown_test.go`、`parse_test.go`：对齐 `details`/`callout`/`blockquote`/`steps`/`tabs` 内嵌 `table`/`codeBlock`/`image`/`list` 的块分隔、前缀与管道符转义，往返导入（含 Space MD ZIP）执行嵌套规则归一化以通过 `kdoc.Validate`。
- **EPUB 导出（`backend/internal/transfer/epub/`）**：
  - `xhtml.go`、`css.go`、`epub_test.go`：补齐 `.df-details table`、`.df-tabs table`、`td .df-callout`、`td pre`、`td img`、`td .df-details` 紧凑样式、宽度限制与合法 XHTML 断言。

## 3. 非目标边界（Non-goals）

- 不修改 OpenAPI 契约、数据库迁移或导入导出 HTTP 接口路径。
- 不修改 `@docfabric/kdoc-editor` 前端交互（已完成于 [P2-T128](../phase-2/P2-T128.md) / [P2-T129](../phase-2/P2-T129.md)）。
- 全栈联合验收与读者端容器联合测试归 [P2-T131](../phase-2/P2-T131.md)。
- 不要 push 远程或擅自开工 `P2-T131`。

## 4. 下一会话启动提示词（可直接复制）

```text
请按 AGENTS.md 与 docs/README.md 的分层阅读协议，认领并完成 P2-T130（全格式导出 DOCX / Typst PDF / Markdown / EPUB 与往返导入嵌套对齐）。

参考起点：
- 交接文件：docs/issues/handoffs/P2-T130-next-session.md
- 目标 Issue：docs/issues/phase-2/P2-T130.md
- 架构与规格：docs/adr/ADR-065-nested-container-blocks-authoring-and-export.md §D4、docs/design/nested-container-blocks-spec.md §5、docs/plans/nested-container-blocks-plan.md §2 & §4

执行要求：
1. 继续在本地分支 codex/nested-container-blocks 上工作（不要 push）。
2. 在 backend/internal/transfer/docx/（writer.go 与 parse.go）落地 availWidthTwips 可用宽度上下文、<w:tc> 尾节点 <w:p/> 守卫与导入嵌套表确定性展平归一化，确保所有导出符合 OOXML 规范、所有导入通过 kdoc.Validate。
3. 在 backend/internal/transfer/typst/（generator.go 与 template.typ）补齐 inTableCell / 容器深度上下文，禁止表格单元格标题污染 outline() 目录，确保单元格与容器内图表安全排版及跨页长表可分页编译。
4. 对齐 backend/internal/transfer/markdown/ 嵌套块导出前缀/转义与往返解析（含 Space MD ZIP 归一化），以及 backend/internal/transfer/epub/（xhtml.go / css.go）容器嵌套样式与合法 XHTML 断言。
5. 构造共享跨格式嵌套矩阵单测并在离线 docfabric-worker 容器镜像（--network none）下实测真实 Typst PDF 编译，运行 Go 工具链（PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH" GOTOOLCHAIN=local）：go test -v ./internal/transfer/... ./internal/kdoc/...、pnpm worker:smoke 及根级 pnpm validate-contracts && pnpm codegen:check && pnpm lint && pnpm test && pnpm build；自审并更新 P2-T130 Execution Record、evidence/P2-T130.md、registry.json、STATUS.md 快照，将 P2-T131 标为 Ready 并生成 P2-T131 交接文件后本地提交（不自动开工 P2-T131）。
```

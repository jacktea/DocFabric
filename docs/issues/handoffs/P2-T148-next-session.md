# Next Session Handoff — P2-T148

## 1. 当前进度摘要

- 分支：`codex/editor-numbering-columns-wps`（不自动 push）。
- `P2-T144`（WPS `.docx` 复杂域/简单域超链接解析与样式去冗余）、`P2-T145`（KDoc V1 契约扩展、`kdoc-tiptap` codegen 与 Go/TS 校验器）、`P2-T146`（列表 3 层循环与点击重排 + Heading 多级编号与重排 + 双端 TOC 同步）与 `P2-T147`（分栏容器块 `columns`/`column` 编辑器交互、`ColumnsNodeView` 拖拽调宽、`ColumnPopToolbar` 与双端 CSS Grid 响应式渲染）均已 **`Done` / `self_review_passed`**。
- 下一步唯一候选任务为 **`P2-T148`**（列表/标题编号与分栏块全链路同步：HTML Codec、Diff、AI 转换与四格式导入导出），现已转为 **`Ready`** 待用户授权启动（参见 [`docs/issues/phase-2/P2-T148.md`](../phase-2/P2-T148.md)）。

## 2. 关键代码与契约锚点

- 契约与冻结决断：[`docs/adr/ADR-067-heading-numbering-list-cycles-and-columns-block.md`](../adr/ADR-067-heading-numbering-list-cycles-and-columns-block.md) §D2～§D4、[`docs/plans/editor-numbering-columns-and-wps-import-plan.md`](../plans/editor-numbering-columns-and-wps-import-plan.md) §3。
- `packages/kdoc-renderer`：
  - `src/render.ts`（已输出 `.kdoc-heading-number`、`data-heading-numbering`/`start` 及 `.kdoc-columns` / `.kdoc-column` + `data-gap` / `data-column-width`）
  - 待完善：`src/nestingNormalize.ts`（同步 `nested_columns`、`columns_in_table`、深度及孤立 `column` 展平）与 `src/htmlCodec.ts`（支持 `.kdoc-columns` / `.kdoc-column` 与带编号 `heading` 双向往返，剥离 `.kdoc-heading-number` 装饰 `<span>`）。
- `packages/kdoc-diff`：
  - 待完善：`src/core/{diff.ts,diffRender.ts,kdocToMarkdown.ts}`（`columns`/`column` 递归块对比/渲染、`:::columns`/`:::column` Markdown 序列化、`heading` `numbering`/`numberingStart` 属性 diff、3 层循环列表样式）；注意任何对 `kdoc-diff/styles.css` 或 `kdoc-renderer/styles.css` 的改动都必须保持 `packages/kdoc-diff/src/web-component/shadowCss.ts` 同步并执行 `pnpm --filter @docfabric/kdoc-diff build && test`。
- `backend/internal/transfer/` & `backend/internal/ai/` & `backend/internal/search/`：
  - `backend/internal/transfer/nesting_normalize.go`、共享标题多级编号函数（与 TS `computeHeadingNumbers` 逐条一致）、`docx/{writer.go,styles.go}`、`typst/{generator.go,template.typ}`、`epub/xhtml.go`、`markdown/{export.go,parse.go}`；
  - `backend/internal/ai/{kdoc_conv.go,kdoc_translate.go,kdoc_stream.go}` 与 `backend/internal/search/{text.go,search_test.go}`。

## 3. 边界与注意事项

- **非目标**：不修改 KDoc Schema、OpenAPI 或数据库迁移（已在 `P2-T145` 锁定）；不做端到端真实栈联合验收（归 `P2-T149`）。
- 执行 Go 命令与根级 `pnpm lint && pnpm test && pnpm build` 前请确保 `PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH"`。
- 只基于本仓库真实执行结果更新 Execution Record、`evidence/P2-T148.md`、`registry.json` 与 `STATUS.md` 快照，不自动 push。

## 4. 下一会话可直接复制的启动提示词

```text
请按 AGENTS.md 与 docs/README.md 的分层阅读协议，在分支 codex/editor-numbering-columns-wps 上认领并完成 P2-T148（列表/标题编号与分栏块全链路同步：HTML Codec、Diff、AI 转换与四格式导入导出）。

参考起点：
- 交接文件：docs/issues/handoffs/P2-T148-next-session.md
- 目标 Issue：docs/issues/phase-2/P2-T148.md
- 架构决策与计划：docs/adr/ADR-067-heading-numbering-list-cycles-and-columns-block.md（§D2～§D4）与 docs/plans/editor-numbering-columns-and-wps-import-plan.md（§3）

执行要求：
1. 检查当前 git 状态并确认位于 codex/editor-numbering-columns-wps 分支（保留工作区已有变更，不自动 push）。
2. 在 packages/kdoc-renderer/src/{nestingNormalize.ts,htmlCodec.ts} 补齐 columns/column 与带编号 heading 的嵌套规范化与双向 HTML↔KDoc 无损解析，并补充单测。
3. 在 packages/kdoc-diff/src/core/{diff.ts,diffRender.ts,kdocToMarkdown.ts} 支持 columns/column 递归对比与 :::columns Markdown 序列化、heading 编号属性展示与 3 层循环列表样式，并补充单测。
4. 在 backend/internal/transfer/（nesting_normalize.go、共享 Go 多级标题编号助手、docx/typst/epub/markdown 导出与 Markdown 导入解析）及 backend/internal/ai/（kdoc_conv/kdoc_translate/kdoc_stream）、backend/internal/search/ 完成对称同步与完整表驱动单元测试。
5. 严禁改动 KDoc Schema、OpenAPI 或数据库迁移；也不在此任务做真实全栈 E2E（归 P2-T149）。
6. 运行 pnpm --filter @docfabric/kdoc-renderer test && pnpm --filter @docfabric/kdoc-diff test、(cd backend && PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH" go test -v ./internal/transfer/... ./internal/ai/... ./internal/search/...) 以及根级 PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH" pnpm validate-contracts && pnpm codegen:check && pnpm lint && pnpm test && pnpm build（全 exit 0）；完成自审并更新 Execution Record、evidence/P2-T148.md、registry.json、phase-2/README.md、DEPENDENCIES.md、STATUS.md 快照、P2-T149 Ready 与交接文件后提交本地代码（不自动 push）。
```

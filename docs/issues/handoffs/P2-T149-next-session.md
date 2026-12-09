# P2-T149 Next Session Handoff — `P2-E31` 全闭环联合验收与批次收口

- 任务：[`P2-T149`](../phase-2/P2-T149.md)（Epic `P2-E31` 第六项 / 收口项）
- 上游依赖：[`P2-T148`](../phase-2/P2-T148.md) 已 **`Done` / `self_review_passed`**（[证据](../evidence/P2-T148.md)）；`P2-T144`～`P2-T148` 全部 `Done`
- 目标分支：`codex/editor-numbering-columns-wps`（继续在该分支开发验证，不自动 push）
- 前置环境提示：Go 1.25.5 位于 `/Users/xiaogang/sdk/go1.25.5/bin`，执行 Go / 根门禁时需前置 `PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH"`；本地 Typst 可用（`/opt/homebrew/bin/typst`）

## 1. 当前进度摘要

1. **`P2-T144`**：WPS `.docx` 复杂域（`w:fldChar` + `w:instrText`）/ 简单域（`w:fldSimple`）超链接解析与 `FollowedHyperlink` 样式去冗余修复已落地。
2. **`P2-T145`**：KDoc V1 Schema 扩展 `heading.attrs.{numbering,numberingStart}` 与 `columns`/`column` 分栏块，Go/TS 校验器与 codegen 已冻结（零 OpenAPI 路径变更、零 DB 迁移）。
3. **`P2-T146`**：编辑器及双端渲染实现 3 层循环列表（`1./a./i.` 与 `●/○/■`）、有序列表点击数字重排/续编/起始值下拉，以及 Heading 多级编号、与有序列表共存切换和编辑端/读者端 TOC 同步。
4. **`P2-T147`**：`kdoc-editor` 落地 `columns`/`column`（2～6 栏、拖拽调宽、手柄轨、`ColumnPopToolbar` 块式/传统双壳接入、嵌套策略拦截与删剩 1 栏解包），`kdoc-renderer`/`site-renderer` 落地桌面网格与移动端单列折行响应式渲染。
5. **`P2-T148`（本前置交接完成）**：完成 `@docfabric/kdoc-renderer` HTML Codec 往返与归一化、`@docfabric/kdoc-diff` 分栏/标题编号/3 层列表对比渲染与 `kdocToMarkdown`、Go `transfer` 嵌套规范化/共享编号助手与 DOCX/Typst/EPUB/Markdown 四格式导入导出，以及 `ai/`（转换/翻译/流式）与 `search/` 全链路同步与单元测试，根级门禁全绿。

## 2. 关键代码与契约锚点

- **架构决策与计划**：
  - [ADR-067](../../adr/ADR-067-heading-numbering-list-cycles-and-columns-block.md)
  - [实施计划](../../plans/editor-numbering-columns-and-wps-import-plan.md)
- **WPS 导入解析**：`backend/internal/transfer/docx/parse.go`（`fldChar` / `instrText` / `fldSimple` / `FollowedHyperlink`）
- **KDoc 契约与校验**：`packages/kdoc-schema/schema.json`、`backend/internal/kdoc/nesting.go`
- **编辑器与共享渲染/对比**：
  - `packages/kdoc-editor/src/core/{extensions.ts,nestingPolicy.ts,columnsCommands.ts,columnsNodeView.ts,listItemCommands.ts}`
  - `packages/kdoc-editor/src/react/chrome/{ColumnPopToolbar.tsx,BlockEditorShell.tsx,ClassicToolbar.tsx}`
  - `packages/kdoc-renderer/src/{numbering.ts,nestingNormalize.ts,render.ts,htmlCodec.ts,styles.css}`
  - `packages/kdoc-diff/src/core/{diff.ts,diffRender.ts,kdocToMarkdown.ts}`
- **四格式导出与导入**：
  - `backend/internal/transfer/{nesting_normalize.go,heading_numbering.go}`
  - `backend/internal/transfer/{docx,typst,epub,markdown}/`
- **历史全栈验收参考脚本**：`docs/issues/evidence/P2-T131-acceptance.mjs`、`P2-T137` 验收模式

## 3. 非目标与必须严守的边界

- 本任务是 **验收与收口任务**：禁止新增 Schema 字段、OpenAPI 端点或数据库迁移；仅针对验收过程中真实暴露的产品缺陷做最小修复并附回归单测，不允许借机重构无关模块。
- 所有端到端结论必须基于真实运行态（真实 PostgreSQL / RustFS / Meilisearch + Go Core / Worker + Admin-Web + Site-Renderer + Chromium + `@axe-core/playwright` + 四格式实测导出），不以 mock/fixture 冒充真实集成完成。
- 收口时需同步 `docs/issues/registry.json`、`docs/issues/phase-2/README.md`、`docs/issues/DEPENDENCIES.md`、`docs/plans/editor-numbering-columns-and-wps-import-plan.md`、`STATUS.md` 与 `docs/issues/handoffs/P2-E31-closeout-next-session.md`，本地提交（不自动 push）。

## 4. 下一会话启动提示词（可直接复制使用）

```text
请按 AGENTS.md 与 docs/README.md 的分层阅读协议，在分支 codex/editor-numbering-columns-wps 上认领并完成 P2-T149（P2-E31 全闭环联合验收与批次收口）。

参考起点：
- 交接文件：docs/issues/handoffs/P2-T149-next-session.md
- 目标 Issue：docs/issues/phase-2/P2-T149.md
- 架构与计划：docs/adr/ADR-067-heading-numbering-list-cycles-and-columns-block.md 与 docs/plans/editor-numbering-columns-and-wps-import-plan.md
- 历史全栈验收样板：docs/issues/evidence/P2-T131.md 与 docs/issues/evidence/P2-T131-acceptance.mjs

执行要求：
1. 确认位于 codex/editor-numbering-columns-wps 分支（保留工作区已有修改，不自动 push）；Go 与根命令均前置 PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH"。
2. 搭建一次性真实隔离运行栈（PostgreSQL + RustFS + Meilisearch + Go Core + Worker + 生产 Admin-Web + Site-Renderer）并编写可复现 Playwright Chromium 验收脚本：
   - WPS 复杂域（fldChar + instrText HYPERLINK + 跨 run + _GoBack + FollowedHyperlink）真实 `.docx` 导入预览与落盘可点击链接无多余样式；
   - 列表 3 层循环（1./a./i. 与 ●/○/■）、点击序号重排（开始新列表/修改编号值/继续上一列表/Undo/焦点恢复）、Heading 多级编号（1 / 1.1 / 1.1.1）、自定义起始值、与有序列表共存切换及编辑器/读者端双端 TOC 同步；
   - 分栏块（2～6 栏、内嵌并排双表/三图、增删栏与删剩 1 栏解包、拖拽调宽、嵌套拦截）+ 桌面端（1440×900）0 溢出、移动端（390×844）单列折行、明暗双主题与 @axe-core/playwright 0 critical/serious；
   - KDoc Diff 对比分栏与标题编号变更，以及 DOCX / Markdown ZIP / EPUB / Typst PDF（如环境可用）导出实测与回归验证；
   - 若验收暴露真实产品缺陷，定位修复并补回归测试后重跑全量验收。
3. 执行全套根级质量门禁（validate-contracts / codegen:check / lint / test / build 全 exit 0），完成自审（标注 self_review_passed）。
4. 产出 docs/issues/evidence/P2-T149.md、机读报告与可复现脚本，同步 registry.json、phase-2/README.md、DEPENDENCIES.md、计划文档、STATUS.md 快照及 docs/issues/handoffs/P2-E31-closeout-next-session.md 后提交本地代码（不自动 push）。
```

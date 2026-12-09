# P2-E31 Closeout Handoff（列表三级循环与重排、标题多级编号、分栏布局块及 WPS 导入链接修复完成）

- 已完成批次：`P2-E31`（`P2-T144`、`P2-T145`、`P2-T146`、`P2-T147`、`P2-T148`、`P2-T149` 全部 **`Done` / `self_review_passed`**，单模型自审，无独立第二审查者）
- 当前分支与状态：`codex/editor-numbering-columns-wps`（包含 `P2-E31` 本地提交，**尚未 push，也未合并主干**）
- 状态：批次收口完毕，无剩余 `Planned` / `Ready` / `In Progress` 任务；等待用户明确下一步调度（分支合并评估 / `git push` / 新批次授权）

## 1. 当前进度摘要

`P2-E31` 全部 6 项 Issue 已交付完毕并通过全闭环真实全栈联合验收与根级质量门禁：

1. **`P2-T144`（[证据](../evidence/P2-T144.md)）**：修复 WPS `.docx` 复杂域（`w:fldChar` + 跨 run `w:instrText HYPERLINK` + `_GoBack` 书签嵌套边界）与简单域（`w:fldSimple`）、`<w:hyperlink>` 递归穿透及 `r:id + w:anchor`、大小写路径容错、`FollowedHyperlink`/`Hyperlink` 数字样式去冗余与 `normalizeImportedLinkHref` 安全规范化（危险协议降级告警 `link_target_unresolved`）。
2. **`P2-T145`（[证据](../evidence/P2-T145.md)）**：完成 KDoc V1 Schema 扩展（`heading.attrs.{numbering, numberingStart}` 与 `columns`/`column` 容器节点，限定 2～6 栏、`width` 10..90、`gap` 0..64），三端校验器（`backend/internal/kdoc`、`scripts/kdoc-validator.mjs`、`packages/kdoc-tiptap`）补充 `maxItems` 与 `nested_columns` / `columns_in_table` 写时约束并完成确定性 codegen 与 `14` 条正反共享 fixture。
3. **`P2-T146`（[证据](../evidence/P2-T146.md)）**：交付有序列表（`1.→a.→i.→1.`）与无序列表（`●→○→■→●`）3 层循环样式、编辑态可点击有序列表序号下拉重排（「开始新列表」/「修改编号值」/「继续上一列表」）、Heading 多级编号（`1 / 1.1 / 1.1.1`）及点击重排/自定义起始值/恢复自动续编/取消、与有序列表互切共存，以及编辑态/预览态/读者端 TOC 同步。
4. **`P2-T147`（[证据](../evidence/P2-T147.md)）**：交付 `columns`/`column` 分栏块编辑态与渲染层能力（2～6 栏、内嵌并排双表/三图、列宽拖拽调节 `minmax(0, Wfr)`、`ColumnPopToolbar` 块式/传统双壳增删栏/比例预设/删剩 1 栏解包、列手柄轨、巢禁拦截与表内/栏内剪贴板展平、桌面端 Grid 布局与 `<=720px` 移动端单列折行响应）。
5. **`P2-T148`（[证据](../evidence/P2-T148.md)）**：同步贯通 `@docfabric/kdoc-renderer` `htmlCodec` 无损往返、`@docfabric/kdoc-diff` 分栏/标题编号/3 层循环列表三视图对比与 Markdown 序列化、Go `transfer` 嵌套规范化与 DOCX/Typst PDF/EPUB/Markdown 四格式导入导出，以及 `ai/`（转换/翻译/流式）与 `search/` 全文索引抽取。
6. **`P2-T149`（[证据](../evidence/P2-T149.md) · [报告](../evidence/P2-T149-report.json)）**：搭建一次性真实隔离全栈（Docker PG 17.2 空库 `0001..0002` / 140 表 + RustFS + Meilisearch v1.55 + Go Core 内嵌 `/admin/` + Go Worker 配本地离线 `/opt/homebrew/bin/typst 0.15.1` + multi-site `site-renderer` + Playwright Chromium & `@axe-core/playwright`），连续两轮 `round-1` + `round-2` 全绿（`26/26` PASS / `0 unverified` / `0 pageErrors` / `axe 0 critical·serious`）；定位并修复连续编号调整事务缺少 `closeHistory(tr)` 导致 500ms 内多步操作在 `Cmd+Z` 时被合并回退的真实缺陷并补齐 0ms 逐步 Undo/Redo 回归单测；根级 `validate-contracts`、`codegen:check`、`lint`、`test`、`build` 全部 `exit 0`。

## 2. 核心代码、契约与证据锚点

- **架构决策与计划**：
  - [ADR-067](../../adr/ADR-067-heading-numbering-list-cycles-and-columns-block.md)
  - [实施计划](../../plans/editor-numbering-columns-and-wps-import-plan.md)
- **WPS 导入与四格式链路**：
  - `backend/internal/transfer/docx/{parse.go,styles_parse.go,writer.go,styles.go}`
  - `backend/internal/transfer/{nesting_normalize.go,heading_numbering.go,typst/,epub/,markdown/}`
  - `backend/internal/ai/{kdoc_conv.go,kdoc_translate.go,kdoc_stream.go}`、`backend/internal/search/text.go`
- **契约与三端校验**：
  - `packages/kdoc-schema/schema.json`、`backend/internal/kdoc/{kdoc.go,nesting.go}`、`scripts/kdoc-validator.mjs`、`packages/kdoc-tiptap/src/nesting.mjs`
- **编辑器、共享渲染与对比**：
  - `packages/kdoc-renderer/src/{numbering.ts,nestingNormalize.ts,render.ts,htmlCodec.ts,styles.css}`
  - `packages/kdoc-editor/src/core/{listNumbering.ts,headingNumbering.ts,numberingPopover.ts,columnsCommands.ts,columnsNodeView.ts,nestingPolicy.ts,extensions.ts}`
  - `packages/kdoc-editor/src/react/chrome/{ColumnPopToolbar.tsx,BlockEditorShell.tsx,ClassicToolbar.tsx}`
  - `packages/kdoc-diff/src/core/{diff.ts,diffRender.ts,kdocToMarkdown.ts}`
  - `apps/site-renderer/src/styles/reader.css`
- **联合验收产出**：
  - `docs/issues/evidence/P2-T149-acceptance.mjs`
  - `docs/issues/evidence/P2-T149-report.json`
  - `docs/issues/evidence/P2-T149.md`

## 3. 非目标与不可破坏边界

- **零 OpenAPI / 零数据库迁移变更**：OpenAPI 保持 `0.95.0` / `266` 操作，数据库迁移保持 `0002` / `140` 表；历史快照读时校验 `ValidateIntegrity` 继续保护旧数据兼容。
- **不重开既有历史门禁**：`P0-EXIT`～`P8-EXIT` 等已收口门禁保持不变。
- **验收截图不入库**：`docs/issues/evidence/screenshots/P2-T149/` 由 `.gitignore` 忽略留作人工抽检，不提交进 Git。
- **禁止未经授权 `git push` 或合并主干**：当前分支 `codex/editor-numbering-columns-wps` 仅为本地提交，合并/推送需等待用户明确调度；环境运行 Go/pnpm 命令需前置 `PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH" GOTOOLCHAIN=local`。

## 4. 下一会话可直接复制的启动提示词

```text
请按 AGENTS.md 与 docs/README.md 的分层阅读协议，先行读取：
- STATUS.md
- docs/issues/handoffs/P2-E31-closeout-next-session.md
- docs/issues/evidence/P2-T149.md

当前分支为 codex/editor-numbering-columns-wps（P2-E31 / P2-T144～P2-T149 已全部本地完成并通过连续两轮全栈验收与根级五项门禁，尚未 push 或合并主干；若需运行 Go/根命令请前置 PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH" GOTOOLCHAIN=local）。请先向我确认下一步调度指令（例如分支合并/push 评估或新任务立项），在获明确授权前不要自动 push、merge 或擅自开启其他任务。
```

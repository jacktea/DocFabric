# P2-T146 Next-Session Handoff — 列表 3 层循环样式、有序列表点击重排编号与 Heading 多级编号及重排

- **当前状态**：`P2-T145`（KDoc V1 契约扩展、三端校验与代码生成）已在分支 `codex/editor-numbering-columns-wps` 完成并通过自审（`Done / self_review_passed`，证据 [P2-T145.md](../evidence/P2-T145.md)）。
- **下一并行可选任务**：[`P2-T146`](../phase-2/P2-T146.md) 与 [`P2-T147`](../phase-2/P2-T147.md) 均已转为 **`Ready`**（依赖 `P2-T145` 已 Done；按实施计划建议优先串行推进 `P2-T146`，再推进 `P2-T147`；均待用户显式授权启动，不自动开工）。

## 1. 当前进度摘要

1. **`P2-T144` 已收口**：WPS `.docx` 复杂域/简单域超链接解析、`Hyperlink`/`FollowedHyperlink` 数字样式名匹配与安全 URL 规范化已交付。
2. **`P2-T145` 已收口**：
   - `packages/kdoc-schema/schema.json` 已落地 `heading.attrs.{numbering, numberingStart}` 与 `columns`/`column`；
   - Go/TS 三端写时校验器已完成 `maxItems`、`nested_columns`、`columns_in_table` 与 `ValidateIntegrity` 兼容对齐；
   - `141` 条共享 fixture 矩阵、`pnpm codegen`（`0.95.0` / 266 操作）与 `kdoc-tiptap-codegen`（35 节点）均已同步并通过根级 `lint`/`test`/`build` 与 `validate-contracts`/`codegen:check`。
3. **`P2-T146` 就绪**：可直接消费 `heading.attrs.{numbering, numberingStart}` 与 `@docfabric/kdoc-tiptap` 完成列表 3 层循环样式、有序列表点击重排、Heading 多级编号与双端 TOC 同步。

## 2. 关键代码与契约锚点

- **Issue 与设计文档**：
  - [docs/issues/phase-2/P2-T146.md](../phase-2/P2-T146.md)
  - [docs/adr/ADR-067-heading-numbering-list-cycles-and-columns-block.md](../../adr/ADR-067-heading-numbering-list-cycles-and-columns-block.md)（§D2、§D3）
  - [docs/plans/editor-numbering-columns-and-wps-import-plan.md](../../plans/editor-numbering-columns-and-wps-import-plan.md)（§1、§3、§4）
- **核心模块锚点**：
  - `packages/kdoc-renderer/src/{render.ts,styles.css,index.ts}`（待新增 `src/numbering.ts`：`formatOrderedMarker`、`computeHeadingNumbers`）
  - `packages/kdoc-editor/src/core/{extensions.ts,blockTransform.ts,classicToolbar.ts,markdownInput.ts,toc.ts}`（待新增 `listNumbering.ts`、`headingNumbering.ts`，注意不写入 PM 管理的 `contentDOM` 属性，防 `registerMutation` 循环）
  - `packages/kdoc-editor/src/react/`（可点击编号按钮、下拉 Popover、TOC 渲染）
  - `apps/site-renderer/src/{lib/site.ts,components/TOC.astro}`（读者端 TOC 同步编号）
  - `apps/admin-web`（编辑器集成与 TOC/预览回归）

## 3. `P2-T146` 核心范围与非目标边界

- **核心范围**：
  1. `packages/kdoc-renderer`：新增共享 `formatOrderedMarker`（`1. → a. → i. → 1.`）与 `computeHeadingNumbers`（6 级计数器、`1 / 1.1 / 1.1.1`），输出 `.kdoc-heading-number` 与 `data-heading-numbering`/`data-heading-numbering-start`，并补齐 `.kdoc-list-ordered` / `.kdoc-list` 至少 9 层循环样式。
  2. `packages/kdoc-editor`：新增 `listNumbering.ts`（首项改 `start`、非首项单事务拆分为相邻 `orderedList`、`continuePreviousOrderedList` 合并、防 input rule 意外合并）；新增 `headingNumbering.ts` 与 `extensions.ts`（`heading.attrs.{numbering, numberingStart}` 与 `stripDefaultBlockFormat`）；实现可点击 `contenteditable="false"` 编号按钮与下拉 Popover（开始新列表/修改编号值/继续上一列表/重新开始编号/恢复自动续编/取消标题编号）；落实 Heading 与有序列表共存切换（含 `Backspace` 退化顺序）及编辑态 TOC 同步。
  3. `apps/site-renderer`：更新 `tocOf` 与 `TOC.astro` 同步展示标题编号。
- **非目标边界（严禁越界）**：
  - 不实现 `columns`/`column` 分栏容器块（归 `P2-T147`）；
  - 不修改 `htmlCodec.ts` 反向 HTML 解析、`@docfabric/kdoc-diff`、`backend/internal/transfer/`、`backend/internal/ai/`（归 `P2-T148`）；
  - 不修改 `packages/kdoc-schema/schema.json`、OpenAPI 或数据库迁移。

## 4. 可直接复制的下一会话启动提示词

```text
请按 AGENTS.md 与 docs/README.md 的分层阅读协议，在分支 codex/editor-numbering-columns-wps 上认领并完成 P2-T146（列表 3 层循环样式、有序列表点击重排编号与 Heading 多级编号及重排）。

参考起点：
- 交接文件：docs/issues/handoffs/P2-T146-next-session.md
- 目标 Issue：docs/issues/phase-2/P2-T146.md
- 架构决策与计划：docs/adr/ADR-067-heading-numbering-list-cycles-and-columns-block.md（§D2、§D3）与 docs/plans/editor-numbering-columns-and-wps-import-plan.md

执行要求：
1. 检查当前 git 状态并确认位于 codex/editor-numbering-columns-wps 分支（保留工作区已有变更，不自动 push）。
2. 在 packages/kdoc-renderer 实现共享编号算法（formatOrderedMarker、computeHeadingNumbers）、render.ts 标题编号标记与 styles.css 列表 3 层循环样式（decimal/lower-alpha/lower-roman 与 disc/circle/square）。
3. 在 packages/kdoc-editor 实现有序列表点击重排（拆/并/自定义 start，防 input rule 误合并）、heading.attrs.{numbering,numberingStart} 注册与 stripDefaultBlockFormat、Heading 与有序列表共存切换、可点击标题编号下拉菜单（不写入 PM 管理的 contentDOM 属性）及编辑器 TOC 同步。
4. 在 apps/site-renderer 同步 TOC.astro 与 tocOf 编号展示。
5. 严禁实现 columns 交互（归 P2-T147）或修改 htmlCodec/kdoc-diff/transfer/ai/OpenAPI/迁移。
6. 运行 kdoc-renderer / kdoc-editor / admin-web / site-renderer 与根级 pnpm lint && pnpm test && pnpm build（注意前置 /Users/xiaogang/sdk/go1.25.5/bin 到 PATH，全 exit 0）；完成自审复核，更新 P2-T146 Execution Record、evidence/P2-T146.md、registry.json、phase-2/README.md、DEPENDENCIES.md、STATUS.md 快照，生成下一交接文件并按要求提交本地代码（不自动 push）。
```

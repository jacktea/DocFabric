# P2-T147 Next-Session Handoff — 分栏容器块（`columns`/`column`）编辑器交互、拖拽调宽与双端响应式布局

- **当前状态**：`P2-T145`（KDoc V1 契约扩展、三端校验与代码生成）已在分支 `codex/editor-numbering-columns-wps` 完成并通过自审（`Done / self_review_passed`，证据 [P2-T145.md](../evidence/P2-T145.md)）。
- **任务就绪**：[`P2-T147`](../phase-2/P2-T147.md) 已转为 **`Ready`**（依赖 `P2-T145` 已 Done；与 [`P2-T146`](../phase-2/P2-T146.md) 可按用户调度顺序推进，不自动开工）。

## 1. 当前进度摘要

- `P2-T145` 已在 `packages/kdoc-schema/schema.json`、`packages/kdoc-tiptap` 与 `backend/internal/kdoc` 落地 `columns`/`column` 契约与写时规则（2～6 栏、`gap` `0..64`、`width` `10..90`、`nested_columns`、`columns_in_table`、最大深度 3），`packages/kdoc-editor/src/core/nestingPolicy.ts` 的 `STRUCTURAL_CONTAINERS` 已同步包含 `"columns"`。

## 2. 关键代码与契约锚点

- [docs/issues/phase-2/P2-T147.md](../phase-2/P2-T147.md)
- [docs/adr/ADR-067-heading-numbering-list-cycles-and-columns-block.md](../../adr/ADR-067-heading-numbering-list-cycles-and-columns-block.md)（§D4）
- [docs/plans/editor-numbering-columns-and-wps-import-plan.md](../../plans/editor-numbering-columns-and-wps-import-plan.md)（§1、§3、§4）
- 核心锚点：`packages/kdoc-editor/src/core/{extensions.ts,nestingPolicy.ts,tabsNodeView.ts,tableNodeView.ts,tableCommands.ts}`、`packages/kdoc-editor/src/react/chrome/{TablePopToolbar.tsx,NestedBlockHandles.tsx}`、`packages/kdoc-renderer/src/{render.ts,styles.css}`

## 3. `P2-T147` 核心范围与非目标边界

- **核心范围**：`kdoc-editor` 注册 `columns`/`column`、扩展 `nestingPolicy.ts`（`inColumns`、`EXPANDED_INNER_CONTAINERS`/`NON_EMPTY_CONTAINER_PARENTS`）、新增 `columnsCommands.ts`（增删栏、2 栏删 1 栏自动解包、调宽/等宽重置）、`ColumnsNodeView` 与列间拖拽调宽、`ColumnPopToolbar`、`NestedBlockHandles` 与斜杠/块/Classic 菜单接入；`kdoc-renderer` 与 `site-renderer` 输出 `.kdoc-columns`/`.kdoc-column` 响应式 CSS Grid（`min-width: 0`、`<= 720px` 单列折行）。
- **非目标边界**：不改动列表/标题编号（`P2-T146`）、`htmlCodec` 反向解析/`kdoc-diff`/`transfer`/`ai`（`P2-T148`）、OpenAPI 或数据库迁移。

## 4. 可直接复制的下一会话启动提示词

```text
请按 AGENTS.md 与 docs/README.md 的分层阅读协议，在分支 codex/editor-numbering-columns-wps 上认领并完成 P2-T147（分栏容器块 columns/column 编辑器交互、拖拽调宽与双端响应式布局）。

参考起点：
- 交接文件：docs/issues/handoffs/P2-T147-next-session.md
- 目标 Issue：docs/issues/phase-2/P2-T147.md
- 架构决策与计划：docs/adr/ADR-067-heading-numbering-list-cycles-and-columns-block.md（§D4）与 docs/plans/editor-numbering-columns-and-wps-import-plan.md

执行要求：
1. 检查当前 git 状态并确认位于 codex/editor-numbering-columns-wps 分支（保留工作区已有变更，不自动 push）。
2. 在 packages/kdoc-editor 注册 columns/column（含 stripDefaultBlockFormat 剥离空 gap/width），扩展 nestingPolicy.ts（inColumns 与 NestedBlockHandles/非空容器），新增 columnsCommands.ts、ColumnsNodeView（拖拽调宽）、ColumnPopToolbar 与块式/传统菜单入口。
3. 在 packages/kdoc-renderer（render.ts + styles.css）与 apps/site-renderer 落地分栏 CSS Grid 渲染、防溢出约束与 <=720px 移动端单列响应。
4. 严禁修改列表/标题编号（归 P2-T146）、htmlCodec 反向解析/kdoc-diff/transfer/ai（归 P2-T148）、OpenAPI 或数据库迁移。
5. 运行 kdoc-renderer / kdoc-editor / admin-web / site-renderer 与根级 pnpm lint && pnpm test && pnpm build（注意前置 /Users/xiaogang/sdk/go1.25.5/bin 到 PATH，全 exit 0）；完成自审复核，更新 P2-T147 Execution Record、evidence/P2-T147.md、registry.json、phase-2/README.md、DEPENDENCIES.md、STATUS.md 快照，按需更新 P2-T148 就绪状态与交接文件并提交本地代码（不自动 push）。
```

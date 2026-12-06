# Next Session Handoff — P2-T129

- **目标任务**：[P2-T129 — 嵌套浮层可见性隔离与编辑器/读者端样式作用域治理](../phase-2/P2-T129.md)
- **所属 Epic**：`P2-E28`（[Phase 2 README](../phase-2/README.md#p2-e28)）
- **当前状态**：`Ready`（前置依赖 `P2-T127` 与 `P2-T128` 均已 `Done` / `self_review_passed`；工作分支 `codex/nested-container-blocks`，本地提交未 push）
- **参考契约与设计**：
  - [ADR-065 §D3](../../adr/ADR-065-nested-container-blocks-authoring-and-export.md)
  - [nested-container-blocks-spec.md §4](../../design/nested-container-blocks-spec.md)
  - [nested-container-blocks-plan.md §2、§4](../../plans/nested-container-blocks-plan.md)
  - [content-typography-and-block-spacing-standard.md](../../design/kdoc-editor/content-typography-and-block-spacing-standard.md)

## 1. 当前进度摘要

- `P2-T127`（完成）：127 项正反共享 fixture + TS/Tiptap/Go 三端写时嵌套校验闭环（[P2-T127 证据](../evidence/P2-T127.md)）。
- `P2-T128`（刚完成）：`@docfabric/kdoc-editor` 零 DOM 嵌套策略 `nestingPolicy.ts`、任意深度插删/保底删表与单步撤销、`blockTransform` / `clipboardPaste` / `markdownPaste` / `dragReorder` / `snippetCopy` 防线、`nestedBlockRail.ts` + `NestedBlockHandles.tsx` 容器内双轨 `+`/手柄、`insertAnchorHighlight.ts` 占位高亮（`kdoc-editor` 237/237、`admin-web` 720/720、根级 `validate-contracts` / `lint` / `test` / `build` 全 0；[P2-T128 证据](../evidence/P2-T128.md)）。

## 2. P2-T129 代码与契约锚点

- **统一 DOM 可见性守卫**：`packages/kdoc-editor/src/core/` 新增 `isDomNodeVisibleInEditor(node, editorRoot)`（注意与 `P2-T128` 已有基础工具 `nestedBlockRail.ts#isElementVisibleInStage` 对齐或收口复用），过滤折叠 `details:not([open])` 正文、非激活 `.kdoc-tab`、`[hidden]` / `display: none` / `visibility: hidden` 祖先及零尺寸矩形。
- **浮层与表格导轨改造**：
  - `packages/kdoc-editor/src/react/chrome/TableInsertGuide.tsx`（`tableNearPoint`、`findActiveTable`、`updateGuides` 与左上角外置手柄防碰撞避让）；
  - `packages/kdoc-editor/src/react/chrome/TablePopToolbar.tsx`；
  - `packages/kdoc-editor/src/core/blockRail.ts`（`measureBlock`、`blockPosAtY`）与 `nestedBlockRail.ts` / `NestedBlockHandles.tsx`（确保表格导轨不压住内层 `+` 或折叠 `<summary>`/`.kdoc-tabs-bar`）。
- **节点视图折叠/切页清理联动**：
  - `packages/kdoc-editor/src/core/detailsNodeView.ts`（折叠 `open: true → false` 时若选区/焦点在正文内部，安全移出并触发视图同步卸载隐藏浮层）；
  - `packages/kdoc-editor/src/core/tabsNodeView.ts`（切页时立即重算/清理旧页签残留表格导轨与气泡）。
- **样式作用域与读者端 5 套模板治理**：
  - `packages/kdoc-editor/src/core/styles.css` 与 `packages/kdoc-renderer/src/styles.css`（`> .kdoc-tabs-panels > .kdoc-tab` 直接子代显隐、容器内 `.kdoc-table-scroll` 与单元格复杂块间距/`max-width: 100%`）；
  - `packages/kdoc-renderer/src/tabsBehavior.ts`（改用 `:scope > .kdoc-tabs-bar` / `:scope > .kdoc-tabs-panels`）；
  - `apps/site-renderer` 5 套模板（明暗双主题）与 `apps/admin-web` 预览面板核查（如新增/调整 `.tsx` 文件须同步 `docs/design/admin-ui-migration-inventory.json` 并通过 `apps/admin-web/scripts/check-ui-boundaries.mjs`）。

## 3. 非目标边界（Non-goals）

- 不修改 `P2-T127` 已冻结写时校验规则或放宽 `nested_table`/`nested_tabs`/深度 3 约束。
- 不修改 OpenAPI 契约、Publication Schema、数据库迁移或 Go 后端导入/导出流水线（归 [P2-T130](../phase-2/P2-T130.md)）。
- 不要推送远程或擅自开工 `P2-T130`。

## 4. 下一会话启动提示词（可直接复制）

```text
请按 AGENTS.md 与 docs/README.md 的分层阅读协议，认领并完成 P2-T129（嵌套浮层可见性隔离与编辑器/读者端样式作用域治理）。

参考起点：
- 交接文件：docs/issues/handoffs/P2-T129-next-session.md
- 目标 Issue：docs/issues/phase-2/P2-T129.md
- 架构与规格：docs/adr/ADR-065-nested-container-blocks-authoring-and-export.md §D3、docs/design/nested-container-blocks-spec.md §4、docs/plans/nested-container-blocks-plan.md §2 & §4

执行要求：
1. 继续在本地分支 codex/nested-container-blocks 上工作（不要 push）。
2. 落地统一 DOM 可见性守卫 isDomNodeVisibleInEditor，接入 TableInsertGuide、TablePopToolbar、blockRail / nestedBlockRail 与局部浮层；在 DetailsNodeView 折叠与 TabsNodeView 切页时安全移出隐藏选区并即时清理浮层。
3. 修复容器内嵌套表格外置手柄（锚定行列导轨左上角外侧）、加行/加列 + 圆点、TablePopToolbar 与内层 + 手柄防碰撞，确保不被 .kdoc-table-scroll 裁切。
4. 将 kdoc-editor/styles.css、kdoc-renderer/styles.css 与 kdoc-renderer/tabsBehavior.ts 的 Tabs 选择器收紧为直接子代（:scope > / >），补齐容器内表格及单元格复杂块排版样式，核查 admin-web 预览与 site-renderer 5 套模板（明暗双主题）。
5. 补齐折叠 details hover 零表格导轨、切换 tabs 无残留、容器内表格可操作自动化单测与真实 Chromium Playwright（1440/390 × 明暗双主题，零横向溢出）回归；全量跑通 kdoc-editor / kdoc-renderer / admin-web / site-renderer 与根级验证（Go 工具链使用 PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH" GOTOOLCHAIN=local），自审并更新 P2-T129 Execution Record、evidence/P2-T129.md、registry.json、STATUS.md 快照，将 P2-T130 标为 Ready 并生成 P2-T130 交接文件后本地提交（不自动开工 P2-T130）。
```

# Next Session Handoff — P2-T128（`P2-E28` 第二项：`@docfabric/kdoc-editor` 嵌套交互内核重构）

- Created: 2026-12-06
- Target Issue: [`P2-T128`](../phase-2/P2-T128.md)（Phase 2 / `P2-E28`，当前状态 **`Ready`**，待用户明确授权启动）
- Upstream Baseline: 分支 `codex/nested-container-blocks`（基于 `main@674a7eff` 新建，本地已提交 `P2-T127`；OpenAPI `0.95.0` / 迁移 `0002` 不变）

## 1. 当前进度摘要

- **`P2-T127` 已 Done / `self_review_passed`**（[证据](../evidence/P2-T127.md)）：
  - 在 `packages/kdoc-schema/fixtures/cases/` 补齐 8 项嵌套容器正反用例并登记 `cases.json`（共 `127` 项，既有 `119` 项零误伤）。
  - 在 `packages/kdoc-tiptap/src/nesting.mjs`、`scripts/kdoc-validator.mjs`、`packages/kdoc-tiptap/src/index.ts` 与 `backend/internal/kdoc/nesting.go` / `kdoc.go` 同步落地 R1（`nested_table`）、R2（`nested_tabs`）、R3（`max_nesting_depth <= 3`，`STRUCTURAL_CONTAINERS = { details, tabs, callout, steps, table, blockquote }`，普通列表不计入深度）三端同构写时校验；`ValidateIntegrity` 保持历史数据兼容。
  - `pnpm validate-contracts && pnpm codegen:check`、`node --test scripts/kdoc-validator.test.mjs`、`pnpm --filter @docfabric/kdoc-tiptap test`、`go test ./internal/kdoc/...` 与根级 `pnpm lint && pnpm test && pnpm build` 全部 exit `0`。

## 2. 本项（`P2-T128`）代码与契约锚点

- **规则契约源**：
  - `packages/kdoc-tiptap/src/nesting.mjs`（可参考与复用的 `STRUCTURAL_CONTAINERS` / `MAX_STRUCTURAL_NESTING_DEPTH` 定义）
  - [ADR-065](../../adr/ADR-065-nested-container-blocks-authoring-and-export.md) §D2、[nested-container-blocks-spec.md](../../design/nested-container-blocks-spec.md) §3、[nested-container-blocks-plan.md](../../plans/nested-container-blocks-plan.md) §2–§4
- **编辑器核心命令层（`packages/kdoc-editor/src/core/`）**：
  - 新增纯逻辑模块：`packages/kdoc-editor/src/core/nestingPolicy.ts`（零 DOM 与零现代块轨 UI 耦合，供现代块轨、斜杠菜单及后续 P1 传统富文本工具栏共享）
  - 锚点、插入、菜单、删块、删表与转换：`insertAnchor.ts`、`blockInsert.ts`、`blockMenu.ts`、`blockRail.ts`、`tableCommands.ts`、`blockTransform.ts`、`slashMenu.ts`
  - 粘贴、拖放与 Snippet 防线：`clipboardPaste.ts`、`markdownPaste.ts`、`dragReorder.ts`、`snippetCopy.ts`
- **编辑器 Chrome UI（`packages/kdoc-editor/src/react/`）**：
  - `packages/kdoc-editor/src/react/chrome/BlockHandleMenu.tsx`、`packages/kdoc-editor/src/react/KdocEditor.tsx`（避免继续堆积在主体文件内，独立抽离容器内局部 `+` / 子块手柄与几何避让模块）
- **验证锚点**：
  - `packages/kdoc-editor/tests/` 与 `apps/admin-web/src/tests/`

## 3. 核心业务规则与非目标边界

- **核心交互目标**：
  1. `nestingPolicy.ts` 与 `P2-T127` 写时规则 100% 对齐，叠加宿主 `EditorBlockRestriction`（Document / Snippet / FAQ）取交集；
  2. 支持任意深度光标锚点插入（容器内 `+`、`/`、表格菜单与资源回调在当前父容器内插入，原子块末尾自动在同父容器追加空段落）；
  3. 参考飞书“内外双轨共存、相对子块左缘悬浮”模型，为 `details` / `tab` / `callout` / `step` / `blockquote` / `tableCell` / `tableHeader` 内部子块提供局部 `+`（空段落）与 `[类型图标 + 6点]`（非空子块/嵌套表/原子块）操作入口，复用 `BlockHandleMenu` 并按 `canInsertBlockKindAt` 动态过滤，带空段落插入高亮与防碰撞避让；
  4. `deleteBlockTransaction` 与 `removeTable` 单事务保底：删空任意 `block+` 容器最后一个子块（或容器内唯一表格）时，在同一事务原地补回带新 `blockId` 的空段落并落焦，`Cmd/Ctrl+Z` 一步完整撤销；
  5. 粘贴、Markdown 粘贴、拖拽重排、块转换与 Snippet 展开经过 `nestingPolicy` 拦截或确定性展平，避免生成无法通过 `tiptapToKdoc` 的文档。
- **非目标边界（禁止越界）**：
  - 不在本任务大改 `TableInsertGuide` 折叠态可见性隔离与跨 5 模板样式作用域（归 `P2-T129`，但本项新增的局部手柄本身需具备基础可见性判定）；
  - 不修改 `packages/kdoc-schema/schema.json`、OpenAPI、`backend/`、`packages/kdoc-renderer/` 或 `apps/site-renderer/`。

## 4. 下一会话可直接复制使用的启动提示词

```text
请按 AGENTS.md 与 docs/README.md 的分层阅读协议，认领并完成 P2-T128（@docfabric/kdoc-editor 嵌套交互内核重构）。

参考起点：
- 交接文件：docs/issues/handoffs/P2-T128-next-session.md
- 目标 Issue：docs/issues/phase-2/P2-T128.md
- 架构与规格：docs/adr/ADR-065-nested-container-blocks-authoring-and-export.md §D2、docs/design/nested-container-blocks-spec.md §3、docs/plans/nested-container-blocks-plan.md §2-§4

执行要求：
1. 继续在本地分支 codex/nested-container-blocks 上工作（不要 push）。
2. 在 packages/kdoc-editor/src/core/ 抽离零 DOM/零 Chrome 耦合的 nestingPolicy.ts（与 P2-T127 三条规则及宿主 restriction 100% 对齐），并完成 insertAnchor.ts、blockInsert.ts、blockMenu.ts、tableCommands.ts（removeTable 保底）、blockTransform.ts、clipboardPaste.ts、markdownPaste.ts、dragReorder.ts、snippetCopy.ts 的深度感知与防线改造。
3. 抽离独立子组件/几何模块实现展开容器（details/tab/callout/step/blockquote/tableCell/tableHeader）内子块悬浮 + 与 [类型图标+6点] 双轨共存交互，复用 BlockHandleMenu 动态过滤非法项，菜单打开期提供插入锚点视图高亮并与外层手柄/表格导轨防碰撞避让；KdocEditor.tsx 仅做最小接线，尊重 check-ui-boundaries.mjs。
4. 在 packages/kdoc-editor/tests/ 补齐纯逻辑与 React 交互单测（含容器内插表/复杂块、tabs/depth 3 过滤、唯一表格单事务安全删除与单步 Cmd/Ctrl+Z 撤销、非法粘贴展平后通过 tiptapToKdoc）。
5. 运行完整验证（kdoc-editor lint/test/build、admin-web lint/test/build、根 validate-contracts / lint / test / build），完成自审复核，更新 P2-T128 Execution Record、evidence/P2-T128.md、registry.json、STATUS.md 快照，将 P2-T129 标为 Ready 并生成 docs/issues/handoffs/P2-T129-next-session.md，完成后本地提交（不自动开工 P2-T129）。
```

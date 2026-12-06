# Next Session Handoff — P2-T127（`P2-E28` 嵌套容器块治理首项任务）

- Created: 2026-12-06
- Target Issue: [`P2-T127`](../phase-2/P2-T127.md)（Phase 2 / `P2-E28`，当前状态 **`Ready`**，待用户明确授权启动）
- Upstream Baseline: `main@674a7eff`（`v1.0.1`），`P2-E27`（`P2-T121`～`P2-T126`）全部 Done / `self_review_passed`；OpenAPI `0.95.0`（266 操作）、数据库迁移 `0002`（140 表 / 42 `z_core_change`）。

## 1. 当前进度摘要

- 已完成三大后续迭代方向的评估与优先级拍板（`方向 2 嵌套容器块治理（P0） → 方向 1 传统富文本模式与可嵌入组件（P1） → 方向 3 Yjs 实时协同（P2）`）。
- 已落盘 **`P2-E28`（`P2-T127`～`P2-T131`）** 全套立项文档（零业务代码、零 OpenAPI、零迁移变更）：
  - [ADR-065](../../adr/ADR-065-nested-container-blocks-authoring-and-export.md)（Accepted）
  - [功能规格](../../design/nested-container-blocks-spec.md)
  - [实施计划](../../plans/nested-container-blocks-plan.md)
  - 五项 execution 级 Issue：`P2-T127`（`Ready`）、`P2-T128`～`P2-T131`（`Planned`）。

## 2. 本项（`P2-T127`）代码与契约锚点

- 共享合同与正反用例：`packages/kdoc-schema/schema.json`（只读不动）、`packages/kdoc-schema/fixtures/cases/`、`packages/kdoc-schema/fixtures/cases.json`
- TS 合同校验器：`scripts/kdoc-validator.mjs`、`scripts/kdoc-validator.test.mjs`
- TS 适配器校验：`packages/kdoc-tiptap/src/index.ts` 及 `packages/kdoc-tiptap/tests/`
- Go 校验器：`backend/internal/kdoc/kdoc.go`（区分 `Validate` 写时语义层与 `ValidateIntegrity` 存量完整性层）、`backend/internal/kdoc/kdoc_test.go`

## 3. 核心业务规则与非目标边界

- **三条写时语义规则**（三端 `path` / `code` / `message` 与排序必须逐字符一致）：
  1. `nested_table`：任意 `table` 后代（直接或间接）禁止出现 `table`；
  2. `nested_tabs`：任意 `tabs` 后代（直接或间接）禁止出现 `tabs`；
  3. `max_nesting_depth`：结构容器集合 `{ details, tabs, callout, steps, table, blockquote }` 的祖先嵌套深度不得超过 `3`（普通列表 `bulletList`/`orderedList`/`taskList` 不计入深度）；
  4. `tableCell`/`tableHeader` 明确放行非 `table` 的合法复杂块（列表、代码块、图片、提示框、折叠块、画板等）。
- **必须守住的不变量**：
  - `backend/internal/kdoc` 的 `ValidateIntegrity` 不拦截历史已存文档的 R1～R3；
  - 零 `schema.json` 破坏性修改、零 OpenAPI 变更、零数据库迁移变更；
  - 不顺手改 `@docfabric/kdoc-editor` 或 `backend/internal/transfer/`（归 `P2-T128`～`P2-T130`）。

## 4. 下一会话可直接复制使用的启动提示词

```text
请按 AGENTS.md 与 docs/README.md 的分层阅读协议，认领并完成 P2-T127（嵌套容器块写时语义约束与三端一致性校验）。

参考起点：
- 交接文件：docs/issues/handoffs/P2-T127-next-session.md
- 目标 Issue：docs/issues/phase-2/P2-T127.md
- 架构与规格：docs/adr/ADR-065-nested-container-blocks-authoring-and-export.md、docs/design/nested-container-blocks-spec.md §2、docs/plans/nested-container-blocks-plan.md

执行要求：
1. 基于当前 main 新建本地特性分支 codex/nested-container-blocks（不要 push）。
2. 在 packages/kdoc-schema/fixtures/cases/ 补齐嵌套容器块正反用例矩阵并登记 cases.json（确保既有 fixtures 零误伤）。
3. 在 scripts/kdoc-validator.mjs、packages/kdoc-tiptap/src/index.ts 与 backend/internal/kdoc/kdoc.go（仅 Validate 写时层，ValidateIntegrity 保持兼容历史数据）同步落地 R1（nested_table）、R2（nested_tabs）、R3（max_nesting_depth <= 3，列表不计入深度）三条语义规则，确保三端 verdict/path/code/message 完全一致。
4. 零 schema.json 破坏性修改、零 OpenAPI/迁移变更、不越界改 kdoc-editor 或 transfer/。
5. 运行完整验证（validate-contracts / codegen:check / kdoc-validator.test.mjs / kdoc-tiptap test / go test ./internal/kdoc/... / 根 lint+test+build），完成自审复核，更新 P2-T127 Execution Record、evidence/P2-T127.md、registry.json、STATUS.md 快照，并将 P2-T128 标为 Ready 且生成 docs/issues/handoffs/P2-T128-next-session.md（不自动开工 P2-T128）。
```

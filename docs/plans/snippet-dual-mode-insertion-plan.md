# 复用内容（Snippet）双模式插入与解除关联 — 实施计划

- 日期：2026-11-27
- 状态：**Delivered / Closed（`P2-E22` 于 2026-11-28 收口：`P2-T096`～`P2-T098` 全部 Done / `self_review_passed`（自审），真实栈 Chromium + `@axe-core/playwright` 验收连续两轮 `23/23 PASS / 0 unverified`；本文件转参考）**
- 关联文档：[功能与交互规格](../design/snippet-dual-mode-insertion-spec.md) · [decisions.md 增补](../design/decisions.md) · [ADR-018](../adr/ADR-018-snippet-revisions-references.md) · [Phase 2 目录](../issues/phase-2/README.md)
- 拟定批次：`P2-E22`（`P2-T096`～`P2-T098`，共 3 项，属 Phase 2 退出后编辑体验增强；**零后端 / 零 OpenAPI 契约 / 零 KDoc Schema / 零数据库迁移变更**；不重开已关闭的 Phase 0～8 历史 Gate，不改写 V1 发布就绪独立评估口径）

---

## 0. 分支策略与执行原则

1. **分支与工作区边界**：
   - 规划阶段（当前）仅落盘文档与任务注册，不触碰现有工作区其他未提交修改；
   - 正式开工 `P2-T096` 时，基于用户指定的干净基线（建议在当前 `codex/admin-workspace-layout` 未提交工作整理落盘后新建 `codex/snippet-dual-mode`，或按用户明确指令在当前分支推进）逐项执行并本地提交，未经用户明确授权不 `push` / 不自动启动下一任务。
2. **零契约 / 零后端边界**：
   - 不修改 `api/openapi.yaml`、`packages/kdoc-schema/`、`packages/publication-schema/`、`packages/kdoc-renderer/`、`backend/`、`apps/site-renderer/`；
   - 仅修改 `packages/kdoc-editor/`、`apps/admin-web/`、配套测试及本次规划/验收文档。
3. **产品不变量红线**：
   - 保持 [ADR-018](../adr/ADR-018-snippet-revisions-references.md) 与冻结规则 #1 完整有效：关联引用必须绑定同项目、同语种、精确已批准修订，无浮动 `latest`；
   - 保持 `FAQ_ANSWER_RESTRICTION` 不放宽，FAQ 答案中绝不写入 `snippetRef`；
   - 保持 `check-ui-boundaries.mjs` 零违规、明暗双主题、键盘焦点闭环与 `axe-core` 0 违规。

---

## 1. 交付拓扑

```text
P2-T096（kdoc-editor 复用内容展开底座、ID/锚点重映射、受限块适配与 snippetRef 解绑能力）
  └──▶ P2-T097（admin-web 复用内容选择器弹窗 + Document / FAQ / Snippet 三类编辑器全量接入）
         └──▶ P2-T098（真实栈多编辑器端到端验收：双模式插入、草稿副本、解绑撤销与双主题 axe 回归）
```

---

## 2. Issue 拆解汇总（`P2-E22`）

| Issue ID | 标题 | 核心交付物 | 直接依赖 | 主要验证门禁 |
| :--- | :--- | :--- | :--- | :--- |
| **[`P2-T096`](../issues/phase-2/P2-T096.md)** | `kdoc-editor` 复用内容展开底座、块 ID 重映射与 `snippetRef` 解除关联能力 | `snippetCopy.ts`（克隆、块 ID & 自引用 `#blockId` 重映射、受限 Schema 降级与报告）、`KdocEditorHandle.insertSnippetCopy` / `detachSnippetRef`、`SnippetRefNodeView` 编辑态操作条（解绑/查看源片段）、受限模式（FAQ）复用触发入口、单测 | `P2-T010`, `P2-T034`, `P2-T094` | `kdoc-editor` lint / test / build |
| **[`P2-T097`](../issues/phase-2/P2-T097.md)** | 管理端「复用内容选择器」与 Document / FAQ / Snippet 三类编辑器接入 | `SnippetPickerModal.tsx`（搜索/过滤/预览/默认可编辑副本/显式关联引用/草稿回退/归档过滤/受限块预警）、`DocumentEditor` 替换占位插入 + 画布与引用面板解绑/查看源、`FaqEditorView` 副本接入与文案更新、`SnippetEditorView` 接入（排除自身 + 真实 `previewHost`）、单测与边界登记 | `P2-T096` | `kdoc-editor` + `admin-web` lint / test / build + `check-ui-boundaries` |
| **[`P2-T098`](../issues/phase-2/P2-T098.md)** | 复用内容双模式插入与解除关联真实栈端到端验收（多编辑器 + Chromium/axe） | 真实 Core + 生产 `admin-web` + Chromium 全链路验收（Doc/FAQ/Snippet 三编辑器、已批准与草稿片段、反查增减、单步 Undo、归档兼容、1440/390 双主题 axe 0）+ 全仓零契约回归 | `P2-T097` | 根级 lint / test / build / `validate-contracts` / `codegen:check` + 真实浏览器验收证据 |

---

## 3. 重点护栏与回归关注点

执行各任务时须同步核对以下既有护栏与测试文件：

- [`packages/kdoc-editor/tests/boundary.test.ts`](../../packages/kdoc-editor/tests/boundary.test.ts) 与 [`packages/kdoc-editor/tests/core/blockMenu.test.ts`](../../packages/kdoc-editor/tests/core/blockMenu.test.ts)：确认新增 `snippetCopy` 工具与菜单文案不破坏编辑器边界和既有分组顺序。
- [`apps/admin-web/src/tests/p2-t094-zen-and-editor-shell.test.ts`](../../apps/admin-web/src/tests/p2-t094-zen-and-editor-shell.test.ts) 与 [`apps/admin-web/src/tests/faq-management.test.ts`](../../apps/admin-web/src/tests/faq-management.test.ts)：确认 FAQ 继续持有 `FAQ_ANSWER_RESTRICTION`，不破坏三类编辑器壳层约束。
- [`apps/admin-web/src/tests/document-editor.test.ts`](../../apps/admin-web/src/tests/document-editor.test.ts)、[`apps/admin-web/src/tests/document-references-panel.test.ts`](../../apps/admin-web/src/tests/document-references-panel.test.ts)、[`apps/admin-web/src/tests/snippet-management.test.ts`](../../apps/admin-web/src/tests/snippet-management.test.ts)：核对引用面板与 Snippet 编辑器回归。
- [`apps/admin-web/scripts/check-ui-boundaries.mjs`](../../apps/admin-web/scripts/check-ui-boundaries.mjs)、[`docs/design/admin-ui-migration-inventory.json`](../design/admin-ui-migration-inventory.json) 与 [`apps/admin-web/src/tests/p2-t066-cleanup-boundaries.test.ts`](../../apps/admin-web/src/tests/p2-t066-cleanup-boundaries.test.ts)：新增 `SnippetPickerModal.tsx` 等 TSX 文件须同步登记并通过边界校验。

---

## 4. 执行与收尾规范

1. 每次仅执行用户明确指定的单个 Issue；开始前在 [registry.json](../issues/registry.json) 与目标 Issue 正文更新状态为 `In Progress`。
2. 完成实现后先标 `Review`，自审范围、差异、测试与不变量后再标 `Done`（注明「自审，非独立审查」）。
3. 每项收尾同步更新：目标 Issue Execution Record、`registry.json`、`docs/issues/evidence/<ID>.md`、下一候选交接文件 `docs/issues/handoffs/<NEXT-ID>-next-session.md`（保持下一项仍为 `Ready`/`Planned` 待授权），批次收口时同步更新 `STATUS.md`、Spec 与本实施计划状态行。

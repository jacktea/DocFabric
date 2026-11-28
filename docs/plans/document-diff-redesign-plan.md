# 文档差异对比重构（统一多视图富文本 Diff、全组件支持与全屏专注模式）— 实施计划

- 日期：2026-11-28
- 状态：**Delivered / Closed（`P2-E23` 四项 `P2-T099`～`P2-T102` 全部 Done / `self_review_passed` 并于 2026-11-28 收口；联合验收证据 [P2-T102.md](../issues/evidence/P2-T102.md)，交接 [P2-E23-closeout-next-session.md](../issues/handoffs/P2-E23-closeout-next-session.md)）**
- 关联文档：[功能与交互规格](../design/document-diff-redesign-spec.md) · [decisions.md 增补](../design/decisions.md) · [管理端工作区布局规范](../design/admin-workspace-layout-spec.md) · [Phase 2 目录](../issues/phase-2/README.md)
- 拟定批次：`P2-E23`（`P2-T099`～`P2-T102`，共 4 项，属 Phase 2 退出后差异对比体验重构；**零后端 / 零 OpenAPI 契约 / 零 KDoc Schema / 零 Publication / 零 `packages/kdoc-renderer` / 零数据库迁移变更**；不重开已关闭的 Phase 0～8 历史 Gate，不改写 `P8-EXIT` 发布就绪独立评估口径）

---

## 0. 分支策略与执行原则

1. **分支与工作区基线**：
   - 本次规划落盘于分支 `codex/admin-workspace-layout` @ `db1eea44`（工作区干净）；
   - 新会话开启 `P2-T099` 时，可直接在当前分支继续或由用户指定新建 `codex/document-diff-redesign` 分支，逐项实现并本地提交，**未经用户明确授权不 `push`、不自动启动下一任务**。
2. **零契约 / 零后端边界**：
   - 不修改 `api/`、`backend/`、`packages/kdoc-schema/`、`packages/publication-schema/`、`packages/kdoc-renderer/`、`apps/site-renderer/`；
   - 所有改动限定在 `packages/kdoc-editor/`、`apps/admin-web/`、配套测试、UI 清单及本次规划/验收文档。
3. **产品不变量红线**：
   - 保持 `RevisionReview` 只读不可编辑、隔离提示、精确修订裁定（批准不发布）与深链 `view=full` 兼容；
   - 保持 `DraftComparison` 2026-10-17 冻结并发冲突语义（同文档/同语言/同批准基准、无分支、保存不生成 Revision、二次丢弃确认与完整草稿复制）；
   - 保持 `FAQ_ANSWER_RESTRICTION` 与 `snippetRef` 精确修订语义不变；
   - 保持 `check-ui-boundaries.mjs` 零违规、明暗双主题对比度达标、`1440/1280/390` 零溢出与 `axe-core` 0 违规。

---

## 1. 交付拓扑

```text
P2-T099（核心 Diff 引擎、表格/19 类块递归对比 & 规范 Markdown 序列化器）
  └──▶ P2-T100（共享 KdocDiffView 多视图组件：融合/并排/源码 + 大纲/步进/折叠/全屏 + 样式）
         └──▶ P2-T101（全站 6 大对比入口全面接入 + RevisionReview 真·专注全屏与审批抽屉）
                └──▶ P2-T102（真实栈端到端验收：富组件/表格/三视图/全屏/6 入口 + 双主题多视口 axe 回归）
```

---

## 2. Issue 拆解汇总（`P2-E23`）

| Issue ID | 标题 | 核心交付物 | 直接依赖 | 主要验证门禁 |
| :--- | :--- | :--- | :--- | :--- |
| **[`P2-T099`](../issues/phase-2/P2-T099.md)** | 结构化 KDoc Diff 核心引擎、全组件递归对比与规范 Markdown 序列化器 | `diff.ts` 升级（两阶段 ID+相似度匹配、保序合并、默认折叠+H1~H3 章节锚点、`table` 二维行/列/格 Diff 与重构兜底、列表/代码/折叠/Tabs/图片/Mark 递归 Diff）、`kdocToMarkdown.ts`（19 类块序列化 + Git 行/词 Diff）、全面单元测试 | `P2-T010`, `P2-T034`, `P2-T094`, `P2-T098` | `kdoc-editor` lint / test / build |
| **[`P2-T100`](../issues/phase-2/P2-T100.md)** | 共享 `KdocDiffView` 多视图组件与安全 HTML 渲染层（融合/并排/源码/全屏） | `diffRender.ts`（纯 TS 安全 HTML/表格/代码渲染）、`KdocDiffView.tsx`（三视图切换、吸顶 `j/k` 步进器、章节 Diff 大纲、折叠条就地展开、对齐行网格、内置全屏模式、异步图片/引用解析接口）、`styles.css` 明暗与响应式样式、组件单测 | `P2-T099` | `kdoc-editor` lint / test / build + `check-ui-boundaries` |
| **[`P2-T101`](../issues/phase-2/P2-T101.md)** | 全站 6 大对比入口全面接入与 `RevisionReview` 真·专注全屏对比 | 全面接入 `RevisionReview`（废弃旧卡片 diff、复用 `LayoutPreferenceProvider.zenMode` 与右侧审批 `Sheet` 抽屉、接入 `previewHost`）、`DraftComparison`、`DocumentAiModal`、`VariantTranslationModal`、`FaqEditorView`（3 处）、`SnippetEditorView`（2 处）；更新 `admin-ui-migration-inventory.json` 与既有单测 | `P2-T100` | `kdoc-editor` + `admin-web` lint / test / build + `check-ui-boundaries` |
| **[`P2-T102`](../issues/phase-2/P2-T102.md)** | 文档差异对比重构真实栈端到端验收（富组件/三视图/全屏/6 入口 + Chromium/axe） | 真实隔离栈 + Chromium + `@axe-core/playwright` 端到端验收：覆盖表格（改格/增删行/增删列/合并重构）、代码块、列表/待办、折叠块、Tabs、图片、纯格式变更、AI 重写、草稿冲突、FAQ/Snippet 6 入口 × 三视图 × 全屏专注 × `1440/1280/390` × 明暗双主题 + 根级零契约门禁 | `P2-T101` | 根级 lint / test / build / `validate-contracts` / `codegen:check` + 真实浏览器验收证据 |

---

## 3. 重点护栏与回归关注点

执行各任务时须同步核对以下既有护栏与测试文件：

- [`packages/kdoc-editor/tests/boundary.test.ts`](../../packages/kdoc-editor/tests/boundary.test.ts) 与 [`packages/kdoc-editor/tests/core/diff.test.ts`](../../packages/kdoc-editor/tests/core/diff.test.ts)：确认新引擎保持包边界干净且向后兼容 `diffKdocBlocks` / `inlineTextDiff` / `lineDiff` / `kdocBlockText`。
- [`apps/admin-web/scripts/check-ui-boundaries.mjs`](../../apps/admin-web/scripts/check-ui-boundaries.mjs) 与 [`docs/design/admin-ui-migration-inventory.json`](../design/admin-ui-migration-inventory.json)：新增或重构 TSX 文件须遵守 `@docfabric/ui` 原语规范并同步清单（纯 TS `diffRender.ts` 渲染原生表格 HTML 不违反 TSX 边界）。
- [`apps/admin-web/src/tests/revision-review.test.ts`](../../apps/admin-web/src/tests/revision-review.test.ts)、[`apps/admin-web/src/tests/p2-t065-review-recovery.test.ts`](../../apps/admin-web/src/tests/p2-t065-review-recovery.test.ts) 与 [`apps/admin-web/src/tests/p2-t071-readability.test.ts`](../../apps/admin-web/src/tests/p2-t071-readability.test.ts)：确认重构 `RevisionReview` 后继续保持精确修订裁定、只读保护、隔离横幅与可访问结构。
- [`apps/admin-web/src/tests/draft-recovery.test.ts`](../../apps/admin-web/src/tests/draft-recovery.test.ts)：保留 `compareDrafts` / `compareRevisions` 供并发恢复及既有单测兼容。
- [`apps/admin-web/src/tests/p9-t005-ai-authoring-ui.test.ts`](../../apps/admin-web/src/tests/p9-t005-ai-authoring-ui.test.ts)、[`apps/admin-web/src/tests/faq-management.test.ts`](../../apps/admin-web/src/tests/faq-management.test.ts)、[`apps/admin-web/src/tests/snippet-management.test.ts`](../../apps/admin-web/src/tests/snippet-management.test.ts) 与 [`apps/admin-web/src/tests/p2-t094-zen-and-editor-shell.test.ts`](../../apps/admin-web/src/tests/p2-t094-zen-and-editor-shell.test.ts)：确认 6 大入口与 `zenMode` 全屏状态契约无回归。

---

## 4. 执行与收尾规范

1. 每次仅执行用户明确指定的单个 Issue；开始前在 [registry.json](../issues/registry.json) 与目标 Issue 正文更新状态为 `In Progress`。
2. 完成实现后先标 `Review`，自审范围、差异、测试与不变量后再标 `Done`（注明「自审，非独立审查」）。
3. 每项收尾同步更新：目标 Issue Execution Record、`registry.json`、`docs/issues/evidence/<ID>.md`、下一候选交接文件 `docs/issues/handoffs/<NEXT-ID>-next-session.md`（保持下一项仍为 `Ready`/`Planned` 待授权），批次收口时同步更新 `STATUS.md`、Spec 与本实施计划状态行。

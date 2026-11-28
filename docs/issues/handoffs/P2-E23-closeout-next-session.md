# P2-E23 Batch Closeout Handoff — next candidate

- 生成时间：2026-11-28
- 上一任务：[`P2-T102`](../phase-2/P2-T102.md)（文档差异对比重构真实栈端到端验收），已在 [registry.json](../registry.json) 标记 **Done / `self_review_passed`**（自审），证据 [P2-T102.md](../evidence/P2-T102.md) + [P2-T102-report.json](../evidence/P2-T102-report.json) + 脚本 [P2-T102-acceptance.mjs](../evidence/P2-T102-acceptance.mjs)
- 下一候选：**无**。`P2-E23` 批次已收口，registry 中不再有 `Planned` / `Ready` / `In Progress` 任务；后续分支合并、push、Gate 复核或新批次立项**必须等待用户明确调度**

## 1. 当前进度摘要（P2-E23 已收口）

- `P2-T099`～`P2-T102` 四项全部 `Done` / `self_review_passed`（自审，无独立第二执行者）：
  - `P2-T099`：结构化 KDoc Diff 引擎（`packages/kdoc-editor/src/core/diff.ts`，两阶段 ID + 局部窗口 Dice 相似度配对、LCS 保序合并、默认折叠 + H1～H6 祖先锚点、`table` 二维行/列/格对齐与合并重构双表兜底、全 19 类块递归对比）与规范 Markdown 序列化/源码 Git Diff（`kdocToMarkdown.ts`）。
  - `P2-T100`：纯 TS 安全渲染层（`diffRender.ts`，所有 HTML 转义、原生表格/代码表在 TS 层生成）与共享多视图组件（`KdocDiffView.tsx`、`styles.css`：融合/并排对齐行网格/源码 + 大纲 + `j/k` 步进 + 折叠条 + 内置与受控全屏 + `<768px` 安全降级 + 异步 `previewHost` 资源解析）。
  - `P2-T101`：全站 6 大对比入口接入（`RevisionReview`、`DraftComparison`、`DocumentAiModal`、`VariantTranslationModal`、`FaqEditorView`×3、`SnippetEditorView`×2）与 `RevisionReview` 真·专注全屏 + 右侧「审校处置」`Sheet` 抽屉；`Esc` 分层守卫。
  - `P2-T102`（本次）：真实隔离栈 + Chromium + `@axe-core/playwright` 全量验收，**连续两轮 44/44 PASS / 0 unverified / 0 pageerror**（11 场景 S1～S11 + 3 视口 × 明暗双主题矩阵），并修复 5 处真实无障碍/对比度缺陷。
- **验收暴露并已修复的 5 处真实缺陷**（均含回归单测）：
  1. 差异视图 `role="tablist"` 包住「展开全部变更页签」按钮 → axe `aria-required-children`（critical）；已收窄到内层页签组（`diffRender.ts`）。
  2. 差异表格横向滚动容器不可聚焦 → axe `scrollable-region-focusable`（serious）；两处补 `tabindex="0"`（`diffRender.ts`）。
  3. 深色代码画布（`--kdoc-code-bg: #0f172a`）沿用浅色主题 diff 前景 → 实测 2.15:1 / 2.32:1；`.kdoc-diff-source-scroll` / `.kdoc-diff-code-scroll` 内的 `del/ins` 改浅色前景（`styles.css`）。
  4. 片段卡片 `修订 #n` 在差异视图浅紫底上 4.33:1（< 4.5）；`.kdoc-diff .kdoc-snippet-revision` 改 `--muted-foreground`（`styles.css`）。
  5. 修订历史 / AI / 翻译只读预览的纵向滚动区不可聚焦；`SnippetEditorView` / `FaqEditorView` / `DocumentAiModal` / `VariantTranslationModal` 补 `tabIndex={0}` + `role="group"` + `aria-label`。
     回归单测：`packages/kdoc-editor/tests/core/diffStyles.test.ts`（3 项）、`packages/kdoc-editor/tests/core/diffRender.test.ts` 新增 1 项、`apps/admin-web/src/tests/p2-t102-diff-a11y-regressions.test.ts`（3 项）。
- **契约事实未变**：OpenAPI `0.86.0` / 230 operations / 65 迁移 / 132 表；零后端、零 OpenAPI、零 KDoc Schema、零 Publication、零 `kdoc-renderer`、零 `site-renderer` 变更（验收脚本内置 `git diff` + `git status` 双向断言）。
- **根级门禁**（cwd `/Users/xiaogang/github/jacktea/DocFabric`，`PATH` 前置 `/Users/xiaogang/sdk/go1.25.5/bin`）：`validate-contracts` / `codegen:check` / `lint` / `test`（`admin-web` `666/666`、`kdoc-editor` `134/134`、`site-renderer` 189、`kdoc-renderer` 48、`kdoc-tiptap` 116、`ui` 10、`scripts` 97，`go test ./...` 全 `ok`）/ `build` 全部 exit `0`。

## 2. 关键代码、脚本与契约锚点

- **验收脚本（可直接复跑，约 1.5 分钟/轮）**：
  ```bash
  cd /Users/xiaogang/github/jacktea/DocFabric
  export PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH"
  P2T102_FRESH=1 P2T102_RUN_LABEL=round-1 node docs/issues/evidence/P2-T102-acceptance.mjs
  P2T102_RUN_LABEL=round-2 node docs/issues/evidence/P2-T102-acceptance.mjs   # 追加第 2 轮，报告 runs[] 累计
  ```
  脚本自建并清理一次性 PostgreSQL / RustFS / Core / Worker / Mock Chat 容器与进程；报告写入 `docs/issues/evidence/P2-T102-report.json`（`runs[].checks`、`responsiveMatrix[]`、`pageErrors[]`、`unverified[]`、`zeroContractGuard`、`expectedAbsenceReads`）。
- **本批代码面**（均为前端，工作区内已提交于 `395971cc`）：
  - `packages/kdoc-editor/src/core/diff.ts`（引擎）、`kdocToMarkdown.ts`、`diffRender.ts`（安全渲染）、`styles.css`、`src/react/chrome/KdocDiffView.tsx`、`src/core/index.ts`；
  - `apps/admin-web/src/components/editor/{RevisionReview,DraftComparison,DocumentAiModal,VariantTranslationModal}.tsx`、`components/faqs/FaqEditorView.tsx`、`components/snippets/SnippetEditorView.tsx`、`apps/admin-web/src/index.css`。
- **文档锚点**：[Spec](../design/document-diff-redesign-spec.md)（Delivered）· [实施计划](../../plans/document-diff-redesign-plan.md)（Delivered / Closed）· [decisions.md 增补](../design/decisions.md) · `docs/issues/phase-2/README.md#p2-e23` · `docs/issues/DEPENDENCIES.md`（2026-11-28 P2-E23 段）· `STATUS.md` Immediate Next Steps 第 14 条与 Phase Status 表。
- **环境事实**：本机默认 PATH 上的 `go` 为 `1.26.10`，而仓库钉住 `1.25.5`（`docs/development/toolchain.md` + 根 `.go-version`，`GOTOOLCHAIN=local`）——根级门禁必须前置 `PATH=/Users/xiaogang/sdk/go1.25.5/bin:$PATH`，否则 `toolchain:check` 会以 "expected go1.25.5; found go1.26.10" 失败（环境限制，不是代码缺陷）。

## 3. 非目标边界（Non-goals）

- 不重开已关闭的 Phase 0～8 历史 Gate，不改写 `P8-EXIT` V1 发布就绪独立评估口径（维持 `not_ready`）。
- 不改动后端 API / OpenAPI 契约 / 数据库迁移 / `packages/kdoc-schema` / `packages/publication-schema` / `packages/kdoc-renderer` / `apps/site-renderer`；`P2-E23` 全程零契约变更。
- 不向远端 `push`、不自行合并分支、不自动开始新批次任务。
- 不把真实栈验收里的 Mock Chat 结果当作第三方模型质量证明；AI Embedding / 知识库 / Yjs 协同仍不在本批次范围（`P9-E01` 维持 Deferred）。

## 4. 可直接复制的下一会话启动提示词

```text
请严格遵守 AGENTS.md 与 docs/README.md 的分层阅读协议，先读取 docs/issues/registry.json 与
docs/issues/handoffs/P2-E23-closeout-next-session.md。

背景：P2-E23「文档差异对比重构」批次已于 2026-11-28 收口（P2-T099 ～ P2-T102 全部
Done / self_review_passed，分支 codex/admin-workspace-layout @ 395971cc，本地未 push），
真实隔离栈 + Chromium + @axe-core/playwright 连续两轮 44/44 PASS / 0 unverified /
0 pageerror；registry 中当前没有 Planned / Ready / In Progress 任务。

当前没有已授权的执行任务。请先与我确认要执行的具体 Issue 或批次（例如新的差异对比
增强、P9-E01 Yjs 评估、或分支合并与 push 的授权范围），在得到明确的 Issue ID 与授权
之后再按 AGENTS.md 的认领流程开工；不要自行遍历 Backlog、不要 push、不要合并分支。
```

## 5. 建议的后续候选（仅供参考，均需用户显式调度）

| 候选                  | 说明                                                                                                                                           | 前置                |
| :-------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------- | :------------------ |
| 差异对比 UX 打磨      | 审核页非全屏并排因右栏 384px 常驻必然落入 `<768px` 降级；可评估「审校页专用窄栏可折叠」或「并排阈值按容器而非固定 768」的产品口径（需新 Spec） | 用户决策 + 新 Issue |
| `P9-E01` Yjs 实时协同 | 仍为 `Deferred`，需重新评估范围与契约影响                                                                                                      | 用户立项            |
| 分支合并与 `push`     | `codex/admin-workspace-layout` 累积 P2-E21～P2-E23 等多个批次，均本地未 push                                                                   | 用户显式授权        |

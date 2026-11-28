# P2-E22 Batch Closeout Handoff — next candidate

- 生成时间：2026-11-28
- 上一任务：[`P2-T098`](../phase-2/P2-T098.md)（复用内容双模式插入与解除关联真实栈端到端验收），已在 [registry.json](../registry.json) 标记 **Done / `self_review_passed`**（自审），证据 [P2-T098.md](../evidence/P2-T098.md) + [P2-T098-report.json](../evidence/P2-T098-report.json) + 脚本 [P2-T098-acceptance.mjs](../evidence/P2-T098-acceptance.mjs)
- 下一候选：**无**。`P2-E22` 批次已收口，registry 中不再有 `Planned` / `Ready` 任务；后续分支合并、push、Gate 复核或新批次立项**必须等待用户明确调度**

## 1. 当前进度摘要（P2-E22 已收口）

- `P2-T096`～`P2-T098` 三项全部 `Done` / `self_review_passed`（自审，无独立第二执行者）：
  - `P2-T096`：`packages/kdoc-editor` 复用内容展开底座（`snippetCopy.ts` 深拷贝 + 全量块 ID 重分配 + 文内 `#blockId` 锚点重映射 + 受限 Schema 确定性降级 + `degradedKinds` 报告）、`KdocEditorHandle.insertSnippetCopy` / `detachSnippetRef`（`closeHistory` 单步可撤销）、`SnippetRefNodeView` 编辑态操作条；
  - `P2-T097`：`apps/admin-web` `SnippetPickerModal` / `snippetPickerModel` / `previewHost`，Document / FAQ / Snippet 三类编辑器接入，`snippet-detach-*` / `snippet-open-*` 面板动作；
  - `P2-T098`（本次）：真实隔离栈（PostgreSQL `0001..0065` / 132 表 + RustFS + 真实 Go Core + 生产 `admin-web` 同源代理）+ Chromium + `@axe-core/playwright` 全量验收，连续两轮 **23/23 PASS / 0 unverified / 0 pageerror**，7 项场景全通过、4 组视口×主题矩阵 0 溢出 / 0 axe。
- **验收暴露并已修复的 2 处真实缺陷**（均含回归单测 `apps/admin-web/src/tests/p2-t098-snippet-acceptance-regressions.test.ts`）：
  1. `SnippetPickerModal` 搜索框自动聚焦只在挂载时执行一次，加载态下焦点停在模式单选（修复：聚焦 effect 依赖 `loading`）；
  2. 深色主题 KDoc token 桥接未覆盖 `.snippet-body-preview .kdoc-body`，选择器/片段预览正文对比度 1.28:1（修复：`apps/admin-web/src/index.css` 扩展桥接选择器）。
- **契约事实未变**：OpenAPI `0.86.0` / 230 operations / 65 迁移 / 132 表；零后端、零 OpenAPI、零 KDoc Schema、零 Publication、零 `kdoc-renderer` 变更（脚本内置 `git diff` + `git status` 双向断言）。
- **根级门禁**（cwd `/Users/xiaogang/github/jacktea/DocFabric`，`PATH` 含 Go `1.25.5`）：`validate-contracts` / `codegen:check` / `lint` / `test`（`admin-web` `659/659`）/ `build` 全部 exit `0`。

## 2. 关键代码、脚本与契约锚点

- **验收脚本（可直接复跑）**：`node docs/issues/evidence/P2-T098-acceptance.mjs`（约 6 分钟，自动创建与清理一次性 PostgreSQL / RustFS 容器；报告写入 `docs/issues/evidence/P2-T098-report.json`）。
- **本次改动面**：
  - `apps/admin-web/src/components/snippets/SnippetPickerModal.tsx`（自动聚焦时序）；
  - `apps/admin-web/src/index.css`（深色 KDoc token 桥接扩展到 `.snippet-body-preview .kdoc-body`）；
  - `apps/admin-web/src/tests/p2-t098-snippet-acceptance-regressions.test.ts`（新增 3 项回归）；
  - `docs/issues/evidence/P2-T098*`（脚本 / 报告 / 证据）与批次收口文档（Spec / Plan / `phase-2/README.md` / `DEPENDENCIES.md` / `registry.json` / `STATUS.md`）。
- **工作区注意**：分支 `codex/admin-workspace-layout` 仍**未 push**；工作区另含他任务既有未提交改动（`packages/ui/src/components/dialog.tsx` 的 `size="full"` 与 `AssetViewer.tsx` / `ImageLightbox.tsx` / `ImageCropModal.tsx` 接线、`packages/ui/tests/components-interactive.test.ts` 新增用例），**不得 reset / 覆盖 / 清理**。
- **批次文档状态行**：`docs/design/snippet-dual-mode-insertion-spec.md`（Delivered）、`docs/plans/snippet-dual-mode-insertion-plan.md`（Delivered / Closed）、`docs/issues/phase-2/README.md#p2-e22`、`docs/issues/DEPENDENCIES.md`（2026-11-27 P2-E22 段）、`STATUS.md` Immediate Next Steps 第 13 条与 Phase Status 表。

## 3. 非目标边界（Non-goals）

- 不重开已关闭的 Phase 0～8 历史 Gate，不改写 `P8-EXIT` V1 发布就绪独立评估口径。
- 不改动后端 API / OpenAPI 契约 / 数据库迁移 / `packages/kdoc-renderer`；`P2-E22` 全程零契约变更，后续若需契约面变化必须另立 Issue。
- 不向远端 `push`、不自行合并分支、不自动开始新批次任务。
- 不把本批次的“副本插入”当作放宽 `FAQ_ANSWER_RESTRICTION` 或允许浮动 `latest` 引用的依据；`snippetRef` 仍严格固定同项目、同语种、精确已批准修订。

## 4. 可直接复制的下一会话启动提示词

```text
请严格遵守 AGENTS.md 与 docs/README.md 的分层阅读协议，先读取 docs/issues/registry.json 与
docs/issues/handoffs/P2-E22-closeout-next-session.md，确认当前没有 Planned / Ready 任务。

任务背景：P2-E22「复用内容（Snippet）双模式插入与解除关联」已收口（P2-T096～P2-T098 全部
Done / self_review_passed，真实栈 Chromium + @axe-core/playwright 连续两轮 23/23 PASS / 0
unverified）。分支 codex/admin-workspace-layout 本地未 push，工作区另含他任务未提交改动
（packages/ui dialog size="full" 接线等），严禁 reset、覆盖或清理。

请先向我确认下一步意图，再执行以下之一（未获明确调度前不要自动开工）：
1) 审查/整理本批未提交改动的提交边界（按任务拆分 commit，不 push）；
2) 复跑 `node docs/issues/evidence/P2-T098-acceptance.mjs` 与根级
   `pnpm validate-contracts && pnpm codegen:check && pnpm lint && pnpm test && pnpm build` 做独立复核；
3) 由我指定新的 Batch / Issue：先按 AGENTS.md 建 Spec + Plan + registry 登记，再从首项开始。

边界：不重开 Phase 0～8 历史 Gate，不改写 P8-EXIT 发布就绪口径，不改后端/OpenAPI/迁移/
packages/kdoc-renderer，不 push、不自行合并分支。
```

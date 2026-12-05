# Next Session Handoff — P2-E27 批次收口（画板内容块 / drawingBlock）

- 交接生成时间：2026-12-05
- 当前分支：`codex/drawing-board-block`
- 批次状态：`P2-E27` 已完成收口；`P2-T121`～`P2-T126` 全部 `Done` / `self_review_passed`
- 收口证据：[`P2-T126.md`](../evidence/P2-T126.md) · 机读报告 [`P2-T126-report.json`](../evidence/P2-T126-report.json)
- 本批次未合并、未 push：等待用户调度

## 1. 当前进度摘要

- `P2-T121`～`P2-T125`：Vendored Tarball 接入、KDoc `drawingBlock` / Publication V3 / OpenAPI `0.95.0` / 迁移 `0002`、Core 画板运行时、共享渲染与 Document/Snippet/FAQ 工作台、导出导入/搜索/AI/孤儿清理，均已 Done。
- `P2-T126`：真实隔离全栈（PostgreSQL 17.2 + RustFS + Meilisearch + Core + Worker + 多站点 Renderer + `/admin/` + Chromium/axe）连续两轮各 **58 checks / 0 fail / 0 unverified / 0 pageerror / axe 0 critical·serious**；空库 `0001..0002` 与存量 `0001→0002` 136 张既有表逐字节 md5 无损升级；三个生产镜像真实构建并通过运行态验真。
- 根级 `validate-contracts` / `codegen:check` / `db:smoke` / `db:constraints` / `core:integration` / `worker:smoke` / `lint` / `test` / `build` 全部 exit `0`。
- 验收暴露并修复的真实缺陷（全部有回归测试）：
  1. 读者搜索 Manifest 文档 `body` 的 drawing refs 未收集，读者索引缺画板图元文字；
  2. 工作台 axe serious：画布缺角色、缩放标签与可见百分比不匹配、`设计模式` 低对比度（修复位于本地 `drawing-board` 源仓库并重建 Vendored Tarball）；
  3. 工作台关闭后 Esc 焦点落回 body（画板卡片不可聚焦 + Radix 卸载焦点覆盖）；
  4. 批注按钮 `label-content-name-mismatch`；
  5. Dockerfile 在源码改动后重复拉依赖（已改为 manifest-first + pnpm/Go cache mounts）。
- `P2-T126` 同时收口了工作区中此前未提交的 `Publication` 归档 `drawings[]` 准入校验与回归测试。

## 2. 关键代码与契约锚点

- 收口任务与证据：[`P2-T126.md`](../phase-2/P2-T126.md) · [`P2-T126.md`](../evidence/P2-T126.md) · [`P2-T126-acceptance.mjs`](../evidence/P2-T126-acceptance.mjs) · [`P2-T126-report.json`](../evidence/P2-T126-report.json)
- 决策与规格：[ADR-064](../../adr/ADR-064-drawing-board-block.md) · [Spec §7](../../design/drawing-board-block-spec.md) · [实施计划](../../plans/drawing-board-block-plan.md)
- 容器构建：[`backend.Dockerfile`](../../../deploy/docker/backend.Dockerfile)（`server`/`worker`）· [`site-renderer.Dockerfile`](../../../deploy/docker/site-renderer.Dockerfile)
- 本次修复：
  - 读者搜索：[`text.go`](../../../backend/internal/search/text.go)、[`reader_project.go`](../../../backend/internal/search/reader_project.go)、[`search_test.go`](../../../backend/internal/search/search_test.go)；
  - 焦点与无障碍：[`drawingNodeView.ts`](../../../packages/kdoc-editor/src/core/drawingNodeView.ts)、[`useDrawingEditorHost.tsx`](../../../apps/admin-web/src/components/editor/useDrawingEditorHost.tsx)、`DocumentEditor.tsx`、`ContentReviewWorkbench.tsx`；
  - Vendored Tarball：[`sync-drawing-board-tarball.mjs`](../../../scripts/sync-drawing-board-tarball.mjs)、`vendor/packages/drawing-board-designer-0.2.0.tgz`（sha256 `75e97e1d3820f0d479d696cb280d61401c718fd8aa8d2c3c1d3cf57c15515a40`）；
  - 归档准入：[`publication_activation.go`](../../../backend/internal/core/publication_activation.go)、[`publication_public.go`](../../../backend/internal/core/publication_public.go)、[`publication_activation_drawings_test.go`](../../../backend/internal/core/publication_activation_drawings_test.go)。

## 3. 非目标与重要约束

- 本批次不再新增产品功能；`P2-E27` 已收口，后续变更应走新 Issue / 新批次。
- 若需再次更新 Vendored Tarball：先修改本地 `drawing-board` 源仓库并运行其 designer 测试，再执行 `node scripts/sync-drawing-board-tarball.mjs`；只提交 `vendor/packages/*.tgz`、`pnpm-lock.yaml` integrity 与 `tools/codegen/manifest.json`，不要把源仓库的 `.scratch/` 变更带入 DocFabric。
- Docker 构建依赖层缓存设计：`pnpm install` 只依赖锁文件与各 workspace `package.json`，源码在安装后复制；修改 Dockerfile 时不要破坏该层序，否则全量验收会重新拉包。
- Go 命令固定 `PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH" GOTOOLCHAIN=local`。
- 验证证据以真实隔离栈两轮 + 根级九门禁为准；截图/单测不能替代权限与发布原子性结论。

## 4. 下一会话可直接复制的启动提示词

```text
请按 AGENTS.md 与 docs/README.md 的分层阅读协议加载上下文：
1. docs/issues/registry.json（确认 P2-E27 的 P2-T121～P2-T126 均为 Done）；
2. docs/issues/evidence/P2-T126.md 与 docs/issues/handoffs/P2-E27-closeout-next-session.md；
3. docs/adr/ADR-064-drawing-board-block.md、docs/design/drawing-board-block-spec.md、docs/plans/drawing-board-block-plan.md。

当前分支为 codex/drawing-board-block，P2-E27 已收口但未合并/未 push。请先检查 git status 与本次提交，确认没有遗漏应提交的文件；不要 reset 或覆盖已有工作。然后按用户新指令执行：若用户要求合并/推送，先复核两轮验收与根级九项门禁证据再操作；若用户调度下一批次，按 registry 中新任务授权启动。不得自行开始未授权任务。
```

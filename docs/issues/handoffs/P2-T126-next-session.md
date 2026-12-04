# Next Session Handoff — P2-T126（画板内容块全闭环真实隔离栈联合验收、`0001→0002` 无损升级与容器构建验证）

- 交接生成时间：2026-12-04
- 当前分支：`codex/drawing-board-block`
- 前置完成任务：[`P2-T121`](../phase-2/P2-T121.md)、[`P2-T122`](../phase-2/P2-T122.md)、[`P2-T123`](../phase-2/P2-T123.md)、[`P2-T124`](../phase-2/P2-T124.md)、[`P2-T125`](../phase-2/P2-T125.md)（已于 2026-12-04 标记 `Done` / `self_review_passed`，证据见 [`P2-T125.md`](../evidence/P2-T125.md)）
- 下一可执行任务：[`P2-T126`](../phase-2/P2-T126.md)（当前保持 `Planned`，等待用户授权启动）

## 1. 当前进度摘要

- **`P2-T125` 已收口**：
  - `backend/internal/transfer/` 已完整支持 `drawingBlock` 的 Typst PDF（矢量 `.svg` / `.png` 回退 / 安全占位）、OOXML `.docx`（`.png` 嵌入 / 安全降级）、EPUB（`.svg` 嵌入）、单篇 Markdown 与 Space Markdown ZIP 成对 `.svg` + `.drawing.json` 导出及异步导入重建新 `drawingId` (`v1`)；
  - `backend/internal/search/` 已将 `drawingBlock.title` 与 `drawing_revisions.extracted_text` 纳入管理端与读者端搜索纯文本与 Chunk 索引，保持双端索引物理隔离；
  - `backend/internal/ai/`（`kdoc_translate.go`、`kdoc_conv.go`、`kdoc_stream.go`、`cross_entity.go`）已将 `drawingBlock` 列为受保护非文本块，结构化翻译原样透传 `(drawingId, version)`，非翻译路径仅降级安全单行标题且不泄露图元坐标 JSON；
  - `backend/internal/worker/drawing_cleanup.go` 与 `backend/cmd/worker/main.go` 已上线 24h 保护期零引用孤儿画板版本清理，覆盖 RustFS 三产物清理、版本回退与父行回收，并在 `pnpm worker:smoke` 真实 PostgreSQL 17.2 中通过验证。
- **全批次能力已就绪待联调**：`P2-T121`～`P2-T125` 涵盖的 Vendored Tarball 离线构建、OpenAPI `0.95.0` / 迁移 `0002`、Core/Worker 运行时、共享渲染与三端编辑/读者端消费、导入导出/搜索/AI/清理已全部落地，仅剩 [`P2-T126`](../phase-2/P2-T126.md) 全栈隔离联合验收与镜像构建收口整个 `P2-E27`。

## 2. 关键代码与契约锚点

- 验收目标 Issue 与规划：
  - [`docs/issues/phase-2/P2-T126.md`](../phase-2/P2-T126.md)
  - [`docs/adr/ADR-064-drawing-board-block.md`](../../adr/ADR-064-drawing-board-block.md)
  - [`docs/design/drawing-board-block-spec.md`](../../design/drawing-board-block-spec.md) §7
  - [`docs/plans/drawing-board-block-plan.md`](../../plans/drawing-board-block-plan.md) §5、§6
- 容器与编排：
  - [`deploy/docker/backend.Dockerfile`](../../../deploy/docker/backend.Dockerfile)（`--target server` 与 `--target worker`，含 `vendor/` 离线拷贝、`/admin/` 内嵌与离线 `typst`/Noto CJK/`mitex`）
  - [`deploy/docker/site-renderer.Dockerfile`](../../../deploy/docker/site-renderer.Dockerfile)（需确认零 `@drawing-board/designer` 残留）
- 参考联合验收脚本先例：
  - [`docs/issues/evidence/P2-T120-acceptance.mjs`](../evidence/P2-T120-acceptance.mjs)（`P2-E26` 全栈容器 + Chromium + `@axe-core/playwright` + 双库无损升级先例）

## 3. 非目标与重要约束

- `P2-T126` 不引入新产品功能或新契约字段；若联合验收发现真实缺陷，可就地修复并补充回归测试，同步重跑全部受影响验证。
- 必须实测：
  1. 空库 `0001..0002` + 存量 `0001→0002` 逐表 `md5(row_to_json)` 无损升级演练；
  2. 真实 `backend.Dockerfile`（`server` / `worker`）与 `site-renderer.Dockerfile` 构建及容器内联调（含离线 Typst PDF 真矢量画板导出）；
  3. 连续两轮全栈 Playwright + `@axe-core/playwright` 端到端矩阵（Document/Snippet/FAQ 工作台 5 个 DedicatedWorker 无 404、`Cmd+Z` 版本回退、Revision 锁版与 Diff/批注、读者端零 `@drawing-board/designer` JS 与零 Core 请求、导出导入往返/搜索/AI/权限与安全反例、`1440×900` & `390×844` × 明暗双主题）；
  4. 根目录 `validate-contracts`、`codegen:check`、`db:smoke`、`db:constraints`、`core:integration`、`worker:smoke`、`lint`、`test`、`build` 全退出码 `0`。
- Go 工具链命令需显式指定：`PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH" GOTOOLCHAIN=local`。
- 收口 `P2-T126` 时同步将 `docs/design/drawing-board-block-spec.md` 与 `docs/plans/drawing-board-block-plan.md` 头部状态更新为收口态，并产出 `docs/issues/handoffs/P2-E27-closeout-next-session.md`。

## 4. 下一会话启动提示词（可直接复制）

```text
请严格遵守 AGENTS.md 与 docs/README.md 的分层阅读协议，按 L0→L2 顺序加载：
1. docs/issues/registry.json（确认 P2-T121～P2-T125 为 Done，P2-T126 为 Planned）
2. docs/issues/phase-2/P2-T126.md、docs/issues/handoffs/P2-T126-next-session.md 与 docs/issues/phase-2/README.md#p2-e27
3. docs/adr/ADR-064-drawing-board-block.md、docs/design/drawing-board-block-spec.md（§7）与 docs/plans/drawing-board-block-plan.md（§5、§6）
4. 参考验收脚本先例 docs/issues/evidence/P2-T120-acceptance.mjs

请在当前分支 `codex/drawing-board-block` 上开始执行 P2-T126（画板内容块全闭环真实隔离栈联合验收、0001→0002 无损升级与容器构建验证）：
1. 构建并验证 `deploy/docker/backend.Dockerfile`（`server` 与 `worker` 目标）和 `deploy/docker/site-renderer.Dockerfile`（确认 Vendored Tarball 离线构建与 `/admin/` 内嵌、worker 离线 Typst 编译、`site-renderer` 零 `@drawing-board/designer`）；
2. 编写并执行 `docs/issues/evidence/P2-T126-acceptance.mjs`，在一次性隔离全栈（PostgreSQL 17.2 + RustFS + Meilisearch + Core + Worker 容器 + Multi-site Renderer + `/admin/` + Chromium & `@axe-core/playwright`）完成空库 `0001..0002` 与存量 `0001→0002` 逐表 `md5(row_to_json)` 无损升级演练及连续两轮端到端联合验收矩阵，输出 `docs/issues/evidence/P2-T126-report.json`；
3. 若验收暴露真实缺陷，就地修复并补充回归单测后重跑连续两轮验收；
4. 使用 `PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH" GOTOOLCHAIN=local` 运行根级 `pnpm validate-contracts && pnpm codegen:check && pnpm db:smoke && pnpm db:constraints && pnpm core:integration && pnpm worker:smoke && pnpm lint && pnpm test && pnpm build` 全部 exit 0，留存 `docs/issues/evidence/P2-T126.md`、更新 `drawing-board-block-spec.md` 与 `drawing-board-block-plan.md` 收口状态、生成批次收口交接 `docs/issues/handoffs/P2-E27-closeout-next-session.md`，自审收口 `P2-T126` 与 `P2-E27` 并提交本次任务代码（不要合并或 push，等待用户调度）。
```

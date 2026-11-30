# P2-T113 Handoff — 阶段 2 文档导入全闭环与双向往返真实栈联合验收（阶段 2 收口项）

- 生成时间：2026-11-30
- 基线分支与提交：`codex/document-import-export`（`P2-T103`～`P2-T112` 与插入项 `P2-T114` 均已完成并**本地提交**，未 push）
- 下一待执行任务：**[`P2-T113`](../phase-2/P2-T113.md)**（阶段 2 文档导入全闭环与双向往返真实栈联合验收），在 [registry.json](../registry.json) 处于 **`Ready`**，等待新会话用户授权启动

## 1. 当前进度摘要

阶段 1 `P2-E24`（`P2-T103`～`P2-T108`）已收口；阶段 2 `P2-E25` 已完成五项（含 2026-11-30 用户直报插入项 `P2-T114`）：

- **`P2-T109`**（Done / `self_review_passed`）：OpenAPI `0.89.0`（242 操作 / 790 cases / 1802 protocol cases / 50 sequences），4 个导入端点、27 个 Schema、5 个导入错误码、19 项 `ImportWarningCode`，零迁移变更。
- **`P2-T110`**（Done / `self_review_passed`）：纯 Go 导入解析引擎（`goldmark` MD / 对称 ZIP 建树 / OOXML `.docx`）。
- **`P2-T111`**（Done / `self_review_passed`，证据 [P2-T111.md](../evidence/P2-T111.md)）：Core 4 端点真实实现（两步预检 + 确认落盘 + 强 `If-Match` 覆盖）+ 图片 SHA-256 去重/SSRF 降级 + Worker `import_markdown_zip` 批量建树 + 暂存 1h 回收；`core:integration` 242/242 操作真实抓包，3868 响应。
- **`P2-T112`**（Done / `self_review_passed`，证据 [P2-T112.md](../evidence/P2-T112.md)）：Admin-Web 两步导入向导（`ImportSpaceWizardModal` 接入空间工作台/目录树节点/文档台账下拉）+ 文档内覆盖对比弹窗（`ImportOverwriteModal` 复用 `KdocDiffView` + `If-Match` + `412 ContentConflictDialog`）+ 任务抽屉 `importResult` 与自动刷新 + `OverlayFocusRestorer` 菜单焦点回退修复；`admin-web` 683/683 PASS，Chromium 1440/390 明暗双主题 + `@axe-core/playwright` 0 溢出 / 0 `critical`/`serious`。
- **`P2-T114`**（Done / `self_review_passed`，证据 [P2-T114.md](../evidence/P2-T114.md)）：导出 PDF 排版调优（`10.5pt` + 四周边距 `22mm` + `leading: 0.85em` + `spacing: 1.2em` + `justify: true` + `cjk-latin-spacing: auto` + H1 `0.6em`，容器实测基线距 `16.62pt = 1.58×`、每行 `≤44` 汉字）、文内 `#<blockId>` 锚点跳转修复（零悬空 label）、英文 locale 页脚 `Page X of Y`/目录 `Contents` 与思源黑体（`Noto Sans CJK SC`）单正文字族拍板；`P2-T113` 联合验收需一并回归中英文导出 PDF 与文内锚点真实栈产物（需重新构建 `docfabric-worker` 镜像或确保包含更新后 `template.typ` / `generator.go` 的二进制）。

`P2-T113` 为 `P2-E25` 与整个文档导入导出体系（`P2-E24` + `P2-E25`）的真实隔离全栈联合验收与收口任务。

## 2. 关键代码与契约锚点

- 阶段 1 真实栈联合验收样板（可直接参照隔离基础设施与连续两轮断言结构）：
  - `docs/issues/evidence/P2-T108-acceptance.mjs`、`docs/issues/evidence/P2-T108.md`
  - 隔离容器拓扑：PostgreSQL 17.2（`postgres@sha256:3267c505...` 或同仓脚本 `scripts/db-smoke.mjs`）+ RustFS（`scripts/object-storage.mjs`）+ Meilisearch + 真实 `docfabric-server` + 真实 `docfabric-worker`（含离线 Typst，参考 `P2-T105`/`P2-T108`）+ 生产构建 `apps/admin-web/dist` 同源 `/api` 代理 + 可控本地图片 HTTP Mock（验证外链转存 + SSRF 拦截降级）+ Chromium & `@axe-core/playwright`。
- 阶段 2 导入端点与 UI `data-testid` 锚点：
  - 空间入口：`[data-testid="space-import-btn"]`、节点菜单 `[data-testid="tree-import-node-<nodeId>"]`、文档台账 `[data-testid="doc-import-dropdown-btn"]` → `[data-testid="doc-create-import-item"]`；
  - 导入向导：`import-space-step-1`、`import-space-upload-input`、`import-space-step-2`、`import-archive-tree`、`import-tree-folded-<path>`、`import-archive-link-stats`、`import-blocking-errors`、`import-space-submit-btn`、`import-space-done`、`import-space-jump-doc-btn`、`import-space-reupload-btn`；
  - 文档覆盖：`editor-more-menu` → `editor-import-overwrite-item`、`import-overwrite-step-1`、`import-overwrite-upload-input`、`import-overwrite-step-2`、`import-overwrite-diff-container`、`import-overwrite-apply-btn`、412 冲突弹窗 `ContentConflictDialog`；
  - 任务抽屉：`transfer-jobs-drawer`、`transfer-job-import-result-<jobId>`。

## 3. 非目标边界（Non-goals for P2-T113）

- 除非在真实栈联调中确证发现阻塞性真实 Bug（需如实记录根因、修复并附回归单测），否则不得擅自修改 OpenAPI `0.89.0`、数据库迁移（保持 `0066` / 133 表）或扩写新需求。
- 不在本任务中启动 AI 能力二期或在线协同 Yjs；不重开 Phase 0～8 历史 Gate。
- 未经用户授权不 `git push`、不合并分支、不改写历史。

## 4. 收尾与本地提交要求（必须遵守，逐任务传播）

任务收尾（标记 Done）时必须在当前分支 `codex/document-import-export` **本地提交本次任务的全部代码与文档**，提交后 `git status` 必须干净：

- `git add` 范围 = 验收脚本 `docs/issues/evidence/P2-T113-acceptance.mjs` + 机读报告 `docs/issues/evidence/P2-T113-report.json` + 证据 `docs/issues/evidence/P2-T113.md` + 批次收口交接 `docs/issues/handoffs/P2-E25-closeout-next-session.md` + `P2-T113` Issue Execution Record + `docs/issues/registry.json` + `STATUS.md` 快照 + `spec`/`plan`/`DEPENDENCIES`/phase-2 README 状态行（以及如有修复的源码与回归测试）；
- 提交信息用 `test(p2-t113): ...` 或 `feat(p2-t113): ...` 风格，正文记录验证命令与退出码；**绝不 `git add -A`**，不 `git push`、不合并、不改写历史；
- 交付回复中报告 commit SHA 与批次收口摘要。

## 5. 可直接复制使用的下一会话启动提示词

```text
请严格遵守 AGENTS.md 与 docs/README.md 的分层阅读协议，按 L0→L2 顺序加载：
1. docs/issues/registry.json（确认 P2-T113 为 Ready，依赖 P2-T112 与 P2-T114 均已 Done）
2. docs/issues/phase-2/P2-T113.md 与 docs/issues/handoffs/P2-T113-next-session.md
3. docs/adr/ADR-061-document-import-export-and-typst-publishing.md、docs/design/document-import-export-spec.md、docs/plans/document-import-export-plan.md
4. docs/issues/evidence/P2-T108.md、docs/issues/evidence/P2-T108-acceptance.mjs（参照隔离全栈拓扑与连续两轮 E2E 门禁）、docs/issues/evidence/P2-T111.md、docs/issues/evidence/P2-T112.md 与 docs/issues/evidence/P2-T114.md

任务目标：在当前分支 codex/document-import-export 上正式认领并完成 P2-T113「阶段 2 文档导入全闭环与双向往返真实栈联合验收」，并完成 P2-E25 批次收口。

执行要求：
1. 开始前将 docs/issues/registry.json 与 docs/issues/phase-2/P2-T113.md 状态更新为 In Progress 并登记 Owner 与基线；
2. 编写并执行真实隔离全栈联合验收脚本 docs/issues/evidence/P2-T113-acceptance.mjs（PostgreSQL + RustFS + Meilisearch + 真实 Go Core + 真实 Worker + 生产构建 apps/admin-web/dist 同源代理 + 可控图片 HTTP Mock + Playwright Chromium & @axe-core/playwright），连续两轮运行全绿（0 fail / 0 unverified / 0 pageerror / @axe-core/playwright 0 critical·serious）：
   - 单篇新建导入：真实 .md（含公式/表格/代码块/外链图）与真实 .docx（Heading 1-3/多级列表/合并表格/内嵌图/Unsupported 元素告警）两步预检确认落库并在编辑器打开；
   - 双向对称往返闭环：从含纯 Folder、目录类文档（带子文档）、图片与跨文档 documentLink 的源 Space 导出整库 Markdown ZIP → 导入全新目标 Space → 校验目录类文档对称还原、树层级一致、同包 documentLink 指向新 Space 对应新 documentId 且可跳转、图片入目标素材目录；
   - SHA-256 图片去重（二次导入同图仅保留 1 个 Asset 并报 image_deduplicated）、外链抓图成功/SSRF 拦截或关闭降级不阻断导入；
   - 11 层超深 ZIP 与路径穿越 ZIP 预检拦截且不可提交、ZIP 暂存包过期后 commit 返回 410 并有重传引导；
   - 文档内覆盖草稿：KdocDiffView 融合/并排/源码三视图切换、正常携带 If-Match 应用（确认不产生 Revision 且不改已批准版本与线上 Publication）、并发修改触发 412 进入 ContentConflictDialog 冲突保留与确认恢复；
   - 权限/归档与检索联动：Viewer/Reviewer 导入 403 且 UI 隐藏、归档 Space/Project 导入 409 且入口禁用、导入后管理端搜索命中新文档且已激活 Publication 零变化；
   - 视口与无障碍：1440×900 与 390×844 × 明/暗双主题 0 横向溢出、Escape 焦点恢复、@axe-core/playwright 0 critical/serious；
3. 产出机读报告 docs/issues/evidence/P2-T113-report.json 与验收证据 docs/issues/evidence/P2-T113.md；
4. 在 PATH 前置 /Users/xiaogang/sdk/go1.25.5/bin、GOTOOLCHAIN=local 下跑通全套根级门禁：
   `pnpm validate-contracts && pnpm codegen:check && pnpm db:smoke && pnpm db:constraints && pnpm core:integration && pnpm worker:smoke && pnpm lint && pnpm test && pnpm build` 全部 exit 0；
5. 按 Review → 自审 → Done 收口，同步 P2-T113 Execution Record、registry.json、STATUS.md 快照、spec/plan/DEPENDENCIES/phase-2 README 状态行，并生成批次收口交接 docs/issues/handoffs/P2-E25-closeout-next-session.md；
6. 任务完成后本地提交本次任务的全部代码与文档（按任务范围精准 git add，绝不 git add -A，不 push、不合并），提交后 git status 必须干净，并在交付回复中报告 commit SHA。
```

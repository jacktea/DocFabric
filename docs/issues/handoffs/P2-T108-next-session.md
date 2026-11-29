# P2-T108 Handoff — next candidate

- 生成时间：2026-11-29
- 基线分支与提交：`codex/document-import-export`，`P2-T103`～`P2-T107` 均已完成并**本地提交**（未 push）
- 下一待执行任务：**[`P2-T108`](../phase-2/P2-T108.md)**（阶段 1 文档导出全闭环真实栈联合验收与 `0065→0066` 升级演练），当前在 [registry.json](../registry.json) 处于 **`Ready`** 状态，等待新会话用户授权启动

## 1. 当前进度摘要

- **`P2-T103`（`Done` / `self_review_passed`）**：OpenAPI `0.88.0` / 迁移 `0066`（`document_transfer_jobs`）/ Codegen / 协议 fixtures / 7 个导出与任务操作契约，证据 [P2-T103.md](../evidence/P2-T103.md)。
- **`P2-T104`（`Done` / `self_review_passed`）**：纯 Go 导出引擎 `backend/internal/transfer/`、`markdown/`、`docx/`，证据 [P2-T104.md](../evidence/P2-T104.md)。
- **`P2-T105`（`Done` / `self_review_passed`）**：Typst PDF 出版引擎 `backend/internal/transfer/typst/` 与 `worker` 离线容器升级，证据 [P2-T105.md](../evidence/P2-T105.md)。
- **`P2-T106`（`Done` / `self_review_passed`）**：Core 导出 API、Worker 异步导出流水线与 24h 制品留存清理，证据 [P2-T106.md](../evidence/P2-T106.md)。
- **`P2-T107`（`Done` / `self_review_passed`，自审）**：Admin-Web 全触点导出界面、整库配置弹窗与任务抽屉，证据 [P2-T107.md](../evidence/P2-T107.md)：
  - 新增 `apps/admin-web/src/services/transferService.ts`（同步导出 + `X-DocFabric-Export-Warnings` 解析 + `Idempotency-Key` 异步提交 + 轮询/取消/鉴权下载 + 403/404/409/410/422/503 错误映射 + 事件广播）。
  - 新增 `apps/admin-web/src/components/transfer/`（`DocumentExportMenu.tsx`、`ExportSpaceModal.tsx`、`TransferJobsDrawer.tsx`、`transferLabels.ts`），接入 `ContentEditorActionBar` / `DocumentEditor`、`RevisionHistoryModal`、`SpaceWorkspaceView`、`SpaceTreePanel` 与 `ProjectAppShell` TopBar。
  - 验证：`admin-web` lint (`189` TSX verified) / test (**677/677**) / build 全部 exit `0`，根级 `pnpm lint && pnpm test && pnpm build` exit `0`（仅真实栈浏览器 E2E 归 `P2-T108` 未验证）。

## 2. 关键设计与代码锚点（`P2-T108` 联合验收直接依赖）

- **数据库与迁移**：`backend/migrations/0066_document_transfer_jobs.sql`（空库 `0001..0066` 与存量 `0065→0066` 升级演练）。
- **容器与离线 Typst**：`deploy/docker/backend.Dockerfile`（`server` 目标保持 `distroless/static-debian12` 零 shell；`worker` 目标基于 `debian:bookworm-slim` 内置离线 `typst` + Noto CJK + `mitex`）；`deploy/compose.yaml`。
- **Core & Worker 运行时**：`backend/internal/core/document_export.go`、`transfer_jobs.go`、`backend/internal/worker/transfer_jobs.go`、`transfer_cleanup.go`。
- **Admin-Web 关键 `data-testid` 锚点**：
  - 单篇 & 修订导出：`document-export-menu`、`document-export-menu-markdown` / `-docx` / `-pdf`、`revision-export-menu-<rev>`；
  - 整库 & 子树导出：`space-export-btn`、`space-detail-export-btn`、`tree-export-subtree-<nodeId>`、`export-space-form`、`export-space-format-<pdf|docx_zip|markdown_zip>`、`export-space-locale`、`export-space-content-mode`、`export-pdf-paper-size`、`export-pdf-cover-title`、`export-pdf-cover-subtitle`、`export-space-pick-logo-btn`、`export-pdf-include-cover`、`export-pdf-include-toc`、`export-pdf-toc-depth`、`export-pdf-number-sections`、`export-pdf-header-text`、`export-pdf-footer-text`、`export-space-submit-btn`、`export-space-error`；
  - 任务抽屉：`topbar-transfer-jobs-btn`、`topbar-transfer-active-badge`、`transfer-jobs-drawer`、`transfer-drawer-status-filter`、`transfer-job-item-<jobId>`、`transfer-job-warnings-toggle-<jobId>`、`transfer-job-download-<jobId>`、`transfer-job-cancel-<jobId>`、`transfer-job-expired-<jobId>`、`transfer-job-error-<jobId>`、`transfer-drawer-close`。

## 3. 非目标边界（Non-goals for P2-T108）

- 不在本任务中引入阶段 2 导入功能（归 `P2-E25`：`P2-T109`～`P2-T113`）。
- 不重开 Phase 0～8 历史 Gate，不改写 V1 发布就绪独立评估口径。
- 未获用户明确授权，不 `git push`、不合并分支、不自动开启 `P2-T109`。

## 4. 收尾与本地提交要求（必须遵守，用户 2026-11-29 明确，逐任务传播）

- 任务收尾（标记 Done）时必须在当前分支 `codex/document-import-export` **本地提交本次任务的全部代码与文档**，提交后 `git status` 必须干净：
  - `git add` 范围 = 本任务代码/验收脚本/报告 + `P2-T108` Issue Execution Record + `docs/issues/evidence/P2-T108.md` + 下一任务 `docs/issues/handoffs/P2-T109-next-session.md` + `docs/issues/registry.json` + `STATUS.md` 快照条目/Immediate Next Steps + `spec`/`plan`/`DEPENDENCIES`/phase-2 README 状态行；
  - 提交信息用 `feat(p2-t108): ...` 风格，正文记录验证命令与退出码；**绝不 `git add -A`**，不 `git push`、不合并、不改写历史；
  - 交付回复中报告 commit SHA 与下一任务启动提示词。
- 生成 `P2-T109-next-session.md` 时，必须把同样的「任务完成后本地提交本次任务代码」要求写入其启动提示词。

## 5. 可直接复制使用的下一会话启动提示词

```text
请严格遵守 AGENTS.md 与 docs/README.md 的分层阅读协议，按 L0→L2 顺序加载：
1. docs/issues/registry.json（确认 P2-T108 为 Ready，依赖 P2-T107 已 Done）
2. docs/issues/phase-2/P2-T108.md 与 docs/issues/handoffs/P2-T108-next-session.md
3. docs/adr/ADR-061-document-import-export-and-typst-publishing.md、docs/design/document-import-export-spec.md、docs/plans/document-import-export-plan.md
4. 参考既有真实栈联合验收脚本范式（如 docs/issues/evidence/P2-T102-acceptance.mjs 或 P2-T090 相关验收脚本）以及 deploy/docker/backend.Dockerfile、deploy/compose.yaml

任务目标：在当前分支 codex/document-import-export 上正式认领并完成 P2-T108「阶段 1 文档导出全闭环真实栈联合验收与 0065→0066 升级演练」。

执行要求：
1. 开始前将 docs/issues/registry.json 与 docs/issues/phase-2/P2-T108.md 状态更新为 In Progress 并登记 Owner 与基线；
2. 完成双库迁移演练：空库 0001..0066 全量迁移校验，以及存量库 0065 预置多 Space/文档/修订/素材/归档数据后执行前向迁移 0065→0066 的逐字节无损验证；
3. 验证 deploy/docker/backend.Dockerfile 双目标构建（server 保持 distroless 零 shell，worker 在 --network none 离线环境下完成真实 Typst PDF 编译）；
4. 编写可复现真实栈联合验收脚本 docs/issues/evidence/P2-T108-acceptance.mjs（输出 P2-T108-report.json），在真实隔离 PostgreSQL + RustFS + Core + 内嵌 Typst 的 Worker + 生产构建 admin-web + Chromium & @axe-core/playwright 中连续两轮全绿 PASS（0 fail / 0 unverified / 0 pageerror / axe 0 critical/serious），完整实测：
   - 单篇 20 类 KDoc 块（合并表格/边框底色/代码/Callout/Steps/Tabs/Details/图片/公式/snippetRef/documentRef）三格式与历史 Revision 导出；
   - 整库带目录 Typst PDF（封面、Logo、页眉页脚、章节编号、真实页码目录、PDF 书签树、跨文档内部跳转、中文与公式渲染）；
   - 整库 Word ZIP / Markdown ZIP（目录类文档 <name>/<name>.ext 对称结构、空目录剪枝、相对链接与图片）；
   - approved/latest_draft 告警与跳过、无权文档 100% 零泄露、Viewer 单篇可导但整库 403 且 UI 隐藏、非发起人下载 403/管理员 200、已归档 Space/Project 可导出、24h 过期清理后返回 410 GONE；
   - 1440×900 与 390×844 × 浅/深双主题零横向溢出与键盘焦点/Escape 关闭恢复；
5. 若验收暴露真实缺陷，就地修复并补充回归单测；
6. 跑通 `pnpm validate-contracts && pnpm codegen:check && pnpm db:smoke && pnpm db:constraints && pnpm core:integration && pnpm lint && pnpm test && pnpm build`（PATH 前置 /Users/xiaogang/sdk/go1.25.5/bin，GOTOOLCHAIN=local）；
7. **任务完成后本地提交本次任务的代码（硬性要求）**：按任务范围 `git add`（验收脚本/报告/缺陷修复 + P2-T108 Execution Record + evidence + P2-T109 handoff + registry.json + STATUS.md 快照 + spec/plan/DEPENDENCIES/phase-2 README 状态行），以 `feat(p2-t108): ...` 风格提交并在正文记录验证命令与退出码；绝不 `git add -A`，不 push、不合并；提交后 `git status` 必须干净，并在交付回复中报告 commit SHA；
8. 按 Review → 自审 → Done 收口，同步 P2-T108 Execution Record、registry.json、docs/issues/evidence/P2-T108.md，并生成阶段 2 首项 P2-T109-next-session.md（保持 P2-T109 Ready 待授权，且其启动提示词必须包含本地提交要求）。
```

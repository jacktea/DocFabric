# 交接 — 下一任务 P8-T018（轮询统一收口、SSE 断流修复、Blob URL 泄漏与静默吞错治理）

- 交接生成时间：2026-12-12
- 交接来源：[P8-T017](../phase-8/P8-T017.md) 收口（Done / `self_review_passed`）
- 下一任务：[P8-T018](../phase-8/P8-T018.md)（Wave 2 / [P8-E06](../phase-8/README.md#p8-e06)，当前 `Planned` / `outline`，**未开工**）
- 当前分支：`codex/perf-bugfix`（本地，未 push、未合并 `main`）

## 1. 当前进度摘要

- Wave 0 / Wave 1 全部 Done；Wave 2/3/4 的 `P8-T016`、`P8-T017`、`P8-T019`、`P8-T020`、`P8-T022`、`P8-T023` 与 Wave 5 的 `P8-T025` 已 Done 并合入本地分支；仅余 `P8-T018`、`P8-T021`、`P8-T024`、`P8-T026`。
- `admin-web` 已有统一请求层（`services/http.ts`：`requestJson`/`requestPaginated`、Problem+JSON、`(principal, scope, url)` 去重与 5s TTL、写后/计数事件精确失效、AbortSignal/超时）与 `utils/adaptivePoll.ts` 退避骨架；列表与选择器已迁服务端分页，20 处 `limit=100/50` 静默截断已治理。
- `P8-T019` 已拆分 `EditorSession` 正文/结构事件、缓存 `hasUnapprovedChanges`、`previewHost` memo、`documentRef` 单调度器；`P8-T023` 已给 Worker/AI 侧补 Fencing、超时与优雅停机（SSE 解析仍归本任务）。
- `P8-T025` 已同步 AGENTS/STATE-ACCEPTANCE-MATRIX/STATUS 基线；迁移 `0001`–`0009`、OpenAPI `0.100.0` / 292 操作。

## 2. 下一任务的目标与代码锚点

规格以 [P8-T018.md](../phase-8/P8-T018.md) 为准，开工时把 Specification 从 `outline` 升为 `execution`。锚点：

- 8 处轮询：`PublicationBuildPanel.tsx`、`SitePublicationTab.tsx`、`SitePreviewTab.tsx`、`TransferJobsDrawer.tsx`、`ProjectAppShell.tsx`、`DocumentReferencePicker.tsx`、`AssetViewer.tsx`、`AssetCleanupControl.tsx`、`OrganizationNotificationsView.tsx`。
- SSE：`apps/admin-web/src/services/aiService.ts`（`parseAiAuthoringSseStream` / `parseProjectAiAskSseStream` / `parseVariantTranslationSseStream`；意外断流必须 `onError`，abort 时 `reader.cancel()`，跨 chunk `\r\n` 与畸形帧）。
- 泄漏：`AssetViewer.tsx`（卸载 abort + 延迟 `revokeObjectURL`）、`AssetManagementView.tsx`、`AssetPickerModal.tsx`、裸 `setTimeout`（`AssetManagementView` 6 处、`MembersPermissionsView` 1 处、`OrganizationMembersView` 5 处）。
- 静默吞错：`SiteSourcesTab`/`SiteNavigationTab`/`SiteThemeTab`/`SiteEntrypointsTab`/`AssetManagementView`/`MembersPermissionsView`/`GovernanceDashboardView`/`Generate*Modal`/`FaqManagementView`/`FaqEditorView`/`SnippetManagementView`/`DocumentManagementView`/`previewHost.ts` 等 20+ 处 `.catch(() => [])/{}`；`OrganizationNotificationsView` 写操作 401/403/404 收敛受限视图。
- 既有测试：`src/tests/*.test.ts`（node `--experimental-strip-types`）；`adaptivePoll` 相关回归与 perf-bugfix 用例需同步。新 TSX 文件登记 `check-ui-boundaries` inventory。

## 3. 非目标与边界

- 不改后端 SSE 格式或 `kdoc-editor` 的 `DocumentRefNodeView`（归 `P8-T019`，已完成）。
- 不改服务端契约与 `packages/core-client` 生成物；不做路由拆包（`P8-T021`）或巨型组件拆分（`P8-T024`）。
- 只做本地提交；严禁 push、合并 `main`。外部清理可能删除 `/Users/xiaogang/tmp` 下 worktree，务必按切片提交。

## 4. 环境与常用命令

- 根目录 `pnpm test` / `pnpm lint` / `pnpm build`；Go 命令带 `PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH" GOTOOLCHAIN=local`，Go 测试 cwd 为 `backend`。
- `pnpm lint` 含 prettier + `tsc --noEmit` + UI 边界/卫生守卫；改完先格式化。
- 不要删除开发栈 `docfabric-dev-*` 与其他项目栈；遗留 `docfabric-<task>-*` 可清理。新 worktree 放在 `/Users/xiaogang/github/jacktea/DocFabric-wt/`。

## 5. 可直接复制的下一会话启动提示词

```text
在 DocFabric 仓库分支 codex/perf-bugfix 上执行 P8-T018（8 处轮询统一收口、AI SSE 断流修复、AssetViewer Blob URL 泄漏与 20+ 处静默吞错治理）。

先读：AGENTS.md → docs/README.md → docs/issues/registry.json 中 P8-T018 条目 → docs/issues/phase-8/P8-T018.md → 本交接文件 → docs/issues/evidence/P8-T016.md 与 P8-T017.md（请求层/分页现状）。

要求：
1. 开工前把 P8-T018.md 的 Specification 从 outline 升为 execution，在 registry.json 登记 Owner、In Progress 与基线提交；清点 Issue 引用行号。
2. 按 Scope 全量实现：轮询统一复用 adaptivePoll（visibility 暂停 + inFlight + 永久错误中止 + 卸载清理），修复 PublicationBuildPanel/SitePublicationTab 误刷、SitePreviewTab 永久轮询、TransferJobsDrawer 覆盖分页、ProjectAppShell 双监听、DocumentReferencePicker 白屏、AssetViewer/AssetCleanupControl 关闭后轮询；SSE 断流回调 onError、abort 时 cancel reader、跨 chunk CRLF 与畸形 JSON；Blob URL 卸载 abort 与延迟 revoke、裸 setTimeout 清理；20+ 处吞错区分 404/401/403/500 并给可恢复反馈。
3. 不改后端 SSE 格式、契约、core-client、路由拆包或巨型组件拆分。
4. 为每条 AC 写可复现测试：SSE 中途断开报错而非“完成”；加载更多 5 秒不被重置；无进行中构建时不每 1.5s 刷 sites；AssetViewer 关闭 abort 且 createObjectURL 零泄漏。
5. 中文文档与提交；跑 pnpm test、pnpm lint、pnpm build；完成后自审并注明「自审」，写 evidence、填 Execution Record、同步 registry/STATUS/phase README，并为下一候选任务生成交接文件。只做本地提交，严禁 push 或合并 main。
```

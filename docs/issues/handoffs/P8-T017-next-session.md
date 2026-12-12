# 交接 — 下一任务 P8-T017（列表/选择器真服务端分页、300ms 防抖与消灭 `listAll`/18+ 截断）

- 交接生成时间：2026-12-12
- 交接来源：[P8-T016](../phase-8/P8-T016.md) 收口（Done / `self_review_passed`）
- 下一任务：[P8-T017](../phase-8/P8-T017.md)（Wave 2 / [P8-E06](../phase-8/README.md#p8-e06)，当前 `Planned` / `outline`，**未开工**）
- 当前分支：`codex/perf-bugfix`（本地，未 push、未合并 `main`）

## 1. 当前进度摘要

- Wave 0 / Wave 1 全部 Done；Wave 2～5 已启动：`P8-T016`（`http.ts` 共享缓存/去重、全量 `AbortSignal`、侧栏/总览 `/counts` 接入，[证据](../evidence/P8-T016.md)）、`P8-T020`（site-renderer ManifestIndex/前置 304，[证据](../evidence/P8-T020.md)）、`P8-T022`（Analytics 增量重算与历史表清理 + 迁移 `0008`，[证据](../evidence/P8-T022.md)）已 Done 并合入本地分支。
- `P8-T019`、`P8-T023` 正在独立 worktree 实现；`P8-T017` 依赖的 `P8-T014`、`P8-T015`、`P8-T016` 均已 Done。
- `admin-web` 现已有统一请求层 `apps/admin-web/src/services/http.ts`：`requestJson` / `requestPaginated`、Problem+JSON、`(principal, scope, url)` In-Flight 去重与 5s 短 TTL 缓存、写后按 scope 失效、`invalidateHttpCache(scope, urlPart)` 供 `NAV_COUNTS_CHANGED_EVENT` 精确刷新；`AuthProvider` 登录/登出时 `setHttpPrincipal` 清缓存。

## 2. 下一任务的目标与代码锚点

规格以 [P8-T017.md](../phase-8/P8-T017.md) 为准，开工时把 Specification 从 `outline` 升为 `execution`。2026-12-12 核对过的锚点：

- 主力列表：`SnippetManagementView.tsx`、`snippetService.ts`、`snippetPickerModel.ts`、`SnippetEditorView.tsx`、`DocumentManagementView.tsx`、`FaqManagementView.tsx`、`SpaceListView.tsx`、`DocumentDeepLinkResolver.tsx`、`TeamsHub.tsx`、`App.tsx`。
- 18+ 截断点：`MembersPermissionsView.tsx`、`ApiTokensView.tsx` + `apiTokenService.ts`、`IdentityIntegration.tsx` + `identityService.ts`、`SiteSourcesTab.tsx`、`SiteManagementView.tsx`、`GovernanceDashboardView.tsx`、`ApiDefinitionDetailView.tsx`、`DocumentEditor.tsx`（`:938,2191` 附近）、`editorService.ts`、`faqService.ts`、`snippetService.ts`、`assetService.ts`、`OrganizationNotificationsView.tsx`、`ProjectAppShell.tsx`、`FaqManagementView.tsx`、`SpaceMetadataFields.tsx`、`siteDistributionService.ts`。
- 服务端契约：Wave 1 的 `GET /projects/{id}/counts` 与列表 `total`、服务端筛选/排序/轻量摘要已经可用；`NextCursor` 是签名令牌，每页读取查询时刻的已提交数据（跨页并发写入可能漏项/重复，客户端须按此语义处理）。
- 既有测试会以源码文本断言壳层/服务行为（`src/tests/*.test.ts`）；改调用点时同步更新，不要弱化断言。新 TSX 文件须登记 `check-ui-boundaries` inventory；新图标登记 `LUCIDE_ICON_MAP`。

## 3. 非目标与边界

- 不拆前 6 大巨型组件文件结构（归 `P8-T024`）；不调整 `DocumentEditor` 内部 KDoc 输入热路径（归 `P8-T019`）。
- 不改服务端契约与 `packages/core-client` 生成物；需要契约变化时先停下报告。
- 不做轮询/SSE/Blob 泄漏治理（归 `P8-T018`）。
- 只做本地提交；严禁 push、合并 `main`。

## 4. 环境与常用命令

- 根目录 `pnpm test` / `pnpm lint` / `pnpm build`；Go 命令带 `PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH" GOTOOLCHAIN=local`，Go 测试 cwd 为 `backend`。
- `pnpm lint` 含 prettier + `tsc --noEmit` + UI 边界/卫生守卫；改完先格式化。
- 测试使用 `node --experimental-strip-types --test src/tests/*.test.ts`，避免 strip-types 不支持的语法。
- 不要删除开发栈 `docfabric-dev-*` 与其他项目栈（`airedge-*`、`redis7`、`postgres14_22`）；遗留 `docfabric-<task>-*` 容器可 `docker rm -f -v`。

## 5. 可直接复制的下一会话启动提示词

```text
在 DocFabric 仓库分支 codex/perf-bugfix 上执行 P8-T017（列表/选择器真服务端分页与 300ms 防抖、消灭 listAll/4N 风暴与 18+ 处 limit=100 静默截断）。

先读：AGENTS.md → docs/README.md → docs/issues/registry.json 中 P8-T017 条目 → docs/issues/phase-8/P8-T017.md → 本交接文件 → docs/issues/evidence/P8-T016.md → docs/adr/ADR-073-stateless-keyset-list-pagination.md。

要求：
1. 开工前把 P8-T017.md 的 Specification 从 outline 升为 execution，在 registry.json 登记 Owner、In Progress 与基线提交；清点 Issue 引用行号是否仍准确。
2. 按 Scope 全量实现：Snippet/Document/FAQ/Space 列表与选择器的服务端分页+筛选+300ms 防抖；TeamsHub 组织成员接口与 memo；DocumentDeepLinkResolver 稳定依赖；18+ 处 limit=100/50 静默截断全部补分页/检索；ApiDefinitionDetailView 并行化与竞态守卫。
3. 复用 P8-T016 的 requestJson/requestPaginated 与 AbortSignal；不做 P8-T018/P8-T019/P8-T024 范围。
4. 为每条 AC 写可复现测试或请求计数证据：200 Snippet 初始 ≤3 请求且防抖 300ms；列表切页/搜索只触发单页请求；TeamsHub 编辑态不被父重渲染清空；150 成员/Token/OIDC/修订历史可完整翻页无静默丢失。真实栈计数无法隔离验证时如实记录，由 P8-T026 复核。
5. 中文文档与提交；跑 pnpm test、pnpm lint、pnpm build；完成后自审并注明「自审」，写 evidence、填 Execution Record、同步 registry/STATUS/phase README，并为下一候选任务生成交接文件。只做本地提交，严禁 push 或合并 main。
```

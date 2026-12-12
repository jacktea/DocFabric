# 交接 — 下一任务 P8-T016（`admin-web` `http.ts` 共享缓存/去重、Service `AbortSignal` 与 `counts` 接入）

- 交接生成时间：2026-12-12
- 交接来源：[P8-T015](../phase-8/P8-T015.md) 收口（Done / `self_review_passed`）
- 下一任务：[P8-T016](../phase-8/P8-T016.md)（Wave 2 / [P8-E06](../phase-8/README.md#p8-e06)，当前 `Planned` / `outline`，**未开工**）
- 当前分支：`codex/perf-bugfix`（本地，基于 `main` @ `2f5cdb67`；未 push、未合并 `main`）

## 1. 当前进度摘要

- Wave 0（`P8-T009`～`P8-T012`）与 Wave 1 的 `P8-T013`、`P8-T014`、`P8-T015` 均已 Done / `self_review_passed` 并本地提交；Wave 1 至此全部完成。十项根门禁在 `P8-T015` 收口时全部 exit 0（[证据](../evidence/P8-T015.md)）。
- `P8-T013` 交付迁移 `0007` 与 OpenAPI `0.99.0`：`GET /projects/{projectId}/counts`、`GET /organizations/{organizationId}/counts`、列表可选 `total`、服务端筛选排序与轻量摘要模式。
- `P8-T014` 把 17 张 `*_list_snapshots` 表停用并迁为无状态签名 Keyset 分页（[ADR-073](../../adr/ADR-073-stateless-keyset-list-pagination.md)）；`nextCursor` 为签名令牌，每页读取已提交数据。
- `P8-T015` 消除了后端高频读的 N+1，把对象存储 I/O 移出数据库事务，并把 OpenAPI 升至 `0.100.0`（[ADR-074](../../adr/ADR-074-conditional-get-and-out-of-transaction-object-io.md)）：35 个 JSON 读与 6 个字节读支持 `If-None-Match` → `304`。
- `admin-web` 在这三个任务里**未改动**；服务端契约与生成类型（`packages/core-client`）已就位。

## 2. 下一任务的目标与代码锚点

规格以 [P8-T016.md](../phase-8/P8-T016.md) 为准，开工时先把 Specification 从 `outline` 升为 `execution`。2026-12-12 核对过的锚点：

- `apps/admin-web/src/services/http.ts` 共 67 行，尚无统一请求/缓存层；`apps/admin-web/src/services/*.ts` 里 17 个 Service 各自复制了 `private async request<T>`（Issue 写 18 个，开工时按实际清点）。
- `apps/admin-web/src/services/documentService.ts`：`listAll`（`:773` 附近）、`listSpaces`（`:798`）、`private loadSpacesFor`（`:849`）——Issue 指出的「失败 Promise 永久毒化」与「缺失 `projectId` 隔离」都在这里。
- `apps/admin-web/src/utils/navCounts.ts:10` 定义 `NAV_COUNTS_CHANGED_EVENT`；`apps/admin-web/src/components/shell/ProjectAppShell.tsx` 消费它做局部刷新（`:239` 附近）。
- 会受影响的既有测试（`apps/admin-web/src/tests/`）：`org-nav-counts.test.ts`、`project-overview.test.ts`、`document-service-http.test.ts`、`remediation-http-services.test.ts`、`hub-and-shell-invariants.test.ts`。其中若干以源码文本断言壳层行为（例如 `shell.includes("NAV_COUNTS_CHANGED_EVENT")`），改壳层时需同步。
- 计数接口：`getProjectCounts`（`ProjectCounts`：`spaces`、`documents`、`pendingReviewDocuments`、`faqs`、`snippets`、`assets`、`apiDefinitions`、`sites`、`members`）与 `getOrganizationCounts`（`OrganizationCounts`：`projects`、`teams`、`members`、`oidcConfigured`、`oidcEnabled`），均按调用者最小权限过滤——无权限的空间/文档不计入。类型在 `packages/core-client/src/schema.gen.ts`。
- 可选接入：`0.100.0` 起带强 `ETag` 的 `GET` 支持 `If-None-Match` → `304`（见 [api/PROTOCOL.md](../../../api/PROTOCOL.md) 首节）。本任务只要求「同 URL 并发只发 1 次」；是否让短 TTL 缓存携带 `If-None-Match` 属于 `P8-T017` 或之后的决定，不要在本任务里顺手扩大范围。

## 3. 非目标与边界

- 不修改文档/FAQ/Snippet/空间列表页内的表格假分页与局部选择器（归 `P8-T017`）；不做路由级拆包（归 `P8-T021`）。
- 不改服务端契约与 `packages/core-client` 的生成物；需要契约变化时先停下报告。
- 严禁未经授权合并 `main`、push 远端；只做本地提交。
- 遗留的测试容器（`docfabric-<task>-*`）可 `docker rm -f -v`；**不要**删除开发栈 `docfabric-dev-*` 与其他项目的栈（`airedge-*`、`redis7`、`postgres14_22`、`req-proto-*`）。
- 17 张快照表已停用但未物理删除；MCP 写工具上传与 Worker 进程内的对象 I/O 仍在事务内（归 Wave 4）。均不在本任务处理。

## 4. 环境与常用命令

- 所有 Go / 根目录 pnpm 命令带 `PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH" GOTOOLCHAIN=local`。
- 验证：`pnpm test`、`pnpm lint`、`pnpm build`（在 `/Users/xiaogang/github/jacktea/DocFabric` 下）；Issue 的 AC 需要真实请求数证据——可用 `pnpm dev` 的开发栈加浏览器网络面板，或 `scripts/` 下既有的真实栈脚本。
- 改 `packages/ui` 后需先 build 再 `vite --force`；新 TSX 须登记 inventory（`check-ui-boundaries` 硬失败）；新图标名须登记 `LUCIDE_ICON_MAP`。

## 5. 可直接复制的下一会话启动提示词

```text
在 DocFabric 仓库分支 codex/perf-bugfix 上执行 Wave 2 首项 P8-T016（admin-web http.ts 共享缓存/去重、Service 全量 AbortSignal 与侧栏/总览 counts 接入）。

先读：AGENTS.md → docs/README.md → docs/issues/registry.json 中 P8-T016 条目 → docs/issues/phase-8/P8-T016.md → 本交接文件 docs/issues/handoffs/P8-T016-next-session.md → docs/issues/evidence/P8-T015.md 与 docs/adr/ADR-073-stateless-keyset-list-pagination.md。

要求：
1. 开工前把 P8-T016.md 的 Specification 从 outline 升为 execution，在 registry.json 登记 Owner、In Progress 与基线提交（当前 HEAD）；清点 Issue 里引用的文件行号是否仍准确并写进规格。
2. 按 P8-T016.md 的 Scope 全量实现：http.ts 统一 requestJson / requestPaginated / Problem+JSON 解析、按 (principal, scope, url) 隔离的 In-Flight 去重与短 TTL 缓存及精确键失效、统一超时与 AbortSignal 透传；全部 HTTP Service 的 AbortSignal；ProjectAppShell、App.tsx、ProjectOverviewView / OnboardingService 接入 /counts，修复 loadSpacesFor 的失败毒化与 projectId 隔离。
3. 不改服务端契约与 core-client 生成物；不碰列表页假分页与选择器（归 P8-T017）、不做路由拆包（归 P8-T021）。缓存键必须包含 principal 与项目/组织 scope，切换主体或项目不得串读。
4. 为每条验收标准写可复现的测试或真实请求计数证据：冷启动进总览并发请求 ≤ 6；同页多组件同 URL 底层 fetch 仅 1 次；loadSpacesFor 失败后可重试恢复且切项目不串缓存。
5. 全部回复、计划、提交说明用简体中文；不展示完整思维链，需要时给 3–6 条中文推理摘要；实质性结论标注 1–5 级置信度。
6. 跑 pnpm test、pnpm lint、pnpm build 及其余根门禁；完成后自审并注明「自审」，再标 Done：写 docs/issues/evidence/P8-T016.md、填 Execution Record、同步 registry.json 与阶段 README、STATUS.md 快照章节，并为下一候选任务生成交接文件。只做本地提交，严禁 push 或合并 main。
```

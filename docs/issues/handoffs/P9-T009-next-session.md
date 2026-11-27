# P9-T009 Next Session Handoff — 双端右侧多轮问答抽屉、`Cmd/Ctrl+K` 融合与同源 `/_gateway/ai/*`

- 生成时间：2026-11-27
- 上一任务：[P9-T008](../phase-9/P9-T008.md)（当前在 [registry.json](../registry.json) 中为 **Review**，分支 `codex/phase-9-ai`；详见下方关闭条件说明）
- 下一待授权候选任务：[P9-T009](../phase-9/P9-T009.md)（当前在 [registry.json](../registry.json) 中保持 **Planned**，须用户明确授权后再认领进入 `In Progress`）

## 1. 当前进度与 P9-T008 收尾前置提示

- **P9-T008 已完成全部服务端实现与契约落地**（OpenAPI `0.85.0` / 227 operations）：
  - `pnpm validate-contracts`、`pnpm codegen:check`、`cd backend && go test -count=1 ./internal/ai/... ./internal/search/... ./internal/core/... ./internal/server/...`、`pnpm lint`、`pnpm test`、`pnpm build` 全部退出码 `0`；
  - 真实 PostgreSQL + RustFS + Meilisearch `v1.55.0` 中的 `TestAiRagAndHybridSearchIntegration`（4.13s）已 PASS（证据见 [P9-T008.md](../evidence/P9-T008.md)）；
  - **唯一未闭合项**：运行窗口（`07:35–08:10 CST` / `23:35–00:10 UTC`）触发了既有 Phase 8 测试 `TestAnalyticsEventsIntegration/search_aggregation_and_retention_boundary`（[zzzzzzzzzzzzzz_analytics_events_integration_test.go#L390](../../../backend/internal/server/zzzzzzzzzzzzzz_analytics_events_integration_test.go#L390)）在 UTC 23:00–00:59 期间 `cutoff.Add(±time.Hour)` 跨日引发的既有脆弱断言，致使 `pnpm core:integration` 退出码 `1` 并中断在 `LIVE_CONTRACT` 227 操作实时检验前。开始 `P9-T009` 前（或在 UTC `01:00–22:59` 窗口重跑 `PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH" GOTOOLCHAIN=local pnpm core:integration` 通过 exit `0` 后），可将 `P9-T008` 从 `Review` 置为 `Done`。

## 2. 关键代码与契约锚点

- **OpenAPI `0.85.0` 与 TS Client**：
  - [api/openapi.yaml](../../../api/openapi.yaml)、[packages/core-client/src/schema.gen.ts](../../../packages/core-client/src/schema.gen.ts)：
    - `searchProject` / `searchSite` 新增可选 `searchMode`（`"hybrid" | "keyword_fallback"`）与命中可选 `blockId`、`headingPath`；
    - `POST /projects/{projectId}/ai/ask`（`askProjectAi`）与 `POST /public/sites/{siteId}/ai/ask`（`askPublicSiteAi`）SSE：`event: delta`（`{ text }`）、`event: citations`（`{ citations: AiCitation[] }`，含 `index`/`kind`/`id`/`title`/`headingPath`/`blockId?`/`route?`/`snippet`）、`event: done`（`{ finishReason: "stop" | "length" | "cancelled" | "grounded_refusal", usage }`）、`event: error`（`{ code, message, status }`）；其中 `grounded_refusal` 必不发射 `citations` 帧。
    - 写作 `POST /projects/{projectId}/ai/authoring/stream` 在 `useProjectKnowledge=true` 且项目开启 `knowledgeAssistantEnabled` 时，由真实 `coreAuthoringContextProvider` 注入授权知识并回传 `citations` 及 `done.contextMeta.knowledgeAvailable=true`。
- **Site Renderer 既有网关与入口锚点**：
  - [apps/site-renderer/src/lib/sameOriginGateway.ts](../../../apps/site-renderer/src/lib/sameOriginGateway.ts)（同源代理规范：公开剥离凭证、受限透传凭证并加 `Cache-Control: no-store, private` + `Vary: Cookie, Authorization`、`browserAccess.direct=false` 零 `siteId`/`coreBaseUrl` 泄露）
  - [apps/site-renderer/src/lib/quickSearch.ts](../../../apps/site-renderer/src/lib/quickSearch.ts)（`Cmd/Ctrl+K` 弹层及块锚点跳转）
  - [apps/site-renderer/src/layouts/ReaderLayout.astro](../../../apps/site-renderer/src/layouts/ReaderLayout.astro)（5 套模板与明暗令牌）
- **Admin Web 既有锚点**：
  - `apps/admin-web/src/components/shell/`、`apps/admin-web/src/components/search/`、`apps/admin-web/src/services/aiService.ts` 与 `packages/kdoc-editor` 行内 AI 写作浮层（「参考项目知识库」开关）。

## 3. 非目标边界（Non-goals）

- 浏览器严禁直接访问 Core 内部地址或直连 Meilisearch（维持 `pnpm validate-contracts` 搜索隔离静态扫描 `browser.violations: 0`）；
- `apps/site-renderer` 公开 HTML 继续保持零 `siteId` / `coreBaseUrl`；`external_static` 导出站点或未启用 `reader_qa_enabled` 的站点零 AI 触发器；
- 不在前端或数据库持久化聊天历史或暴露 API Key。

## 4. 下一会话可直接复制的启动提示词

```text
请先复跑 PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH" GOTOOLCHAIN=local pnpm core:integration 完成 P9-T008（当前为 Review）的退出码 0 收口闭环并置 Done（如仍遇 Phase 8 既有 TestAnalyticsEventsIntegration 23:00-00:59 UTC 跨日时窗问题请如实汇报后再推进），然后执行 P9-T009（双端右侧多轮问答抽屉、Cmd/Ctrl+K 融合与同源 /_gateway/ai/*）。粘贴本提示词即授权在当前分支 codex/phase-9-ai 本地推进并本地提交（不 push）。

按 AGENTS.md 分层阅读协议加载：docs/issues/registry.json（P9-T008 & P9-T009 条目）→ docs/issues/phase-9/P9-T009.md → docs/issues/handoffs/P9-T009-next-session.md → docs/adr/ADR-053-unified-site-runtime-and-entrypoints.md → docs/adr/ADR-058-site-templates-appearance-and-reader-ux.md → docs/adr/ADR-059-ai-authoring-translation-and-rag-knowledge-assistant.md（D7）→ docs/design/ai-capabilities-spec.md §5.3 & §6。

环境前置要求：所有 Go / codegen / validate-contracts / core:integration / 根级 lint-test-build 命令均须显式前置 PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH" GOTOOLCHAIN=local。

核心实施范围：
1. apps/site-renderer：实现同源 SSE 代理 /{mountPrefix}/_gateway/ai/ask（公开去凭证、受限透传 Cookie/Authorization + Cache-Control: no-store, private + Vary，401/403 零泄露，429 透传 Retry-After）；结合站点 AI 配置与运行模式在 5 套模板 Header.astro、Cmd/Ctrl+K（quickSearch.ts）接入「向 AI 提问」与右侧多轮问答抽屉（sessionStorage 按挂载前缀保留最近 5 轮、流式输出与中断、grounded_refusal 样式、#blockId 引用卡片直达高亮、轻量反馈），确保未开启 reader_qa_enabled 与 external_static 离线导出零 AI 入口，保持 HTML 零 siteId/coreBaseUrl 及 5 模板 × 明暗 × 1440/390 响应式布局。
2. apps/admin-web：Project Shell 顶栏接入「知识助手」抽屉（消费 POST /projects/{projectId}/ai/ask SSE，引用直达 Document 编辑器/FAQ 详情并高亮定位），全局搜索消费 searchMode / blockId / headingPath，联动 P9-T005 写作浮层在组织 Embedding 就绪且项目开启 knowledge_assistant_enabled 时点亮「参考项目知识库」。
3. 运行验证：pnpm --filter @docfabric/site-renderer lint && pnpm --filter @docfabric/site-renderer test && pnpm --filter @docfabric/site-renderer build && pnpm --filter @docfabric/admin-web lint && pnpm --filter @docfabric/admin-web test && pnpm --filter @docfabric/admin-web build && pnpm validate-contracts && pnpm lint && pnpm test && pnpm build（全部退出码 0）。完成后更新 docs/issues/evidence/P9-T009.md、自审置 Done、为 P9-T010 生成交接文件并在本地提交（不 push）。
```

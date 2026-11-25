# P9-T002 下一会话交接与启动提示词

> 用法：在新会话中直接粘贴下方「下一会话启动提示词」代码块即可授权并启动 `P9-T002`。

## 当前进度摘要

- **分支与基线**：`codex/phase-9-ai`（本地提交含 `P9-T001`，未 push；`main@dce66763` 已合并 `codex/site-templates-and-ux` 与 Phase 9 立项提交 `62d3a26d` 并推送 `origin/main`）。
- **前置任务状态**：
  - `P9-T001`（**Done / `self_review_passed`**，[证据](../evidence/P9-T001.md)）：已完成 OpenAPI `0.82.0`（`198` 操作、AI 配置/探活/任务/用量封闭 Schema、只写 `apiKey` + 只读 `hasApiKey`、`If-Match` 强 ETag 语义）、`api/PROTOCOL.md`（通用 SSE 事件帧 `delta`/`citations`/`done`/`error` 与 `429` 限流头规范）、全量正反 fixtures（`646` cases / `1402` protocol entries / `48` sequences）、Go/TS codegen（`backend/internal/coreapi/api.gen.go` & `packages/core-client/src/schema.gen.ts`）、Core `501` 桩（`backend/internal/core/ai_stubs.go`）及前向迁移 `0062_ai_foundation.sql`（`62` 迁移 / `130` 表：`organization_ai_settings`、`project_ai_settings`、`site_ai_settings`、`ai_jobs`、`ai_usage_events`），并通过 `toolchain:check`、`validate-contracts`、`codegen:check`、`db:smoke`、`db:constraints`、`lint`、`test`、`build` 全绿。

## 下一任务（P9-T002）代码锚点与实施提醒

- **目标文档**：按 `AGENTS.md` 分层阅读协议加载 `docs/issues/registry.json`（`P9-T002`）→ `docs/issues/phase-9/P9-T002.md` → `docs/adr/ADR-059-ai-authoring-translation-and-rag-knowledge-assistant.md`（D1、D2、D8）→ `docs/design/ai-capabilities-spec.md` §2 → `docs/plans/ai-capabilities-plan.md`。
- **关键代码锚点**：
  - `backend/internal/ai/`（新建）：OpenAI-Compatible HTTP/SSE 客户端（`/v1/chat/completions` 流式/非流式、`/v1/embeddings`、超时与 `context.Context` 取消传播）；Provider 解析器（`organization_ai_settings` 优先 + 复用 `backend/internal/core/identity.go` `sealSecret`/`openSecret` 加解密 + `DOCFABRIC_AI_CHAT_*` / `DOCFABRIC_AI_EMBEDDING_*` 环境兜底，**绝不把平台全局 Key 发送给组织自定义域名**）；复用 `backend/internal/core/site_runtimes.go` 的 `validateRuntimeURLSSRF` 与 `newSSRFSafeHTTPClient`（受 `DOCFABRIC_AI_ALLOW_PRIVATE` / `DOCFABRIC_AI_ALLOW_LOOPBACK` 控制）；公开站滑动窗口限流器与 `ai_usage_events` 零正文写入器 + 90 天清理命令。
  - `backend/internal/core/ai_stubs.go`（替换为真实实现）& `backend/internal/server/`：实现 OpenAPI `0.82.0` 的全部 12 个操作（强 ETag `If-Match` 412/428、Project 归档 409、非管理员 403、只写不回显明文 `apiKey`、变更审计），并在 `backend/internal/server/` 编写真实 PostgreSQL + Mock OpenAI Server 集成测试（`core:integration`）。
  - `apps/admin-web/`：组织设置新增「AI 与模型」页签（Org Admin 可配置与「测试连接」、成员只读见脱敏摘要、412 保留本地输入）、项目设置新增「AI 能力」开关区块、站点设置新增「AI 检索与问答」区块（含 `rateLimitRpm`），以及组织/项目 AI 用量统计卡片。
- **Go 工具链提示**：仓库要求 `Go 1.25.5`（调用 `go` / `pnpm toolchain:check` / `pnpm core:integration` 等命令时请显式前置 `PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH"` 与 `GOTOOLCHAIN=local`）。
- **非目标**：不实现编辑器行内 AI 写作浮层、KDoc 转换器或变体翻译（归 `P9-T003`～`P9-T005`），不创建 Chunk 向量投影或 RAG 问答接口（归 `P9-T007`～`P9-T009`）。

---

## 下一会话启动提示词（可直接复制使用）

```markdown
执行 **P9-T002**（AI 统一底座服务层与管理端配置 UI，`P9-E02` / 依赖 `P9-T001` 已 Done）。用户粘贴本提示词即授权将 `P9-T002` 从 `Ready` 转入 `In Progress`，继续在当前分支 `codex/phase-9-ai`（已含 `P9-T001` 交付）推进，**本地提交，不 push**。

按 `AGENTS.md` 分层阅读协议加载：`docs/issues/registry.json` 的 `P9-T002` 条目 → `docs/issues/phase-9/P9-T002.md` → `docs/adr/ADR-059-ai-authoring-translation-and-rag-knowledge-assistant.md` → `docs/design/ai-capabilities-spec.md` → `docs/plans/ai-capabilities-plan.md` → `docs/issues/handoffs/P9-T002-next-session.md`。先在 `registry.json` 与 `P9-T002.md` Execution Record 登记认领（Owner、开始状态 `In Progress`、基线 `codex/phase-9-ai@<HEAD>`）。

## 上游基线与边界提醒

1. `P9-T001`（`docs/issues/evidence/P9-T001.md`）已冻结 OpenAPI `0.82.0`（198 操作、`backend/internal/coreapi/api.gen.go` 与 `packages/core-client/src/schema.gen.ts` 已生成，Core 暂以 `backend/internal/core/ai_stubs.go` 返回 `501`）与前向迁移 `0062_ai_foundation.sql`（`organization_ai_settings`、`project_ai_settings`、`site_ai_settings`、`ai_jobs`、`ai_usage_events`）。
2. 全仓 Go 命令（含 `go test`、`core:integration`、`validate-contracts`、`lint`、`build`）均须显式前置 `PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH" GOTOOLCHAIN=local` 以匹配 `.go-version`（`Go 1.25.5`）。
3. 严守非目标：本项不实现编辑器行内 AI 写作 SSE / KDoc 转换器 / 变体翻译（归 `P9-T003`～`P9-T005`），不创建 Chunk 向量投影或 RAG 问答接口（归 `P9-T007`～`P9-T009`）。

## 推进要求

1. 在 `backend/internal/ai/` 实现 OpenAI-Compatible 客户端（Chat 流式/非流式、Embedding、探活、超时与取消）、Provider 分层解析与 `sealSecret`/`openSecret` 密文保护（`DOCFABRIC_AI_*` 兜底绝不把平台 Key 传至自定义 `baseUrl`）、复用 `validateRuntimeURLSSRF` / `newSSRFSafeHTTPClient` 的 SSRF 防护（受 `DOCFABRIC_AI_ALLOW_PRIVATE` / `DOCFABRIC_AI_ALLOW_LOOPBACK` 控制）、滑动窗口限流器与 `ai_usage_events` 零正文计量及 90 天清理。
2. 替换 `backend/internal/core/ai_stubs.go` 为真实 PostgreSQL 运行时实现，覆盖 OpenAPI `0.82.0` 全部 12 个操作（强 ETag `If-Match` 412/428、Project 归档 409、权限 403/404、只写不回显明文 `apiKey`），并在 `backend/internal/server/` 编写覆盖上述安全/并发/归档/SSRF/兜底/用量统计边界的集成测试。
3. 在 `apps/admin-web/` 完成组织设置「AI 与模型」页签（含测试连接、成员只读脱敏、412 保留本地输入）、项目设置「AI 能力」开关区块、站点设置「AI 检索与问答」区块及组织/项目 AI 用量统计卡片与单元测试（核对 shadcn/UI 边界与 `pnpm --filter @docfabric/admin-web lint/test/build`）。
4. 完成后运行 `cd backend && go test -count=1 ./internal/ai/... ./internal/core/... ./internal/server/...`、`pnpm core:integration`、`pnpm --filter @docfabric/admin-web lint && pnpm --filter @docfabric/admin-web test && pnpm --filter @docfabric/admin-web build`、`pnpm lint && pnpm test && pnpm build`（全部退出码 0），记录实测证据到 `docs/issues/evidence/P9-T002.md`，更新 `P9-T002.md`、`registry.json`（先 `Review` 再自审置 `Done`），推进下一就绪任务与交接文件并本地提交（不 push）。
```

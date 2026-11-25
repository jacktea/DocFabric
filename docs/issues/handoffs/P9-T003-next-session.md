# Handoff: P9-T003 Next Session

- Target Issue: [P9-T003](../phase-9/P9-T003.md) — `AI 写作 SSE 引擎、受控 KDoc 转换器与上下文插槽`（`P9-E03`；同批并行就绪候选：[P9-T004](../phase-9/P9-T004.md) `Worker 异步整篇 DocumentVariant 结构化翻译与乐观锁预览应用`）
- Upstream Completed:
  - [P9-T001](../phase-9/P9-T001.md)（Done，[证据](../evidence/P9-T001.md)）：OpenAPI `0.82.0` 基线、通用 SSE 帧与 `429` 规范、迁移 `0062_ai_foundation.sql`
  - [P9-T002](../phase-9/P9-T002.md)（Done，[证据](../evidence/P9-T002.md)）：`backend/internal/ai/` 底座（OpenAI-Compatible Chat/SSE/Embedding/Probe 客户端、SSRF 防护、分层 Provider/环境兜底、`sealSecret`/`openSecret`、滑动窗口限流、`ai_usage_events` 计量与 90 天清理）、Core 12 项基础 AI 操作及 `apps/admin-web/` 组织/项目/站点 AI 配置 UI
- Branch Baseline: `codex/phase-9-ai`（本地提交，未推送远端）

## Key Code & Contract Anchors

- 设计与契约规范：[ADR-059](../../adr/ADR-059-ai-authoring-translation-and-rag-knowledge-assistant.md)、[AI 能力技术方案](../../design/ai-capabilities-spec.md)、[AI 实施计划](../../plans/ai-capabilities-plan.md)、[api/openapi.yaml](../../../api/openapi.yaml)
- 后端 AI 底座与 Core 接入：[backend/internal/ai/client.go](../../../backend/internal/ai/client.go)（`ChatCompletionStream`）、[provider.go](../../../backend/internal/ai/provider.go)（`ResolveCapability`）、[usage.go](../../../backend/internal/ai/usage.go)、[ratelimit.go](../../../backend/internal/ai/ratelimit.go)、[backend/internal/core/ai.go](../../../backend/internal/core/ai.go)、[backend/internal/core/projects_http.go](../../../backend/internal/core/projects_http.go)
- KDoc 契约与转换规则：[packages/kdoc-schema/](../../../packages/kdoc-schema/)、[packages/kdoc-tiptap/](../../../packages/kdoc-tiptap/)、`backend/internal/kdoc/`
- 前端编辑器与 AI 服务：[apps/admin-web/src/components/editor/DocumentEditor.tsx](../../../apps/admin-web/src/components/editor/DocumentEditor.tsx)、[apps/admin-web/src/services/aiService.ts](../../../apps/admin-web/src/services/aiService.ts)

## Constraints & Non-Goals

- **工具链前置**：全仓 Go 命令与根级 `pnpm lint/test/build`、`pnpm core:integration`、`pnpm validate-contracts` 均须显式前置 `PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH" GOTOOLCHAIN=local`。
- **契约升级边界**：`P9-T003` 将 OpenAPI 推进至 `0.83.0`（新增 `documentAiAssist` 等接口与协议夹具并重新 codegen）；**禁止修改既定 KDoc 域模型格式与历史 0001..0062 已交付迁移**；块转换必须走受控 KDoc 校验与 Adapter，禁止向正文注入任意 HTML 或损坏既有稳定块 ID。
- **范围隔离**：`P9-T003` 不实现 Worker 异步整篇 `DocumentVariant` 结构化翻译（归 [P9-T004](../phase-9/P9-T004.md)，可作为同批已解锁候选单独认领）、不实现 FAQ AI 辅助草稿（归 [P9-T005](../phase-9/P9-T005.md)）、不创建向量 Chunk 投影或 RAG 问答（归 `P9-T007`～`P9-T009`）。
- **零正文日志规则**：`ai_usage_events` 与服务器日志严禁持久化或打印提示词、选中正文或生成文本。

## Copy-Pasteable Next Session Prompt

```text
请执行 P9-T003（AI 写作 SSE 引擎、受控 KDoc 转换器与上下文插槽，P9-E03 / 依赖 P9-T002 已 Done）。粘贴本提示词即授权将 P9-T003 从 Ready 转入 In Progress，在当前分支 codex/phase-9-ai 本地推进并本地提交（不 push）。

按 AGENTS.md 分层阅读协议加载：docs/issues/registry.json（P9-T003 条目）→ docs/issues/phase-9/P9-T003.md → docs/issues/handoffs/P9-T003-next-session.md → docs/adr/ADR-059-ai-authoring-translation-and-rag-knowledge-assistant.md → docs/design/ai-capabilities-spec.md → docs/plans/ai-capabilities-plan.md。先在 registry.json 与 P9-T003.md Execution Record 登记认领（Owner、In Progress、基线 codex/phase-9-ai@<HEAD>）。

环境前置要求：所有 Go / core:integration / validate-contracts / 根级 lint-test-build 命令均须显式前置 PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH" GOTOOLCHAIN=local。

核心实施范围：
1. OpenAPI 0.83.0（documentAiAssist 流式写作操作与契约用例/协议）及 Go/TS codegen，通过 pnpm validate-contracts 与 codegen:check。
2. 复用 backend/internal/ai/（ChatCompletionStream、ResolveCapability、限流与零正文 ai_usage_events），实现 SSE 写作引擎（meta/delta/preview/error/done 帧、客户端取消上游中断、零正文日志）与服务端受控 Markdown/结构化片段 -> 合法 KDoc 块转换器（保留现有规范 block_type，禁止任意 HTML）。
3. 在 apps/admin-web/ 编辑器完成行内 AI 写作上下文插槽、流式预览面板、插入/替换/追问再生成/取消交互及单测；在 backend/internal/server/ 补充 PG + Mock OpenAI SSE 集成测试。
4. 严格守住边界：不实现 Worker 整篇 DocumentVariant 翻译（P9-T004）、FAQ AI 草稿（P9-T005）或向量/RAG 检索（P9-E04）。完成后执行全套校验、记录 docs/issues/evidence/P9-T003.md、自审置 Done、生成下一交接文件并本地提交。
```

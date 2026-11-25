# P9-T001 下一会话交接提示词

> 用法：在新会话中（推荐模型：Hydrogen 或同级执行模型）直接粘贴以下提示词即可启动 Phase 9 AI 能力（`P9-E02`）首项任务 `P9-T001`。建议基于包含 `0061` / OpenAPI `0.81.0` 的当前干净基线新建 `codex/phase-9-ai` 分支推进，不 push。

---

执行 **P9-T001**（AI 底座契约与前向迁移收口：`OpenAPI 0.82.0` / 前向迁移 `0062_ai_foundation.sql` / Codegen，`P9-E02` / Phase 9 AI 能力第一项）。请先按 `AGENTS.md` 分层阅读协议加载：`docs/issues/registry.json` 的 `P9-T001` 条目 → `docs/issues/phase-9/P9-T001.md` → `docs/adr/ADR-059-ai-authoring-translation-and-rag-knowledge-assistant.md` → `docs/design/ai-capabilities-spec.md` → `docs/plans/ai-capabilities-plan.md`。先在 `registry.json` 与 `P9-T001.md` Execution Record 登记认领（Owner、开始状态 `In Progress`、基线分支与 commit），基于当前干净基线新建 `codex/phase-9-ai` 分支开工，本地开发不 push。

## 已冻结边界（勿重开拍板）

1. **两阶段交付顺序与本项边界**：
   - Phase 9 AI 总体顺序为「先 AI 写作与整篇变体翻译（`P9-E02`+`P9-E03`），后双端语义检索与 RAG 知识问答（`P9-E04`）」。
   - **本任务（`P9-T001`）仅做底座契约、前向迁移 `0062`、协议 fixtures 与 Go/TS codegen**，不实现 `backend/internal/ai/` 业务客户端、Core HTTP Handler 业务逻辑或前端设置 UI（归 `P9-T002`），不新增写作 SSE 端点（归 `P9-T003` / `0.83.0`）或 Chunk 向量表（归 `P9-T007` / `0063`）。
2. **OpenAPI `0.81.0` → `0.82.0`（增量非破坏）**：
   - 新增封闭 Schema：`AiProviderType`（`openai_compatible`）、`AiChatConfig`、`AiEmbeddingConfig`、`AiVisionConfig`（二期预留槽位）、`OrganizationAiSettings`、`ReplaceOrganizationAiSettings`（`apiKey` 只写，响应永不回显明文仅返回 `hasApiKey`）、`AiConnectionTestRequest`、`AiConnectionTestResult`、`ProjectAiSettings`、`ReplaceProjectAiSettings`、`SiteAiSettings`、`ReplaceSiteAiSettings`、`AiJob`、`AiJobType`（`translate_variant` 及二期预留值 `generate_faq_drafts`/`generate_api_guide`/`generate_asset_alt_text`）、`AiJobStatus`（`queued`/`running`/`succeeded`/`failed`/`cancelled`）、`AiUsageSummary`。
   - 新增操作：`GET/PUT /organizations/{orgId}/ai/settings`（强 ETag `If-Match`）、`POST /organizations/{orgId}/ai/test-connection`、`GET/PUT /projects/{projectId}/ai/settings`（强 ETag `If-Match`）、`GET/PUT /sites/{siteId}/ai/settings`（强 ETag `If-Match`）、`GET /projects/{projectId}/ai/jobs`、`GET /ai/jobs/{jobId}`、`POST /ai/jobs/{jobId}/cancel`、`GET /organizations/{orgId}/ai/usage`、`GET /projects/{projectId}/ai/usage`。
   - 同步更新 `api/PROTOCOL.md`（固定后续流式端点的通用 SSE 事件帧：`delta`、`citations`、`done`、`error` 与 `429` 限流头规范）、`api/README.md`、`api/fixtures/{cases,protocol}.json`，并运行 `pnpm codegen` 更新生成产物。
3. **前向迁移 `backend/migrations/0062_ai_foundation.sql`（历史 `0001`～`0061` 逐字节不变）**：
   - 新增 `organization_ai_settings`（`enabled` 默认 `false`、`chat_config`/`embedding_config`/`vision_config` jsonb + 各自加密字节列 `*_api_key_encrypted` + `metadata_version` + 闭合 JSON 校验触发器）；
   - 新增 `project_ai_settings`（`authoring_enabled`/`knowledge_assistant_enabled` 默认 `false`、`metadata_version`）与 `site_ai_settings`（`hybrid_search_enabled`/`reader_qa_enabled` 默认 `false`、`rate_limit_rpm` DEFAULT 20 CHECK `1..120`、`metadata_version`）；
   - 新增通用异步任务表 `ai_jobs`（`job_type`/`status` CHECK、`(status, available_at)` 与 `(project_id, created_at DESC)` 索引）；
   - 新增零正文计量审计表 `ai_usage_events`（只记组织/项目/站点/操作者/会话哈希/feature/model/token/latency/status/error_code，严禁存正文，建 `(organization_id, created_at)` 索引）；
   - 同步更新 `backend/migrations/manifest.json`、`backend/migrations/README.md`、`scripts/db-smoke.mjs`、`scripts/db-constraints.mjs`、`scripts/db-migrate.test.mjs`。

## 关键锚点

- `api/openapi.yaml`、`api/PROTOCOL.md`、`api/README.md`、`api/fixtures/{cases,protocol}.json`
- Codegen 产物：`backend/internal/coreapi/api.gen.go`、`packages/core-client/src/schema.gen.ts`、`tools/codegen/manifest.json`
- `backend/migrations/0062_ai_foundation.sql`、`backend/migrations/manifest.json`、`backend/migrations/README.md`、`scripts/db-*.mjs`

## 验证与收尾

- 仓库根运行：`pnpm toolchain:check && pnpm validate-contracts && pnpm codegen:check && pnpm db:smoke && pnpm db:constraints && pnpm lint && pnpm test && pnpm build`（Go 需使用仓库要求版本，全部退出码 0；同时确认 `0001..0061` 与既有 `kdoc-schema`/`publication-schema` 零改动）。
- 完成后记录实际命令与退出码到 `docs/issues/evidence/P9-T001.md`，更新 `P9-T001.md` Execution Record 与 `registry.json`（先 `Review`，自审复核后置 `Done`），将 `P9-T002` 置为 `Ready` 并生成 `docs/issues/handoffs/P9-T002-next-session.md`，本地提交不 push。

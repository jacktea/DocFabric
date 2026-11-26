# P9-T008 Next Session Handoff — 双端混合检索、Grounded RAG 问答后端（OpenAPI 0.85.0）与点亮写作知识库

- 生成时间：2026-11-26
- 上一已完成任务：[P9-T007](../phase-9/P9-T007.md)（`Done` / `self_review_passed`；分支 `codex/phase-9-ai`）
- 下一待授权候选任务：[P9-T008](../phase-9/P9-T008.md)（当前在 [registry.json](../registry.json) 中保持 **Planned**，须用户明确授权后再认领进入 `In Progress`）

## 1. 当前进度与依赖状态

- `P9-T003`（AI 写作 SSE 引擎、`AuthoringContextProvider` 插槽，OpenAPI `0.83.0`）已 `Done`；
- `P2-E20`（两级内容删除与回收站，OpenAPI `0.84.0`、迁移 `0063`）已并入当前分支（`0e01dc6f`）；
- `P9-T007`（双端 Chunk 向量投影契约、迁移 `0064`、`ai_chunk_embedding_cache`、`ai_chunk_projection_inbox`、`docfabric_admin_chunks_v1` / `docfabric_reader_chunks_v1`、`vec_d384..vec_d3072` 与 Worker/CLI 投递）已 `Done`。
- 注意版本号纠偏：[P9-T008.md](../phase-9/P9-T008.md) 正文 Scope 中保留了早期撰写的 `0.83.0 → 0.84.0` 字样，因 `0.84.0` 已由 `P2-E20` 占用，实际应以任务标题与 `P9-E04` 顺延约定为准，从当前 `api/openapi.yaml` 的 **`0.84.0` 增量升级至 `0.85.0`**（切勿回退版本号或覆盖 `P2-E20` 契约）。

## 2. 关键代码与契约锚点

- **Chunk 契约与 Meilisearch 客户端**：
  - [packages/search-projection-schema/manifest.json](../../../packages/search-projection-schema/manifest.json)（`chunkProjections`：`admin_chunk` / `reader_chunk`，`docfabric_admin_chunks_v1` / `docfabric_reader_chunks_v1`）
  - [backend/internal/search/chunk_validate.go](../../../backend/internal/search/chunk_validate.go)（`AdminChunkIndexUID`、`ReaderChunkIndexUID`、`ChunkEmbedderName(dimensions)`、`AdminChunkFilterableAttributes`、`ReaderChunkFilterableAttributes`）
  - [backend/internal/search/meili_chunks.go](../../../backend/internal/search/meili_chunks.go)（Meilisearch v1.55 `userProvided` 向量索引；后续添加 Hybrid Search 查询封装时继续保持两套物理索引与查询路径完全隔离）
- **Embedding 配置解析与模型密钥**：
  - [backend/internal/worker/chunk_projection.go](../../../backend/internal/worker/chunk_projection.go)（`ResolveOrgEmbedding`、`ChunkEmbeddingModelKey`；查询向量生成需按组织解析当前维度对应的 `vec_d<N>` 并在未配置/异常时诚实降级回 `keyword_fallback`）
- **既有检索与写作上下文插槽**：
  - `backend/internal/server/` 中既有的管理端 `searchProject` 与读者端 `searchSite`（`LoadServingPublication`、受限站 `401`/`403` 零泄露实时鉴权）；
  - `P9-T003` 在 `backend/internal/ai/` 预留的 `AuthoringContextProvider` 接口。

## 3. 非目标边界（Non-goals）

- 不修改前端 `apps/admin-web` 问答抽屉或 `apps/site-renderer` 同源 `/_gateway/ai/*`（留待 `P9-T009`）；
- 不新增聊天历史持久化表结构；
- 不修改已冻结的历史迁移 `0001..0064` 与已发布的 Chunk/Search 隔离键空间（`adm*:` vs `rdr*:`）。

## 4. 下一会话可直接复制的启动提示词

```text
请执行 P9-T008（双端混合检索、Grounded RAG 问答后端（OpenAPI 0.85.0）与点亮写作知识库 / 依赖 P9-T003、P9-T007 均已 Done）。粘贴本提示词即授权将 P9-T008 从 Planned 转入 In Progress，在当前分支 codex/phase-9-ai 本地推进并本地提交（不 push）。

按 AGENTS.md 分层阅读协议加载：docs/issues/registry.json（P9-T008 条目）→ docs/issues/phase-9/P9-T008.md → docs/issues/handoffs/P9-T008-next-session.md → docs/adr/ADR-030-search-projection-isolation.md → docs/adr/ADR-041-private-site-runtime-access.md → docs/adr/ADR-059-ai-authoring-translation-and-rag-knowledge-assistant.md（D3/D6/D7）→ docs/design/ai-capabilities-spec.md §2.3 & §5.2-§5.3。注意 api/openapi.yaml 当前为 0.84.0，请增量升级至 0.85.0（不要修改迁移 0001..0064 或 admin-web/site-renderer UI）。

环境前置要求：所有 Go / codegen / validate-contracts / core:integration / 根级 lint-test-build 命令均须显式前置 PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH" GOTOOLCHAIN=local。

核心实施范围：
1. 将 api/openapi.yaml 从 0.84.0 增量升级至 0.85.0：为 searchProject/searchSite 增加可选 searchMode（hybrid / keyword_fallback）与命中 blockId/headingPath 锚点定位字段；新增 AiAskRequest / AiCitation；新增 POST /projects/{projectId}/ai/ask 与 POST /public/sites/{siteId}/ai/ask；同步 api/PROTOCOL.md、api/fixtures/{cases,protocol}.json 与 Go/TS codegen。
2. backend/internal/search/ 与 backend/internal/server/ 实现双端混合检索（自动路由至组织对应的 vec_d<N>）与平滑降级（Embedding 未配置/不可用/超时自动退回 BM25 并返回 200 keyword_fallback）；严格执行管理端 Space/Document 权限裁剪与读者端 LoadServingPublication + restricted 实时 401/403 零泄露校验。
3. backend/internal/ai/ 实现 Grounded RAG SSE 服务（history 裁剪、查询改写、Top-K 召回、零依据 finishReason="grounded_refusal" 诚实拒答、#blockId 引用溯源、公开站 429 + Retry-After 限流、ai_usage_events 计量）及 AuthoringContextProvider 真实权限受控知识库接入。
4. 运行验证并覆盖物理隔离、401/403 零泄露、429 限流、keyword_fallback 降级、grounded_refusal 与跨空间权限裁剪测试：pnpm validate-contracts && pnpm codegen:check && (cd backend && go test -count=1 ./internal/ai/... ./internal/search/... ./internal/core/... ./internal/server/...) && pnpm core:integration && pnpm lint && pnpm test && pnpm build（全部退出码 0）。完成后更新 docs/issues/evidence/P9-T008.md、自审置 Done、为 P9-T009 生成交接文件并在本地提交（不 push）。
```

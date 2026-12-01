# P9-T011 下一会话交接 — `P9-E05` AI 二期跨实体知识生成首项启动

- 生成时间：2026-12-02
- 规划基线：`codex/document-annotations@b960be3b`（当前契约事实：OpenAPI `0.92.0` / 257 操作；数据库迁移 `0001..0068` 共 68 迁移 / 137 表 / 42 `z_core_change` 触发器）
- 批次状态：`P9-E05`（`P9-T011`～`P9-T016`）已完成立项规划落盘；**`P9-T011` 为 `Ready`（待用户授权开工）**，`P9-T012`～`P9-T016` 为 `Planned`

## 1. 当前进度与已冻结四项产品边界

1. **二期范围（仅 2 项纯文本 Chat 能力）**：交付 **① 文档 → FAQ 草稿（`generate_faq_drafts`）** 与 **② OpenAPI → 入门指南（`generate_api_guide`）**；Vision 素材自动生成 AltText（`generate_asset_alt_text` 与 `vision` 前端入口）及 `P9-E01`（Yjs）继续延后。仅依赖 Chat LLM，零 Embedding、零 Vision、**零新增数据库迁移**（直接复用 `0062_ai_foundation.sql`）。
2. **文档 → FAQ 草稿**：支持单篇（编辑器内）与多选文档（文档列表/FAQ 页，1..5 篇），预览勾选/编辑内容/调整分类与 `audience`/默认开启「关联源文档」，批量创建为 Project 级 FAQ 草稿；源文档关联遵循真实 KDoc `documentLink` inline mark + `validateFaqAnswerRefs` 模型（无独立关联表）。
3. **OpenAPI → 入门指南**：锁定某个精确有效的 `ApiDefinitionRevision`（可选操作子集 1..30 个），生成允许携带白名单核验 `apiRef` 的合法 KDoc V1 正文；作者预览确认后在指定 Space 新建文档草稿（不做旧稿覆盖）。
4. **安全与零污染**：源文档批量入队逐篇校验实时 `read` 权限（缺权/软删统一 `422` 掩码）；生成绝不读取文档批注；归档 `409`；重复提交同一任务返回 `409 AI_JOB_ALREADY_APPLIED`；`ai_usage_events` 零正文留存。

## 2. 关键代码与契约锚点

- **数据库底座（零新迁移）**：`backend/migrations/0062_ai_foundation.sql`（`ai_jobs` 已含 `generate_faq_drafts` / `generate_api_guide` 检查约束与 `applied_at` 列）。
- **OpenAPI 增量起点**：`api/openapi.yaml`（当前 `0.92.0` / 257 操作 → `P9-T011` 增量至 `0.93.0` / 261 操作）。
- **Core 与 Worker 锚点**：`backend/internal/core/ai.go`、`ai_translate.go`、`faq_related_documents.go`、`document_links.go`、`api_definitions.go`、`backend/internal/ai/kdoc_conv.go`、`backend/internal/worker/ai_jobs.go`。

## 3. 非目标边界（`P9-T011`）

- 不修改 `backend/migrations/*.sql` 或 `packages/kdoc-schema/schema.json`；
- 不打开 `vision` 多模态端点或 UI；
- 不在本任务中实现纯 Go 生成引擎、Core 运行时或 Admin-Web UI（分归 `P9-T012`～`P9-T015`）；
- 开工前注意处理当前分支上的分支切换/基线（先确认工作区基线与用户授权的分支）。

## 4. 可直接复制使用的下一会话启动提示词

```text
请严格遵守 AGENTS.md 与 docs/README.md 的分层阅读协议，按 L0→L2 顺序加载：
1. docs/issues/registry.json（确认 P9-T011 为 Ready，P9-T012～P9-T016 为 Planned）
2. docs/issues/phase-9/P9-T011.md 与 docs/issues/phase-9/README.md#p9-e05
3. docs/adr/ADR-063-ai-phase2-cross-entity-generation.md、docs/design/ai-phase2-cross-entity-spec.md、docs/plans/ai-phase2-cross-entity-plan.md
4. 参考契约与实现先例：api/openapi.yaml（0.92.0）、backend/migrations/0062_ai_foundation.sql、backend/internal/core/ai_translate.go

请开始执行 P9-T011（AI 二期跨实体知识生成契约收口：OpenAPI 0.93.0，零迁移变更）：
1. 如需切换/新建特性分支 `codex/ai-phase2-cross-entity`，请先向用户确认当前未提交工作区改动与分支起点；
2. 严禁新增或修改任何数据库迁移（保持 0001..0068 共 68 迁移 / 137 表）；
3. 将 `api/openapi.yaml` 由 `0.92.0` 向后兼容升级至 `0.93.0`（扩展 `AiJobType` 并新增 `generateProjectFaqDrafts`、`commitAiFaqDraftsJob`、`generateApiDefinitionGuide`、`commitAiApiGuideJob` 共 4 个操作及对应封闭 Schema，新增 `AI_JOB_ALREADY_APPLIED`、`AI_SOURCE_SCOPE_INVALID`），同步更新 `api/PROTOCOL.md`、`api/README.md` 与 `api/fixtures/{cases,protocol}.json`，运行 `pnpm codegen`；
4. 在 `backend/internal/core/` 挂载 4 个 `ErrNotImplemented` 最小存根并在 `backend/internal/server/server_test.go` 补充路由测试（不实现业务运行时，不修改前端）；
5. 运行 `pnpm validate-contracts`、`pnpm codegen:check`、`pnpm lint`、`pnpm test`、`pnpm build` 全部 exit 0，留存 `docs/issues/evidence/P9-T011.md` 与 `docs/issues/handoffs/P9-T012-next-session.md`，自审收口 `P9-T011`。
```

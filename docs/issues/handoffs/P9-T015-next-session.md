# P9-T015 下一会话交接 — Admin-Web「OpenAPI → 入门指南」向导与结构化预览新建文档 UI

- 生成时间：2026-12-02
- 当前分支 / 基线：`codex/ai-phase2-cross-entity`（`P9-T014` 本地完成，未 push）
- 当前契约事实：OpenAPI **0.93.0 / 261 操作**；数据库迁移 **68 份 / 137 表**（零新迁移）
- 批次状态：`P9-E05` 中 `P9-T011`～`P9-T014` 已 **Done / `self_review_passed`（自审）**；**`P9-T015` 与 `P9-T016` 保持 `Planned` 待用户授权**

## 1. 当前进度摘要

1. `P9-T011`～`P9-T013` 已交付 OpenAPI `0.93.0` 4 个跨实体操作、纯 Go 跨实体引擎（含 OpenAPI 契约 48,000 字符按操作边界裁剪与 `apiRef` 白名单核验）及 Core/Worker 真实运行时。
2. `P9-T014` 已交付：
   - [`apps/admin-web/src/services/aiCrossEntityService.ts`](../../../apps/admin-web/src/services/aiCrossEntityService.ts)：已封装 `getAiJob`、`listProjectAiJobs`、`cancelAiJob` 及跨实体错误映射 `describeCrossEntityAiProblem` / `AiCrossEntityError`。
   - [`apps/admin-web/src/components/ai/GenerateFaqDraftsModal.tsx`](../../../apps/admin-web/src/components/ai/GenerateFaqDraftsModal.tsx) 与 [`FaqAiJobsBanner.tsx`](../../../apps/admin-web/src/components/ai/FaqAiJobsBanner.tsx)：三步向导、`appliedAt === null` 任务重开与「已采纳」展示已落地；三大 FAQ 生成入口已接入。
   - 证据：[P9-T014](../evidence/P9-T014.md)。
3. 本任务 `P9-T015` 只依赖 `P9-T013`（及共享 `aiCrossEntityService.ts` 规范），聚焦「OpenAPI 精确修订 → 入门指南新建文档草稿」管理端 UI。

## 2. 前端可直接消费的运行时事实

### 2.1 入队 `generateApiDefinitionGuide`

`POST /api/v1/api-definitions/{apiDefinitionId}/revisions/{revision}/ai/generate-guide`（必填 `Idempotency-Key`，`[A-Za-z0-9_-]{16,128}`）

请求（`GenerateApiGuideRequest`）：

```json
{
  "targetSpaceId": "spc_...",
  "parentNodeId": null,
  "locale": "zh-CN",
  "operationIds": ["listUsers", "createUser"],
  "guideStyle": "quickstart",
  "guidance": "≤500 字符可选"
}
```

- `guideStyle`: `"quickstart" | "integration" | "reference_overview"`（默认 `"quickstart"`）。
- `operationIds` 可选（1..30 个，须全部真实存在于该 `Revision`）；省略时后端自动选取核心/前序操作摘要。
- 返回 `202 AiJob`（`jobType: "generate_api_guide"`, `targetKind: "api_definition_revision"`, `targetId: apiDefinitionId`）；同 key + 同体 24h 回放，不同体 `409 IDEMPOTENCY_KEY_REUSED`。
- `403`：`FORBIDDEN`（无 API `read` 权限）或 `AI_FEATURE_DISABLED`；`404 NOT_FOUND`；`409 ARCHIVED`（项目或 API 已归档）；`422 AI_SOURCE_SCOPE_INVALID`（无效 `revision`、不存在的 `operationIds`、无写权/已归档/跨项目 `targetSpaceId` 或非法 `parentNodeId`，统一掩码）；`422 VALIDATION_FAILED`。

### 2.2 Worker 暂存结果（`getAiJob.resultPayload`）

```json
{
  "apiDefinitionId": "api_...",
  "sourceRevision": 1,
  "targetSpaceId": "spc_...",
  "parentNodeId": null,
  "locale": "zh-CN",
  "guideStyle": "quickstart",
  "title": "快速入门指南",
  "suggestedSlug": "api-quickstart-guide",
  "body": { "schema": "kdoc", "version": 1, "type": "document", "content": [] },
  "warnings": [{ "code": "contract_truncated", "message": "…" }],
  "referencedOperationIds": ["listUsers"],
  "model": "…"
}
```

- 注意告警码：`contract_truncated` 与 `invalid_api_ref_stripped`（非法/幻觉 `apiRef` 已被降级剔除）。
- `appliedAt === null && status === "succeeded"` 才允许预览提交；`appliedAt !== null` 展示「已采纳」。

### 2.3 提交 `commitAiApiGuideJob`

`POST /api/v1/ai/jobs/{jobId}/commit-api-guide`（必填 `Idempotency-Key`）

请求（`CommitAiApiGuideRequest`）：

```json
{
  "title": "1..200 字符必填",
  "slug": "可选 ContentSlug",
  "audience": "Public",
  "targetSpaceId": "spc_...",
  "parentNodeId": null,
  "body": { "schema": "kdoc", "version": 1, "type": "document", "content": [] }
}
```

- 本期**只新建文档草稿**，不支持覆盖已有草稿；省略 `targetSpaceId`/`parentNodeId`/`body` 时使用任务暂存值。
- 成功 `201` + 强 `ETag`，返回 `CommitAiApiGuideResult`：`{ jobId, documentId, spaceId, locale, title, slug, audience, parentNodeId, nodeId, position, workingCopyVersion }`。
- 错误码：同 key 同体回放同一 `201`；重复提交 `409 AI_JOB_ALREADY_APPLIED`；状态/类型不符 `409 AI_JOB_NOT_APPLICABLE`；`slug` 冲突按 Core 实际口径返回 `422 VALIDATION_FAILED`（`slug_taken`）；`body` 含未声明 `apiRef` 或目标 Space 失权/归档返回 `422 AI_SOURCE_SCOPE_INVALID`。

## 3. `P9-T015` 关键代码与契约锚点

- 服务扩展：在 [`apps/admin-web/src/services/aiCrossEntityService.ts`](../../../apps/admin-web/src/services/aiCrossEntityService.ts) 扩展 `generateApiDefinitionGuide`、`commitAiApiGuideJob`、`parseApiGuideResultPayload` 及 `FixtureAiCrossEntityService` 对 `generate_api_guide` 的本地状态机（可复用共享错误处理 `describeCrossEntityAiProblem` / `AiCrossEntityError`）。
- 入口：`apps/admin-web/src/components/api/ApiDefinitionDetailView.tsx`
  - 门控：存在有效 `ApiDefinitionRevision` + 组织 AI 开启 + 项目 `authoringEnabled` + 项目未归档 + API 未归档 + 用户至少拥有 1 个未归档 Space 的 `edit` 权限（注意按 `apps/admin-web/src/components/api/` 现有空间列表/权限接口过滤可写未归档 Space）。
- 弹窗：`apps/admin-web/src/components/ai/GenerateApiGuideModal.tsx`（记住将新增 `.tsx` 登记到 `docs/design/admin-ui-migration-inventory.json` 并同步 `apps/admin-web/src/tests/p2-t066-cleanup-boundaries.test.ts` 的 TSX 文件数）。
  - 预览正文复用既有共享 KDoc 只读预览组件（呈现 `apiRef` 卡片），不可用原生 `<input>`/`<textarea>`/`<select>`/`<button>`（须遵守 `apps/admin-web/scripts/check-ui-boundaries.mjs`）。
- AI 任务列表复用：可扩展 `FaqAiJobsBanner.tsx` 或新增 `ApiGuideAiJobsBanner.tsx`（以及在 `ProjectAiSettingsSection.tsx` 接入 `generate_api_guide` 未提交任务的「继续预览并提交」与「已采纳」展示）。
- 单测：`apps/admin-web/src/tests/p9-t015-api-guide-generation.test.ts`（`node --experimental-strip-types --test` 体系，覆盖门控与无可用 Space 隐藏、操作多选 1..30 校验、预览与 `contract_truncated`/`invalid_api_ref_stripped` 告警、`slug_taken` 422 提示、`409 AI_JOB_ALREADY_APPLIED`、Esc 焦点恢复）。

## 4. 非目标边界（`P9-T015`）

- 不支持覆盖已有文档草稿，仅新建 Space 文档草稿。
- 不自动提交审核、批准或发布，不产生 Revision，不修改 OpenAPI 解析器。
- 不新增数据库迁移、不改 OpenAPI `0.93.0`、不改 Core/Worker 运行时。

## 5. 可直接复制使用的下一会话启动提示词

```text
请严格遵守 AGENTS.md 与 docs/README.md 的分层阅读协议，按 L0→L2 顺序加载：
1. docs/issues/registry.json（确认 P9-T011～P9-T014 为 Done，P9-T015～P9-T016 为 Planned）
2. docs/issues/phase-9/P9-T015.md 与 docs/issues/phase-9/README.md#p9-e05
3. docs/adr/ADR-063-ai-phase2-cross-entity-generation.md D3、docs/design/ai-phase2-cross-entity-spec.md §3～§5
4. 当前实现事实：apps/admin-web/src/services/aiCrossEntityService.ts、apps/admin-web/src/components/api/ApiDefinitionDetailView.tsx、apps/admin-web/src/components/ai/GenerateFaqDraftsModal.tsx、backend/internal/core/ai_cross_entity.go（generateApiDefinitionGuide / commitAiApiGuideJob）
5. docs/issues/evidence/P9-T014.md 与 docs/issues/handoffs/P9-T015-next-session.md（本文件）

请开始执行 P9-T015（Admin-Web「OpenAPI → 入门指南」向导与结构化预览新建文档 UI）：
1. 扩展 aiCrossEntityService.ts，接入 generateApiDefinitionGuide / commitAiApiGuideJob 与 ?demo=fixture 本地状态机，覆盖 slug_taken(422)/403/409/422/503 错误映射。
2. 在 ApiDefinitionDetailView.tsx 接入「AI 生成入门指南」按钮与门控（有效 Revision + 组织 AI + 项目 authoring + 未归档 + ≥1 个未归档可写 Space）。
3. 实现 GenerateApiGuideModal.tsx 三步流程：Step1 配置（锁定 apiDefinitionId+revision、可写未归档 Space/可选父节点、locale、guideStyle、操作子集 1..30 检索多选、guidance ≤500）→ Step2 轮询/取消 → Step3 告警条（contract_truncated / invalid_api_ref_stripped）、结构化 KDoc 只读预览（含 apiRef 卡片）、title/slug/audience/目标位置微调与「创建为文档草稿」→ 跳转新文档编辑器；支持从任务列表重开 appliedAt===null 的任务。
4. 登记新 TSX 至 docs/design/admin-ui-migration-inventory.json 并同步 p2-t066-cleanup-boundaries.test.ts 计数；补充单测覆盖门控、操作筛选、告警、slug 冲突、409 重提交防护、Esc 焦点恢复。
5. 运行 pnpm --filter @docfabric/admin-web lint/test/build 与根级 pnpm lint && pnpm test && pnpm build（注意 Go 1.25.5 环境）全 exit 0；留存 docs/issues/evidence/P9-T015.md 与 docs/issues/handoffs/P9-T016-next-session.md，同步 registry/Issue/Phase README/STATUS 并自审收口；保持 P9-T016 为 Planned，不自动开始下一任务。
```

# P9-T014 下一会话交接 — Admin-Web「文档 → FAQ 草稿」生成向导与批量预览提交 UI

- 生成时间：2026-12-02
- 当前分支 / 基线：`codex/ai-phase2-cross-entity`（`P9-T013` 本地完成，未 push）
- 当前契约事实：OpenAPI **0.93.0 / 261 操作**；cases **848**；protocol **1921 / 51 序列**；数据库迁移 **68 份 / 137 表**（零新迁移）；Core 事件词汇表 **88 operations**（新增 `ai-commit-faq-drafts` / `ai-commit-api-guide`，均不进入搜索索引）
- 批次状态：`P9-E05` 中 `P9-T011`～`P9-T013` 均已 **Done / `self_review_passed`（自审）**；**`P9-T014`～`P9-T016` 保持 `Planned` 待用户授权**

## 1. 当前进度摘要

1. `P9-T011`：OpenAPI `0.93.0` 的 4 个新操作与封闭 Schema/错误码已冻结；`P9-T012`：纯 Go 跨实体引擎已交付。
2. `P9-T013` 已交付真实运行时：
   - `backend/internal/core/ai_cross_entity.go` 4 个操作替换 501（权限/归档/AI 开关/掩码 `422 AI_SOURCE_SCOPE_INVALID`/`Idempotency-Key` 24h 回放/`FOR UPDATE` + `applied_at` + `409 AI_JOB_ALREADY_APPLIED`）。
   - `backend/internal/worker/ai_cross_entity_jobs.go` 消费 `generate_faq_drafts` / `generate_api_guide`，只读 `document_working_copies`/`document_revisions`/`api_definition_revisions.document`，暂存 `result_payload` 并写零正文 `ai_usage_events`；`cancelled` 中止在途调用。
   - 证据：[P9-T013](../evidence/P9-T013.md)。
3. `P9-T014`（本任务）只做前端的「文档 → FAQ 草稿」链路；`P9-T015` 只做「OpenAPI → 入门指南」链路。两者都只依赖 `P9-T013`，**可并行推进**。

## 2. 前端可直接消费的运行时事实

### 2.1 入队 `generateProjectFaqDrafts`

`POST /api/v1/projects/{projectId}/ai/generate-faq-drafts`（必填 `Idempotency-Key`，`[A-Za-z0-9_-]{16,128}`）

请求：

```json
{
  "sourceDocumentIds": ["d_..."],
  "locale": "en",
  "basis": "working_copy",
  "maxItems": 6,
  "defaultCategoryIds": ["fcat_..."],
  "guidance": "≤500 字符可选"
}
```

- `sourceDocumentIds` 去重后 1..5；`basis` 默认 `working_copy`；`maxItems` 1..15 默认 6。
- 成功 `202` 返回 `AiJob`；同一 key + 同一请求体 24h 内回放同一 `jobId`，不同请求体 `409 IDEMPOTENCY_KEY_REUSED`。
- `403`：`FORBIDDEN`（viewer）或 `AI_FEATURE_DISABLED`（组织/项目开关未开）；`409 ARCHIVED`；`422 AI_SOURCE_SCOPE_INVALID`（源文档不可读/跨项目/软删/缺 locale/`approved_revision` 不存在，统一掩码，不含标题）；`422 VALIDATION_FAILED`（形状/分类非法）。

### 2.2 Worker 暂存结果（`getAiJob.resultPayload`）

```json
{
  "items": [
    {
      "draftKey": "faq_1",
      "question": "…",
      "answerKdoc": { "schema": "kdoc", "version": 1, "type": "document", "content": [] },
      "answerSummary": "…",
      "suggestedSourceDocumentIds": ["d_..."]
    }
  ],
  "warnings": [{ "code": "source_truncated", "documentId": "d_...", "message": "…" }],
  "sourceDocumentIds": ["d_..."],
  "locale": "en",
  "basis": "working_copy",
  "defaultCategoryIds": ["fcat_..."],
  "model": "…"
}
```

- `appliedAt === null` 且 `status === "succeeded"` 才能进入预览提交；`appliedAt !== null` 展示「已采纳」。
- `draftKey` 必须原样回传（服务端校验其存在于暂存 items）。

### 2.3 提交 `commitAiFaqDraftsJob`

`POST /api/v1/ai/jobs/{jobId}/commit-faq-drafts`（必填 `Idempotency-Key`）

```json
{
  "items": [
    {
      "draftKey": "faq_1",
      "question": "1..300 字符",
      "answerParagraphs": ["纯文本段落 1..40 条，每条 ≤5000 字符"],
      "categoryIds": ["fcat_..."],
      "audience": "Internal"
    }
  ],
  "linkSourceDocuments": true
}
```

- 每项 `answerKdoc` 与 `answerParagraphs` 至少一个；UI 行内编辑纯文本时优先发 `answerParagraphs`（服务端重建合法 KDoc）。
- `audience` 省略默认 `Public`；`categoryIds` 省略则使用 Job 的 `defaultCategoryIds`。
- `linkSourceDocuments` 默认 `true`：服务端按候选的 `suggestedSourceDocumentIds`（回退到全部源文档）在答案末尾追加受控 `documentLink` 参考段。
- 成功 `201`：

```json
{
  "jobId": "aij_...",
  "items": [
    { "faqId": "faq_...", "locale": "en", "question": "…", "audience": "Internal", "editorialState": "draft", "workingCopyVersion": "…" }
  ]
}
```

- 同 key + 同请求体回放同一 `201`；换 key 再提交 `409 AI_JOB_ALREADY_APPLIED`；任务已完成但请求体不同也返回该码。
- `409 AI_JOB_NOT_APPLICABLE`：任务类型/状态不对（如仍在 queued/running 或误传其他任务类型）。
- 提交期会重新校验源文档 scope → 期间源文档被删/失权返回 `422 AI_SOURCE_SCOPE_INVALID`。
- 仅创建 FAQ 草稿：无 Revision、无提审/批准/发布，也不进入搜索索引（按非目标不索引生成草稿）。

### 2.4 既有能力复用

- 轮询 `getAiJob`、取消 `cancelAiJob`（仅 `queued`/`running`）。
- 分类列表 `listFaqCategories`；文档选择器/权限可见性沿用既有文档列表接口。
- 错误码到 UI 文案：`403` 隐藏/禁用入口，`409` 冲突提示刷新，`422 AI_SOURCE_SCOPE_INVALID` 提示「所选源文档不可用或无权访问」，`503 AI_UNAVAILABLE` 提示稍后重试。

## 3. `P9-T014` 关键代码与契约锚点

- 服务层：新建 `apps/admin-web/src/services/aiCrossEntityService.ts`（或按项目既有 service 命名约定），只消费 `@docfabric/core-client` 生成类型；若 `packages/core-client/src/schema.gen.ts` 缺少导出，先确认 `pnpm codegen:check` 基线（当前已含 4 操作）。
- 入口：
  - `apps/admin-web/src/.../DocumentEditor`（AI 菜单/更多操作）
  - `DocumentManagementView` + 批量操作栏（1..5 上限）
  - `FaqManagementView` 顶栏
- 弹窗：`GenerateFaqDraftsModal.tsx`（Step1 配置 → Step2 轮询/取消 → Step3 预览勾选/编辑/关联开关/提交）。
- 门控事实：`organizationAiEnabled && projectAiSettings.authoringEnabled && project.lifecycle !== "archived" && role !== "viewer"`；组织/项目 AI 设置接口见既有 `aiSettings` 服务。
- Fixture 模式：`?demo=fixture` 下实现本地状态机（queued → running → succeeded + staged items），不要依赖真实 Worker。
- 测试：`apps/admin-web` Vitest，覆盖 5 篇上限、viewer/归档/未开 AI 隐藏、预览编辑、关联开关、`409 AI_JOB_ALREADY_APPLIED` 提示、Esc 关闭与焦点恢复。
- 前端不改后端；若发现契约缺口，记录并暂停，不私造请求字段。

## 4. 非目标边界（`P9-T014`）

- 不实现「OpenAPI → 入门指南」界面（归 `P9-T015`）。
- 不自动提审/批准/发布，不写 Revision。
- 不新增数据库迁移、不改 OpenAPI `0.93.0`、不改 Core/Worker 运行时（除确证的缺陷修复，需在证据中说明）。
- 不把生成草稿加入搜索索引。

## 5. 与 `P9-T015` 并行提示

- 两个任务可同时进行；若都必须改 `aiCrossEntityService.ts`，建议按资源拆文件（如 `aiCrossEntityFaqService.ts` / `aiCrossEntityGuideService.ts`）或先约定共享错误映射工具，避免同文件冲突。
- 共享的弹窗基础组件（Modal/Step 指示/告警条）可抽到 `apps/admin-web/src/components/ai/` 复用，但不要为此改动无关页面。

## 6. 可直接复制使用的下一会话启动提示词

```text
请严格遵守 AGENTS.md 与 docs/README.md 的分层阅读协议，按 L0→L2 顺序加载：
1. docs/issues/registry.json（确认 P9-T011～P9-T013 为 Done，P9-T014～P9-T016 为 Planned）
2. docs/issues/phase-9/P9-T014.md 与 docs/issues/phase-9/README.md#p9-e05
3. docs/adr/ADR-063-ai-phase2-cross-entity-generation.md、docs/design/ai-phase2-cross-entity-spec.md §2/§4/§5
4. 当前实现事实：backend/internal/core/ai_cross_entity.go、backend/internal/worker/ai_cross_entity_jobs.go、apps/admin-web 既有 AI 设置与文档/FAQ 管理页面
5. docs/issues/evidence/P9-T013.md 与 docs/issues/handoffs/P9-T014-next-session.md（本文件）

请开始执行 P9-T014（Admin-Web「文档 → FAQ 草稿」生成向导与批量预览提交 UI）：
1. 新建 aiCrossEntityService.ts，接入 generateProjectFaqDrafts / commitAiFaqDraftsJob / getAiJob / cancelAiJob，并按本文件 §2 的错误码映射。
2. 落地三大入口（DocumentEditor / DocumentManagementView 多选 1..5 / FaqManagementView）与受控门控（组织 AI + 项目 authoring + 非 viewer + 未归档）。
3. 实现 GenerateFaqDraftsModal 三步流程：配置 → 异步进度（轮询/取消）→ 预览勾选与行内编辑（question/answerParagraphs/categoryIds/audience/关联源文档开关）→ 批量提交与成功反馈，支持从 AI 任务列表重开 appliedAt===null 的任务。
4. 提供 ?demo=fixture 本地状态机；补 Vitest 单测（5 篇上限、门控隐藏、预览编辑、关联开关、409 拉已提交提示、Esc 焦点恢复）。
5. 运行 pnpm --filter @docfabric/admin-web lint/test/build 与根级 pnpm lint && pnpm test && pnpm build 全 exit 0；留存 docs/issues/evidence/P9-T014.md 与 docs/issues/handoffs/P9-T015-next-session.md，同步 registry/Issue/Phase README/STATUS 并自审收口；保持 P9-T015/P9-T016 为 Planned，不自动开始下一任务。
```

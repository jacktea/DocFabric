# P9-T005 Next Session Handoff — 共享 kdoc-editor 行内 AI 写作浮层（Doc/FAQ）与变体翻译 UI

- 候选任务：[P9-T005](../phase-9/P9-T005.md)（`Ready`，依赖 `P9-T003` Done 与 `P9-T004` Done）
- 前置分支与状态：`codex/phase-9-ai`（`P9-T001`～`P9-T004` 均已 `Done` / `self_review_passed`，本地提交未 push）
- 目标端边界：**`packages/kdoc-editor` 与 `apps/admin-web`（以及相关单元测试与浏览器/E2E 验证）**

## 1. 当前进度摘要

1. **契约与类型（`P9-T001` + `P9-T003`，OpenAPI `0.83.0` / `201` 操作）**：
   - [packages/core-client/src/protocol-types.ts](../../../packages/core-client/src/protocol-types.ts) 已包含 AI 设置/作业/流式写作/翻译/应用的完整 TypeScript 契约类型与 `@docfabric/core-client` 协议定义。
2. **后端行内 AI 写作流（`P9-T003` Done）**：
   - `POST /api/v1/projects/{projectId}/ai/authoring/stream`（`streamProjectAiAuthoring`）：`text/event-stream` SSE，推送 `event: delta`（逐段内容/建议文本）、`kdocPreview`（经后端受控转换器校验/净化的 KDoc V1 块数组；单块改写保留原 `blockId`）、`done`（含 `contextMeta` 供项目知识降级非阻断提示）与 `event: error`（含限流 `429` / `AI_UNAVAILABLE` / 上游中断错误码与 `message`）。
   - 同时支持 Document（选区/光标/标题）与 FAQ（`targetType: 'faq_answer'`）双目标；AI 工具栏与浮层须在 **Project `authoringEnabled` 与组织 AI 开启**（来自项目 AI 设置 / 组织状态）或权限为 `Editor+`、非归档态时按规范呈现或禁用。
3. **后端整篇变体翻译与预览应用（`P9-T004` Done）**：
   - `POST /api/v1/documents/{documentId}/ai/translate-variant`（`translateDocumentVariant`，必填 `Idempotency-Key`，请求体 `{ sourceLocale, targetLocale, basis?: 'working_copy' | 'approved_revision' }`）：返回 `202 AiJob`。
   - 轮询 `GET /api/v1/ai/jobs/{jobId}`（`getAiJob`）或 `GET /api/v1/projects/{projectId}/ai/jobs`（`listProjectAiJobs`）获取进度 `progressCurrent`/`progressTotal`、状态 `queued`/`running`/`succeeded`/`failed`/`cancelled` 与结果预览 `resultPayload`（`AiVariantTranslationPreview`）；支持 `POST /api/v1/ai/jobs/{jobId}/cancel`（`cancelAiJob`）取消排队/运行中的任务。
   - **目标语言不存在时**，Worker 已自动在事务内生成 `draft` `DocumentVariant` 与 `WorkingCopy`（`appliedAt != null`），前端可直接跳转/刷新新语言草稿；**目标语言已存在时**，Worker 仅将翻译结果暂存 `resultPayload`（`appliedAt == null`），UI 必须展示并排/对照审阅弹窗或抽屉并由作者显式确认调用 `POST /api/v1/ai/jobs/{jobId}/apply`（`applyAiJob`，携带当前草稿强 `If-Match` `ETag` 与可选 `expectedApprovedRevision`），命中 `412 DOCUMENT_CONFLICT` 时保留预览不覆盖并提示刷新/重新比较后重试。

## 2. 关键锚点与资料

- 产品规范与设计基线：
  - [ADR-059](../../adr/ADR-059-ai-authoring-translation-and-rag-knowledge-assistant.md)（D1–D8 决策：纯本地预览确认后写草稿，不直接写 DB、不自动生成 Revision/提审/发布）
  - [AI Capabilities Spec](../../design/ai-capabilities-spec.md)（§4.1 行内 AI 写作与改写浮层、§4.2 整篇变体结构化翻译与预览对比 UX、§6 降级与限流/归档语义）
  - [AI Capabilities Plan](../../plans/ai-capabilities-plan.md)
  - [Phase 9 概览](../phase-9/README.md) 与 [P9-T005 任务卡](../phase-9/P9-T005.md)
- 契约与客户端：
  - [api/openapi.yaml](../../../api/openapi.yaml)（`streamProjectAiAuthoring`、`translateDocumentVariant`、`getAiJob`、`listProjectAiJobs`、`cancelAiJob`、`applyAiJob`、`getProjectAiSettings`）
  - [packages/core-client/](../../../packages/core-client/)
- 既有前端结构：
  - `packages/kdoc-editor/`（选区工具栏、Slash 菜单、KDoc/Tiptap Adapter、只读/预览与弹窗焦点管理；严禁破坏既有 KDoc V1 受保护块语义）
  - `apps/admin-web/`（Document 编辑器工作台与多语言抽屉/变体创建、FAQ 编校页与 AI 设置开关状态读取、现有浏览器/Playwright 或 Vitest 测试集）

## 3. 非目标与必须遵守的边界

- 本任务**不得改动后端契约/迁移/核心发布逻辑**：`api/openapi.yaml`、`backend/migrations/`、`packages/kdoc-schema/`、`packages/publication-schema/`、`apps/site-renderer/` 保持只读，backend Go 代码如无经核实的真实联调缺陷不得越界修改。
- 严格遵守产品不变量：
  - AI 行内生成/改写必须以 **纯预览气泡 / 对比态** 呈现，仅在作者点击「插入 / 替换 / 取消 / 重试」后通过正常 Tiptap/KDoc 事务进入本地编辑态 WorkingCopy，且不保留任何隐式 `aiGenerated` 脏标记；
  - 项目 `knowledgeAssistantEnabled=false` 或 `contextMeta.knowledgeAvailable=false` 时允许开关切换/降级提示，不得报错阻断基础写作流；
  - AI 翻译应用仅写入草稿 WorkingCopy（普通保存语义），**绝不自动创建 Revision、不提审、不发布**；
  - Archived（Project/Space/DocumentLocale）、只读权限（Viewer）、`authoringEnabled=false` 时正确隐藏或禁用写入/AI 操作，并发冲突 `412` 必须保留状态并引导重载。
- 必须实测：加载/空/错/限流(429)/归档(409)/冲突(412)/取消状态、键盘可达性与焦点恢复、1440/390 响应式布局与 `axe-core` 无障碍零新增严重问题。

## 4. 下一会话启动提示词（可直接复制）

```text
请执行 P9-T005（共享 kdoc-editor 行内 AI 写作浮层（Doc/FAQ）与变体翻译 UI，P9-E03 / 依赖 P9-T003 与 P9-T004 均已 Done）。粘贴本提示词即授权将 P9-T005 从 Ready 转入 In Progress，在当前分支 codex/phase-9-ai 本地推进并本地提交（不 push）。

按 AGENTS.md 分层阅读协议加载：docs/issues/registry.json（P9-T005 条目）→ docs/issues/phase-9/P9-T005.md → docs/issues/handoffs/P9-T005-next-session.md → docs/adr/ADR-059-ai-authoring-translation-and-rag-knowledge-assistant.md → docs/design/ai-capabilities-spec.md（§4.1–§4.2、§6）与 docs/design/REVIEW-INDEX.md。先在 registry.json 与 P9-T005.md Execution Record 登记认领（Owner、In Progress、基线 codex/phase-9-ai@<HEAD>）。

环境前置要求：所有 Go / core:integration / validate-contracts / 根级 lint-test-build 命令均须显式前置 PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH" GOTOOLCHAIN=local。

核心实施范围：
1. 在 packages/kdoc-editor 中实现共享行内 AI 写作与选区改写浮层（Bubble Menu / Slash 入口触发 + 动作选择 + 可选「参考项目知识（测试阶段优雅降级提示）」+ 流式 SSE 预览 + 替换选区/插入下方/重试/取消按钮，仅消费规范化的 kdocPreview 并在确认后写入编辑器局部事务，同时兼容 Document 与 FAQ 编辑器配置，保障键盘可达性与关闭恢复焦点）。
2. 在 apps/admin-web 对接真实 @docfabric/core-client 客户端与 POST /projects/{projectId}/ai/authoring/stream SSE：在 Document 编校页与 FAQ 编校页（如支持）接入 AI 写作工具与开关门控（authoringEnabled=false / Viewer / 归档隐藏或禁用）、429 限流 / 503 不可用提示，以及无阻断上下文降级提示。
3. 在 apps/admin-web 文档多语言变体抽屉/入口接入整篇结构化翻译：选择来源（WorkingCopy 或最新已批准 Revision）与目标语言、携带 Idempotency-Key 触发 translateDocumentVariant、异步轮询 AiJob 进度与取消（cancelAiJob）；目标变体不存在完成时直达新建草稿，目标已存在时展示只读翻译对比/预览并在作者显式确认后携带最新 ETag If-Match 调用 applyAiJob（妥善处理 412 冲突刷新、409 归档与普通保存语义，绝不自动提审/发布）。
4. 补充 @docfabric/kdoc-editor 与 apps/admin-web 单元测试（含 Mock SSE 流、替换/插入不破坏周边 KDoc id、429/503/取消/412 冲突与键盘焦点），并运行真实栈或集成浏览器 UI 验收（1440/390 响应式与 axe 检查），严禁越界修改冻结契约或后端迁移。完成后更新 docs/issues/evidence/P9-T005.md、自审置 Done（或按需求触发 P9-E03 收口检查）、为下一候选任务（P9-T006）生成交接文件并在本地提交。
```

# Phase 9 AI 二期（跨实体知识生成）— 功能规格（Spec）

- 状态：**Approved Scope / Delivered & Closed（2026-12-02）**（用户已确认二期范围与产品边界并批准立项 `P9-E05`；`P9-T011`～`P9-T016` 六项全部 **Done / `self_review_passed`（自审）**：OpenAPI `0.93.0` / 261 操作、纯 Go 跨实体生成引擎、Core 4 操作与 Worker 异步消费、Admin-Web「文档 → FAQ 草稿」与「OpenAPI → 入门指南」向导、零 Embedding / 零 Vision 真实隔离栈联合验收两轮全绿；交接见 [P9-E05-closeout-next-session.md](../issues/handoffs/P9-E05-closeout-next-session.md)）
- 关联决策：[ADR-063](../adr/ADR-063-ai-phase2-cross-entity-generation.md) · [ADR-059](../adr/ADR-059-ai-authoring-translation-and-rag-knowledge-assistant.md)
- 实施计划：[ai-phase2-cross-entity-plan.md](../plans/ai-phase2-cross-entity-plan.md)
- 所属批次：`P9-E05`（[Phase 9 目录](../issues/phase-9/README.md#p9-e05)）

---

## 1. 总体原则与产品不变量

1. **零新增数据库迁移 & 纯 Chat 模型驱动**：完全复用 [0062_ai_foundation.sql](../../backend/migrations/0062_ai_foundation.sql) 的 `ai_jobs` 与 `ai_usage_events`；仅需组织启用 `enabled` + Chat 模型有效 + 项目启用 `authoring_enabled`，**不依赖 Embedding、不依赖 Vision**。Vision 素材自动生成 AltText（`generate_asset_alt_text` 与 `vision` 前端入口）继续延后。
2. **只产草稿、人工确认、不自动发布**：生成产物先暂存 `ai_jobs.result_payload` 供作者预览、勾选或微调，确认提交后只写入新建 `FaqWorkingCopy` 或新建 `DocumentWorkingCopy`，**绝不自动提交审核、批准、创建正式 Revision 或改写任何 Site Publication**。
3. **零批注污染 & 防越权探测**：抽取文档正文时严格只读 KDoc V1 正文，**绝不读取批注线程或回复**（[ADR-062](../adr/ADR-062-document-inline-annotations-and-comments.md)）；任何跨项目、软删或调用者无实时 `read` 权限的源文档统一拒绝且不泄露标题/存在性。
4. **归档冻结与无正文计量**：Project 或目标 Space 处于 `archived` 时禁止生成与提交（`409 ARCHIVED`）；`ai_usage_events` 只记 token/延迟/状态元数据，严禁落盘正文或契约文本。
5. **幂等提交锁**：同一已成功的 `ai_jobs` 仅可成功提交一次，提交事务内锁行后写入 `applied_at`，重复提交返回 `409 AI_JOB_ALREADY_APPLIED`。

---

## 2. 功能一：文档 → FAQ 草稿（`generate_faq_drafts`）

### 2.1 触发入口与输入参数
- **管理端三大入口**：
  1. **文档编辑器更多操作 / AI 入口**（`DocumentEditor`）：针对当前正在编辑的文档（默认带入当前 `documentId` 与当前 `locale`）一键发起；
  2. **文档台账多选批量栏**（`DocumentManagementView`）：勾选 `1..5` 篇文档后，批量栏展示「AI 生成 FAQ」动作（超 5 篇提示「单次最多选择 5 篇文档」并禁用提交）；
  3. **FAQ 管理页顶栏**（`FaqManagementView`）：点击「从文档 AI 生成 FAQ」打开选择文档 + 参数配置弹窗（可搜索选择 `1..5` 篇有读权限文档）。
- **入队请求参数（`POST /api/v1/projects/{projectId}/ai/generate-faq-drafts`）**：
  - `sourceDocumentIds`: `Id[]`（去重后 `1..5` 篇，必填）；
  - `locale`: `Locale`（必填）；
  - `basis`: `"working_copy" | "approved_revision"`（默认 `"working_copy"`）；
  - `maxItems`: `integer`（`1..15`，默认 `6`）；
  - `defaultCategoryIds`: `Id[]`（可选，须全属当前 Project 且未删除）；
  - `guidance`: `string`（可选，≤ 500 字符，用于补充面向受众/口吻要求）。

### 2.2 权限、数据源校验与预算裁剪
- **权限要求**：调用者须在当前 Project 具备 FAQ `edit` 权限（`editor` / `reviewer` / `administrator`），且 Project 未归档、组织 AI 与项目 `authoring_enabled` 开启；
- **逐篇防探测校验**：服务端在入队时逐一检查 `sourceDocumentIds`：必须属于当前 `projectId`、文档及指定 `locale` 变体未软删（`deleted_at IS NULL`）、调用者具备实时 Document `read` 权限，且当 `basis = "approved_revision"` 时存在 `approved_revision`。任一篇不满足统一返回 `422 AI_SOURCE_SCOPE_INVALID`（不返回无权文档标题）。
- **多文档上下文抽取与截断**：
  - Worker 读取各文档对应基线的标题与 KDoc V1 正文（跳过 `codeBlock` 中超长无意义噪声或按需截断），**绝不查询批注表**；
  - 单次任务总源文输入预算为 **48,000 字符**（按 `sourceDocumentIds` 数量均分各篇配额），若发生截断，在 `result_payload.warnings[]` 写入 `{ code: "source_truncated", documentId, message }` 并在预览界面明确提示作者。

### 2.3 预览确认与批量落盘（含 `documentLink` 源文档关联）
- **生成暂存载荷（`result_payload`）**：包含 `items[]`（每项含临时 `draftKey`、`question`、`answerKdoc`、`answerSummary`、`suggestedSourceDocumentIds[]`）与 `warnings[]`。每条 `answerKdoc` 在 Worker 落库前必须通过受控转换与 `kdoc.Validate`。
- **预览确认模态框**：
  - 展示任务状态、源文档截断告警；
  - 每条候选 FAQ 支持：复选框勾选（默认全选，至少选 1 条才可提交）、行内微调 `question`（1..300 字符）与答案内容（可切换预览/编辑纯文本段落，后端重建合法 KDoc 或直接沿用受控 KDoc）；
  - 批量/单条配置：`categoryIds`（0..N 个项目内有效 FAQ 分类，不引入 Primary 分类）、`audience`（`public` / `internal` / `partner`，默认 `"public"`）以及 **「关联源文档」开关（默认开启 `true`）**。
- **提交接口（`POST /api/v1/ai/jobs/{jobId}/commit-faq-drafts`）**：
  - 必填 `Idempotency-Key`（或事务锁 + `applied_at` 防重入）；
  - 事务内再次核验目标 FAQ 分类、各 `sourceDocumentIds` 的实时 `read` 权限与未归档约束；
  - 当开启关联源文档时，服务端为每条新 FAQ 的 `answer` KDoc 末尾追加一个受控参考段落（例如「参考文档：`<documentLink mark>`」），其中 `documentLink` mark 携带新生成 `occurrenceId` 与经校验的 `documentId`（确保通过 `validateFaqAnswerRefs` 与 `kdoc.Validate`，并在 FAQ 详情/发布后自动被 `faqRelatedDocuments` 解析呈现）；
  - 批量写入 `faqs` + `faq_variants(editorial_state='draft')` + `faq_working_copies` + `faq_category_assignments`，写入审计并返回创建的 FAQ ID 与标题列表（UI 展示成功条数与快捷跳转链接）。

---

## 3. 功能二：OpenAPI → 入门指南（`generate_api_guide`）

### 3.1 触发入口与输入参数
- **管理端入口**：`ApiDefinitionDetailView`（仅当存在有效已导入 Revision、组织/项目 AI 开关开启、Project 未归档且调用者至少拥有 1 个未归档 Space 的 `edit` 权限时显示「AI 生成入门指南」按钮）。
- **入队请求参数（`POST /api/v1/api-definitions/{apiDefinitionId}/revisions/{revision}/ai/generate-guide`）**：
  - 路径锁定精确 `apiDefinitionId` 与 `revision`（要求存在且有效）；
  - `targetSpaceId`: `Id`（必填，调用者对该 Space 具备实时 `edit` 权限且 Space 非归档）；
  - `parentNodeId`: `NullableId`（可选，须属于 `targetSpaceId` 且未软删）；
  - `locale`: `Locale`（必填）；
  - `operationIds`: `string[]`（可选，1..30 个，须全部精确存在于该 `Revision` 的契约操作列表中；省略时自动选取核心/前序操作摘要）；
  - `guideStyle`: `"quickstart" | "integration" | "reference_overview"`（默认 `"quickstart"`）；
  - `guidance`: `string`（可选，≤ 500 字符）。

### 3.2 契约 Grounding 与真实 `apiRef` 白名单
- **契约裁剪**：Worker 读取精确 `api_definition_revisions.normalized_contract`，提取 API 标题/版本/Servers/Auth 认证方式，以及选定（或自动筛选）Operations 的 `operationId`、Method、Path、Summary、关键请求参数与响应码/示例结构。总输入契约摘要超出 **48,000 字符** 时按操作边界截断，并在 `warnings[]` 写入 `{ code: "contract_truncated", message }`。
- **受控 KDoc + `apiRef` 白名单校验**：
  - 受控转换器支持标准块集（`heading`、`paragraph`、`bulletList`、`orderedList`、`codeBlock`、`callout`、`steps`、`table`、`divider`、`blockquote`）及经过白名单核验的 **`apiRef` 节点**：仅当 `attrs.apiDefinitionId === 目标 apiDefinitionId` 且 `attrs.operationId` 精确存在于本 `Revision` 契约操作集合中时才允许保留；任何大模型捏造的 `operationId` 或其他非法 ID 节点一律安全剥离/降级为纯文本并在 `warnings[]` 写入 `invalid_api_ref_stripped`；
  - 最终整篇文档必须 100% 通过 `kdoc.Validate`。

### 3.3 预览确认与新建 Space 文档草稿
- **生成暂存载荷（`result_payload`）**：`title`、`suggestedSlug`、`body`（合法 KDoc V1）、`warnings[]`、`sourceRevision`、`referencedOperationIds[]`。
- **预览确认模态框**：
  - 展示结构化 KDoc 只读渲染预览（含 `apiRef` 卡片与告警横幅）；
  - 允许作者调整：文档 `title`（必填，1..200）、可选 `slug`（不填由服务端按规则派生，冲突返回 `409`）、`audience`（默认 `"public"`）以及确认/微调目标 `targetSpaceId` / `parentNodeId`；
  - 本期**不做已有草稿覆盖**，仅提供「创建为文档草稿」主按钮。
- **提交接口（`POST /api/v1/ai/jobs/{jobId}/commit-api-guide`）**：
  - 校验 `targetSpaceId` 实时 `edit` 权限与非归档、校验提交时可覆盖的 `body` 或服务端保留的合法 KDoc（且二次复核 `apiRef` 合法性），在同一事务内按 [ADR-056](../adr/ADR-056-space-unified-tree-and-authoring.md) 创建 `Document`、`DocumentVariant(draft)`、`DocumentWorkingCopy` 与 `space_nodes` 节点，更新 `ai_jobs.applied_at` 并返回新文档元信息；UI 成功提示后直接跳转至新建文档编辑器。

---

## 4. 权限矩阵与 AI 任务中心复用

| 动作 | 开关未开 (`enabled=false` 或 `authoring_enabled=false`) | Project/Space 已归档 | `viewer` | `editor` / `reviewer` / `administrator` |
| --- | :---: | :---: | :---: | :---: |
| 文档 → FAQ 生成与提交 | `409 AI_FEATURE_DISABLED` | `409 ARCHIVED` | `403`（UI 隐藏） | 允许（需同时拥有全选文档实时 `read` + 项目 FAQ `edit`） |
| OpenAPI → 指南生成与提交 | `409 AI_FEATURE_DISABLED` | `409 ARCHIVED` | `403`（UI 隐藏） | 允许（需拥有 API `read` + 目标 Space `edit`） |
| 查看 / 取消未完成 AI 任务 | — | 只读查看 / 可取消 | `403` | 允许（取消归发起人或项目管理员） |

- **任务进度复用**：所有二期异步任务均出现在既有项目 AI 任务查询（`listProjectAiJobs` / `getAiJob`）中，状态 `succeeded` 且 `appliedAt === null` 时可重新打开预览确认弹窗继续提交；`appliedAt !== null` 展示「已采纳」。

---

## 5. 无障碍与响应式验收基线

- **视口与主题**：所有新建弹窗、预览面板、操作多选器须在 `1440×900` 与 `390×844` × 浅/深双主题下 `0` 横向溢出、`@axe-core/playwright` `0` critical/serious 违规；
- **键盘导航与焦点恢复**：全部表单控件、预览勾选列表与关闭按钮支持标准键盘操作，`Escape` 关闭抽屉/弹窗并将焦点准确恢复至原触发按钮；任务运行/成功/失败状态使用 `aria-live` 通知。

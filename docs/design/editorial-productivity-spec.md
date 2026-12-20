# 高频编校与审阅工作流提效规格（`v1.2-C` / `P2-E34`）

- Status: **Implemented / Frozen（2026-12-20 `P2-T158`～`P2-T163` 全部交付并完成真实隔离栈验收与批次收口，实现结论以 [P2-T163 证据](../issues/evidence/P2-T163.md) 为准）**
- Date: 2026-12-20
- ADR: [ADR-079](../adr/ADR-079-editorial-productivity-templates-bulk-review-command.md)
- Plan: [editorial-productivity-plan.md](../plans/editorial-productivity-plan.md)
- Target Contracts: OpenAPI **`0.106.0`**（基线 `0.105.0` / 299 操作，向后兼容增量；含项目级模板分类共 **318 操作**）、前向迁移 **`0018_editorial_productivity.sql`**（基线 `0017` / 132 表 → **135 表 / 45 `z_core_change` 触发器**）

---

## 1. 产品目标与不可破坏边界

面向文档高频编写与审阅团队，补齐四大日常效率能力：**文档模板库**、**批量操作编排**、**审阅指派与批准门槛**、**管理台全局命令面板**。

必须遵守的产品红线：

1. **编校批准与线上发布分离**：模板建文、批量提审、改派审阅人、AI 辅助均不得自动批准或自动激活线上站点。
2. **禁止批量批准/批量发布**：`POST /projects/{projectId}/documents/bulk` 显式拒绝 `approve` / `publish`。
3. **不新增第 5 类角色**：审阅指派人仅限对该文档拥有 `approve` 权的 `Reviewer` 或 `Administrator`。
4. **`folder` 不产生 ACL 继承**：Space 级模板权限沿用 Space 读/写权限判定，不引入目录级 ACL。
5. **作者界面零内部术语**：界面文案不出现 AST、S3、Schema、WorkingCopy、Keyset、Outbox、ETag 等技术词。
6. **不引入 Git / PR / CI 概念**，也不新增 Redis / Kafka 等基础设施。

---

## 2. 数据库增量设计（planned `0018_editorial_productivity.sql`）

> 历史迁移 `0001..0017` 逐字节冻结不改；本迁移仅做前向增量变更。

### 2.1 `document_templates`

```sql
CREATE TABLE public.document_templates (
  id public.core_id PRIMARY KEY,
  organization_id public.core_id NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  project_id public.core_id NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  space_id public.core_id REFERENCES public.spaces(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (name = btrim(name) AND char_length(name) BETWEEN 1 AND 120),
  description text NOT NULL DEFAULT '' CHECK (char_length(description) <= 500),
  category text NOT NULL DEFAULT 'custom' CHECK (category IN ('prd', 'sop', 'postmortem', 'release_notes', 'custom')),
  locale public.core_locale NOT NULL,
  default_audience public.core_audience NOT NULL DEFAULT 'Internal',
  title_pattern text NOT NULL DEFAULT '' CHECK (char_length(title_pattern) <= 200),
  body jsonb NOT NULL CHECK (jsonb_typeof(body) = 'object'),
  metadata_version public.core_token NOT NULL,
  created_by_user_id public.core_id REFERENCES public.users(id) ON DELETE SET NULL,
  created_at timestamp with time zone NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamp with time zone NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT document_templates_project_org_fkey
    FOREIGN KEY (project_id, organization_id) REFERENCES public.projects(id, organization_id) ON DELETE CASCADE,
  CONSTRAINT document_templates_project_space_fkey
    FOREIGN KEY (project_id, space_id) REFERENCES public.spaces(project_id, id) ON DELETE CASCADE
);

CREATE UNIQUE INDEX document_templates_project_name_uidx
  ON public.document_templates (project_id, lower(name)) WHERE space_id IS NULL;
CREATE UNIQUE INDEX document_templates_space_name_uidx
  ON public.document_templates (space_id, lower(name)) WHERE space_id IS NOT NULL;
CREATE INDEX document_templates_project_updated_idx
  ON public.document_templates (project_id, updated_at DESC, id);
```

- 校验约束与触发器：
  - `0001_core.sql` 已存在 `projects_id_organization UNIQUE (id, organization_id)` 与 `spaces_project_id_id_key UNIQUE (project_id, id)`，上述两条复合外键直接生效（PostgreSQL 默认 `MATCH SIMPLE` 自动兼容 `space_id IS NULL`）；
  - 新增 `BEFORE UPDATE` 不可变触发器，禁止修改 `id`、`organization_id` 与 `project_id`；
  - 复用挂接 `asset_references`（`core_track_asset_references('body', '', '', 'id')`）与 `drawing_references`（`core_track_drawing_references('body', '', '', 'id')`）两条 `AFTER INSERT OR DELETE OR UPDATE OF body` 触发器，确保原文档删除后模板仍引用的图片/附件/画板不会被孤儿清理或退休；
  - 挂接 `z_core_change` 触发器（`'document_template'`），实现时同步更新 `scripts/db-smoke.mjs` 与 `scripts/db-constraints.mjs` 中触发器总数断言，并核实 Worker 所有 `core.change.v1` 消费者对 `target.kind = 'document_template'` 安全 noop ack，以及 `raw_events` Webhook 订阅的预期行为。

### 2.2 `document_variants`、`document_editorial_decisions` 与 `revision_action_requests`

- `document_variants` 新增可空列与触发器：
  - `assigned_reviewer_user_id public.core_id REFERENCES public.users(id) ON DELETE SET NULL`
  - `assigned_at timestamp with time zone`
  - `CHECK ((assigned_reviewer_user_id IS NULL) = (assigned_at IS NULL))`
  - `CHECK (assigned_reviewer_user_id IS NULL OR (editorial_state = 'in_review' AND deleted_at IS NULL))`（软删文档/变体与移出组织成员时显式清理活跃待审指针）
  - 新增 `BEFORE UPDATE` 触发器：当 `NEW.assigned_reviewer_user_id IS NULL AND OLD.assigned_reviewer_user_id IS NOT NULL` 时自动将 `NEW.assigned_at := NULL`，避免删用户触发 `ON DELETE SET NULL` 后违背成对空/非空 CHECK；
  - 扩展现有 `rotate_document_editorial_context()` 触发器函数，将 `assigned_reviewer_user_id` 纳入 `IS DISTINCT FROM` 轮换条件，确保改派审阅人时同步轮换 `editorial_version` 与 `documents.metadata_version`；
  - 索引：`document_variants_assigned_reviewer_idx ON document_variants (assigned_reviewer_user_id, document_id, locale) WHERE deleted_at IS NULL AND editorial_state = 'in_review' AND assigned_reviewer_user_id IS NOT NULL`
- `document_editorial_decisions` 新增可空列：
  - `reviewer_user_id public.core_id REFERENCES public.users(id)`（**不带 `ON DELETE SET NULL`**，对齐同表 `actor_id` 与不可变触发器 `document_editorial_decisions_immutable`，防止删用户时级联 `UPDATE` 报错中断；展示层沿用 `'已移除成员'` 回退）
  - 扩展 `document_editorial_decisions_action_check` 允许 `'assign_reviewer'`（需同步核实 `action = 'archive'` 检查与 `revision_no` 可空语义：`'assign_reviewer'` 允许 `revision_no` 为当前待审修订号）。
- `revision_action_requests` 扩展约束：
  - 扩展 `revision_action_requests_operation_check`，允许 `'revision-create'`、`'editorial-action'`、`'assign-reviewer'` 与 `'bulk-submit-review'`。

### 2.3 `project_editorial_settings`

```sql
CREATE TABLE public.project_editorial_settings (
  project_id public.core_id PRIMARY KEY REFERENCES public.projects(id) ON DELETE CASCADE,
  unresolved_annotation_policy text NOT NULL DEFAULT 'warn'
    CHECK (unresolved_annotation_policy IN ('off', 'warn', 'block')),
  rejection_templates jsonb NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(rejection_templates) = 'array' AND jsonb_array_length(rejection_templates) <= 20),
  metadata_version public.core_token NOT NULL,
  updated_at timestamp with time zone NOT NULL DEFAULT clock_timestamp()
);
```

- 升级兼容：既有项目无行时按默认 `{ unresolvedAnnotationPolicy: "warn", rejectionTemplates: [] }` 读取，零数据回填风险；无行时以 `version = "empty"` 生成确定性初始强 `ETag`（参照 `project_ai_settings` 模式）。
- 内容校验：应用层严格校验 `rejection_templates[]` 每项 `id` 非空唯一且符合 `core_id`、`title` 去空白后 1..60 字符、`body` 去空白后 1..1000 字符。
- 审计：挂接 `z_core_change` 触发器（`'project_editorial_settings'`），并同步核实 Worker 对该 `target.kind` 安全 noop ack 及 `raw_events` Webhook 订阅行为。

---

## 3. OpenAPI `0.106.0` 契约增量设计（planned）

### 3.1 文档模板端点

全部模板管理与导入导出端点统一收敛在 `/projects/{projectId}/document-templates/...` 下（仅 `saveDocumentAsTemplate` 挂在源文档路径并由源文档解析 `projectId`），确保内置模板与自定义模板均具备明确的 Project 级鉴权锚点。

| Method & Path                                                               | OperationId                     | 权限与并发                                           | 说明                                                                                              |
| --------------------------------------------------------------------------- | ------------------------------- | ---------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `GET /projects/{projectId}/document-templates`                              | `listDocumentTemplates`         | `Viewer+`（Space 模板按实时读权静默过滤）            | 支持 `spaceId`、`category`、`scope=all\|project\|space`、`q`、`includeBuiltins`、Keyset 游标      |
| `POST /projects/{projectId}/document-templates`                             | `createDocumentTemplate`        | 对应作用域 `Editor+`；归档 `409`                     | 校验 KDoc V1 + 嵌套约束；同 scope 重名 `409`；自定义 ID 使用 `tpl_` 前缀                          |
| `GET /projects/{projectId}/document-templates/{templateId}`                 | `getDocumentTemplate`           | `Viewer+`（无权掩码 `404`）                          | 支持内置模板与自定义模板，返回含 `body` 的详情与强 `ETag`                                         |
| `PUT /projects/{projectId}/document-templates/{templateId}`                 | `updateDocumentTemplate`        | 对应作用域 `Editor+`；强 `If-Match`；归档 `409`      | 整体替换元数据与 `body`；内置模板固定返回 `409 BUILTIN_TEMPLATE_READ_ONLY`                        |
| `DELETE /projects/{projectId}/document-templates/{templateId}`              | `deleteDocumentTemplate`        | 创建者或 `Administrator`；强 `If-Match`；归档 `409`  | 物理删除自定义模板（不影响已建文档）；内置模板固定返回 `409 BUILTIN_TEMPLATE_READ_ONLY`           |
| `POST /projects/{projectId}/document-templates/{templateId}/create-document`| `createDocumentFromTemplate`    | 目标 Space `Editor+`；`Idempotency-Key`；归档 `409`  | 新建 `draft` 文档并重生成全部 `blockId`/`occurrenceId`；复用 `document_create_requests`（加 `"template-create\|" + templateId` fingerprint 前缀） |
| `POST /documents/{documentId}/save-as-template`                             | `saveDocumentAsTemplate`        | 源文档 `read` + 目标模板作用域 `Editor+`；归档 `409` | 剥离修订/审校/批注/权限，重生成 block ID 保存为模板；不可达或无权 `documentLink` 降级文本并返回 `warnings[]` |
| `GET /projects/{projectId}/document-templates/{templateId}/export`          | `exportDocumentTemplatePackage` | `Viewer+`（无权掩码 `404`）；归档允许                | 导出标准 `kind: "document"` `.dfpkg`，在 `manifest.json` 附加可选 `templateMeta`（不升 `formatVersion`） |
| `POST /projects/{projectId}/document-templates/import`                      | `importDocumentTemplatePackage` | 目标作用域 `Editor+`；归档 `409`；multipart `.dfpkg` | 复用 `nativepkg` 解析校验 SHA-256 与 ZIP Bomb 防线后创建模板                                      |

- **内置种子模板 ID 规范**：内置 4 套只读模板 ID 统一使用符合 `core_id` 正则的保留前缀：`builtin_prd`、`builtin_sop`、`builtin_postmortem`、`builtin_release_notes`（不使用冒号 `:`）。通过 `GET /projects/{projectId}/document-templates?includeBuiltins=true` 返回 `source: "builtin"`，支持直接建文、导出 `.dfpkg` 或克隆至项目/空间，无需污染数据库表。
- **`.dfpkg` 模板互操作细则**：
  1. **元数据往返**：导出时利用 [ADR-078](../../adr/ADR-078-native-lossless-package-format.md) D8 向前兼容规则在 `manifest.json` 附加可选 `templateMeta: { name, description, category, titlePattern }`（不升 `formatVersion`）；导入时优先读取 multipart 显式覆写值，缺失时回退 `templateMeta`，再缺失回退 `variant.title`。
  2. **多语种包解析**：`document_templates` 为单语种模型；导入单语种 `.dfpkg` 自动选中该语种，导入多语种 `.dfpkg` 时**要求显式传入 `locale` 参数**指定待导入变体，否则返回 `422`。
  3. **资源、Snippet 权限与外部链接**：二进制资产与画板落库严格遵循 `ADR-074` 事务外对象 I/O（引用由 `document_templates` 触发器保护）；遇到目标项目缺失的 `snippetRef` 严守 `ADR-078 D6`——仅 `Reviewer`/`Administrator` 可自动建批为已批准修订，普通 `Editor` 返回 `422`（或显式传入 `inlineMissingSnippets=true` 内联展开为普通块）；不可达或无权 `documentLink` 降级为普通文本（保留展示文字）并在响应 `warnings[]` 提示。

### 3.2 批量操作编排端点

- `POST /projects/{projectId}/documents/bulk`（`bulkOperateDocuments`）
  - 请求体：`{ action, documentIds (1..50, 去重), locale?, targetParentNodeId?, ownerUserId?, reviewDate?, expirationDate?, audience?, applyAllVariants?, reviewerUserId?, clearFields? }`
  - `action` 枚举：`assign_owner` | `set_governance_dates` | `set_audience` | `move_to_node` | `submit_review` | `move_to_trash`（严格禁止 `approve` / `publish`）
  - **独立短事务执行器**：绕过 `runProjectOperation` 单事务封装，在外层仅做请求体格式与上限（≤50）校验；随后按 `documentId COLLATE "C"` 顺序为每篇文档开启**独立短 PostgreSQL 事务**，重新校验最新会话与权限并注入 `docfabric.actor_id` / `docfabric.operation` / `docfabric.mutation_id` GUC（同批次共享或派生可追溯 `mutation_id`）；检测到 `ctx.Err() != nil` 时立即中止剩余篇目。
  - **动作细则与权限口径**：
    - `assign_owner`：校验 `core_project_role(project, user) IS NOT NULL`（完整覆盖直接成员与 `ADR-039` 团队派生成员，同步修复单篇 `document_governance.go` 中的 `projectMemberExists`）；
    - `set_audience`：`applyAllVariants=true` 在单篇短事务内全有或全无——若该文档存在任意 `archived` 变体，整篇失败返回 `409 ARCHIVED`；
    - `move_to_node` 与 `move_to_trash`：同时校验目标文档 `edit` 与所属 Space `canManageSpaceTree`；`move_to_node` 将自身移入自身或成环返回 `422`、跨 Space 返回 `422`，批量含父子关系时按 `documentId COLLATE "C"` 独立执行；`move_to_trash` 默认 `promote` 且严禁静默强制解绑活跃站点，命中引用返回 `409 NODE_IN_USE`。
  - **幂等语义（`submit_review`）**：强制要求 `Idempotency-Key`；逐篇子键采用定长哈希派生 `sha256(requestKey + "\x00" + documentId)` 并持久化至 `revision_action_requests(operation='bulk-submit-review')`。每篇短事务按**「鉴权与归档检查 → 优先查子幂等键（同指纹直接返回原成功结果、异指纹返回 `409 IDEMPOTENCY_KEY_REUSED` 记入该篇失败项）→ 状态机校验（已在 `in_review` 返回 `409 EDITORIAL_CONFLICT`）→ 同事务建 Revision 并提审」**顺序执行，确保部分失败重放不将已成功项误判为冲突。
  - 响应：`200 OK` `{ action, total, succeeded, failed, items: [{ documentId, locale?, ok, status, code?, detail? }] }`（无权或不存在统一掩码为 `404` 记入失败项）。

### 3.3 审阅指派、审阅人候选、项目编校策略与文档列表/计数增量

- `GET /projects/{projectId}/editorial-settings`（`getProjectEditorialSettings`）：Project `Viewer+`，返回强 `ETag`（无行时基于 `version = "empty"`）。
- `PUT /projects/{projectId}/editorial-settings`（`updateProjectEditorialSettings`）：Project `Administrator`，强 `If-Match`，归档 `409`。
- `GET /documents/{documentId}/editorial/reviewer-candidates`（`listEditorialReviewerCandidates`）：参照 [ADR-062](../../adr/ADR-062-document-inline-annotations-and-comments.md) `annotation-mention-candidates` 模式，对目标文档具备 `submit_review` 或 `approve` 权的调用者开放，支持 `q`、`limit`、`cursor`；服务端实时计算 `活跃组织成员 ∩ 对目标文档具备 approve 权`（精准兼容 `restricted` Space 与 `custom` Document 覆盖授权）。
- `PUT /documents/{documentId}/editorial/reviewer?locale=...`（`assignEditorialReviewer`）：统一按四角色矩阵动作 **`submit_review`** 鉴权（涵盖 `Editor+` 与 `Reviewer+`）；强 `If-Match`、`Idempotency-Key`（写入 `revision_action_requests(operation='assign-reviewer')`）、归档 `409`；限 `in_review` 状态；`reviewerUserId: null` 表示取消指派；与当前指派相同做 no-op 不写冗余决策行；非项目成员或对目标文档无 `approve` 权限返回 `422`。
- 既有端点与 Schema 向后兼容增量：
  - `applyEditorialAction`：请求体增加可选 `reviewerUserId`（仅 `submit` 允许传入，无 `approve` 权则返回 `422` 且提审事务整体回滚）；当 `action = "approve"` 且项目策略为 `block` 且当前 `(documentId, locale)` 未解决批注数 `>= 1` 时，返回 **`409 UNRESOLVED_ANNOTATIONS_BLOCK_APPROVAL`**（problem extension `unresolvedCount: integer`）；策略为 `warn` 且存在未解决批注时返回 `200`，统一由响应体 `Editorial.unresolvedAnnotationCount` 标出数量。
  - `Editorial` schema 增加可选字段：`assignedReviewerUserId`、`assignedReviewerDisplayName`、`assignedAt`、`unresolvedAnnotationCount`、`unresolvedAnnotationPolicy`。**写并发 `If-Match` ETag 仅基于稳定编校状态（`editorial_version`、`editorialState`、`reviewRevision`、`approvedRevision`、`assignedReviewerUserId`、`decisions`）生成，显式剥离 `unresolvedAnnotationCount`、`unresolvedAnnotationPolicy` 与实时显示名**，严守 ADR-062 D1 不变量。
  - **`VariantSummary`** schema（`Document.variants[]`）增加可选变体级字段：`assignedReviewerUserId`、`assignedReviewerDisplayName`、`assignedAt`、`unresolvedAnnotationCount`。OpenAPI 中无 `DocumentListItem` schema（列表直接复用 `Document`）；`Document` 根级不放有歧义的单数审阅人字段，仅可选增加聚合字段 `totalUnresolvedAnnotationCount`（全部活跃变体未解决批注之和）。
  - `GET /projects/{projectId}/documents` 增量支持查询参数：`assignedReviewerUserId`（`me` | `unassigned` | `<userId>`）与 `hasOpenAnnotations`（`true` | `false`）。`unassigned` 严格限定 **`editorial_state = 'in_review' AND deleted_at IS NULL AND assigned_reviewer_user_id IS NULL`**；当 `locale` 与 `assignedReviewerUserId` / `hasOpenAnnotations` 同时传入时，须在**同一个未删除 `(document_id, locale)` 变体**上联合匹配。`keysetFilterDigest` 纳入全部新参数（`me` 绑定解析后的 `s.principal`）。
  - `GET /projects/{projectId}/counts`（`ProjectCounts`）增量返回调用者维度的可选字段：`assignedToMeDocuments` 与 `ownedByMeDocuments`，为文档台账快捷页签提供准确跨页计数。

---

## 4. 管理台 UI 与交互规格

### 4.1 模板选择器与模板管理页

- **入口与独立模板编辑页**：
  1. 项目左侧导航「内容资产」分组下新增一级入口 **「模板库」**（`#/projects/{projectId}/templates`），支持按「内置 / 项目模板 / 空间模板」与项目自定义分类筛选、顶栏「分类管理」弹窗（增删改自定义分类，内置 5 分类只读，删除自定义分类时关联模板自动归回「自定义」）、新建模板（轻量弹窗仅设基础属性、绝不内嵌正文编辑器，提交后直达独立页）、导入 `.dfpkg`、克隆、导出与删除；
  2. 独立模板编辑页 `#/projects/{projectId}/templates/{templateId}`（`TemplateEditorView.tsx`）：对齐文档/FAQ/复用内容编辑工作台，顶部 40px 工具栏支持撤销/重做、宽窄切换、`EditorVariantToggle`（默认 `block` 块模式并可切换 `classic`）、专注模式与预览；画布内联编辑模板名称与全能力 `KdocEditor` 正文；右侧 `EditorProperties` 属性面板（宽屏默认展开可收起，窄屏为右侧抽屉）集中维护分类（带「管理分类」快捷入口）、说明、默认语言、默认受众、标题模式（带实时预览）及只读作用域/模板 ID/快捷与危险动作，共享统一保存、`Cmd/Ctrl+S`、412 冲突保护与脏态离开拦截；
  3. 全部模板与批量操作弹窗（新建、分类管理、导入 `.dfpkg`、预览、从模板新建文档、另存为模板、批量操作弹窗）统一遵循单行紧凑 Header + `?` `HelpTip` 规范，禁止常驻高 `DialogDescription`；
  4. 知识空间内新建文档弹窗/下拉提供「从模板新建」（保留「新建空白文档」为默认首项）；编辑器顶部「更多」菜单新增「另存为模板」。
- **状态覆盖**：加载骨架、空状态（提示内置 4 套模板立即可用）、无写权限只读态、归档只读提示、名称冲突 `409`、`.dfpkg` 校验失败错误明细、保存并发 `412` 保留本地输入。

### 4.2 知识空间「文档管理」树形表格与批量操作栏（`SpaceDocumentsTab.tsx` + `SpaceDocumentTreeTable.tsx` + `DocumentBulkActionBar.tsx`）

- 全部批量操作迁入知识空间工作台：在空间工作台新增独立 **「文档管理」** Tab（`#/projects/{projectId}/spaces/{spaceId}/documents`），并在左侧目录树顶部增加「批量管理」快捷入口、在文件夹详情页增加「批量管理此目录」快捷跳转（均受 Dirty Guard 保护）；下线原侧栏「全部文档」入口（保留 `#/projects/{projectId}/documents/{documentId}` 与 `?documentId=` 旧深链重定向，裸 `/documents` 重定向至 `/spaces` 或 `/templates?createDoc=open`）。
- 列表渲染为与文档工作区一致的**树形表格**（复用 `buildSpaceTree` 层级与排序）：展示文件夹与父/子文档缩进、展开/收起及「全部收起/全部展开」、文件夹三态复选框（一键勾选/取消其下可编辑命中文档）与「打开目录」按钮；筛选时保留命中文档的完整祖先路径（未命中的上级文档灰显、不可勾选），并移除冗余「目录位置」列；默认每页 `100` 条（选项 `50/100`），确保常规空间完整呈现树结构。
- 在空间文档管理列表内支持按目录子树 / 编校状态 / 受众 / 语言 / 负责人（真实项目成员目录）/ 审阅人 / 未解决批注联合筛选，并在现有「AI 生成 FAQ（≤5 篇）」与「更改负责人」基础上扩展操作（抽离可复用项目成员/审阅人选择器供 `P2-T161` 与 `P2-T162` 共享）：
  - **更改负责人**：改为真实项目成员下拉选择（支持搜索、清空，完整支持直接成员与团队派生成员）；
  - **设置治理日期**：弹窗设置复审日/过期日（各自支持「保持不变 / 更新为 / 清空」三态）；
  - **更改受众**：选择目标语言（或「全部已有语言」）与目标受众；明确提示「仅修改草稿受众，不会直接变更线上站点」（全部已有语言遇任一已归档语种时单篇报错跳过）；
  - **移动目录**：选择目标目录（仅当选中文档均位于同一知识空间时启用，跨空间时置灰并给出清晰说明）；
  - **批量提审**：选择语言与可选审阅人（跨多篇文档使用项目级 `Reviewer`/`Administrator` 候选，并提示受限文档如遇目标审阅人无权将在结果明细单篇报告 `422`），二次确认提示「将基于当前草稿生成新修订并提交审阅，不会自动批准或发布」；
  - **移入回收站**：高危二次确认，明确「遇到被站点引用的文档会跳过并报告原因，不会强制断开线上站点」。
- **结果明细面板与计数联动**：展示「成功 X 篇，失败 Y 篇」与逐篇错误原因；**失败项自动保留勾选**，方便作者修正后重试；完成后同步失效 `{ projectId }` 缓存并刷新空间目录树、`文档管理` / `回收站` Tab 计数及侧栏计数徽标。

### 4.3 审阅指派、待我审阅与批注门槛 UI

- **空间「文档管理」快捷页签与总览跨空间待审**：空间「文档管理」提供「全部 / 待我审阅 / 我负责的 / 审核中」视图切换；跨空间「待我审阅」由项目总览「我的待审」承接，补齐「全部待审 / 指派给我」切换（直接复用 `/counts` 既有 `assignedToMeDocuments`，保持冷启动 6 次请求不变）。
- **审阅态与提审弹窗**：
  - 提审与改派弹窗调用 `GET /documents/{documentId}/editorial/reviewer-candidates`（仅列出对目标文档具备实时审阅权的成员，可留空）；
  - 审阅态顶部显示当前指派审阅人，支持一键改派/取消指派/「由我接单」（Reviewer+）；
  - 批准操作：策略为 `warn` 且存在未解决批注时弹确认框提示数量与「打开批注侧栏」按钮；策略为 `block` 时禁用直接批准或点击后引导解决全部未解决批注（服务端仍强拦截）；
  - 退回修改弹窗：提供项目驳回意见模板快捷 chips，一键插入可继续编辑。
- **项目设置 → 编校与审阅（独立 `"editorial"` Tab）**：在 `ProjectSettingsView.tsx` 既有 `"basic"` / `"ai"` 之外新增独立第三 Tab `"editorial"`，沿用底部 `FormActions` 与切 Tab 脏态离开拦截；仅 Project Administrator 可保存 `unresolvedAnnotationPolicy`（关闭 / 提示后允许 / 阻止批准）与维护项目驳回意见模板（增删改排序，最多 20 条）。

### 4.4 全局命令面板（`CommandPalette.tsx`）

- 挂载在 `ProjectAppShell.tsx`，保持 `ProjectQuickSearch.tsx` 原样不破 `p2-t057-shell-hub-search.test.ts`；改动 `ProjectAppShell.tsx` / `TopBar.tsx` 严格遵守该测试对 `@docfabric/ui` 语义 token 与禁止 legacy shims 的静态守卫。
- 顶部栏右侧放置紧凑触发按钮（展示 `⌘K` / `Ctrl+K` 提示）；编辑区聚焦时提示 `⌘⇧K` / `Ctrl+Shift+K`。
- 快捷键判定复用 `layoutPreferenceModel.ts` 的 `isEditableKeyboardTarget` 并补充 `.closest(".ProseMirror")`（仓库不存在 `[data-kdoc-editor]`）：
  - `event.defaultPrevented` 或焦点位于 `.ProseMirror` / `<input>` / `<textarea>` / `<select>` / `[contenteditable]` 时，不拦截无 Shift 的 `Cmd/Ctrl+K`（确保编辑器内超链接弹窗与 `documentLink` 选区不受影响）；
  - `Cmd/Ctrl+Shift+K` 在编辑器内外均可唤起面板并调用 `event.preventDefault()`。
- 分组顺序：快捷动作（按权限与归档态裁剪，「从模板新建文档」直达 `#/projects/{projectId}/templates?createDoc=open`）→ 页面导航（收录「模板库」，移除已下线的「全部文档」）→ 知识空间 → 文档检索结果（防抖 200ms + `AbortController`）；所有路由/文档切换强制走 `ProjectAppShell` 既有 `onSelectRoute` 与未保存修改拦截（Dirty Guard），禁止直接改写 `window.location.hash`。
- 键盘与 Zen 模式规范：`ArrowUp/Down` 循环高亮、`Enter` 执行、弹窗容器带 `role="dialog"` 且 `Escape` 调用 `event.preventDefault()` 以接入 `ZEN_ESCAPE_OVERLAY_SELECTOR`（避免关命令面板时顺带退出 Zen 模式）、关闭后归还焦点至触发前元素、`aria-activedescendant`、`axe` 0 critical/serious。

---

## 5. 验证与验收矩阵（供 `P2-T163` 收口）

1. **权限与越权防探测**：Viewer 不可建模板/不可批量写/不可改策略；Editor 不可改项目编校策略、不可批准、不可将无审阅权成员指派为审阅人；受限空间/自定义权限文档的 `reviewer-candidates` 与跨 Space/无权模板、批量操作均准确裁剪与掩码防泄露。
2. **数据、引用与发布不变量**：模板建文生成新 `blockId`；原文档删除后模板所引资产/画板仍受保护；删除被指派用户不会因 `ON DELETE SET NULL` 或不可变触发器失败，软删文档/变体同步清空活跃审阅指针；团队派生成员可批量设为负责人；批量 `set_audience` / `submit_review` 绝不改动 Active Publication；`block` 策略后端直调 API 强制返回 `409 UNRESOLVED_ANNOTATIONS_BLOCK_APPROVAL`；批量 `move_to_trash` 遇活跃站点引用返回 `409 NODE_IN_USE` 且不强解绑。
3. **并发、幂等与多语种查询**：`PUT` 模板/策略/审阅指派缺 `If-Match` 返回 `428`、过期返回 `412`；**审阅期间新增/解决批注或修改策略不导致 `Editorial` 的 `If-Match` 失效报 `412`**；批量 `submit_review` 重放同 `Idempotency-Key`（含部分失败场景）不产生重复 Revision 或误报冲突；`locale` 与 `assignedReviewerUserId`/`hasOpenAnnotations` 联合筛选仅命中同一活跃变体，`unassigned` 不匹配 `draft`/`approved`；Keyset 游标篡改/变更返回 `400 INVALID_CURSOR`。
4. **前端真实状态与无障碍**：独立「模板库」、空间内「文档管理」批量操作（含失效 `{ projectId }` 缓存与刷新空间 Tab/树计数）、审阅、总览跨空间「指派给我」、项目设置 `"editorial"` 独立 Tab、命令面板全量实测 loading/empty/error/conflict/permission/responsive 与键盘焦点（含编辑器内 `Cmd/Ctrl+K` 不劫持、Zen 模式 `Escape` 不误退 Zen、Dirty Guard 路由保护）。
5. **`.dfpkg` 模板互操作**：导出模板为 `.dfpkg`（含 `templateMeta`）→ 跨项目/同项目导入为模板（含多语种包指定 `locale` 与 `Editor` 缺 `snippetRef` 校验）→ 一键建文，验证块结构与嵌套属性无损、块 ID 重新生成。

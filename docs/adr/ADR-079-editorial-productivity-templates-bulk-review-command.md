# ADR-079 — 高频编校与审阅工作流提效：文档模板库、批量操作编排、审阅指派与批准门禁及全局命令面板

- Status: Accepted（2026-12-20 用户确认 `v1.2-C` 为阶段 1 首发批次并授权立项规划，新建分支 `codex/v1.2c-editorial-productivity`）
- Date: 2026-12-20
- Scope: `api/openapi.yaml`（planned `0.106.0`）、`backend/migrations/0018_editorial_productivity.sql`（planned）、`backend/internal/core`、`apps/admin-web`
- Extends: [ADR-004](ADR-004-working-copy-revision.md)（精确 Revision 与人工审批）、[ADR-010](ADR-010-effective-permissions.md)（四类角色矩阵）、[ADR-016](ADR-016-exact-revision-review.md)（编校决策协议）、[ADR-044](ADR-044-document-governance-metadata.md)（治理元数据）、[ADR-056](ADR-056-space-unified-tree-and-authoring.md)（`space_nodes` 单父级树）、[ADR-060](ADR-060-content-deletion-trash-and-force-unbind.md)（回收站软删除与站点引用保护）、[ADR-062](ADR-062-document-inline-annotations-and-comments.md)（外置划词批注）、[ADR-073](ADR-073-stateless-keyset-list-pagination.md)（无状态 Keyset 游标）、[ADR-074](ADR-074-conditional-get-and-out-of-transaction-object-io.md)（短事务与按页批量读）、[ADR-078](ADR-078-native-lossless-package-format.md)（`.dfpkg` 原生无损包）
- Spec: [editorial-productivity-spec.md](../design/editorial-productivity-spec.md)
- Plan: [editorial-productivity-plan.md](../plans/editorial-productivity-plan.md)
- Epic: [P2-E34](../issues/phase-2/README.md#p2-e34)（`P2-T158`～`P2-T163`）

---

## Context

`v1.0.12-beta.4` 与阶段 0（`main@35d05c03`）收口后，DocFabric 已具备完整的编校、审阅、发布与分发闭环，但真实高频文档团队在日常编校中仍有四处显著效率断点：

1. **缺乏可复用文档模板**：新建文档只能从空白草稿或复制现有文档开始，缺少 Project/Space 级结构化模板库（PRD、SOP、故障复盘、Release Notes）及可跨项目复用的导入导出通道。
2. **台账批量操作过窄**：`apps/admin-web/src/components/documents/DocumentBulkActionBar.tsx` 目前仅支持「更改负责人」（且仍为手输用户 ID 文本框）和「AI 生成 FAQ（≤5 篇）」，且前者由前端串行逐篇调用 `getGovernance` + `updateGovernance`，缺乏批量改 Audience、移动目录、设复审/过期日、批量提审与批量移入回收站能力。
3. **审阅协作缺少指派、待办视图与质量门槛**：`document_variants` 虽跟踪 `editorial_state` / `review_revision` / `approved_revision`，但没有「指定审阅人」与「待我审阅」队列；[ADR-062](ADR-062-document-inline-annotations-and-comments.md) 将未解决批注定为非阻断提示，缺少项目管理员按需切换为强阻止批准（`block`）的开关；退回修改（`return`）缺乏常用驳回意见模板。
4. **管理台跨空间跳转成本高**：管理台侧栏与页内 `ProjectQuickSearch` 主要服务单页检索，缺少覆盖导航、空间、文档、快捷建文与抽屉开关的键盘命令面板；且编辑器内 `packages/kdoc-editor/src/react/KdocEditor.tsx:1063` 已占用 `Mod-K` 打开超链接弹窗，`apps/admin-web/src/tests/p2-t057-shell-hub-search.test.ts:98` 断言 `ProjectQuickSearch.tsx` 不含 `CommandDialog|⌘K`。

---

## Decisions

### D1. 文档模板库与 `.dfpkg` 无损载体复用

- 新增 `document_templates` 表，支持 **Project 级共享模板**（`space_id IS NULL`）与 **Space 级专属模板**（`space_id IS NOT NULL`），同作用域内 `lower(name)` 唯一。
- 正文复用 **KDoc V1** JSON，并严格执行 [ADR-065](ADR-065-nested-container-blocks-authoring-and-export.md) 写时嵌套约束校验；随应用内置 4 套开箱即用的只读种子模板（PRD / SOP / 故障复盘 / Release Notes），不向数据库预灌全局跨租户脏行，支持一键新建文档或克隆为自定义模板。
- 从模板创建文档时**强制重生成全部 `blockId` 与 `occurrenceId`**，仅在目标未归档 Space 创建 `draft` `WorkingCopy`（绝不提审、批准或发布）。
- 模板导入/导出直接复用 [ADR-078](ADR-078-native-lossless-package-format.md) 既有 `kind: "document"` `.dfpkg` 格式，**不新增包格式、不升 `formatVersion`**；也支持从任意可读文档「另存为模板」（剥离修订历史、审校决策、批注与 RBAC）。
- **权限**：`Viewer+` 可读取有权模板（无权 Space 专属模板静默过滤、零泄露）；对应作用域 `Editor+` 可创建/编辑模板与从模板建文；删除限创建者或 `Administrator`；归档项目/空间返回 `409 ARCHIVED`。

### D2. 服务端逐篇独立短事务的批量操作编排

- 新增 `POST /projects/{projectId}/documents/bulk`（单次上限 **`50` 篇**），支持 6 类动作：
  1. `assign_owner`（Document 级 `owner_user_id`，保留复审/过期日）
  2. `set_governance_dates`（Document 级 `reviewDate` / `expirationDate`，支持单改或清空）
  3. `set_audience`（Variant `WorkingCopy` 级，指定 `locale` 或 `all_variants`；不改写已批准修订或 Active Publication）
  4. `move_to_node`（Space 树级，限同 Space 内遵守 `ADR-056` 深度 ≤10 与无环约束）
  5. `submit_review`（为指定 `locale` 创建当前草稿精确 Revision 并提审，可选同时传入 `reviewerUserId`；要求 `Idempotency-Key`）
  6. `move_to_trash`（Document 级软删除，复用 `ADR-060`，子节点默认 `promote`；**严禁静默强制解绑活跃站点**，命中引用返回 `409 NODE_IN_USE` 明细）
- **明确禁止批量 `approve` 与批量 `publish`**：严守人工逐篇审阅与编校/发布分离红线，不引入 Git/PR 模型。
- **执行原子性策略**：按 `documentId COLLATE "C"` 顺序为每篇文档执行**独立短 PostgreSQL 事务**（符合 [ADR-074](ADR-074-conditional-get-and-out-of-transaction-object-io.md) 低锁持有原则），严禁“大事务全回滚”拖慢并发编辑，也严禁静默吞错；响应返回 `200 OK` 及逐篇结果明细 `{ action, succeeded, failed, items[] }`，前端保留失败项勾选状态以便核查或重试。
- 前端将负责人输入升级为真实项目成员选择器，不再要求手填用户 ID。

### D3. 审阅指派、待我审阅视图与批准门槛策略（零新增角色）

- **审阅指派（Assigned Reviewer）**：
  - 在 `document_variants` 增加可空列 `assigned_reviewer_user_id`、`assigned_at`（CHECK 成对空/非空），在 `document_editorial_decisions` 增加可空列 `reviewer_user_id` 记录历史指派。
  - **不新增第 5 类角色**：被指派人必须为项目成员且对该文档具备 `approve` 权限（即 `Reviewer` 或 `Administrator`），否则返回 `422`。
  - 提审（`editorialAction('submit')`）支持可选 `reviewerUserId`；新增 `PUT /documents/{documentId}/editorial/reviewer?locale=...` 支持 `in_review` 态改派（`Editor+` 可指派或改派，`Reviewer+` 可接单/转派；强 `If-Match` 乐观锁）。
  - 执行 `approve` / `return` / `archive` 后清空活跃待审指针（`assigned_reviewer_user_id = NULL`, `assigned_at = NULL`），保留决策历史行。
- **「待我审阅」与过滤增强**：
  - `GET /projects/{projectId}/documents` 增量支持 `assignedReviewerUserId`（`me` / 具体 userId / `unassigned`）与 `hasOpenAnnotations`（`true` / `false`），完整纳入 `keysetFilterDigest`，维持 [ADR-073](ADR-073-stateless-keyset-list-pagination.md) 无状态签名游标契约。
- **未解决批注批准门槛与驳回意见模板**：
  - 新增 1:1 表 `project_editorial_settings`（参照 `project_ai_settings` 模式）：
    - `unresolved_annotation_policy`：`off | warn | block`，**默认 `'warn'`**（100% 兼容既有 [ADR-062](ADR-062-document-inline-annotations-and-comments.md) 非阻断语义）。
    - 当设为 `'block'` 且同 `(document_id, locale)` 存在 `status = 'open' AND deleted_at IS NULL` 的批注线程时，后端 `editorialAction('approve')` 同事务强拦截并返回 **`409 UNRESOLVED_ANNOTATIONS_BLOCK_APPROVAL`**（附 `unresolvedCount`），前端不可绕过。
    - `rejection_templates`：项目级驳回意见模板 JSON 数组（最多 `20` 条，每条含 `id`、`title ≤ 60`、`body ≤ 1000`），仅 Project `Administrator` 可改写（强 `If-Match`）；UI 内置 4 条默认种子文案并支持一键填入再编辑。

### D4. 独立管理台全局命令面板与快捷键避让

- 新增独立组件 `apps/admin-web/src/components/shell/CommandPalette.tsx`，挂载于 `ProjectAppShell.tsx`，**不修改** `ProjectQuickSearch.tsx`，完整保留 `p2-t057-shell-hub-search.test.ts` 的既有内联搜索契约。
- **快捷键避让规则**：
  - 焦点位于非编辑区（复用 `layoutPreferenceModel.ts` 的 `isEditableKeyboardTarget` 且 `!event.defaultPrevented`）时，`Cmd/Ctrl+K` 打开命令面板；
  - 焦点位于 `.ProseMirror` / 编辑器内时，`Cmd/Ctrl+K` 仍归属编辑器超链接弹窗（`KdocEditor.tsx:1063`），命令面板改由 **`Cmd/Ctrl+Shift+K`** 或顶部触发按钮打开。
- 命令面板仅消费真实接口（路由切换、空间/文档搜索防抖 + `AbortController`、模板建文、批注收件箱、传输任务抽屉、AI 问答抽屉、主题切换、切换项目），零新数据库表，零假数据，遵循全键盘无障碍规范。

### D5. 审计与零新增基础设施

- 所有新增写操作（模板增删改、批量编排逐篇动作、审阅指派变更、项目编校策略修改）全部遵循既有事务级 `core_change_audit` 机制与操作者身份上下文，不引入 Redis / Kafka / 额外服务进程。
- 本批次**暂不改动** [ADR-071](ADR-071-outbound-webhooks-and-notifications.md) 固定的 8 类通知枚举；`document.review_assigned` 事件在 Spec 中预留契约槽位，待 `v1.2-A` 运维与通知矩阵阶段统一评估扩展。

---

## Consequences

### Positive

- 高频文档团队可一次完成模板建文、批量治理/移动/提审/移入回收站、明确审阅责任人与可选批注强门禁，以及全键盘跨空间导航。
- 零额外基础设施、零 `.dfpkg` 格式破坏性升级、默认 `unresolved_annotation_policy='warn'` 保持升级后行为完全向后兼容。
- 批量编排采用单篇独立短事务，兼顾部分成功透明反馈与 `P8-E10` 高并发低锁持有目标。

### Trade-offs & Risks

- `POST /projects/{projectId}/documents/bulk` 在单次 50 篇 `submit_review` 场景下会产生最多 50 次短事务写入；需通过请求级限额（≤50）、`Idempotency-Key` 幂等与清晰的逐篇失败明细防止重试放大。
- `document_templates` 若被作者误写入 `snippetRef` / 跨文档 `documentLink`，在跨项目 `.dfpkg` 复用时可能退化或被拦截；因此模板编辑界面需明确提示，导入时复用 `nativepkg` 现有降级/告警提示。
- 新增 `core_change_audit` 触发器会变更 `z_core_change` 计数基线（当前 `42`），需在 `P2-T158` 同步更新 `scripts/db-smoke.mjs` 与 `scripts/db-constraints.mjs` 并如实记录。

---

## Alternatives Considered

1. **纯前端串行循环实现全部批量操作**：否决。网络抖动、关闭标签页或超时会造成难以核对的半完成态，且难以统一实施 `submit_review` 幂等键和 `50` 篇上限守卫。
2. **批量操作使用单一 PostgreSQL 大事务全成或全败**：否决。50 篇文档若仅 1 篇处于 `in_review` 或被站点引用就令其余 49 篇全部回滚，用户效率极差，且长时间持有多行锁违背 `ADR-074` 与 `P8-E10` 约束。
3. **支持批量 `approve` 或批量 `publish`**：否决。易诱发橡皮图章审批并削弱人工审阅对线上站点质量的控制。
4. **为审阅指派新增第 5 类角色**：否决。违背 [ADR-010](ADR-010-effective-permissions.md) / [ADR-039](ADR-039-team-inherited-authorization.md) 四类角色不变量；现有 `Reviewer` / `Administrator` 的 `approve` 动作足够表达审阅资格。
5. **在 `ProjectQuickSearch.tsx` 内改造为 `CommandDialog`**：否决。破坏现有桌面内联搜索体验与 `p2-t057-shell-hub-search.test.ts` 锁定断言，且容易误抢编辑器 `Mod-K` 超链接快捷键。
6. **为文档模板发明新的 `.dftpl` 文件格式**：否决。重复造轮子，直接复用 [ADR-078](ADR-078-native-lossless-package-format.md) 既有 `.dfpkg`（`kind: "document"`）即可获得完整性校验与跨实例无损搬迁。

---

## Addendum — Design Review Clarifications (2026-12-20)

在 `P2-T158` 开工前对 `ADR-079`、规格与实施计划完成代码级交叉评审后，冻结以下 8 项收敛口径（不改变原 D1～D5 方向与核心产品红线）：

1. **内置模板 ID 与项目级路由统一**：内置 4 套模板 ID 统一为符合 `core_id` 正则（`^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$`）的 `builtin_prd`、`builtin_sop`、`builtin_postmortem`、`builtin_release_notes`（自定义模板固定使用 `tpl_` 前缀）。全部模板端点统一收敛至 `/projects/{projectId}/document-templates/...`（`saveDocumentAsTemplate` 仍为 `/documents/{documentId}/save-as-template` 并由源文档解析 `projectId`），确保内置模板具备明确的 Project 级鉴权锚点；对内置模板执行 `PUT`/`DELETE` 固定返回 `409 BUILTIN_TEMPLATE_READ_ONLY`。
2. **模板资产/画板引用保护与 `.dfpkg` 互操作细则**：`document_templates` 复用现有 `core_track_asset_references('body', '', '', 'id')` 与 `core_track_drawing_references('body', '', '', 'id')` 触发器，防止原文档删除后模板所引资产/画板被误清理。模板导出利用 [ADR-078](ADR-078-native-lossless-package-format.md) D8 向前兼容规则在 `manifest.json` 附加可选 `templateMeta`（不升 `formatVersion`）；多语种 `.dfpkg` 导入为单语种模板时要求显式指定 `locale`；缺失 `snippetRef` 严守 ADR-078 D6，禁止 `Editor` 越权自动建批。
3. **审阅指派外键、不可变性与版本轮换**：`document_editorial_decisions.reviewer_user_id` 对齐同表 `actor_id`，使用 `REFERENCES public.users(id)`（**不带 `ON DELETE SET NULL`**），避免被 `document_editorial_decisions_immutable` 触发器拦截，展示层沿用 `'已移除成员'` 回退。`document_variants` 保留 `assigned_reviewer_user_id` 的 `ON DELETE SET NULL`，并增设 `BEFORE UPDATE` 触发器在其置空时同步归零 `assigned_at`、增加 `assigned_reviewer_user_id IS NULL OR (editorial_state = 'in_review' AND deleted_at IS NULL)` 一致性约束（软删文档/变体与移出组织成员时显式清理活跃指针），同时扩展 `rotate_document_editorial_context()` 将 `assigned_reviewer_user_id` 纳入版本轮换。
4. **文档级审阅人候选接口与权限动作统一**：新增最小披露接口 `GET /documents/{documentId}/editorial/reviewer-candidates`（参照 [ADR-062](ADR-062-document-inline-annotations-and-comments.md) `annotation-mention-candidates` 模式，对目标文档具备 `submit_review` 或 `approve` 权的调用者开放，实时计算 `活跃组织成员 ∩ 对目标文档具备 approve 权`）；`PUT /documents/{documentId}/editorial/reviewer` 统一按四角色矩阵既有动作 `submit_review` 鉴权。
5. **多语言 Schema 归属与 `Editorial` 写并发 ETag 隔离**：`assignedReviewerUserId`、`assignedReviewerDisplayName`、`assignedAt` 与 `unresolvedAnnotationCount` 仅挂载在 `VariantSummary`；`Document` 根级不放有歧义的单数审阅人字段（仅可选提供聚合 `totalUnresolvedAnnotationCount`），修正原稿不存在的 `DocumentListItem` 名称。`Editorial` 写并发 `If-Match` ETag 显式剔除 `unresolvedAnnotationCount`、`unresolvedAnnotationPolicy` 与实时显示名，严守 [ADR-062](ADR-062-document-inline-annotations-and-comments.md) D1“批注改动不破坏编辑/审校乐观锁”不变量。
6. **幂等存储与批量短事务细节**：`0018` 扩展 `revision_action_requests_operation_check`，允许 `'assign-reviewer'` 与 `'bulk-submit-review'`。批量 `submit_review` 使用定长 `sha256(requestKey + "\x00" + documentId)` 派生子键，并在每篇短事务内按「鉴权+归档 → 优先查幂等记录 → 状态机校验 → 同事务建 Revision 并提审」执行；`createDocumentFromTemplate` 复用 `document_create_requests` 且 fingerprint 加 `"template-create|" + templateId` 前缀；批量 `assign_owner` 改用 `core_project_role(project, user) IS NOT NULL` 完整覆盖 [ADR-039](ADR-039-team-inherited-authorization.md) 团队派生成员；批量接口绕过 `runProjectOperation` 单事务包装，逐篇开启独立短事务。
7. **列表联合过滤与聚合计数**：`assignedReviewerUserId=unassigned` 严格限定 `editorial_state = 'in_review' AND deleted_at IS NULL AND assigned_reviewer_user_id IS NULL`；`locale` 与 `assignedReviewerUserId` / `hasOpenAnnotations` 联合筛选须在同一活跃 `(document_id, locale)` 变体上匹配。扩展 `GET /projects/{projectId}/counts` 返回调用者维度的 `assignedToMeDocuments` 与 `ownedByMeDocuments`，避免前端跨页计数失真或额外全表查询。
8. **管理台命令面板与设置页对齐**：`CommandPalette` 使用 `isEditableKeyboardTarget` + `.closest(".ProseMirror")`（不依赖不存在的 `[data-kdoc-editor]`），弹窗容器带 `role="dialog"` 且 `Escape` 调用 `event.preventDefault()` 以兼容编辑器 Zen 模式 `ZEN_ESCAPE_OVERLAY_SELECTOR`；导航跳转强制走 `ProjectAppShell` 既有 `onSelectRoute` 与 Dirty Guard。项目设置页新增独立第三 Tab `"editorial"`（「编校与审阅」），遵循 [decisions.md Addendum 2026-12-09](../design/decisions.md) 按后端资源分 Tab、底部 `FormActions` 与脏态离开拦截规范。

---

### Addendum — UX Refinement: Tree Document Management, Custom Template Categories & Standalone Block Template Editor (2026-12-20)

根据用户实测反馈，在保持核心权限/编校与发布分离/零批量批准发布红线不变的前提下，补充以下收敛口径：

1. **知识空间「文档管理」树形化**：`SpaceDocumentsTab` 使用 `SpaceDocumentTreeTable`（基于 `buildSpaceTree`），按文件夹/父子文档缩进呈现，支持展开/收起、「全部收起/全部展开」、文件夹三态复选框批量勾选及筛选保留祖先上下文（未命中上级文档灰显不可勾选）；移除冗余「目录位置」列，默认 `pageSize = 100`。
2. **项目级可维护模板分类**：`0018_editorial_productivity.sql` 增设 `public.document_template_categories`（public 表 `134 → 135`，`z_core_change` `44 → 45`），`document_templates` 增加 `custom_category_id` 与复合外键/对齐 CHECK；删除自定义分类由 `BEFORE DELETE` 触发器（及应用层显式更新）将关联模板归回 `'custom'`；OpenAPI `0.106.0` 新增 5 个分类操作（`313 → 318`），`DocumentTemplateCategory` 放宽为 `string` ID，模板返回可选 `categoryName`。`documentTemplateCategoryETag` 清零动态 `templateCount`，`documentTemplateETag` 剥离 `CategoryName` 与 `Warnings`，保障并发 `If-Match` 稳定。
3. **弹窗 Header `?` 提示与独立 Block 模板编辑页**：全量模板与批量弹窗移除 `ModalDialog` 的 `description`，统一为单行标题 + `titleAction={<HelpTip side="bottom" ... />}`；新建模板弹窗仅填基础属性并跳转独立页 `#/projects/{projectId}/templates/{templateId}`（`TemplateEditorView.tsx`），默认 Block 编辑模式（支持切换 Classic），中央画布内联改名与全能力 `KdocEditor`，右侧 `EditorProperties`（宽屏默认展开、窄屏抽屉）维护分类/说明/语言/受众/标题模式预览及只读元数据与快捷动作。

---

## Follow-ups

- 功能设计规格：[editorial-productivity-spec.md](../design/editorial-productivity-spec.md)
- 实施计划：[editorial-productivity-plan.md](../plans/editorial-productivity-plan.md)
- 任务批次：[P2-E34](../issues/phase-2/README.md#p2-e34)（`P2-T158`～`P2-T163`，`P2-T158` 为 `Ready` 待授权开工）

# 内容两级删除（回收站 → 彻底删除）、单语种移除与站点强制解绑 — 实施计划

- 日期：2026-11-26
- 状态：**Done（批次 `P2-E20` 全部 5 项 `P2-T086`～`P2-T090` 已完成并自审通过，真实栈联合验收 38/38 × 2 轮全绿，已合并回 `codex/phase-9-ai`，本地未 push）**
- 关联文档：[ADR-060](../adr/ADR-060-content-deletion-trash-and-force-unbind.md) · [功能规格](../design/content-deletion-and-trash-spec.md) · [Phase 2 目录](../issues/phase-2/README.md)
- 拟定批次：`P2-E20`（`P2-T086`～`P2-T090`，共 5 项，属 Phase 2 退出后功能增补，不重开已关闭的 Phase 0～8 历史 Gate，不改写 V1 发布就绪独立评估口径）

---

## 0. 分支策略与排期优先级（用户明确要求）

1. **分支策略**：
   - 基于当前活跃开发分支 **`codex/phase-9-ai`** 新建特性分支 **`codex/content-deletion-trash`**；
   - 本批次全部 5 项任务（`P2-T086`～`P2-T090`）均在 **`codex/content-deletion-trash`** 上本地按序推进并提交；
   - **批次收口合并**：待 `P2-T090` 真实栈联合验收通过并经复核收口后，将 **`codex/content-deletion-trash` 合并回 `codex/phase-9-ai`**（仅本地合并，push 与否另行听候用户授权）。
2. **与 Phase 9 AI 后续任务（`P9-E04`）的排期协调**：
   - Phase 9 阶段 B 的 RAG 知识问答任务（`P9-T007`～`P9-T010`）**推后至本批次 `P2-E20` 合并回 `codex/phase-9-ai` 之后启动**；
   - 契约与迁移号顺延：
     - 本批次 `P2-E20` 占用 **前向迁移 `0063_content_deletion_and_trash.sql`** 与 **OpenAPI `0.84.0`**；
     - `P9-T007` 预占的 Chunk 向量迁移号顺延至 **`0064_ai_embedding_chunks.sql`**（且构建 Chunk 索引时需过滤 `deleted_at IS NULL`）；
     - `P9-T008` 预占的混合检索/RAG OpenAPI 版本顺延至 **`0.85.0`**。

---

## 1. 交付拓扑与依赖顺序

```text
P2-T086（契约收口：OpenAPI 0.84.0 + 迁移 0063 + 事件与搜索契约 + Go/TS Codegen）
  ├──▶ P2-T087（Core 文档 & 单语种两级删除、子节点 promote/cascade、站点强制解绑、空间回收站）
  └──▶ P2-T088（Core FAQ & 单语种 + API 文档两级删除/强制解绑、项目级回收站、Worker 搜索 & AI 联动）
         └──▶ P2-T089（Admin-Web 删除预检/强制解绑弹窗、单语种删除恢复、空间/FAQ/API 回收站界面）
                （依赖 P2-T087 + P2-T088）
                └──▶ P2-T090（真实栈全链路联合验收 + 0062→0063 无损升级演练 + 合并回 codex/phase-9-ai）
                       （依赖 P2-T087 + P2-T088 + P2-T089）
```

---

## 2. 数据库前向迁移草案（`0063_content_deletion_and_trash.sql`）

> 历史迁移 `0001`～`0062` 保持逐字节不变。正式 SQL 在 `P2-T086` 落地，并须通过 `pnpm db:smoke`（空库 `0001..0063` + `0062→0063` 存量升级演练）与 `pnpm db:constraints`。

### 2.1 软删除列与回收站索引
1. `documents`：新增 `deleted_at timestamptz`、`deleted_by core_id REFERENCES users(id)`、`deleted_from_parent_node_id core_id`，约束 `CHECK ((deleted_at IS NULL) = (deleted_by IS NULL))`；新增部分索引 `documents_space_deleted_idx ON documents(space_id, deleted_at DESC, id) WHERE deleted_at IS NOT NULL`。
2. `document_variants`：新增 `deleted_at timestamptz`、`deleted_by core_id REFERENCES users(id)`，约束 `CHECK ((deleted_at IS NULL) = (deleted_by IS NULL))`；新增部分索引 `document_variants_deleted_idx ON document_variants(document_id, deleted_at DESC, locale) WHERE deleted_at IS NOT NULL`。
3. `faqs`：新增 `deleted_at timestamptz`、`deleted_by core_id REFERENCES users(id)`，约束 `CHECK ((deleted_at IS NULL) = (deleted_by IS NULL))`；新增部分索引 `faqs_project_deleted_idx ON faqs(project_id, deleted_at DESC, id) WHERE deleted_at IS NOT NULL`。
4. `faq_variants`：新增 `deleted_at timestamptz`、`deleted_by core_id REFERENCES users(id)`，约束 `CHECK ((deleted_at IS NULL) = (deleted_by IS NULL))`。
5. `api_definitions`：新增 `deleted_at timestamptz`、`deleted_by core_id REFERENCES users(id)`，约束 `CHECK ((deleted_at IS NULL) = (deleted_by IS NULL))`；新增部分索引 `api_definitions_project_deleted_idx ON api_definitions(project_id, deleted_at DESC, id) WHERE deleted_at IS NOT NULL`。

### 2.2 Slug 部分唯一约束改造（进回收站即释放）
- `ALTER TABLE documents DROP CONSTRAINT documents_space_slug_key;`
  `CREATE UNIQUE INDEX documents_space_slug_active_key ON documents(space_id, slug) WHERE deleted_at IS NULL AND slug IS NOT NULL;`
- `ALTER TABLE api_definitions DROP CONSTRAINT api_definitions_project_id_slug_key;`
  `CREATE UNIQUE INDEX api_definitions_project_slug_active_key ON api_definitions(project_id, slug) WHERE deleted_at IS NULL;`

### 2.3 受控不可变豁免与归档实体删除放行
1. 修订 5 个不可变触发器函数：
   - `core_document_revision_immutable()`：仅 `TG_OP = 'DELETE'` 且 `current_setting('docfabric.purge_confirmed', true) = 'true'` 且对应 `documents.deleted_at IS NOT NULL OR document_variants.deleted_at IS NOT NULL` 时 `RETURN OLD;`；否则继续 `RAISE EXCEPTION`。
   - `immutable_editorial_decision()`：同上门控（校验所属 `documents` 或 `document_variants` 已入回收站）。
   - `core_faq_revision_immutable()` 与 `immutable_faq_editorial_decision()`：同上门控（校验所属 `faqs` 或 `faq_variants` 已入回收站）。
   - `core_api_definition_revision_immutable()`：同上门控（校验所属 `api_definitions.deleted_at IS NOT NULL`）。
2. 放行已归档实体移入回收站：
   - `faq_archive_guard()`：允许仅变更 `deleted_at`/`deleted_by`（及所属 Project 未归档时）的软删操作与受控彻底删除；
   - `core_api_definition_guard()`：当 `OLD.lifecycle = 'archived'` 且仅变更 `deleted_at`/`deleted_by`/`metadata_version`/`updated_at`（且 Project 未归档）时放行。
3. 校验 `space_nodes` 与活跃文档一致：
   - 更新 `core_space_node_hierarchy()`：插入/更新 `kind = 'document'` 节点时要求对应 `documents.deleted_at IS NULL`。

### 2.4 `publication_api_payloads` 外键调整与素材引用清理
1. 移除 `publication_api_payloads` 对 `api_definition_revisions(api_definition_id, revision_no)` 的外键约束，新增 `BEFORE INSERT` 触发器校验写入时 `(api_definition_id, definition_revision)` 存在且所属 API 未删除；历史已写入快照继续受 `publication_api_payloads_immutable` 保护且不阻断源 API 彻底删除。
2. 将 `document_revisions` 与 `faq_revisions` 上的 `asset_references` 触发器升级为 `AFTER INSERT OR DELETE`，确保彻底删除修订行时自动清理 `asset_content_references` 中对应的修订引用（同时不动 `source_kind IN ('publications', 'publication_faq_payloads')` 的已发布引用）。
3. 更新 `core_site_source_scope()` 与 `core_site_navigation_shape()`：保存活跃站点来源与导航时，新增过滤 `documents.deleted_at IS NULL` 与 `api_definitions.deleted_at IS NULL`（禁止向站点草稿新绑定已在回收站的实体）。

---

## 3. OpenAPI 契约演进规划（`0.83.0` → `0.84.0`）

> 全部为加法式兼容演进（既有端点路径与响应结构向后兼容）。

### 3.1 Document 与空间回收站操作（9 项）
- `GET /documents/{documentId}/delete-preflight`（可选 query `childrenStrategy=promote|cascade`）→ 返回 `{ documentId, directChildCount, descendantCount, hasHiddenOrUnauthorizedDescendants, referencingDocumentCount, activeSiteBindings[], canForceUnbindSites }`
- `DELETE /documents/{documentId}`（强 `If-Match`；可选 JSON body `{ childrenStrategy?: "promote" | "cascade", force?: boolean }`）→ 一级移入回收站，返回 `200`（含解绑站点摘要与移入条目数）
- `POST /documents/{documentId}/restore`（强 `If-Match`；可选 `{ parentNodeId?: string | null }`）→ 还原到空间树，返回 `200` `Document`（附 `restoredParentNodeId`、`slugReallocated`）
- `DELETE /documents/{documentId}/purge`（强 `If-Match`；body `{ confirm: true }`）→ 二级彻底删除（仅限已入回收站），返回 `204`
- `DELETE /documents/{documentId}/variants/{locale}`（强 `If-Match`）→ 一级删除指定语种（最后活跃语种返回 `409 LAST_ACTIVE_VARIANT`），返回 `200` `Document`
- `POST /documents/{documentId}/variants/{locale}/restore`（强 `If-Match`）→ 恢复已删语种（回落 `draft`），返回 `200` `Document`
- `DELETE /documents/{documentId}/variants/{locale}/purge`（强 `If-Match`；body `{ confirm: true }`）→ 二级彻底删除已删语种，返回 `204`
- `GET /spaces/{spaceId}/trash` → 返回本空间回收站内的已删除文档列表与活跃文档下的已删除语种列表
- `POST /spaces/{spaceId}/trash/empty`（body `{ confirm: true }`）→ 清空空间回收站内调用者有权删除的全部条目，返回 `{ purgedDocuments, purgedVariants, skippedCount }`

### 3.2 FAQ 与项目 FAQ 回收站操作（8 项 + 补齐新增 FAQ 语种）
- `POST /faqs/{faqId}/variants`（`Idempotency-Key`，如原契约未开放则同步补齐，并支持对已软删语种 Re-open）
- `DELETE /faqs/{faqId}`（强 `If-Match`）→ 一级移入 FAQ 回收站
- `POST /faqs/{faqId}/restore`（强 `If-Match`）→ 还原 FAQ
- `DELETE /faqs/{faqId}/purge`（强 `If-Match`；body `{ confirm: true }`）→ 二级彻底删除 FAQ
- `DELETE /faqs/{faqId}/variants/{locale}`（强 `If-Match`）→ 一级删除 FAQ 指定语种（最后活跃语种 `409 LAST_ACTIVE_VARIANT`）
- `POST /faqs/{faqId}/variants/{locale}/restore`（强 `If-Match`）→ 恢复已删 FAQ 语种（回落 `draft`）
- `DELETE /faqs/{faqId}/variants/{locale}/purge`（强 `If-Match`；body `{ confirm: true }`）→ 二级彻底删除 FAQ 语种
- `GET /projects/{projectId}/faqs/trash` → 项目 FAQ 回收站列表（已删 FAQ + 已删 FAQ 语种）
- `POST /projects/{projectId}/faqs/trash/empty`（body `{ confirm: true }`）→ 清空项目 FAQ 回收站

### 3.3 API 文档与项目 API 回收站操作（6 项）
- `GET /api-definitions/{apiDefinitionId}/delete-preflight` → 返回 `{ apiDefinitionId, revisionCount, referencingDocumentCount, activeSiteBindings[], canForceUnbindSites }`
- `DELETE /api-definitions/{apiDefinitionId}`（强 `If-Match`；可选 body `{ force?: boolean }`）→ 一级移入 API 回收站（释放 slug；命中活跃站点来源时默认 `409 NODE_IN_USE`，`force:true` 同事务解绑）
- `POST /api-definitions/{apiDefinitionId}/restore`（强 `If-Match`）→ 还原 API 文档（slug 冲突自动重分配并返回提示）
- `DELETE /api-definitions/{apiDefinitionId}/purge`（强 `If-Match`；body `{ confirm: true }`）→ 二级彻底删除 API 文档（不破坏历史 `publication_api_payloads`）
- `GET /projects/{projectId}/api-definitions/trash` → 项目 API 回收站列表
- `POST /projects/{projectId}/api-definitions/trash/empty`（body `{ confirm: true }`）→ 清空项目 API 回收站

### 3.4 新增/复用错误码与事件动作
- 复用：`NODE_IN_USE`（409）、`ARCHIVED`（409）、`FORBIDDEN`（403）、`NOT_FOUND`（404）、`RESOURCE_CONFLICT`（412）、`PRECONDITION_REQUIRED`（428）；
- 新增：`LAST_ACTIVE_VARIANT`（409，尝试删除文档/FAQ 最后一个活跃语种）、`NOT_IN_TRASH`（409，尝试彻底删除或还原尚未进入回收站的实体/语种）、`ALREADY_IN_TRASH`（409，重复操作或编辑已入回收站实体）。
- 文档详情读模型增补 `deletedVariants[]`（可选只读摘要数组）供编辑器属性抽屉就地展示“已删除语言”。

---

## 4. Issue 拆解汇总（`P2-E20`）

| Issue ID | 标题 | 核心交付物 | 依赖 | 主要验证门禁 |
| --- | --- | --- | --- | --- |
| **`P2-T086`** | 内容两级删除与回收站契约收口（OpenAPI `0.84.0` / 迁移 `0063`） | OpenAPI `0.84.0`、protocol fixtures、Go/TS codegen、迁移 `0063_content_deletion_and_trash.sql`、`db:smoke`（空库 + `0062→0063`）与 `db:constraints` | `P2-T085`, `P9-T006` | `validate-contracts`、`codegen:check`、`db:smoke`、`db:constraints` |
| **`P2-T087`** | Core 文档与单语种两级删除、子文档策略、强制解绑站点与空间回收站服务 | Document preflight/delete/restore/purge、单语种 delete/restore/purge & Re-open、`space_nodes` 脱离/重排/归位、站点草稿原子强制解绑、空间回收站列表/清空、全量读路径 `deleted_at IS NULL` 过滤 | `P2-T086` | `go test ./internal/core/...`、`core:integration` |
| **`P2-T088`** | Core FAQ（含单语种）与 API 文档两级删除服务及 Worker 搜索/AI 联动 | FAQ（含单语种）与 API 文档两级删除/强制解绑/回收站清空、Meilisearch 实时摘除与单语种重投影、AI 翻译任务自动取消与防竞态落库 | `P2-T086` | `go test ./internal/core/... ./internal/search/... ./internal/worker/...`、`core:integration` |
| **`P2-T089`** | Admin-Web 删除预检/强制解绑弹窗、单语种删除与空间/FAQ/API 回收站界面 | 左树/编辑器/全部文档/FAQ/API 删除入口与预检弹窗（含子节点选项与强制解绑）、单语种删除与属性抽屉恢复、空间/FAQ/API 回收站页与清空强确认、旧深链回收站引导页 | `P2-T087`, `P2-T088` | `apps/admin-web` lint / test / build |
| **`P2-T090`** | 内容两级删除与回收站真实栈全链路联合验收、`0062→0063` 升级演练与合并收口 | 隔离 PG/RustFS/Meilisearch + Core/Worker/Renderer/Admin + Chromium 全矩阵 E2E（含历史发布与回滚零影响、孤儿素材释放、1440/390 & axe 0）、文档收口，并将 `codex/content-deletion-trash` 合并回 `codex/phase-9-ai` | `P2-T087`, `P2-T088`, `P2-T089` | 真实栈 E2E 连续两轮 PASS + 根全项检查全 0 |

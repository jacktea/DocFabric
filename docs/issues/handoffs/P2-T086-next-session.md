# P2-T086 下一会话交接文档 — 内容两级删除与回收站契约收口（OpenAPI 0.84.0 / 迁移 0063）

- 生成时间：2026-11-26
- 所属批次：**`P2-E20`**（内容两级删除、单语种移除、回收站与站点强制解绑；共 5 项：`P2-T086`～`P2-T090`）
- 当前分支：**`codex/content-deletion-trash`**（基于 `codex/phase-9-ai@02efab37` 新建；全批次完成验收后在 `P2-T090` 合并回 `codex/phase-9-ai`）
- 排期说明：Phase 9 阶段 B RAG 任务（`P9-E04`：`P9-T007`～`P9-T010`）已顺延至 `P2-E20` 收口并合回 `codex/phase-9-ai` 之后启动；本批次使用 **迁移 `0063` + OpenAPI `0.84.0`**，`P9-E04` 对应顺延至迁移 `0064` + OpenAPI `0.85.0`。
- 当前任务 **P2-T086** 处于 **`Ready`**（待用户授权转入 `In Progress` 后启动）。

---

## 1. 当前基线与锚点

- 架构决策：[ADR-060](../../adr/ADR-060-content-deletion-trash-and-force-unbind.md)（Accepted）
- 功能规格：[content-deletion-and-trash-spec.md](../../design/content-deletion-and-trash-spec.md)（Approved）
- 实施计划：[content-deletion-and-trash-plan.md](../../plans/content-deletion-and-trash-plan.md)
- 目标 Issue：[P2-T086](../phase-2/P2-T086.md)
- 现有契约与迁移基线：
  - `api/openapi.yaml`：`0.83.0` / `201` 操作
  - `backend/migrations/0062_ai_foundation.sql`（62 迁移 / 130 表）
- 重点参考既有代码/迁移：
  - 受控不可变豁免与素材引用追踪：`backend/migrations/0038_asset_cleanup.sql`
  - 部分唯一索引释放地址：`backend/migrations/0054_site_entrypoint_release.sql`
  - 空间统一树与站点触发器：`backend/migrations/0059_space_unified_tree.sql`
  - FAQ 与 API 不可变/归档触发器：`backend/migrations/0029_faq_editorial.sql`、`backend/migrations/0032_api_definitions.sql`、`backend/migrations/0034_api_publication_payloads.sql`

## 2. P2-T086 核心交付范围

1. **OpenAPI `0.83.0` → `0.84.0`（加法式兼容）**：
   - Document（9 项）：`delete-preflight`、`DELETE /documents/{id}`、`restore`、`purge`、单语种 `DELETE/restore/purge`、`GET /spaces/{spaceId}/trash`、`POST /spaces/{spaceId}/trash/empty`；
   - FAQ（9 项）：`POST /faqs/{id}/variants`（补齐并支持 Re-open）、`DELETE/restore/purge`、单语种 `DELETE/restore/purge`、`GET /projects/{projectId}/faqs/trash`、`POST /projects/{projectId}/faqs/trash/empty`；
   - API 文档（6 项）：`delete-preflight`、`DELETE/restore/purge`、`GET /projects/{projectId}/api-definitions/trash`、`POST /projects/{projectId}/api-definitions/trash/empty`；
   - 新增错误码 `LAST_ACTIVE_VARIANT`、`NOT_IN_TRASH`、`ALREADY_IN_TRASH`，`Document`/`Faq` 读模型增补可选 `deletedVariants[]`；
   - 同步 `api/PROTOCOL.md`、`api/fixtures/{cases,protocol}.json`、`pnpm codegen` 生成物（`backend/internal/coreapi/`、`packages/core-client/`）及搜索事件契约分类。
2. **前向迁移 `backend/migrations/0063_content_deletion_and_trash.sql`**：
   - `documents`（含 `deleted_from_parent_node_id`）、`document_variants`、`faqs`、`faq_variants`、`api_definitions` 增补 `deleted_at`、`deleted_by`、配对 `CHECK` 与回收站部分索引；
   - `documents(space_id, slug)` 与 `api_definitions(project_id, slug)` 改为 `WHERE deleted_at IS NULL` 部分唯一索引；
   - 5 个不可变触发器（`document_revisions`/`document_editorial_decisions`/`faq_revisions`/`faq_editorial_decisions`/`api_definition_revisions`）增加 `TG_OP='DELETE' AND current_setting('docfabric.purge_confirmed', true)='true' AND 所属实体或语种已入回收站` 受控放行，常规 `UPDATE`/`DELETE` 继续严格拦截；
   - 放行已归档 FAQ/API 移入回收站及彻底删除；`space_nodes` / `site_sources` / `site_navigation` 触发器拒绝新增已删实体引用；
   - 移除 `publication_api_payloads` 指向 `api_definition_revisions` 的外键并补 `BEFORE INSERT` 校验触发器（保障彻底删除 API 不破坏历史快照）；
   - 扩展 `document_revisions` / `faq_revisions` 的 `asset_references` 触发器为 `AFTER INSERT OR DELETE`，同步释放已彻底删除修订的孤儿素材引用；
   - 同步 `backend/migrations/manifest.json`、`README.md`、`scripts/db-smoke.mjs`（空库 `0001..0063` + `0062→0063` 升级）与 `scripts/db-constraints.mjs`。

## 3. 非目标边界

- 不实现 Core 业务路由（归 `P2-T087` / `P2-T088`）、不改 `apps/admin-web`（归 `P2-T089`）、不改 `apps/site-renderer`、不触碰历史迁移 `0001..0062`。
- 不 push 远端；仅在 `codex/content-deletion-trash` 本地提交。

## 4. 下一会话启动提示词（可直接复制）

```text
请执行 P2-T086（内容两级删除与回收站契约收口：OpenAPI 0.84.0 / 迁移 0063 / 事件与生成物）。粘贴本提示词即授权将 P2-T086 从 Ready 转入 In Progress，在分支 codex/content-deletion-trash 上本地推进并本地提交（不 push）。

按 AGENTS.md 分层阅读协议加载：docs/issues/registry.json（P2-T086 条目）→ docs/issues/phase-2/P2-T086.md → docs/issues/handoffs/P2-T086-next-session.md → docs/adr/ADR-060-content-deletion-trash-and-force-unbind.md → docs/plans/content-deletion-and-trash-plan.md §2 & §3。确认当前位于分支 codex/content-deletion-trash，并在 registry.json 与 P2-T086.md Execution Record 登记认领（Owner、In Progress、基线 commit）。

环境前置要求：所有 Go / db:smoke / db:constraints / validate-contracts / codegen / 根级 lint-test-build 命令均须显式前置 PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH" GOTOOLCHAIN=local。

核心实施范围：
1. 将 api/openapi.yaml 从 0.83.0 增量升级至 0.84.0，补齐 Document（含单语种/预检/空间回收站）、FAQ（含新增语种/单语种/项目回收站）与 API 文档（含预检/项目回收站）两级删除契约与新错误码（LAST_ACTIVE_VARIANT / NOT_IN_TRASH / ALREADY_IN_TRASH），同步 api/PROTOCOL.md、api/fixtures/ 与 pnpm codegen（Go + TS），并检查搜索投影事件分类 allowlist。
2. 新增前向迁移 backend/migrations/0063_content_deletion_and_trash.sql（软删列与索引、Document/API 部分唯一 slug、5 个受控不可变豁免触发器、已归档实体移入回收站放行、space_nodes/site_sources/site_navigation 过滤已删实体、解除 publication_api_payloads 历史外键改 BEFORE INSERT 校验、document_revisions/faq_revisions 资产引用 AFTER DELETE 清理），更新 manifest.json 与 README.md。
3. 更新 scripts/db-smoke.mjs（覆盖空库 0001..0063 与 0062→0063 存量升级）与 scripts/db-constraints.mjs（覆盖受控彻底删除正反例、部分唯一 slug 复用、历史 API 快照零破坏与孤儿素材引用释放）。
4. 运行全量门禁：pnpm validate-contracts && pnpm codegen:check && pnpm db:smoke && pnpm db:constraints && pnpm lint && pnpm test && pnpm build（全部退出码 0）。完成后写 docs/issues/evidence/P2-T086.md、自审置 Done、为下一候选任务 P2-T087 生成交接文件并在本地提交。
```

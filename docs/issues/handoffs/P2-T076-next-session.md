# P2-T076 下一会话交接提示词

> 用法：在新会话中整段粘贴分隔线以下的提示词即可开启任务。前序 `P2-T074` 与 `P2-T075` 已在本地分支 `codex/space-unified-tree` 提交（未 push）；执行前请先核对 `git status` 与当前提交基线。

---

执行 **P2-T076（Core 文档复制与新增语言变体，批次 P2-E18 / Phase 2 退出后增补）**。

按 `AGENTS.md` 与 `docs/README.md` 分层阅读协议加载：
1. `docs/issues/registry.json` 中的 `P2-T076` 条目；
2. `docs/issues/phase-2/P2-T076.md`、`docs/issues/phase-2/README.md#p2-e18` 与前序证据 `docs/issues/evidence/P2-T075.md`；
3. `docs/adr/ADR-056-space-unified-tree-and-authoring.md`、`docs/design/space-unified-tree-spec.md`、`docs/plans/space-unified-tree-plan.md`；
4. 代码与契约上下文：`api/openapi.yaml`、`backend/migrations/0059_space_unified_tree.sql`、`backend/internal/core/{core.go,projects.go,projects_http.go,documents.go,space_tree.go,working_copies.go,revisions.go}`、`backend/internal/coreapi/api.gen.go`。

先在 `docs/issues/registry.json` 与 `docs/issues/phase-2/P2-T076.md` 的 Execution Record 登记认领（Owner、状态 `In Progress`、基线取当前 `codex/space-unified-tree` HEAD）。继续在当前分支 `codex/space-unified-tree` 本地提交，**不要 push，不要自动开启 P2-T077**。

## 前序（P2-T074 / P2-T075）已落地前提与边界

- **契约与数据库已就绪**：
  - OpenAPI `0.79.0` 已包含 `POST /documents/{documentId}/duplicate`（`duplicateDocument`、`DuplicateDocument`）与 `POST /documents/{documentId}/variants`（`createDocumentVariant`、`CreateDocumentVariant`），以及 `VARIANT_ALREADY_EXISTS`（409，title 已在 `projects_http.go` 对齐 OpenAPI `const` `"Locale variant already exists"`）；
  - `0059_space_unified_tree.sql` 已就绪 24h 幂等表 `document_duplicate_requests` 与 `document_variant_create_requests`，且变更事件 `api/events/change.schema.json` 与搜索投影 `backend/internal/search/classification.go` 已覆盖 `document-duplicate` / `document-variant-create`；
  - `P2-T075` 已落地 `space_tree.go`（`validateTargetParent`、`insertAndRenumberSiblings`、`listSiblingNodes`、`spaceNodeDepth` 等可复用树位置助手）与 `documents.go`（`loadDocument`、`documentRepresentation`、`allocateContentSlug` 等），且彻底移除了旧 `collections.go`。
- **当前 Go 编译边界（待 P2-T076 替换）**：
  - `backend/internal/core/core.go` 中的 `DuplicateDocument` 与 `CreateDocumentVariant` 当前仍返回 `nil, ErrNotImplemented`（501）；请在 `P2-T076` 接入 `projectOperation`、在 `projects_http.go` 登记 `/documents/{documentId}/duplicate` 与 `/documents/{documentId}/variants` 路由并添加 `VisitDuplicateDocumentResponse` / `VisitCreateDocumentVariantResponse`、在 `projects.go` 分发。
  - `apps/admin-web`（归 `P2-T078`）与 `site_sources`/`site_navigation` `subtree` 构建解析（归 `P2-T077`）均不在本项改动范围；历史或关联集成测试若仍引用退役 `membership` 仅在运行本项相关集成测试必须时最小修复。

## 核心业务约束（ADR-056 / P2-T076，勿违背）

1. **复制文档（`POST /documents/{documentId}/duplicate`）**：
   - 权限与归档：源 Document 有效 `read`（不可见返回 masked `404`），目标 Space（省略或 `null` 时默认源文档同 Space；指定 `targetSpaceId` 须同 Project 且不可见目标 Space 返回 `422 /targetSpaceId` 或按 OpenAPI 校验）有效 `edit`（Viewer `403`）；目标 Project/Space 归档返回 `409 ARCHIVED`。
   - 24h 原子幂等重放：必填 `Idempotency-Key` + `document_duplicate_requests`（请求指纹覆盖全字段，重放前复查源读权、目标写权、新文档可见性与归档态；参数不同返 `409 IDEMPOTENCY_KEY_REUSED`）。
   - 位置与命名：新发 `d_` 短 ID（`newEntityID("d")`）、目标 Space 唯一 `slug`（冲突自动 `-2`/`-3`）；未传 `parentNodeId` 且同空间复制时默认置于源文档可见同级且紧邻其后（`position = sourcePos + 1` 并重排），跨空间默认置于目标 Space 根末尾（`1..siblingCount+1` 可显式指定并复用 `validateTargetParent` + `insertAndRenumberSiblings`）；不复制受限不可见父文档关系。
   - **KDoc 确定性块 ID 重映射**：按 `localeMode`（`"all"` 默认，或 `"single"` + 必填 `sourceLocale`）克隆所选语言当前 `WorkingCopy` 为新文档初始 `draft`；遍历 KDoc 正文为每个块生成全新 `b_` 短 ID，同步重写文内 `#oldBlockId` 锚点链接与 `documentLink` 的 `occurrenceId`（可通过 `documentValidator` 校验与块 ID 碰撞单测）；允许 `title` 覆盖（或默认原标题追加 `（副本）`），`copyGovernanceOwner` 默认 `false`。
   - **严格零继承**：绝不复制源文档 `document_revisions`、`editorial_decisions`、`approved_revision`、`review_revision`、`document_grants`、`review_date` / `expiration_date`。
   - 事务内自动触发 `core.change.v1`（`document` / `space_node` / `document_variant` / `document_working_copy`，operation=`document-duplicate`）与配对审计。
2. **新增语言变体（`POST /documents/{documentId}/variants`）**：
   - 权限与归档：目标 Document 有效 `edit`（不可见 masked `404`，只读 `403`），Project/Space 归档返回 `409 ARCHIVED`。
   - 24h 原子幂等重放：必填 `Idempotency-Key` + `document_variant_create_requests`。
   - 查重：`locale` 已存在返回 `409 VARIANT_ALREADY_EXISTS`。
   - 初始化模式：① 传 `copyFromLocale`（及可选 `copyBasis: "working_copy" | "approved_revision"`，默认 `working_copy`；选 `approved_revision` 但源语言无已批准修订时返回 `422` 或对应合同错误，需严格核对 OpenAPI/PROTOCOL）克隆 `title`/`audience`/`applicableProductVersionIds`/`body`（显式 `title` 可覆盖）；② 不传 `copyFromLocale` 时按显式必填 `title`/`audience`/`body`（含正式 KDoc、内联文档引用、Snippet 引用与产品版本校验）创建空白草稿。
   - 副作用：同事务插入 `document_variants(editorial_state='draft')` 与 `document_working_copies`，轮换 `documents.metadata_version`，发出 `core.change.v1`（operation=`document-variant-create`）与配对审计；返回 `201 Document` + 强 `ETag`。

## 工具链提醒与收尾要求

- 系统默认 Go 为 `1.26.10`，`.go-version` 要求 `1.25.5`；执行所有 `go` / `validate-contracts` / `codegen` 命令时前置 `PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH"`。
- 执行 Go 单测与真实 PostgreSQL/HTTP 集成测试（包含 `LIVE_CONTRACT` OpenAPI 校验与 `core.change.v1` 事件校验）、`pnpm validate-contracts && pnpm codegen:check`、写入 `docs/issues/evidence/P2-T076.md`、按 `Review → 自审 → Done / self_review_passed` 更新 `P2-T076.md`/`registry.json`（推进 `P2-T077` 与检查 `P2-T078` 依赖状态）/`phase-2/README.md`/`docs/issues/handoffs/P2-T077-next-session.md`，本地提交，不 push。

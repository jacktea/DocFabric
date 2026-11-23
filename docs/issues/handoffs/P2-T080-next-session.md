# P2-T080 下一会话交接提示词

> 用法：在确认当前工作区既有改动已妥善提交/收纳后，在新会话中粘贴以下提示词即可启动 `P2-E19` 首项任务 `P2-T080`。建议基于干净基线新建 `codex/retire-product-versions` 分支推进，不 push。

---

执行 **P2-T080**（产品版本退役契约收口与迁移 `0060`，`P2-E19` / Phase 2 退出后扩展）。按 `AGENTS.md` 分层阅读协议加载：`docs/issues/registry.json` 的 `P2-T080` 条目 → `docs/issues/phase-2/P2-T080.md` → `docs/adr/ADR-057-retire-product-versions-and-publication-v3.md` → `docs/plans/retire-product-versions-plan.md`。先在 `registry.json` 与 `P2-T080.md` Execution Record 登记认领（Owner、开始状态、基线），不 push。

## 已冻结边界（勿重开拍板）

1. **Publication V3 & FAQ Payload V3（历史 V1/V2 只读兼容）**：
   - 保持 `packages/publication-schema/schema.json`（V1）、`schema-v2.json`（V2）、`faq-payload.schema.json`（V1）、`api-payload.schema.json`（V1）与 `packages/kdoc-schema/schema.json` **逐字节不变**；
   - 新增 `packages/publication-schema/schema-v3.json`（`schema: "publication", version: 3`，继承 V2 全部能力，彻底删除顶层 `productVersion` 与 `$defs.productVersion`，`additionalProperties: false`）；
   - 新增 `packages/publication-schema/faq-payload-v3.schema.json`（`schema: "faq-payload", version: 3`，继承 V1，彻底删除 `applicableProductVersionIds`，`additionalProperties: false`；**必须使用 `version: 3` 而非 `2`**，以对齐 Publication V3 并规避历史 ADR-049 退役跨站 `faq-payload v2` 封套号）。
2. **OpenAPI `0.80.0`（190 → 186 操作）**：
   - 删除 `/projects/{projectId}/versions`、`/versions/{versionId}` 4 个操作及全部版本 Schema / `VERSION_KEY_EXISTS`；
   - 删除全量 DTO 中的 `defaultProductVersionId`、`applicableProductVersionIds`、`applicableProductVersionKeys`、`productVersionId`、`excludedVersionMismatch`、`version_excluded`。
3. **Core Events V1 & Search Projection Schema**：
   - `api/events/change.schema.json` 移除 `version-create`、`version-update`、`project_version`；
   - `packages/search-projection-schema/` 三套 admin schema 移除 `applicableProductVersionIds`，`manifest.json` 移除 `project_versions` / `project_version`。
4. **向前迁移 `0060_retire_product_versions.sql`**（60 迁移 / 125 表 / 42 `z_core_change`）：
   - 清洗 `sites.draft = draft - 'productVersionId'`（迁移期间无 actor/operation/mutation 上下文，`core_capture_change()` 自动跳过，不产生伪造事件）；
   - `DROP COLUMN`：`projects.default_product_version_id`、`document_working_copies/document_revisions/faq_working_copies/faq_revisions/api_definitions` 的 `applicable_product_version_ids`（DDL 不触发行级不可变触发器）；
   - `search_query_metrics`：**先 `DROP CONSTRAINT search_query_metrics_reader_filters`** → `DROP COLUMN product_version_filter` → 重建不含 `product_version_filter` 的新 `CHECK` 约束；
   - `DROP TABLE project_version_create_requests, project_version_list_snapshots, project_versions;` + `DROP TYPE core_version_status;`；
   - 保留历史 `publications.manifest`、`outbox_events` 与 `core_change_audit` 不可变行不删不改。

## 关键锚点

- `packages/publication-schema/`、`scripts/publication-contract.mjs`、`scripts/publication-fixture.mjs`
- `api/openapi.yaml`、`api/PROTOCOL.md`、`api/README.md`、`api/fixtures/{cases,protocol}.json`、`api/events/{change.schema.json,README.md}`
- `packages/search-projection-schema/{admin-document,admin-faq-document,admin-api-document,manifest}.json` 与 `fixtures/`
- `backend/migrations/0060_retire_product_versions.sql`、`backend/migrations/manifest.json`、`backend/migrations/README.md`、`scripts/db-*.mjs`
- Codegen 产物：`backend/internal/coreapi/api.gen.go`、`packages/core-client/src/schema.gen.ts`

## 验证与收尾

- 仓库根运行：`pnpm validate-contracts`、`pnpm codegen:check`、`pnpm db:smoke`（空库 `0001..0060` + `0059→0060` 存量升级）、`pnpm db:constraints`。
- 注意本项聚焦契约、迁移与生成物；若 `api.gen.go` 变更引起现有 Core 文件编译断点，仅在明确记录边界下做最小衔接，完整 Core/发布/搜索/UI 清理分属 `P2-T081`～`P2-T084`。
- 完成后记录实测命令与退出码到 `docs/issues/evidence/P2-T080.md`，更新 `P2-T080.md` Execution Record 与 `registry.json`（先 Review，自审后 Done），本地提交不 push。

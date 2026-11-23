# 退役项目产品版本（ProjectVersion）与 Publication V3 升级 — 实施计划

- 日期：2026-11-23
- 状态：**Done**（批次 `P2-E19` 六项全部完成：`P2-T080`～`P2-T084` 于 2026-11-23 交付并自审通过；`P2-T085` 于 2026-11-23 完成真实栈联合验收与 `0059→0060` 升级演练（连续两轮 33 PASS / 0 fail / 1 documented unverified，[证据](../issues/evidence/P2-T085.md)）并自审通过。零契约/迁移面变更归本批收口）
- 关联文档：[ADR-057](../adr/ADR-057-retire-product-versions-and-publication-v3.md) · [功能规格](../design/retire-product-versions-spec.md)
- 拟定批次：`P2-E19`（`P2-T080`～`P2-T085`，共 6 项，不重开已关闭的 Phase 1～8 历史 Gate，不改写 V1 发布就绪独立评估口径）

---

## 1. 变更总览与依赖顺序

```text
P2-T080（契约收口：Publication V3 / FAQ Payload V3 / OpenAPI 0.80.0 / Events / Search Schema + 迁移 0060 + Codegen）
  ├──▶ P2-T081（Core 项目与内容域清理：删 versions.go，移除 Project/Document/FAQ/API 默认与适用版本逻辑）
  │      └──▶ P2-T082（发布构建升级 Publication V3 / FAQ Payload V3 + 移除站点版本过滤 + Worker V3 校验 + V1/V2 回滚兼容）
  ├──▶ P2-T083（搜索投影清理与 V3 适配：Admin 索引去版本字段/分类/指标列 + Reader 兼容 V1/V2/V3 & FAQ V1/V3）
  │      （依赖 P2-T080、P2-T081、P2-T082）
  └──▶ P2-T084（Admin-Web 清理版本菜单/页面/表单/筛选 + Site-Renderer 兼容 V1/V2/V3 并移除版本徽章）
         （依赖 P2-T081、P2-T082、P2-T083）
         └──▶ P2-T085（真实栈全链路联合验收：空库 0001..0060 + 0059→0060 存量升级 + V3 发布与 V1/V2 回滚 + 浏览器 1440/390 & axe）
```

> **分支与工作区提醒**：启动 `P2-T080` 实现前，请确认当前分支 `codex/space-unified-tree` 上既有未提交的业务改动已妥善提交或收纳，建议基于干净基线新建 `codex/retire-product-versions` 分支按序推进。

---

## 2. 数据库前向迁移草案（`0060_retire_product_versions.sql`）

> 正式 SQL 在 `P2-T080` 实施并经过 `pnpm db:smoke`（空库 + `0059→0060` 升级库）与 `pnpm db:constraints` 核验。历史迁移 `0001`～`0059` 保持逐字节不变。目标态：**60 迁移 / 125 公开表 / 42 个 `z_core_change` 触发器**。

### 2.1 原地清理步骤（单事务幂等前向迁移）
1. **清洗存量站点草稿 JSONB**：
   ```sql
   UPDATE sites
      SET draft = draft - 'productVersionId'
    WHERE draft ? 'productVersionId';
   ```
   - 迁移执行期间未设置 `docfabric.actor_id` / `docfabric.operation` / `docfabric.mutation_id`，`core_capture_change()` 自动返回 `NULL`，不写伪造事件与审计；`sites_identity_guard` 仅检查 `id`/`project_id` 不可变，不受影响。
2. **移除各业务表版本列与关联约束**：
   - `ALTER TABLE projects DROP COLUMN default_product_version_id;`（自动级联移除 `(id, default_product_version_id)` 外键）；
   - `ALTER TABLE document_working_copies DROP COLUMN applicable_product_version_ids;`
   - `ALTER TABLE document_revisions DROP COLUMN applicable_product_version_ids;`（DDL 不触发行级 `document_revisions_immutable`）；
   - `ALTER TABLE faq_working_copies DROP COLUMN applicable_product_version_ids;`
   - `ALTER TABLE faq_revisions DROP COLUMN applicable_product_version_ids;`（DDL 不触发行级 `faq_revisions_immutable`）；
   - `ALTER TABLE api_definitions DROP COLUMN applicable_product_version_ids;`
   - 重建搜索指标表隔离约束并删列：
     ```sql
     ALTER TABLE search_query_metrics
       DROP CONSTRAINT search_query_metrics_reader_filters;
     ALTER TABLE search_query_metrics
       DROP COLUMN product_version_filter;
     ALTER TABLE search_query_metrics
       ADD CONSTRAINT search_query_metrics_reader_filters CHECK (
         surface = 'admin'
         OR (kind_filter IS NULL
           AND editorial_state_filter IS NULL
           AND space_filter IS NULL)
       );
     ```
3. **退役 3 张版本表与枚举类型**：
   ```sql
   DROP TABLE project_version_create_requests;
   DROP TABLE project_version_list_snapshots;
   DROP TABLE project_versions;
   DROP TYPE core_version_status;
   ```
   - `DROP TABLE project_versions` 自动移除其上的 `z_core_change` 触发器；`core_capture_change()` 主体无 `project_version` 专用分支，无需重写。
4. **不可变历史留存**：
   - `publications.manifest` 逐字节保留（历史 V1/V2 快照供只读与回滚）；
   - `outbox_events` 与 `core_change_audit` 中的历史 `project_version` 记录保持只读不删不改。

---

## 3. 契约版本与兼容规划

### 3.1 Publication Manifest V3 & FAQ Payload V3
- **新增 `packages/publication-schema/schema-v3.json`**：
  - `schema: "publication", version: 3`，封闭对象（`additionalProperties: false`）；
  - 继承 V2 全部字段（含 `excerpts[]` 与导航嵌套 `children[]`），彻底删除顶层 `productVersion` 与 `$defs.productVersion`；
  - `schema.json`（V1）与 `schema-v2.json`（V2）保持逐字节不变。
- **新增 `packages/publication-schema/faq-payload-v3.schema.json`**：
  - `schema: "faq-payload", version: 3`，封闭对象（`additionalProperties: false`）；
  - 继承 V1 全部字段，彻底删除 `applicableProductVersionIds`；跳过 `version: 2` 规避历史上已退役的 ADR-049 跨站封套版本号冲突；
  - `faq-payload.schema.json`（V1）保持逐字节不变。
- **不变契约**：`packages/kdoc-schema/schema.json`（KDoc V1）、`packages/publication-schema/api-payload.schema.json`（API Payload V1）。
- **验证脚本与 Fixtures**：
  - `scripts/publication-contract.mjs` 扩展支持 V1 / V2 / V3 与 `faq-payload` V1 / V3（V3 manifest 携带 `productVersion` 必须判失败；V3 manifest 引用的 FAQ payload 必须为 `version: 3` 且禁止携带 `applicableProductVersionIds`）；
  - 新增 `packages/publication-schema/fixtures/v3/`（及更新 `airplm` 离线 V3 fixture）覆盖正反例与回滚兼容用例。

### 3.2 OpenAPI `0.79.0` → `0.80.0`（190 → 186 操作）
- **删除端点**：`GET/POST /projects/{projectId}/versions`、`GET/PATCH /versions/{versionId}`；
- **删除 Schema / Problem**：`ProjectVersion`、`ProjectVersionList`、`CreateProjectVersionRequest`、`UpdateProjectVersionRequest`、`VersionKey`、`VersionStatus`、`ProductVersionIds`、`VersionKeyExistsProblem`（`VERSION_KEY_EXISTS`）；
- **移除字段 / 参数 / 枚举**：
  - `defaultProductVersionId`（Project 读/创建/更新）；
  - `applicableProductVersionIds`（Document / WorkingCopy / Revision / VariantSummary / CreateVariant、FAQ 对应全部模型、API Definition 读/创建/更新）；
  - `productVersionId`（`SiteDraft`、`SiteSourceResolution`、`SiteNavigationPreview`、`searchProject` 查询参数）；
  - `applicableProductVersionIds`、`applicableProductVersionKeys`（`ProjectSearchHit`）；
  - `excludedVersionMismatch`（`LocaleResolution`、`FaqSourceResolution`、`ApiSourceResolution`、`PublicationSummary`、`FaqPublicationSummary`、`ApiPublicationSummary`）；
  - `version_excluded`（`PublicationReferenceDiagnosticReason`）。

### 3.3 Core Events V1 与 Search Projection Schema
- `api/events/change.schema.json`：移除 `operation` 枚举项 `version-create`、`version-update` 及 `target.kind` 枚举项 `project_version`；
- `packages/search-projection-schema/`：`admin-document.schema.json`、`admin-faq-document.schema.json`、`admin-api-document.schema.json` 移除 `applicableProductVersionIds`；`manifest.json` 移除 `project_versions`、`project_version` 与过滤属性；同步清理相关 fixtures。

---

## 4. 拟定 Issue 拆解（`P2-E19`）

| Issue ID | 标题 | 核心交付物 | 主要验证门禁 |
| --- | --- | --- | --- |
| **`P2-T080`** | 产品版本退役契约收口（OpenAPI 0.80.0 / Publication V3 / FAQ V3 / Search / Events）与迁移 0060 | Publication `schema-v3.json`、`faq-payload-v3.schema.json`、V3 fixtures、`scripts/publication-contract.mjs`、OpenAPI `0.80.0` + codegen + 协议 fixtures、Events/Search Schema、`0060_retire_product_versions.sql`、`db:smoke`/`db:constraints` | `pnpm validate-contracts`、`pnpm codegen:check`、`pnpm db:smoke`（空库 + 0059→0060）、`pnpm db:constraints` |
| **`P2-T081`** | Core 项目与内容模块退役产品版本（Version / Project / Document / FAQ / API） | 删除 `versions.go` 与版本测试；清理 `projects.go`、`documents.go`、`working_copies.go`、`revisions.go`、`document_authoring.go`、`space_tree.go`、`project_governance.go`、`faqs.go`、`faq_working_copies.go`、`faq_revisions.go`、`api_definitions.go`、`projects_http.go` 与对应集成测试 | `go test ./internal/core/... ./internal/server/...` 定向覆盖项目、文档、FAQ、API 与归档/冲突回归 |
| **`P2-T082`** | 发布构建升级 Publication V3 / FAQ V3 与移除站点版本过滤（Core + Worker） | `publicationcontract.ValidateV3`；清理 `sites.go`、`site_sources.go`、`site_navigation.go`、`publications.go`、`faq_publications.go`、`api_publications.go`；新构建写 V3 + FAQ V3；Worker 校验 V3；健康审计/引用诊断/分析兼容 V1/V2/V3；历史 V1/V2 回滚回归 | `pnpm core:integration` 与 Worker 测试全绿（覆盖 V3 构建、V1/V2 读取与回滚、无版本排除漏斗） |
| **`P2-T083`** | 搜索投影清理版本维度与 Reader 索引适配 V3 | `backend/internal/search/` 清理 admin 投影 `applicableProductVersionIds`、`project_version` 分类与 `product_version_filter` 指标；Reader 投影接受 Publication V1/V2/V3 与 FAQ Payload V1/V3（清理旧跨站 v2 探针）；`core/search.go` 移除 `productVersionId` 过滤与反查 | `go test ./internal/search/...` 与搜索集成测试全绿（管理端权限隔离与读者端 V1/V2/V3 索引重建） |
| **`P2-T084`** | Admin-Web 清理版本界面并适配 0.80.0 与 Site-Renderer 适配 Publication V3 | Admin-Web 删除 `VersionManagementView.tsx`、侧栏入口与路由，清理全站表单/属性栏/站点配置/搜索/fixtures/测试；Site-Renderer 更新 `types.ts`、`lib/loader.ts` 兼容 V1/V2/V3 & FAQ V1/V3 并移除 4 个 Astro 页版本徽章 | `apps/admin-web` 与 `apps/site-renderer` `lint`/`test`/`build` 全 0 |
| **`P2-T085`** | 退役产品版本全链路真实栈联合验收与 0059→0060 升级演练 | 隔离 PostgreSQL/RustFS/Meilisearch + 真实 Core/Worker/Admin/Renderer + Chromium：空库 `0001..0060` + 存量 `0059→0060` 升级、原绑定版本站点线上快照不变与重建 V3 收录全量、历史 V1/V2 回滚、管理搜索重建、Admin/Reader 无残余版本控件及 1440/390 axe 0 | 已完成：E2E 连续两轮 33 PASS / 1 documented unverified（pre-existing contrast，按 P2-T084 先例豁免），33 个既有脚本退役接口清理，根八项校验全 0（[证据](../issues/evidence/P2-T085.md)） |

---

## 5. 已拍板边界结论（2026-11-23）

以下 3 项已由用户评审确认并冻结进 [ADR-057](../adr/ADR-057-retire-product-versions-and-publication-v3.md) 与 [Spec](../design/retire-product-versions-spec.md)：
1. **Publication 契约升级方式**：新立 **Publication V3** 与 **FAQ Payload V3** 彻底移除版本字段；**V1/V2** 与 **FAQ Payload V1** 仅保留只读读取与历史回滚兼容。
2. **数据库清理策略**：前向迁移 `0060_retire_product_versions.sql` 原地清洗 `sites.draft`、删 3 张版本表、`core_version_status` 枚举与各业务表版本列（含重建 `search_query_metrics` 约束），历史 `outbox_events` / `core_change_audit` 保留只读。
3. **执行节奏与工作区保护**：先完成正式规划交付物（ADR-057、Spec、Plan、Issue 拆解与注册表登记），不触碰当前工作区既有未提交改动，待用户授权后逐项开工实施。

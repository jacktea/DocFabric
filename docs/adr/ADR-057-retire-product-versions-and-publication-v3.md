# ADR-057 — 彻底退役项目产品版本（ProjectVersion）并升级 Publication V3 / FAQ Payload V3

- Status: **Accepted**（2026-11-23 用户拍板确认方案 A 与三项边界：彻底退役 `ProjectVersion`、新立 Publication V3 与 FAQ Payload V3 彻底移除版本字段且保留 V1/V2 历史只读兼容、迁移 `0060` 原地彻底删除版本表与关联列并保留历史审计只读；批次 `P2-E19` 已登记，逐项实现待授权）
- Date: 2026-11-23
- Scope: Knowledge Core 产品版本退役（`project_versions` 与默认/适用版本元数据）、PostgreSQL 向前迁移 `0060`、OpenAPI `0.80.0`、Core Events V1 与 Search Projection Schema 收敛、Publication V3 / FAQ Payload V3 契约与 V1/V2 历史只读兼容、Admin-Web 与 Site-Renderer 全量清理
- Supersedes: [ADR-013](ADR-013-product-versions.md)（Product versions and the default initial value）
- Amends: [ADR-003](ADR-003-publication-manifest.md)、[ADR-014](ADR-014-document-creation-management.md)、[ADR-015](ADR-015-working-copy-save.md)、[ADR-016](ADR-016-exact-revision-review.md)、[ADR-020](ADR-020-site-draft-governance.md)、[ADR-021](ADR-021-content-source-resolution.md)、[ADR-022](ADR-022-publication-snapshot-generation.md)、[ADR-030](ADR-030-search-projection-isolation.md)、[ADR-031](ADR-031-search-metrics.md)、[ADR-032](ADR-032-project-faq-editorial.md)、[ADR-034](ADR-034-faq-publication-sources-and-reader.md)、[ADR-035](ADR-035-api-definitions-and-immutable-revisions.md)、[ADR-038](ADR-038-api-publication-payload.md)、[ADR-055](ADR-055-author-centric-document-links-and-excerpts.md)
- Upstream: [ADR-001](ADR-001-kdoc-stable-contract.md)、[ADR-002](ADR-002-modular-monolith.md)、[ADR-004](ADR-004-working-copy-revision.md)、[ADR-007](ADR-007-renderer-isolation.md)、[ADR-019](ADR-019-core-change-events-audit.md)、[ADR-056](ADR-056-space-unified-tree-and-authoring.md)

## Context

V1 早期按 [ADR-013](ADR-013-product-versions.md) 引入了 Project 级分类元数据 `ProjectVersion`（`project_versions`）、项目默认版本指针（`projects.default_product_version_id`）、文档/FAQ/API 适用版本数组（`applicable_product_version_ids`）以及站点版本过滤上下文（`SiteDraft.productVersionId`）。经过完整 V1 交付与实测评估，该模型暴露出四项结构性错位：

1. **心智沉重但能力单薄**：同一 `Document + Locale` 只有一份 `WorkingCopy` 和线性 `Revision`，无法承载真正的多版本正文分支；读者端无版本切换器、无版本路由、无读者端版本搜索，仅渲染一个静态标签；三态状态机（`active / maintenance / archived`）几乎空转——`maintenance` 与 `active` 行为等价，文档保存不校验版本归档态，读者端也不呈现过时提示。
2. **概念污染与隐式发布踩坑**：系统内同时存在“产品版本、文档 Revision、API `info.version` / Definition Revision、发布快照 Publication”四重版本概念，作者极易混淆；站点一旦绑定了 `productVersionId`，漏勾适用版本标签的已批准文档/FAQ/API 会在发布期被 `ExcludedVersionMismatch`（`version_excluded`）静默排除。
3. **与已落地的空间统一树能力重叠**：[ADR-056](ADR-056-space-unified-tree-and-authoring.md) 已落地单父级空间树（`space_nodes`）、文档复制（`duplicateDocument`）与站点 `space` / `subtree` 来源编排；需要区分产品版本或渠道内容时，直接通过多 Space / 目录子树 + 独立 Site 表达更直观且零隐式过滤。
4. **对未来真正多版本演进无正资产**：即使未来需要面向私有化/多版本软件产品构建真正的版本分支与单站版本切换器，现有“平铺标签数组 + 单站点单版本指针”的底座也无法直接承接，反而构成兼容包袱。

2026-11-23 用户正式拍板采用**方案 A（彻底退役）**并确认三项核心技术边界：
1. 新立 **Publication V3** 契约（及对齐的 **FAQ Payload V3**），在最新写契约中彻底移除版本字段；历史 **Publication V1/V2** 与 **FAQ Payload V1** 仅保留只读消费与回滚兼容；
2. 通过前向迁移 **`0060_retire_product_versions.sql`** 原地彻底删除版本表、枚举类型、外键与各业务表的版本列，清洗 `sites.draft`，保留历史 `outbox_events` / `core_change_audit` 不可变审计只读；
3. 按仓库规范先交付完整规划文档（本 ADR、Spec、实施计划与 `P2-E19` 任务拆解），业务代码按任务逐项授权实施。

## Decision

### 1. 领域模型：彻底移除 `ProjectVersion` 实体与版本过滤语义

- `Project` 不再拥有 `ProjectVersion` 注册表与 `defaultProductVersionId`；[decisions.md](../design/decisions.md#2026-10-17-人工评审确认与设计基线冻结approved) 中的冻结规则 #8（默认产品版本规则）正式退役。
- `Document`（`WorkingCopy` / `Revision` / `DocumentVariantSummary`）、`FAQ`（`FaqWorkingCopy` / `FaqRevision` / `FaqVariantSummary`）与 `API Definition` 均彻底移除 `applicableProductVersionIds` 字段与写入校验。
- `API Definition` 自身的 `api_version`（来自 OpenAPI `info.version`）与单调不可变 `definition_revision` 保持完全不变（与产品版本本就解耦）。
- `Site` 草稿移除 `productVersionId`；来源解析（`site_sources`）、动态导航解析（`site_navigation`）与快照构建（`publications` / `faq_publications` / `api_publications`）**彻底移除产品版本过滤层**及 `excludedVersionMismatch` / `version_excluded` 诊断。
  - **存量站点行为说明**：迁移前曾绑定 `productVersionId` 的站点，其**当前已激活的线上 Publication 不受任何影响**；待操作者下次显式触发新构建时，将按其配置的 `space` / `subtree` / `faq_category` / `api_definition` 来源直接收录全部满足审核、归档与 Locale 策略的已批准内容（不再按产品版本剔除）。

### 2. Publication Manifest V3 与 FAQ Payload V3（新写纯粹，历史 V1/V2 只读兼容）

为保证不可变历史制品持续可读、可审计、可回滚，同时使新写契约彻底洁净，遵循 [ADR-003](ADR-003-publication-manifest.md) 与 [ADR-055](ADR-055-author-centric-document-links-and-excerpts.md) 的显式版本演进协议：

- **Publication Manifest V3（`packages/publication-schema/schema-v3.json`）**：
  - 声明 `schema: "publication", version: 3`；
  - 完整继承 V2 能力（含顶层 `excerpts[]`、导航嵌套 `children[]`、Locale `hide`/`fallback-to-default`、资产/片段/文档/API 精确绑定）；
  - **彻底移除顶层 `productVersion` 属性与 `$defs.productVersion`**；对象继续封闭（`additionalProperties: false`），携带 `productVersion` 字段即校验失败。
  - `schema.json`（V1）与 `schema-v2.json`（V2）保持**逐字节不变**，仅供读取与回滚历史已冻结制品。
- **FAQ Payload V3（`packages/publication-schema/faq-payload-v3.schema.json`）**：
  - 声明 `schema: "faq-payload", version: 3`；
  - 完整继承 V1 FAQ Payload 结构，**彻底移除 `applicableProductVersionIds`**；对象继续封闭（`additionalProperties: false`）。
  - **为何采用 `version: 3` 而非 `version: 2`**：历史上 ADR-049（P3-T018）曾短暂占用 `schema: "faq-payload", version: 2` 作为跨站点外层封套；跳过 `2` 直接定为 `version: 3` 既与 `Publication V3` 版本号严格对齐，又彻底消除与历史退役跨站 `v2` 封套在版本空间上的任何歧义。
  - `faq-payload.schema.json`（V1）保持逐字节不变，供历史 Publication V1/V2 的 FAQ 制品继续读取。
- **绑定与读写版本矩阵**：
  - **新写唯一路径**：Core 快照生成（`publications.go`）、自检与 Worker 构建校验（`publicationcontract.ValidateV3`）**只生成并校验 Publication V3 + FAQ Payload V3**（`faqs[]` 指向的 payload 必须为 `faq-payload v3`）。
  - **只读与回滚兼容路径**：`apps/site-renderer`、`apps/admin-web` 站点预览、`backend/internal/search/{reader_document,faq_documents,api_documents}.go`、`backend/internal/core/{publication_health,publication_references,project_analytics}.go` 统一接受 `Publication version ∈ {1, 2, 3}`：
    - `version == 1`：无 `excerpts[]`、严格文档绑定、`faq-payload` 为 `v1`；
    - `version == 2`：含 `excerpts[]` 闭合校验、`faq-payload` 为 `v1`；
    - `version == 3`：含 `excerpts[]` 闭合校验、禁止出现 `productVersion`、`faq-payload` 必须为 `v3`；
    - 消费历史 V1/V2 制品时，渲染器与预览 UI **静默忽略**其中残留的 `productVersion` 与 `applicableProductVersionIds` 字段，统一不再渲染版本徽章；
    - 顺手清理 `backend/internal/search/faq_documents.go` 中早已随 ADR-055 退役的旧跨站 `faq-payload v2` 解包残余逻辑。
  - **零变更契约**：`KDoc V1`（`packages/kdoc-schema/schema.json`）与 `API Payload V1`（`packages/publication-schema/api-payload.schema.json`）本身不含产品版本字段，保持逐字节不变。

### 3. OpenAPI `0.80.0`、Core Events V1 与 Search Projection Schema 收敛

- **OpenAPI 升级至 `0.80.0`**（`190` → **`186` 操作**）：
  - **删除路径与操作（2 路径 / 4 操作）**：`GET/POST /projects/{projectId}/versions`（`listProjectVersions`、`createProjectVersion`）、`GET/PATCH /versions/{versionId}`（`getProjectVersion`、`updateProjectVersion`）；
  - **删除类型与问题码**：`ProjectVersion`、`ProjectVersionList`、`CreateProjectVersionRequest`、`UpdateProjectVersionRequest`、`VersionKey`、`VersionStatus`、`ProductVersionIds`、`VersionKeyExistsProblem`（`409 VERSION_KEY_EXISTS`）；
  - **移除全部版本字段与查询参数**：
    - `Project` / `CreateProjectRequest` / `UpdateProjectRequest`：`defaultProductVersionId`；
    - `DocumentVariantSummary` / `CreateDocumentRequest` / `CreateDocumentVariantRequest` / `WorkingCopy` / `UpdateWorkingCopyRequest` / `Revision`：`applicableProductVersionIds`；
    - `FaqVariantSummary` / `CreateFaqRequest` / `FaqWorkingCopy` / `UpdateFaqWorkingCopyRequest` / `FaqRevision`：`applicableProductVersionIds`；
    - `ApiDefinition` / `CreateApiDefinitionRequest` / `UpdateApiDefinitionRequest`：`applicableProductVersionIds`；
    - `SiteDraft` / `SiteSourceResolution` / `SiteNavigationPreview`：`productVersionId`；
    - `LocaleResolution` / `FaqSourceResolution` / `ApiSourceResolution` / `PublicationSummary` / `FaqPublicationSummary` / `ApiPublicationSummary`：`excludedVersionMismatch`；
    - `PublicationReferenceDiagnosticReason`：`version_excluded`；
    - `searchProject` 查询参数：`productVersionId`；`ProjectSearchHit`：`applicableProductVersionIds`、`applicableProductVersionKeys`。
- **Core Events V1（`api/events/change.schema.json`）**：
  - 移除 `operation` 中的 `version-create`、`version-update`，移除 `target.kind` 中的 `project_version`；
  - 历史数据库 `outbox_events` / `core_change_audit` 中的既有 `project_version` 行保持不可变只读，不再删除或回写。
- **Search Projection Schema（`packages/search-projection-schema/`）**：
  - `admin-document.schema.json`、`admin-faq-document.schema.json`、`admin-api-document.schema.json` 移除 `applicableProductVersionIds`（必填项与属性定义）；
  - `manifest.json` 与 `backend/internal/search/` 移除 `project_versions` 来源表、`project_version` 事件分类与 `applicableProductVersionIds` 过滤属性；
  - 升级后由管理端全量重建索引（Meilisearch 是可重建 Projection，[ADR-005](ADR-005-search-projection.md)）；读者端搜索索引与 API 本身无产品版本字段，零破坏（仅同步扩展读取 V3 manifest 与 `faq-payload v3`）。

### 4. 数据库前向迁移 `0060_retire_product_versions.sql`（原地彻底清理）

遵循“历史迁移 0001～0059 逐字节不变、新增唯一前向迁移”原则，从 `59 迁移 / 128 表 / 43 z_core_change` 收敛为 **`60 迁移 / 125 表 / 42 z_core_change`**：

1. **清洗站点草稿 JSONB**：`UPDATE sites SET draft = draft - 'productVersionId' WHERE draft ? 'productVersionId';`（迁移上下文未设置 `docfabric.actor_id` / `operation` / `mutation_id`，`core_capture_change()` 自动静默跳过，不产生虚假事件与审计；`sites_identity_guard` 不受影响）。
2. **移除业务表版本列与约束**：
   - `ALTER TABLE projects DROP COLUMN default_product_version_id;`（级联移除复合外键 `projects(id, default_product_version_id) -> project_versions(project_id, id)`）；
   - `ALTER TABLE document_working_copies DROP COLUMN applicable_product_version_ids;`
   - `ALTER TABLE document_revisions DROP COLUMN applicable_product_version_ids;`（DDL 不触发行级 `BEFORE UPDATE OR DELETE` 不可变触发器，保留所有修订行完整不可变）；
   - `ALTER TABLE faq_working_copies DROP COLUMN applicable_product_version_ids;`
   - `ALTER TABLE faq_revisions DROP COLUMN applicable_product_version_ids;`（同上，不触发 `faq_revisions_immutable`）；
   - `ALTER TABLE api_definitions DROP COLUMN applicable_product_version_ids;`
   - 重建 `search_query_metrics` 隔离约束：先 `DROP CONSTRAINT search_query_metrics_reader_filters`，再 `DROP COLUMN product_version_filter`，随后重建不含 `product_version_filter` 的 `CHECK (surface = 'admin' OR (kind_filter IS NULL AND editorial_state_filter IS NULL AND space_filter IS NULL))`；
3. **删除 3 张版本表与状态枚举**：
   - `DROP TABLE project_version_create_requests;`
   - `DROP TABLE project_version_list_snapshots;`
   - `DROP TABLE project_versions;`（自动删除挂载其上的 `z_core_change` 触发器，无需修改 `core_capture_change()` 主体）；
   - `DROP TYPE core_version_status;`
4. **保留历史不可变记录**：不删除、不改写 `publications.manifest`（保留历史 V1/V2 字节供回滚）、`outbox_events` 与 `core_change_audit`。

### 5. 管理端与读者端 UI 收敛

- **Admin-Web**：
  - 左侧 Project Sidebar「发布与运营」组彻底删除「版本管理」入口与 `#/projects/{projectId}/versions` 路由（旧 URL 访问重定向或落至项目总览，不渲染报错空白页）；删除 `VersionManagementView.tsx` 及相关测试/脚本；
  - 「项目设置」移除默认产品版本展示与下拉配置；「项目总览」与「Project Hub」卡片移除版本槽位（承接既有 `stop faking project version` 方向）；
  - 文档编辑器、FAQ 编辑器、API 定义管理与详情页、修订审阅与历史对比全部移除“适用产品版本”选择器、标签与差异项；
  - 站点设置、来源配置/解析、导航预览、站点构建预览与快照引用诊断全部移除“产品版本上下文”与“版本不匹配排除”计数/文案；
  - 「管理搜索」筛选工具条移除版本下拉筛选，命中卡片移除版本徽章。
- **Site-Renderer**：
  - `apps/site-renderer` 的 `Header.astro`、`index.astro`、`[...slug].astro`、`search.astro` 彻底移除 `versionLabel` / `当前发布适用版本` / `适用版本` 徽章与样式，无论是 V3 还是历史回滚的 V1/V2 制品均保持统一简洁视图。

## Consequences

- **正向收益**：
  - 产品心智与信息架构大幅简化，消除“四重版本并存”混淆与 `version_excluded` 静默隐藏陷阱；
  - 收缩数据库 3 张表、7 个列、1 个枚举、4 个 OpenAPI 操作、1 个管理端主视图及全栈 40+ 文件的版本分支复杂度；
  - Publication V3 / FAQ Payload V3 契约干净纯粹，不再背负无意义必填空值。
- **代价与约束**：
  - 本次为破坏性 API/Schema 清理，需按批次顺序推进契约、Core、发布/Worker、搜索、前端与真实栈升级演练；
  - 同一个 Space 内“依靠版本标签共享 80% 文档、自动切片发多个站点”的能力退出系统，后续多版本内容通过多 Space / `subtree` 子树 + `duplicateDocument` + 独立 Site 组合管理；
  - 若远期确实面向多版本私有化软件产品构建真正的版本分支与单站版本切换器，将另行基于新需求设计独立版本模型（或通用 Taxonomy/Tag 体系），不再受限于 V1 的平铺标签设计。

## Alternatives Considered（否决记录）

1. **保持 Publication V1/V2 契约不变，新构建固定写 `productVersion: null` / `[]`**：工程改造成本更低，但在长期契约中永久残留已退役领域概念的必填字段，破坏契约纯粹性。用户明确否决，选择升 Publication V3 / FAQ Payload V3。
2. **仅做 UI 隐藏/功能开关降级，数据库与 API 保留**：短期零迁移风险，但后端 20+ 文件、Meilisearch 索引与测试集持续背负死代码和四重版本维护成本。否决。
3. **只删业务接口但保留数据库历史表与列**：会造成数据库 Schema 与正式契约漂移，增加 `db:constraints` 与新成员理解负担。用户确认通过迁移 `0060` 原地彻底清理。
4. **将新 FAQ Payload 命名为 `version: 2`**：与 ADR-049 曾短暂占用后退役的跨站 `faq-payload v2` 外层封套撞号，存在历史探针歧义；直接定为 `version: 3` 与 `Publication V3` 严格对齐。

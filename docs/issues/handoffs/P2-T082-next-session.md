# P2-T082 下一会话交接提示词

> 用法：在当前分支 `codex/retire-product-versions`（基线 `f36e8bb4`，已完成 `P2-T080` 与 `P2-T081`）上新开会话，粘贴以下分隔线后的提示词即可启动 **P2-T082**。不 push。

---

执行 **P2-T082**（发布构建升级 Publication V3 / FAQ V3 与移除站点版本过滤（Core + Worker），`P2-E19` / 依赖 `P2-T080`、`P2-T081` 已 Done）。继续在当前分支 `codex/retire-product-versions`（基线 `f36e8bb4`）推进，**本地提交，不 push**。

按 `AGENTS.md` 分层阅读协议加载：`docs/issues/registry.json` 的 `P2-T082` 条目 → `docs/issues/phase-2/P2-T082.md` → `docs/adr/ADR-057-retire-product-versions-and-publication-v3.md` → `docs/plans/retire-product-versions-plan.md`。先在 `registry.json` 与 `P2-T082.md` Execution Record 登记认领（Owner、开始状态 `In Progress`、基线 `codex/retire-product-versions@f36e8bb4`）。

## 上游基线与环境提醒

1. `P2-T080` 已完成 `packages/publication-schema/schema-v3.json`（Publication V3，无 `productVersion`）、`faq-payload-v3.schema.json`（FAQ Payload V3，无 `applicableProductVersionIds`）、OpenAPI `0.80.0`（`186` ops / `coreapi/api.gen.go`）与迁移 `0060_retire_product_versions.sql`（已删除 `project_versions`、业务表 `applicable_product_version_ids` 列，并清理 `sites.draft` 的 `'productVersionId'`）。
2. `P2-T081`（提交 `f36e8bb4`）已删除 `versions.go` 与版本接口/项目及内容模块版本读写，并将共用守卫改名为 `projectAdminGovernance`（位于 `backend/internal/core/projects.go`）。同时为保证同包可编译，在以下归属 `P2-T082` 的文件中仅作了**最小编译衔接**（仍有版本过滤/SQL 残留待本项彻底清理）：
   - `backend/internal/core/sites.go`：已移除 `d.ProductVersionId` 校验与 `SiteDraft` 默认字段，并改为调用 `projectAdminGovernance(p)`；**`validateSiteDraft` 允许键列表仍有 `"productVersionId"` 需彻底移除**（并确认请求携带 `productVersionId` 返回 422）。
   - `backend/internal/core/site_sources.go`、`backend/internal/core/site_navigation.go`、`backend/internal/core/publications.go`、`backend/internal/core/faq_publications.go`、`backend/internal/core/api_publications.go`：仅移除了被 `coreapi` 删掉的 `Draft.ProductVersionId` / `ExcludedVersionMismatch` 结构体字段访问，并将 `site_navigation.go` 不可用原因常量适配为 `coreapi.MissingApprovedTranslation` / `ArchivedVariant` / `NoApprovedRevision`；**上述文件中对 `document_revisions.applicable_product_version_ids`、`faq_revisions.applicable_product_version_ids`、`api_definitions.applicable_product_version_ids`、`project_versions` 的 SQL 查询，以及 `"applicableProductVersionIds"` / `"version_excluded"` 输出、V2 manifest/FAQ V1 生成逻辑均需在 `P2-T082` 彻底移除并升级 V3**。
   - **特别注意**：`backend/internal/server/zzzzzzzzzzz_document_governance_integration_test.go`（`TestDocumentGovernanceIntegration`）与 `backend/internal/server/zzzzzzzzzzzz_document_health_integration_test.go`（`TestDocumentHealthIntegration`）在 `P2-T081` 未修改且未运行（二者会调用 `POST /sites/{site}/publications` 与构建），请在 `P2-T082` 一并清理其 SQL 种子并纳入验证。
3. 所有 Go 命令必须显式前置：`PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH"`。

## 已冻结边界（勿重开拍板）

1. **Go Publication 契约校验（`backend/internal/publicationcontract/`）**：
   - 新增 `v3.go`（`ValidateV3`）与 `v3_test.go`：校验 `schema: "publication", version: 3` 封闭结构（禁止出现 `productVersion`）、完整 `excerpts[]` 闭合校验、资源摘要以及所有 FAQ payload 必须为 `schema: "faq-payload", version: 3`（禁止出现 `applicableProductVersionIds`）；
   - **保留**既有 `v2.go`（`ValidateV2`）与单测供历史制品只读/回滚回归。
2. **站点配置、来源解析、导航预览与快照构建（Core + Worker）**：
   - 彻底清理 `sites.go`、`site_sources.go`、`site_navigation.go`、`publications.go`、`faq_publications.go`、`api_publications.go` 中的 `productVersion` / `applicable_product_version_ids` / `covers()` / `apiCoversVersion()` / `excludedVersionMismatch` / `version_excluded`；
   - `publications.go` 新建快照固定写 `"schema": "publication", "version": 3`（不写 `productVersion` 键），FAQ payload 写 `"schema": "faq-payload", "version": 3`（不写 `applicableProductVersionIds` 键），并以 `publicationcontract.ValidateV3` 事务自检；
   - `backend/internal/worker/publication_builds.go` 对新建快照执行 `publicationcontract.ValidateV3`（保持历史制品可读语义）。
3. **V1/V2 历史制品只读与回滚兼容**：
   - 核查并完善 `publication_health.go`、`publication_references.go`、`project_analytics.go`、`publication_history.go`、`publication_activation.go` 等，确保同时兼容读取 `manifest.version ∈ {1, 2, 3}`（`version == 1` 保持严格绑定，`version ∈ {2, 3}` 沿用摘录非严格绑定）；
   - 补充/更新集成测试（含 V3 快照生成、V1/V2 历史制品详情/健康审计/引用诊断/回滚复用历史成功制品回归，以及携带已移除 `productVersionId` 返回 422）。

## 非目标（勿越界）

- 不在本项修改搜索索引与查询投影（`backend/internal/search/`、`backend/internal/core/search.go`，归 `P2-T083`；若运行 `TestFaqPublicationIntegration` 等涉及搜索投影，注意隔离范围并记录 `P2-T083` 边界）。
- 不在本项修改 `apps/admin-web` 与 `apps/site-renderer`（归 `P2-T084`）。

## 验证与收尾

- 工作目录 `backend/`（前置 Go 1.25.5 PATH）及隔离 Docker PostgreSQL（`0001..0060`）+ RustFS：
  - `go test -count=1 ./internal/publicationcontract/... ./internal/worker/... ./internal/core/...`
  - `go test -count=1 -v ./internal/server -run 'Test(Sites|SiteSources|SiteNavigation|SitePreviews|SiteAudienceRisk|SiteRuntimeAndEntrypoints|SiteDeactivation|SitePublications|PublicationBuilds|PublicationActivation|PublicationHistory|PublicReader|PublishingJoint|ApiPublication|DocumentGovernance|DocumentHealth|P3T033)'`（如 `FaqPublication`/`PublishingJoint` 调用了 `internal/search/` 未清理列，如实记录交由 `P2-T083` 验证或按子测试范围说明）
- 完成后记录实测命令、工作目录、退出码与结果到 `docs/issues/evidence/P2-T082.md`，更新 `P2-T082.md` Execution Record、`registry.json`（先 `Review`，自审后 `Done`）与 `docs/issues/phase-2/README.md`，本地提交不 push。
- **交付末尾同步生成 `docs/issues/handoffs/P2-T083-next-session.md` 与下一任务（`P2-T083`）的启动提示词**。

# P2-T083 下一会话交接提示词

> 用法：在当前分支 `codex/retire-product-versions`（基线 `d73c89e6`，已完成 `P2-T080`–`P2-T082`）上新开会话，粘贴以下分隔线后的提示词即可启动 **P2-T083**。不 push。

---

执行 **P2-T083**（搜索投影清理版本维度与 Reader 索引适配 Publication V3，`P2-E19` / 依赖 `P2-T080`、`P2-T081`、`P2-T082` 均已 Done）。继续在当前分支 `codex/retire-product-versions`（基线 `d73c89e6`）推进，**本地提交，不 push**。

按 `AGENTS.md` 分层阅读协议加载：`docs/issues/registry.json` 的 `P2-T083` 条目 → `docs/issues/phase-2/P2-T083.md` → `docs/adr/ADR-057-retire-product-versions-and-publication-v3.md` → `docs/plans/retire-product-versions-plan.md`。先在 `registry.json` 与 `P2-T083.md` Execution Record 登记认领（Owner、开始状态 `In Progress`、基线 `codex/retire-product-versions@d73c89e6`）。

## 上游基线与环境提醒

1. `P2-T080` 已更新 `packages/search-projection-schema/admin-{document,faq-document,api-document}.schema.json`、`fixtures/admin-*.json` 与 `api/events/change.schema.json`（移除 `applicableProductVersionIds` 与 `project_version` 事件），并在迁移 `0060_retire_product_versions.sql` 删除 `project_versions`、`{document,faq}_{working_copies,revisions}.applicable_product_version_ids`、`api_definitions.applicable_product_version_ids` 与 `search_query_metrics.product_version_filter`（重建 `search_query_metrics_reader_filters` 约束）。
2. `P2-T081`（`f36e8bb4`）与 `P2-T082`（`d73c89e6`）已彻底退役 Core/Worker 中的产品版本逻辑，并完成 Publication V3 / FAQ Payload V3 生产与 V1/V2/V3 兼容回滚；**故意未触碰** `backend/internal/search/` 与 `backend/internal/core/search.go`。
3. 所有 Go 命令必须显式前置：`PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH"`。
4. 特别说明：`P2-T082` 已同步更新 `backend/internal/server/zzzzzzzzz_faq_publication_integration_test.go`（`TestFaqPublicationIntegration`）的 SQL 种子与 FAQ V3 断言并可编译，但该测试运行期会调用 `search.ReconcileProject`（触发 `internal/search/` 查询已被 0060 删除的列），故**留待本项与搜索集成套件一并闭环实测通过**。

## 已冻结边界（勿重开拍板）

1. **Admin Search 文档投影与查询清理（`backend/internal/search/` 与 `backend/internal/core/search.go`）**：
   - `document.go`、`faq_documents.go`、`api_documents.go`、`project.go`：删除 `applicable_product_version_ids` SQL 查询（包含 `WHERE w.applicable_product_version_ids ? $1`）与 `ApplicableProductVersion` 字段，同步清理 `classification.go` 与 `validate.go` / `faq_validate.go` / `api_validate.go` 中的 `applicableProductVersionIds` 与 `project_version` 残留；
   - `backend/internal/core/search.go`：移除 `applicableProductVersionIds` / `ApplicableProductVersionKeys` 映射与 `project_versions` 查询（如第 404/444 行附近），保持 `GET /projects/{id}/search` 按 Space 权限检索全部编校状态且不泄露无权限标题/计数。
2. **Search Metrics 清理（`backend/internal/search/metrics.go`、`metrics_test.go`、`core/` 查询侧）**：
   - 移除 `ProductVersionFilter` 与 `product_version_filter` 列读写及聚合查询过滤（对应 OpenAPI `0.80.0` 已移除 `productVersionId` 查询参数），保持 `kind`、`editorialState`、`spaceId` 与双索引物理隔离。
3. **Reader 索引适配 Publication V3（`backend/internal/search/reader_document.go`、`reader_classification.go` 及 FAQ/API Reader 构造路径）**：
   - 更新 `reader_document.go`（及对应 Reader FAQ/API manifest 解析处）允许 `manifest.Version ∈ {1, 2, 3}`（保留 V1/V2 历史重索引与回滚兼容，同时正确消费 V3 与 FAQ Payload V3）；
   - 清理 `reader_classification.go` 等处已退役的 `project_version` 事件残留；严格维持读者仅检索当前 Site Active Publication、禁止无权限与草稿泄露。
4. **单元测试与集成测试闭环**：
   - 更新 `backend/internal/search/{faq_documents_test,metrics_test,reader_test,search_test}.go`，补充 V3 manifest / FAQ V3 重索引与 Reader 搜索测试；
   - 清理并跑通 `TestFaqPublicationIntegration`、`TestReaderSearchIntegration`、`TestSearchMetricsIntegration`、`TestSearchJointIntegration`、`TestAnalyticsEventsIntegration`、`TestP2T071ReadabilityIntegration` 以及全套 `pnpm core:integration`（或等价隔离 PostgreSQL + RustFS + Meilisearch 集成校验）。

## 非目标（勿越界）

- 不在本项修改 `apps/admin-web` 与 `apps/site-renderer`（归 `P2-T084`）。
- 全链路 Docker Compose 真栈与 `0059→0060` 升级演练归 `P2-T085`（本项负责搜索 + 后端集成全绿）。

## 验证与收尾

- 工作目录仓库根 / `backend/`（前置 Go 1.25.5 PATH）：
  - `go test -count=1 ./internal/search/... ./internal/core/... ./internal/worker/...`
  - 隔离 PostgreSQL（`0001..0060`）+ RustFS + Meilisearch（如测试需要）运行：
    `go test -count=1 -v ./internal/server -run 'Test(FaqPublication|ReaderSearch|SearchMetrics|SearchJoint|AnalyticsEvents|P2T071)'`
    及 `pnpm core:integration`（视环境可及性实测并如实记录退出码与覆盖范围）。
- 完成后记录实测命令、工作目录、退出码与结果到 `docs/issues/evidence/P2-T083.md`，更新 `P2-T083.md` Execution Record、`registry.json`（先 `Review`，自审后 `Done`）与 `docs/issues/phase-2/README.md`，本地提交不 push。
- **交付末尾同步生成 `docs/issues/handoffs/P2-T084-next-session.md` 与下一任务（`P2-T084`）的启动提示词**。

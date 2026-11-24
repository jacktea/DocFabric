# P2-T081 下一会话交接提示词

> 用法：在当前分支 `codex/retire-product-versions`（基线 `1746e0d1`，已完成 `P2-T080`）上新开会话，粘贴以下分隔线后的提示词即可启动 **P2-T081**。不 push。

---

执行 **P2-T081**（Core 项目与内容模块退役产品版本，`P2-E19` / 依赖 `P2-T080` 已 Done）。继续在当前分支 `codex/retire-product-versions`（基线 `1746e0d1`）推进，**本地提交，不 push**。

按 `AGENTS.md` 分层阅读协议加载：`docs/issues/registry.json` 的 `P2-T081` 条目 → `docs/issues/phase-2/P2-T081.md` → `docs/adr/ADR-057-retire-product-versions-and-publication-v3.md` → `docs/plans/retire-product-versions-plan.md`。先在 `registry.json` 与 `P2-T081.md` Execution Record 登记认领（Owner、开始状态 `In Progress`、基线 `codex/retire-product-versions@1746e0d1`）。

## 上游基线与环境提醒

1. `P2-T080` 已完成 OpenAPI `0.80.0`（`186` ops）、`coreapi/api.gen.go`、Publication V3 / FAQ V3 契约与迁移 `0060_retire_product_versions.sql`。
2. 当前 Go 默认环境与 `.go-version`（`1.25.5`）不一致，所有 Go 命令必须显式前置：`PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH"`。
3. 当前 `backend/internal/core` 因 `api.gen.go` 已移除 `coreapi.*ProjectVersion*` 与版本字段，暂不可编译属于预期边界；注意 `P2-T081` 不修改站点发布构建（`P2-T082`）与搜索投影（`P2-T083`）逻辑，若同包（`internal/core`）内的发布/搜索文件存在阻碍编译的 `coreapi` 版本字段引用，按 `P2-T081` 范围优先完成项目与内容模块，对必须触及的最小编译衔接点如实记录边界交由 `P2-T082`/`P2-T083`。

## 已冻结边界（勿重开拍板）

1. **删除版本注册表与路由**：
   - 删除 `backend/internal/core/versions.go` 与 `backend/internal/server/versions_integration_test.go`；
   - `backend/internal/core/projects_http.go` 移除版本 HTTP 路由分发与 `VERSION_KEY_EXISTS` 错误映射；
   - 将仍被复用的 `versionGovernance` 辅助函数按语义改名并迁入 `projects.go`（如 `projectAdminGovernance`），不保留版本命名残留。
2. **Project / Document / SpaceTree / Governance / FAQ / API 模块清理**：
   - `projects.go`：移除 `default_product_version_id` 读写及非归档默认资格校验；保持名称、`defaultLocale`、归档冻结与强 `If-Match` 语义不变；
   - `documents.go`、`working_copies.go`、`revisions.go`、`document_authoring.go`、`space_tree.go`、`project_governance.go`：删除 `validateDocumentVersions` 及全部 `applicable_product_version_ids` 读写、默认值继承与冲突快照字段；
   - `faqs.go`、`faq_working_copies.go`、`faq_revisions.go`：移除默认产品版本继承及 `applicable_product_version_ids` 读写与校验；
   - `api_definitions.go`：移除 `applicable_product_version_ids` 读写与校验，**严格保留** OpenAPI 导入解析的 `api_version` 与不可变 `definition_revision` 语义。
3. **集成测试同步与严格拒绝未知版本字段**：
   - 同步清理 `backend/internal/server/*_integration_test.go` 中的版本入参/断言，并补充回归测试确认 `/projects/{id}/versions` 与 `/versions/{id}` 不可用、携带已移除版本字段的请求按 OpenAPI 严格返回 `422`。

## 非目标（勿越界）

- 不修改站点发布构建 / Publication V3 / Worker（归 `P2-T082`）。
- 不修改搜索索引与查询投影（归 `P2-T083`）。
- 不修改 `apps/admin-web` 与 `apps/site-renderer`（归 `P2-T084`）。

## 验证与收尾

- 工作目录仓库根 / `backend/`（前置 Go 1.25.5 PATH）：
  - `go test ./internal/core/...`
  - `go test ./internal/server -run 'Test(Projects|Spaces|SpaceTree|Documents|DocumentAuthoring|WorkingCopies|Revisions|Faq|ApiDefinitions|ProjectGovernance|KnowledgeCore)'`
- 完成后记录实测命令、工作目录、退出码与结果到 `docs/issues/evidence/P2-T081.md`，更新 `P2-T081.md` Execution Record、`registry.json`（先 `Review`，自审后 `Done`）与 `docs/issues/phase-2/README.md`，本地提交不 push。
- **交付末尾同步生成 `docs/issues/handoffs/P2-T082-next-session.md` 与下一任务（`P2-T082`）的启动提示词**。

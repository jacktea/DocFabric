# P2-T166 下一会话交接提示词

- 目标任务：[`P2-T166`](../phase-2/P2-T166.md)（`Ready`，PR 2：独立 Go 子模块 `pkg/go.mod` 与工程链条适配、`pkg/kdoc` 迁移及 `ExtractIndex` / `ApplyBlockOps`）
- 所属 Epic：[`P2-E35`](../phase-2/README.md#p2-e35)
- 当前分支与基线：`codex/kdoc-sdk-extraction`（基于 `main@586f528c` / `v1.0.12`，已完成 `P2-T164` 与 `P2-T165` 并自审收口，未 push / 未合并 `main`）

## 进度摘要

- 已完成 `P2-T164`（`Done` / `self_review_passed` 自审，证据见 [`docs/issues/evidence/P2-T164.md`](../evidence/P2-T164.md)）：全仓升级至 Go `1.27.5`（`go 1.27.0`）与 Docker 镜像 digest 同步。
- 已完成 `P2-T165`（`Done` / `self_review_passed` 自审，证据见 [`docs/issues/evidence/P2-T165.md`](../evidence/P2-T165.md)）：
  - `scripts/api-codegen.mjs` 拆分为 8 项输出：`backend/internal/kdoc/schema.gen.go` 仅内嵌 KDoc V1 Schema（导出 `FormalSchemaID` / `FormalSchemaResource()`），5 份 Publication Schema 与 5 份 Package Schema 分别生成至 `backend/internal/publicationcontract/schema.gen.go` 与 `backend/internal/transfer/pkgschema/schema.gen.go`；
  - `backend/internal/transfer`（除 `source/` 外全部 9 个子包）零引用 `backend/internal/coreapi` 与 `github.com/oapi-codegen/nullable`，引入领域原生类型 `backend/internal/transfer/types.go`（含 `Optional[T]` 三态）；
  - `backend/internal/transfer/source/coreapi_adapter.go` 完成边界层映射并回接 `core/` 与 `worker/`；
  - `go list` 导入断言、Schema 拆分断言、无 CGO `kdoc`/`publicationcontract`/`transfer` 测试、根门禁（`validate-contracts`/`codegen:check`/`lint`/`test`/`build`）与 `pnpm core:integration`（`331/331` 操作、`4473` 响应、`3762` Core events）全部通过。
- 尚未开工：`P2-T166`（`Ready`）、`P2-T167`～`P2-T168`（`Planned`）。

## 关键代码与契约锚点

- 架构决策与规格：
  - [`docs/adr/ADR-081-reusable-kdoc-transfer-sdk-and-go127.md`](../../adr/ADR-081-reusable-kdoc-transfer-sdk-and-go127.md)（D1、D3）
  - [`docs/design/reusable-kdoc-transfer-and-editor-sdk-spec.md`](../../design/reusable-kdoc-transfer-and-editor-sdk-spec.md)（§2.3）
  - [`docs/plans/reusable-kdoc-transfer-and-editor-sdk-plan.md`](../../plans/reusable-kdoc-transfer-and-editor-sdk-plan.md)
- 代码锚点：
  - `backend/internal/kdoc/`（`kdoc.go`、`schema.gen.go`、`migration.go`、`document_links.go`、`document_refs.go`、`nesting.go`）→ 迁入 `pkg/kdoc/`
  - `backend/internal/kdoc/schema.gen.go`（现已仅内嵌 KDoc V1 Schema 并导出 `FormalSchemaID` / `FormalSchemaResource()`，供 `publicationcontract` 与 `pkgschema` 引用）
  - `backend/internal/search/text.go`（改为复用 `pkg/kdoc.ExtractIndex`，保留 `drawing_revisions.extracted_text` 叠加）
  - 工程链条：`go.work`、`deploy/docker/backend.Dockerfile`（`build`/`cli-dist`）、`scripts/toolchain.mjs`、`scripts/api-codegen.mjs`、`scripts/package-contract.mjs`、`.github/workflows/ci.yml`
- 外部消费方对照文档：`/Users/xiaogang/github/jacktea/gota/docs/docfabric-refactoring-spec.md`

## 非目标边界

- 本任务**不**迁移 `backend/internal/transfer`（归 `P2-T167`）。
- **不**修改 `backend/internal/core/mcp_admin.go` 的工具语义。
- **不**修改 `api/openapi.yaml`、`backend/migrations/0001..0019`、`packages/kdoc-schema/schema.json` 或前端包。
- **不**修改历史 Gate（`P0-EXIT`～`P8-EXIT`）；未经用户授权不得 push、合并 `main`、打 tag 或发布。

## 可直接复制的下一会话启动提示词

```text
请继续在 DocFabric 仓库分支 codex/kdoc-sdk-extraction 上执行 P2-T166（PR 2：独立 Go 子模块 pkg/go.mod 与工程链条适配、pkg/kdoc 迁移及 ExtractIndex / ApplyBlockOps）。

先按 AGENTS.md 分层阅读：
1. AGENTS.md、docs/README.md
2. docs/issues/registry.json 中 P2-T166 条目与 docs/issues/phase-2/P2-T166.md
3. docs/adr/ADR-081-reusable-kdoc-transfer-sdk-and-go127.md（D1、D3）、docs/design/reusable-kdoc-transfer-and-editor-sdk-spec.md（§2.3）与 docs/issues/evidence/P2-T165.md

硬性边界：
- 保留工作区已有 P2-T164/P2-T165 未提交改动（勿 reset）；
- 新建 pkg/go.mod（module github.com/jacktea/DocFabric/pkg，go 1.27.0，零 DB/S3/HTTP/coreapi 依赖），go.work 纳入 ./pkg，同步适配 deploy/docker/backend.Dockerfile、scripts/{toolchain,api-codegen,package-contract}.mjs 与 .github/workflows/ci.yml；
- 将 backend/internal/kdoc 迁入 pkg/kdoc（保留 Document = map[string]any / Block = map[string]any 载体），更新 backend/ 全部导入路径与 scripts/api-codegen.mjs 输出路径；
- 实现 pkg/kdoc/extract.go（ExtractIndex）与 pkg/kdoc/patch.go（ApplyBlockOps，自由块容器递归 + 结构壳保护与空容器拦截 + Copy-on-Write + 唯一非 inline ID + nestingIssues + NewFormal().Validate），让 backend/internal/search/text.go 改为复用 pkg/kdoc.ExtractIndex；
- 不迁移 backend/internal/transfer（归 P2-T167），不修改 mcp_admin.go 工具语义、api/openapi.yaml、backend/migrations/0001..0019 或前端包；
- 完成后实测 cd pkg && CGO_ENABLED=0 go test ./...、全仓 GOTOOLCHAIN=local 门禁、pnpm core:integration 与 Docker build/cli-dist 构建烟测；
- 按收口协议写入 docs/issues/evidence/P2-T166.md、四处同步并生成 P2-T167 交接提示词，不执行 git push / 合并 / tag / 发布。
```

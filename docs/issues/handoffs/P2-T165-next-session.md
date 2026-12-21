# P2-T165 下一会话交接提示词

- 目标任务：[`P2-T165`](../phase-2/P2-T165.md)（`Ready`，PR 1：`schema.gen.go` 职责拆分与 `backend/internal/transfer` 剥离 `coreapi` 依赖）
- 所属 Epic：[`P2-E35`](../phase-2/README.md#p2-e35)
- 当前分支与基线：`codex/kdoc-sdk-extraction`（基于 `main@586f528c` / `v1.0.12`，已完成 `P2-T164` Go `1.27.5` 升级并自审收口，未 push / 未合并 `main`）

## 进度摘要

- 已完成并收口 `P2-T164`（`Done` / `self_review_passed` 自审，证据见 [`docs/issues/evidence/P2-T164.md`](../evidence/P2-T164.md)）：
  - `.go-version` → `1.27.5`，`go.work` / `backend/go.mod` / `tools/codegen/go.mod` → `go 1.27.0`；
  - `deploy/docker/backend.Dockerfile` 两处 `golang` 基础镜像升级为 `sha256:3e9fdd830830e9c6005d172aefd8a14aa1fd193c9975c6cb244b7810173f6d1a` 并完成 `build` stage 烟测（exit `0`）；
  - `pnpm toolchain:check` / `codegen:check` / `validate-contracts` / `lint` / `test` / `build` 与 `backend` 默认 `go test ./...` / Linux `CGO_ENABLED=0 go build ./...` 全绿；
  - 已知环境限制：macOS `CGO_ENABLED=0 go test ./internal/server ./internal/worker` 受 `prometheus/client_golang` `process_collector_mem_nocgo_darwin.go` 影响缺少 `process_resident_memory_bytes`（`kdoc`/`transfer` 全包无 CGO 通过）。
- 尚未开工：`P2-T165`（`Ready`）、`P2-T166`～`P2-T168`（`Planned`）。

## 关键代码与契约锚点

- 架构决策与规格：
  - [`docs/adr/ADR-081-reusable-kdoc-transfer-sdk-and-go127.md`](../../adr/ADR-081-reusable-kdoc-transfer-sdk-and-go127.md)（D2）
  - [`docs/design/reusable-kdoc-transfer-and-editor-sdk-spec.md`](../../design/reusable-kdoc-transfer-and-editor-sdk-spec.md)（§2.2）
  - [`docs/plans/reusable-kdoc-transfer-and-editor-sdk-plan.md`](../../plans/reusable-kdoc-transfer-and-editor-sdk-plan.md)
- 代码边界：
  - `scripts/api-codegen.mjs:25-39, 235-272`（当前将 KDoc V1 + 10 份 Publication/Package Schema 混装生成进 `backend/internal/kdoc/schema.gen.go`）
  - `backend/internal/publicationcontract/`、`backend/internal/transfer/pkgschema/validator.go`（调用 `kdoc.FormalSchema(...)`）
  - `backend/internal/transfer/`（除 `source/` 外全部子包均无 PG/S3 依赖，仅强依赖 `backend/internal/coreapi` 200+ 处与 `github.com/oapi-codegen/nullable`）
  - `backend/internal/transfer/source/`、`backend/internal/core/`、`backend/internal/worker/`（边界映射落点）
- 外部消费方对照文档：`/Users/xiaogang/github/jacktea/gota/docs/docfabric-refactoring-spec.md`

## 非目标边界

- 本任务**不**创建 `pkg/go.mod`、**不**移动包路径至 `pkg/`（分别归 `P2-T166` / `P2-T167`）。
- **不**修改 `api/openapi.yaml`、`backend/migrations/0001..0019`、`packages/kdoc-schema/schema.json` 或前端包。
- **不**修改历史 Gate（`P0-EXIT`～`P8-EXIT`）；未经用户授权不得 push、合并 `main`、打 tag 或发布。

## 可直接复制的下一会话启动提示词

```text
请继续在 DocFabric 仓库分支 codex/kdoc-sdk-extraction 上执行 P2-T165（PR 1：schema.gen.go 职责拆分与 backend/internal/transfer 剥离 coreapi / oapi-codegen/nullable 反向依赖）。

先按 AGENTS.md 分层阅读：
1. AGENTS.md、docs/README.md
2. docs/issues/registry.json 中 P2-T165 条目与 docs/issues/phase-2/P2-T165.md
3. docs/adr/ADR-081-reusable-kdoc-transfer-sdk-and-go127.md（D2）、docs/design/reusable-kdoc-transfer-and-editor-sdk-spec.md（§2.2）与 docs/issues/evidence/P2-T164.md

硬性边界：
- 保留工作区已有改动（勿 reset）；不创建 pkg/go.mod 或移动包目录（归 P2-T166/P2-T167）；
- 不修改 api/openapi.yaml、backend/migrations/0001..0019、packages/kdoc-schema/schema.json 或前端包；
- 拆分 scripts/api-codegen.mjs 后，backend/internal/kdoc/schema.gen.go 仅内嵌 packages/kdoc-schema/schema.json，其余 10 份 Publication/Package Schema 迁至 backend/ 独立生成文件；
- backend/internal/transfer（除 transfer/source/）零引用 backend/internal/coreapi 与 github.com/oapi-codegen/nullable，在 backend 边界层完成领域类型 ↔ coreapi 映射；
- 完成后实测 go list 导入断言、GOTOOLCHAIN=local 下的 pnpm validate-contracts / codegen:check / lint / test / build 与 pnpm core:integration；
- 按收口协议写入 docs/issues/evidence/P2-T165.md、四处同步并生成 P2-T166 交接提示词，不执行 git push / 合并 / tag / 发布。
```

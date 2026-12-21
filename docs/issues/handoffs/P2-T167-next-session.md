# P2-T167 下一会话交接提示词

- 目标任务：[`P2-T167`](../phase-2/P2-T167.md)（`Ready`，PR 3：`pkg/transfer` 迁移、`kdoc://` Markdown 双向映射与跨平台 Typst 加固）
- 所属 Epic：[`P2-E35`](../phase-2/README.md#p2-e35)
- 当前分支与基线：`codex/kdoc-sdk-extraction`（基于 `main@586f528c` / `v1.0.12`，已完成 `P2-T164`、`P2-T165`（基线提交 `d9372c91`）及 `P2-T166` 本地提交并自审收口，未 push / 未合并 `main`）

## 进度摘要

- 已完成 `P2-T164`（`Done` / `self_review_passed` 自审，[证据](../evidence/P2-T164.md)）：全仓升级至 Go `1.27.5`（`go 1.27.0`）与 Docker 镜像 digest 同步。
- 已完成 `P2-T165`（`Done` / `self_review_passed` 自审，[证据](../evidence/P2-T165.md)）：`schema.gen.go` 拆分与 `backend/internal/transfer`（除 `source/` 外）剥离 `coreapi` / `oapi-codegen/nullable`。
- 已完成 `P2-T166`（`Done` / `self_review_passed` 自审，[证据](../evidence/P2-T166.md)）：
  - 建立纯 Go 零依赖子模块 `pkg/go.mod`（`module github.com/jacktea/DocFabric/pkg`，`go 1.27.0`），纳入 `go.work` 并在 `backend/go.mod` 添加本地 `replace`；
  - 将 `backend/internal/kdoc` 完整迁入 `pkg/kdoc`（保留 `Document = map[string]any` / `Block = map[string]any`），更新 `scripts/api-codegen.mjs` 输出为 `pkg/kdoc/schema.gen.go` 并切换 `backend/` 全部 46 个 Go 文件导入路径；
  - 适配 `deploy/docker/backend.Dockerfile`（`build`/`cli-dist`）、`scripts/toolchain.mjs`、`scripts/toolchain.test.mjs` 与 `.github/workflows/ci.yml`（缓存 `backend/go.sum`、`pkg/go.mod`、`pkg/go.sum`）；
  - 实现 `pkg/kdoc/extract.go`（`ExtractIndex` / `ExtractIndexWithOptions`）与 `pkg/kdoc/patch.go`（`ApplyBlockOps`、`NormalizeArrays`、`PatchError`），并让 `backend/internal/search/{text,chunker}.go` 复用 `pkg/kdoc`；
  - `pkg` 无 CGO / `GOWORK=off` / 纯标准库测试、根门禁、`pnpm core:integration`（`331/331` 操作、`4473` 响应、`3763` Core events）与 Docker `build`/`cli-dist` 构建烟测全通过。
- 尚未开工：`P2-T167`（`Ready`）、`P2-T168`（`Planned`）。

## 关键代码与契约锚点

- 架构决策与规格：
  - [`docs/adr/ADR-081-reusable-kdoc-transfer-sdk-and-go127.md`](../../adr/ADR-081-reusable-kdoc-transfer-sdk-and-go127.md)（D4）
  - [`docs/design/reusable-kdoc-transfer-and-editor-sdk-spec.md`](../../design/reusable-kdoc-transfer-and-editor-sdk-spec.md)（§2.4）
  - [`docs/plans/reusable-kdoc-transfer-and-editor-sdk-plan.md`](../../plans/reusable-kdoc-transfer-and-editor-sdk-plan.md)
- 代码锚点：
  - `pkg/go.mod`（当前零依赖；迁移 `transfer` 时将按需引入 `goldmark`、`x/image`、`x/text` 等纯 Go 依赖并生成 `pkg/go.sum`，严禁引入 `pgx`/`sql`/S3/HTTP/`coreapi`/`oapi-codegen/nullable`）
  - `pkg/kdoc/`（已导出 `Document`、`Block`、`NewFormal`、`ExtractIndex`、`ApplyBlockOps`、`NormalizeArrays`、`IsStructuralContainer`、`MaxStructuralNestingDepth`）
  - `backend/internal/transfer/`（`bundle.go`、`cover.go`、`import_model.go`、`nesting_normalize.go`、`resolver.go`、`types.go` 及子包 `markdown/`、`docx/`、`epub/`、`nativepkg/`、`typst/`、`nestedfixture/`、`pkgschema/`）→ 迁入 `pkg/transfer/`（`pkgschema` 服务端 Schema 胶水与 `source/` 留在 `backend/`，或按规格拆分）
  - `scripts/api-codegen.mjs`（若迁移 `pkgschema`，同步确认 `pkgschema/schema.gen.go` 归属）与 `scripts/package-contract.mjs`（同步 `validator.go` 路径）
  - `deploy/docker/backend.Dockerfile` 已使用 `COPY pkg/go.mod pkg/go.su[m] ./pkg/`，新增 `pkg/go.sum` 后自动生效
  - `.github/workflows/ci.yml` 已监听 `backend/go.sum`、`pkg/go.mod`、`pkg/go.sum`
- 外部消费方对照文档：`/Users/xiaogang/github/jacktea/gota/docs/docfabric-refactoring-spec.md`

## 非目标边界

- **不**在 Go 内置 Mermaid JS 渲染引擎（继续通过 `CollectUniqueMermaidDiagrams` + `MermaidResolver` 注入预渲染 PNG）。
- **不**修改 `api/openapi.yaml`、`backend/migrations/0001..0019`、`packages/kdoc-schema/schema.json` 或前端包。
- **不**修改 `backend/internal/core/mcp_admin.go` 的工具语义。
- **不**修改历史 Gate（`P0-EXIT`～`P8-EXIT`）；未经用户授权不得 push、合并 `main`、打 tag 或发布。

## 可直接复制的下一会话启动提示词

```text
请继续在 DocFabric 仓库分支 codex/kdoc-sdk-extraction 上执行 P2-T167（PR 3：pkg/transfer 迁移、kdoc:// Markdown 双向映射与跨平台 Typst 加固）。

先按 AGENTS.md 分层阅读：
1. AGENTS.md、docs/README.md
2. docs/issues/registry.json 中 P2-T167 条目与 docs/issues/phase-2/P2-T167.md
3. docs/adr/ADR-081-reusable-kdoc-transfer-sdk-and-go127.md（D4）、docs/design/reusable-kdoc-transfer-and-editor-sdk-spec.md（§2.4）与 docs/issues/evidence/P2-T166.md

硬性边界：
- 将纯 Go backend/internal/transfer（含 markdown/docx/epub/nativepkg/typst，保留 ExportBundle / BuildSpaceBundle / BuildSingleDocumentBundle / CollectUniqueMermaidDiagrams / MermaidResolver / DrawingResolver，不含 source/）迁入 pkg/transfer，服务端 source/ 与 pkgschema 胶水留在 backend/ 并适配 pkg/transfer；
- 确保 pkg/go.mod 零 PG/sql/S3/HTTP/coreapi/oapi-codegen/nullable 依赖（生成 pkg/go.sum 后保持 backend/ 与 pkg/ 的 go.work 和 GOWORK=off 均可构建测试）；
- 扩展 pkg/transfer/markdown：沿用 <!-- id=<block_id> --> 锚点并新增 BlockIDFilter []string；实现 [label](kdoc://doc/<doc_id>[#<block_id>]) <-> documentLink mark（自动生成唯一 occurrenceId，禁写入普通 link.attrs.href）与 ![alt](kdoc://asset/<asset_id>) <-> image block（解析端同时兼容 docfabric://asset/<asset_id>）；解析新块强制唯一 ID 分配与数组归一化；
- 加固 pkg/transfer/typst：CompilerConfig 新增 FontPaths []string（兼容 FontDir）、显式暴露 PackageCacheDir（离线 mitex 缓存），修复 sandboxEnv() 消除硬编码 Unix PATH 以兼容 macOS/Linux/Windows；
- 不在 Go 内置 Mermaid JS 引擎，不修改 api/openapi.yaml、backend/migrations/0001..0019、mcp_admin.go 语义或前端包；
- 完成后实测 cd pkg && CGO_ENABLED=0 go test ./...（含 GOWORK=off 与纯内存/临时目录 MD/DOCX -> KDoc -> DOCX/PDF/MD/EPUB/.dfpkg 闭环及 kdoc:// 往返）、全仓 GOTOOLCHAIN=local 门禁、pnpm core:integration 与 Docker build/cli-dist 构建烟测；
- 按收口协议写入 docs/issues/evidence/P2-T167.md、四处同步并生成 P2-T168 交接提示词，本地提交代码，不执行 git push / 合并 / tag / 发布。
```

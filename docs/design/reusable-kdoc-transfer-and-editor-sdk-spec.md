# 可复用 KDoc / Transfer Go 子模块与前端编辑器/Diff SDK 改造规格（`P2-E35`）

- Status: **Approved Direction（2026-12-21 立项）**
- Date: 2026-12-21
- ADR: [ADR-081](../adr/ADR-081-reusable-kdoc-transfer-sdk-and-go127.md)
- Plan: [reusable-kdoc-transfer-and-editor-sdk-plan.md](../plans/reusable-kdoc-transfer-and-editor-sdk-plan.md)
- Epic: [P2-E35](../issues/phase-2/README.md#p2-e35)
- 外部消费方对照规格：`/Users/xiaogang/github/jacktea/gota/docs/docfabric-refactoring-spec.md`

---

## 1. 目标与不变量红线

将 DocFabric 现有核心资产解耦并增强为可被外部客户端（如本地优先桌面知识库 Gota）单向复用的共享库，同时 **100% 保持 DocFabric 现有 OpenAPI `0.108.0`、数据库迁移 `0001..0019`、核心产品边界与管理端/读者端契约不变**。

### 硬性约束
1. **零基础设施污染**：`github.com/jacktea/DocFabric/pkg`（`pkg/go.mod`）严禁引入 `pgx`、`database/sql`、S3/RustFS、Meilisearch、HTTP 业务框架、`backend/internal/coreapi`、`github.com/oapi-codegen/nullable` 或组织权限模型。
2. **纯 Go 无 CGO + Go `1.27.5`**：全仓统一升级至 Go `1.27.5`（模块声明 `go 1.27.0`），`pkg` 全部包必须通过 `CGO_ENABLED=0 go test ./...`。
3. **不破既有契约与迁移**：不改写 `api/openapi.yaml`、`backend/migrations/0001..0019`、`packages/kdoc-schema/schema.json` 或历史 Gate（`P0-EXIT`～`P8-EXIT`）。
4. **产品红线保持**：`space_nodes` folder 无 ACL 继承；编校批准与线上发布分离；作者界面不暴露 AST/S3/Schema；不引入 Git/PR/CI 业务概念。

---

## 2. 分模块技术规格

### 2.1 Go 工具链升级（`P2-T164`）
- `.go-version`：`1.25.5` → `1.27.5`
- `go.work`、`backend/go.mod`、`tools/codegen/go.mod`：`go 1.25.0` → `go 1.27.0`
- `deploy/docker/backend.Dockerfile`：`build` 与 `cli-dist` 阶段 base image 升级为 `golang@sha256:3e9fdd830830e9c6005d172aefd8a14aa1fd193c9975c6cb244b7810173f6d1a`（`golang:1.27.5` multi-arch index，含 `linux/amd64` 与 `linux/arm64/v8`）。
- 重跑 `pnpm codegen` 刷新 `tools/codegen/manifest.json` 中 `tools/codegen/go.mod` 的 SHA-256，校验其余生成文件零漂移。
- 同步 `scripts/toolchain.test.mjs` 版本夹具、活跃开发文档（`docs/development/{toolchain,getting-started,cli-and-ci}.md`、`deploy/observability/README.md`）与活跃复用 E2E 脚本（`scripts/p2-t163-editorial-productivity-e2e.mjs`、`scripts/p8-t040-observability-ops-e2e.mjs` 改为读 `.go-version` 动态探测；不改历史归档脚本）。

### 2.2 Schema 拆分与 `transfer` 剥离 `coreapi`（`P2-T165`）
- 拆分 `scripts/api-codegen.mjs` 输出：
  - `kdoc/schema.gen.go` 仅内嵌 `packages/kdoc-schema/schema.json`；
  - 其余 10 份 Publication（5 份）与 Package（5 份）Schema 生成到 `backend/` 独立服务端文件，`backend/internal/publicationcontract` 与 `backend/internal/transfer/pkgschema` 切换引用服务端 Schema 注册表。
- 解除 `backend/internal/transfer`（不含 `transfer/source/`）对 `backend/internal/coreapi` 与 `github.com/oapi-codegen/nullable` 的全部引用：
  - 定义领域原生导出/导入告警、阻塞错误、图片引用、树节点、链接统计、PDF/EPUB 选项与封面模式类型；
  - 在 `backend/` 边界层（如 `backend/internal/transfer/source/`、`core/`、`worker/`）完成领域类型 ↔ `coreapi` 双向映射。

### 2.3 独立子模块 `pkg/go.mod`、`pkg/kdoc` 与工程链条适配（`P2-T166`）
- 新建 `pkg/go.mod`（`module github.com/jacktea/DocFabric/pkg`，`go 1.27.0`），`go.work` 纳入 `./pkg`。
- 同步更新工程链条：`deploy/docker/backend.Dockerfile`（`build` 与 `cli-dist` 拷贝 `go.work` + `pkg/`）、`scripts/toolchain.mjs`（覆盖 `pkg/` 的 `gofmt`/`go vet`/`go test`/`go build` 与迁移输入路径）、`scripts/api-codegen.mjs`、`scripts/package-contract.mjs`、`.github/workflows/ci.yml`（缓存 `backend/go.sum` + `pkg/go.sum`）。
- 迁移 `backend/internal/kdoc` → `pkg/kdoc`，保留 `Document = map[string]any` / `Block = map[string]any` 载体。
- 新增 `pkg/kdoc/extract.go`：`ExtractIndex(doc Document) ExtractedIndex` 输出 `PlainText`、`Blocks []ExtractedBlock`（`BlockID`/`TopLevelBlockID`/`BlockType`/`HeadingLevel`/`Text`）、`Headings []HeadingItem`、`DocLinks []DocumentLinkRef`、`AssetIDs []string`（`image` + `attachment`）与 `DrawingRefs []DrawingRef`；让 `backend/internal/search/text.go` 改为调用 `pkg/kdoc.ExtractIndex`。
- 新增 `pkg/kdoc/patch.go`：`ApplyBlockOps(doc Document, ops []BlockPatchOp, mdParser func(string) ([]Block, error)) (*PatchResult, error)`，实现 Copy-on-Write、自由块容器递归定位、结构壳节点保护与空容器拦截（返回含外层容器 ID 的自愈错误）、全局唯一非 inline 块 ID 分配、nil slice 归一化、`nestingIssues` 与 `NewFormal().Validate`。

### 2.4 `pkg/transfer` 迁移、`kdoc://` Markdown 与跨平台 Typst（`P2-T167`）
- 迁移纯 Go `backend/internal/transfer`（含 `markdown`/`docx`/`epub`/`nativepkg`/`typst`/`pkgschema`，不含 `source/`）至 `pkg/transfer`；`backend/internal/transfer/source` 保留在 `backend`。
- 保留 `ExportBundle`、`BuildSpaceBundle`、`BuildSingleDocumentBundle` 与 `Resolver`/`MermaidResolver`/`DrawingResolver`/`FuncResolver`（含 `CollectUniqueMermaidDiagrams`）；补充便捷单文档/多文档导入导出函数。
- 扩展 `pkg/transfer/markdown`：
  - 沿用 `Options{IncludeBlockIDs: true}` 输出 `<!-- id=<block_id> -->`，新增 `BlockIDFilter []string` 局部渲染；
  - 双向支持 `[label](kdoc://doc/<doc_id>[#<block_id>])` ↔ `documentLink` mark、`![alt](kdoc://asset/<asset_id>)` ↔ `image` block（解析端向后兼容 `docfabric://asset/<asset_id>`）；
  - 解析生成的新块统一执行唯一 ID 分配与数组归一化。
- 加固 `pkg/transfer/typst`：
  - `CompilerConfig` 新增 `FontPaths []string`（兼容原 `FontDir`），显式保留 `PackageCacheDir`（离线 `mitex` 包缓存）；
  - 修复 `sandboxEnv()` 按运行平台构造安全环境，消除硬编码 Unix `PATH=/usr/local/bin:/usr/bin:/bin`。

### 2.5 前端 SDK 独立打包、桌面增强与 `kdoc-diff` 合并（`P2-T168`）
- 5 个内部包（`kdoc-editor`/`kdoc-tiptap`/`kdoc-renderer`/`kdoc-markdown`/`kdoc-diff`）补齐 `"files"` 字段、预编译 CSS 至 `dist/`（展平链式 `@import` 并随包携带 KaTeX `.woff2` 字体资源）；支持私有 npm Registry 发布与 `pnpm pack:editor-sdk`（替换 `"workspace:*"` 及可选单包 `@docfabric/kdoc-editor-bundle`）。
- `@docfabric/kdoc-renderer` 与 `@docfabric/kdoc-editor` 全链路支持显式白名单 `allowLoopbackHttp?: boolean`（仅 `127.0.0.1`/`[::1]`/`localhost`）与 `allowedImageSchemes?: readonly string[]`，保持拦截 `javascript:`/`vbscript:`/`file:`。
- `KdocEditorHandle` 增加/扩展 `replaceDocument(next, { preserveSelection, addToHistory, emitUpdate })` 与 `scrollToBlock(blockId, { highlightMs })`；`KdocEditorProps` 增加 `ignoredShortcuts?: readonly string[]` 与 `onHostShortcut?: (shortcut: string, event: KeyboardEvent) => void`（覆盖 `KdocEditor.tsx` 硬编码 `Mod-k`、`extensions.ts`、`ClassicToolbar.tsx` 捕获监听）。
- `@docfabric/kdoc-diff` 增加 `mode?: "review" | "merge"`、`decisions`、`onDecisionChange` 与纯函数 `mergeKdocDiff(left, right, diffResult, decisions): KDocDocument`（输出经 KDoc V1 校验与 ID 去重）。

---

## 3. 分发与消费约定

- **Go 侧**：public 仓库标准子模块 tag `pkg/v0.x.y`（`github.com/jacktea/DocFabric/pkg`）。
- **前端侧**：优先私有 npm Registry 发布，仓库内保留 `pnpm pack:editor-sdk` 生成 `.tgz` 并在仓库外空白 Vite + React 项目验证安装与运行。

---

## 4. 非目标

- 本批次不修改 DocFabric 线上 `mcp_admin.go` 的工具语义（但为其后续切换 `pkg/kdoc.ApplyBlockOps` 做好准备）；
- 本批次不开发 `gota` 桌面客户端自身业务代码（`vault`/`webdav`/`mygo`/本地 MCP Server）；
- 本批次不新增任何数据库迁移或 OpenAPI 操作。

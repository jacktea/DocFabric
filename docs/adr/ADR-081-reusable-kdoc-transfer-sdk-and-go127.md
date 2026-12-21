# ADR-081 — 可复用 KDoc / Transfer Go 子模块与前端编辑器/Diff SDK 解耦及 Go 1.27.5 升级

- Status: **Accepted / Implemented**（2026-12-21 用户完成全部评审项确认并授权立项 `P2-E35`，分支 `codex/kdoc-sdk-extraction`，基线 `main@586f528c` / `v1.0.12`；`P2-T164`～`P2-T168` 已全部完成并标记 `Done / self_review_passed`（自审），待分支集成与发布；执行偏差：`P2-T164`/`P2-T165` 实际合入同一本地提交 `d9372c91`，未改写既有提交历史）
- Date: 2026-12-21
- Scope: `.go-version`、`go.work`、`backend/go.mod`、`tools/codegen/go.mod`、`deploy/docker/backend.Dockerfile`、`pkg/`、`backend/internal/{kdoc,transfer,search,publicationcontract}`、`scripts/{toolchain,api-codegen,package-contract}.mjs`、`.github/workflows/ci.yml`、`packages/kdoc-{editor,tiptap,renderer,markdown,diff}`
- Extends: [ADR-001](ADR-001-kdoc-stable-contract.md)（KDoc 稳定正文契约）、[ADR-054](ADR-054-console-embedding-and-deployment-packaging.md)（部署镜像与构建隔离）、[ADR-061](ADR-061-document-import-export-and-typst-publishing.md)（Typst 离线 PDF 发布与导出领域模型）、[ADR-066](ADR-066-classic-editor-embeddable-components-and-standalone-diff.md)（可嵌入编辑器与独立 Diff 组件）、[ADR-078](ADR-078-native-lossless-package-format.md)（`.dfpkg` 原生无损包格式）
- Spec: [reusable-kdoc-transfer-and-editor-sdk-spec.md](../design/reusable-kdoc-transfer-and-editor-sdk-spec.md)
- Plan: [reusable-kdoc-transfer-and-editor-sdk-plan.md](../plans/reusable-kdoc-transfer-and-editor-sdk-plan.md)
- Epic: [P2-E35](../issues/phase-2/README.md#p2-e35)（`P2-T164`～`P2-T168`）

---

## Context

外部本地优先个人知识库桌面客户端（`gota`，采用 `egoist/mygo`，Go `1.27+` 无 CGO）计划单向复用 DocFabric 的 Go 核心引擎（`kdoc` 与 `transfer`）及前端组件（`@docfabric/kdoc-editor` 与 `@docfabric/kdoc-diff`）。对照 DocFabric 代码现状与评审后，暴露出以下需要体系化治理的架构耦合与能力缺口：

1. **工具链版本分叉**：DocFabric 固定 Go `1.25.5`（`go 1.25.0`），而 `mygo` 生态与开发者本机已使用 Go `1.27.5`；统一版本可消除双工具链切换与子模块兼容成本。
2. **领域层混装与反向依赖**：
   - `backend/internal/kdoc/schema.gen.go` 由 `scripts/api-codegen.mjs` 生成，混装了 KDoc V1 与 10 份服务端 Publication / Package Schema；
   - `backend/internal/transfer`（除 `transfer/source/` 外早已零 PG/S3 依赖）仍强依赖 OpenAPI DTO 包 `backend/internal/coreapi`（200+ 处）与 `github.com/oapi-codegen/nullable`。
3. **跨文档/块级编辑与索引能力未沉淀**：纯文本提取散落在 `backend/internal/search/text.go`（无逐块 `block_id` 映射）；跨文档双链在 Markdown 转换与 `kdoc-diff` 源码视图间语法未统一（`docfabric://asset/` vs `kdoc://asset/`、缺 `kdoc://doc/` ↔ `documentLink`）；AI 块级 Patch 缺乏跨自由块容器的安全递归引擎；`transfer/typst` 仅支持单 `FontDir` 且 `sandboxEnv` 硬编码 Unix `PATH`。
4. **前端 SDK 与桌面 WebView 能力缺口**：5 个 `@docfabric/kdoc-*` 包缺少 `"files"` 字段且 CSS 导出指向 `src/` 并含链式 `@import`；`isSafeRenderImageSrc` 12 处调用写死 `{ allowRelative: true }` 会拦截 `127.0.0.1` 或自定义资产协议；`KdocEditorHandle` 缺少无保存回环与按块保选区的热更新选项以及统一快捷键透传（含硬编码 `Mod-k`）；`@docfabric/kdoc-diff` 当前仅支持只读展示，缺少块级可视化合并与 `mergeKdocDiff` 输出。
5. **工程链条硬编码 `backend/`**：引入根目录 `pkg/go.mod` 与 `go.work` 后，`backend.Dockerfile`、`scripts/toolchain.mjs`、`scripts/api-codegen.mjs`、`scripts/package-contract.mjs` 与 `.github/workflows/ci.yml` 均需同步适配。

---

## Decisions

### D1. 全仓升级至 Go `1.27.5` 并确立 `pkg` 独立子模块布局

- 根 `.go-version` 升至 `1.27.5`，`go.work`、`backend/go.mod`、`tools/codegen/go.mod` 及新建的 `pkg/go.mod` 统一声明 `go 1.27.0`；`deploy/docker/backend.Dockerfile` 两处 `golang` 基础镜像替换为官方 `golang:1.27.5` multi-arch index digest（`sha256:3e9fdd830830e9c6005d172aefd8a14aa1fd193c9975c6cb244b7810173f6d1a`）。
- DocFabric 仓库已为 public，Go 侧共享库采用独立子模块 `github.com/jacktea/DocFabric/pkg`（通过 `pkg/v0.x.y` tag 分发，零 DB/S3/HTTP/`coreapi` 依赖，保证 `CGO_ENABLED=0` 可编译测试）；本地联调可使用 `go.work`。
- 升级动作独立作为 PR 0（`P2-T164`），与解耦重构物理隔离以便精准排障。

### D2. 拆分 `schema.gen.go` 与切断 `transfer -> coreapi` 反向依赖

- `scripts/api-codegen.mjs` 拆分生成：
  - `pkg/kdoc/schema.gen.go`（先行阶段为 `backend/internal/kdoc/schema.gen.go`）**仅内嵌 `packages/kdoc-schema/schema.json`**；
  - 10 份 Publication / Package 服务端 Schema 迁入 `backend/` 独立生成文件，供 `publicationcontract` 与 `pkgschema` 调用。
- `transfer`（除 `transfer/source/`）将所有 `coreapi.*` 告警/错误/选项/引用类型与 `oapi-codegen/nullable` 替换为领域原生 Go 类型，`backend` 在边界层提供轻量适配映射；`backend/internal/transfer/source`（PG/RustFS 实现）保留在 `backend`。

### D3. `pkg/kdoc` 沿用 `map[string]any` 载体、统一块级 `ExtractIndex` 与分层 `ApplyBlockOps`

- 文档载体沿用现有 `map[string]any`（定义 `type Document = map[string]any`、`type Block = map[string]any` 别名），不强造封闭 Go struct，杜绝 `additionalProperties: false` 与 `omitempty` 导致省略字段 vs 空串语义失真。仅对提取结果与 Patch 操作使用强类型 Struct。
- 新增 `pkg/kdoc/extract.go`（`ExtractIndex`）：一次遍历输出 `PlainText`、`Blocks []ExtractedBlock`（含 `BlockID`/`TopLevelBlockID`/`BlockType`/`HeadingLevel`/`Text`）、`Headings`、`DocLinks`（源自 `documentLink` mark）、`AssetIDs`（同时涵盖 `image` 与 `attachment`）与 `DrawingRefs`；`backend/internal/search/text.go` 改为反向复用，消除重复实现。
- 新增 `pkg/kdoc/patch.go`（`ApplyBlockOps`）：采用**「自由块容器递归 + 结构壳节点保护」**分层策略：
  - 允许在 `document` 顶层与所有接受同构 `$defs/block` 数组的自由块容器（`callout`/`details`/`blockquote`/`column`/`tab`/`step`/`listItem`/`taskItem`/`tableCell`/`tableHeader`）内按 `block_id` 递归执行 `insert_after`/`insert_before`/`replace`/`delete`/`move`；
  - 保护结构壳节点（`tableRow`/`tableCell`/`tableHeader`/`tab`/`step`/`column`/`listItem`/`taskItem`），禁止用 Markdown 碎片直接增删壳节点本身，以及禁止 `delete` 使非根容器变空（违反 `minItems: 1`），均返回包含外层容器 `block_id` 的自愈错误；
  - Copy-on-Write 执行，自动分配全局唯一非 inline 块 ID、执行数组归一化（nil slice → `[]any{}`），并强制通过 `nestingIssues` 与 `NewFormal().Validate`。

### D4. `pkg/transfer` 保留多文档引擎、统一 `kdoc://` Markdown 与跨平台 Typst

- 保留 `ExportBundle`、`BuildSpaceBundle`、`BuildSingleDocumentBundle`、`Resolver`/`MermaidResolver`/`DrawingResolver`/`FuncResolver`，并将 `epub` 与 `nativepkg`（`.dfpkg`）一并保留在 `pkg/transfer`；不退化为仅单文档接口。
- Mermaid 图表在导出 PDF/DOCX 时继续通过 `CollectUniqueMermaidDiagrams` + `MermaidResolver` 注入预渲染 PNG，不在 Go 内引入 JS 引擎。
- `RenderAnnotatedMarkdown` 统一收口于 `pkg/transfer/markdown`（沿用 `Options{IncludeBlockIDs: true}` 输出 `<!-- id=... -->`，新增 `BlockIDFilter []string`），并统一实现 `kdoc://doc/<doc_id>[#<block_id>]` ↔ `documentLink` mark、`kdoc://asset/<asset_id>` ↔ `image` block 双向编解码（解析端同时兼容 `docfabric://asset/<asset_id>`）。
- `typst.CompilerConfig` 升级支持 `FontPaths []string`（兼容原 `FontDir`），显式保留 `PackageCacheDir`（离线 `mitex` 公式包缓存），并修复 `sandboxEnv()` 消除硬编码 Unix `PATH` 以兼容 macOS/Linux/Windows。

### D5. 前端 SDK 分发、桌面 WebView 适配与 `@docfabric/kdoc-diff` 块级合并

- 5 个前端包（`kdoc-editor`/`kdoc-tiptap`/`kdoc-renderer`/`kdoc-markdown`/`kdoc-diff`）补齐 `"files"` 字段与 `dist/` 预编译 CSS（展平链式 `@import` 并随包携带 KaTeX `.woff2` 字体资源）；优先发布至私有 npm Registry，同时提供 `pnpm pack:editor-sdk`（替换 `"workspace:*"` 及可选单包 `@docfabric/kdoc-editor-bundle`）作为离线/外部冒烟验证产物。
- `@docfabric/kdoc-renderer` 与 `@docfabric/kdoc-editor` 全链路支持显式图片协议白名单 `allowLoopbackHttp?: boolean`（仅 `127.0.0.1`/`[::1]`/`localhost`）与 `allowedImageSchemes?: readonly string[]`，仍严格拦截 `javascript:`/`vbscript:`/`file:`。
- `KdocEditorHandle` 新增/扩展 `replaceDocument(next, { preserveSelection, addToHistory, emitUpdate })`（`emitUpdate: false` 防止同步热更新触发保存回环，`preserveSelection` 按 `(blockId, offset, scrollTop)` 恢复）与 `scrollToBlock(blockId, { highlightMs })`；`KdocEditorProps` 新增 `ignoredShortcuts` 与 `onHostShortcut`，统一覆盖 `KdocEditor.tsx` 硬编码 `Mod-k`、`extensions.ts` 与 `ClassicToolbar.tsx` 捕获监听。
- `@docfabric/kdoc-diff` 新增 `mode?: "review" | "merge"`、逐块决策回调（`decisions`/`onDecisionChange`）与纯函数 `mergeKdocDiff(left, right, diffResult, decisions): KDocDocument`（确保合并结果通过 KDoc V1 校验与 ID 去重）。

---

## Consequences

### Positive

- **彻底理清架构分层**：切断领域转换层对 HTTP DTO 的反向依赖，清理 `schema.gen.go` 杂物箱，统一全仓 KDoc 索引提取实现，并可直接赋能 DocFabric 自身服务端 MCP 从全文覆盖升级为无损块级编辑。
- **加速生态与 `v1.2-D` SDK**：补齐前端包独立发布与块级可视化合并能力，经仓库外真实宿主验证后可直接为后续嵌入式 SDK 复用。
- **统一 Go 工具链**：本地开发与容器构建统一到 Go `1.27.5`，零额外运行基础设施。

### Trade-offs & Risks

- 新建 `pkg/go.mod` 使后端变为双模块 `go.work`，`Dockerfile`、`toolchain.mjs`、`ci.yml` 与 `api-codegen.mjs` 必须一次性同步修改，否则构建与 CI 会中断（统一收口在 `P2-T166` 验证）。
- `kdoc-diff` 从纯只读扩展为支持 `merge` 决策会增加交互状态与无障碍/焦点回归测试面（收口在 `P2-T168`）。
- 仅修改 `tools/codegen/go.mod` 的 `go 1.27.0` 仍会改变 `tools/codegen/manifest.json` 哈希，需在 `P2-T164` 重跑 `pnpm codegen` 并核对生成代码零漂移。

---

## Alternatives Considered

1. **在 `pkg/kdoc` 中强造封闭 Go struct（`*kdoc.Document` / `[]kdoc.Block`）**：否决。KDoc 严格 `additionalProperties: false` 且区分省略 vs 空串，Go `omitempty` 易造成语义失真且会大幅扩大服务端改动面。
2. **`ApplyBlockOps` 仅支持顶层块，或无差别支持全树任意节点**：否决。前者导致改 `callout`/`details` 一句话就要重写整块；后者易删空/插错 `tableRow`/`tab`/`column` 等结构壳节点。分层策略兼顾灵活性与自愈安全性。
3. **在 `pkg/kdoc` 内另写 `RenderAnnotatedMarkdown`**：否决。会与 `pkg/transfer/markdown` 形成两套序列化器产生漂移。
4. **把 `transfer` 简化为仅单文档函数并丢弃 `ExportBundle` / `epub` / `nativepkg`**：否决。破坏多文档导出（Gota `doc_export doc_ids[]`/`zip`）与 `.dfpkg` 互通能力。
5. **在 Go 侧引入无头浏览器或内置 JS 运行时渲染 Mermaid**：否决。显著膨胀体积且违背纯 Go 无 CGO 目标；复用 `CollectUniqueMermaidDiagrams` + `MermaidResolver` 交由桌面 WebView 预渲染更轻量可靠。

---

## Follow-ups

- 功能规格：[reusable-kdoc-transfer-and-editor-sdk-spec.md](../design/reusable-kdoc-transfer-and-editor-sdk-spec.md)
- 实施计划：[reusable-kdoc-transfer-and-editor-sdk-plan.md](../plans/reusable-kdoc-transfer-and-editor-sdk-plan.md)
- 任务批次：[P2-E35](../issues/phase-2/README.md#p2-e35)（`P2-T164`～`P2-T168`）

# P2-T168 下一会话交接提示词

- 目标任务：[`P2-T168`](../phase-2/P2-T168.md)（`Ready`，PR 4：前端编辑器/Diff SDK 独立打包、桌面增强与 `@docfabric/kdoc-diff` 块级可视化合并）
- 所属 Epic：[`P2-E35`](../phase-2/README.md#p2-e35)
- 当前分支与基线：`codex/kdoc-sdk-extraction`（基于 `main@586f528c` / `v1.0.12`，已完成 `P2-T164`～`P2-T167` 本地提交并自审收口，未 push / 未合并 `main`）

## 进度摘要

- 已完成 `P2-T164`（`Done` / `self_review_passed` 自审，[证据](../evidence/P2-T164.md)）：全仓升级至 Go `1.27.5`（`go 1.27.0`）与 Docker 镜像 digest 同步。
- 已完成 `P2-T165`（`Done` / `self_review_passed` 自审，[证据](../evidence/P2-T165.md)）：`schema.gen.go` 拆分与 `transfer`（除 `source/` 外）剥离 `coreapi` / `oapi-codegen/nullable`。
- 已完成 `P2-T166`（`Done` / `self_review_passed` 自审，[证据](../evidence/P2-T166.md)）：独立纯 Go 子模块 `pkg/go.mod`、`pkg/kdoc` 迁移、`ExtractIndex` / `ApplyBlockOps` 与工程链条适配。
- 已完成 `P2-T167`（`Done` / `self_review_passed` 自审，[证据](../evidence/P2-T167.md)）：
  - 将纯 Go `backend/internal/transfer/`（含 `docx`/`epub`/`markdown`/`nativepkg`/`nestedfixture`/`pkgschema`/`typst`，保留 `ExportBundle`、`BuildSpaceBundle`、`BuildSingleDocumentBundle`、`CollectUniqueMermaidDiagrams`、`MermaidResolver`、`DrawingResolver`）完整迁入 `pkg/transfer/`；`backend/internal/transfer/source/` 与 `backend/cmd/pkgvalidate/main.go` 保留在 `backend/`；
  - 消除 `pkg/transfer/import_model.go` 的 `net/http` 依赖（纯魔数嗅探），生成 `pkg/go.sum`（依赖版本与仓库锁一致，零 PG/sql/S3/HTTP/`coreapi`/`oapi-codegen`/`nullable`，`backend/go.sum` 零漂移）；
  - 同步 `scripts/api-codegen.mjs` 与 `scripts/package-contract.mjs` 指向 `pkg/transfer/pkgschema/`；
  - 扩展 `pkg/transfer/markdown`：全块类型 `<!-- id=<block_id> -->` 锚点、`BlockIDFilter []string`、`UseKDocURIs`、`RenderKDoc`、`RenderAnnotatedMarkdown`、`ParseBlocks`、`[label](kdoc://doc/<doc_id>[#<block_id>])` ↔ `documentLink` mark（唯一连续 `occurrenceId`，禁写入普通 `link.attrs.href`）与 `![alt](kdoc://asset/<asset_id>)` ↔ `image` block（解析端兼容 `docfabric://asset/<asset_id>`）；
  - 加固 `pkg/transfer/typst`：`FontPaths []string`（兼容 `FontDir`）、显式 `PackageCacheDir`、跨平台 `sandboxEnvForOS`（消除硬编码 Unix `PATH`）与 Windows stderr 路径解析；
  - `pkg` 双模式（`go.work` + `GOWORK=off`）无 CGO 测试（含 `pipeline_e2e_test.go` 全格式闭环）、全仓根门禁、`pnpm core:integration`（`331/331` 操作、`4473` 响应、`3766` Core events）与 Docker `build`/`cli-dist` 烟测全通过。
- 尚未开工：`P2-T168`（`Ready`，`P2-E35` 最后一个任务）。

## 关键代码与契约锚点

- 架构决策与规格：
  - [`docs/adr/ADR-081-reusable-kdoc-transfer-sdk-and-go127.md`](../../adr/ADR-081-reusable-kdoc-transfer-sdk-and-go127.md)（D5）
  - [`docs/design/reusable-kdoc-transfer-and-editor-sdk-spec.md`](../../design/reusable-kdoc-transfer-and-editor-sdk-spec.md)（§2.5、§3）
  - [`docs/plans/reusable-kdoc-transfer-and-editor-sdk-plan.md`](../../plans/reusable-kdoc-transfer-and-editor-sdk-plan.md)
- 前端目标包（5 个）：
  - `packages/kdoc-editor/`（`KdocEditor.tsx`、`ClassicToolbar.tsx`、CSS 导出、`"files"`）
  - `packages/kdoc-tiptap/`（`extensions.ts`、CSS 导出、`"files"`）
  - `packages/kdoc-renderer/`（`isSafeExternalImageSrc` / `isSafeRenderImageSrc` / `KdocResourceAdapter`、KaTeX `.woff2` 字体资源、CSS 导出、`"files"`）
  - `packages/kdoc-markdown/`（`"files"`、构建产物与 exports 核对）
  - `packages/kdoc-diff/`（`mode?: "review" | "merge"`、`decisions`、`onDecisionChange`、`mergeKdocDiff`、CSS 导出、`"files"`）
- 打包脚本（planned）：`scripts/pack-editor-sdk.mjs`（配合根 `package.json` `pack:editor-sdk`，替换 `"workspace:*"` 及可选单包 `@docfabric/kdoc-editor-bundle`）
- 外部消费方对照文档：`/Users/xiaogang/github/jacktea/gota/docs/docfabric-refactoring-spec.md`

## 非目标边界

- **不**改动 `apps/admin-web` 既有业务交互默认行为（`kdoc-diff` 默认 `mode="review"`、`KdocEditor` 默认不启用 loopback / 自定义协议）。
- **不**修改 Go 后端（`pkg/`、`backend/`）、`api/openapi.yaml`、`backend/migrations/0001..0019` 或 `packages/kdoc-schema/schema.json`。
- **不**修改历史 Gate（`P0-EXIT`～`P8-EXIT`）；未经用户授权不得 `git push`、合并 `main`、打 tag、发布 npm 或发布 `pkg/v0.x.y`。

## 可直接复制的下一会话启动提示词

```text
请继续在 DocFabric 仓库分支 codex/kdoc-sdk-extraction 上执行 P2-T168（PR 4：前端编辑器/Diff SDK 独立打包、桌面增强与 @docfabric/kdoc-diff 块级可视化合并）。

先按 AGENTS.md 分层阅读：
1. AGENTS.md、docs/README.md
2. docs/issues/registry.json 中 P2-T168 条目与 docs/issues/phase-2/P2-T168.md
3. docs/adr/ADR-081-reusable-kdoc-transfer-sdk-and-go127.md（D5）、docs/design/reusable-kdoc-transfer-and-editor-sdk-spec.md（§2.5、§3）与 docs/issues/evidence/P2-T167.md

硬性边界：
- 为 packages/kdoc-{editor,tiptap,renderer,markdown,diff} 补齐 "files" 字段与 dist/ 预编译 CSS（展平链式 @import 并随包携带 KaTeX .woff2 字体资源）；新增 scripts/pack-editor-sdk.mjs 与 pnpm pack:editor-sdk（替换 "workspace:*"，生成离线 .tgz，支持可选单包 @docfabric/kdoc-editor-bundle）；
- 在 @docfabric/kdoc-renderer 与 @docfabric/kdoc-editor 全链路支持 allowLoopbackHttp?: boolean（仅 127.0.0.1/[::1]/localhost）与 allowedImageSchemes?: readonly string[]，替换 12 处写死 { allowRelative: true } 调用点，保持严格拦截 javascript:/vbscript:/file:；
- 扩展 KdocEditorHandle / KdocEditorProps：replaceDocument(next, { preserveSelection, addToHistory, emitUpdate })（emitUpdate: false 防回环、preserveSelection 按 (blockId, offset, scrollTop) 恢复、addToHistory: true 可 Cmd+Z 回退）、scrollToBlock(blockId, { highlightMs })、ignoredShortcuts 与 onHostShortcut（覆盖 KdocEditor.tsx 硬编码 Mod-k、extensions.ts 与 ClassicToolbar.tsx 捕获监听）；
- 扩展 @docfabric/kdoc-diff：mode?: "review" | "merge"、decisions、onDecisionChange 与纯函数 mergeKdocDiff(left, right, diffResult, decisions): KDocDocument（通过 KDoc V1 校验与 ID 去重）；
- 不改动 apps/admin-web 默认交互行为，不修改 Go 后端、OpenAPI 或数据库迁移；
- 完成后实测 5 个包单测、根 pnpm lint && pnpm test && pnpm build，并在仓库外空白 Vite + React 项目安装打包产物实测零报错渲染 KdocEditor 与 KdocDiffView（含样式、KaTeX 字体与 Playwright 浏览器核验）；
- 按收口协议写入 docs/issues/evidence/P2-T168.md、四处同步并因 P2-E35 收口生成 docs/issues/handoffs/P2-E35-closeout-next-session.md，本地提交代码，不执行 git push / 合并 / tag / 发布。
```

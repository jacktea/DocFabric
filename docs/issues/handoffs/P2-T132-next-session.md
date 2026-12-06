# Next Session Handoff — P2-T132（`P2-E29` 传统富文本、可嵌入组件与独立对比首项任务）

- Created: 2026-12-07
- Target Issue: [`P2-T132`](../phase-2/P2-T132.md)（Phase 2 / `P2-E29`，当前状态 **`Ready`**，待用户明确授权启动）
- Development Branch: `codex/embeddable-editor-and-diff`（基于已合入 `P2-E28` 的 `main@d8c90bfc` / `v1.0.2` 新建）
- Upstream Baseline: `P2-E28`（`P2-T127`～`P2-T131`）全部 Done / `self_review_passed`；OpenAPI `0.95.0`（266 操作）、数据库迁移 `0002`（140 表 / 42 `z_core_change`）。

## 1. 当前进度摘要

- 已通过 `/grill-me` 完成 7 项架构与产品边界拍板：
  1. React 核心 + 框架无关 `mount` + Shadow DOM Web Component 三位一体，样式自包含不强依赖宿主 Tailwind/`@docfabric/ui`；
  2. 独立拆包 `@docfabric/kdoc-diff`（零 Tiptap 编辑运行时、零 `@docfabric/ui` 强依赖），全能力外部可用；
  3. 传统富文本模式（顶部固定工具栏 + `classic-standard` / `classic-full` 预设 + `variant="block" | "classic"` 切换）；
  4. KDoc V1 JSON 为内核权威格式，完整 HTML↔KDoc 双向编解码器 + 结构化 `KdocHtmlImportWarning` 降级回填（严禁持久化 raw HTML）；
  5. 统一 `KdocResourceAdapter` + 三类内置策略（宿主上传 / 外部 URL / Base64 内联），DocFabric Core 继续强制 `assetId` 不放松；
  6. `@docfabric/kdoc-diff` 原生支持 `kdoc` / `tiptap` / `html` 双边输入与统一资源适配器；
  7. 零 OpenAPI / 零数据库迁移变更，`admin-web` 回接全部 6 处对比入口与双模式编辑切换。
- 已在新分支 `codex/embeddable-editor-and-diff` 落盘 **`P2-E29`（`P2-T132`～`P2-T137`）** 全套立项文档（零业务代码、零契约、零迁移变更）：
  - [ADR-066](../../adr/ADR-066-classic-editor-embeddable-components-and-standalone-diff.md)（Accepted）
  - [功能规格](../../design/embeddable-editor-and-standalone-diff-spec.md)
  - [实施计划](../../plans/embeddable-editor-and-diff-plan.md)
  - 六项 execution 级 Issue：`P2-T132`（`Ready`）、`P2-T133`～`P2-T137`（`Planned`）。

## 2. 本项（`P2-T132`）代码与契约锚点

- 底层共享渲染与协议：`packages/kdoc-renderer/src/render.ts`、`packages/kdoc-renderer/src/context.ts`、`packages/kdoc-renderer/src/index.ts`
- 既有粘贴解析与服务接口参考：`packages/kdoc-editor/src/core/clipboardPaste.ts`、`packages/kdoc-editor/src/core/services.ts`、`packages/kdoc-editor/src/core/imageDisplay.ts`、`packages/kdoc-editor/src/core/imageNodeView.ts`、`packages/kdoc-editor/src/core/imageUpload.ts`
- 既有嵌套语义规则：`packages/kdoc-tiptap/src/nesting.mjs`、`packages/kdoc-editor/src/core/nestingPolicy.ts`
- 只读不动的核心契约（用于负例断言）：`packages/kdoc-schema/schema.json`、`scripts/kdoc-validator.mjs`、`backend/internal/kdoc/kdoc.go`

## 3. 核心规则与非目标边界

- **严格无环依赖**：本项落地的 HTML↔KDoc 双向编解码器与 `KdocResourceAdapter` 必须零 React、零 `@tiptap/react`/`@tiptap/pm` 编辑运行时，以便 `P2-T133` 独立包 `@docfabric/kdoc-diff` 与 `P2-T134`/`P2-T135` 的 `@docfabric/kdoc-editor` 共同消费而不形成循环依赖。
- **双轨图片安全红线**：
  - 严禁修改 `packages/kdoc-schema/schema.json`、`scripts/kdoc-validator.mjs` 或 `backend/internal/kdoc/kdoc.go` 放宽 `assetId` 必填；
  - `createInlineBase64ResourceAdapter` 仅允许光栅 MIME（`png/jpeg/gif/webp/avif`）、默认上限 `2 MiB`、默认拒绝 `image/svg+xml`；
  - `createExternalUrlResourceAdapter` 拒绝 `javascript:`、`vbscript:`、`file:` 等非法协议。
- **非目标**：本任务不创建 `packages/kdoc-diff`（归 `P2-T133`）、不实现 `ClassicToolbar` / Web Component（归 `P2-T134`～`P2-T135`）、不改 `apps/admin-web` 页面（归 `P2-T136`）。
- Go 命令执行约定：`PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH" GOTOOLCHAIN=local`。

## 4. 下一会话可直接复制使用的启动提示词

```text
请按 AGENTS.md 与 docs/README.md 的分层阅读协议，在分支 codex/embeddable-editor-and-diff 上认领并完成 P2-T132（HTML↔KDoc 双向编解码器与统一 KdocResourceAdapter 外部资源底座）。

参考起点：
- 交接文件：docs/issues/handoffs/P2-T132-next-session.md
- 目标 Issue：docs/issues/phase-2/P2-T132.md
- 架构与规格：docs/adr/ADR-066-classic-editor-embeddable-components-and-standalone-diff.md §D3/§D4、docs/design/embeddable-editor-and-standalone-diff-spec.md §3/§4、docs/plans/embeddable-editor-and-diff-plan.md

执行要求：
1. 确认当前处于特性分支 codex/embeddable-editor-and-diff，保留全部已有交付，不要 push。
2. 落地零 React、零 Tiptap 编辑运行时的共享模块：
   - 整篇 HTML → KDoc 封闭 Schema 解析器 htmlToKdoc（安全清洗、稳定 blockId、P2-E28 嵌套归一化与结构化 KdocHtmlImportWarning 降级告警）；
   - KDoc → HTML 序列化器 kdocToHtml / kdocToHtmlAsync（复用 @docfabric/kdoc-renderer 与 KdocResourceAdapter）；
   - 统一 KdocResourceAdapter 接口、createHostUploadResourceAdapter（含 createResourceAdapterFromPreviewHost 桥接）、createExternalUrlResourceAdapter、createInlineBase64ResourceAdapter 与双轨图片引用适配（asset-only 默认不变，external-allowed 支持外部安全 src）。
3. 严禁修改 packages/kdoc-schema/schema.json、OpenAPI、Go 后端或数据库迁移，并新增负例测试验证 DocFabric Core 仍拒绝无 assetId 的纯 src 图片。
4. 补齐双向往返、XSS 剥离、降级告警、嵌套展平与三策略图片单测；运行根级 validate-contracts / codegen:check / lint / test / build 全部 exit 0；完成自审复核，更新 P2-T132 Execution Record、evidence/P2-T132.md、registry.json、STATUS.md 快照，将 P2-T133 标为 Ready 并生成 docs/issues/handoffs/P2-T133-next-session.md（不自动开工 P2-T133）。
```

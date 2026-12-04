# Next Session Handoff — P2-T125（画板导出导入、搜索索引、AI 保护与孤儿版本清理）

- 交接生成时间：2026-12-04
- 当前分支：`codex/drawing-board-block`
- 前置完成任务：[`P2-T121`](../phase-2/P2-T121.md)、[`P2-T122`](../phase-2/P2-T122.md)、[`P2-T123`](../phase-2/P2-T123.md)、[`P2-T124`](../phase-2/P2-T124.md)（已于 2026-12-04 标记 `Done` / `self_review_passed`，证据见 [`P2-T124.md`](../evidence/P2-T124.md)）
- 下一可执行任务：[`P2-T125`](../phase-2/P2-T125.md)（当前保持 `Planned`，等待用户授权启动）

## 1. 当前进度摘要

- **前端编辑与消费闭环已完成（`P2-T124`）**：
  - `@docfabric/kdoc-renderer` 已支持 `resolveDrawing(blockId, attrs)` 与 `<figure class="kdoc-drawing"><div class="kdoc-drawing-surface"><img ...>` 隔离渲染（含暗黑模式 `#f8fafc` 托底与缺失降级占位）；
  - `@docfabric/kdoc-editor` 已落地 `KdocDrawingService`、`DrawingBlockNodeView`（零 `@drawing-board/designer`）、`FAQ_ANSWER_RESTRICTION`、`/drawing` / 加号菜单（先开 Modal 后插入，无空壳块）、对齐/宽幅调整、整块批注、`KdocDiffView` 新旧版本 SVG 并排对比、Markdown 序列化与 Snippet 副本降级；
  - `apps/admin-web` 已落地 `drawingService.ts`、`DrawingBoardModal.tsx`（动态懒加载 `@drawing-board/designer`、动态 PNG scale 夹取、未保存离开确认、`Esc` 焦点恢复）与共享 `useDrawingEditorHost`，接入 Document / Snippet / FAQ 编辑器、`RevisionReview` 与站点预览；
  - `apps/site-renderer` 已完成 Manifest V3 `drawings[]` 解析校验、公开/受限/SSG `resolveDrawing` 路径映射与 `.kdoc-drawing` Lightbox 放大，确认零 `@drawing-board/designer` 打包残留。
- **后端基础设施（`P2-T122` / `P2-T123`）已就绪**：
  - Core 与 Worker 已有 `drawings` / `drawing_revisions` / `drawing_content_references` 与 RustFS `drawings/<projectId>/<drawingId>/v<n>.{schema.json,svg,png}` 三产物存储，服务端创建时已提取 `extracted_text` 并支持 Publication V3 `drawings[]` / `bindings.drawings[]`。

## 2. 关键代码与契约锚点

- 导出与导入链路（需补齐 `drawingBlock` 支持）：
  - [`backend/internal/transfer/`](../../../backend/internal/transfer/)（检查 `resolver.go` / `source/resolver.go`、`typst/generator.go`、`docx/writer.go`、`epub/writer.go` & `epub/xhtml.go`、`markdown/export.go` & `markdown/parse.go`）
  - [`backend/internal/core/transfer_assets.go`](../../../backend/internal/core/transfer_assets.go) 与 [`backend/internal/worker/transfer_import_jobs.go`](../../../backend/internal/worker/transfer_import_jobs.go)（Space Markdown ZIP 成对导出 `.svg` + `.drawing.json` 与导入新 Space 后原子新建 `drawingId` v1 重建 `drawingBlock`）
- 搜索索引与 AI 保护：
  - [`backend/internal/search/`](../../../backend/internal/search/)（将 `drawingBlock.title` 与对应 `drawing_revisions.extracted_text` 纳入纯文本检索，同时确保管理端与读者端搜索隔离边界不变）
  - [`backend/internal/ai/`](../../../backend/internal/ai/)（检查 `kdoc_translate.go`、`kdoc_conv.go`、`kdoc_stream.go`、`cross_entity.go`，将 `drawingBlock` 列为受保护非文本块，翻译原样透传 `(drawingId, version)`，不向模型暴露原始图元坐标 JSON）
- 孤儿版本清理：
  - [`backend/internal/worker/`](../../../backend/internal/worker/)（参考 [`asset_cleanup.go`](../../../backend/internal/worker/asset_cleanup.go)，扫描引用计数 `0` 且超 24h 保护期的 `drawing_revisions`，清理 RustFS 三产物与数据库行，并在无保留版本时安全回收父 `drawings` 行）
- 规格依据：[`ADR-064`](../../adr/ADR-064-drawing-board-block.md) §D1/§D5、[`drawing-board-block-spec.md`](../../design/drawing-board-block-spec.md) §2/§6

## 3. 非目标与重要约束

- 不在 `P2-T125` 中修改前端 UI 交互（已在 `P2-T124` 收口），也不执行跨容器浏览器联合验收（归 [`P2-T126`](../phase-2/P2-T126.md)）。
- 导出 PDF/DOCX/EPUB/Markdown 禁止引入外部网络拉取 SVG 或内嵌 `@drawing-board/designer`；Space ZIP 导入重建画板必须在同一项目写授权与安全校验（`4 MiB` schema/svg、`8 MiB` png、`svgDetected` XML/CSS 扫描）下执行。
- Go 工具链命令需显式指定仓库约束版本：`PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH" GOTOOLCHAIN=local`。

## 4. 下一会话启动提示词（可直接复制）

```text
请严格遵守 AGENTS.md 与 docs/README.md 的分层阅读协议，按 L0→L2 顺序加载：
1. docs/issues/registry.json（确认 P2-T121～P2-T124 为 Done，P2-T125 与 P2-T126 状态）
2. docs/issues/phase-2/P2-T125.md、docs/issues/handoffs/P2-T125-next-session.md 与 docs/issues/phase-2/README.md#p2-e27
3. docs/adr/ADR-064-drawing-board-block.md（§D1、§D5）与 docs/design/drawing-board-block-spec.md（§2、§6）

请在当前分支 `codex/drawing-board-block` 上开始执行 P2-T125（画板导出导入、搜索索引、AI 保护与孤儿版本清理）：
1. 在 `backend/internal/transfer/` 实现画板解析与导出：Typst PDF（矢量 `.svg` 嵌入 / `.png` 回退 / 缺失安全占位）、OOXML `.docx`（预生成 `.png` 嵌入）、EPUB 与单篇 Markdown 导出，以及 Space Markdown ZIP 成对 `.svg` + `.drawing.json` 导出与导入重建（配合 `backend/internal/core/transfer_assets.go` 与 `backend/internal/worker/transfer_import_jobs.go`）；
2. 在 `backend/internal/search/` 将 `drawingBlock.title` 与对应 `drawing_revisions.extracted_text` 纳入搜索文本索引，并在 `backend/internal/ai/`（`kdoc_translate.go`、`kdoc_conv.go`、`kdoc_stream.go`、`cross_entity.go`）将 `drawingBlock` 列为受保护非文本块，翻译保持 `(drawingId, version)` 完整透传且不泄露图元坐标 JSON；
3. 在 `backend/internal/worker/` 新增 24 小时保护期零引用孤儿画板版本清理任务（同步删除 RustFS `schema.json`/`svg`/`png` 三产物与孤儿行），并补充单元/集成测试；
4. 使用 `PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH" GOTOOLCHAIN=local` 运行 `go test -v ./internal/transfer/... ./internal/search/... ./internal/ai/... ./internal/worker/...`（cwd `backend`）、`pnpm worker:smoke && pnpm core:integration` 及根 `pnpm validate-contracts && pnpm codegen:check && pnpm lint && pnpm test && pnpm build` 全部 exit 0，留存 `docs/issues/evidence/P2-T125.md` 与 `docs/issues/handoffs/P2-T126-next-session.md`，自审收口 `P2-T125` 并提交本次任务代码。
```

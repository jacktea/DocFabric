# Next Session Handoff — P2-T124（共享渲染、`kdoc-editor` 画板节点与 Admin/Reader 全链路集成）

- 交接生成时间：2026-12-04
- 当前分支：`codex/drawing-board-block`
- 前置完成任务：[`P2-T121`](../phase-2/P2-T121.md)（Vendored `@drawing-board/designer@0.2.0` 与 Vite 8 / `/admin/` DedicatedWorker 冒烟）、[`P2-T122`](../phase-2/P2-T122.md)（契约与 `0002_drawings.sql`）、[`P2-T123`](../phase-2/P2-T123.md)（已于 2026-12-04 标记 `Done` / `self_review_passed`，证据见 [`P2-T123.md`](../evidence/P2-T123.md)）
- 下一可执行任务：[`P2-T124`](../phase-2/P2-T124.md)（当前状态 `Ready`，等待用户授权启动）

## 1. 当前进度摘要

- **后端闭环已就绪**：
  - `backend/internal/core/drawings.go` 已完整实现 `createProjectDrawing`、`createDrawingRevision`、`getDrawingRevision`、`getDrawingRevisionSvg`（`Content-Type: image/svg+xml`、`X-Content-Type-Options: nosniff`、`Content-Security-Policy: sandbox`、`Cache-Control: private, max-age=31536000, immutable`）、`getDrawingRevisionSchema`；
  - `backend/internal/core/publications.go` 与 `backend/internal/worker/publication_builds.go` 已支持 Document / 已展开 `snippetRef` / FAQ 内 `drawingBlock` 的精确 `(drawingId, version)` 冻结打包（`assets/drawings/<drawingId>-v<version>.svg`）及缺失/跨项目告警跳过；
  - `pnpm core:integration` 已清除全部 5 条 `runtimePendingOperations` 豁免，达到 `266 / 266` OpenAPI 0.95.0 操作 100% 真实 HTTP 抓包覆盖。
- **契约与前端基础依赖已就绪**：
  - `@docfabric/core-client`（`0.95.0`）、`@docfabric/kdoc-schema`、`@docfabric/kdoc-tiptap` 均已包含 `drawingBlock` 与 5 个画板操作类型；
  - `@drawing-board/designer@0.2.0` 已通过 Vendored Tarball 仅挂载于 `apps/admin-web`。

## 2. 关键代码与契约锚点

- 共享渲染与编辑器内核（**严禁引入 `@drawing-board/designer` 依赖**）：
  - [`packages/kdoc-renderer/src/`](../../../packages/kdoc-renderer/src/)（`context.ts` 新增 `resolveDrawing`、`render.ts` / `labels.ts` 渲染 `<figure class="kdoc-drawing"><div class="kdoc-drawing-surface"><img ... /></div></figure>`、`styles.css` 暗黑模式浅色纸面托底）
  - [`packages/kdoc-editor/src/core/`](../../../packages/kdoc-editor/src/core/)（`services.ts` 定义 `KdocDrawingService`、`extensions.ts` 含 `FAQ_ANSWER_RESTRICTION`、`drawingNodeView.ts`、`blockInsert.ts`、`slashMenu.ts`、`blockMenu.ts`、`annotationAnchor.ts`、`diff.ts`、`diffRender.ts`、`kdocToMarkdown.ts`、`snippetCopy.ts`）
  - [`apps/admin-web/scripts/check-ui-boundaries.mjs`](../../../apps/admin-web/scripts/check-ui-boundaries.mjs)（`CONTENTEDITABLE_WHITELIST` 登记 `drawingNodeView.ts`）
- 管理端工作台与三端接入：
  - [`packages/ui/src/components/icon.tsx`](../../../packages/ui/src/components/icon.tsx)
  - [`apps/admin-web/src/services/drawingService.ts`](../../../apps/admin-web/src/services/drawingService.ts)（接入 `@docfabric/core-client` 0.95.0 + `?demo=fixture`）
  - [`apps/admin-web/src/components/editor/DrawingBoardModal.tsx`](../../../apps/admin-web/src/components/editor/DrawingBoardModal.tsx)（基于 `@docfabric/ui` Dialog 原语，动态 `await import("@drawing-board/designer")`，登记 [`docs/design/admin-ui-migration-inventory.json`](../../../docs/design/admin-ui-migration-inventory.json)）
  - 接入 `DocumentEditor.tsx`、`SnippetEditorView.tsx`、`FaqEditorView.tsx`、`RevisionReview.tsx`、`PreviewReader.tsx`、`previewHost.ts`
- 读者端静态消费（**零 `@drawing-board/designer`、零 Core API**）：
  - [`apps/site-renderer/src/lib/loader.ts`](../../../apps/site-renderer/src/lib/loader.ts) 与页面渲染（解析 Manifest V3 `drawings[]`，注入 `resolveDrawing` 映射 `/_pub/.../assets/drawings/...`、受限站鉴权路由或 SSG 相对路径，接入图片 Lightbox）

## 3. 非目标与重要约束

- 不在 `P2-T124` 中改动后端 Go 导出/导入/搜索/AI/清理代码（归 `P2-T125`），也不执行隔离容器全栈联调验收（归 `P2-T126`）。
- 严格遵守零内联 SVG 原则：全部只读展示端必须通过 `<img src="..." alt="..." />` 渲染画板 SVG，严禁 `innerHTML` 注入；暗黑模式通过 `.kdoc-drawing-surface` 浅色卡片托底保证对比度。
- `@docfabric/kdoc-renderer`、`@docfabric/kdoc-editor` 与 `@docfabric/site-renderer` 的 `package.json` 与打包产物必须零 `@drawing-board/designer` 引用；`DrawingBoardModal.tsx` 同步亮/暗主题并注入 `modelElements = []`、裁剪非一期功能，且确保含未保存更改关闭确认、`Esc` 与关闭后焦点恢复、无空壳脏块。

## 4. 下一会话启动提示词（可直接复制）

```text
请严格遵守 AGENTS.md 与 docs/README.md 的分层阅读协议，按 L0→L2 顺序加载：
1. docs/issues/registry.json（确认 P2-T121～P2-T123 为 Done，P2-T124 为 Ready，P2-T125～P2-T126 为 Planned）
2. docs/issues/phase-2/P2-T124.md、docs/issues/handoffs/P2-T124-next-session.md 与 docs/issues/phase-2/README.md#p2-e27
3. docs/adr/ADR-064-drawing-board-block.md（§D2、§D3、§D4）、docs/design/drawing-board-block-spec.md（§4、§5、§6、§7）与 docs/design/STATE-ACCEPTANCE-MATRIX.md

请在当前分支 `codex/drawing-board-block` 上开始执行 P2-T124（共享渲染、`kdoc-editor` 画板节点与 Admin/Reader 全链路集成）：
1. 在 `packages/kdoc-renderer` 新增 `resolveDrawing(blockId, attrs)` 与 `case "drawingBlock"`（`<figure class="kdoc-drawing"><div class="kdoc-drawing-surface"><img ...>`、暗黑模式浅色托底、缺失降级占位）；
2. 在 `packages/kdoc-editor`（零 `@drawing-board/designer` 依赖）新增 `KdocDrawingService`、`drawingNodeView.ts`（并登记至 `apps/admin-web/scripts/check-ui-boundaries.mjs`）、`FAQ_ANSWER_RESTRICTION` 与 `slashMenu`/`blockInsert`/`blockMenu`/`annotationAnchor`/`diff`/`diffRender`/`kdocToMarkdown`/`snippetCopy` 联动；
3. 在 `packages/ui` 与 `apps/admin-web` 实现 `drawingService.ts`、`DrawingBoardModal.tsx`（动态懒加载 `@drawing-board/designer`、动态夹取 PNG scale、未保存离开确认、`Esc` 焦点恢复，并登记 `docs/design/admin-ui-migration-inventory.json`）与共享 `useDrawingEditorHost`，统一接入 Document / Snippet / FAQ 编辑器、RevisionReview、PreviewReader 与 previewHost；
4. 在 `apps/site-renderer` 实现 Manifest V3 `drawings[]` 加载、`resolveDrawing` 路径映射（公开/受限/SSG）与 Lightbox 放大查看，确认打包产物零 `@drawing-board/designer`；
5. 运行 `pnpm --filter @docfabric/kdoc-renderer test`、`pnpm --filter @docfabric/kdoc-editor test`、`pnpm --filter @docfabric/admin-web lint && pnpm --filter @docfabric/admin-web test`、`pnpm --filter @docfabric/site-renderer test && pnpm --filter @docfabric/site-renderer build` 及根 `pnpm lint && pnpm test && pnpm build` 全部 exit 0，留存 `docs/issues/evidence/P2-T124.md` 与 `docs/issues/handoffs/P2-T125-next-session.md`，自审收口 `P2-T124` 并提交本次任务代码。
```

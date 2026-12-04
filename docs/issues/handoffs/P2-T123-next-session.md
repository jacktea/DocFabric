# Next Session Handoff — P2-T123（Core 画板运行时 API、RustFS 三产物原子落盘与 Publication 冻结构建）

- 交接生成时间：2026-12-04
- 当前分支：`codex/drawing-board-block`
- 前置完成任务：[`P2-T122`](../phase-2/P2-T122.md)（已于 2026-12-04 标记 `Done` / `self_review_passed`，证据见 [`P2-T122.md`](../evidence/P2-T122.md)）
- 下一可执行任务：[`P2-T123`](../phase-2/P2-T123.md)（当前状态 `Ready`，等待用户授权启动）

## 1. 当前进度摘要

- `P2-T121`（Vendored 私有包 `@drawing-board/designer@0.2.0` 与 Vite/Docker 接线）与 `P2-T122`（KDoc `drawingBlock` / Publication V3 `drawings[]` / OpenAPI `0.95.0` / PostgreSQL 前向迁移 `0002_drawings.sql` / Core `501` 路由存根）均已收口。
- 数据库现为 `2` 个迁移（`0001_core.sql` + `0002_drawings.sql`）/ `140` 张 public 表 / `42` 个 `z_core_change` 触发器；OpenAPI 现为 `0.95.0` / `266` 操作；`scripts/core-integration.mjs` 中 `runtimePendingOperations` 仅豁免本次新增的 5 个 `Drawings` 操作。

## 2. 关键代码与契约锚点

- OpenAPI 契约与生成接口：
  - [`api/openapi.yaml`](../../../api/openapi.yaml)（`0.95.0`：`createProjectDrawing`、`createDrawingRevision`、`getDrawingRevision`、`getDrawingRevisionSvg`、`getDrawingRevisionSchema`；`DRAWING_SCHEMA_INVALID`、`DRAWING_SVG_UNSAFE`、`DRAWING_PAYLOAD_TOO_LARGE`）
  - [`backend/internal/coreapi/api.gen.go`](../../../backend/internal/coreapi/api.gen.go)（对应 5 个 strict server request/response 类型）
  - [`packages/publication-schema/schema-v3.json`](../../../packages/publication-schema/schema-v3.json) 与 [`packages/publication-schema/faq-payload-v3.schema.json`](../../../packages/publication-schema/faq-payload-v3.schema.json)（`bindings.drawings[]` 与顶层 `drawings[]`）
- 数据库表结构与守卫：
  - [`backend/migrations/0002_drawings.sql`](../../../backend/migrations/0002_drawings.sql)（`drawings`、`drawing_revisions`、`drawing_content_references`、`core_drawing_references(jsonb)`、`drawing_revisions_monotonic_insert`、`core_drawing_archive_guard`）
- 后端待实现与参考文件：
  - [`backend/internal/core/drawings.go`](../../../backend/internal/core/drawings.go)（当前 5 个 `501 ErrNotImplemented` 存根）
  - [`backend/internal/core/assets.go`](../../../backend/internal/core/assets.go) & [`asset_media.go`](../../../backend/internal/core/asset_media.go)（RustFS 原子写入 + 失败 `s.cleanup` + `svgDetected` XML/SVG 校验参考）
  - [`backend/internal/core/publications.go`](../../../backend/internal/core/publications.go)、[`faq_publications.go`](../../../backend/internal/core/faq_publications.go) 与 [`backend/internal/worker/publication_builds.go`](../../../backend/internal/worker/publication_builds.go)（递归收集 `drawingBlock`、按 `(drawingId, version)` 精确冻结与缺省告警跳过、Worker 复制 SVG 到 `assets/drawings/<drawingId>-v<version>.svg`）
  - [`scripts/core-integration.mjs`](../../../scripts/core-integration.mjs)（移除 `runtimePendingOperations` 中的 5 个画板操作并补齐真实 HTTP/PG/RustFS 集成测试）

## 3. 非目标与重要约束

- 不在 `P2-T123` 中修改前端 `kdoc-renderer`、`kdoc-editor`、`admin-web` 或 `site-renderer`（归 `P2-T124`）。
- 不在 `P2-T123` 中实现 PDF/DOCX/EPUB/ZIP 导出导入或孤儿版本清理（归 `P2-T125`）。
- 不修改 OpenAPI、KDoc、Publication 契约与 `0001_core.sql`/`0002_drawings.sql` 迁移（除非确实发现阻碍发布的契约 Bug 并经用户确认）。
- `getDrawingRevisionSvg` 必须强制返回 `Content-Type: image/svg+xml; charset=utf-8`、`X-Content-Type-Options: nosniff`、`Content-Security-Policy: sandbox`、`Cache-Control: private, max-age=31536000, immutable`；Publication V3 构建期间 `drawing` 缺失或跨 Project 时记录结构化告警并跳过，不破坏既有站点。

## 4. 下一会话启动提示词（可直接复制）

```text
请严格遵守 AGENTS.md 与 docs/README.md 的分层阅读协议，按 L0→L2 顺序加载：
1. docs/issues/registry.json（确认 P2-T122 为 Done，P2-T123 为 Ready，P2-T124～P2-T126 为 Planned）
2. docs/issues/phase-2/P2-T123.md、docs/issues/handoffs/P2-T123-next-session.md 与 docs/issues/phase-2/README.md#p2-e27
3. docs/adr/ADR-064-drawing-board-block.md（§D1、§D4、§D5）与 docs/design/drawing-board-block-spec.md（§2、§5、§6）

请在当前分支 `codex/drawing-board-block` 上开始执行 P2-T123（Core 画板运行时 API、RustFS 三产物原子落盘与 Publication 冻结构建）：
1. 在 `backend/internal/core/drawings.go` 与 `drawings_test.go` 替换 5 个 `501` 存根，实现 `createProjectDrawing`、`createDrawingRevision`、`getDrawingRevision`、`getDrawingRevisionSvg`、`getDrawingRevisionSchema`（`Idempotency-Key` 24h 回放、`FOR UPDATE` 连续递增版本、RustFS 先写后提交 + `s.cleanup` 回滚、`503 STORAGE_UNAVAILABLE`、4/8 MiB 载荷与 ViewSchema 校验、SVG 完整 XML 树 + XSS/外链/`foreignObject`/`@import` 拦截、ViewSchema `extracted_text` 提取、安全响应头与四角色/404 掩码/归档 `409`、不可变审计事件）；
2. 在 `backend/internal/core/{publications,faq_publications}.go` 与 `backend/internal/worker/publication_builds.go` 补齐 Document / 已展开 `snippetRef` / FAQ 中 `drawingBlock` 的 `(drawingId, version)` 校验、缺失告警跳过与 Worker SVG 制品冻结打包及单元测试；
3. 移除 `scripts/core-integration.mjs` 中的 5 条画板 `runtimePendingOperations` 豁免并补齐真实集成断言；
4. 运行 `go test -v ./internal/core/... ./internal/worker/...`、`pnpm core:integration`、`pnpm worker:smoke`、`pnpm validate-contracts`、`pnpm codegen:check`、`pnpm lint`、`pnpm test`、`pnpm build` 全部 exit 0，留存 `docs/issues/evidence/P2-T123.md` 与 `docs/issues/handoffs/P2-T124-next-session.md`，自审收口 `P2-T123` 并提交本次任务代码。
```

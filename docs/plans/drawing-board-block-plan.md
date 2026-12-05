# 画板内容块（`drawingBlock`）与私有设计器集成 — 实施计划

- 日期：2026-12-04
- 状态：**Done / Completed（2026-12-05，`P2-T121`～`P2-T126` 全部 Done / `self_review_passed`，`P2-E27` 批次收口）**
- 关联文档：[ADR-064](../adr/ADR-064-drawing-board-block.md) · [功能规格](../design/drawing-board-block-spec.md) · [Phase 2 目录](../issues/phase-2/README.md#p2-e27) · [首项交接](../issues/handoffs/P2-T121-next-session.md)
- 拟定批次：**`P2-E27`（`P2-T121`～`P2-T126`，共 6 个 Issue）**

---

## 1. 交付拓扑与依赖 DAG

```text
P2-T120（Done） + P9-T016（Done）
  └──▶ P2-T121（Vendored 私有包接入、Vite 8 / /admin/ DedicatedWorker 冒烟与 Docker 接线）
         └──▶ P2-T122（契约与迁移底座：KDoc drawingBlock / Publication V3 / OpenAPI 0.95.0 / 迁移 0002 / 501 存根）
                └──▶ P2-T123（Core 画板运行时 API、RustFS 三产物原子落盘与 Publication 冻结构建）
                       └──▶ P2-T124（kdoc-renderer / kdoc-editor / Admin 工作台 Modal & Doc+Snippet+FAQ / site-renderer）
                              └──▶ P2-T125（导出导入 PDF/DOCX/EPUB/MD ZIP 往返、搜索索引、AI 保护与孤儿版本清理）
                                     └──▶ P2-T126（全闭环真实隔离栈联合验收、0001→0002 无损升级与容器构建验证）
```

> **分支建议**：正式授权启动 `P2-T121` 时，建议基于 `main@0cf11eda`（或用户指定的最新基线）新建特性分支 `codex/drawing-board-block`，待 `P2-E27` 全批次通过 `P2-T126` 真实栈联合验收后统一提交审核与合并。

---

## 2. 私有包接入与构建策略（Vendored Tarball，归 `P2-T121`）

1. **包来源与内容边界**：
   - 源仓库 `/Users/xiaogang/github/jacktea/drawing-board` 的 `@drawing-board/designer`（当前版本 `0.2.0`），其 `package.json` 声明 `"files": ["dist"]`；
   - `pnpm --filter @drawing-board/designer pack` 产出的 `drawing-board-designer-0.2.0.tgz` 仅包含编译后的 ESM JS（`dist/designer.js`、`dist/svg.js`、`dist/v2-layout.js`、chunk 与 5 个 DedicatedWorker JS）、`.d.ts` 类型声明与 `package.json`（**不含 `src/` 源码**，体积 ~1.29 MB），运行时外部依赖仅公网的 `@antv/x6` 与 `tslib`。
2. **仓库内落点与同步脚本**：
   - 存放路径：`vendor/packages/drawing-board-designer-0.2.0.tgz`；
   - 新增自动化脚本 `scripts/sync-drawing-board-tarball.mjs <drawing-board-repo-path>`：负责触发源仓构建与 `pnpm pack`、校验 tarball 不含源码且通过基本导出检查、更新 `vendor/packages/` 与 `apps/admin-web/package.json` 版本指针、执行 `pnpm install`。
3. **单边界依赖约束**：
   - **仅 `apps/admin-web/package.json`** 声明 `"@drawing-board/designer": "file:../../vendor/packages/drawing-board-designer-0.2.0.tgz"`；
   - `@docfabric/kdoc-schema`、`@docfabric/kdoc-tiptap`、`@docfabric/kdoc-renderer`、`@docfabric/kdoc-editor`、`@docfabric/site-renderer` **严禁**添加 `@drawing-board/designer` 依赖；
   - `apps/admin-web/vite.config.ts` 加入 `optimizeDeps: { exclude: ["@drawing-board/designer"] }`，避免 Vite dev 预构建打断包内 `new Worker(new URL('./...', import.meta.url))`；
   - `deploy/docker/backend.Dockerfile` 在 `RUN pnpm install --frozen-lockfile` 之前增加 `COPY vendor ./vendor`，`deploy/docker/site-renderer.Dockerfile` 保持逐字节不变。

---

## 3. 数据库前向迁移草案（`backend/migrations/0002_drawings.sql`，归 `P2-T122`）

> 保持 v1.0 squashed 基线 `0001_core.sql`（1 迁移 / 137 表 / 42 `z_core_change`）逐字节不变；前向新增 `0002_drawings.sql`，迁移计数升至 **2 迁移 / 140 表 / 42 `z_core_change`**。

1. **`public.drawings`**（项目级画板身份表）：
   - `id core_id PRIMARY KEY`（`drw_` 前缀）；
   - `project_id core_id NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE`；
   - `title text NOT NULL DEFAULT '' CHECK (char_length(title) <= 200)`；
   - `current_version integer NOT NULL CHECK (current_version >= 1)`；
   - `created_by_user_id core_id REFERENCES public.users(id) ON DELETE SET NULL`；
   - `created_at timestamptz NOT NULL DEFAULT clock_timestamp()`、`updated_at timestamptz NOT NULL DEFAULT clock_timestamp()`；
   - 索引：`drawings_project_updated_idx` ON `(project_id, updated_at DESC, id)`。
2. **`public.drawing_revisions`**（append-only 不可变版本快照表）：
   - `drawing_id core_id NOT NULL REFERENCES public.drawings(id) ON DELETE CASCADE`、`version integer NOT NULL CHECK (version >= 1)`，主键 `PRIMARY KEY (drawing_id, version)`；
   - `project_id core_id NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE`；
   - `schema_object_key text NOT NULL`、`schema_sha256 text NOT NULL`（64 位小写 hex 约束）、`schema_byte_size bigint NOT NULL CHECK (schema_byte_size BETWEEN 1 AND 4194304)`（≤ 4 MiB）；
   - `svg_object_key text NOT NULL`、`svg_sha256 text NOT NULL`、`svg_byte_size bigint NOT NULL CHECK (svg_byte_size BETWEEN 1 AND 4194304)`（≤ 4 MiB）；
   - `png_object_key text`、`png_sha256 text`、`png_byte_size bigint CHECK (png_byte_size IS NULL OR png_byte_size BETWEEN 1 AND 8388608)`（可选，有值时三字段同时非空，≤ 8 MiB）；
   - `width_px integer NOT NULL CHECK (width_px BETWEEN 1 AND 16384)`、`height_px integer NOT NULL CHECK (height_px BETWEEN 1 AND 16384)`；
   - `extracted_text text NOT NULL DEFAULT '' CHECK (char_length(extracted_text) <= 32768)`；
   - `created_by_user_id core_id REFERENCES public.users(id) ON DELETE SET NULL`、`created_at timestamptz NOT NULL DEFAULT clock_timestamp()`；
   - 归档守卫触发器：所属 `projects.lifecycle = 'archived'` 时禁止 `INSERT`/`UPDATE`/`DELETE`（cleanup 标记豁免或同步规则与 `asset_versions` 一致）。
3. **`public.drawing_content_references`**（引用账本表，供孤儿清理）：
   - 列：`project_id core_id NOT NULL`、`drawing_id core_id NOT NULL`、`version integer NOT NULL`、`source_kind text NOT NULL`、`source_id text NOT NULL`；
   - 主键：`PRIMARY KEY (project_id, drawing_id, version, source_kind, source_id)`；
   - 新增类似 `core_asset_reference_ids` 的递归 SQL 提取函数 `core_drawing_references(jsonb)`，抽取 KDoc/Publication 中的 `(drawingId, version)` 对并挂载在 `document_working_copies`、`document_revisions`、`snippet_working_copies`、`snippet_revisions`、`faq_working_copies`、`faq_revisions`、`publications`、`publication_faq_payloads` 触发器上（**不新增 `z_core_change` 触发器**，保持 42 触发器不变）。

---

## 4. OpenAPI `0.95.0` 契约规划（基线 `0.94.0`，归 `P2-T122`）

新增 `Drawings` Tag 及 5 个向后兼容操作：

| 操作 ID | 方法与路径 | 说明与关键规则 |
| --- | --- | --- |
| `createProjectDrawing` | `POST /api/v1/projects/{projectId}/drawings` | 必填 `Idempotency-Key`；提交 `{ title?, schemaJson, svgContent, pngBase64?, widthPx, heightPx }`（或严格 JSON 负载），生成 `drw_...` 与 `version: 1`，返回 `201` + `DrawingRevision` |
| `createDrawingRevision` | `POST /api/v1/projects/{projectId}/drawings/{drawingId}/revisions` | 必填 `Idempotency-Key`；为已有画板追加不可变新版本 `current_version + 1`（支持更新 `title?`），返回 `201` + `DrawingRevision` |
| `getDrawingRevision` | `GET /api/v1/projects/{projectId}/drawings/{drawingId}/revisions/{version}` | 返回版本元数据（`drawingId`, `version`, `title`, `widthPx`, `heightPx`, `svgSha256`, `hasPng`, `createdAt`） |
| `getDrawingRevisionSvg` | `GET /api/v1/projects/{projectId}/drawings/{drawingId}/revisions/{version}/svg` | 流式返回 SVG 字节流；强制 `Content-Type: image/svg+xml`、`X-Content-Type-Options: nosniff`、`Content-Security-Policy: sandbox`、`Cache-Control: private, max-age=31536000, immutable` |
| `getDrawingRevisionSchema` | `GET /api/v1/projects/{projectId}/drawings/{drawingId}/revisions/{version}/schema` | 返回源 `ViewSchema` JSON 供工作台二次编辑 |

**新增 Problem 错误码（写入 `api/PROTOCOL.md`）**：
- `DRAWING_SCHEMA_INVALID`（422）：提交的画板 `ViewSchema` 非法 JSON 或不符合基本结构预算；
- `DRAWING_SVG_UNSAFE`（422）：提交的 SVG 截断、非 `<svg>` 根文档或包含 `<script>` / `on*` / `javascript:` / `<foreignObject>` / 外部 `@import`；
- `DRAWING_PAYLOAD_TOO_LARGE`（413）：`schemaJson` / `svgContent` > 4 MiB 或 `pngBase64` 解码后 > 8 MiB；
- 复用既有标准错误码：`ARCHIVE_READ_ONLY`（409）、`FORBIDDEN`（403）、`NOT_FOUND`（404 权限/跨项目掩码）。

---

## 5. Issue 拆解汇总（`P2-E27`）

| Issue ID | 标题 | 核心交付物 | 主要验证门禁 |
| --- | --- | --- | --- |
| **`P2-T121`** | Vendored 私有包接入、Vite 8 / `/admin/` DedicatedWorker 冒烟与 Docker 接线 | `vendor/packages/drawing-board-designer-0.2.0.tgz`、`scripts/sync-drawing-board-tarball.mjs`、`admin-web` 依赖与 `vite.config.ts`、`backend.Dockerfile` 接线 | Dev 5173 & `console:embed` `/admin/` 浏览器实测 5 个 DedicatedWorker（含 Mermaid 导入）无 404、`pnpm lint`/`test`/`build` |
| **`P2-T122`** | 画板契约与数据库前向迁移底座（KDoc `drawingBlock` / Publication V3 / OpenAPI `0.95.0` / 迁移 `0002`） | `kdoc-schema` + fixtures、`publication-schema` V3 + fixtures、`openapi.yaml` `0.95.0` + `PROTOCOL.md` + `codegen`、`0002_drawings.sql` + `501` 路由存根 | `validate-contracts`、`codegen:check`、`db:smoke`、`db:constraints`、`lint`/`test`/`build` |
| **`P2-T123`** | Core 画板运行时 API、RustFS 三产物原子落盘与 Publication 冻结构建 | `backend/internal/core/drawings.go`（5 操作、SVG 安全净化、文本抽取、`Idempotency-Key`、权限/归档）、`publications.go`/`faq_publications.go`/`worker` 冻结制品 | `core:integration`（全操作真实抓包、0 豁免）、`worker:smoke`、Go 安全与并发单测 |
| **`P2-T124`** | 共享渲染、`kdoc-editor` 画板节点与 Admin/Reader 全链路集成（Doc / Snippet / FAQ） | `kdoc-renderer`、`kdoc-editor` (`KdocDrawingService` / `drawingNodeView` / Diff / 批注)、`admin-web` (`DrawingBoardModal` + Doc/Snippet/FAQ 接入)、`site-renderer` | `pnpm lint`/`test`/`build`、`check-ui-boundaries.mjs`、渲染一致性与交互单测 |
| **`P2-T125`** | 画板导出导入（PDF/DOCX/EPUB/MD ZIP 往返）、搜索索引、AI 保护与孤儿版本清理 | `transfer/` 全格式读写、Space ZIP 往返重建画板、`search/text.go`、`ai/` 保护、Worker 24h 保护期清理任务 | Transfer/Search/AI/Worker Go 单测与集成测试、根全量门禁 |
| **`P2-T126`** | 画板内容块全闭环真实隔离栈联合验收、`0001→0002` 无损升级与容器构建验证 | 空库 `0001..0002` + 存量 `0001→0002` 无损升级、真实全栈 + Chromium/`axe` 连续两轮验收、`backend.Dockerfile` & `site-renderer.Dockerfile` 构建验真 | 连续两轮真实栈 E2E、`1440/390` × 明暗双主题 `axe 0`、根全量门禁 |

---

## 6. 关键风险与缓解清单

| 风险 | 影响 | 缓解措施 |
| --- | --- | --- |
| Vite 8 预构建或 `/admin/` 基础路径导致 `@drawing-board/designer` 内部 5 个 DedicatedWorker 加载 404 | 画板内 Mermaid/ELK 排版崩溃 | 设 `P2-T121` 为第一前置任务，用 `optimizeDeps.exclude` 并在 Dev + `console:embed` 双模式下用 Playwright 真实触发 Worker 验证 |
| 超大画布按默认 `scale=3` 光栅化 PNG 内存溢出或超出 8 MiB | 保存失败或浏览器卡顿 | 在调用 `svgToPngBlob` 前根据 SVG `viewBox` 计算 `scale = Math.min(2, 2400 / Math.max(w, h, 1))`，且 PNG 生成异常时降级省略 PNG、不阻断画板保存 |
| `<img>` 隔离模式与 Typst 离线容器下字体回退异常 | 中文或特殊符号偏移/方框 | 验证 `drawing-board` 导出 SVG 无远程 `@import` 且字体栈优先包含容器内置的 `Noto Sans CJK`；异常时 Typst 回退 PNG |
| `check-ui-boundaries.mjs` 静态守卫拦截新增 React/NodeView 文件 | `admin-web` `lint` 失败 | `DrawingBoardModal.tsx` 使用 `@docfabric/ui` 原语并登记 `docs/design/admin-ui-migration-inventory.json`；`drawingNodeView.ts` 加入 `CONTENTEDITABLE_WHITELIST` |

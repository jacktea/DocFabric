# ADR-064 — 画板内容块（`drawingBlock`）与私有设计器组件集成（Vendored Tarball + 不可变三产物快照）

- Status: **Accepted**（2026-12-04 用户拍板三项决策并授权立项规划 `P2-E27`）
- Date: 2026-12-04
- Scope: KDoc V1 `drawingBlock` 通用基础块契约（统一开放 Document / Snippet / FAQ 三类编辑器）、私有包 `@drawing-board/designer` 的 Vendored Tarball 离线分发与编辑器内核解耦边界、项目级不可变画板快照模型（`drawings` / `drawing_revisions` / `drawing_content_references` + RustFS 三产物）、SVG 安全净化与 `<img>` 隔离渲染、Publication V3 冻结、以及导出（Typst PDF / DOCX / EPUB / Markdown ZIP 往返）/ 搜索 / AI / 批注 / Diff 全链路联动（一期不集成 `@drawing-board/ai-plugin`）
- Upstream: [ADR-001](ADR-001-kdoc-stable-contract.md)、[ADR-002](ADR-002-modular-monolith.md)、[ADR-003](ADR-003-publication-manifest.md)、[ADR-004](ADR-004-working-copy-revision.md)、[ADR-007](ADR-007-renderer-isolation.md)、[ADR-008](ADR-008-openapi-first.md)、[ADR-010](ADR-010-effective-permissions.md)、[ADR-011](ADR-011-space-lifecycle.md)、[ADR-017](ADR-017-asset-versions.md)、[ADR-052](ADR-052-entity-id-readability-slugs.md)、[ADR-054](ADR-054-console-embedding-and-deployment-packaging.md)、[ADR-057](ADR-057-retire-product-versions-and-publication-v3.md)、[ADR-061](ADR-061-document-import-export-and-typst-publishing.md)、[ADR-062](ADR-062-document-inline-annotations-and-comments.md)

---

## Context

DocFabric 需要在文档编校体系中支持专业级可视化图形绘制与编排能力，集成团队自研的私有 Web Component 画板组件 `@drawing-board/designer`（源仓库 `/Users/xiaogang/github/jacktea/drawing-board`）。与 `mermaidBlock` 仅保存轻量文本源码不同，画板需要承载以下约束与工程现实：

1. **载荷体量与稳定性**：`drawing-board` 的 `ViewSchema` JSON 包含图元坐标、多边形顶点、自由手绘笔迹、UML/ER/Sequence 语义扩展等结构（资源预算上限可达 20,000 图元与 8,192 顶点），单张复杂架构图即达数十 KB 至数 MB。若直接内嵌在 KDoc V1 文档正文中，将严重膨胀 Postgres JSONB、拖慢每次 `WorkingCopy` 保存、制造 Diff 噪音，并使 Go 后端/Worker（无 DOM 图形引擎）无法直接为离线导出和静态发布生成图形。
2. **不可变修订与素材库隔离**：DocFabric 要求历史 `Revision` 严格不可变、撤销/重做（`Cmd/Ctrl+Z`）与结构化 Diff 精确可追溯，同时不能把编辑过程产生的大量画板草稿版本塞入 Project `assets` 素材库，也不能沿用 `image` 块（KDoc 中不锁 `version`）导致修改画板篡改已提审/历史修订的画面。
3. **私有组件分发与端侧解耦**：`@drawing-board/designer` 为私有包，未发布至公网 npm；同时包内附带 AntV X6 与 5 个基于 `new Worker(new URL(..., import.meta.url))` 的 DedicatedWorker（含 ELK 排版 Worker）。必须保证离线/隔离环境 Docker 可确定性构建，且绝不能把私有包或重量级运行时带入 `site-renderer`（读者端）、`kdoc-renderer`、`kdoc-editor` 等基础包。

---

## Decision

### D1. 存储分离与不可变三产物快照模型（`drawings` / `drawing_revisions`）

1. **与 `assets` 解耦的项目级独立模型**：在 `backend/migrations/0002_drawings.sql` 新增三张表（保持 v1.0 基线 `0001_core.sql` 逐字节不变）：
   - **`public.drawings`**：项目级画板身份表（`id` 采用 `drw_` 前缀 `core_id`、`project_id`、`title`、`current_version`、`created_by`、`created_at`、`updated_at`）。
   - **`public.drawing_revisions`**：append-only 不可变版本快照表，主键 `(drawing_id, version)`。每次保存追加自增 `version`（1, 2, 3...），永不覆写旧版本。
   - **`public.drawing_content_references`**：引用账本表，维护 KDoc 内容（WorkingCopy / Revision / Snippet / FAQ）与 Publication 中实际被引用的 `(drawing_id, version)` 集合。
2. **三产物原子落盘（RustFS + PostgreSQL）**：每次新建或保存画板版本时，由前端设计器同步导出并向 Core 提交，Core 校验全部通过后按「先写 RustFS 对象 → 再提交 PG 事务（失败清理已写对象）」原则原子落盘：
   - **源模型 `schema.json`**：`ViewSchema` JSON（≤ 4 MiB），用于再次打开画板二次编辑（`drawings/<projectId>/<drawingId>/v<n>.schema.json`）；
   - **矢量展示 `svg`**：标准独立 SVG（≤ 4 MiB），用于编辑器卡片、修订全文、Admin 预览、Site-Renderer 读者端与 Typst PDF/EPUB 导出（`drawings/<projectId>/<drawingId>/v<n>.svg`）；
   - **光栅兜底 `png`**（可选）：浅色白底导出用 PNG（≤ 8 MiB，按 `maxWidthPx <= 2400` 动态夹取缩放系数防超大画布 OOM），用于 OOXML `.docx` 嵌入与 Typst 矢量失败兜底（`drawings/<projectId>/<drawingId>/v<n>.png`）。
3. **服务端文本提取**：Core 在保存 `drawing_revisions` 时从 `ViewSchema` JSON 中提取图元标签、连线标签与文本内容生成纯文本摘要 `extracted_text`（≤ 32 KB），供管理端搜索投影索引，同时避免将坐标/样式 JSON 灌入搜索引擎。
4. **跨文档复用与孤儿清理**：复制文档、跨文档粘贴或 Snippet 分离时直接复用不可变的 `(drawingId, version)`；后续对画板再次编辑仅追加新 `version`（若需避免跨文档共享历史，编辑非本源文档的画板时可 fork 新 `drawingId`）；Worker 清理任务仅回收超过 24 小时保护期且在 `drawing_content_references` 中零引用的孤儿版本。

### D2. KDoc V1 `drawingBlock` 封闭契约与全三端通用范围

1. **轻量化 KDoc 块定义**：在 [packages/kdoc-schema/schema.json](../../packages/kdoc-schema/schema.json) 的 `#/$defs/block` 中新增封闭块 `drawingBlock`：
   - `attrs` 仅包含：`drawingId`（必填 `id`）、`version`（必填正整数 `>= 1`）、`title`（可选字符串 `maxLength: 200`）、`width`（可选整数 `1..2000` CSS px）、`align`（可选枚举 `left | center | right`，缺省为 `center`），`additionalProperties: false`。
   - **零空壳脏块**：通过 `/` 菜单或工具栏插入画板时，先打开画板工作台 Modal，仅在用户点击「保存并应用」且服务端成功持久化 `(drawingId, version: 1)` 后才插入 `drawingBlock`；点击取消则不修改文档。
   - **精确锁版与 Undo/Redo**：每次画板编辑保存产生新 `version`，编辑器仅通过单条 ProseMirror Transaction 更新 `attrs.version` 与 `attrs.title`；用户按 `Cmd/Ctrl+Z` 即回退至上一 `version`，历史 `Revision` 永远锁定所引用的精确 `version`。
2. **统一作为 KDoc 通用基础块开放**：与 `image`、`attachment`、`mathBlock`、`mermaidBlock` 保持一致，`drawingBlock` 在 **Document（普通文档）、Snippet（可复用片段）、FAQ（常见问题答案）** 三类编辑器中统一开放，避免三者能力割裂导致跨实体复制粘贴或 Snippet 提取时发生降级丢失。

### D3. 私有包分发策略（Vendored Tarball）与编辑器内核解耦

1. **Vendored Compiled Tarball（选项 B）**：
   - 将 `@drawing-board/designer` 编译打包产物 `drawing-board-designer-<ver>.tgz`（由 `drawing-board` 仓库 `"files": ["dist"]` 产出，仅含编译后 ESM JS、DedicatedWorker 产物、`.d.ts` 与 `package.json`，**不含源码**，体积 ~1.29 MB）提交至 DocFabric 仓库 `vendor/packages/drawing-board-designer-0.2.0.tgz`。
   - 提供可重复执行脚本 `scripts/sync-drawing-board-tarball.mjs` 用于从本地 `drawing-board` 仓构建、校验并更新 tarball 与锁文件；外部运行时依赖仅公网的 `@antv/x6` 与 `tslib`。
   - `deploy/docker/backend.Dockerfile` 在 `pnpm install --frozen-lockfile` 前补齐 `COPY vendor ./vendor`，实现 **100% 离线/无私仓依赖的确定性 Docker 构建**。
2. **依赖隔离（仅 `apps/admin-web` 懒加载）**：
   - `@docfabric/kdoc-schema`、`@docfabric/kdoc-tiptap`、`@docfabric/kdoc-renderer`、`@docfabric/kdoc-editor`、`@docfabric/site-renderer` 与 `deploy/docker/site-renderer.Dockerfile` **全程零 `@drawing-board/designer` 依赖**。
   - `packages/kdoc-editor/src/core/services.ts` 仅定义无第三方图形库依赖的最小宿主接口 `KdocDrawingService`；`apps/admin-web` 通过共享 Hook 与 `DrawingBoardModal.tsx` 在用户真正打开/编辑画板时才执行 `await import("@drawing-board/designer")` 动态懒加载。
   - `apps/admin-web/vite.config.ts` 配置 `optimizeDeps: { exclude: ["@drawing-board/designer"] }`，确保 Dev 与嵌入式 `/admin/` 生产构建下 5 个 DedicatedWorker URL 均可正确解析且无 404。

### D4. 权限矩阵、SVG 安全隔离与展示架构

1. **Project 级权限与归档边界（复用既有四角色）**：
   - 画板读写遵循与 `assets` 一致的 Project 权限边界（`administrator`/`editor`/`reviewer` 可新建画板及新版本，`viewer`/所有活跃 Project 成员可读取 SVG 与 Schema；非项目成员或跨项目访问统一返回 `404 NOT_FOUND` 掩码；归档 Project 冻结全部写入并返回 `409 ARCHIVED`）。
2. **SVG 严格校验与 `<img>` 隔离渲染**：
   - Core 上传接口对 `svg` 字节流执行 `svgDetected` 完整 XML 流解析，并强制静态安全扫描拒绝 `<script>`、`on*=` 事件属性、`javascript:`/`data:text/html` URI、`<foreignObject>` 与外部 `@import`（违者返回 `422 DRAWING_SVG_UNSAFE`）。
   - SVG 内容端点响应强制携带 `Content-Type: image/svg+xml`、`X-Content-Type-Options: nosniff`、`Content-Security-Policy: sandbox`、`Cache-Control: private, max-age=31536000, immutable`。
   - 全部只读展示端（编辑器卡片、修订全文、Admin 预览、`KdocDiffView`、Site-Renderer）统一通过 `<img src="...">` 渲染（禁用内置脚本与外部请求，彻底免疫 XSS；暗黑模式下由共享 CSS `.kdoc-drawing-surface` 提供浅色纸面托底以保证图形对比度）。
3. **读者端零 Core 暴露**：公开站与受限站读者端仅通过站点自己的静态/受鉴权 Publication 路由访问冻结进制品包的 SVG 文件，绝不直接请求 Core 画板 API，也不下载任何 `@drawing-board/designer` JS。

### D5. Publication V3 冻结与全链路联动

1. **Publication V3 与 FAQ Payload V3 向后兼容扩展**：[schema-v3.json](../../packages/publication-schema/schema-v3.json) 与 [faq-payload-v3.schema.json](../../packages/publication-schema/faq-payload-v3.schema.json) 在 `$defs/bindings` 中新增可选 `drawings[]`（`blockId`, `drawingId`, `version`, `title?`），并在 Manifest 顶层新增可选 `drawings[]`（含固定制品路径 `assets/drawings/<drawingId>-v<version>.svg`、`sha256`、`mediaType: "image/svg+xml"`）。未声明 `drawings` 的历史 V1/V2/旧 V3 快照保持 100% 可读、可回滚。
2. **导出与导入对称支持**：
   - Typst PDF：直接嵌入冻结或取回的 SVG（异常时回退同版本 PNG）；
   - OOXML `.docx`：直接嵌入同版本预渲染的 PNG；
   - EPUB / 单篇 Markdown：嵌入 `.svg` 文件并生成标准 `![title](...)` 链接；
   - Space Markdown ZIP 导出/导入往返：导出包同时携带 `.svg` 与 `.drawing.json`（`ViewSchema`）及规范标识，导入新 Space 时自动重建真实画板记录并绑定新 `drawingId`（v1），实现无损往返迁移。
3. **搜索、AI 与批注**：
   - 管理端与读者端搜索分别索引 `title + extracted_text`；
   - AI 写作/结构化翻译将 `drawingBlock` 列为受保护不可破坏结构块（仅保留引用，不向 LLM 暴露原始图元坐标 JSON，仅在需要文本上下文时使用可读标题）；
   - 划词批注支持以 `kind: "block"` 对 `drawingBlock` 发起整块批注；`KdocDiffView` 对比 `drawingId`/`version`/`title`/`align`/`width` 变更并支持新旧两版 SVG 并排视觉对比。

### D6. 一期非目标与 AI 插件边界

1. 一期 **不集成** `@drawing-board/ai-plugin`（避免与 DocFabric Phase 9 组织/项目级 AI Provider、配额、SSRF 防护与零正文计量口径产生双套配置）；
2. 一期仅使用画板自由建模与内置模板/Mermaid 导入能力（向 `<drawing-board-designer>` 注入 `modelElements = []`），不构建 DocFabric 侧外部业务模型树协调器；
3. 一期不开放独立的全项目「画板管理台账页」，画板生命周期完全依托文档/片段/FAQ 编校引用管理与后台孤儿版本清理。

---

## Consequences

- **正面收益**：KDoc 文档正文保持轻量与稳定，彻底规避大 JSON 带来的性能与 Diff 灾难；Revision 审阅、撤销重做、Publication 冻结与多格式导出（尤其矢量 PDF）天然一致且无需导出前临时浏览器补渲染；读者端包体积增量为 `0 KB`；Vendored `.tgz` 使私有仓不可达环境下的容器与 CI 构建完全确定、安全可控。
- **代价与权衡**：需要维护一套独立的 `drawings` / `drawing_revisions` 版本表及孤儿引用清理；每次升级 `drawing-board` 组件时需执行一次 `sync-drawing-board-tarball.mjs` 并在 Git 提交约 1.3 MB 的编译 tarball；Dev 与 `/admin/` 嵌入式构建需要提前验证 `@drawing-board/designer` 内部 DedicatedWorker 路径解析。

---

## Alternatives Considered

1. **将 `ViewSchema` JSON 直接内嵌在 KDoc `drawingBlock.attrs` 中（仿 `mermaidBlock`）**：被否决。复杂画板体积达数百 KB～数 MB，会拖慢每次编辑器自动保存与 Postgres JSONB 读写，且服务端无浏览器图形运行时无法自行渲染 SVG/PNG 供读者端或 PDF/DOCX 导出使用。
2. **直接把画板复用存为 Project `assets` 素材**：被否决。`image` 块不锁定版本会导致历史 Revision 被后续画板修改篡改；素材库会被高频编辑草稿版本污染；且单条 `asset_version` 无法原子绑定 `schema.json + svg + png` 三类产物。
3. **通过私有 Nexus Registry 实时拉取或使用 `../drawing-board` 本地相对路径依赖**：被否决。本地相对路径会破坏跨机器协作与容器构建；私有 Nexus 源在无内网凭证的离线/公网 CI 环境下会阻断 Docker 构建。用户已明确选定 **Vendored Tarball** 方案。
4. **仅在 Document 开放 `drawingBlock`**：经用户讨论确认后否决。Document、Snippet、FAQ 在 DocFabric 共用 `KdocEditor` 与 `KDoc V1`，统一开放可避免跨实体复制/Snippet 拆解出现块丢失与菜单割裂。

---

## Follow-ups

- 功能规格：[drawing-board-block-spec.md](../design/drawing-board-block-spec.md)
- 实施计划：[drawing-board-block-plan.md](../plans/drawing-board-block-plan.md)
- 实施批次：`P2-E27`（[P2-T121](../issues/phase-2/P2-T121.md)～[P2-T126](../issues/phase-2/P2-T126.md)）

---

## Addendum 2026-12-07 — 工作台收敛为单一「关闭」提交动作

- Status: **Accepted**（2026-12-07 用户提出并拍板简化交互，直接授权修改）
- 本增补**取代** Decision §D2.1 中「仅在用户点击『保存并应用』…；点击取消则不修改文档」的双按钮表述；Decision 其余内容不变，Accepted 原文不改写。
- **新交互**：工作台顶部只保留一个 `关闭` 动作。关闭即提交：存在实际修改时先保存（新建画板或追加不可变修订）成功后再关闭并更新 KDoc `drawingBlock`；无实际修改（`ViewSchema` 与打开时等价）时不创建画板/修订，直接关闭；保存失败时保留弹窗与本地草稿并显示错误，错误提示内提供「放弃更改并关闭」显式逃生口（二次确认）。`Cmd/Ctrl+S`、`Esc` 与 `关闭` 按钮走同一「保存并关闭」路径。
- **不变量保持**：仍满足「零空壳脏块」——新建时没有实际修改不会插入 `drawingBlock`；保存失败且用户未显式放弃时绝不静默丢弃修改；每次保存仍追加不可变版本，并由编辑器以单条事务更新 `version` / `title`。
- 关联：[画板内容块 Spec](../design/drawing-board-block-spec.md) §4.2。

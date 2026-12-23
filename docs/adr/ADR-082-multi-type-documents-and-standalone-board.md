# ADR-082 — 多类型文档（`kdoc` / `file` / `board`）与独立画板支持

- Status: **Accepted**（2026-12-23，基于 `P2-E36` 定稿规格 [multi-type-documents-spec.md](../design/multi-type-documents-spec.md) 立项，首票 `P2-T170` 承接基础闭环与前向迁移 `0020`）
- Date: 2026-12-23
- Scope: Knowledge Core 文档身份扩展（`documents.document_kind`、`documents.description`）、`space_nodes` 叶子节点硬约束、`document_file_*` / `document_board_*` 独立存储模型（前向迁移 `0020_multi_type_documents.sql`）、文件流式上传与 HTTP `Range` 代理下载、四重文件安全防线、以及后续 `P2-T171`～`P2-T176` 的预览、版本审校、独立画板、Publication V3、`dfpkg` v2 与搜索投影演化边界
- Amends:
  - [ADR-056](ADR-056-space-unified-tree-and-authoring.md)（知识空间统一单父级树）
  - [ADR-064](ADR-064-drawing-board-block.md)（画板内容块与私有设计器集成）
  - [ADR-078](ADR-078-native-lossless-package-format.md)（DocFabric 原生无损包格式 `.dfpkg`）
  - [ADR-057](ADR-057-retire-product-versions-and-publication-v3.md)（退役项目产品版本与 Publication V3）
- Upstream: [ADR-002](ADR-002-modular-monolith.md)、[ADR-003](ADR-003-publication-manifest.md)、[ADR-004](ADR-004-working-copy-revision.md)、[ADR-010](ADR-010-effective-permissions.md)、[ADR-011](ADR-011-space-lifecycle.md)、[ADR-017](ADR-017-asset-versions.md)、[ADR-074](ADR-074-conditional-get-and-out-of-transaction-object-io.md)

## Context

当前 DocFabric 空间统一目录树（`space_nodes`）仅支持 `folder` 与单一类型在线文档（KDoc），项目级素材库（`assets`）采用 8 MiB JSON Base64 传输约束，画板（`drawings`）仅作为 KDoc 正文内的 `drawingBlock` 存在。在企业级知识沉淀场景下出现以下结构性限制：

1. 无法将 PDF、Word、Excel、PPT 及专业工程文件直接作为独立叶子条目纳入空间树统一组织、排序、权限例外、回收站与站点发布；
2. 缺乏面向非富文本文件的流式大文件上传（默认 100 MiB）、字节范围读取（HTTP `Range`）、不可变版本历史与轻量审校门禁；
3. 独立绘制架构图、流程图或模型图被迫嵌套在空壳 KDoc 文档中，缺少零审核打扰的高频可变草稿与按需里程碑快照；
4. 集成自研私有组件 `@jacktea/pdf-viewer-component@0.1.29`（外部仓 `/Users/xiaogang/github/jacktea/pdf-viewer`）时，勘探发现其存在必须记录的已知上游限制，在不直接修改外部仓源码的前提下需在后续集成票中明确应对边界。

## Decision

### 1. 修订 ADR-056：统一文档身份三元扩展与严格叶子约束

- 在 `public.documents` 新增不可变枚举列 `document_kind text NOT NULL DEFAULT 'kdoc'`（CHECK `IN ('kdoc','file','board')`，`BEFORE UPDATE` 触发器强制不可变，存量文档无损回填 `'kdoc'`）及纯文本简介列 `description text NOT NULL DEFAULT ''`（CHECK `char_length(description) <= 2000`）。
- 保留 `space_nodes` 的 `folder` / `document` 二元节点模型与单父级不变量（`folder` 仍不产生 ACL 继承，也不与 Site 导航强耦合）。
- 升级 `public.core_space_node_hierarchy()`：当父节点是 `document` 且其关联 `documents.document_kind IN ('file','board')` 时，触发器抛 `23514` 阻止挂载任何子节点；Core API（`validateTargetParent`）与管理端拖拽/键盘缩进三层同时强制该叶子不变量。
- 数据库触发器阻止对 `document_kind <> 'kdoc'` 的文档插入 `document_variants`、`document_working_copies` 或 `document_revisions`，保证既有 KDoc JSONB 正文约束与历史行为零污染。
- `file` 与 `board` 均语言无关，不按 `locale` 拆分变体；其语言无关标题分别由 `document_file_states.title` 与 `document_board_states.title` 承载，文档级并发令牌沿用 `documents.metadata_version`。

### 2. 独立核心表与物理隔离存储（迁移 `0020_multi_type_documents.sql`）

前向迁移 `0020_multi_type_documents.sql`（不修改 `0001..0019`，`z_core_change` 触发器维持 45 个不变，待后续搜索投影/事件票按需扩展）新增 6 张核心表（public 表 136 → 142）：

- **`file` 域三表**：
  - `document_file_states`：维护当前版本号、语言无关标题、四态轻量编校指针（`draft` / `in_review` / `approved` / `archived`）、审阅人指派与 `editorial_version`。
  - `document_file_versions`：append-only 不可变版本流水，触发器强制版本号按 `(document_id)` 单调 `+1`、禁止 `UPDATE`、禁止单条 `DELETE`（仅允许父 `documents` 物理删除级联或在回收站 `docfabric.purge_confirmed = 'true'` 且已软删时删除）；`object_key` 不设全局唯一约束以支持「恢复为最新版」追加新版本号指向既有不可变对象。
  - `document_file_editorial_decisions`：不可变审校决策流水。
- **`board` 域三表**：
  - `document_board_states`：维护语言无关标题、可变草稿源模型与预览 SVG 对象引用、强 `If-Match` 并发令牌 `draft_version`（自动/手动保存仅更新草稿，不刷版本号也不生成 PNG）、可选里程碑指针与编校指针。
  - `document_board_versions`：append-only 不可变里程碑快照表，关联项目级 `(drawing_id, drawing_version)` 三产物，并通过 `AFTER INSERT OR DELETE` 触发器自动同步 `public.drawing_content_references`（`source_kind = 'document_board_versions'`），防止后台孤儿清理任务误删被独立画板引用的修订。
  - `document_board_editorial_decisions`：不可变画板审校决策流水。
- **对象存储与 `objectReferenced` 守卫**：
  - 空间文件文档使用独立对象键前缀 `files/<projectId>/<documentId>/v<n>`，与项目素材库（`assets`）完全物理隔离。
  - 对象上传走 `storage.ObjectStore.PutStream`（`> 64 MiB` 自动分片 `PutMultipart`），严格遵循 `ADR-074`「验证事务 → 事务外 I/O → 权威事务」两遍执行；同步将 `document_file_versions.object_key`、`document_board_states.draft_schema_object_key`、`document_board_states.draft_svg_object_key` 补入 `objectWriteExecutor.objectReferenced`，防止 abort 补偿误删已落库对象。
  - 默认单文件上限 **100 MiB**，支持环境变量 `DOCFABRIC_FILE_MAX_BYTES` 配置。
- **HTTP `Range` 与安全下载头**：
  - Core 新增共享 HTTP `Range` 解析与 `206 Partial Content` / `416 Range Not Satisfiable` 流式响应工具，底层复用 `storage.ObjectStore.GetRange`，全程绝不签发 S3 Presigned URL。
  - 基础阶段（`P2-T170`）全部文件读取/下载强制返回 `Accept-Ranges: bytes`、`Content-Disposition: attachment`、`X-Content-Type-Options: nosniff`、`Content-Security-Policy: sandbox` 与 `Cache-Control: no-store`（后续 `P2-T171` 接入在线预览时仅对通过魔数/结构校验的可预览 PDF/图片/纯文本区分安全 inline）。
  - 开放常见办公、设计与工程格式上传；内置可配置环境变量 `DOCFABRIC_FILE_BLOCKED_EXTENSIONS`（默认 `.exe,.msi,.bat,.cmd,.com,.scr,.sh,.dll,.so,.dylib`）黑名单拒绝。

### 3. 修订 ADR-064：支持独立 `board` 文档类型

- 原 `ADR-064` D6 非目标「画板仅作为文档/片段/FAQ 块资产随内容生命周期管理」扩展为：**同时支持空间目录树中的独立 `board` 文档类型**，与 KDoc 内嵌 `drawingBlock` 共存发展。
- 独立画板继续复用项目级三产物快照（`drawings` / `drawing_revisions` / `drawing_content_references`）与 Vendored `@drawing-board/designer` 懒加载机制，仍不增设独立的全项目级「画板管理台账页」。

### 4. 修订 ADR-078：`.dfpkg` 按需升级 `formatVersion: 2`

- 仅包含 `kdoc` 文档的 `.dfpkg` 导出包维持 `formatVersion: 1` 与 8 MiB 素材上限零破坏；只要包含至少一个 `file` 或 `board` 节点，自动升级输出 **`formatVersion: 2`** 并放宽文件二进制流式上限至 100 MiB（由 `P2-T175` 落实）。
- 新版本系统同时兼容读取 `v1` 与 `v2`，并遵循跨类型覆盖拦截、单快照重置为 `draft` 的红线。

### 5. 扩展 ADR-057：Publication V3 向后兼容承载

- 在不破坏历史 Publication V1 / V2 / 旧 V3 快照只读与回滚的前提下，后续 `P2-T174` 将以可选扩展字段记录已批准的 `file` 与 `board` 节点及 `zip.Store` 冻结资源引用，严守回收站彻底删除源文件后线上站点与历史回滚 100% 零破坏。

### 6. 上游 `@jacktea/pdf-viewer-component@0.1.29` 已知限制记录（不改外部仓源码）

在对外部仓库 `/Users/xiaogang/github/jacktea/pdf-viewer`（`@jacktea/pdf-viewer-core@0.1.29`、`@jacktea/pdf-viewer-component@0.1.29`）的只读勘探中确认以下已知限制，须在 `P2-T171` 集成与验收时显式记录与应对，本批次不修改外部仓库源码：

1. **首帧后异步全量拉取 `getData()` 限制**：`packages/web-component/src/viewer/document-load-pipeline.ts` 在每次 `loadDocument` 首帧加载后无条件异步调用 `loadedDoc.getData()` 检查嵌入批注标记（`hasEmbeddedPdfDataMarker`），这会导致即便服务端完整支持 HTTP `Range` 分片读取，PDF.js 仍会被触发拉取整份 PDF 字节；且 `packages/core/src/document/pdf-loader.ts` 未透传 `disableAutoFetch` / `disableStream` / `disableRange` / `rangeChunkSize` / `withCredentials`。Core 与读者端仍按完整 HTTP `Range` + `206`/`416` 实现，后续若上游发布移除全量 `getData()` 的版本即可直接受益于首屏分片加载。
2. **默认 PDF.js 资源路径与 `wasm/` 缺口**：组件默认 Vite `?url` 内联资源为 `data:` URI，宿主必须显式调用 `setPdfJsResources({ cMapUrl, standardFontDataUrl, wasmUrl, workerSrc })`；`copy-pdfjs-assets.mjs` 未自动拷贝 `pdfjs-dist/wasm/`，需要在离线 Vendored 集成脚本中补齐静态资源校验。
3. **纯预览开关与离线依赖树**：`PdfViewerConfig.features` 多数开关未全面阻断拖放加载（如 `onDrop` 未读 `features.dragAndDrop: false`），且 `core`/`component` 的 `dependencies` 仍声明 `socket.io-client` 与 `pdfjs-dist`。接入时须显式传 `persistence: "none"`、`collaboration: { enabled: false }`、`layoutMode: { layout: "simple" }`、宿主 `ignoredShortcuts` 透传，并在离线 lockfile 规划中预置传递依赖。

## Consequences

- **正面**：在不污染 KDoc JSONB 正文与历史发布快照的前提下建立多类型文档底座；三层叶子约束、物理隔离存储、不可变版本与安全下载头一次到位；`0020` 统一预置 `file` 与 `board` 核心表避免后续票并行迁移冲突。
- **代价与约束**：`Document` 与 `SpaceTreeNode` 中 `variants` 允许为空数组（仅 `kdoc` 强制至少 1 项）；新增 `0020` 暂不新增 `z_core_change` 触发器，管理端与读者端全文搜索投影及事件通知留归 `P2-T176` 按契约同步扩展；`pdf-viewer` 上游 `getData()` 行为需在 `P2-T171` 实测并如实标注。

## Alternatives Considered

1. **把普通文件塞入项目素材库 `assets` 并用空壳 `kdoc` 挂载**：被否决。受限于素材库 8 MiB Base64 传输与跨文档复用模型，无法独立提供大文件流式上传、文件版本审校与目录树叶子语义。
2. **拆分为多份前向迁移（`0020` 建 file、`0021` 建 board）**：被否决。`P2-E36` 后续票并行开发容易引起迁移号冲突；统一在 `0020_multi_type_documents.sql` 建齐 `file` 与 `board` 独立核心表更稳健。
3. **直接修改外部 `pdf-viewer` 仓库源码**：超出本仓库授权边界且破坏离线版本可溯源性，改为在本 ADR 记录已知限制并保持零外部修改。

## Follow-ups

- `P2-T170`（本票）：ADR-082、迁移 `0020`、OpenAPI `0.109.0`、文件流式上传、`Range` 安全下载、管理端批量上传与友好下载页（含 `.docx`/`.md` 一键转换入口）。
- `P2-T171`：自研 `pdf-viewer` 纯预览与图片/UTF-8 文本安全在线预览。
- `P2-T172`：文件上传新版本、历史恢复与轻量审校台。
- `P2-T173`：独立画板新建、就地懒加载草稿编辑与里程碑快照。
- `P2-T174`：Publication V3 向后兼容扩展与 `site-renderer` 三模式呈现。
- `P2-T175`：`.dfpkg` `formatVersion: 2` 无损迁移与跨格式导出忽略。
- `P2-T176`：双端搜索投影扩展（`file` / `board`）与 `z_core_change` 事件契约同步。

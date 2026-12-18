# ADR-078 — DocFabric 原生无损导入导出格式（`.dfpkg`）与 Space / Document 级无损迁移

- Status: Accepted（2026-12-18 经 `/grill-me` 三轮共 16 项产品与技术边界确认，并立项批次 `P2-E33`）
- Date: 2026-12-18
- Scope: `packages/package-schema`、`api/openapi.yaml`（`0.105.0`）、`backend/migrations/0014_native_package_transfer_jobs.sql`、`backend/internal/transfer/nativepkg`、`backend/internal/core`、`backend/internal/worker`、`apps/admin-web`、`backend/cmd/docfabric`
- Extends: [ADR-061](ADR-061-document-import-export-and-typst-publishing.md)（文档导入导出与传输任务底座）、[ADR-001](ADR-001-kdoc-stable-contract.md)（KDoc 稳定契约）、[ADR-018](ADR-018-snippet-revisions-references.md)（Snippet 精确修订引用）、[ADR-056](ADR-056-space-unified-tree-and-authoring.md)（`space_nodes` 统一目录树）、[ADR-064](ADR-064-drawing-board-block.md)（画板内容块）、[ADR-074](ADR-074-conditional-get-and-out-of-transaction-object-io.md)（事务外对象 I/O 约束）
- Spec: [native-lossless-package-spec.md](../design/native-lossless-package-spec.md)
- Plan: [native-lossless-package-plan.md](../plans/native-lossless-package-plan.md)
- Epic: [P2-E33](../issues/phase-2/README.md#p2-e33)（`P2-T152`～`P2-T157`）

---

## Context

1. **现有导出导入格式存在固有信息损失**：`ADR-061` 交付的 Markdown、Word（`.docx`）、Typst PDF（及后续 EPUB）面向人类阅读与外部办公软件互操作，外部格式表达力天然低于 `KDoc Schema V1`（`packages/kdoc-schema/schema.json`）与 DocFabric 领域模型，导致不可逆丢失：
   - KDoc 块级唯一稳定 `blockId`、精确 `occurrenceId`、多级列表 `start`、标题 `numbering`/`numberingStart`、表格列宽/合并单元格与边框透明度、嵌套容器（`columns`/`tabs`/`callout`/`details`/`steps`）完整语义；
   - Space 层面的 `space_nodes` 树结构、Folder 多语言 `labels`（`0011_space_folder_labels.sql`）、Space 封面图与默认受众/语言；
   - Document 层面的多语种 `DocumentVariant` 集合、`slug`、`audience`、`review_date`、`expiration_date`；
   - Project 级共享资源引用关系：`assets`（非图片附件、原文件名与 `default_alt_text`、`asset_folder`）、`drawings`（精确不可变 `drawing_revisions` 的 ViewSchema JSON + SVG + PNG）、`snippets`（精确已批准修订的多语言正文）；
   - 跨文档 `documentLink`（含 `blockId` 与 `occurrenceId`）与块摘录 `documentRef`。
2. **用户核心诉求**：需要一套 DocFabric 自有的专有原生导入导出格式，覆盖 **Knowledge Space（含可选子树）** 与 **单 Document** 两种粒度，在 DocFabric 系统之间（跨项目、跨实例或同空间归档恢复）实现真正意义上的内容与结构无损往返，而不是替代 PostgreSQL + S3 的底层运维灾备。
3. **写时强约束与 RBAC 事实**：
   - 保存 `document_working_copies` 时，后端强校验 `snippetRef` 必须指向目标 Project 中同 `locale` 且**已批准**的精确 Snippet Revision（`422`），而当前 `Editor` 角色无权批准 Snippet（仅 `Reviewer` / `Administrator` 可批准）；
   - 行内 `documentLink` 强校验目标 `documentId` 在目标 Project 存在、未软删除且导入者可读（`422`），而 `documentRef`、`apiRef` 与 KDoc `mention` 写时不做目标存在性校验；
   - 创建新 Space 仅限 Project `Administrator`（`403`）；
   - 单资产内容上限统一为 `8 MiB`，通用资产接口允许任意合法 MIME 类型，Space 封面图限定图片白名单。

---

## Decisions

### D1. 产品定位：内容级迁移、离线归档与模板复用

- 本格式定位于**内容级跨实例/跨项目迁移、离线归档与恢复、知识空间/文档模板分发**；导入始终以目标 Project / Space 为宿主体，适配目标环境的用户体系、ID 空间与权限边界。
- 明确**不替代** PostgreSQL + RustFS/S3 级别的物理冷备与运维级实例镜像。

### D2. 物理容器与正式平台契约（`.dfpkg`）

- 采用 **标准 ZIP 流式容器 + 统一专属扩展名 `.dfpkg`**（MIME 类型 `application/vnd.docfabric.package+zip`），与面向文本互操作的 `.zip`（Markdown 压缩包）明确区分。
- 将格式规范提升为平台级正式契约：新增独立 Schema 包 `packages/package-schema/`（JSON Schema + 正反例 fixtures + TS/Go 双向校验接入根 `validate-contracts` 门禁）。
- 包内采用统一目录布局，由 `manifest.json` 的 `kind: "space" | "document"` 与 `scope: "full" | "subtree" | "document"` 区分粒度：
  - `manifest.json`：`format: "docfabric.package"`、`formatVersion: 1`、`kind`、`scope`、`kdocSchemaVersion: 1`、`exportedAt`、`contentMode`（`"working_copy" | "approved"`）、`locales[]`、溯源信息 `source`、`stats` 与全量文件校验清单 `files: [{ path, sha256, bytes }]`；
  - `space.json`（仅 `kind: "space"`）：Space 元数据与完整 `space_nodes` 目录树（含 Folder 多语言 `labels`、排序 `position`、`slug`、`documentId`）；
  - `documents/<docId>/document.json` + `documents/<docId>/variants/<locale>.json`：文档基础元数据与各语种变体的 `title`、`audience` 及原始 `KDoc V1` JSON 正文；
  - `resources/{assets,drawings,snippets}.json` + 内容寻址去重目录 `blobs/<sha256>`（统一存放图片、附件、画板 Schema/SVG/PNG 二进制）。

### D3. “无损”数据边界与治理态重置

- **100% 无损范围**：
  - Space 元数据（`name`、`slug`、`description`、`default_audience`、`default_locale`、`cover_image_asset_id`）及 `space_nodes` 树骨架（含 Folder 多语言 `labels`、层级与顺序）；
  - Document 元数据（`slug`、`review_date`、`expiration_date`、`owner_user_id`（合规则保留））与选中（默认全部）`locale` 变体的 `title`、`audience` 及原始 KDoc V1 JSON（含全部 Block ID、Marks、表格/分栏/容器属性）；
  - 被实际引用到的 Project 级内容依赖自包含打包：`assets`（最新二进制、`name`、`media_type`、`default_alt_text`、`asset_folder` 名；单资产 ≤ `8 MiB`，附件保留任意合法 MIME）、`drawings`（被引用精确版本的 ViewSchema JSON + SVG + PNG + 标题与尺寸）、`snippets`（被引用精确已批准修订的多语言 KDoc 正文）。
- **明确不打包与治理态重置**：
  - 不打包 `sites` / `navigation` / `theme` / `publications`、`faqs`、`api_definitions` 本体（正文内 `apiRef` 保留原 `apiDefinitionId` / `operationId` 引用元数据）、回收站中软删除的文档/变体、`document_revisions` 历史版本流水、`document_editorial_decisions` 审校记录、`document_annotation_*` 行内批注评论，以及 Space/Document RBAC 权限表；
  - 导入落库统一创建/更新为 `draft` 状态 `WorkingCopy`，**绝不自动提审、自动批准文档或修改线上站点**，严守 DocFabric“编校批准与线上发布分离”的产品红线。

### D4. 导出内容源、多语言与子树裁剪规则

- **多语言默认全量**：Space 级与单文档级导出均**默认包含全部未删除 locale 变体**，同时支持传入 `locales[]` 按需筛选子集。
- **内容源切换**：支持 `working_copy`（默认）或 `approved`。选择 `approved` 时，仅收录存在已批准修订的文档/变体，无已批准修订的予以跳过并在导出摘要与告警中统计；仅因 `approved` 过滤变空的 Folder 保留骨架以维持目录结构（若整个作用域无任何可导出文档且无保留价值，则按既有规范处理）。
- **子树与零泄露裁剪**：Space 导出支持可选 `rootNodeId`（`scope: "subtree"`）；按调用者实时读权限过滤无权文档，无权文档及其独享资源**静默排除、零计数、零告警**。

### D5. 导入落点、冲突处理与多语言覆盖规则

- **Space 包双入口**：
  1. **Project 级「导入为新知识空间」**：新建独立 Space 并完整还原 Space 元数据与目录树；
  2. **已有 Space 级「导入到当前空间」**：将包内目录树挂载到目标 Space 根下或指定 Folder 下（不覆盖宿主 Space 自身元数据）。
- **单文档包双入口与跨类型兼容**：
  1. **Space / 文档管理页「导入为新文档」**：创建全新 Document 及其全部变体；
  2. **编辑器内「覆盖当前文档」**：携带强 `If-Match` 乐观锁覆盖当前 `WorkingCopy`（多语言包默认勾选当前正在编辑的 locale，允许用户按需勾选覆盖其他已有 locale 或补充缺失 locale）；
  3. **跨类型容错**：单文档 `.dfpkg` 上传至 Space 导入向导时自动兼容按「新建 1 篇文档」导入；Space `.dfpkg` 上传至单文档覆盖入口时直接明确报错拦截。
- **冲突一律「新建副本 + ID 重映射 + slug 避让」**：Space / Folder / Document 导入时均重新生成 ID（包内互链按 `oldId -> newId` 全量重映射），遇到 Space/Folder/Document `slug` 冲突时自动追加 `-2`、`-3` 后缀并在预检报告提示；**不提供** Space 级按原 ID/slug 原位覆盖合并。

### D6. Project 级资源去重与 Snippet 权限防线

- **Assets**：若目标 Project 存在相同 `sha256` 且未退休（`retired_at IS NULL`）的 `asset_version`，直接复用该 `asset_id`；否则新建 Asset 与 Version，恢复 `name`、`media_type`、`default_alt_text`，并按 `asset_folder` 名称自动匹配已有目录或新建同名目录（`lower(name)` 唯一）。
- **Drawings**：若目标 Project 存在同 `drawing_id + version` 且 `schema_sha256` 一致的记录，直接复用；否则在目标 Project 新建 Drawing（`version = 1`，还原 Schema/SVG/PNG/标题/尺寸）并重写 KDoc `drawingBlock.attrs.{drawingId, version}`。
- **Snippets（严格守卫 RBAC 边界）**：
  - 若目标 Project 已存在同 ID 或（同 `name` + 同 `locale` + 同 `body_sha256`）的已批准 Snippet Revision，直接复用并重映射 `snippetRef`；
  - 若缺失且需要新建：
    - 当导入者具备 `Reviewer` 或 `Administrator` 角色时，导入提交在目标 Project 自动创建 Snippet 并冻结批准为 `revision 1`，实现 `snippetRef` 100% 无损；
    - 当导入者仅为 `Editor` 时，**禁止越权自动批准**；预检阶段明确提示需要 `Reviewer`/`Administrator` 导入，同时提供显式可选开关「将缺失 Snippet 展开为普通 KDoc 块」（由作者明确授权有损内联降级）。

### D7. 跨范围 / 跨实例外部引用策略

- **包内文档互链（`documentLink` / `documentRef`）**：按 `oldDocId -> newDocId` 无损重映射，保留原 `blockId` 与 `occurrenceId`。
- **包外 `documentLink`（行内链接）**：若原 `documentId` 在目标 Project 存在、未软删除且当前导入者可读，则原样保留；否则（跨实例/缺失/无权）降级为普通文本（保留展示文字），并记录断链告警，不违背写时强校验。
- **包外 `documentRef` / `apiRef` / `mention`**：目标在当前环境有效则保留关联；缺失时利用现有写时允许落库的特性**原样保留 KDoc 节点**并在预检报告提示，由后续治理健康检查追踪。
- **`owner_user_id` / `owner_team_id`**：在目标 Project 有效且合规即保留；否则自动置空（`null`）并记录告警，不阻断导入。

### D8. 完整性校验与版本演进

- 导入解析必须**逐文件校验 `manifest.json.files[]` 中的 `sha256` 与字节数**，任一文件缺失、多余篡改或校验和不匹配即整包拒绝；同步执行既有 ZIP Bomb 膨胀比（`20:1`）、树深（`10`）、单资产（`8 MiB`）与单篇正文字节上限（`20 MiB`）防线。
- 当 `formatVersion > 1` 或 `kdocSchemaVersion > 1` 时拒绝导入并提示升级系统；同大版本内新增未知可选字段向前忽略以支持向后兼容。

### D9. 执行通道、权限矩阵与 All-or-Nothing 原子性

- **权限与归档矩阵**：
  - 单文档导出：有读权的 `Viewer` / `Reviewer` / `Editor` / `Administrator`（已归档允许）；
  - Space 级导出：`Editor` / `Administrator`（已归档允许）；
  - 导入到已有 Space / 单文档导入与覆盖：`Editor` / `Administrator`（已归档返回 `409 ARCHIVED`）；
  - Project 级导入为新 Space：**仅限 Project `Administrator`**（与 `CreateSpace` 对齐，已归档返回 `409 ARCHIVED`）。
- **执行通道**：
  - 单文档导出：Core 同步流式直出 `.dfpkg`；
  - 单文档导入：Core 同步两步确认（`preview` → `apply`/`commit`，覆盖携带 `If-Match`）；
  - Space 级导出与导入：复用 `document_transfer_jobs` 异步任务框架，新增迁移 `0014_native_package_transfer_jobs.sql` 扩展 `job_type`（`export_space_native`、`import_space_native`、`import_new_space_native`），导入走 `preview`（暂存 `1h`）→ `commit`（Worker 异步执行）。
- **强原子性（All-or-Nothing）**：Space 级导入 Worker 严格遵循 `ADR-074` 对象 I/O 移出事务约束：先在事务外流式上传本次新增的 `blobs` 到 RustFS，再在单个 PostgreSQL 事务内完成 Space / Folder / Document / WorkingCopy / Asset / Drawing / Snippet 权威落库；若事务回滚失败，尽力清理本次新写入的对象存储孤立键，绝不留下部分成功的残缺空间或悬空互链。

### D10. Admin Web 与 `docfabric` CLI 触点

- Admin Web 无缝集成 5 处入口（`<DocumentExportMenu>`、`<ImportOverwriteModal>`、`<ExportSpaceModal>`、`<ImportSpaceWizardModal>`、Project 空间管理页「导入为新知识空间」+ `<TransferJobsDrawer>`），文案严格面向非技术作者（不暴露 AST、S3、Schema、WorkingCopy 等内部词）。
- `backend/cmd/docfabric/` 同步扩展原生包导出/导入命令，保持纯 Go 标准库静态构建与既有退出码约定（`ADR-070`）。

---

## Consequences

### Positive
- DocFabric 首次拥有全链路 100% 保真的跨项目/跨实例内容搬迁与离线归档能力，Block ID、嵌套容器、表格高级属性、多语言变体、多语言 Folder 标签、画板精确版本与 Snippet 精确引用均无损保留。
- 复用 `document_transfer_jobs`、RustFS 暂存清理、ZIP Bomb 防护、`KdocDiffView` 与 `<TransferJobsDrawer>`，工程增量高度可控且安全边界一致。
- 严格遵守 `Editor` 禁批 Snippet、`Administrator` 专属新建 Space、导入只落 `draft`、强事务原子性等核心产品不变量。

### Trade-offs & Risks
- **强事务全量提交对超大 Space 的锁持有时间**：单个 Space 最多 `1000` 篇文档在同一 PostgreSQL 事务内落库时，需注意遵循 `organizations -> projects -> resources` 锁顺序与合理批量写入，避免长事务拖慢同项目其他并发操作。
- **Editor 角色遇到缺失 Snippet 的体验摩擦**：由于严守 RBAC 不越权批准，若包内含目标项目缺失的 Snippet，Editor 需选择升级权限（交 Reviewer/Admin 导入）或显式勾选内联降级；预检界面需把两种选择解释清楚。
- **跨实例 `apiRef` / `documentRef` / `mention` 的悬空残留**：允许落库意味着跨实例导入后这些引用在目标环境可能暂时失效，依赖治理健康检查（Broken Link）引导作者后续修正。

---

## Alternatives Considered

1. **拆分为两个文件后缀（`.dfspace` 与 `.dfdoc`）**：否决。增加用户认知与前端分发逻辑碎片化，统一 `.dfpkg` + `manifest.kind` 更简洁且易于未来扩展新包类型。
2. **单文件 JSON（二进制 Base64 内联）**：否决。大附件与多画板场景下 Base64 膨胀约 33% 且无法流式解压校验，容易引发内存尖峰。
3. **运维级全量快照（连同 `document_revisions`、批注、RBAC 与已批准状态原样导入）**：否决。跨实例迁移时用户与权限主体往往不互通，且直接写入 `approved` 状态会绕过目标环境审校防线。
4. **允许 Editor 在原生导入时自动创建并批准 Snippet `revision 1`**：否决。等同于为 Editor 打开越权产生已批准复用内容的旁路，违背既定权限模型。
5. **Space 级按原 ID / slug 原位覆盖合并**：否决。极易在误操作时冲毁他人正在编辑的草稿或关联已发布修订的文档树，统一采用新建副本 + 自动避让更安全。
6. **Space 导入采用逐篇部分提交**：否决。一旦中途失败会导致包内 `documentLink` / `documentRef` 断链与半残树结构，违背无损承诺。

---

## Follow-ups

- 功能设计规格：[native-lossless-package-spec.md](../design/native-lossless-package-spec.md)
- 实施计划：[native-lossless-package-plan.md](../plans/native-lossless-package-plan.md)
- 任务批次：[P2-E33](../issues/phase-2/README.md#p2-e33)（`P2-T152`～`P2-T157`，当前 `Planned`）

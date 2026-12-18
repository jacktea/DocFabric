# DocFabric 原生无损导入导出格式（`.dfpkg`）— 功能规格（Spec）

- 状态：**Approved — 2026-12-18 经 `/grill-me` 三轮共 16 项边界确认，规划批次 `P2-E33`（`P2-T152`～`P2-T157`，当前全部 `Planned`）**
- 关联决策：[ADR-078](../adr/ADR-078-native-lossless-package-format.md)（并延伸 [ADR-061](../adr/ADR-061-document-import-export-and-typst-publishing.md)）
- 实施计划：[native-lossless-package-plan.md](../plans/native-lossless-package-plan.md)
- 契约基线：OpenAPI `0.104.0` → **`0.105.0`** ｜ 迁移 `0013` → **`0014_native_package_transfer_jobs.sql`** ｜ 新增 **`packages/package-schema/`**

---

## 1. 总体边界与产品不变量

1. **产品定位**：`.dfpkg` 是 DocFabric 专有的原生内容归档与迁移包格式，用于 **Space 级（整库或子树）** 与 **单 Document 级** 在跨实例、跨项目或同空间内的无损内容搬运、离线归档恢复与模板复用，不替代数据库物理备份。
2. **严守 KDoc V1 封闭契约**：包内所有文档与 Snippet 正文必须严格符合 `packages/kdoc-schema/schema.json`（KDoc V1），导入写库前必须 100% 通过 `backend/internal/kdoc` 全部结构与写时语义校验。
3. **编校批准与发布分离**：导入生成的全部文档与变体统一落为 **`draft` 状态的 `WorkingCopy`**，**绝不**自动生成 `document_revisions`、提交审核、批准修订或触发站点构建/激活。
4. **权限与安全边界不可绕过**：
   - `folder` 仅表示内容目录树组织，不产生 ACL 继承；
   - 导入新建 Space 严格限定为 Project `Administrator`；
   - `Editor` 绝不可通过导入包越权创建已批准的 Snippet Revision；
   - 无权限访问的文档在 Space 导出时零泄露静默排除（不计入统计与告警）。
5. **作者界面语言约束**：Admin Web UI 不向作者暴露 `KDoc`、`AST`、`S3`、`RustFS`、`Schema`、`WorkingCopy`、`SHA-256` 等内部实现术语，统一使用“DocFabric 原生包（`.dfpkg`）”、“草稿/已发布核准版本”、“文档结构/资源依赖”等自然表达。

---

## 2. `.dfpkg` V1 文件格式契约

### 2.1 容器、后缀与媒体类型

- **文件扩展名**：`.dfpkg`（标准 ZIP 流式归档）
- **HTTP MIME 类型**：`application/vnd.docfabric.package+zip`
- **契约包位置**：`packages/package-schema/`（包含 `manifest.schema.json`、`space.schema.json`、`document.schema.json`、`variant.schema.json`、`resources.schema.json` 与正反例 fixtures）

### 2.2 包内目录结构

```text
example.dfpkg (ZIP archive)
├── manifest.json                         # 必填：包元信息、粒度、版本、统计与全量文件 SHA-256 清单
├── space.json                            # 仅 kind = "space" 时存在：Space 元数据与 space_nodes 目录树
├── documents/
│   └── <docId>/
│       ├── document.json                 # 文档级元数据（slug, reviewDate, expirationDate, owner 等）
│       └── variants/
│           └── <locale>.json             # 单语种变体（title, audience, body: KDoc V1）
├── resources/
│   ├── assets.json                       # 被引用素材清单（name, mediaType, defaultAltText, folderName, sha256）
│   ├── drawings.json                     # 被引用画板精确版本清单（title, widthPx, heightPx, 三产物 sha256）
│   └── snippets.json                     # 被引用复用内容精确已批准修订清单（name, revision, locales）
└── blobs/
    └── <sha256>                          # 按内容 SHA-256 去重存储的所有二进制（图片、附件、画板 Schema/SVG/PNG）
```

### 2.3 核心 JSON 文件规范

#### (1) `manifest.json`
| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `format` | string | 是 | 固定常量 `"docfabric.package"` |
| `formatVersion` | integer | 是 | 当前固定 `1`；高于系统支持版本直接拒绝并提示升级 |
| `kind` | enum | 是 | `"space"` \| `"document"` |
| `scope` | enum | 是 | `"full"`（整空间）\| `"subtree"`（空间子树）\| `"document"`（单篇文档） |
| `kdocSchemaVersion` | integer | 是 | 当前固定 `1`；高于系统支持版本直接拒绝 |
| `exportedAt` | string (RFC3339) | 是 | 导出时间戳 |
| `contentMode` | enum | 是 | `"working_copy"` \| `"approved"` |
| `locales` | string[] | 是 | 实际打包包含的语种集合（如 `["zh-CN", "en"]`） |
| `source` | object | 是 | 溯源元数据：`{ organizationId?, projectId?, spaceId?, rootNodeId?, rootDocumentId? }`（仅作溯源参考，导入不强制绑定） |
| `stats` | object | 是 | `{ documentCount, variantCount, folderCount, assetCount, drawingCount, snippetCount, blobCount, skippedUnapprovedCount }` |
| `files` | array | 是 | 除 `manifest.json` 自身外包内所有文件的清单：`[{ path, sha256, bytes }]` |

#### (2) `space.json`（仅 `kind = "space"`）
- `space`：`{ originalId, name, slug, description, defaultAudience, defaultLocale, coverImageAssetId? }`
- `nodes`：按先序（父先于子、同层按 `position` 升序）排列的节点列表：
  - `originalId`、`kind`（`"folder" | "document"`）、`parentOriginalId`（可空）、`position`（`>= 1`）
  - 当 `kind = "folder"`：`name`、`slug?`、`labels`（`Record<locale, string>`）
  - 当 `kind = "document"`：`documentId`（与节点 `originalId` 一致）

#### (3) `documents/<docId>/document.json` 与 `variants/<locale>.json`
- `document.json`：`{ originalId, slug?, reviewDate?, expirationDate?, ownerUserId?, createdAt?, updatedAt? }`
- `variants/<locale>.json`：`{ locale, title, audience, sourceState ("working_copy"|"approved"), sourceRevisionNo?, body: <KDoc V1 JSON> }`

#### (4) `resources/{assets,drawings,snippets}.json`
- `assets.json`：`[{ originalId, name, mediaType, byteSize, sha256, defaultAltText?, folderName?, blobPath }]`
- `drawings.json`：`[{ originalId, version, title, widthPx, heightPx, extractedText?, schemaSha256, schemaBytes, schemaBlobPath, svgSha256, svgBytes, svgBlobPath, pngSha256?, pngBytes?, pngBlobPath? }]`
- `snippets.json`：`[{ originalId, name, revision, variants: [{ locale, bodySha256, body: <KDoc V1 JSON> }] }]`

### 2.4 完整性、版本兼容与安全防线

| 检查项 | 规则与阈值 | 违规处理 |
| --- | --- | --- |
| 文件清单与 SHA-256 | `files[]` 必须与 ZIP 实体（除 `manifest.json`）1:1 匹配且逐字节核对 `sha256` + `bytes` | 整包拒绝，返回 `422 PACKAGE_INTEGRITY_FAILED` |
| 路径安全 | 禁止 `..`、绝对路径、符号链接或重复条目 | 整包拒绝，返回 `422 INVALID_PACKAGE_STRUCTURE` |
| 版本兼容 | `formatVersion > 1` 或 `kdocSchemaVersion > 1` 拒绝；同大版本内未知可选字段向前忽略 | 返回 `422 UNSUPPORTED_PACKAGE_VERSION` |
| ZIP Bomb / 规模上限 | 膨胀比 `<= 20:1`、文件总数 `<= 8000`、文档数 `<= 1000`、树深度 `<= 10` | 返回 `422 TRANSFER_LIMIT_EXCEEDED` |
| 资源上限 | 单个资产 `<= 8 MiB`（附件允许任意合法 MIME）；单篇 KDoc JSON `<= 20 MiB`；画板 Schema/SVG `<= 4 MiB`、PNG `<= 8 MiB` | 返回 `422 ASSET_TOO_LARGE` / `VALIDATION_FAILED` |

---

## 3. 数据无损范围与排除清单

| 实体 / 字段 | 导出行为 | 导入行为 | 说明 |
| --- | --- | --- | --- |
| `spaces` 基础信息与 `cover_image_asset_id` | 完整导出 | 「导入新空间」完整还原（slug 撞车加 `-2`）；「导入已有空间」不覆盖宿主元数据 | `cover_image_asset_id` 自动映射重建后的 Asset ID |
| `space_nodes` 目录树与 Folder `labels` | 完整导出（含顺序、slug 与多语言 `labels`） | 全部生成新 ID 还原整棵树；slug 撞车同级加 `-2` | 支持子树导出并重根（root 上级剪断） |
| `documents` 与 `document_variants` / `working_copies` | 导出未软删除文档及选中（默认全部）locale 的 `title`/`audience`/KDoc V1 | 新建 Document/Variant 统一落为 `draft` WorkingCopy；编辑器覆盖支持选定 locale 覆写或补齐 | 保留全部 Block ID、Marks、表格/分栏/嵌套容器 |
| `assets`（图片与附件） | 按引用收集最新资产二进制、MIME、`default_alt_text` 与 `asset_folder` 名 | 同 Project 未退休 `sha256` 复用，否则新建并按名匹配/新建 `asset_folder` | 封面图仍校验图片白名单，正文附件支持任意合法 MIME |
| `drawings`（精确版本） | 打包 `drawingBlock` 绑定 `(drawingId, version)` 的 Schema + SVG + PNG | 同 Project 同 ID+Version 且 `schema_sha256` 一致则复用，否则新建 `v1` 并重写引用 | 不导出未被引用的画板历史版本 |
| `snippets`（精确已批准修订） | 打包 `snippetRef` 绑定 `(snippetId, revision, locale)` 已批准 KDoc | 复用或自动建档批准（见 §5.3） | 严格守卫 `Editor` 不可批准 Snippet 边界 |
| `documentLink` / `documentRef` | 原样保留目标 ID、`blockId`、`occurrenceId` | 包内互链无损重映射；包外规则见 §5.4 | 保证包内跨文档跳转与摘录完整延续 |
| `apiRef` / `mention` | 原样保留 ID | 若目标存在则保留关联；缺失原样保留 KDoc 节点并在预检告警 | 不触发写时阻塞，由治理健康检查提醒 |
| `owner_user_id` / `owner_team_id` | 导出原始 ID | 目标 Project 有效且合规则保留；否则自动置空并记告警 | 避免跨实例用户缺失导致导入失败 |
| `document_revisions` / `editorial_decisions` / `annotations` | **不导出** | **不导入** | 定位内容级迁移而非历史审计迁移 |
| `sites` / `publications` / `faqs` / `api_definitions` 本体 / RBAC / 回收站 | **不导出** | **不导入** | 站点与权限属于宿主环境治理职责 |

---

## 4. 导出行为规范

1. **单文档同步导出**：
   - 端点：`POST /api/v1/documents/{documentId}/export` 增加 `format: "native_package"`。
   - 参数：`locales?: string[]`（为空或省略表示导出该文档全部未软删除 locale）、`source?: "working_copy" | "approved" | "revision"`（默认 `working_copy`；指定 `revision` 时需传 `revisionNo` 与单个 `locale`）。
   - 返回：`200 OK`，`Content-Type: application/vnd.docfabric.package+zip`，`Content-Disposition: attachment; filename="<slug-or-title>.dfpkg"`，摘要/告警头 `X-DocFabric-Export-Warnings`。
2. **Space / 子树异步导出**：
   - 端点：`POST /api/v1/spaces/{spaceId}/export-jobs` 增加 `format: "native_package"`。
   - 参数：`locales?: string[]`（默认全部）、`contentMode: "working_copy" | "approved"`（默认 `working_copy`）、`rootNodeId?: string`（可选子树根 Folder 或 Document）。
   - 过滤与空目录策略：
     - `contentMode = "approved"` 时，跳过尚未批准的变体/文档并记入 `skippedUnapprovedCount` 与告警清单；仅因该过滤而变空的 Folder **予以保留**，维持原目录骨架；
     - 无权限文档**静默排除**（不计入任何计数与告警），且仅收集有权文档引用到的 Assets / Drawings / Snippets。
   - 产物写入 RustFS `transfer/exports/.../*.dfpkg`，保留 24 小时后由 Worker 自动清理。

---

## 5. 导入行为、冲突处理与跨实体重映射规范

### 5.1 四种导入入口与跨类型容错

| 入口 | 接受包类型 | 执行模式 | 行为说明 |
| --- | --- | --- | --- |
| **Project 级导入为新 Space** | 仅 `kind: "space"` | 异步（`preview` 暂存 1h → `commit` 进 Worker） | 创建全新 Space，还原 Space 元数据与完整树（`scope: "subtree"` 亦按整树导入新空间） |
| **已有 Space 级导入到当前空间** | `kind: "space"` 或兼容 `kind: "document"` | 异步（Space 包） / 同步（单文档包） | 挂载到目标 Space 根或指定 `parentNodeId` Folder 下，不修改宿主 Space 元数据 |
| **编辑器内覆盖当前文档** | 仅 `kind: "document"`（**Space 包直接拦截报错 `422`**） | 同步两步（`preview` → `If-Match` `apply`） | 默认勾选当前正在编辑的 locale，支持多选覆盖其他已有 locale 或新建包内额外 locale |
| **冲突与重复导入策略** | 所有新建类入口 | — | 全部重生成 Folder/Document ID，Space/Folder/Document `slug` 撞车时自动追加 `-2`、`-3` 后缀并告警 |

### 5.2 Assets 与 Drawings 去重判定

- **Assets**：查询目标 Project 中 `asset_versions.sha256 = pkgAsset.sha256` 且关联资产未退休（`asset_cleanup_candidates.retired_at IS NULL`）的最新记录；命中则直接复用 `asset_id`，未命中则新建 `assets` + `asset_versions`（并按 `folderName` 匹配或新建 `asset_folders`）。
- **Drawings**：查询目标 Project 中 `drawing_id = pkgDrawing.originalId AND version = pkgDrawing.version AND schema_sha256 = pkgDrawing.schemaSha256`；命中则复用，否则新建 Drawing（`version = 1`）并重写 KDoc `drawingBlock.attrs.{drawingId, version}`。

### 5.3 Snippets 复原与 RBAC 权限防线

1. **复用判定**：优先匹配目标 Project 中 `id = pkgSnippet.originalId` 且所有引用 `(locale, revision)` 存在已批准且 `body_sha256` 一致的修订；否则按 `(name, locale, body_sha256)` 匹配目标 Project 任意已批准修订；若命中则直接重映射 `snippetRef`。
2. **目标 Project 缺失时**：
   - 若调用者具备 **`Reviewer` 或 `Administrator`** 角色：Worker/Core 自动创建对应 Snippet 并冻结批准为 `revision 1`（按包含的各个 locale 写入 `snippet_revisions` 含 `approved_at`/`approved_by`），重写 `snippetRef` 为新 `(snippetId, 1)`，实现 **100% 无损**。
   - 若调用者仅为 **`Editor`**：预检标记 `requiresReviewerForSnippets: true` 并列出缺失 Snippet 清单；默认阻断需要自动批准的提交（`403 SNIPPET_APPROVAL_FORBIDDEN`），除非请求在 `commit`/`apply` 时显式携带 `snippetFallbackMode: "inline_expand"`（前端提供明确风险确认复选框），此时将缺失的 `snippetRef` 展开为其自身 KDoc 块内容并重分配唯一 `blockId`。

### 5.4 外部引用分类型处理

| 引用类型 | 包内目标 | 包外目标（目标环境存在且可读） | 包外目标（缺失 / 无权 / 跨实例） |
| --- | --- | --- | --- |
| `documentLink`（行内） | 重映射 `documentId`（保留 `blockId`、`occurrenceId`） | 原样保留 | **降级为普通文本**（保留展示字面，移除 link mark）+ 告警 `dangling_document_link_flattened` |
| `documentRef`（块摘录） | 重映射 `documentId`（保留 `blockId`） | 原样保留 | 原样保留 KDoc 节点 + 告警 `unresolved_document_ref` |
| `apiRef` | — | 原样保留 | 原样保留 KDoc 节点 + 告警 `unresolved_api_ref` |
| `mention` | — | 原样保留 | 原样保留 KDoc 节点 + 告警 `unresolved_mention` |
| `owner_user_id` / `owner_team_id` | — | 目标项目合规即保留 | 自动置空（`null`）+ 告警 `unresolved_owner_cleared` |

---

## 6. 权限矩阵与归档态行为

| 操作 | `Viewer` | `Reviewer` | `Editor` | `Administrator` | 已归档 Project / Space |
| --- | --- | --- | --- | --- | --- |
| 单文档原生导出 | 允许（按文档读权） | 允许（按文档读权） | 允许（按文档读权） | 允许 | **允许** |
| Space / 子树原生导出 | `403` | `403` | 允许（零泄露裁剪） | 允许 | **允许** |
| 已有 Space 导入 / 单文档覆盖 | `403` | `403` | 允许（缺 Snippet 时只可显式内联展开） | 允许（可自动新建并批准 Snippet） | **`409 ARCHIVED`** |
| Project 级导入为新 Space | `403` | `403` | `403` | **仅限 Project Admin** | **`409 ARCHIVED`** |

---

## 7. OpenAPI `0.105.0` 契约增量与迁移 `0014`

### 7.1 数据库迁移（`backend/migrations/0014_native_package_transfer_jobs.sql`）

仅前向修改 `document_transfer_jobs` 的两项 `CHECK` 约束（`space_id` 本身已可空，无需改列）：
- `document_transfer_jobs_job_type_check` 增加：`'export_space_native'`、`'import_space_native'`、`'import_new_space_native'`；
- `document_transfer_jobs_direction_type_check` 同步允许 `direction = 'export'` 对应 `'export_space_native'`，`direction = 'import'` 对应 `'import_space_native' | 'import_new_space_native'`。

### 7.2 OpenAPI 增量接口

- **扩展现有导出端点**：
  - `POST /documents/{documentId}/export`：`format` 增加 `"native_package"`，支持 `locales?: string[]`、`source?: "working_copy" | "approved" | "revision"`。
  - `POST /spaces/{spaceId}/export-jobs`：`format` 增加 `"native_package"`，支持 `locales?: string[]`、`contentMode`、`rootNodeId`。
- **扩展现有导入端点**：
  - `POST /spaces/{spaceId}/import/preview` & `/commit`：`format` 支持 `"native_package"`（可自动识别 `.dfpkg`），预检返回原生包统计（文档/语种/文件夹/资源复用 vs 新建/缺失 Snippet/外部告警/slug 避让预览）；`commit` 支持 `parentNodeId`、`snippetFallbackMode: "strict" | "inline_expand"`。
  - `POST /documents/{documentId}/import/preview` & `/apply`：`format` 支持 `"native_package"`（Space 包返回 `422 INVALID_PACKAGE_KIND`）；`preview` 返回包内 `locales` 与每个 locale 的 KDoc 对比基线；`apply` 接收 `selectedLocales[]`、`snippetFallbackMode` 与强 `If-Match`。
- **新增 Project 级导入 Space 端点**：
  - `POST /projects/{projectId}/spaces/import/preview`（`multipart/form-data` 上传 `.dfpkg`，校验 `kind == "space"` 与 Project Admin 权限，暂存 RustFS `1h` 返回 `previewJobId` 与新 Space 预览信息含冲突后建议 `slug`）；
  - `POST /projects/{projectId}/spaces/import/commit`（接收 `previewJobId`、可选覆盖目标 Space `name`/`slug`，入队 `import_new_space_native` 返回 `202`）。

---

## 8. All-or-Nothing 事务与对象存储一致性

遵循 `ADR-074` 事务外对象 I/O 原则，Space 级导入 Worker（及新建 Space 提交）固定分三阶段执行：
1. **阶段 A（事务外流式解包与去重上传）**：逐文件验证 `manifest.json` SHA-256 与安全限制，核对目标 Project 已有 `sha256` 资产与画板，仅将**新增**二进制 blob 上传至 RustFS（记录本次新写对象键列表 `uploadedKeys[]`）。
2. **阶段 B（单个 PostgreSQL 事务权威落库）**：按 `organizations -> projects -> resources` 加锁顺序，原子写入新 Space / `space_nodes` / `documents` / `document_variants` / `document_working_copies` / `assets` / `asset_versions` / `asset_folders` / `drawings` / `drawing_revisions` / `snippets` / `snippet_revisions` 并更新 `document_transfer_jobs` 为 `succeeded`。
3. **阶段 C（失败补偿）**：若阶段 B 任一步骤失败（唯一键/约束/取消/超时），事务自动全量回滚，随后在 `defer` 中尽力删除 `uploadedKeys[]`，保证目标空间与项目零残缺数据。

---

## 9. Admin Web 5 大交互入口与状态矩阵

| 入口组件 | 交互行为 | 状态与异常要求 |
| --- | --- | --- |
| `<DocumentExportMenu>` | 增加「导出为 DocFabric 原生包（`.dfpkg`）」项，可选语种范围与内容源（当前草稿/最新核准/历史版本） | 加载防重入、无权只读正确展示/禁用、归档允许导出 |
| `<ImportOverwriteModal>` | 支持拖入 `.dfpkg`；展示包内语种复选框（默认仅勾当前语种），支持按语种切换 `KdocDiffView` 对比；缺失 Snippet 时对 Editor 提示权限限制或提供展开确认 | 传入 Space 包时明确提示错误；`If-Match` `412` 弹出标准冲突恢复弹窗；键盘焦点闭环 |
| `<ExportSpaceModal>` | 增加「DocFabric 原生包（`.dfpkg`）」格式，提供语种多选（默认全选）、内容源与可选目录范围 | Viewer/Reviewer 隐藏入口；提交后打开 `<TransferJobsDrawer>` |
| `<ImportSpaceWizardModal>` | 支持拖入 `.dfpkg`（兼容单篇原生包），预检步骤展示将新建的目录与文档数、复用/新建资源数、需注意的外部链接或负责人置空告警、Snippet 处理模式 | 归档状态禁用并提示原因；大文件上传进度可取消 |
| Project 空间列表页 | 仅向 Project `Administrator` 展示「导入为新知识空间（`.dfpkg`）」按钮，走两步预检确认（允许微调新空间名称与访问路径）并由 `<TransferJobsDrawer>` 跟踪 | 非 Admin 隐藏入口（服务端同样返回 `403`）；响应式 1440/390 布局无溢出 |

---

## 10. `docfabric` CLI 原生命令规范

- 沿用 `backend/cmd/docfabric/` 纯 Go 标准库构建（零新增外部依赖）与稳定退出码（`0` 成功、`1` 运行时/服务错误、`2` 用法错误、`3` 未认证、`4` 权限不足、`5` 冲突/归档、`6` 校验失败）。
- 新增子命令与选项：
  - `docfabric doc export --doc <id> --format native --output <file.dfpkg> [--locale zh-CN,en] [--source working_copy|approved]`
  - `docfabric doc import --doc <id> --file <file.dfpkg> [--locales zh-CN] [--if-match <etag>] [--snippet-fallback inline_expand] [--yes]`
  - `docfabric space export --space <id> --format native --output <file.dfpkg> [--root-node <id>] [--locale zh-CN,en] [--mode working_copy|approved] [--wait]`
  - `docfabric space import --project <id> --file <file.dfpkg> [--new-space] [--name ...] [--slug ...] [--yes] [--wait]`（向已有 Space 导入时传 `--space <id> [--parent-node <id>]`）
- 大文件上传与下载均采用流式 HTTP I/O，不将整个 `.dfpkg` 整包读入内存。

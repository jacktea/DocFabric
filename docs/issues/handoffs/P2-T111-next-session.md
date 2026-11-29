# P2-T111 Handoff — Core 两步预检与落盘服务、图片去重/SSRF 抓图与 Worker 批量导入（阶段 2 第三项）

- 生成时间：2026-11-30
- 基线分支与提交：`codex/document-import-export`（`P2-T103`～`P2-T110` 已完成并**本地提交**，未 push）
- 下一待执行任务：**[`P2-T111`](../phase-2/P2-T111.md)**（Core 两步预检与落盘服务、图片去重/SSRF 抓图与 Worker 批量导入），在 [registry.json](../registry.json) 处于 **`Ready`**，等待新会话用户授权启动

## 1. 当前进度摘要

阶段 1 `P2-E24` 已收口；阶段 2 `P2-E25` 已完成前两项：
- **`P2-T109`**（Done / `self_review_passed`）：OpenAPI `0.89.0`（242 操作 / 790 cases / 1802 protocol cases / 50 sequences），4 个导入端点、27 个 Schema、5 个导入错误码、19 项 `ImportWarningCode`、策略先行护栏（`Editor+`、归档 `409`、不可见 `404`），零数据库迁移变更（66 迁移 / 133 表）。
- **`P2-T110`**（Done / `self_review_passed`，证据 [P2-T110.md](../evidence/P2-T110.md)）：纯 Go 导入解析引擎已落地并全绿通过 `go test -v ./internal/transfer/...` 与根级全部门禁。

## 2. 关键代码与契约锚点（`P2-T111` 直接依赖）

### 2.1 `P2-T110` 提供的纯 Go 解析 API（直接调用，勿重复造轮子）

- `backend/internal/transfer/import_model.go`：
  - `transfer.ValidateKDocBody(body map[string]any) error`
  - `transfer.ToCoreAPIKDoc(body map[string]any) (coreapi.KDoc, error)`
  - `transfer.SHA256Hex(data []byte) string`
  - `transfer.SniffImportImageMediaType(data []byte, filename string) (string, bool)`
  - `transfer.NewImportWarning(...)` / `transfer.NewImportBlockingError(...)`
- `backend/internal/transfer/markdown/parse.go`：
  - `markdown.Parse(raw []byte, opts markdown.ParseOptions) (*markdown.ParsedDocument, error)`
    - 返回 `SuggestedTitle`、`Body`（`image.attrs.assetId` 填 `PlaceholderAssetId`）、`Images []coreapi.ImportImageRef`、`ImageBytes map[string][]byte`、`Warnings []coreapi.ImportWarning`、`LinkStats`、`SourceSHA256`、`ByteSize`。
- `backend/internal/transfer/markdown/zip_parse.go`：
  - `markdown.ParseArchive(zipBytes []byte, opts markdown.ArchiveParseOptions) (*markdown.ParsedArchive, error)`
    - 传入 `ParentDepth`（由 `space_nodes` 目标 `parentNodeId` 实算）自动执行 `ParentDepth + depth <= 10` 拦截；
    - 返回 `State`（`ready` | `blocked`）、`Tree`、`Documents`、`OrderedDocs`（已按父到子拓扑排好序！）、`Images`、`ImageBytes`、`LinkStats`、`Warnings`、`BlockingErrors`；
    - 提供 `archive.ToArchiveImportPreview(previewJobID, expiresAt)` 直接生成契约响应结构。
- `backend/internal/transfer/docx/parse.go`：
  - `docx.Parse(docxBytes []byte, opts docx.ParseOptions) (*docx.ParsedDocument, error)`
    - 返回 `SuggestedTitle`、`Body`、`Images`（`kind: embedded`）、`ImageBytes`、`Warnings`、`SourceSHA256`、`ByteSize`。

### 2.2 占位符替换与 SHA-256 图片去重落地要点

- 预览阶段：`Parse` / `ParseArchive` / `docx.Parse` 在 KDoc `image.attrs.assetId` 与 `ImportImageRef.PlaceholderAssetId` 写入确定性占位符 `imp_img_<hex>`。
- **P2-T111 落地替换**：
  1. 查询 Project 内活跃 Asset（按内容 SHA-256 哈希去重）：命中则直接复用既有 `assetId`，并在预览/结果中填充 `ResolvedAssetId` + 记录 `ImportWarningImageDeduplicated`；未命中则校验大小与格式白名单后写入 RustFS 与 `assets` 表（支持可选 `assetFolderId`）。
  2. Markdown 外部 `http(s)://` 图片：当 `importExternalImages=true` 时复用 `backend/internal/core/asset_import.go` 的 SSRF 防护与大小上限抓取并同样走 SHA-256 去重入库；抓取失败或 `importExternalImages=false` 时，将对应 `image` 块安全降级为普通超链接段落（保留 alt 文案与 URL，若原 URL 不符 KDoc `link` 正则则降级纯文本），并记 `external_image_fetch_failed` / `external_image_skipped`，绝不阻断导入。
  3. 同步写入/落库前，遍历 KDoc `body` 将所有 `image.attrs.assetId` 中的 `PlaceholderAssetId` 替换为真实 `assetId`（若有无字节且无法解析的本地引用如单篇 `.md` 中的 `./missing.png`，安全降级为 `[图片不可用: ...]` 段落 + `image_unavailable`），再过一次 `transfer.ValidateKDocBody` 后写入。
  4. 批量 ZIP 在 Worker 中按 `archive.OrderedDocs` 父到子顺序创建 `space_nodes`（处理 `directoryFolded` 与 `folder`/`document`），为每篇生成真实 `documentId`（`placeholderDocID -> realDocID` 映射），并将 KDoc 内 `documentLink.attrs.documentId` 从 `PlaceholderDocID` 重写为真实 `documentId` 后写 `WorkingCopy`！

### 2.3 必须清理的 `core:integration` 豁免

`scripts/core-integration.mjs` 目前有 4 个操作的闭集豁免：

```js
const runtimePendingOperations = [
  "previewSpaceImport",
  "commitSpaceImport",
  "previewDocumentImport",
  "applyDocumentImport",
];
```

**`P2-T111` 接线真实处理器后，必须删除这条豁免并让 `pnpm core:integration` 对 242 个操作 100% 产生真实 HTTP 抓包（含 2xx 成功、403/404/409/410/412/413/422 矩阵）。**

## 3. 非目标边界（Non-goals for P2-T111）

- 不修改 `apps/admin-web`（归 `P2-T112`）。
- 绝不自动创建 Revision、自动提审、自动批准或触碰已激活站点 Publication（`revisionCreated` 恒 `false`）。
- 尽量不新增数据库迁移（`0066` 已含导入所需列与约束；如确实缺少索引/列，必须先核对 `0066` 并严格按前向迁移原则评估）。
- 未获授权不 `git push`、不合并分支。

## 4. 收尾与本地提交要求（必须遵守，逐任务传播）

任务收尾（标记 Done）时必须在当前分支 `codex/document-import-export` **本地提交本次任务的全部代码与文档**，提交后 `git status` 必须干净：

- `git add` 范围 = 本任务代码/测试 + `P2-T111` Issue Execution Record + `docs/issues/evidence/P2-T111.md` + 下一任务 `docs/issues/handoffs/P2-T112-next-session.md` + `docs/issues/registry.json` + `STATUS.md` 快照条目 + `spec`/`plan`/`DEPENDENCIES`/phase-2 README 状态行；
- 提交信息用 `feat(p2-t111): ...` 风格，正文记录验证命令与退出码；**绝不 `git add -A`**，不 `git push`、不合并、不改写历史；
- 交付回复中报告 commit SHA 与下一任务启动提示词。

## 5. 可直接复制使用的下一会话启动提示词

```text
请严格遵守 AGENTS.md 与 docs/README.md 的分层阅读协议，按 L0→L2 顺序加载：
1. docs/issues/registry.json（确认 P2-T111 为 Ready，依赖 P2-T110 已 Done）
2. docs/issues/phase-2/P2-T111.md 与 docs/issues/handoffs/P2-T111-next-session.md
3. docs/adr/ADR-061-document-import-export-and-typst-publishing.md（D2、D5、D6）、docs/design/document-import-export-spec.md（§3、§4）、docs/plans/document-import-export-plan.md（§4 T111 行）
4. api/openapi.yaml 的导入操作与 Schema（previewSpaceImport / commitSpaceImport / previewDocumentImport / applyDocumentImport）及 docs/issues/evidence/P2-T109.md、docs/issues/evidence/P2-T110.md
5. backend/internal/transfer/（import_model.go、markdown/parse.go、markdown/zip_parse.go、docx/parse.go）与 backend/internal/core/（import.go、permissions_guard.go、asset_import.go、space_tree.go、transfer_jobs.go、document_authoring.go）以及 backend/internal/worker/（transfer_jobs.go、transfer_cleanup.go）

任务目标：在当前分支 codex/document-import-export 上正式认领并完成 P2-T111「Core 两步预检与落盘服务、图片去重/SSRF 抓图与 Worker 批量导入」。

执行要求：
1. 开始前将 docs/issues/registry.json 与 docs/issues/phase-2/P2-T111.md 状态更新为 In Progress 并登记 Owner 与基线；
2. 实现 backend/internal/core/transfer_assets.go：本地/内嵌图片格式白名单与大小校验、Project 范围内容 SHA-256 去重（复用既有活跃 Asset 并记 image_deduplicated，未命中则上传 RustFS 与 assets 表）、以及复用 asset_import.go SSRF 防护与大小限制的可选外链图片转存（importExternalImages=false 记 external_image_skipped 并降级超链接，抓取失败记 external_image_fetch_failed 并安全降级超链接不阻断导入）；
3. 实现 Core 导入服务（backend/internal/core/document_import.go）与 HTTP 接线（替换 backend/internal/core/import.go 中的 501 占位并移除 scripts/core-integration.mjs 中的 runtimePendingOperations 豁免）：
   - 全部 4 个端点严格校验 Editor+ 权限（Viewer/Reviewer 403）、Project/Space 归档（409 ARCHIVED）、不可见资源 404 掩码与 contentSha256 校验；
   - POST /spaces/{spaceId}/import/preview：单篇 .md/.docx 同步解析（校验大小上限 413 IMPORT_PAYLOAD_TOO_LARGE、格式嗅探 422 IMPORT_UNSUPPORTED_FORMAT）返回 SingleDocumentImportPreview；ZIP 按目标 parentNodeId 实算 ParentDepth 调用 markdown.ParseArchive，就绪时暂存 RustFS transfer/imports/<orgId>/<jobId>/upload.zip 并写入 document_transfer_jobs（status='pending_confirm'、expires_at=now()+1h）返回 ArchiveImportPreview（含阻断态）；
   - POST /spaces/{spaceId}/import/commit：single_file 校验 sourceSha256 精确匹配并同步图片入库+建树建文返回 201 ImportedDocument（ETag + draft WorkingCopy + 审计 + 搜索/Chunk outbox）；archive_preview 校验 previewJobId 归属、pending_confirm 状态与未过期（过期/已用返回 410 IMPORT_PREVIEW_EXPIRED）后推进为 queued 并写 outbox_events（transfer.job.v1）返回 202 TransferJob；
   - POST /documents/{documentId}/import/preview：单篇 .md/.docx 解析并返回目标 locale 当前草稿的 workingCopyVersion + ETag + DocumentImportPreview；
   - POST /documents/{documentId}/import/apply：强校验 If-Match（缺 428 / 弱标签 400 / 过期 412 DOCUMENT_CONFLICT）与 sourceSha256，完成图片替换与 kdoc.Validate 后原子更新 WorkingCopy（revisionCreated 恒 false，不触碰 Revision/Publication），记录审计与投影 outbox；
4. 实现 Worker 批量 ZIP 建树消费者（backend/internal/worker/transfer_import_jobs.go）：消费 import_markdown_zip，从 RustFS 拉取暂存 ZIP，按父到子顺序创建 Folder 与 Document（含目录折叠）、批量执行图片 SHA-256 去重上传与外链抓图、将同包 documentLink 从 PlaceholderDocID 重写为真实 documentId、写入各文档 draft WorkingCopy 与触发索引 outbox、推进 progress_current/progress_total、写回 ImportJobResult 统计与 warnings 并立即删除已消费暂存 ZIP（未确认 1h 超时由既有清理回收）；
5. 编写完备的 Core 与 Worker 真实 PostgreSQL 集成测试及单测（覆盖 200/201/202、403/404/409/410/412/413/422、SHA-256 去重、SSRF 拦截与外链失败降级、10 层深度拦截、ZIP 往返入库与同包 documentLink 真实 ID 绑定）；
6. 跑通 PATH 前置 /Users/xiaogang/sdk/go1.25.5/bin、GOTOOLCHAIN=local 下的 `pnpm validate-contracts && pnpm codegen:check && pnpm core:integration && pnpm worker:smoke && pnpm lint && pnpm test && pnpm build`，全部 exit 0；
7. 任务完成后本地提交本次任务的代码（硬性要求）：按任务范围 git add（代码/测试 + P2-T111 Execution Record + docs/issues/evidence/P2-T111.md + P2-T112 handoff + registry.json + STATUS.md 快照 + spec/plan/DEPENDENCIES/phase-2 README 状态行），以 feat(p2-t111): ... 风格提交并在正文记录验证命令与退出码；绝不 git add -A，不 push、不合并；提交后 git status 必须干净，并在交付回复中报告 commit SHA；
8. 按 Review → 自审 → Done 收口，同步 P2-T111 Execution Record、registry.json、docs/issues/evidence/P2-T111.md，并生成下一项 P2-T112-next-session.md（保持 P2-T112 Ready 待授权，其启动提示词必须包含本地提交要求）。
```

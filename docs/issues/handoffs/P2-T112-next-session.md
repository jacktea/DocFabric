# P2-T112 Handoff — Admin-Web 两步导入向导与文档 `KdocDiffView` 覆盖对比 UI（阶段 2 第四项）

- 生成时间：2026-11-30
- 基线分支与提交：`codex/document-import-export`（`P2-T103`～`P2-T111` 已完成并**本地提交**，未 push）
- 下一待执行任务：**[`P2-T112`](../phase-2/P2-T112.md)**（Admin-Web 两步导入向导与文档 `KdocDiffView` 覆盖对比 UI），在 [registry.json](../registry.json) 处于 **`Ready`**，等待新会话用户授权启动

## 1. 当前进度摘要

阶段 1 `P2-E24` 已收口；阶段 2 `P2-E25` 已完成前三项：

- **`P2-T109`**（Done / `self_review_passed`）：OpenAPI `0.89.0`（242 操作 / 790 cases / 1802 protocol cases / 50 sequences），4 个导入端点、27 个 Schema、5 个导入错误码、19 项 `ImportWarningCode`，零迁移变更。
- **`P2-T110`**（Done / `self_review_passed`）：纯 Go 导入解析引擎（`goldmark` MD / 对称 ZIP 建树 / OOXML `.docx`）。
- **`P2-T111`**（Done / `self_review_passed`，证据 [P2-T111.md](../evidence/P2-T111.md)）：Core 4 端点真实实现（两步预检 + 确认落盘 + 强 `If-Match` 覆盖）+ 图片 SHA-256 去重/SSRF 降级 + Worker `import_markdown_zip` 批量建树 + 暂存 1h 回收；`core:integration` 已删除 4 条 runtime-pending 豁免（242/242 操作真实抓包，3868 响应 / 114 joint）。

`P2-T112` 只需在前端消费这四个已完全落地的端点；**后端、OpenAPI、迁移均不得再改**。

## 2. 关键代码与契约锚点

### 2.1 四个端点（已实现，可直接调用）

| 端点 | 语义要点 |
| :--- | :--- |
| `POST /api/v1/spaces/{spaceId}/import/preview` | `multipart/form-data`：`file` + `fileName`（+ 可选 `contentSha256`）。单篇 `.md`/`.docx` → `200` `mode=single`（`suggestedTitle` / `body`（`image.attrs.assetId` 为 `placeholderAssetId`）/ `images[]`（`resolvedAssetId` 为 null 或既有 Asset）/ `warnings[]` / `sourceSha256` / `byteSize`）；`.zip` → `200` `mode=archive`（`state` · `tree[]` · `documentCount`/`folderCount`/`imageCount` · `linkStats` · `warnings[]` · `blockingErrors[]` · `previewJobId` · `expiresAt`；`state=blocked` 时 `previewJobId`/`expiresAt` 为 null 且**永不可提交**）。`403`（Viewer/Reviewer）· `404`（不可见 Space）· `409`（归档）· `413 IMPORT_PAYLOAD_TOO_LARGE`（`scope`/`limitBytes`）· `422 IMPORT_UNSUPPORTED_FORMAT`（含 `acceptedFormats[]`）。 |
| `POST /api/v1/spaces/{spaceId}/import/commit` | 同一 multipart：`source=single_file` 重发 `file`+`fileName`+`sourceSha256` 并给 `title`（必填）/`slug`/`position`/`parentNodeId`/`locale`/`audience`/`assetFolderId`/`importExternalImages` → `201 ImportedDocument`（`documentId`/`slug`/`position`/`workingCopyVersion`/`warnings[]`），响应头 `ETag` 为带引号的 `workingCopyVersion`；`source=archive_preview` 只带 `previewJobId`（带文件/标题/slug → `422`）→ `202 TransferJob`（status `queued`）。未知/他人/已提交/过期预览 → `410 IMPORT_PREVIEW_EXPIRED`；同键不同指纹 → `409 IDEMPOTENCY_KEY_REUSED`。 |
| `POST /api/v1/documents/{documentId}/import/preview?locale=` | `multipart` 只有 `file`+`fileName`；`.md`/`.docx` → `200 DocumentImportPreview`（`body`（占位 `assetId`）/`images[]`/`warnings[]`/`sourceSha256`/`byteSize`/`workingCopyVersion`），响应头 `ETag` 与 `workingCopyVersion` 同值 → 前端用它渲染 `KdocDiffView` 并作为 apply 的 `If-Match`。`.zip` → `422 IMPORT_UNSUPPORTED_FORMAT`。 |
| `POST /api/v1/documents/{documentId}/import/apply?locale=` | `multipart`：`file`+`fileName`+`sourceSha256`（必填，须描述上传字节）+ 可选 `assetFolderId`/`importExternalImages`；强 `If-Match`：缺 `428`、弱/列表/通配 `400`、过期 `412 DOCUMENT_CONFLICT`（`conflict.latestWorkingCopy`/`latestETag` 可直接喂给既有 `ContentConflictDialog`）→ `200 DocumentImportApplyResult`（`workingCopy`/`warnings[]`/`revisionCreated=false`）。`403`/`404`/`409` 与 preview 同义。 |

### 2.2 前端既有能力（直接复用，勿重建）

- `apps/admin-web/src/services/transferService.ts`：导出/任务抽屉已在用；按 `@docfabric/core-client` `0.89.0` 生成类型扩展四个导入方法（multipart 封装、`Idempotency-Key`、强 `ETag`）。
- `apps/admin-web/src/components/editor/ContentConflictDialog.tsx`：`412` 冲突恢复沿用既有语义（保留本地输入、确认后重载）。
- `KdocDiffView` 融合/并排/源码三视图已在 `P2-E23`（`P2-T099`～`P2-T102`）落地，覆盖对比直接传入「预检 `body`」与「当前草稿 `body`」，**不要**新建 diff 组件。
- `apps/admin-web/src/components/transfer/TransferJobDrawer`（或项目任务抽屉）：ZIP 批量导入 `202` 后复用它跟踪 `progressCurrent/progressTotal` 与 `importResult`（`ImportJobResult`：`foldersCreated`/`documentsCreated`/`assetsUploaded`/`assetsReused`/`linksResolved`/`linksUnresolved`/`warnings[]`）。
- 素材目录选择器、Locale 选择器、slug 校验、`Editor+` 权限门与归档禁用判断均已有既有实现，接入时复用。

### 2.3 必须覆盖的状态与语义

- `Editor+` 才可见入口；Project/Space 归档禁用并给出清晰原因（对应后端 `409 ARCHIVED`）。
- 单篇提交成功后刷新空间树并可跳转新建文档；ZIP `202` 后打开/定位任务抽屉，完成时刷新树。
- `413`/`422`/`410`/`412`/`403`/`409` 都要有独立可读文案（`410` 提示「预检已过期，请重新上传」；`422` 区分 `IMPORT_UNSUPPORTED_FORMAT` 与 `IMPORT_ARCHIVE_UNSAFE`/`IMPORT_TREE_DEPTH_EXCEEDED`；`413` 展示 `scope` 与 `limitBytes`）。
- 树预览要标注 `directoryFolded`（目录类文档合并节点）、`entryPath`、逐节点 `documentCount`/`byteSize`；有 `blockingErrors[]` 时**禁用提交**并逐条展示。
- 降级告警 19 项封闭枚举全部要能显示（至少中文文案表），`path` 展示归档条目/OOXML part/URL。
- 无障碍/响应式：`loading`/`error`/`empty`、`Escape` 关闭与焦点恢复、`1440×900` 与 `390×844` × 明暗 0 横向溢出、`@axe-core/playwright` 0 critical/serious。
- 绝不为导入增加「自动提审/自动发布」开关；导入只落草稿。

## 3. 非目标边界（Non-goals for P2-T112）

- 不修改 `api/openapi.yaml`、fixtures、生成物、`backend/**`（任何运行时缺陷必须先在 Registry 里作为发现项登记并按用户调度处理，不得在前端私补契约）。
- 不新增迁移，不触碰 Revision / 提审 / 批准 / Publication。
- 不重写 `KdocDiffView`、`ContentConflictDialog`、任务抽屉的既有语义。
- 未获授权不 `git push`、不合并分支。

## 4. 收尾与本地提交要求（必须遵守，逐任务传播）

任务收尾（标记 Done）时必须在当前分支 `codex/document-import-export` **本地提交本次任务的全部代码与文档**，提交后 `git status` 必须干净：

- `git add` 范围 = 本任务代码/测试 + `P2-T112` Issue Execution Record + `docs/issues/evidence/P2-T112.md` + 下一任务 `docs/issues/handoffs/P2-T113-next-session.md` + `docs/issues/registry.json` + `STATUS.md` 快照条目 + `spec`/`plan`/`DEPENDENCIES`/phase-2 README 状态行；
- 提交信息用 `feat(p2-t112): ...` 风格，正文记录验证命令与退出码；**绝不 `git add -A`**，不 `git push`、不合并、不改写历史；
- 交付回复中报告 commit SHA 与下一任务启动提示词。

## 5. 可直接复制使用的下一会话启动提示词

```text
请严格遵守 AGENTS.md 与 docs/README.md 的分层阅读协议，按 L0→L2 顺序加载：
1. docs/issues/registry.json（确认 P2-T112 为 Ready，依赖 P2-T111 已 Done）
2. docs/issues/phase-2/P2-T112.md 与 docs/issues/handoffs/P2-T112-next-session.md
3. docs/adr/ADR-061-document-import-export-and-typst-publishing.md（D5、D6）、docs/design/document-import-export-spec.md（§3、§5）、docs/plans/document-import-export-plan.md（§4 T112 行）
4. api/openapi.yaml 的 previewSpaceImport / commitSpaceImport / previewDocumentImport / applyDocumentImport 及其全部 Schema（SpaceImportPreview / SingleDocumentImportPreview / ArchiveImportPreview / ImportedDocument / SpaceImportCommitRequest / DocumentImportPreview / DocumentImportApplyRequest / DocumentImportApplyResult / ImportJobResult / ImportWarning / ImportBlockingError / 5 个导入 Problem）与 docs/issues/evidence/P2-T111.md
5. apps/admin-web/src/services/transferService.ts、apps/admin-web/src/components/spaces/SpaceWorkspaceView.tsx、SpaceTreePanel.tsx、apps/admin-web/src/components/documents/DocumentManagementView.tsx、apps/admin-web/src/components/editor/ContentEditorActionBar.tsx、ContentConflictDialog.tsx、既有 KdocDiffView 与项目任务抽屉，以及 packages/core-client 的 0.89.0 生成服务/类型

任务目标：在当前分支 codex/document-import-export 上正式认领并完成 P2-T112「Admin-Web 两步导入向导与文档 KdocDiffView 覆盖对比 UI」。

执行要求：
1. 开始前将 docs/issues/registry.json 与 docs/issues/phase-2/P2-T112.md 状态更新为 In Progress 并登记 Owner 与基线；
2. 扩展 apps/admin-web/src/services/transferService.ts：基于 @docfabric/core-client 0.89.0 实现 previewSpaceImport / commitSpaceImport / previewDocumentImport / applyDocumentImport（multipart + 必填 Idempotency-Key + apply 强 If-Match），完整映射 403/404/409/410/412/413/422/428 与 5 个导入 Problem（IMPORT_UNSUPPORTED_FORMAT 的 acceptedFormats、IMPORT_PAYLOAD_TOO_LARGE 的 scope/limitBytes、IMPORT_PREVIEW_EXPIRED、IMPORT_ARCHIVE_UNSAFE、IMPORT_TREE_DEPTH_EXCEEDED）；
3. 新建 ImportSpaceWizardModal（接入 SpaceWorkspaceView / SpaceTreePanel 节点菜单「导入到此节点下」/ DocumentManagementView 新建下拉；仅 Editor+ 可见、归档禁用）：Step1 拖拽/选择 .md/.docx/.zip 并前端预校验大小与取消；Step2 单篇展示标题/图片/19 项降级告警 + 新建必填表单（目标 Space、父节点、标题、Locale、slug、可选素材目录、外链抓图开关默认开启），ZIP 额外展示完整待建树（高亮 directoryFolded 目录类文档、entryPath、逐节点 documentCount/byteSize、同包 linkStats），有 blockingErrors 时禁用提交并逐条展示；单篇提交后刷新树并可跳转，ZIP 202 后打开/定位项目任务抽屉，完成时刷新树；
4. 新建 ImportOverwriteModal（接入 ContentEditorActionBar「导入覆盖草稿」，仅 Editor+ 且非归档）：Step1 上传 .md/.docx 预检并读取响应 ETag；Step2 复用既有 KdocDiffView（融合/并排/源码）对比当前草稿与预检 body，置顶降级告警与素材目录/外链抓图选项；确认携带该 ETag 调 apply，412 时不丢弃本地输入并接入既有 ContentConflictDialog；
5. 覆盖 loading / error（403/409/410/412/413/422 各自可读文案与 410 重新上传引导）/ empty 态，Escape 关闭与焦点恢复，1440×900 与 390×844 × 明暗双主题 0 横向溢出，@axe-core/playwright 扫描 0 critical/serious；
6. 编写纯逻辑与组件测试（服务层问题映射、大小/格式前端预校验、树预览与阻断禁用、告警文案表、412 冲突保留、权限/归档禁用），并跑通 PATH 前置 /Users/xiaogang/sdk/go1.25.5/bin、GOTOOLCHAIN=local 下的 `pnpm validate-contracts && pnpm codegen:check && pnpm lint && pnpm test && pnpm build`（若改动涉及后端无关则 core:integration / worker:smoke 可如实登记「本任务未触及后端，未重跑」）全部 exit 0；
7. 任务完成后本地提交本次任务的代码（硬性要求）：按任务范围 git add（代码/测试 + P2-T112 Execution Record + docs/issues/evidence/P2-T112.md + P2-T113 handoff + registry.json + STATUS.md 快照 + spec/plan/DEPENDENCIES/phase-2 README 状态行），以 feat(p2-t112): ... 风格提交并在正文记录验证命令与退出码；绝不 git add -A，不 push、不合并；提交后 git status 必须干净，并在交付回复中报告 commit SHA；
8. 按 Review → 自审 → Done 收口，同步 P2-T112 Execution Record、registry.json、docs/issues/evidence/P2-T112.md，并生成下一项 P2-T113-next-session.md（保持 P2-T113 Ready 待授权，其启动提示词必须包含本地提交要求）。
```

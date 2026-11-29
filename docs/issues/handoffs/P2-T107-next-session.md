# P2-T107 Handoff — next candidate

- 生成时间：2026-11-29
- 基线分支与提交：`codex/document-import-export`，`P2-T103`～`P2-T106` 已收口并**本地提交**（`2826727b` → `e51b1901` → `7faa06ea` → 共用台账 `352b19b1` → `P2-T106` 本任务提交，均未 push；更早基线 `1ba95fec`）
- 下一待执行任务：**[`P2-T107`](../phase-2/P2-T107.md)**（Admin-Web 全触点导出界面、整库配置弹窗与任务抽屉），当前在 [registry.json](../registry.json) 处于 **`Ready`** 状态，等待新会话用户授权启动

## 1. 当前进度摘要

- **`P2-T103`（`Done`）**：OpenAPI `0.88.0` / 迁移 `0066`（`document_transfer_jobs`）/ Codegen / 协议 fixtures / 7 个导出与任务操作契约，证据 [P2-T103.md](../evidence/P2-T103.md)。
- **`P2-T104`（`Done`）**：纯 Go 导出引擎 `backend/internal/transfer/`（`bundle.go`、`resolver.go`、`filename.go`）、`markdown/`、`docx/`，证据 [P2-T104.md](../evidence/P2-T104.md)。
- **`P2-T105`（`Done`）**：Typst PDF 出版引擎 `backend/internal/transfer/typst/` 与 `worker` 离线容器升级，证据 [P2-T105.md](../evidence/P2-T105.md)。
- **`P2-T106`（`Done` / `self_review_passed`，自审）**：Core 导出 API + Worker 异步导出流水线 + 24h 制品留存清理，证据 [P2-T106.md](../evidence/P2-T106.md)：
  - 新增 `backend/internal/transfer/source/`：Core/Worker 共用的唯一存储适配器（实时权限裁剪、语种/批准/精确修订、子树构建、`snippetRef`/`documentRef`/`asset`/`apiRef` 解析）。
  - Core：`document_export.go`（`POST /documents/{documentId}/export` 同步 MD/OOXML + `X-DocFabric-Export-Warnings`）、`transfer_jobs.go`（单篇 PDF 与整库/子树任务入队 + 幂等 + 列表游标 + 详情 + 取消 + 鉴权流式下载 + `TransferConfig`），7 个 501 占位全部替换。
  - Worker：`transfer_jobs.go`（租约认领、`transfer.job.v1` 唤醒、Typst/Markdown ZIP/DOCX ZIP 产物上传、sha256/size/progress、失败分类与指数退避）、`transfer_cleanup.go`（到期对象删除 + `expired`）、`cmd/worker/main.go` 接线。
  - 门禁：`pnpm core:integration`（3863 responses / 238 操作 / 2044 events）、`go test ./...`、`pnpm worker:smoke`、`pnpm validate-contracts`、`pnpm codegen:check`、`pnpm lint`、`pnpm test`、`pnpm build` 全部 exit `0`。

## 2. 关键设计与代码锚点（`P2-T107` 直接依赖）

- **服务端契约（只读，勿改）**：`api/openapi.yaml` `0.88.0`；`backend/internal/coreapi/api.gen.go` 的 `ExportDocument`、`CreateDocumentExportJob`、`CreateSpaceExportJob`、`ListProjectTransferJobs`、`GetTransferJob`、`CancelTransferJob`、`GetTransferJobArtifact`；`packages/core-client/src/schema.gen.ts` 中的同名类型。
- **同步单篇导出**：`POST /documents/{documentId}/export`，body `{format: markdown|docx, locale, source: working_copy|approved|revision, revision}`；响应 `200` 二进制 + `Content-Disposition` + **必选** `X-DocFabric-Export-Warnings`（JSON 数组字符串，`[]` 即无损）；`422 EXPORT_EMPTY_SCOPE`、`403/404`。
- **异步任务**：
  - `POST /documents/{documentId}/export-jobs`（单篇 PDF，**读权限即可**，需 `Idempotency-Key`）；
  - `POST /spaces/{spaceId}/export-jobs`（整库/子树，**Space 有效 Editor+**，`Viewer`/`Reviewer` → `403`；不可读 Space → `404`；`422 EXPORT_EMPTY_SCOPE`；`503 EXPORT_RENDERER_UNAVAILABLE`；body `{format: pdf|docx_zip|markdown_zip, locale, contentMode: approved|latest_draft, rootNodeId, pdfOptions}`，`pdfOptions` 仅 `format=pdf` 可非空）。
  - `GET /projects/{projectId}/transfer-jobs`（`limit`/`direction`/`status`/`jobType` + keyset `cursor`，**newest first**）。
  - `GET /transfer-jobs/{jobId}`（`warnings[]` 只返回给发起人；跨项目掩码 `404`）。
  - `POST /transfer-jobs/{jobId}/cancel`（仅发起人或项目管理员；终态 `409 TRANSFER_JOB_NOT_CANCELLABLE`；归档 `409 ARCHIVED`）。
  - `GET /transfer-jobs/{jobId}/artifact`（仅发起人或项目管理员且仍有实时项目准入；`409 TRANSFER_ARTIFACT_UNAVAILABLE`；过期 `410 TRANSFER_ARTIFACT_EXPIRED`；`Cache-Control: no-store`）。
- **UI 侧可参考的实现形态**：`apps/admin-web/src/services/assetService.ts`（下载/错误处理范式）、`apps/admin-web/src/components/sites/PublicationHistoryPanel.tsx`（任务列表/状态/进度/取消+轮询范式）、`apps/admin-web/src/components/editor/ContentEditorActionBar.tsx`、`RevisionHistoryModal.tsx`、`SpaceWorkspaceView.tsx`、`SpaceTreePanel.tsx`。
- **既有内部约定**：所有写请求带 `Idempotency-Key`（16..128 位 `[A-Za-z0-9_-]`），列表 cursor 绑定 principal/scope/filter；`Cache-Control: no-store` 恒有。

## 3. 非目标边界（Non-goals for P2-T107）

- 不改 `api/openapi.yaml`、`api/PROTOCOL.md`、fixtures、生成物、任何迁移。
- 不改后端 Go 逻辑（若发现后端缺陷，记录并汇报，不在本任务顺手改契约）。
- 不实现导入向导/覆盖 Diff UI（阶段 2 `P2-T112`）、不做真实栈 E2E（`P2-T108`）。
- 未获授权不得 `git push`、不得合并、不得自动开启 `P2-T108`。

## 4. 收尾与本地提交要求（必须遵守，用户 2026-11-29 明确，逐任务传播）

- 任务收尾（标记 Done）时必须在当前分支 `codex/document-import-export` **本地提交本次任务的全部代码与文档**，提交后 `git status` 必须干净：
  - `git add` 范围 = 本任务代码 + `docs/issues/phase-2/P2-T107.md` Execution Record + `docs/issues/evidence/P2-T107.md` + 下一任务 handoff + `docs/issues/registry.json` + `STATUS.md` 快照条目/Immediate Next Steps + `spec`/`plan`/`DEPENDENCIES`/phase-2 README 状态行；
  - 提交信息用 `feat(p2-t107): ...` 风格，正文记录验证命令与退出码；**绝不 `git add -A`**（并行任务的在途文件不得混入），不 `git push`、不合并、不改写历史；
  - 交付回复中报告 commit SHA（含 handoff 提交）与下一任务启动提示词。
- 生成 `P2-T108-next-session.md` 时，必须把同样的「任务完成后本地提交本次任务代码」要求写入其启动提示词。

## 5. 需要提前知道的既有基线缺陷（已在 `P2-T106` 修复，勿回退）

- `scripts/api-protocol.mjs` 的列表严格升序断言已豁免 `listSitePublicationHistory`（`build_no DESC`，`b8fef2d7` 起）与 `listProjectTransferJobs`（`createdAt DESC`）。
- `scripts/openapi-contract.mjs` 的 SSE 媒体类型恢复为 `text/event-stream` / `text/event-stream; charset=utf-8` 两种枚举，其余表示按裸媒体类型匹配。
- `api/events/change.schema.json` 已补 `asset-import-url`（`coreOperations` 85 → 86）。
- `core:integration` 内已补齐 `importAssetFromUrl` 的实时捕获。
- `packages/kdoc-editor` 的 `tests/react/kdocEditorPreview.test.ts` 存在既有异步活动 flake（首轮偶发 `document is not defined`，重跑通过），与 `P2-T107` 无关。

## 6. 可直接复制使用的下一会话启动提示词

```text
请严格遵守 AGENTS.md 与 docs/README.md 的分层阅读协议，按 L0→L2 顺序加载：
1. docs/issues/registry.json（确认 P2-T107 为 Ready，依赖 P2-T106 已 Done）
2. docs/issues/phase-2/P2-T107.md 与 docs/issues/handoffs/P2-T107-next-session.md
3. docs/adr/ADR-061-document-import-export-and-typst-publishing.md（D2、D3、D4、D6）、docs/design/document-import-export-spec.md（§2、§5）、docs/design/admin-ui-system-spec.md、docs/design/admin-workspace-layout-spec.md
4. api/openapi.yaml（exportDocument / createDocumentExportJob / createSpaceExportJob / listProjectTransferJobs / getTransferJob / cancelTransferJob / getTransferJobArtifact）、packages/core-client/src/schema.gen.ts
5. backend/internal/core/document_export.go、backend/internal/core/transfer_jobs.go（服务端行为与错误码的唯一事实）
6. apps/admin-web/src/components/editor/ContentEditorActionBar.tsx、RevisionHistoryModal.tsx、components/spaces/SpaceWorkspaceView.tsx、SpaceTreePanel.tsx、services/assetService.ts、components/sites/PublicationHistoryPanel.tsx（既有交互与轮询范式）

任务目标：在当前分支 codex/document-import-export 上正式认领并完成 P2-T107「Admin-Web 全触点导出界面、整库配置弹窗与任务抽屉」。

执行要求：
1. 开始前将 docs/issues/registry.json 与 docs/issues/phase-2/P2-T107.md 状态更新为 In Progress 并登记 Owner 与基线；
2. 新增 apps/admin-web/src/services/transferService.ts，封装单篇同步导出（浏览器文件下载 + 解析 X-DocFabric-Export-Warnings）、单篇/整库异步导出提交（必带 Idempotency-Key）、任务列表/详情轮询、取消与制品鉴权下载；
3. 单篇触点：ContentEditorActionBar 增加导出下拉（Markdown / Word / PDF，默认当前草稿，含单篇 PDF 提交后的短轮询自动下载）；RevisionHistoryModal 支持对指定历史/已批准 Revision 导出；
4. 整库/子树：SpaceWorkspaceView 顶栏与 SpaceTreePanel 节点菜单增加「导出知识库 / 导出子树」，Viewer/Reviewer 隐藏或禁用（服务端仍会 403），归档 Space 保持可用；新增 ExportSpaceModal（格式、单一 Locale、contentMode、PDF 书稿配置：纸张/封面标题副标题/项目素材库 Logo/页眉页脚/封面-目录-章节编号开关）；
5. 新增项目级 TransferJobsDrawer（进行中角标、进度、失败原因、告警明细、下载、取消、24h 过期标识），覆盖 loading/empty/error（403/404/409/410/422 EXPORT_EMPTY_SCOPE/503 EXPORT_RENDERER_UNAVAILABLE）与 Escape 关闭/焦点恢复、1440×900 与 390×844 明暗双主题零溢出；
6. 补充 admin-web 单测并跑通 `pnpm lint`、`pnpm test`、`pnpm build`（PATH 前置 /Users/xiaogang/sdk/go1.25.5/bin）；不改后端/契约/迁移；真实浏览器 E2E 归 P2-T108，环境依赖不可用项如实记录为未验证；
7. **任务完成后本地提交本次任务的代码（硬性要求）**：按任务范围 `git add`（本任务代码 + P2-T107 Issue Execution Record + evidence + 下一任务 handoff + registry.json + STATUS.md 快照条目 + spec/plan/DEPENDENCIES/phase-2 README 状态行），以 `feat(p2-t107): ...` 风格提交并在正文记录验证命令与退出码；绝不 `git add -A`，不 push、不合并；提交后 `git status` 必须干净，并在交付回复中报告 commit SHA；
8. 按 Review → 自审 → Done 收口，同步 P2-T107 Execution Record、registry.json、docs/issues/evidence/P2-T107.md，并生成 P2-T108-next-session.md——其启动提示词必须同样包含「任务完成后本地提交本次任务代码」要求（保持 P2-T108 Ready 待授权，不自动开工、不 push）。
```

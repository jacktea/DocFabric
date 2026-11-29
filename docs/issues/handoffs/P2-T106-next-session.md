# P2-T106 Handoff — next candidate

- 生成时间：2026-11-29
- 基线分支与提交：`codex/document-import-export`，`P2-T103`～`P2-T105` 已收口并**本地提交**（`2826727b` → `e51b1901` → `7faa06ea` → 共享台账 `352b19b1`，均未 push；更早基线 `1ba95fec`）
- 下一待执行任务：**[`P2-T106`](../phase-2/P2-T106.md)**（Core 导出 API、Worker 异步导出流水线与制品留存清理），当前在 [registry.json](../registry.json) 处于 **`Ready`** 状态，等待新会话用户授权启动

## 1. 当前进度摘要

- **`P2-T103` 已完成（`Done` / `self_review_passed`）**：OpenAPI `0.88.0` / 迁移 `0066`（`document_transfer_jobs`）/ Codegen / 协议 fixtures / 7 个 Core 处理器 501 最小接线，证据 [P2-T103.md](../evidence/P2-T103.md)。
- **`P2-T104` 已完成（`Done` / `self_review_passed`）**：纯 Go 导出转换引擎落地于 `backend/internal/transfer/`（`bundle.go`、`resolver.go`、`filename.go`）、`markdown/`（单篇 `.md` / 含图与整库 `.zip`）及 `docx/`（7 部件 OOXML `.docx` + 基础 OMML + 整库 `.zip`），证据 [P2-T104.md](../evidence/P2-T104.md)。
- **`P2-T105` 已完成（`Done` / `self_review_passed`）**：Typst PDF 出版引擎与 `worker` 离线容器升级，证据 [P2-T105.md](../evidence/P2-T105.md)：
  - `backend/internal/transfer/typst/`（`template.typ`、`generator.go`、`math.go`、`compiler.go`、`typst_test.go`）：消费 `transfer.ExportBundle`，覆盖全 20 类 KDoc 块与 inline marks、防注入转义、`PdfOptions`（`paperSize`/封面/Logo/副标题/目录/`tocDepth`/章节编号/页眉页脚）、跨文档 `documentLink` 内部页码跳转、离线 `mitex` 与 `math_degraded` 降级、沙箱化 `typst compile`（`--root`、`--font-path`、`TYPST_PACKAGE_CACHE_PATH`、超时控制、缺失二进制返回 `ErrRendererUnavailable` / `EXPORT_RENDERER_UNAVAILABLE`）。
  - `deploy/docker/backend.Dockerfile`（`server` 保持 distroless 零改动，`worker` 升级为固定摘要 `debian:bookworm-slim` uid `65532` + SHA-256 校验安装 `typst v0.15.1`、`mitex 0.2.7`、Noto CJK & 等宽字体）、`deploy/compose.yaml` 与 `backend/internal/worker/config.go`（`DOCFABRIC_TYPST_BIN`、`DOCFABRIC_TYPST_FONT_DIR`、`DOCFABRIC_TYPST_PACKAGE_CACHE`、`DOCFABRIC_EXPORT_TIMEOUT` 默认 `5m`）。
  - 断网容器实测通过生成 `%PDF-1.7`、完整目录页码、PDF 书签与内部跳转注解。

## 2. 关键设计与代码锚点

- **契约与存储底座（`P2-T103`）**
  - `api/openapi.yaml`、`backend/internal/coreapi/api.gen.go`：`ExportDocument`、`CreateDocumentExportJob`、`CreateSpaceExportJob`、`ListProjectTransferJobs`、`GetTransferJob`、`CancelTransferJob`、`GetTransferJobArtifact`、`X-DocFabric-Export-Warnings`、`ExportEmptyScopeProblem`（422 `EXPORT_EMPTY_SCOPE`）、`ExportRendererUnavailableProblem`（503 `EXPORT_RENDERER_UNAVAILABLE`）、`TRANSFER_ARTIFACT_EXPIRED`（410）、`TRANSFER_ARTIFACT_UNAVAILABLE`（409）、`TRANSFER_JOB_NOT_CANCELLABLE`（409）。
  - `backend/migrations/0066_document_transfer_jobs.sql`：`document_transfer_jobs` 表与三索引；`backend/internal/core/transfer.go` 当前为 7 个 501 占位方法，待替换为真实实现。
- **导出引擎复用（`P2-T104` & `P2-T105`）**
  - `backend/internal/transfer/bundle.go` & `resolver.go`：`BuildSingleDocumentBundle`、`BuildSpaceBundle`、`Resolver` 接口（Core/Worker 各自实现带实时有效权限校验的 `Resolver`）。
  - `backend/internal/transfer/markdown`：`ExportSingleDocument`、`ExportSpaceZip`。
  - `backend/internal/transfer/docx`：`RenderDocument`、`ExportSpaceZip`。
  - `backend/internal/transfer/typst`：`NewCompiler(typst.CompilerConfig{BinPath: cfg.TypstBin, FontDir: cfg.TypstFontDir, PackageCacheDir: cfg.TypstPackageCache, Timeout: cfg.ExportTimeout})` 与 `typst.ExportPDF(...)`；当 `ErrRendererUnavailable` 时映射为任务失败 `error_code = "EXPORT_RENDERER_UNAVAILABLE"`（或同步预检返回 `503`）。
- **Worker 参考模式**
  - `backend/internal/worker/ai_jobs.go`、`asset_cleanup.go`、`publication_builds.go`、`backend/cmd/worker/main.go`。
  - 注意同步确认 `DOCFABRIC_WORKER_TRANSFER_CONCURRENCY` 环境变量（`P2-T106.md` Scope 提及）与 `deploy/compose.yaml` 保持一致。

## 3. 非目标边界（Non-goals for P2-T106）

- 不改 `api/openapi.yaml`、`api/PROTOCOL.md`、任何迁移 `0001..0066` 或已生成的 OpenAPI 代码（除非发现明确阻断缺陷并经汇报）。
- 不在本任务中实现 `apps/admin-web` 导出 UI（归 `P2-T107`）。
- 不在本任务中实现阶段 2 导入端点、预检或 `If-Match` 覆盖（归 `P2-T109`～`P2-T111`）。
- 未获授权不得 `git push` 或自动开启 `P2-T107`。

## 4. 收尾与本地提交要求（必须遵守，用户 2026-11-29 明确）

- 任务收尾（标记 Done）时必须在当前分支 `codex/document-import-export` **本地提交本次任务的全部代码与文档**，提交后 `git status` 必须干净：
  - `git add` 范围 = 本任务代码 + `docs/issues/phase-2/P2-T106.md` Execution Record + `docs/issues/evidence/P2-T106.md` + 下一任务 handoff + `registry.json` + `STATUS.md` 快照条目/Immediate Next Steps + `spec`/`plan`/`DEPENDENCIES`/phase-2 README 状态行（参照 `2826727b`…`352b19b1`：代码按任务提交，跨任务共享台账无法切分时可单独 `docs(p2-e24)` 提交并在正文注明）；
  - 提交信息用 `feat(p2-t106): ...` 风格，正文记录验证命令与退出码；**绝不 `git add -A`**（并行任务的在途文件不得混入），不 `git push`、不合并、不改写历史；
  - 交付回复中报告 commit SHA（含 handoff 提交）与下一任务启动提示词。
- 生成 `P2-T107-next-session.md` 时，必须把同样的「任务完成后本地提交本次任务代码」要求写入其启动提示词，保证该规则随 handoff 逐任务传播。

## 5. 可直接复制使用的下一会话启动提示词

```text
请严格遵守 AGENTS.md 与 docs/README.md 的分层阅读协议，按 L0→L2 顺序加载：
1. docs/issues/registry.json（确认 P2-T106 为 Ready，依赖 P2-T104 与 P2-T105 均已 Done）
2. docs/issues/phase-2/P2-T106.md 与 docs/issues/handoffs/P2-T106-next-session.md
3. docs/adr/ADR-061-document-import-export-and-typst-publishing.md（D2、D3、D6）、docs/design/document-import-export-spec.md（§1、§2、§4）、docs/plans/document-import-export-plan.md（§1、§2、§3、§4）
4. api/openapi.yaml（exportDocument / *transferJob* 操作与错误码）、backend/migrations/0066_document_transfer_jobs.sql、backend/internal/core/transfer.go
5. backend/internal/transfer/（bundle.go、resolver.go、markdown/、docx/、typst/）与 backend/internal/worker/（config.go、ai_jobs.go、asset_cleanup.go、cmd/worker/main.go）

任务目标：在当前分支 codex/document-import-export 上正式认领并完成 P2-T106「Core 导出 API、Worker 异步导出流水线与制品留存清理」。

执行要求：
1. 开始前将 docs/issues/registry.json 与 docs/issues/phase-2/P2-T106.md 状态更新为 In Progress 并登记 Owner 与基线；
2. 实现 Core 导出与任务服务（backend/internal/core/document_export.go、transfer_jobs.go 与 backend/internal/server/ 路由/二进制响应头处理，替代 transfer.go 501 占位）：
   - POST /documents/{documentId}/export：单篇读权限（含 Viewer/Reviewer，已归档 Project/Space 允许），支持 working_copy / approved / revision，调用 internal/transfer/markdown 或 docx 同步直出流并附 X-DocFabric-Export-Warnings；
   - POST /documents/{documentId}/export-jobs（单篇 PDF，读权限含 Viewer）与 POST /spaces/{spaceId}/export-jobs（整库/子树，严格限定 Editor+，Viewer/Reviewer 返回 403，已归档允许，校验文档上限 1000 与 coverLogoAssetId 归属合法性），同事务写 document_transfer_jobs + outbox_events（transfer.job.v1）及审计事件；
   - 实现列表/详情/取消/鉴权流式下载（仅发起人或项目管理员且仍具备项目访问权，过期返回 410 GONE，未就绪返回 409）；
3. 实现 Worker 异步导出与 24h 清理（backend/internal/worker/transfer_jobs.go、transfer_cleanup.go 及 cmd/worker/main.go 接线）：
   - 按操作人实时有效权限收集 ExportBundle（无权文档静默排除不进告警/计数）、支持 approved/latest_draft 告警口径、空作用域标 failed + EXPORT_EMPTY_SCOPE、缺失 typst 返回 EXPORT_RENDERER_UNAVAILABLE、上传 RustFS transfer/exports/<orgId>/<jobId>/<filename> 并写入 sha256/size/progress；
   - 周期性删除 expires_at <= now() 的 RustFS 对象并将任务置 expired；
4. 补充 Core 与 Worker 集成测试并跑通 `pnpm core:integration`、`cd backend && go test ./...`（PATH 前置 /Users/xiaogang/sdk/go1.25.5/bin）、`pnpm validate-contracts && pnpm codegen:check && pnpm lint && pnpm build`；环境依赖不可用项如实记录为未验证；
5. **任务完成后本地提交本次任务的代码（硬性要求）**：按任务范围 `git add`（本任务代码 + P2-T106 Issue Execution Record + evidence + 下一任务 handoff + registry.json + STATUS.md 快照条目 + spec/plan/DEPENDENCIES/phase-2 README 状态行），以 `feat(p2-t106): ...` 风格提交并在正文记录验证命令与退出码；绝不 `git add -A`，不 push、不合并；提交后 `git status` 必须干净，并在交付回复中报告 commit SHA；
6. 按 Review → 自审 → Done 收口，同步 P2-T106 Execution Record、registry.json、docs/issues/evidence/P2-T106.md，并生成 P2-T107-next-session.md——其启动提示词必须同样包含「任务完成后本地提交本次任务代码」要求（保持 P2-T107 Ready 待授权，不自动开工、不 push）。
```

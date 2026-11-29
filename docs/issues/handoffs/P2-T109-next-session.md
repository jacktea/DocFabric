# P2-T109 Handoff — next candidate（阶段 2 首项）

- 生成时间：2026-11-29
- 基线分支与提交：`codex/document-import-export`，`P2-T103`～`P2-T108` 均已完成并**本地提交**（未 push）
- 下一待执行任务：**[`P2-T109`](../phase-2/P2-T109.md)**（文档导入契约收口：OpenAPI `0.89.0` 预检/确认/覆盖 `If-Match`），当前在 [registry.json](../registry.json) 处于 **`Ready`** 状态，等待新会话用户授权启动

## 1. 当前进度摘要

阶段 1 `P2-E24` 已收口，六项全部 `Done` / `self_review_passed`（自审，无独立第二执行者）：

| Issue | 交付 | 证据 |
| :--- | :--- | :--- |
| `P2-T103` | OpenAPI `0.88.0`（7 个 Transfers 操作）/ 迁移 `0066_document_transfer_jobs.sql` / Codegen / 协议 fixtures | [P2-T103.md](../evidence/P2-T103.md) |
| `P2-T104` | 纯 Go 导出引擎 `backend/internal/transfer/{bundle,resolver,filename}.go`、`markdown/`、`docx/`（OOXML + 基础 OMML） | [P2-T104.md](../evidence/P2-T104.md) |
| `P2-T105` | Typst 出版引擎 `backend/internal/transfer/typst/` + `worker` 离线容器（typst `0.15.1` / Noto CJK / `mitex 0.2.7`） | [P2-T105.md](../evidence/P2-T105.md) |
| `P2-T106` | Core 同步/异步导出 API、Worker `transfer.job.v1` 流水线、24h 制品留存与清理 | [P2-T106.md](../evidence/P2-T106.md) |
| `P2-T107` | Admin-Web 全触点导出 UI（`transferService.ts` + `components/transfer/`）、整库弹窗、任务抽屉 | [P2-T107.md](../evidence/P2-T107.md) |
| `P2-T108` | 真实栈联合验收脚本 + 双库迁移演练 + 证据（连续两轮 38/38 PASS，0 unverified / 0 pageerror，axe 0 critical·serious） | [P2-T108.md](../evidence/P2-T108.md) · [验收脚本](../evidence/P2-T108-acceptance.mjs) · [机读报告](../evidence/P2-T108-report.json) |

`P2-T108` 验收要点（阶段 2 可直接复用其真实栈骨架）：

- 空库 `0001..0066`：66 迁移 / 133 表 / 42 `z_core_change` 触发器；幂等重放；`0066` 结构 26 列 / 21 约束 / 4 索引；前 65 条 checksum 逐字节不变。
- 存量 `0065→0066`：131 张既有表逐表 `md5(row_to_json(t)::text)` 行多集摘要一致、零 outbox/审计写入、幂等重放。
- 真实栈：隔离 PostgreSQL（`postgres@sha256:3267c505…` 17.2）+ RustFS + Meilisearch + 真 Go Core + **真 `docfabric-worker` 镜像**（`--network host` 回连隔离 PG/RustFS）+ 生产 `admin-web/dist` 同源 `/api` 代理 + Chromium/axe。
- 验收暴露并就地修复的既有测试 flake：`packages/kdoc-editor/tests/react/kdocEditorPreview.test.ts` 的 `flushPendingTimers()`（`@tiptap/react` 1ms `scheduleDestroy()` 在 happy-dom 全局复原后触发 `document is not defined`），**仅测试改动**。
- 根级 `validate-contracts` / `codegen:check` / `db:smoke` / `db:constraints` / `core:integration` / `lint` / `test` / `build` 全部 `exit 0`。

## 2. 关键契约与代码锚点（`P2-T109` 直接依赖）

- **OpenAPI 当前事实**：`api/openapi.yaml` `0.88.0`；7 个 Transfers 操作（`exportDocument`、`createDocumentExportJob`、`createSpaceExportJob`、`listProjectTransferJobs`、`getTransferJob`、`cancelTransferJob`、`getTransferJobArtifact`）与 `TransferJob*` / `ExportWarning*` / `PdfOptions` Schema 是导入任务的复用基线。
- **协议与生成物**：`api/PROTOCOL.md`（错误码/问题类型口径）、`api/fixtures/*`、`packages/core-client/src/schema.gen.ts`、`backend/internal/coreapi/`（`pnpm codegen` 产出，`pnpm codegen:check` 校验）。
- **任务表（阶段 2 复用，不新增表）**：`backend/migrations/0066_document_transfer_jobs.sql` 已预留 `direction='import'`、`job_type='import_markdown_zip'`、`status='pending_confirm'`、`preview_payload`，并有 `direction_type` / `direction_status` 闭合约束——阶段 2 只需契约与运行时，不需要新迁移。
- **Core 模式参考**：`backend/internal/core/transfer_jobs.go`（严格 JSON 校验 → 权限 → 幂等回放 → 同事务写 outbox）、`backend/internal/core/document_export.go`（列式问题响应 + `Idempotency-Key`）、`backend/internal/core/asset_import.go`（SSRF/大小白名单，阶段 2 外链抓图复用）。
- **Worker 模式参考**：`backend/internal/worker/transfer_jobs.go`（租约 + `FOR UPDATE SKIP LOCKED` 领取、`transfer.job.v1` 只做唤醒）、`transfer_cleanup.go`（清理与 `expired` 迁移）。
- **阶段 1 真实栈脚本范式**：`docs/issues/evidence/P2-T108-acceptance.mjs`（隔离 PG/RustFS/Meili + 真 Core/Worker 容器 + 生产 admin-web 同源代理 + Chromium/axe + 机读 `runs[]` 追加）。阶段 2 只需在其骨架上换场景，**不要**复制旧脚本里已修正的坑（ZIP 用纯 Node 中央目录解析、S3 规范路径用 RFC 3986 段编码、窄视口锚点与「无权文档」用 editor 身份断言）。
- **迁移运行器**：`scripts/db-migrate.mjs`（`loadMigrations` / `migrationSQL`），`scripts/db-smoke.mjs` / `scripts/db-constraints.mjs` 为门禁范式。

## 3. 非目标边界（Non-goals for P2-T109）

- 不实现 Markdown / ZIP / `.docx` 解析引擎（归 `P2-T110`）。
- 不实现图片去重入库、外链抓图、Worker 批量建树（归 `P2-T111`）。
- 不修改 `apps/admin-web` UI（归 `P2-T112`）。
- 不新增数据库迁移（`0066` 已足够；如确需索引，按前向迁移原则编号 `0067` 并说明）。
- 不重开 Phase 0～8 历史 Gate，不改写 V1 发布就绪独立评估口径；未获授权不 `git push`、不合并、不自动开启 `P2-T110`。

## 4. 收尾与本地提交要求（必须遵守，用户 2026-11-29 明确，逐任务传播）

- 任务收尾（标记 Done）时必须在当前分支 `codex/document-import-export` **本地提交本次任务的全部代码与文档**，提交后 `git status` 必须干净：
  - `git add` 范围 = 本任务代码/契约/生成物/fixtures + `P2-T109` Issue Execution Record + `docs/issues/evidence/P2-T109.md` + 下一任务 `docs/issues/handoffs/P2-T110-next-session.md` + `docs/issues/registry.json` + `STATUS.md` 快照条目 + `spec`/`plan`/`DEPENDENCIES`/phase-2 README 状态行；
  - 提交信息用 `feat(p2-t109): ...` 风格，正文记录验证命令与退出码；**绝不 `git add -A`**，不 `git push`、不合并、不改写历史；
  - 交付回复中报告 commit SHA 与下一任务启动提示词。
- 生成 `P2-T110-next-session.md` 时，必须把同样的「任务完成后本地提交本次任务代码」要求写入其启动提示词。

## 5. 可直接复制使用的下一会话启动提示词

```text
请严格遵守 AGENTS.md 与 docs/README.md 的分层阅读协议，按 L0→L2 顺序加载：
1. docs/issues/registry.json（确认 P2-T109 为 Ready，依赖 P2-T108 已 Done）
2. docs/issues/phase-2/P2-T109.md 与 docs/issues/handoffs/P2-T109-next-session.md
3. docs/adr/ADR-061-document-import-export-and-typst-publishing.md（D2/D5/D6）、docs/design/document-import-export-spec.md（§3、§4、§5）、docs/plans/document-import-export-plan.md（§3 契约演进、§4 T109 行）
4. api/openapi.yaml（Transfers 段与 TransferJob*/ExportWarning*/PdfOptions Schema）、api/PROTOCOL.md、api/fixtures/*、packages/core-client/src/schema.gen.ts
5. backend/internal/core/transfer_jobs.go、document_export.go、asset_import.go（幂等/校验/SSRF 范式）与 backend/migrations/0066_document_transfer_jobs.sql（阶段 2 复用表，含 direction='import' / import_markdown_zip / pending_confirm / preview_payload 预留）
6. docs/issues/evidence/P2-T108-acceptance.mjs（阶段 1 真实栈脚本范式与已修正的坑）

任务目标：在当前分支 codex/document-import-export 上正式认领并完成 P2-T109「文档导入契约收口（OpenAPI 0.89.0 预检/确认/覆盖 If-Match）」。

执行要求：
1. 开始前将 docs/issues/registry.json 与 docs/issues/phase-2/P2-T109.md 状态更新为 In Progress 并登记 Owner 与基线；
2. 在 api/openapi.yaml 升级到 0.89.0 并冻结 4 个导入端点：
   - POST /spaces/{spaceId}/import/preview（multipart .md/.docx/.zip；单篇返回标题建议/KDoc V1 正文/图片清单/warnings[]，ZIP 返回待建树预览/目录折叠标记/同包相对链接统计/阻断错误/1h 有效的 previewJobId 与 expiresAt）；
   - POST /spaces/{spaceId}/import/commit（新建元数据 + 可选 assetFolderId + importExternalImages；单篇同步 201，ZIP 异步 202 复用 document_transfer_jobs 与 transfer-jobs 查询体系）；
   - POST /documents/{documentId}/import/preview（覆盖预检：KDoc V1 正文 + warnings[] + 当前草稿 workingCopyVersion）；
   - POST /documents/{documentId}/import/apply（强 If-Match 覆盖草稿；并发 412、归档 409 ARCHIVED、无权 403；绝不生成 Revision 或自动提审）；
3. 在 api/PROTOCOL.md 固化导入错误码（IMPORT_UNSUPPORTED_FORMAT、IMPORT_ARCHIVE_UNSAFE、IMPORT_TREE_DEPTH_EXCEEDED、IMPORT_PREVIEW_EXPIRED、IMPORT_PAYLOAD_TOO_LARGE）与降级警告分类，补齐协议 fixtures；
4. 执行 pnpm codegen 同步 backend/internal/coreapi/ 与 packages/core-client/，在 backend/internal/server 接线最小 stub 维持编译与契约校验全绿（真实解析引擎归 P2-T110、落盘归 P2-T111、UI 归 P2-T112）；
5. 跑通 PATH 前置 /Users/xiaogang/sdk/go1.25.5/bin、GOTOOLCHAIN=local 下的 pnpm validate-contracts && pnpm codegen:check && pnpm db:smoke && pnpm db:constraints && pnpm core:integration && pnpm lint && pnpm test && pnpm build，全部 exit 0；不新增数据库迁移（0066 已预留导入所需列；如确需前向迁移则顺延 0067 并在证据中说明）；
6. 任务完成后本地提交本次任务的代码（硬性要求）：按任务范围 git add（契约/协议/fixtures/生成物 + P2-T109 Execution Record + docs/issues/evidence/P2-T109.md + P2-T110 handoff + registry.json + STATUS.md 快照 + spec/plan/DEPENDENCIES/phase-2 README 状态行），以 feat(p2-t109): ... 风格提交并在正文记录验证命令与退出码；绝不 git add -A，不 push、不合并；提交后 git status 必须干净，并在交付回复中报告 commit SHA；
7. 按 Review → 自审 → Done 收口，同步 P2-T109 Execution Record、registry.json、docs/issues/evidence/P2-T109.md，并生成下一项 P2-T110-next-session.md（保持 P2-T110 Ready 待授权，且其启动提示词必须包含本地提交要求）。
```

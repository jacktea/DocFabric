# P2-E36 双轴代码审查与统一整改证据

- Epic: [`P2-E36`](../phase-2/README.md#p2-e36)（`P2-T169`～`P2-T177`）
- 审查范围: `main@1ad7d648ee12529bbb2d847ede4de620e4cc234a` → `codex/p2-e36-multi-type-documents@595b4c5458f1952a63eb14a6d5751b7620f1e40a`（271 个文件）
- 修复提交 / 合并提交: `codex/p2-e36-review-fixes@b100c0e6b418418b7a9e0c61c859073a6bf150d3` → `codex/p2-e36-multi-type-documents@0c171059`（17 个文件，`+641 / -139`）
- Date: 2026-12-23
- Review: `self_review_passed（自审）`（双只读子代理并行审查 + 单模型统一修复与验证，无独立人工第二审查者）

## 1. 双轴审查摘要（`1ad7d648..595b4c54`）

### Standards 轴
- **通过项**：历史迁移 `0001..0019` 未改动（`git diff --name-only 1ad7d648..HEAD -- backend/migrations/` 仅含 `0020_multi_type_documents.sql`、`README.md`、`manifest.json`）；`space_nodes` folder 无 ACL 继承或 Site 导航强耦合；编校批准与线上发布分离；作者 UI 未暴露 AST / S3 / Schema / WorkingCopy / Git / PR / CI；`0020` 维持 45 个 `z_core_change` 触发器。
- **硬性违规（Step 8 收口修复）**：`docs/issues/registry.json` 已将 `P2-T177` 标为 `Done`，但尚未同步 `STATUS.md` 与 `docs/issues/handoffs/`；`P2-T171..T177.md` 及 `P2-T169.md` 正文头仍残留 `当前 Planned`。
- **一致性与纵深防御（已在 `b100c0e6` 修复）**：
  - `document_annotations.go` / `domain_annotations.go` / `document_templates.go` 对 `file` 返回 `422`（列表 GET 返回 `400`），对 `board` 返回 `404`。
  - `file_documents.go` 在 `requestInline` 且 `offset > 0` 时跳过魔数复检。
  - `publication_private.go` 将整个 `*http.Request` 放入 `context.Context`。
  - `apps/site-renderer/src/lib/fileResources.ts` 回退文件名固定 `"download"` 未保留安全扩展名。
- **代码坏味道（判断建议，本轮保持不做以控制变更面）**：`readFileUploadMultipart` / `readFileVersionUpload` 重复、`file_document_editorial.go` / `board_documents.go` 审校逻辑重复、`board_documents.go` / `BoardDocumentView.tsx` 体积偏大、`space_tree.go` 二次查询，以及部分裸串 `"kdoc"|"file"|"board"` 比较。

### Spec 轴
- **高优先级缺陷（已在 `b100c0e6` 修复）**：
  - `publication_public.go` 非 `zip.Store` 回退分支 `publicResourceRawResponse` 漏设 `publicResourceSecurityHeaders` 与受限站 `Vary: Cookie, Authorization`（含 `?download=1`）。
  - `native_import_commit.go` / `native_import_http.go` `.dfpkg` v2 导入直接采信包内 `fe.MediaType`，未执行服务端魔数与 SVG 净化校验。
- **中优先级缺陷（已在 `b100c0e6` 修复）**：
  - `site_navigation.go` `siteNavigationResolution` 草稿导航预览未查询 `document_file_states` / `document_board_states`。
  - 批注与模板拒绝 `file` / `board` 状态码不一致。
- **诚实保留项 / 已知边界（未在本轮扩大范围）**：
  - 文件/画板无文档级 `audience` 列（回退 `spaces.default_audience`，避免新增 `0021` 迁移，见 ADR-082 与 [P2-T174.md](./P2-T174.md)）。
  - 上游 `@jacktea/pdf-viewer-component@0.1.29` 无内置 `print`/`find` 工具栏键且首帧后会调用 `loadedDoc.getData()`（见 ADR-082 §6）。
  - `BoardLanding.astro` 含轻量 `<script is:inline>` 支持缩放与无冻结 PNG 时的 Canvas 导出（无框架/设计器 JS，但非严格零 JS）。
  - `deploy/docker/backend.Dockerfile`（`--target server`）仅完成 `console` 阶段验证，`cli-dist` 因容器直连 `proxy.golang.org` 滞留未完成，`worker` target 未构建（见 [P2-T177.md](./P2-T177.md)）。

## 2. 统一修复内容（`b100c0e6` / 合并 `0c171059`）

1. `backend/internal/core/publication_public.go`：`publicResourceRawResponse` 携带 `Headers` 并统一应用 `publicResourceSecurityHeaders` 与受限站 `Vary: Cookie, Authorization`（覆盖 `zip.Deflate` 回退与 `?download=1`）。
2. `backend/internal/core/{native_import_commit,native_import_http}.go`：新增共享 `prepareImportedFileBlob`，流式落盘后执行 `inspectUploadedFilePreview` 与阻止扩展名检查，写库 `media_type` 取服务端检测结果（`declared_media_type` 保留声明值）；`worker/transfer_import_jobs.go` 经 `core.CommitNativePackageImport` 自动生效。
3. `backend/internal/core/file_documents.go`：`requestInline` 且 `offset > 0` 时调用 `storage.GetRange(..., 0, min(meta.byteSize, 64))` 复核前导字节，失败则降级为附件+沙箱头，存储异常返回 `503`。
4. `backend/internal/core/site_navigation.go`：`siteNavigationResolution` 读取 `document_kind` 与 `includeNonKdocFiles`，按与 `publications.go` 一致规则查询 `document_file_states` / `document_board_states`（`includeNonKdocFiles=false` 时仍保留于 `available` 列表并标为不可发布）。
5. `backend/internal/core/{document_annotations,domain_annotations,document_templates}.go`：统一 `file` 与 `board` 非 `kdoc` 拒绝路径（写接口 `422 document_kind_not_supported`；批注列表 GET 受 OpenAPI `400` 约束返回 `400 MALFORMED_REQUEST`）。
6. `backend/internal/core/{publication_private,publication_public}.go`：上下文改为仅传 HTTP 方法字符串（`WithPublicResourceMethod` / `publicResourceMethodFrom`）。
7. `apps/site-renderer/src/lib/fileResources.ts`：回退文件名在扩展名合法时保留为 `download<ext>`，对齐 Go `file_documents_policy.go`。

## 3. 验证命令、工作目录与退出码

### 3.1 合并后与收口实跑（`/Users/xiaogang/github/jacktea/DocFabric` @ `0c171059`）

| 命令 | cwd | 退出码 | 结果摘要 |
| --- | --- | --- | --- |
| `git merge --no-ff codex/p2-e36-review-fixes -m "merge(p2-e36): resolve dual-axis standards and spec review findings"` | repo root | `0` | `ort` 无冲突合入（17 files changed, `+641 / -139`） |
| `node scripts/sync-pdf-viewer-tarballs.mjs --check && node scripts/sync-pdfjs-runtime-assets.mjs --check` | repo root | `0` | 双 tarball 与双端 193 个 `pdfjs-dist@5.4.530` 文件通过 |
| `pnpm codegen:check && pnpm validate-contracts` | repo root | `0` | `0.110.0, 350 operations` / `1098 cases` / `20 ordered SQL files` / `48 package schema cases` / `66 search matrix entries` / `141 KDoc matrix` 全部通过 |
| `git diff --name-only 1ad7d648..HEAD -- backend/migrations/` | repo root | `0` | 仅 `0020_multi_type_documents.sql`、`README.md`、`manifest.json`（`0001..0019` 零改动） |
| `pnpm db:constraints`（独立运行） | repo root | `0` | 1m7s；`docfabric_migration_smoke`（空库）与 `docfabric_upgrade_probe`（存量升级）全部通过（含 `PASS: 0020_multi_type_documents`），一次性 PG 17.2 容器已清理 |

### 3.2 修复分支实施侧实跑汇报（`spec-implementer`，`/tmp/docfabric-wt-p2-e36/review-fixes` @ `b100c0e6`）

| 命令 | cwd | 退出码 | 结果摘要 |
| --- | --- | --- | --- |
| `pnpm install --frozen-lockfile --prefer-offline` | worktree root | `0` | 2.2s |
| `node scripts/sync-pdfjs-runtime-assets.mjs && node scripts/sync-pdf-viewer-tarballs.mjs --check && node scripts/sync-pdfjs-runtime-assets.mjs --check` | worktree root | `0` | 双端 193 文件同步与校验通过 |
| `pnpm codegen:check && pnpm validate-contracts` | worktree root | `0` | 350 ops / 1098 cases / 20 SQL / 141 KDoc matrix 通过 |
| `go test ./internal/core/... ./internal/worker/... ./internal/search/...` | `.../backend` | `0` | `core` 1.800s、`worker` 2.170s、`search` 1.298s |
| `pnpm lint && pnpm build` | worktree root | `0` | Prettier、`go vet`、全包 lint 与构建通过 |
| `pnpm --filter @docfabric/site-renderer test` | worktree root | `0` | 293/293 pass（40.3s） |
| `pnpm core:integration`（第 2 次，修复测试 SQL `started_at` 后） | worktree root | `0` | 全绿（含 `zip.Deflate` 安全头、`Range` 魔数复核、草稿导航预览、`board` 422/400、`HEAD`+`Range` 新增断言） |
| `pnpm worker:smoke`（补全 fixture `DocumentKind` 后） | worktree root | `0` | 38s 全绿（含 `TestTransferNativeV2ImportValidatesFileMagicBytesAndSVG`） |
| `gofmt -l backend/internal/worker/transfer_native_v2_test.go && node scripts/sync-pdf-viewer-tarballs.mjs --check && node scripts/sync-pdfjs-runtime-assets.mjs --check` | worktree root | `0` | 格式与资源通过 |
| `go vet ./internal/worker/...` | `.../backend` | `0` | 通过 |

## 4. 仍未验证项

- `native_import_http.go` 单文件 `.dfpkg` v2 新版本应用 HTTP 端点未新增专门集成测试（共享 `prepareImportedFileBlob` 与 `CommitNativePackageImport` 已有单测及真实 PG 测试）。
- `publicResourceRawResponse` 的 `HEAD` 请求体抑制逻辑未改动（`HEAD` + `Range` 已在 `zip.Store` 路径验证）。
- `deploy/docker/backend.Dockerfile` `cli-dist` 与 `worker` 镜像待配置 `GOPROXY` 或 CI 环境构建复验。
- 未执行 `git push`、合并 `main`、打 tag 或发布部署。

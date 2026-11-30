# P2-E25 批次收口交接 — 管理端文档导入导出体系（阶段 1 `P2-E24` + 阶段 2 `P2-E25`）全部交付

- 生成时间：2026-11-30
- 基线分支：`codex/document-import-export`（`P2-T103`～`P2-T114` 与收口项 `P2-T113` 均已完成并**本地提交**，未 push、未合并）
- 批次状态：`P2-E24`（`P2-T103`～`P2-T108`）与 `P2-E25`（`P2-T109`～`P2-T114`）**全部 `Done` / `self_review_passed`**；registry 中本批次无 `Planned` / `Ready` / `In Progress` 任务
- 下一候选（需用户调度，非自动开工）：① 分支合并 / push 由用户调度；② AI 能力二期立项（跨实体知识生成）或 `P9-E01`（Yjs 实时协同，维持 `Deferred`）；③ V1 发布准备复核（保持 `P8-EXIT` `not_ready` 独立评估口径）

## 1. 当前进度摘要

阶段 1 `P2-E24`（底座 + 全格式导出闭环）与阶段 2 `P2-E25`（全格式两步预检导入闭环）共 13 项任务全部收口：

- **`P2-T103`**：OpenAPI `0.88.0` / 迁移 `0066`（`document_transfer_jobs`）；阶段 2 复用同表。
- **`P2-T104`**：纯 Go 导出转换引擎（`backend/internal/transfer/`：Markdown / 对称 ZIP / OOXML `.docx` 含 OMML）。
- **`P2-T105`**：Typst PDF 出版引擎 + `worker` 离线容器（`typst 0.15.1` / Noto CJK / `mitex 0.2.7`），`server` 保持 distroless。
- **`P2-T106`**：Core 导出 API、Worker 异步导出流水线、RustFS 24h 留存与「24h 回收 + `410`」。
- **`P2-T107`**：Admin-Web 全触点导出界面（单篇菜单 / 整库配置弹窗 / 任务抽屉）。
- **`P2-T108`**：阶段 1 真实栈联合验收（连续两轮 38/38 PASS）+ `0065→0066` 无损升级演练。
- **`P2-T109`**：导入契约收口（OpenAPI `0.89.0` / 242 操作 / 790 cases / 1802 protocol cases；4 端点、27 Schema、5 错误码、19 项降级告警）。
- **`P2-T110`**：纯 Go 导入解析引擎（`goldmark` MD / 对称 ZIP 建树与 5 道防线 / OOXML `.docx` 与降级报告）。
- **`P2-T111`**：Core 两步预检与落盘、图片 SHA-256 去重 / SSRF 抓图降级、Worker 批量建树与暂存 1h 回收。
- **`P2-T112`**：Admin-Web 两步导入向导（空间 / 目录树节点 / 文档台账）+ 文档 `KdocDiffView` 覆盖对比与 `412` 冲突弹窗。
- **`P2-T114`**：导出 PDF 排版调优（`10.5pt` / `22mm` / `leading 0.85em` / `justify` / `spacing 1.2em`）、文内 `#<blockId>` 锚点跳转修复与模板 locale 文案（英文 `Page X of Y` / `Contents`）。
- **`P2-T113`（本收口项）**：阶段 2 文档导入全闭环与双向往返真实栈联合验收 + 批次收口（证据 [P2-T113.md](../evidence/P2-T113.md)、脚本 [P2-T113-acceptance.mjs](../evidence/P2-T113-acceptance.mjs)、机读报告 [P2-T113-report.json](../evidence/P2-T113-report.json)）。

`P2-T113` 在真实隔离全栈（PostgreSQL 17.2 + RustFS + Meilisearch + 真实 Go Core + 真实 `docfabric-worker` 镜像 + 生产 `apps/admin-web/dist` 同源代理 + 可控图片 HTTP Mock + Chromium + `@axe-core/playwright`）中连续两轮全绿，覆盖：单篇 `.md`/真实 `.docx` 两步预检导入、`Space → 导出 MD ZIP → 导入新 Space` 双向往返（目录类文档对称还原 / 树层级一致 / 同包 `documentLink` 指向新 `documentId` 且编辑器内可浮层预览并跳转）、图片 SHA-256 去重、外链 SSRF 降级不阻断、11 层超深与路径穿越 ZIP 预检拦截、暂存过期 `410` 重传引导、覆盖草稿 `If-Match` + `412` 冲突保留与确认恢复、Viewer/Reviewer `403` 与归档 `409`、导入后管理端搜索命中且已激活 Publication 零变化、1440/390 × 明暗矩阵与 axe 0，以及中英整库 PDF 回归。

## 2. 关键代码与契约锚点

- **契约事实**：OpenAPI `0.89.0` / 242 操作 / 177 路径 / 790 cases / 1802 protocol cases / 50 sequences；迁移 `0066`（66 迁移 / 133 表 / 42 `z_core_change` 触发器）。阶段 2 未新增迁移。
- **导入端点**（`api/openapi.yaml` §Transfers）：`POST /spaces/{spaceId}/import/preview`、`/import/commit`、`POST /documents/{documentId}/import/preview`、`/import/apply`；单篇 `single_file` commit/apply 需同时携带 `file` 与 **`fileName` 表单字段**（`fileName` 字段缺失会 422 `/file`，这是运行时与预检路径的关键差异）。
- **Core**：`backend/internal/core/document_import.go`（4 端点真实实现、预检零写入、`If-Match` 428/400/412、归档 409、掩码 404）、`transfer_assets.go`（SHA-256 去重 / SSRF 降级 / 占位符替换与 `documentLink` 重写）、`document_links.go`（`validKDocForWrite` 与 `validateInlineDocumentTargets`：作者写库要求 `documentLink` 目标真实存在）。
- **Worker**：`backend/internal/worker/transfer_import_jobs.go`（父到子建树 + 目录类折叠 + 图片批量去重 + 同包 `documentLink` 绑定）、`transfer_cleanup.go`（暂存 1h 回收 → `IMPORT_PREVIEW_EXPIRED`）。
- **解析器**：`backend/internal/transfer/markdown/{parse,zip_parse}.go`、`backend/internal/transfer/docx/parse.go`、`backend/internal/transfer/import_model.go`（`NormalizeKDocArrays`：空块必须序列化 `content: []`，见 §3）。
- **Admin-Web 锚点**：`space-import-btn`、`tree-import-node-<nodeId>`、`doc-import-dropdown-btn`、`import-space-{step-1,upload-input,step-2,submit-btn,done,jump-doc-btn,reupload-btn,commit-error,blocking-errors}`、`import-archive-tree`、`import-tree-folded-<path>`、`import-overwrite-{step-1,upload-input,step-2,diff-container,apply-btn}`、`data-diff-view-tab={unified,split,source}`、`ContentConflictDialog(.comparison-grid/.comparison-basis)`、`transfer-jobs-drawer` / `transfer-job-import-result-<jobId>`。
- **验收脚本可复用环境变量**：`P2T113_FRESH=1`（重建报告）、`P2T113_RUN_LABEL=round-N`、`P2T113_SKIP_BUILD=1`、`P2T113_REUSE_IMAGES=1`、`P2T113_REAL_DOCX=<path>`（默认指向用户提供的 3.7MB 真实产研 Word 文档，仅作外部输入、不入库）。

## 3. 本任务发现并修复的真实缺陷（回归已入仓）

1. **空块 `content: null` 导致真实 Word/Markdown 导入在提交阶段被 422 拒绝**（阻塞级）：真实 `.docx` 中的空标题/空段落（无 inline run）与 Markdown 的空标题/空列表项/空引用块，解析器把 `content` 写成 nil slice；内存内 KDoc 校验通过（Go typed-nil），但提交路径先 JSON round trip 再走 schema，`content: null` 触发 `must be array`，整次导入以 `422 /file` 失败，且预检响应也违反 OpenAPI（`content` 必填数组）。修复：新增 `transfer.NormalizeKDocArrays`（`backend/internal/transfer/import_model.go`）并在 `markdown.Parse` / `docx.Parse` 结尾统一归一化；回归用例 `TestDocxEmptyHeadingAndParagraphEmitJSONArrays`、`TestMarkdownEmptyBlocksEmitJSONArrays`。
2. 验收脚本侧修正（非产品缺陷，记录备复现）：单篇 commit/apply 的 `fileName` 表单字段、en-US 语种草稿的 `locale` 参数、公开站点 Publication 需 `Audience=Public` 来源、编辑器图片为异步 Blob 渲染需等待、`AssetFolderList.items` 字段名、素材 ID 前缀 `a_`、去重素材不迁移素材目录（`folder_id` 仅在新建时写入）、同项目往返导入图片按内容去重复用（`assetsUploaded=0 / assetsReused=1`）。

## 4. 收尾与本地提交要求（必须遵守，逐任务传播）

任务收尾（标记 Done）时必须在当前分支 `codex/document-import-export` **本地提交本次任务的全部产物**，提交后 `git status` 必须干净：

- `git add` 范围 = 验收脚本 / 机读报告 / 证据文档 / 本交接 + `P2-T113` Issue Execution Record + `registry.json` + `STATUS.md` 快照 + `spec`/`plan`/`DEPENDENCIES`/phase-2 README 状态行 + 缺陷修复源码与回归测试（`backend/internal/transfer/{import_model.go,docx/parse.go,markdown/parse.go,docx/parse_test.go,markdown/parse_test.go}`）；
- 提交信息用 `test(p2-t113): ...` 或 `feat(p2-t113): ...` 风格，正文记录验证命令与退出码；**绝不 `git add -A`**，不 `git push`、不合并、不改写历史；
- 交付回复中报告 commit SHA 与批次收口摘要。

## 5. 可直接复制使用的下一会话启动提示词

```text
请严格遵守 AGENTS.md 与 docs/README.md 的分层阅读协议，按 L0→L2 顺序加载：
1. docs/issues/registry.json（确认 `P2-E24` 与 `P2-E25` 全部 Done，无 Planned/Ready/In Progress）
2. docs/issues/phase-2/README.md#p2-e25 与 docs/issues/evidence/P2-T113.md（阶段 2 收口证据与机读报告）
3. docs/adr/ADR-061-document-import-export-and-typst-publishing.md、docs/design/document-import-export-spec.md、docs/plans/document-import-export-plan.md
4. STATUS.md 快照（Current Stage / Phase Status / Immediate Next Steps / Risks）

背景：管理端文档导入导出体系（阶段 1 `P2-E24` + 阶段 2 `P2-E25`）已在分支 codex/document-import-export 上全部交付并本地提交（未 push、未合并），`P2-T113` 已完成真实隔离全栈联合验收（连续两轮全绿，含 P2-T113 验收暴露并修复的解析器空块 `content: null` 阻塞级缺陷与回归测试）。

请先只做只读盘点并向用户报告（不要改动任何文件、不要开工新任务）：
1. 用 `git log --oneline main..codex/document-import-export` 与 `git diff --stat main...codex/document-import-export` 汇总该分支相对 main 的提交数、涉及模块与契约/迁移影响面；
2. 核对 registry/STATUS/spec/plan 叙述与代码事实一致（OpenAPI 0.89.0 / 242 操作 / 迁移 0066 / 133 表 / 66 迁移）；
3. 给出三个后续候选（① 分支合并与 push main 的步骤与风险评估；② AI 能力二期或 P9-E01 Yjs 立项；③ V1 发布准备复核），并等待用户明确调度后再执行。

硬性约束：不 push、不合并、不改写历史、不 `git add -A`；未经用户明确授权不得开工任何新任务。
```

# P2-T104 Handoff — next candidate

- 生成时间：2026-11-29
- 基线分支与提交：`codex/document-import-export`（`P2-T103` 的本地改动**尚未提交**；认领时基线为 `1ba95fec`）
- 下一待执行任务：**[`P2-T104`](../phase-2/P2-T104.md)**（纯 Go 导出转换引擎：树/权限/引用解析、Markdown/ZIP 与 OOXML `.docx`），当前在 [registry.json](../registry.json) 处于 **`Ready`** 状态，等待新会话用户授权启动

## 1. 当前进度摘要

- **`P2-T103` 已完成（`Done` / `self_review_passed`，自审，非独立审查）**，证据 [P2-T103.md](../evidence/P2-T103.md) 与机读台账 [P2-T103-commands.json](../evidence/P2-T103-commands.json)。
  - **迁移**：`backend/migrations/0066_document_transfer_jobs.sql`（66 迁移 / 133 表 / 42 `z_core_change`，历史 `0001..0065` 逐字节不变），已注册 `manifest.json`。
  - **契约**：OpenAPI `0.88.0` / 238 操作 / 764 cases / 1754 protocol cases / 50 sequences；新增 7 个导出与转移任务操作、22 个 Schema、5 个 Problem 响应。
  - **生成物**：`backend/internal/coreapi/api.gen.go`、`packages/core-client/src/schema.gen.ts`、`backend/internal/codegenspike/replay.gen.go`、`tools/codegen/manifest.json` 已同步。
  - **接线**：`backend/internal/core/transfer.go` 的 7 个处理器返回 `ErrNotImplemented`；`backend/internal/server/server_test.go` 有 `TestTransferRoutesReportBusinessGap` 锁定「501 而不是伪造制品」。
  - **边界**：零转换引擎、零运行时、零 Admin UI、零 Dockerfile、零导入端点；根级 7 项门禁全 0。
- **当前契约事实**：OpenAPI `0.88.0` / 238 操作 / 764 cases / 1754 protocol cases；迁移 66 / 133 表 / 42 `z_core_change`。

## 2. 关键设计与代码锚点

- **设计依据**
  - [ADR-061](../../adr/ADR-061-document-import-export-and-typst-publishing.md) D1、D3、D4
  - [document-import-export-spec.md](../../design/document-import-export-spec.md) §2.1～§2.3、§2.5（三格式矩阵、ZIP 目录对称、单一 Locale 与告警、20 类块映射矩阵）
  - [document-import-export-plan.md](../../plans/document-import-export-plan.md) §2、§4（`P2-T104` 行）
- **契约锚点（本任务必须消费，不得改写语义）**
  - `api/openapi.yaml`：`DocumentExportRequest`、`DocumentPdfExportRequest`、`SpaceExportRequest`、`PdfOptions`、`ExportWarning`/`ExportWarningCode`（10 个封闭告警码）、`TransferJob*`；同步导出 200 的三种媒体类型与必选 `X-DocFabric-Export-Warnings`。
  - `api/PROTOCOL.md#p2-t103--文档导出与传输任务契约0880`：降级与告警规则、`EXPORT_EMPTY_SCOPE` 双语义、`pdfOptions` 仅 PDF 允许。
  - 迁移 `backend/migrations/0066_document_transfer_jobs.sql`：`input_payload`/`result_payload` 是对象，`warnings[]` 属于 `result_payload` 或任务详情产物，不在表上开新列。
- **规范边界（必须读）**
  - [packages/kdoc-markdown/README.md](../../../packages/kdoc-markdown/README.md)：服务端 Go 是权威实现，前端 `packages/kdoc-editor/src/core/kdocToMarkdown.ts` 只是语法参考；两端不一致时以正式合同 + 服务端单测为准。
- **KDoc 合同与参考**
  - [packages/kdoc-schema/schema.json](../../../packages/kdoc-schema/schema.json)（20 类顶层块 + 全部 inline marks）
  - [packages/kdoc-schema/fixtures/rich-document.json](../../../packages/kdoc-schema/fixtures/rich-document.json)（覆盖度最高的正例，建议作为导出单测主夹具）
  - 前端参考实现：`packages/kdoc-editor/src/core/kdocToMarkdown.ts`（`kdocToMarkdown`、标题/列表/Callout/表格/数学语法习惯）
- **相关既有 Go 代码**
  - `backend/internal/kdoc/`（`kdoc.go`、`document_links.go`、`document_refs.go`、`schema.gen.go`）：KDoc 校验与 documentLink/documentRef 校验语义，导出器应复用它而不是自造解析。
  - `backend/internal/core/document_links.go`、`publication_references.go`：链接/引用解析与掩码的既有判定风格。
  - `backend/internal/core/transfer.go`：本任务不改处理器，只在其下游增加可被 `P2-T106` 调用的引擎包。

## 3. 非目标边界（Non-goals for P2-T104）

- 不改 `api/openapi.yaml`、`api/PROTOCOL.md`、任何 fixtures 或生成物（契约在 `P2-T103` 已冻结；若确有缺口，先记录并暂停，不要就地改契约）。
- 不实现 Typst/PDF 模板、不改 `deploy/docker/backend.Dockerfile`（`P2-T105`）。
- 不实现 HTTP handler、Worker 队列、RustFS 制品留存或鉴权下载（`P2-T106`）。
- 不改 `apps/admin-web`、`packages/kdoc-editor`、`apps/site-renderer`；本任务只新增 `backend/internal/transfer/...`。
- 不实现导入解析（`P2-T110`）；不向远端 `push`；不自动开始 `P2-T105`。

## 4. 可直接复制使用的下一会话启动提示词

```text
请严格遵守 AGENTS.md 与 docs/README.md 的分层阅读协议，按 L0→L2 顺序加载：
1. docs/issues/registry.json（确认 P2-T104 为 Ready、依赖 P2-T103 为 Done）
2. docs/issues/phase-2/P2-T104.md 与 docs/issues/handoffs/P2-T104-next-session.md
3. docs/adr/ADR-061-document-import-export-and-typst-publishing.md（D1、D3、D4）、docs/design/document-import-export-spec.md（§2.1～§2.3、§2.5）、docs/plans/document-import-export-plan.md（§2、§4）
4. packages/kdoc-markdown/README.md、packages/kdoc-schema/schema.json 与 packages/kdoc-schema/fixtures/rich-document.json、packages/kdoc-editor/src/core/kdocToMarkdown.ts
5. api/openapi.yaml 中 DocumentExportRequest / SpaceExportRequest / PdfOptions / ExportWarning* / TransferJob* 与 api/PROTOCOL.md 的 P2-T103 章节

任务目标：在当前分支 codex/document-import-export 上正式认领并完成 P2-T104「纯 Go 导出转换引擎（树/权限/引用解析、Markdown/ZIP 与 OOXML .docx）」。

执行要求：
1. 开始前将 docs/issues/registry.json 与 docs/issues/phase-2/P2-T104.md 状态更新为 In Progress 并登记 Owner 与基线；
2. 新增 backend/internal/transfer/（bundle.go、resolver.go、filename.go）：与数据库/存储解耦的导出域模型、整库/子树遍历与空目录剪枝、跨平台文件名清洗与同层去重、目录类文档 `<name>/<name>.ext` 规则，snippetRef 精确已批准修订展开（含循环深度上限）、documentRef 无权时中性占位、documentLink 集合内映射；
3. 新增 backend/internal/transfer/markdown/：确定性序列化全部 20 类 KDoc 块与全部 inline marks，单篇无图直出 .md、含图或整库输出 .zip（内嵌 assets/、同包 documentLink 重写为相对 .md 路径）；
4. 新增 backend/internal/transfer/docx/：纯 Go archive/zip + encoding/xml 生成规范 7 部件 OOXML（Heading1..6、多级列表、gridSpan/vMerge/底色/边框、代码块灰底、Callout 彩条、图片嵌入与对齐、超链接与书签），并实现基础 LaTeX → OMML（<m:oMath>）转换与超子集安全降级告警；
5. 只新增 backend/internal/transfer/... 下的代码与单测，不改 api/、fixtures、生成物、kdoc-schema、kdoc-editor、admin-web、Dockerfile；
6. 运行 `cd backend && go test ./internal/transfer/...` 与根级 `pnpm lint && pnpm test && pnpm build` 确保全部退出码 0（PATH 前置 /Users/xiaogang/sdk/go1.25.5/bin）；
7. 按 Review → 自审 → Done 收口，同步 P2-T104 Execution Record、registry.json、docs/issues/evidence/P2-T104.md，并生成 P2-T105-next-session.md（保持 P2-T105 为 Ready 待授权，不自动开工、不 push）。
```

# P2-T155 下一会话启动交接 — Core 与 Worker 原生包导入链路（预检、单文档覆盖、已有 Space 与新建 Space 原子导入）

- 生成时间：2026-12-19
- 前置完成任务：[`P2-T154`](../phase-2/P2-T154.md)（**Done / `self_review_passed` 自审** · [`evidence/P2-T154.md`](../evidence/P2-T154.md)）
- 下一优先候选：[`P2-T155`](../phase-2/P2-T155.md)（当前保持 **`Planned`**，待用户明确授权后认领开工）
- 分支与基线：`codex/p2-t152-native-package-contracts`（包含 `P2-T152` 契约底座、`P2-T153` 纯 Go `.dfpkg` 引擎与 `P2-T154` 导出全链路，均仅本地提交、未执行 `git push`/合入主干/打 tag）

---

## 1. 当前进展摘要（`P2-T152` + `P2-T153` + `P2-T154` 已交付基石）

1. **正式契约与迁移（`P2-T152`）**：
   - `packages/package-schema/` + `pkgschema.Validate`（`manifest`/`space`/`document`/`variant`/`resources`）已就绪；迁移 `0014_native_package_transfer_jobs.sql` 已扩展 `export_space_native`、`import_space_native`、`import_new_space_native`；OpenAPI `0.105.0` 已完成 Go/TS Codegen。
2. **纯 Go `.dfpkg` 流式编解码与重映射内核（`P2-T153`，[`backend/internal/transfer/nativepkg/`](../../../backend/internal/transfer/nativepkg/reader.go)）**：
   - `nativepkg.OpenArchive` / `OpenArchiveFile` / `CopyBlob` 已提供完整的 ZIP 安全检查、膨胀比（`20:1`）、数量上限（8000 文件 / 1000 文档 / 树深 10 / 资产 8 MiB / 正文 20 MiB）、高版本拒绝与同大版本未知字段兼容，以及逐文件 SHA-256 + 字节数校验。
   - `nativepkg.InspectReferences`、`nativepkg.RemapKDocBody`（含包内互链无损重映射、包外悬空 `documentLink` 降级与缺失 `snippetRef` 受控内联展开）、`nativepkg.SlugRegistry` / `DisambiguateSlug` 均已就绪。
   - `P2-T154` 已同步修正 `validateSpaceTree` 对父节点的校验：允许 `document` 下挂子 `document`，仍禁止 `folder` 下挂在 `document` 下。
3. **原生包导出链路（`P2-T154`）**：
   - [`backend/internal/transfer/source/native.go`](../../../backend/internal/transfer/source/native.go)、[`backend/internal/core/document_export.go`](../../../backend/internal/core/document_export.go)、[`backend/internal/core/transfer_jobs.go`](../../../backend/internal/core/transfer_jobs.go) 与 [`backend/internal/worker/transfer_jobs.go`](../../../backend/internal/worker/transfer_jobs.go) 已打通单文档同步直出与 Space/子树异步导出，可直接用来生成端到端真实 `.dfpkg` 包测试 `P2-T155` 导入往返。

---

## 2. 下一阶段（`P2-T155`）代码与契约锚点

| 锚点                                                                                                            | 用途说明                                                                                                                                                                                                                                                               |
| :-------------------------------------------------------------------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`docs/issues/phase-2/P2-T155.md`](../phase-2/P2-T155.md)                                                       | 进口链路 Goal / Scope / Non-goals / Acceptance Criteria                                                                                                                                                                                                                |
| [`docs/design/native-lossless-package-spec.md`](../../design/native-lossless-package-spec.md)（§5、§6、§7、§8） | 4 类导入入口、Assets/Drawings/Snippets 去重与 RBAC 防线、外部引用处理、三阶段 All-or-Nothing 事务协议                                                                                                                                                                  |
| [`backend/internal/transfer/nativepkg/`](../../../backend/internal/transfer/nativepkg/reader.go)                | 复用 `OpenArchiveFile` / `CopyBlob` / `InspectReferences` / `RemapKDocBody` / `SlugRegistry`                                                                                                                                                                           |
| [`backend/internal/core/document_import.go`](../../../backend/internal/core/document_import.go)                 | 现有导入处理骨架，含 `P2-T152` 预留的 `PreviewProjectSpaceImport` / `CommitProjectSpaceImport` `TODO(P2-T155)` 占位                                                                                                                                                    |
| [`backend/internal/worker/transfer_import_jobs.go`](../../../backend/internal/worker/transfer_import_jobs.go)   | 现有异步导入作业分发器（当前仅放行 `import_markdown_zip`），需扩展 `import_space_native` 与 `import_new_space_native`（注意遵守 `TestWorkerNoDirectCoreTableWrites` 架构边界）                                                                                         |
| [`backend/internal/worker/transfer_cleanup.go`](../../../backend/internal/worker/transfer_cleanup.go)           | 已有导入暂存包 1h 过期与失败/取消对象清理逻辑                                                                                                                                                                                                                          |
| [`scripts/core-integration.mjs`](../../../scripts/core-integration.mjs#L547-L557)                               | **`P2-T155` 重要门禁说明**：`P2-T154` 期间 `pnpm core:integration` 全 Go 测试均通过但脚本末尾 `LIVE_CONTRACT` 报 `295/297`（缺少 `previewProjectSpaceImport`、`commitProjectSpaceImport`）；`P2-T155` 补齐此二端点与 `LIVE_CONTRACT` 捕获后将恢复 `297/297` 退出码 `0` |
| [`backend/internal/transfer/markdown/*`](../../../backend/internal/transfer/markdown/parse.go)                  | 工作区既有他人未提交修改，**严禁触碰或格式化**                                                                                                                                                                                                                         |

---

## 3. 非目标与安全边界

- [`P2-T155`](../phase-2/P2-T155.md) **严禁**在本票修改 Admin Web 界面或 `docfabric` CLI（归 [`P2-T156`](../phase-2/P2-T156.md)）。
- **核心产品与权限红线**：
  - 导入生成的所有文档与变体统一落为 `draft` 状态的 `WorkingCopy`，绝不自动生成 `document_revisions`、批准修订或触发发布；
  - 新建 Space 导入仅限 Project `Administrator`（`Editor` 返回 `403`）；已归档 Project / Space 全部导入操作返回 `409 ARCHIVED`；
  - `Editor` 遇到缺失 Snippet 未授权 `inline_expand` 时返回 `403 SNIPPET_APPROVAL_FORBIDDEN`，绝不可越权自动批准 Snippet；仅 `Reviewer` / `Administrator` 可自动新建并批准 Snippet `revision 1`；
  - 严格遵守 `ADR-074` 事务外对象 I/O 约束与 `organizations -> projects -> resources` 加锁顺序，失败时回滚 DB 并尽力清理本次新写入 RustFS 的孤立对象键（All-or-Nothing）；
  - Worker 写 Core 表须遵循 `TestWorkerNoDirectCoreTableWrites`（通过 `core` 提交器而非 Worker 直接 DML Core 表）。
- 运行所有 Go 命令必须携带 `PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH" GOTOOLCHAIN=local`。
- 未经用户明确调度不自动开启 `P2-T155`；保留工作区既有他人未提交的 `markdown/*` 文件，不执行 `git push`/合并/tag/发布。

---

## 4. 可直接复制使用的下一会话启动提示词

```text
你在 /Users/xiaogang/github/jacktea/DocFabric 工作，当前分支为 codex/p2-t152-native-package-contracts（P2-T152、P2-T153、P2-T154 均已在本地分支完成并提交，未 push）。所有 Go 命令请使用 PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH" GOTOOLCHAIN=local；请保留工作区既有他人未提交文件 backend/internal/transfer/markdown/* 切勿触碰。

请先阅读 AGENTS.md、docs/issues/registry.json、docs/issues/phase-2/P2-T155.md、docs/design/native-lossless-package-spec.md（§5、§6、§7、§8）与 docs/issues/handoffs/P2-T155-next-session.md：
1) 将 P2-T155 在 docs/issues/registry.json 中开放为 Ready 并认领开工（Status -> In Progress）。
2) 基于 backend/internal/transfer/nativepkg/、backend/internal/core/document_import.go 与 backend/internal/worker/transfer_import_jobs.go，实现 Core 与 Worker 原生包导入全链路：统一预检（Preview）、编辑器单文档 If-Match 覆盖（/documents/{id}/import/preview & /apply）、已有 Space 导入（/spaces/{id}/import/preview & /commit，兼容单文档与 Space 包）以及 Project 级新建 Space 原子导入（/projects/{id}/spaces/import/preview & /commit，含 LIVE_CONTRACT 捕获使 core:integration 恢复 297/297 全绿）。
3) 严格守卫 Administrator 新建 Space、已归档 409 ARCHIVED、Editor 缺失 Snippet 403 SNIPPET_APPROVAL_FORBIDDEN 与 inline_expand 降级、Assets/Drawings/Snippets 去重与三阶段 All-or-Nothing 事务补偿清理，并补齐完整单测与真实 PostgreSQL+RustFS 集成/故障注入测试后完成全项验证与本地提交。
```

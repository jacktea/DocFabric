# P2-T154 下一会话启动交接 — Core 与 Worker 原生包导出链路（并解锁 P2-T155）

- 生成时间：2026-12-19
- 前置完成任务：[`P2-T153`](../phase-2/P2-T153.md)（**Done / `self_review_passed` 自审** · [`evidence/P2-T153.md`](../evidence/P2-T153.md)）
- 下一优先候选：[`P2-T154`](../phase-2/P2-T154.md)（并同步解锁可并行的 [`P2-T155`](../phase-2/P2-T155.md)；当前均保持 **`Planned`**，待用户明确授权后认领开工）
- 分支与基线：`codex/p2-t152-native-package-contracts`（HEAD `64e070b1` 为 `P2-T152` 本地提交；`P2-T153` 纯 Go 引擎代码当前在本地工作区已验证完成、未提交，未执行 `git push`/合入主干/打 tag）

---

## 1. 当前进展摘要（`P2-T152` + `P2-T153` 已交付基石）

1. **正式契约与迁移（`P2-T152`，已提交 `64e070b1`）**：
   - `packages/package-schema/` + `pkgschema.Validate` 就绪；迁移 `0014_native_package_transfer_jobs.sql` 扩展了 `export_space_native`、`import_space_native`、`import_new_space_native`；OpenAPI `0.105.0` 已完成 Codegen。
2. **纯 Go `.dfpkg` 流式编解码与引用重映射内核（`P2-T153`，[`backend/internal/transfer/nativepkg/`](../../../backend/internal/transfer/nativepkg/writer.go)）**：
   - **Writer**：`nativepkg.NewStreamWriter` / `nativepkg.WritePackage` 支持按 SHA-256 自动去重写入 `blobs/<sha256>`，校验全套 Schema 与 KDoc V1，并生成含全量 `files[]` 与 `stats` 的 `manifest.json`。
   - **Reader & 安全防线**：`nativepkg.OpenArchive` / `OpenArchiveFile` / `CopyBlob` 执行路径安全、ZIP Bomb（`20:1`）、上限校验（8000 文件 / 1000 文档 / 树深 10 / 资产 8 MiB / 正文 20 MiB）、高版本拒绝与同大版本未知字段忽略，以及逐文件 SHA-256 + byte size 强制核验。
   - **重映射与受控降级**：`nativepkg.InspectReferences`、`nativepkg.RemapKDocBody`（含包外悬空 `documentLink` 降级与缺失 `snippetRef` 展开）、`nativepkg.SlugRegistry` / `DisambiguateSlug` 均已就绪并通过全 23 种 Block / 4 Inline / 9 Mark 零损往返与安全防御单测。

---

## 2. 下一阶段（`P2-T154` / 并行 `P2-T155`）代码与契约锚点

| 锚点 | 用途说明 |
| :--- | :--- |
| [`docs/issues/phase-2/P2-T154.md`](../phase-2/P2-T154.md) | 导出链路 Goal / Scope / Non-goals / Acceptance Criteria（单文档同步直出 + Space/子树异步导出） |
| [`docs/issues/phase-2/P2-T155.md`](../phase-2/P2-T155.md) | 可并行导入链路规格（预检、单文档 `If-Match` 覆盖、已有/新建 Space 原子导入） |
| [`docs/design/native-lossless-package-spec.md`](../../design/native-lossless-package-spec.md)（§3、§4、§6、§7） | 导出范围、过滤与空目录保留策略、权限与归档态矩阵 |
| [`backend/internal/transfer/nativepkg/`](../../../backend/internal/transfer/nativepkg/writer.go) | 直接消费 `StreamWriter` / `InspectReferences` / `CanonicalJSONSHA256` |
| [`backend/internal/transfer/source/`](../../../backend/internal/transfer/source/) | 现有 Space/Document 导出数据加载与权限零泄露裁剪逻辑（按需扩展多语言/Folder `labels`/Snippet 精确修订/画板三产物/资产文件夹加载） |
| [`backend/internal/core/`](../../../backend/internal/core/) & [`backend/internal/worker/`](../../../backend/internal/worker/) | 现有导出 API（`POST /documents/{id}/export`、`POST /spaces/{id}/export-jobs`）与 Worker 导出作业执行器 |
| [`backend/internal/transfer/markdown/*`](../../../backend/internal/transfer/markdown/parse.go) | 工作区既有他人未提交修改，**严禁触碰或格式化** |

---

## 3. 非目标与安全边界

- [`P2-T154`](../phase-2/P2-T154.md) **严禁**在本票实现任何导入逻辑（归 [`P2-T155`](../phase-2/P2-T155.md)）或 Admin-Web / `docfabric` CLI 改动（归 [`P2-T156`](../phase-2/P2-T156.md)）。
- 权限零泄露红线：Space 异步导出限 `Editor`/`Administrator`（`Viewer`/`Reviewer` 返回 `403`）；无权文档及其独享资产/画板/Snippet 必须静默排除（零计数、零告警）；`contentMode = "approved"` 跳过未批准变体并保留空目录骨架；已归档 Project/Space 允许正常导出。
- 运行所有 Go 命令必须携带 `PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH" GOTOOLCHAIN=local`。
- 未经用户明确调度不自动开启 `P2-T154` / `P2-T155`；保留工作区既有他人未提交的 `markdown/*` 文件，不执行 `git push`/合并/tag/发布。

---

## 4. 可直接复制使用的下一会话启动提示词

```text
你在 /Users/xiaogang/github/jacktea/DocFabric 工作，当前分支为 codex/p2-t152-native-package-contracts（P2-T152 已提交为 64e070b1，P2-T153 纯 Go 引擎已完成并通过验证、当前在本地工作区，未 commit/push）。所有 Go 命令请使用 PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH" GOTOOLCHAIN=local；请保留工作区既有他人未提交文件 backend/internal/transfer/markdown/* 切勿触碰。

请先阅读 AGENTS.md、docs/issues/registry.json、docs/issues/phase-2/P2-T154.md、docs/design/native-lossless-package-spec.md（§3、§4、§6、§7）与 docs/issues/handoffs/P2-T154-next-session.md：
1) 如有需要可先将本地已完成的 P2-T153 整理提交（排除 backend/internal/transfer/markdown/*），然后将 P2-T154 开放为 Ready 并认领开工。
2) 基于 backend/internal/transfer/nativepkg/ 与 backend/internal/transfer/source/，实现 Core 单文档同步原生导出（POST /api/v1/documents/{documentId}/export format="native_package"）与 Worker Space/子树异步导出（export_space_native），确保无权文档零泄露裁剪、approved 过滤保留空 Folder 骨架、已归档可读以及资源流式收集写入 RustFS。
3) 补齐覆盖权限矩阵（Viewer/Reviewer/Editor/Admin）、零泄露裁剪、approved 过滤、归档允许导出与大资产流式的集成测试并完成全项验证。
```

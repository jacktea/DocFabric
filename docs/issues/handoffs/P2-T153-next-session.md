# P2-T153 下一会话启动交接 — 纯 Go `.dfpkg` 流式编解码引擎与引用重映射内核

- 生成时间：2026-12-18
- 前置完成任务：[`P2-T152`](../phase-2/P2-T152.md)（**Done / `self_review_passed` 自审** · [`evidence/P2-T152.md`](../evidence/P2-T152.md)）
- 下一优先候选：[`P2-T153`](../phase-2/P2-T153.md)（当前状态 **`Planned`**，待用户明确授权后认领开工）
- 分支与基线：`codex/p2-t152-native-package-contracts`（基于 `main@226bf029`；**仅本地改动，未 `git commit`、`git push`、合入主干或打 tag**）

---

## 1. 当前进展摘要（`P2-T152` 已交付基石）

`P2-T152` 已落地 `.dfpkg` 原生无损包的全部正式契约与数据库基线，后续 [`P2-T153`](../phase-2/P2-T153.md)（及并发段 `P2-T154`/`P2-T155`）可直接消费：

1. **平台级 JSON Schema 契约（[`packages/package-schema/`](../../../packages/package-schema/README.md)）**：
   - `manifest.schema.json`、`space.schema.json`、`document.schema.json`、`variant.schema.json`、`resources.schema.json`；
   - Go 侧校验引擎 [`backend/internal/transfer/pkgschema/validator.go`](../../../backend/internal/transfer/pkgschema/validator.go)（调用 `kdoc.FormalSchema` / `kdoc.FormalSubschema` + 完整语义层校验）已就绪且与 [`scripts/package-contract.mjs`](../../../scripts/package-contract.mjs) 达成 33/33 双向 1:1 一致。
2. **数据库迁移 `0014`（[`backend/migrations/0014_native_package_transfer_jobs.sql`](../../../backend/migrations/0014_native_package_transfer_jobs.sql)）**：
   - 扩展 `document_transfer_jobs` 的 `export_space_native`、`import_space_native`、`import_new_space_native`；`space_id` 保持可空，通过 `pnpm db:smoke && pnpm db:constraints`。
3. **OpenAPI `0.105.0` 与 Codegen（[`api/openapi.yaml`](../../../api/openapi.yaml)）**：
   - 297 operations、MIME `application/vnd.docfabric.package+zip`、26 项 `ImportWarningCode`、11 项 `ImportBlockingCode`、新增 `previewProjectSpaceImport`/`commitProjectSpaceImport` 与全量 Go/TS 产物通过 `codegen:check` 与 `validate-contracts`。

---

## 2. 下一阶段（`P2-T153`）代码与契约锚点

| 锚点 | 用途说明 |
| :--- | :--- |
| [`docs/issues/phase-2/P2-T153.md`](../phase-2/P2-T153.md) | 本票完整 Goal / Scope / Non-goals / Acceptance Criteria |
| [`docs/design/native-lossless-package-spec.md`](../../design/native-lossless-package-spec.md)（§2、§5.2～§5.4） | `.dfpkg` ZIP 布局、SHA-256 清单、ID 重映射、Slug 避让、外部引用降级与 Snippet 展开规则 |
| [`backend/internal/transfer/pkgschema/validator.go`](../../../backend/internal/transfer/pkgschema/validator.go) | 现成 JSON Schema + 语义校验入口（`pkgschema.Validate`） |
| [`backend/internal/transfer/zipbomb.go`](../../../backend/internal/transfer/zipbomb.go) | 复用既有 ZIP Bomb 防护、路径穿越/膨胀比/上限检查 |
| [`backend/internal/kdoc/`](../../../backend/internal/kdoc/kdoc.go) | KDoc V1 结构与语义校验、documentLink/documentRef/snippetRef 遍历基础 |
| [`backend/internal/transfer/markdown/*`](../../../backend/internal/transfer/markdown/parse.go) | 工作区既有他人未提交修改，**严禁触碰或格式化** |

---

## 3. 非目标与安全边界

- [`P2-T153`](../phase-2/P2-T153.md) **严禁**在本票提前编写 Core HTTP 接口或 PostgreSQL/RustFS I/O（分别归 [`P2-T154`](../phase-2/P2-T154.md) 与 [`P2-T155`](../phase-2/P2-T155.md)）；应保持为纯 Go 领域内核（`backend/internal/transfer/nativepkg/` 及纯 KDoc 重写 helper）。
- **必须**逐文件验证 ZIP 条目与 `manifest.json` `files[]` 的 1:1 对应与 SHA-256 + byte size；支持流式写入/读取与 SHA-256 计算；禁止 `..`/绝对路径/符号链接/重复实体，保持安全上限（`20:1`、8000 文件、1000 文档、树深 10、资产 8 MiB、正文 20 MiB）。
- 运行所有 Go 命令必须携带 `PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH" GOTOOLCHAIN=local`。
- 未经用户明确调度不自动开启 `P2-T153`；保留已有未提交文件，不执行 `git push`/合并/tag/发布。

---

## 4. 可直接复制使用的下一会话启动提示词

```text
你在 /Users/xiaogang/github/jacktea/DocFabric 工作，当前分支为 codex/p2-t152-native-package-contracts（本地已本地完成 P2-T152 并通过验证，未 commit/push）。所有 Go 命令请使用 PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH" GOTOOLCHAIN=local；请保留工作区既有他人未提交文件 backend/internal/transfer/markdown/* 切勿触碰。

请先阅读 AGENTS.md、docs/issues/registry.json、docs/issues/phase-2/P2-T153.md、docs/design/native-lossless-package-spec.md（§2、§5.2～§5.4）与 docs/issues/handoffs/P2-T153-next-session.md：
1) 将 P2-T153 开放为 Ready 并认领开工（可基于当前分支继续开发或在明确需要时整理阶段提交后继续）。
2) 实现纯 Go `.dfpkg` 流式编解码引擎与引用重映射内核（backend/internal/transfer/nativepkg/ 与 KDoc 重映射/Snippet 展开 helper），复用 pkgschema.Validate 与 zipbomb 防护，不引入 PostgreSQL / RustFS / Core HTTP 业务代码（留待 P2-T154/P2-T155）。
3) 覆盖全部 23 种 KDoc V1 Block / 4 种 Inline / 9 种 Mark 的零损往返、文件篡改/缺漏/多余实体拒绝、ZIP Bomb 与上限拦截、包内重映射与包外 documentLink 扁平化/Snippet 展开等完整单测。
```

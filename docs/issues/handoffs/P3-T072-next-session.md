# Next Session Handoff — `P3-T072`（管理侧 `/mcp/v1` 容器/素材工具与 `initialize.instructions` 树指引）

- 交接生成时间：2026-12-12
- 当前分支：`codex/mcp-authoring-and-assets`（仅本地，未 push）
- 当前进度：`P3-T071` 已完成（Done / `self_review_passed`，证据 [P3-T071.md](../evidence/P3-T071.md)）；`P3-T072` 为 **`Ready`**

## 1. 当前进度摘要

- 已冻结 [ADR-072](../../adr/ADR-072-mcp-authoring-and-asset-ingestion.md)、[功能规格](../../design/mcp-authoring-and-assets-spec.md) 与 [实施计划](../../plans/mcp-authoring-and-assets-plan.md)。
- `P3-T071` 已完成 `backend/internal/transfer/markdown/parse.go` 增强：块级/行内 `<img src/alt>` 安全白名单提取（不误发 `html_stripped`，危险协议与混排 HTML 继续剥离）、`docfabric://asset/{assetId}` 识别（生成 `ImportImageRef{Kind: "local", SourceRef: "docfabric://asset/" + assetID}` 且不发 `image_unavailable`）以及本地相对路径 `url.PathUnescape` 等价归一化。
- OpenAPI 维持 `0.98.0`（290 操作），数据库迁移维持 `0001`～`0005`（146 表）。

## 2. 本任务目标与关键锚点

- `backend/internal/mcp/`（`types.go`、`server.go`、`mcp_test.go`）：
  1. `ServerConfig` 新增可选 `Instructions string`；`handleInitialize` 在 `strings.TrimSpace(s.cfg.Instructions) != ""` 时在 `result` 顶层输出 `"instructions"`；读者侧 `/_mcp` 不设置该字段。
- `backend/internal/core/mcp_admin.go`：
  1. 设置管理侧 `/mcp/v1` `Instructions`（草稿红线、Space 树 10 层与「文档套文档 vs 目录套文档」指引、`document` 下禁建 `folder`、图片引用规范）；
  2. 注册 3 只读工具：`list_organizations`、`list_assets`（支持 `folderId` 与 `sha256` 过滤）、`get_asset`；
  3. 注册 5 受控写工具：`create_project`、`create_space`、`create_space_folder`、`import_asset_from_url`、`upload_asset`；
  4. 增强 `create_document_draft`（可选 `position >= 1` 与 `assetRefs`）与 `update_document_draft`（可选 `assetRefs`，维持强 `If-Match` 与 `confirmLossyOverwrite`），并加固 `create_space_folder`、`create_document_draft`、`get_space_tree` 描述；
  5. 在 `parseMCPMarkdown` 与 Core 写事务内校验 `docfabric://asset/{assetId}` 与 `assetRefs`（兼容原始路径与 `url.PathUnescape` 归一化匹配）均归属当前目标 `project_id` 且非清理墓碑，传给 `ReplaceImportImagePlaceholders` 绑定为 KDoc `image` 节点；跨项目或不存在的 `assetId` 一律拒绝（零信息泄露）。
- 关键复用锚点：
  - `backend/internal/core/projects.go`（`create`）、`spaces.go`（`createSpace`）、`space_tree.go`（`createSpaceFolder`、`validateTargetParent`）、`assets.go`（`listAssets`、`getAsset`、`createAsset`）、`asset_import.go`（`importAssetFromURL`、`validateAndNormalizeFetchedImage`）、`transfer_assets.go`（`ReplaceImportImagePlaceholders`）、`mcp_admin.go`（`runMCPReadTx`/`runMCPWriteTx`）。
  - 测试锚点：`backend/internal/core/mcp_admin_test.go`、`backend/internal/server/mcp_integration_test.go`。

## 3. 非目标与边界

- 不修改 `backend/cmd/docfabric/`（归 `P3-T073`）；
- 不修改 `api/openapi.yaml` 或数据库迁移；
- 不修改读者侧 `/_mcp`（`apps/site-renderer/src/lib/readerMcp.ts`）；
- 红线禁词回归零容忍：`/mcp/v1` 注册表绝不含 `approve`/`reject`/`activate`/`rollback`/`deactivate`/`purge`/`delete`/`permission`/`role`/`member`/`token`/`oidc`/`secret`；
- `read_only` Token 隐藏全部 11 个写工具且强调用返回 `TOKEN_SCOPE_READ_ONLY`；
- 不 push、不合并 `main`；Go 工具链前置 `PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH" GOTOOLCHAIN=local`。

## 4. 下一会话启动提示词（可直接复制）

```text
请严格遵守 AGENTS.md 与 docs/README.md 的分层阅读协议，读取 docs/issues/registry.json、docs/issues/phase-3/P3-T072.md、docs/issues/handoffs/P3-T072-next-session.md、docs/design/mcp-authoring-and-assets-spec.md §1~§2 与 docs/adr/ADR-072-mcp-authoring-and-asset-ingestion.md §D1~D4。

执行 P3-T072：在 backend/internal/mcp/ 扩展 ServerConfig.Instructions，在 backend/internal/core/mcp_admin.go 注入树模型引导、注册 3 个只读工具（list_organizations、list_assets、get_asset）与 5 个受控写工具（create_project、create_space、create_space_folder、import_asset_from_url、upload_asset），增强 create_document_draft（position + assetRefs）与 update_document_draft（assetRefs）及 docfabric://asset/{assetId} 跨项目校验绑定，补齐单测与集成测试（含红线禁词、read_only 拦截、core_change_audit、290/290 零豁免 core:integration 与 validate-contracts）。验证通过后更新 P3-T072 Execution Record、evidence/P3-T072.md、registry.json 与 P3-T073 交接提示词，仅在 codex/mcp-authoring-and-assets 本地提交；不要 push 或合并 main。前置 PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH" GOTOOLCHAIN=local。
```

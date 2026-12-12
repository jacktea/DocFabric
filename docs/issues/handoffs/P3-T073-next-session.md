# Next Session Handoff — `P3-T073`（`docfabric` CLI 与 `docfabric mcp` 本地传图增强：`upload_local_asset` + `.avif` 转码 + `asset upload`）

- 交接生成时间：2026-12-12
- 当前分支：`codex/mcp-authoring-and-assets`（仅本地，未 push）
- 当前进度：`P3-T072` 已完成（Done / `self_review_passed`，证据 [P3-T072.md](../evidence/P3-T072.md)）；`P3-T073` 为 **`Ready`**

## 1. 当前进度摘要

- `P3-T071` 已完成 `backend/internal/transfer/markdown/parse.go` 对块级/行内 `<img ...>` 安全白名单提取、`docfabric://asset/{assetId}` 识别与空格/URL 编码相对路径兼容。
- `P3-T072` 已完成管理侧 `/mcp/v1` 完整建模与素材能力扩展：
  - `backend/internal/mcp/` 扩展 `ServerConfig.Instructions` 并在 `initialize` 返回（读者侧 `/_mcp` 不设置）；
  - `backend/internal/core/mcp_admin.go` 注入树模型指引、注册 3 只读（`list_organizations`、`list_assets`、`get_asset`）与 5 受控写（`create_project`、`create_space`、`create_space_folder`、`import_asset_from_url`、`upload_asset`），并增强 `create_document_draft`（`position` + `assetRefs`）与 `update_document_draft`（`assetRefs`）及 `docfabric://asset/{assetId}` 跨项目校验绑定；
  - `list_assets(projectId, sha256)` 与 Core REST `POST /api/v1/projects/{projectId}/assets` 已全部就绪并通过 `pnpm core:integration`（290/290 零豁免）与 `pnpm validate-contracts`。

## 2. 本任务目标与关键锚点

- `backend/cmd/docfabric/mcp_bridge.go`：
  1. 新增可选 `--api-base-url` flag（缺省读取配置/环境 `baseUrl`，或从 `--endpoint` 剥离尾部 `/mcp/v1` 后拼接 `/api/v1`）；
  2. 透传 `tools/list` 时探测上游是否为管理侧读写会话（仅当非 `/_mcp` 且上游返回的 `tools` 含写工具如 `upload_asset` / `create_document_draft` 时注入 `upload_local_asset` 定义；`read_only` Token 与读者侧 `/_mcp` **绝对不注入**）；
  3. 在 `tools/call` 本地拦截 `upload_local_asset`（入参 `{ projectId, filePath, name?, defaultAltText?, folderId?, idempotencyKey? }`，严格禁止未知字段）：
     - 校验本地常规文件存在且非空（拒绝目录、设备文件、空文件）；
     - `.avif`（扩展名或 `ftypavif`/`ftypavis` 魔数）自动探测宿主机可用转换器（优先级 `/usr/bin/sips -s format png` → `avifdec` → `magick` → `ffmpeg`）转码为临时 PNG 并及时清理；无转换器时返回结构化错误 `code: "UNSUPPORTED_MEDIA_TYPE"`（附安装建议）；
     - 校验非 `.avif` 媒体格式（PNG/JPEG/WebP/SVG/PDF 及 GIF 兼容策略）与 `<= 8 MiB` 大小限制；
     - 计算字节 `sha256`，先调上游 `/mcp/v1` `list_assets(projectId, sha256)` 查重，命中直接返回 `{ assetId, projectId, version, name, mediaType, byteSize, sha256, etag, reused: true }`；
     - 未命中则调 Core REST `POST {apiBaseUrl}/projects/{projectId}/assets`（Bearer Token + `Idempotency-Key` + `validation: "adminMedia"` + base64 `content`）上传，返回 `{ ..., reused: false }` 的标准 MCP `tools/call` 封套。
- 新增 `backend/cmd/docfabric/asset_upload.go`（并在 `main.go` 注册子命令路由）：
  - 实现通用单文件命令 `docfabric asset upload <file-path> --project <projectId> [--name <name>] [--alt <text>] [--folder <folderId>] [--idempotency-key <key>] [--json]`，与 `upload_local_asset` 共用本地读盘、`.avif` 转码、查重与 REST 上传核心函数；支持退出码 `0..5` 与 `--json` 输出；Token 绝不回显。
- 测试：`backend/cmd/docfabric/*_test.go`（覆盖注入条件、`read_only` 隐藏、SHA-256 查重复用、`.avif` 转码成功与无转换器报错、>1 MiB 且 <=8 MiB 上传、`8 MiB` 超限拒收、`stdout` NDJSON 纯净及 CLI 退出码）。
- 关键复用锚点：`backend/cmd/docfabric/mcp_bridge.go`、`backend/cmd/docfabric/main.go`、`backend/cmd/docfabric/config.go`、`backend/cmd/docfabric/http.go`、`backend/cmd/docfabric/output.go`、`backend/cmd/docfabric/mcp_bridge_test.go`。

## 3. 非目标与边界

- 不实现任何绑定 `/Users/xiaogang/github/MDE` 或特定本地目录结构的扫描/批量猜书命令；
- 不新增任何 `backend/go.mod` 依赖（保持纯 Go 标准库 + `CGO_ENABLED=0` 构建通过）；
- 不将 `docfabric mcp` 拆分为独立 `docfabric-mcp` 二进制；
- 不修改 Core 服务端代码、`api/openapi.yaml` 或数据库迁移；
- 不 push、不合并 `main`；Go 工具链前置 `PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH" GOTOOLCHAIN=local`。

## 4. 下一会话启动提示词（可直接复制）

```text
请严格遵守 AGENTS.md 与 docs/README.md 的分层阅读协议，读取 docs/issues/registry.json、docs/issues/phase-3/P3-T073.md、docs/issues/handoffs/P3-T073-next-session.md、docs/design/mcp-authoring-and-assets-spec.md §4 与 docs/adr/ADR-072-mcp-authoring-and-asset-ingestion.md §D5~D6。

执行 P3-T073：保持 backend/go.mod 零新增依赖与纯标准库 CGO_ENABLED=0 单静态二进制约束，在 backend/cmd/docfabric/mcp_bridge.go 扩展 --api-base-url、管理侧读写会话条件注入 upload_local_asset（read_only 与 /_mcp 严禁注入）与本地拦截执行（常规文件校验、.avif 自动探测 sips/avifdec/magick/ffmpeg 转码 PNG、8 MiB 校验、经上游 list_assets SHA-256 查重与 Core REST 上传），并新增 backend/cmd/docfabric/asset_upload.go（docfabric asset upload 子命令）及完备单测。验证 go test -v ./cmd/docfabric/...、CGO_ENABLED=0 go build ./cmd/docfabric 与 pnpm lint 全部通过后，更新 P3-T073 Execution Record、evidence/P3-T073.md、registry.json 与 P3-T074 交接提示词，仅在 codex/mcp-authoring-and-assets 本地提交；不要 push 或合并 main。前置 PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH" GOTOOLCHAIN=local。
```

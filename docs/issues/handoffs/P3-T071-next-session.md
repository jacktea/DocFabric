# Next Session Handoff — `P3-T071`（`transfer/markdown` 解析增强）

- 交接生成时间：2026-12-12
- 当前分支：`codex/mcp-authoring-and-assets`（从 `codex/v1.1-batch-d@d65362b1` 切出，仅本地，未 push）
- 当前进度：`P3-E15` 已完成立项冻结（`P3-T070` Done / `self_review_passed`）；`P3-T071` 为 **`Ready`**

## 1. 当前进度摘要

- 已冻结 [ADR-072](../../adr/ADR-072-mcp-authoring-and-asset-ingestion.md)、[功能规格](../../design/mcp-authoring-and-assets-spec.md) 与 [实施计划](../../plans/mcp-authoring-and-assets-plan.md)。
- OpenAPI 维持 `0.98.0`（290 操作），数据库迁移维持 `0001`～`0005`（146 表）；尚未修改任何 Go 产品代码、CLI 或测试代码。

## 2. 本任务目标与关键锚点

- 修改 `backend/internal/transfer/markdown/parse.go`：
  1. 块级 `handleHTMLBlock` 与行内 `*ast.RawHTML`：白名单识别仅包含 `<img ...>`（及可选 `<br>`/`<br/>` 与空白）的片段，安全提取 `src` 与 `alt` 并转入 `handleImage`；丢弃 `width`/`height`/`style`/`class`/`on*` 等属性，不误报 `html_stripped`；非白名单 HTML 与 `javascript:`/`data:` 协议继续按既有规则剥离并告警；
  2. `handleImage(dest, alt)`：识别 `docfabric://asset/{assetId}`（校验 `{assetId}` 规范）记录为可解析引用（避免直接退化为 `"image unavailable"`），同时对非 URL 本地相对路径兼容 `url.PathUnescape` 解码与带空格文件名（如 `./imgs/hero (1).png`）。
- 补充 `backend/internal/transfer/markdown/parse_test.go`（或新增测试文件）单元测试：覆盖上述全部正负向用例及既有 ZIP 导入回归。
- 相关代码锚点：
  - `backend/internal/transfer/markdown/parse.go`（`handleHTMLBlock`、`*ast.RawHTML`、`handleImage`、`collectFlowPieces`）
  - `backend/internal/core/transfer_assets.go`（`ReplaceImportImagePlaceholders`）
  - 规格参考：[mcp-authoring-and-assets-spec.md](../../design/mcp-authoring-and-assets-spec.md) §3

## 3. 非目标与边界

- 不修改 `backend/internal/core/mcp_admin.go`（归 `P3-T072`）或 `backend/cmd/docfabric/`（归 `P3-T073`）；
- 不放开任意 HTML 进入 KDoc；
- 不修改 OpenAPI、数据库迁移、前端或 `site-renderer`；不 push、不合并 `main`。
- Go 工具链前置：`PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH" GOTOOLCHAIN=local`。

## 4. 下一会话启动提示词（可直接复制）

```text
请严格遵守 AGENTS.md 与 docs/README.md 的分层阅读协议，读取 docs/issues/registry.json、docs/issues/phase-3/P3-T071.md、docs/issues/handoffs/P3-T071-next-session.md、docs/design/mcp-authoring-and-assets-spec.md §3 与 docs/adr/ADR-072-mcp-authoring-and-asset-ingestion.md §D4。

执行 P3-T071：在 backend/internal/transfer/markdown/parse.go 实现块级/行内 <img src/alt> 安全白名单提取（不误发 html_stripped，继续拦截危险 HTML/协议）、docfabric://asset/{assetId} 引用识别以及空格/URL 编码路径兼容，并补齐 Go 单元测试。验证通过后更新 P3-T071 Execution Record、evidence/P3-T071.md、registry.json 与 P3-T072 交接提示词，仅在 codex/mcp-authoring-and-assets 本地提交；不要 push 或合并 main。前置 PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH" GOTOOLCHAIN=local。
```

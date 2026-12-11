# Next Session Handoff — `P3-T060`（`docfabric mcp` HTTP→stdio 桥接）

- 交接生成时间：2026-12-11
- 当前分支：`codex/v1.1-batch-c`（本地，未 push）
- 批次状态：`P3-T056`～`P3-T059` Done / `self_review_passed`；`P3-T060` Ready

## 1. 当前进度摘要

- CLI 已具备 `api push`、`doc sync`、`site build`；`backend/cmd/docfabric` 仅标准库，单测全绿。
- `mcp` 仍为 `stubs.go` 占位；本任务替换为 NDJSON stdio ↔ 远端 Streamable HTTP 桥接。

## 2. 本任务目标与关键锚点

- 新建 `backend/cmd/docfabric/mcp_bridge.go`（替换 `stubs.go` 中 `runMCP`）：
  - `docfabric mcp --endpoint <url> [--header 'Name: Value']... [--timeout]`；
  - stdin 逐行 JSON-RPC；stdout 仅输出响应；通知（无 `id`）远端 `202/204` 时零输出；
  - POST `Content-Type: application/json`、`Accept: application/json, text/event-stream`、Bearer（有 Token 时）；
  - 解析 `application/json` 与 `text/event-stream`；回传 `Mcp-Session-Id`；
  - HTTP 非 2xx → JSON-RPC `-32000`（含 `data.status`），无 `id` 时仅 stderr；
  - 单行上限 16 MiB；EOF 退出 `0`；不自动重试。
- 端点：管理侧 `/mcp/v1`（Bearer-only）与读者侧 `/{mountPrefix}/_mcp`（公开/受限）。
- 规格：[cli-and-ci-spec.md](../../design/cli-and-ci-spec.md) §6；ADR-070 §D6；ADR-069 §D3。

## 3. 非目标与约束

- 不实现 MCP 工具/握手/缓存；不读取 Cookie；不签发 Token。
- 不新增 Go 依赖；不修改双端 MCP 服务端。
- 不 push、不合并 `origin/main`；Go 工具链前置同前。

## 4. 下一会话启动提示词（可直接复制）

```text
请严格遵守 AGENTS.md 与 docs/README.md 的分层阅读协议，读取 docs/issues/registry.json、docs/issues/phase-3/P3-T060.md、docs/issues/handoffs/P3-T060-next-session.md、docs/design/cli-and-ci-spec.md §6 与 docs/adr/ADR-070-go-cli-and-ci-integration.md §D6。

执行 P3-T060：在 backend/cmd/docfabric 实现 docfabric mcp（NDJSON stdio ↔ 远端 Streamable HTTP 透明桥接；JSON/SSE；通知零输出；Mcp-Session-Id 回传；HTTP 错误映射 -32000），替换 stubs.go 中 runMCP。完成后运行 gofmt/go vet/go test/go build，编写证据与 P3-T061 交接，更新 registry/phase README 并仅在 codex/v1.1-batch-c 本地提交；不要 push、不要合并 main。前置 PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH" GOTOOLCHAIN=local。
```

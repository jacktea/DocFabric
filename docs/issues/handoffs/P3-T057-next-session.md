# Next Session Handoff — `P3-T057`（CLI 基座、配置鉴权、错误模型与 `api push`）

- 交接生成时间：2026-12-11
- 当前分支：`codex/v1.1-batch-c`（本地，未 push）
- 当前基线：`3f720cd0`（`P3-T056` 立项文档提交）
- 批次状态：`P3-E13` 已立项；`P3-T056` Done / `self_review_passed`；`P3-T057` Ready

## 1. 当前进度摘要

- `main` 已快进合并批次 B（`P3-E12`，`97b22198`），批次 C 从 `main` 切出 `codex/v1.1-batch-c`。
- `P3-T056` 已冻结 [ADR-070](../../adr/ADR-070-go-cli-and-ci-integration.md)、[CLI/CI Spec](../../design/cli-and-ci-spec.md)、[实施计划](../../plans/cli-and-ci-plan.md)，并登记 `P3-E13` + `P3-T056`～`P3-T062`。
- 未写任何 CLI 代码；`backend/go.mod` 与 OpenAPI/迁移/Core 均未修改。

## 2. 本任务目标与关键锚点

- 新建 `backend/cmd/docfabric` 包，仅标准库：
  - flag/子命令解析（`api push`、`version`、`help`；预留后续子命令）；
  - 配置加载（`--config` / `DOCFABRIC_CONFIG` / 默认 XDG 路径；未知字段拒绝）；
  - Token（`--token-file` 优先，其次 `DOCFABRIC_TOKEN`；不落日志）；
  - Base URL 归一化（`https://host` → `/api/v1`；已含 `/api/v1` 原样）；
  - HTTP 客户端（`User-Agent`、`Accept`、`Authorization`、超时、problem+json、退出码 `0..6`）；
  - `--json` 输出；
  - `api push`：`--file`、`--project`、`--api-definition`/`--slug`、`--name`、`--create`、`--preflight-only`、`--idempotency-key`。
- 契约入口（`api/openapi.yaml` 0.97.0）：
  - `GET/POST /projects/{projectId}/api-definitions`
  - `POST /api-definitions/{apiDefinitionId}/revisions/preflight`
  - `POST /api-definitions/{apiDefinitionId}/revisions`
- 规格：[cli-and-ci-spec.md](../../design/cli-and-ci-spec.md) §1～§3；ADR §D1～D3。

## 3. 非目标与约束

- 不实现 `doc sync` / `site build` / `mcp`（后续任务）。
- 不新增 Go 依赖；不修改 OpenAPI/迁移/Core/apps/packages。
- 不批准、激活、发布、删除；不 push、不合并 `origin/main`。
- Go 工具链前置：`PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH" GOTOOLCHAIN=local`。

## 4. 下一会话启动提示词（可直接复制）

```text
请严格遵守 AGENTS.md 与 docs/README.md 的分层阅读协议，读取 docs/issues/registry.json、docs/issues/phase-3/P3-T057.md、docs/issues/handoffs/P3-T057-next-session.md、docs/design/cli-and-ci-spec.md §1～§3 与 docs/adr/ADR-070-go-cli-and-ci-integration.md §D1～D3。

执行 P3-T057：在 backend/cmd/docfabric 建立仅标准库的 CLI 基座（配置、Token、Base URL、problem+json、退出码、--json）并实现 api push（身份解析/可选创建、preflight、revision import、幂等键）。完成后运行 gofmt/go vet/go test/go build，编写证据与 P3-T058 交接，更新 registry/phase README 并仅在 codex/v1.1-batch-c 本地提交；不要 push、不要合并 main。前置 PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH" GOTOOLCHAIN=local。
```

# Next Session Handoff — `P3-T061`（GitHub Actions 与 Gitea CI/CD 集成模板）

- 交接生成时间：2026-12-11
- 当前分支：`codex/v1.1-batch-c`（本地，未 push）
- 批次状态：`P3-T056`～`P3-T060` Done / `self_review_passed`；`P3-T061` Ready

## 1. 当前进度摘要

- CLI 四个命令已完成：`api push`、`doc sync`、`site build`、`mcp`；仅标准库，`go test ./cmd/docfabric/...` 全绿。
- 尚未提供 CI 模板与使用文档。

## 2. 本任务目标与关键锚点

- `.github/workflows/cli-ci.yml`：Go 1.25.5；`gofmt`、`go vet ./cmd/docfabric/...`、`go test ./cmd/docfabric/...`、`go build`。
- `.github/workflows/docfabric-publish.yml`：`workflow_dispatch`；输入 `operation`（api-push/doc-sync/site-build）与对应路径/ID；Secrets `DOCFABRIC_BASE_URL`、`DOCFABRIC_TOKEN`；从源码构建 CLI 后执行。
- `.gitea/workflows/cli-ci.yml` 与 `.gitea/workflows/docfabric-publish.yml`：同等能力，使用 Gitea 上下文/Secrets。
- `docs/development/cli-and-ci.md`：安装/构建、配置、命令示例、GitHub/Gitea Secrets、MCP `mcpServers` 配置。
- 规格：[cli-and-ci-spec.md](../../design/cli-and-ci-spec.md) §7；ADR-070 §D7。

## 3. 非目标与约束

- 不发布预编译二进制/镜像；不引入 Git/PR 领域概念；不包含批准/激活/回滚/删除/权限步骤。
- 不修改 CLI 语义；不新增依赖。
- 不 push、不合并 `origin/main`；Go 工具链前置同前。

## 4. 下一会话启动提示词（可直接复制）

```text
请严格遵守 AGENTS.md 与 docs/README.md 的分层阅读协议，读取 docs/issues/registry.json、docs/issues/phase-3/P3-T061.md、docs/issues/handoffs/P3-T061-next-session.md、docs/design/cli-and-ci-spec.md §7 与 docs/adr/ADR-070-go-cli-and-ci-integration.md §D7。

执行 P3-T061：新增 GitHub Actions 与 Gitea 的 CLI CI + 手动发布 workflow，以及 docs/development/cli-and-ci.md；Token 仅经 Secrets/env 注入，模板不含批准/激活/回滚/删除步骤。完成 YAML 解析与本地等价命令验证，编写证据与 P3-T062 交接，更新 registry/phase README 并仅在 codex/v1.1-batch-c 本地提交；不要 push、不要合并 main。前置 PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH" GOTOOLCHAIN=local。
```

# Next Session Handoff — `P3-T059`（`site build`：候选构建触发与轮询）

- 交接生成时间：2026-12-11
- 当前分支：`codex/v1.1-batch-c`（本地，未 push）
- 批次状态：`P3-T056`～`P3-T058` Done / `self_review_passed`；`P3-T059` Ready

## 1. 当前进度摘要

- CLI 基座、`api push`、`doc sync` 已完成；`backend/cmd/docfabric` 仅标准库，`go test ./cmd/docfabric/...` 全绿。
- `site build` / `mcp` 仍为 `stubs.go` 占位；本任务替换 `site build`。

## 2. 本任务目标与关键锚点

- 新建 `backend/cmd/docfabric/site_build.go`（替换 `stubs.go` 中 `runSite`）：
  - `site build --site <id> [--publication <id|latest>] [--retry-of <buildId>] [--no-wait] [--timeout] [--interval] [--idempotency-key]`；
  - Publication 解析：显式 ID / 配置 `publicationId` / `latest` 按 `snapshotNo` 最大值；
  - `POST /sites/{siteId}/publications/{publicationId}/builds`（body `{"retryOf": null}`）；
  - `GET /sites/{siteId}/builds/{buildId}` 轮询 `queued/resolving/validating/building → succeeded/failed`；
  - 永不调用 `activateSitePublication` / `createSiteActivationBuild` / `rollbackSitePublication`。
- 契约：`api/openapi.yaml` `/sites/{siteId}/publications`、`/sites/{siteId}/publications/{publicationId}/builds`、`/sites/{siteId}/builds/{buildId}`（`PublicationBuild.state` 枚举）。
- 规格：[cli-and-ci-spec.md](../../design/cli-and-ci-spec.md) §5；ADR-070 §D5。

## 3. 非目标与约束

- 不创建 Publication；不批准/激活/回滚/停用/删除。
- 不新增 Go 依赖；不修改服务端契约。
- 不 push、不合并 `origin/main`；Go 工具链前置同前。

## 4. 下一会话启动提示词（可直接复制）

```text
请严格遵守 AGENTS.md 与 docs/README.md 的分层阅读协议，读取 docs/issues/registry.json、docs/issues/phase-3/P3-T059.md、docs/issues/handoffs/P3-T059-next-session.md、docs/design/cli-and-ci-spec.md §5 与 docs/adr/ADR-070-go-cli-and-ci-integration.md §D5。

执行 P3-T059：在 backend/cmd/docfabric 实现 site build（Publication 显式/latest 解析、createPublicationBuild、getPublicationBuild 轮询、--no-wait/--json/超时/退出码），替换 stubs.go 中 runSite；断言零激活调用。完成后运行 gofmt/go vet/go test/go build，编写证据与 P3-T060 交接，更新 registry/phase README 并仅在 codex/v1.1-batch-c 本地提交；不要 push、不要合并 main。前置 PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH" GOTOOLCHAIN=local。
```

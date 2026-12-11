# Next Session Handoff — `P3-T058`（`doc sync`：Markdown / ZIP → Space 草稿）

- 交接生成时间：2026-12-11
- 当前分支：`codex/v1.1-batch-c`（本地，未 push）
- 当前基线：`P3-T057` 代码提交（`/tmp/docfabric` 可构建）
- 批次状态：`P3-T056`、`P3-T057` Done / `self_review_passed`；`P3-T058` Ready

## 1. 当前进度摘要

- CLI 基座已完成：`backend/cmd/docfabric` 下 `main.go`、`config.go`、`http.go`、`output.go`、`api_push.go`，仅标准库。
- `api push` 已支持身份解析/可选创建、preflight、revision import、幂等键、`--json` 与稳定退出码。
- `doc sync` / `site build` / `mcp` 仍为 `stubs.go` 占位；本任务替换 `doc sync`。
- 单测全绿：`go test ./cmd/docfabric/...`。

## 2. 本任务目标与关键锚点

- 新建 `backend/cmd/docfabric/doc_sync.go`（替换 `stubs.go` 中 `runDoc`）：
  - `doc sync <path>`：`.md` 单文件、`.zip`、目录（确定性打包 ZIP）；
  - `previewSpaceImport` → `commitSpaceImport`；
  - 单文件 `source=single_file`；归档 `source=archive_preview` + `TransferJob` 轮询；
  - `--dry-run`、`--space`、`--locale`、`--audience`（默认 `Internal`）、`--parent-node`、`--position`、`--title`、`--slug`、`--import-external-images`、`--timeout`、`--interval`、`--idempotency-key`。
- 关键契约（`api/openapi.yaml` 0.97.0）：
  - `POST /spaces/{spaceId}/import/preview`（multipart：`file`、`fileName`、可选 `contentSha256`）；
  - `POST /spaces/{spaceId}/import/commit`（multipart；`parentNodeId` 根为空字符串）；
  - `GET /transfer-jobs/{jobId}`（`pending_confirm`/`queued`/`running`/`succeeded`/`failed`/`cancelled`/`expired`）。
- 规格：[cli-and-ci-spec.md](../../design/cli-and-ci-spec.md) §4；ADR-070 §D4。

## 3. 非目标与约束

- 不覆盖/删除/重命名/镜像；不实现 `.docx`；不调用 Revision/提审/批准/发布/回收站。
- 不新增 Go 依赖；不修改服务端契约。
- 不 push、不合并 `origin/main`；Go 工具链前置同前。

## 4. 下一会话启动提示词（可直接复制）

```text
请严格遵守 AGENTS.md 与 docs/README.md 的分层阅读协议，读取 docs/issues/registry.json、docs/issues/phase-3/P3-T058.md、docs/issues/handoffs/P3-T058-next-session.md、docs/design/cli-and-ci-spec.md §4 与 docs/adr/ADR-070-go-cli-and-ci-integration.md §D4。

执行 P3-T058：在 backend/cmd/docfabric 实现 doc sync（单 Markdown、ZIP、目录确定性打包；preview/commit 两阶段；归档 TransferJob 轮询；--dry-run/--json/超时/退出码），替换 stubs.go 中 runDoc。完成后运行 gofmt/go vet/go test/go build，编写证据与 P3-T059 交接，更新 registry/phase README 并仅在 codex/v1.1-batch-c 本地提交；不要 push、不要合并 main。前置 PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH" GOTOOLCHAIN=local。
```

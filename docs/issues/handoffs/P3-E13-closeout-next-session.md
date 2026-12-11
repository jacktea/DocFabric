# Next Session Handoff — `P3-E13` 收口（下一候选：`v1.1` 批次 D）

- 交接生成时间：2026-12-11
- 当前分支：`codex/v1.1-batch-c`（本地提交，**未 push、未合并 `main`**）
- 批次状态：`P3-E13` 七项（`P3-T056`～`P3-T062`）全部 `Done` / `self_review_passed`（自审）
- 两轮真实隔离全栈验收：每轮 `30` checks、`0` fail，报告 `passed=true`（`runs=2`，共 `60` checks）
- 根级门禁：`toolchain:check`、`validate-contracts`、`codegen:check`、`db:smoke`、`db:constraints`、`core:integration`、`worker:smoke`、`lint`、`test`、`build` 全部退出码 `0`（详见 [P3-T062 证据](../evidence/P3-T062.md)）
- 当前候选：**`v1.1` 批次 D（Outbound Webhooks 与外部通知闭环）**，尚未拆解登记为 Issue，等待用户明确调度；不得自动开工

## 1. 当前进度摘要

- `main` 已在本地快进包含批次 A（`P3-E11`）与批次 B（`P3-E12`），HEAD `97b22198`；批次 C 从 `main` 切出 `codex/v1.1-batch-c`，全部提交仅本地留存。
- 交付单静态二进制 `docfabric`（仅 Go 标准库）：
  - `api push`：API 定义身份解析/可选创建、preflight、不可变 DefinitionRevision 导入、幂等键；
  - `doc sync`：单 Markdown / ZIP / 目录确定性打包，preview→commit，默认仅 Space 草稿，零 Revision/提审/批准/发布；
  - `site build`：Publication 显式/`latest` 解析，候选构建触发与轮询，永不激活；
  - `mcp --endpoint`：NDJSON stdio ↔ 远端 Streamable HTTP 透明桥接，JSON/SSE、通知零输出、`Mcp-Session-Id` 回传、HTTP 错误 `-32000`。
- GitHub Actions 与 Gitea 模板 + [使用文档](../../development/cli-and-ci.md)；Token 仅 Secrets/env 注入。
- 真实两轮验收覆盖 `api push`、`doc sync` 单文件/归档、`site build`、管理侧 `read_only` MCP、公开/受限读者侧 MCP、CI 模板；发现并修复 `ImportedDocument.workingCopyVersion` 字符串令牌解码缺陷（归属 `P3-T058`）。

## 2. 关键代码与契约锚点

- **CLI**：[`backend/cmd/docfabric/`](../../../backend/cmd/docfabric/)
  - `main.go` / `config.go` / `http.go` / `output.go` / `flags.go`
  - `api_push.go` / `doc_sync.go` / `site_build.go` / `mcp_bridge.go`
- **文档**：[ADR-070](../../adr/ADR-070-go-cli-and-ci-integration.md) · [CLI/CI Spec](../../design/cli-and-ci-spec.md) · [实施计划](../../plans/cli-and-ci-plan.md) · [使用指南](../../development/cli-and-ci.md)
- **CI**：`.github/workflows/{cli-ci,docfabric-publish}.yml` · `.gitea/workflows/{cli-ci,docfabric-publish}.yml`
- **验收**：[`P3-T062-acceptance.mjs`](../evidence/P3-T062-acceptance.mjs) · [`P3-T062-report.json`](../evidence/P3-T062-report.json) · [证据](../evidence/P3-T062.md)
- **契约基线**：OpenAPI `0.97.0` / 272 操作；双端 MCP `/mcp/v1`、`/{mountPrefix}/_mcp`；未修改 OpenAPI、迁移、Core、`apps/*`、`packages/*`。

## 3. 非目标与重要约束

- **不得自动开始批次 D**：批次 D 尚未完成范围拍板、ADR/Spec/Plan 冻结与 Issue 拆解登记；必须先由用户明确调度。
- **不得 push / 合并 `main`**：`codex/v1.1-batch-c` 的全部提交仅本地留存，等待用户明确授权。
- **不引入 Git/PR 领域概念**：CLI 只做显式 HTTP 上传与候选构建；不得添加批准/激活/回滚/删除/权限/令牌管理命令。
- **Token 安全**：仅 `DOCFABRIC_TOKEN` / `--token-file`；不得回显或写入 argv；`read_only` 令牌由服务端全局守卫。
- **Go 工具链前置**：`PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH" GOTOOLCHAIN=local`。

## 4. 下一会话启动提示词（可直接复制）

```text
请严格遵守 AGENTS.md 与 docs/README.md 的分层阅读协议，先行读取：
1. docs/issues/registry.json（确认 P3-E13 的 P3-T056～P3-T062 均为 Done）
2. docs/issues/handoffs/P3-E13-closeout-next-session.md 与 docs/issues/evidence/P3-T062.md
3. docs/plans/ROADMAP.md（v1.1 批次 D：Outbound Webhooks 与外部通知闭环）

目标：在用户明确调度之前不要开工。若用户授权启动 v1.1 批次 D，则先完成范围拍板、冻结 ADR/Spec/Plan、拆解并登记 registry.json 与 phase README，再逐项实现与验收；完成后运行全仓根级门禁，并仅在当前分支本地提交（不要 push 或自动合并 main）。
```

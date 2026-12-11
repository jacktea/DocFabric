# Next Session Handoff — `P3-T062`（`P3-E13` 两轮真实隔离全栈验收与批次收口）

- 交接生成时间：2026-12-11
- 当前分支：`codex/v1.1-batch-c`（本地，未 push）
- 批次状态：`P3-T056`～`P3-T061` Done / `self_review_passed`；`P3-T062` Ready

## 1. 当前进度摘要

- CLI 四命令已完成并通过单测：`api push`、`doc sync`、`site build`、`mcp`；
- GitHub Actions / Gitea 模板与 `docs/development/cli-and-ci.md` 已交付并通过 YAML/shell 语法与本地等价命令验证；
- 尚未运行两轮真实隔离全栈验收，尚未执行全仓根级门禁。

## 2. 本任务目标与关键锚点

- 新建 `docs/issues/evidence/P3-T062-acceptance.mjs`：
  - 复用 [`scripts/acceptance-harness.mjs`](../../../scripts/acceptance-harness.mjs) 的 `startPostgres` / `startRustfsWithBucket` / `startMeilisearch` / `createResourceTracker`；
  - 每轮独立端口/容器/临时目录/数据库，`finally` 清理；`P3T062_KEEP_STACK=1` 仅诊断；
  - 构建真实 Go `server` / `worker` / `identity-bootstrap`、`site-renderer` multi-site、`docfabric` CLI；
  - 覆盖 Spec §8 S1～S9（CLI 构建、api push、doc sync 单文件/归档、site build、管理侧 mcp、读者侧 mcp、CI 模板）；
  - 写入 `docs/issues/evidence/P3-T062-report.json`，两轮 `passed=true`。
- 运行根级 10 条门禁（见 `docs/plans/cli-and-ci-plan.md` §4），全部退出码 `0`；
- 编写 `docs/issues/evidence/P3-T062.md`、批次交接 `P3-E13-closeout-next-session.md`，同步 registry / Phase README / PLAN / ROADMAP / STATUS。
- 验收矩阵：[cli-and-ci-spec.md](../../design/cli-and-ci-spec.md) §8。
- 参考：[P3-T055-acceptance.mjs](../evidence/P3-T055-acceptance.mjs)（隔离、启动、清理与报告惯例）。

## 3. 非目标与约束

- 不修改产品代码/契约来“让验收通过”；发现缺陷先记录并修复在所属任务/本任务。
- 不 push、不合并 `origin/main`；仅 `codex/v1.1-batch-c` 本地提交。
- Go 工具链前置：`PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH" GOTOOLCHAIN=local`。

## 4. 下一会话启动提示词（可直接复制）

```text
请严格遵守 AGENTS.md 与 docs/README.md 的分层阅读协议，读取 docs/issues/registry.json、docs/issues/phase-3/P3-T062.md、docs/issues/handoffs/P3-T062-next-session.md、docs/design/cli-and-ci-spec.md §8、docs/plans/cli-and-ci-plan.md §4。

执行 P3-T062：编写两轮真实隔离全栈验收脚本（真实 PostgreSQL/RustFS/Meilisearch + Core/Worker/site-renderer + 构建后的 docfabric CLI），覆盖 api push、doc sync 单文件/归档、site build、管理侧与读者侧 mcp 桥接、CI 模板；运行全部根级门禁；编写证据、P3-T062-report.json 与 P3-E13 收口交接，更新 registry/Phase README/PLAN/ROADMAP/STATUS，并仅在 codex/v1.1-batch-c 本地提交；不要 push、不要合并 main。前置 PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH" GOTOOLCHAIN=local。
```

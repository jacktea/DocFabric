# 交接 — Wave 0～5 与评审遗留全部收口（P8-T028 Done，待授权关闭 P8-EXIT r2 残余或合并/发布）

- 交接生成时间：2026-12-13
- 交接来源：[P8-T028](../phase-8/P8-T028.md)（`Done` / `self_review_passed`（自审），证据 [P8-T028.md](../evidence/P8-T028.md)）
- 下一动作：**用户明确授权后的 `P8-EXIT` r2 两项 V1 发布就绪残余关闭与复判，及随后对 `codex/perf-bugfix` 的合并/发布决策**（在用户明确授权前不自动开始）
- 当前工作树：`/Users/xiaogang/github/jacktea/DocFabric`，分支 `codex/perf-bugfix`；本地提交，未 push、未合并 `main`；7 个遗留 worktree（`t017`/`t018`/`t021`/`t024a`/`t024b`/`t025`/`t026`）与临时 `codex/p8-*` 分支均已清理

## 1. 当前进度摘要

- Wave 0～5（`P8-T009`～`P8-T026`）及两轮独立评审遗留处置（[P8-T027](../phase-8/P8-T027.md)、[P8-T028](../phase-8/P8-T028.md)）共 **20 项全部 Done / `self_review_passed`**，并在 `codex/perf-bugfix` 本地提交。
- `P8-T028` 实测补齐并全数通过原 `P8-T026` 降级声明与 `P8-T023` 遗留指标（[scripts/p8-t028-acceptance.mjs](../../../scripts/p8-t028-acceptance.mjs)）：
  - **50MB+ 构建与 S3 503 退避**：`56.01 MiB` ZIP 制品，Worker RSS `98.17 MB → 161.41 MB`（`+63.24 MB`），注入 2 次 S3 503 经客户端与 Outbox（`attempts=1`）退避重试成功；据此已勾选 [P8-T023](../phase-8/P8-T023.md) 对应验收项。
  - **Analytics 线性度与历史表上限**：`d5=12ms` / `d20=184ms` / `d60=152ms`（`maxTx<=141ms`），多波清理稳态保留 `10` 条活跃行；迁移已前向演进至 `0001`～`0010`（148 表、`object_cleanup_tombstones` 与历史清理索引）。
  - **RAG 真实网关防绕过**：IPv4 伪造 XFF/sessionId 第 6 次返回 `429`，IPv6 `/64` 同网段轮转第 6 次返回 `429`，9,000 IP 跨站洪泛后 Victim 桶仍为 `429`。
  - **`DataTable` render counter 与 `?demo=fixture`**：运行期行重渲染计数器为 0；25 条 `?demo=fixture` 路由 0 pageerror / 0 console.error。
- **全仓 10/10 根门禁退出码 `0`**（见 [P8-T028-gates.json](../evidence/P8-T028-gates.json)）；内嵌控制台已完成 `pnpm console:embed` 刷新并写入 [deploy/README.md](../../../deploy/README.md) 发布前检查单。
- **V1 发布就绪复判仍为 `not_ready`**：本轮未修改产品语义，也未处理 `P8-EXIT` r2 的两项残余（见 §3）。

## 2. 代码、契约与证据锚点

- 认证域与项目并发锁序不变量：`backend/internal/core/{projects,auth_identity,org_members,accounts,api_tokens,identity}.go`（统一「组织 → 主体/成员 → 凭证」顺序；ACL 写须调用 `markAclMutation`；测试 `lock_order_integration_test.go` & `acl_mutations_integration_test.go`）。
- 清理墓碑、Fencing 与 RAG 限流：`backend/migrations/0010_cleanup_tombstones_and_indexes.sql`、`backend/internal/worker/{object_tombstones,history_cleanup,drawing_cleanup,transfer_cleanup,asset_cleanup,chunk_projection,ai_jobs}.go`、`backend/internal/ai/ratelimit.go`、`backend/internal/core/{search,reader_search,mcp_admin,ai_rag}.go`。
- `P8-T028` 实测脚本与证据：[scripts/p8-t028-acceptance.mjs](../../../scripts/p8-t028-acceptance.mjs)、[P8-T028.md](../evidence/P8-T028.md)、[P8-T028-gates.json](../evidence/P8-T028-gates.json)。
- 大规模两轮验收基准与 V1 旧残余：[P8-T026.md](../evidence/P8-T026.md)、[P8-EXIT-release-readiness-r2.md](../evidence/P8-EXIT-release-readiness-r2.md)。
- 状态快照与登记：[STATUS.md](../../../STATUS.md)、[registry.json](../registry.json)。

## 3. 未关闭的 V1 发布残余（not_ready 依据）

以下两项来自 [P8-EXIT r2](../evidence/P8-EXIT-release-readiness-r2.md)，仍待用户明确授权后单独开启收口任务处理：

1. **Portal 公开制品内部标识**：公开页 `data-reader-analytics-config` 仍写入真实 `siteId`；需先对齐 `P6-T006`「制品无内部标识」验收与 `ADR-047` `/public/sites/{siteId}/analytics` 寻址口径，再重跑原版 Portal 导出与同源/跨域访问/反馈验收。
2. **素材目录窗口原件请求**：r2 曾计到切换窗口中的 `/versions/1/content` 请求；需确认网格与目录切换期间仅走预览或显式下载且零原件请求，再重跑原版 Chromium 脚本。

另：无独立第二审查；生产 TLS/反向代理/CDN、目标企业 IdP、非 Chromium、真实屏幕阅读器与触屏仍待目标环境验收；修改前端代码后发布二进制前记得执行 `pnpm console:embed`。

## 4. 非目标与边界

- 不自动 push、合并 `main`、打 tag、发布镜像或部署；等待用户明确授权。
- 不修改冻结产品语义；不改动已应用迁移 `0001`～`0010` 校验和。
- 不自动开始 `P9-E01`（Yjs 实时协同，保持 `Deferred`）。
- 若开新任务清理残余或合并发布，必须在一次性隔离环境验证，严禁触碰 `docfabric-dev-*` 容器与 `:5173` / `:8080` 进程。

## 5. 可直接复制的下一会话启动提示词

```text
在 DocFabric 的 codex/perf-bugfix 分支完成 P8-T028 收口后，基于用户明确授权继续 V1 发布就绪残余关闭与合入前核查（不要自动 push / 合并 main / 打 tag / 部署，也不要自动开始 P9-E01）。

先读：AGENTS.md → STATUS.md → docs/issues/registry.json 中 P8-EXIT.release_readiness 与 P8-T028 条目 → docs/issues/evidence/P8-T028.md → docs/issues/evidence/P8-EXIT-release-readiness-r2.md → docs/issues/handoffs/P8-E04-E09-closeout-next-session.md（本文件）。

当前事实：
- P8-E04～P8-E09（P8-T009～P8-T028 共 20 项）已全部 Done / self_review_passed 并本地提交于 codex/perf-bugfix；10/10 根门禁 exit 0；50MB+ 构建与 S3 503 退避、Analytics 线性度与历史表上限、RAG 真实网关防绕过、DataTable render counter 与 25 页 ?demo=fixture 均已完成实测；7 个遗留 worktree 已清理；OpenAPI 0.101.0 / 迁移 0001～0010（148 表）。
- P8-EXIT.release_readiness 仍为 not_ready：唯一依据是 P8-EXIT r2 登记的 Portal 公开制品 siteId 断言与素材目录切换窗口原件请求两项残余。

请在用户明确授权下按范围推进：
1) 为上述两项 r2 残余分别登记并执行最小修复/口径对齐：先对齐 P6-T006「制品无内部标识」与 ADR-047 读者 analytics 寻址口径（或记录正式设计例外），再核查并验证素材目录切换窗口零原件请求；不得放宽原断言。
2) 重跑 P8-EXIT r2 原版 Portal、素材目录与干净安装验收，结合 P8-T026 / P8-T028 实测与全仓 10/10 根门禁更新 P8-EXIT.release_readiness（若涉及前端代码，别忘了先跑 pnpm console:embed 刷新内嵌控制台）；按实测如实落 ready 或 not_ready。
3) 硬性要求：任务完成后按本次任务修改范围 git add 并本地提交（严禁使用 git add -A / -u，不 push / 不合并 main），再同步 Execution Record / registry.json / STATUS.md 快照并生成下一份 docs/issues/handoffs/<NEXT-ID>-next-session.md（保留下一候选为 Planned / Ready 待授权，不自动开始）。

验证全程只用一次性隔离环境，绝不触碰 docfabric-dev-* 容器与 :5173 / :8080 进程。
```

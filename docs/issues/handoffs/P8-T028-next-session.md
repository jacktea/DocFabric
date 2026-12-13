# 交接 — P8-T028 治理与验收遗留收口

- 交接生成时间：2026-12-13
- 交接来源：P8-T027 执行中的系统审计与遗留登记（[P8-T027 证据](../evidence/P8-T027.md) §7、§9、§10）
- 下一动作：**待用户明确调度后开工 [P8-T028](../phase-8/P8-T028.md)**（`Planned`）；在此之前不自动开始
- 当前工作树：`/Users/xiaogang/github/jacktea/DocFabric`，分支 `codex/perf-bugfix`，P8-T027 交付提交见 [P8-T027 证据](../evidence/P8-T027.md)；本地提交，未 push、未合并 `main`

## 1. 当前进度摘要

- Wave 0～5（`P8-T009`～`P8-T026`）全部 Done / `self_review_passed`；2026-12-13 独立评审阻断项（1 P0 + 3 P1）与同类 P2 已修复。
- P8-T027 已完成（自审）：迁移 `0007` 升级窗口两档实测并落书面停机窗口；HTTP 路径「组织 → 项目 → 资源」锁序统一（7 处，含评审两处与 4 处同类），确定性交错测试红→绿；T026 锁等待改为持续采样 + 死锁差值 + ACL 混合负载；`includeBody` 默认值入契约（OpenAPI `0.101.0`，文档/FAQ/Snippet 三处）；Fencing 提交路径补 `RowsAffected` 检查并补测；独立复审完成并如实记录新发现。
- 根门禁 `10/10` 退出码 `0`（[P8-T027-gates.json](../evidence/P8-T027-gates.json)）；完整 `core:integration` 4308 响应 / 292/292 操作零豁免。
- V1 发布就绪复判仍为 `not_ready`（仅余 P8-EXIT r2 两项残余，待用户授权处理）。

## 2. 代码、契约与证据锚点

- 锁序不变量与统一模式：`backend/internal/core/projects.go` 的 `lockOrganizationThrough` / `orgLocks` / `markAclMutation`；范例 `authorizeDocumentMutation`（`document_deletion.go`）、`document()`（`documents.go`）、`loadTeam`（`teams.go`）、`authorizeFaqMutation`、`loadFaqCategory`、`authorizeApiDefinitionIncludingTrashed`。
- 确定性交错测试骨架：`backend/internal/server/lock_order_integration_test.go`（闸门锁 + `go test -overlay` 基线对照获得红→绿）。
- 锁可观测性：`backend/internal/server/lock_observability_integration_test.go`。
- Fencing：`backend/internal/worker/transfer_jobs.go` 的 `finishSucceeded`（`attempts` 为 fencing token，`RowsAffected==0 → errTransferFenced`）；测试 `TestTransferJobFencedCommitAfterTakeover`。
- 契约：`api/openapi.yaml` `0.101.0`（三处修订列表 `includeBody: default: true`）；`api/fixtures/mcp-protocol.json`、`apps/site-renderer/src/lib/readerMcp.ts`、`backend/internal/coreapi/contract_version.gen.go` 已同步。
- 迁移与部署：`backend/migrations/README.md` 的 0007 升级窗口段落；`deploy/README.md` 的「升级停机窗口」「renderer 转发 IP 的信任前提」。
- 本轮未修遗留与本任务范围：[P8-T028](../phase-8/P8-T028.md)。

## 3. 已知限制与注意事项

- 认证域首锁（`readRequestPrincipal` 的凭证行 `FOR SHARE`）与组织成员禁用撤销凭证的反向顺序、Worker `importArchive` 的外键 `KEY SHARE` 环，**已复核存在/存疑但未修**——本任务第 1、2 项。
- `DataTable` 只有结构断言，无运行期 render counter；50MB+ 构建与 S3 503 注入未实测；Analytics 历史表增长、RAG 限流绕过压测、demo 全页面未断言——本任务第 3～7 项。
- 迁移 `0007` 仍是单事务，升级需停机窗口（约每 10 万文档 1 分钟）；零停机需新增前向迁移或运行器支持事务外语句，不要改 `0007` 校验和。
- 主工作区 `backend/internal/console/dist`（git 忽略）仍是 2026-12-12 旧构建；发布前须 `pnpm console:embed`。
- 不要在把 `node_modules` 做成符号链接的副本树里执行 `pnpm`（会改写真实依赖目录）。
- 开发栈（`docfabric-dev-*` 容器与 `:5173` / `:8080` 进程）属用户所有；验证一律使用一次性隔离环境。

## 4. 非目标与边界

- 不 push、合并 `main`、打 tag、发布镜像或部署；等待用户明确授权。
- 不重开已 Done Issue 的验收结论；不修改冻结产品语义；已应用迁移的校验和不可改。
- 不自动开始 `P9-E01`（Yjs 实时协同，`Deferred`）；P8-EXIT r2 两项残余需用户授权后沿批次收口交接处理。

## 5. 可直接复制的下一会话启动提示词

```text
在 DocFabric 的 codex/perf-bugfix 分支上执行 P8-T028「治理与验收遗留收口：认证域/Worker 锁序复核、T026 出口指标实测与 50MB 构建」。不要自动 push / 合并 / 打 tag / 部署，也不要自动开始 P9-E01 或 P8-EXIT r2 残余。

先读：AGENTS.md → STATUS.md → docs/issues/registry.json 中 P8-T028 条目 → docs/issues/phase-8/P8-T028.md → docs/issues/evidence/P8-T027.md → docs/issues/handoffs/P8-T028-next-session.md（本文件）。

当前事实：
- P8-T027 已 Done / 自审：HTTP 路径「组织 → 项目 → 资源」锁序统一（7 处），确定性交错测试红→绿；迁移 0007 升级窗口两档实测并落书面停机窗口；includeBody 默认值入契约（OpenAPI 0.101.0）；Fencing 提交补测并修复；根门禁 10/10 exit 0。分支只在本地，未 push。
- 未修遗留：认证域凭证行首锁 × 组织成员禁用撤销的反向顺序、Worker importArchive 的外键 KEY SHARE 环；DataTable 运行期零重渲染无断言；50MB+ 构建与 S3 503 注入未实测；Analytics 历史表增长与 RAG 限流压测、demo 全页面未断言。
- ACL 写入规则：凡写权限派生表或直接 UPDATE organizations 的事务，必须经 projectSession.markAclMutation 从第一把组织行锁起取 FOR UPDATE；新增此类写入时同步补入 TestConcurrentAclMutationsIntegration。

请按 P8-T028 的 Scope 逐项推进：
1) 复核认证域首锁与组织成员禁用的锁序成环；成立则修（凭证锁后移或写路径重试）并补确定性交错测试；
2) 复核 Worker importArchive 的外键锁参与环；修复或记录正式例外与理由；
3) 给 DataTable 补运行期 render counter 断言（覆盖全部调用点或抽样并说明）；
4) 实测 50MB+ 站点构建峰值内存与 S3 503 退避重试；通过后勾选 P8-T023 对应验收项；
5) 实测 Analytics 保留任务线性度与历史表上限、RAG 限流绕过（真实网关路径）；
6) demo=fixture 全页面验收 + 把 pnpm console:embed 写入发布检查单。

硬性要求：任务完成后本地提交本次任务代码与文档（按任务范围 git add，不用 git add -A / -u，不 push），同步 P8-T028 的 Execution Record、registry.json 与 STATUS.md 快照；并生成下一任务的 docs/issues/handoffs/<NEXT-ID>-next-session.md（含可直接复制的启动提示词），该提示词同样必须写入本条「本地提交、不 push、再生成下一份 handoff」的要求。下一任务保持 Planned / Ready，不自动开始。
验证只用一次性隔离环境，不触碰 docfabric-dev-* 容器与 :5173 / :8080 进程。
```

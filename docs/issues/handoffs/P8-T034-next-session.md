# P8-T033 收口交接 — P3：无状态多副本、PgBouncer 事务池化与快慢 Worker 角色隔离（下一优先候选：P8-T034）

Date: 2026-12-18
Branch: `codex/high-concurrency-draft-editing`（已按顺序完成 `P8-T030`、`P8-T031`、`P8-T032`、`P8-T033`；**仅本地提交/工作区，未 push、未合并 `main`**）
Owner / Review: `Antigravity (T3 Code)` · `self_review_passed`（双只读子代理自审，非独立审查）

---

## 1. 进度摘要与收口事实

- **`P8-E10` 全部四项核心工程改造（`P8-T030` P0 ～ `P8-T033` P3）均已在本地分支 `codex/high-concurrency-draft-editing` 收口为 `Done` / `self_review_passed`（自审）**：
  - **`P8-T030`（P0）**：前端停笔防抖（`2.8s`/`20s`）、平滑切页、基线短路与单往返令牌响应头 + Gzip 压缩。
  - **`P8-T031`（P1）**：Worker `FOR UPDATE SKIP LOCKED` 批量认领与 `500ms` 搜索微批合并、事务外 Meilisearch 写入及 `0012_admin_chunk_projection_queue` AI 延迟静默队列。
  - **`P8-T032`（P2）**：[ADR-015](../../adr/ADR-015-working-copy-save.md) §7 修订、`0013_working_copy_digest_and_light_triggers.sql`（定长 `body_sha256` / `O(1)` `has_unapproved_changes` / 增量引用同步触发器 / HOT `fillfactor=75`）及 Core 保存事务外纯 CPU 校验与去双写。
  - **`P8-T033`（P3，本票）**：
    - Core Server 支持 `DOCFABRIC_DB_POOL_MODE=transaction` 与 `DOCFABRIC_DB_QUERY_EXEC_MODE=cache_describe`（自动剥离 PgBouncer 拒收的启动期超时 GUC，fail-fast 拒绝 `cache_statement` / `describe_exec` / `DOCFABRIC_AUTO_MIGRATE=true`）。
    - Worker 新增 `DOCFABRIC_WORKER_ROLES`（`all` / `projection` / `heavy` 及细粒度角色组合）与 `Runtime` 生命周期隔离：`projection` 组可零 S3 凭证跑在 PgBouncer `transaction` 池下并通过 `ReaderChunkDeferredEnqueuer` 将读者向量化延迟移交至 `heavy` 组；`publication` / `maintenance`（`analytics.RunRetention`）强制直连 PostgreSQL `session` 模式。
    - 补齐 [compose.scale.yaml](../../../deploy/compose.scale.yaml)、[pgbouncer.ini.example](../../../deploy/pgbouncer/pgbouncer.ini.example)、[high-concurrency-deployment.md](../../development/high-concurrency-deployment.md)（含 PgBouncer / 100-500-1000+ 连接数预算 / `outbox_events` & `core_change_audit` 按时间分区演进 / 只读副本与 RYOW 基线）及真实容器冒烟 [p8-t033-scale-smoke.mjs](../../../scripts/p8-t033-scale-smoke.mjs)（`maxPgBouncerBackendConns=4`、`pgbouncerTotalXacts=439`、192 条审计 `actor_id` 零串话、快慢 Worker 隔离与 `SIGTERM` 零连接泄漏全过）。
- **当前阶段状态**：`P8-T034` 的全部依赖项（`P8-T030`、`P8-T031`、`P8-T032`、`P8-T033`）已全部满足；`P8-T034` 在 `registry.json` 保持 `Planned` 等待调度。

---

## 2. 本批次代码与运维锚点（供 `P8-T034` 压测直接复用）

| 锚点 | 说明 |
| --- | --- |
| `backend/internal/server/config.go` · `server.go` | `DOCFABRIC_DB_POOL_MODE`、`DOCFABRIC_DB_QUERY_EXEC_MODE`、`DOCFABRIC_DB_MAX_CONNS`/`MIN_CONNS`/`MAX_CONN_LIFETIME_JITTER`/`HEALTH_CHECK_PERIOD` 与 `applyDBPoolConfig` / `newPool` |
| `backend/internal/worker/roles.go` · `runtime.go` · `config.go` · `outbox.go` · `worker.go` | `DOCFABRIC_WORKER_ROLES` 开关（`projection` vs `heavy` 严格互斥完备二分）、`OutboxClaimFilter.SQLPredicate()`、`ReaderChunkDeferredEnqueuer`、`Runtime` 优雅停机与角色连接池守卫 |
| `backend/cmd/worker/main.go` · `backend/internal/worker/healthcheck.go` | 按角色条件加载 S3 / Meili、无 Outbox 循环角色稳定待命与单连接 `healthcheck` |
| `backend/internal/worker/p8_t033_role_isolation_test.go` · `roles_test.go` · `config_test.go` · `scripts/worker-smoke.mjs` | 4 组 `TestP8T033*` 真库角色隔离、慢负载零干扰、Chunk 延迟移交及非 Outbox 生命周期测试与配置单元测试 |
| `deploy/compose.scale.yaml` · `deploy/pgbouncer/pgbouncer.ini.example` · `deploy/README.md` | `edoburu/pgbouncer` (`v1.23.1-p3`) `transaction` + `MAX_PREPARED_STATEMENTS=0`、多副本 `server`、`worker-projection`（无 S3）与直连 `worker-heavy` 生产编排叠加 |
| `docs/development/high-concurrency-deployment.md` | PgBouncer `ALTER ROLE` 超时语句、100/500/1,000+ 并发连接预算、分区表演进与只读副本 RYOW 运维基线 |
| `scripts/p8-t033-scale-smoke.mjs` | 多副本 Core + 真实 PgBouncer Transaction Pooling + 快慢 Worker 隔离可复用容器冒烟脚本 |
| `docs/issues/evidence/P8-T033.md` | `P8-T033` 双只读子代理自审修复台账与终版门禁实测证据 |

---

## 3. `P8-T034` 务必严守的红线与边界

- **本地分支约束**：当前所有 `P8-T030`～`P8-T033` 工作仍在本地 `codex/high-concurrency-draft-editing`；未经用户明确授权，**严禁 `git push`、合并 `main`、打 tag 或执行生产部署**。
- **迁移历史与契约冻结**：前向迁移已冻结至 `0013_working_copy_digest_and_light_triggers.sql`（149 张表、42 个 `z_core_change` 触发器），**`0001`～`0013` 逐字节不得修改**。
- **父级 `FOR SHARE` 锁红线（ADR-015 §2 / ADR-073）**：在 `P8-T034` 尚未产出 100 / 500 / 1,000 并发压测与 `pg_stat_activity` 实测裁定数据并获新立 ADR 批准前，**严禁私自放宽或取消 Core 中 `organizations` / `projects` 上的 `FOR SHARE` 锁**；`P8-T034` 的职责之一正是用真实数据裁定“当前毫秒级短事务是否已消除 `MultiXact` 争用”或“是否需另立 ADR 评估乐观 `permission_generation` 替代”。
- **不得重开历史 `P8-EXIT`**：`P8-E10` 为阶段退出后的专项并发扩容演进，按 `P8-T034.md` 独立收口证据与全仓根级门禁即可。

---

## 4. 下一阶段唯一待办任务

- **[P8-T034](../phase-8/P8-T034.md)（`Planned`，所有依赖已满足）**：全栈压测门禁——在一次性真实隔离容器全栈（PostgreSQL + PgBouncer Transaction Pooling + 多副本 Core Server + `worker-projection` / `worker-heavy` + RustFS + Meilisearch + 可控 Embedding 端点桩）下连续两轮运行 **100 / 500 / 1,000 虚拟并发编辑者** 阶梯压测，收集延迟分位数（P50/P95/P99）、连接池与 `pg_stat_activity`（`MultiXact*`/`Lock`）、`outbox_events` 峰值与排空时间、Meilisearch 与 AI Chunk 收敛、读者 SLA 指标，输出可审计的父级锁拐点工程裁定，并完成 `P8-T034.md` 列的全部全仓 10 项根门禁与 `P8-E10` 收口。

---

## 5. 可直接复制使用的下一会话启动提示词（调度 `P8-T034`）

```text
你在 /Users/xiaogang/github/jacktea/DocFabric 工作（当前开发分支 codex/high-concurrency-draft-editing，前置已完成 P8-T030、P8-T031、P8-T032 与 P8-T033）。先按 docs/README.md 的分层阅读协议阅读 AGENTS.md、docs/README.md、docs/issues/registry.json 中 P8-E10（P8-T029..P8-T034）条目、docs/issues/phase-8/P8-T034.md、docs/issues/evidence/P8-T033.md、docs/issues/handoffs/P8-T034-next-session.md，以及 docs/design/high-concurrency-draft-editing-spec.md 中的 Testing Decisions（接缝 4）与 Further Notes 章节。

背景：P8-T030（P0 前端防抖/切页/单往返令牌）、P8-T031（P1 Worker Outbox 微批合并/迁移 0012 AI 延迟队列）、P8-T032（P2 Core 事务瘦身/ADR-015 §7 去双写/迁移 0013 摘要列与轻触发器）与 P8-T033（P3 Core PgBouncer Transaction Pooling 兼容、快慢 Worker 角色隔离、compose.scale.yaml 编排与 scripts/p8-t033-scale-smoke.mjs 冒烟）均已在本地分支收口（Done / self_review_passed 自审，未 push、未合并 main）。当前前向迁移已至 0013（149 张表、42 个 z_core_change 触发器），0001..0013 须逐字节不变；本机运行 Go 命令或根 pnpm 门禁时需前置 PATH="$HOME/sdk/go1.25.5/bin:$PATH" GOTOOLCHAIN=local（Go 1.25.5）。

请按 AGENTS.md 执行任务（未经明确指派时先核对状态并等待授权；若本会话指令已明确调度 P8-T034）：
1) 认领 P8-T034（在 registry.json 登记 Owner、Baseline、status=In Progress，并更新 P8-T034.md Execution Record）；严格遵循红线：未立新 ADR 前不得擅自放宽 Core 的 organizations/projects FOR SHARE 锁协议，不得修改 0001..0013 历史迁移，不得重开历史 P8-EXIT 判定，且不得执行 push/合并/部署。
2) 基于 scripts/p8-t033-scale-smoke.mjs 与 deploy/compose.scale.yaml 的多副本 Core + PgBouncer（transaction）+ projection/heavy Worker + 可控 Embedding 端点桩拓扑，构建并连续两轮运行 100 / 500 / 1,000 并发编辑不同 Document 的真实全栈阶梯压测（含防抖提交、标题/受众变更、切页、后台并发 ACL 变更与读者访问/检索），采集 PUT P50/P95/P99、5xx/40P01/死信计数、PgBouncer 与 pg_stat_activity（MultiXact*/Lock）采样、Outbox 排空耗时、Meilisearch 文本收敛及读者端 SLA。
3) 根据 1,000 并发同 Organization 实测锁等待数据给出明确的父级 FOR SHARE 锁拐点工程裁定（无需改锁 / 触发后续新立 ADR 评估），在终版改动后完整运行 P8-T034.md 全仓门禁（pnpm validate-contracts、pnpm codegen:check、pnpm db:smoke、pnpm db:constraints、pnpm core:integration、pnpm worker:smoke、pnpm lint、pnpm test、pnpm build 及 node --test scripts/architecture-invariants.test.mjs），完成后按 Review → 自审 → Done 收口（同步 P8-T034、P8-T029/P8-E10 状态，不 push/不合并/不部署）。
```

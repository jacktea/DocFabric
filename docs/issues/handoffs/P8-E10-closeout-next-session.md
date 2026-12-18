# P8-E10 批次收口交接 — 高并发多文档草稿编辑优化（P8-T029～P8-T034）

- 生成时间：2026-12-18
- 当前分支 / 基线：`codex/high-concurrency-draft-editing` @ `3a96ba71`（工作区含未提交的 `P8-T033`/`P8-T034` 交付；仅本地，未 push、未合并 `main`）
- Owner / Review：`DeepSeek V4.1 Flash (Pi Coding Agent)` · `self_review_passed`（自审，非独立审查）
- 契约与迁移事实：OpenAPI `0.104.0` / `295 operations`；迁移 `0001..0013` 共 `13` 份 / `149` 张表 / `42` 个 `z_core_change` 触发器（历史迁移逐字节未改）
- 批次状态：`P8-T030`～`P8-T034` 全部 **Done / `self_review_passed`**；`P8-T029`（总览）**Done**；`P8-E10` 收口

## 1. 进度摘要

1. `P8-T030`（P0）：前端 2.8s/20s 停笔防抖、平滑切页、等价内容短路与单往返令牌/ETag 响应头、Gzip 压缩。
2. `P8-T031`（P1）：Worker `FOR UPDATE SKIP LOCKED` 批量认领与 500ms 搜索微批合并、事务外 Meilisearch 批量 I/O、迁移 `0012` AI Chunk 延迟静默队列。
3. `P8-T032`（P2）：[ADR-015](../../adr/ADR-015-working-copy-save.md) §7 修订、迁移 `0013` 摘要列/`O(1)` `has_unapproved_changes`/轻引用触发器/`fillfactor=75`、Core 保存事务外纯 CPU 校验与去双写。
4. `P8-T033`（P3）：Core PgBouncer `transaction` 池化兼容、`DOCFABRIC_WORKER_ROLES` 快慢角色隔离、`deploy/compose.scale.yaml` 与扩容/分区/只读副本运维基线、容器冒烟。
5. `P8-T034`（本批次最终门禁）：新增 [scripts/p8-t034-scale-bench.mjs](../../../scripts/p8-t034-scale-bench.mjs)，在一次性真实隔离全栈（PostgreSQL 17.2 + PgBouncer transaction + RustFS + Meilisearch v1.55 + 2 Core + 2 projection + 2 heavy + 可控 Embedding 桩）连续两轮完成 100/500/1,000 并发编辑不同 Document（2.8s±15% 防抖提交、标题/受众变更、树切页、后台 ACL 变更、读者公开访问/检索）：
   - 6 档 84/84 checks 全过；零非预期 5xx / 零 `40P01` / 零死信；`PUT` P95 最高 `451.12ms`（R1/1000）/ P99 `458.68ms`（门限 1000/2000ms）；
   - Outbox 峰值 `1,014` 于 `53ms` 清零；1,000 篇管理端检索首轮全量收敛（`2.55–2.78s`）；Embedding 3:1 合并（请求/保存 `1,000/3,000 = 0.3333`）；
   - 读者端 0 非 200 / 0 文本错配 / Active Publication head 不变，期间 P95 `7.71–59.90ms`，P99 最高 `426.87ms`；
   - **锁拐点工程裁定：无需改锁、不新立 ADR**——1,000 并发同 Organization 两轮共 544 个 `pg_stat_activity` 采样中 `MultiXact*` 等待恒为 0、最大锁等待者 1（仅瞬时 `Lock:transactionid ShareLock`），`pg_stat_database.deadlocks` 增量 0；维持 ADR-015 §2 / ADR-073 的 `organizations`/`projects` `FOR SHARE` 协议。
   - 终版全仓 10 项根门禁（validate-contracts / codegen:check / db:smoke / db:constraints / core:integration / worker:smoke / lint / test / build / architecture-invariants）全部退出码 `0`。

## 2. 代码、契约与证据锚点

| 锚点 | 说明 |
| --- | --- |
| `scripts/p8-t034-scale-bench.mjs` | 可复现阶梯压测套件（`--rounds 2 --output docs/issues/evidence/P8-T034-report.json`） |
| `docs/issues/evidence/P8-T034.md` · `docs/issues/evidence/P8-T034-report.json` | P8-T034 验收证据与两轮机读报告；运行日志本地 `docs/issues/evidence/logs/P8-T034/` |
| `docs/issues/evidence/P8-T029.md` | 批次汇总证据 |
| `docs/issues/evidence/P8-T030.md`～`P8-T033.md` | P0～P3 子票证据 |
| `deploy/compose.scale.yaml` · `deploy/pgbouncer/pgbouncer.ini.example` · `docs/development/high-concurrency-deployment.md` | P3 多副本/PgBouncer/快慢 Worker/分区/只读副本基线 |
| `backend/internal/core/` · `api/` · `apps/` · `packages/` · `backend/migrations/0001..0013` | 本轮收口零改动；历史迁移保持逐字节不变 |

## 3. 非目标与红线边界

- 不自动 `git push`、合并 `main`、打 tag、发布镜像或生产部署；均需用户单独明确授权。
- 未经新立 ADR 评审，不得放宽 `organizations` / `projects` 的 `FOR SHARE` 锁协议；本次实测未触发该拐点，不新立 ADR。
- 不得修改已发布历史迁移 `0001..0013` 校验和；不重开历史 `P8-EXIT` 判定。
- `P9-E01`（Yjs 实时协同）继续 `Deferred`；不顺手扩展 CRDT/OT/WebSocket 协同或块级 Patch 协议。
- 若未来并发超过 1,000 或 ACL 变更频率显著提高，可复跑 `scripts/p8-t034-scale-bench.mjs` 重新评估；在出现持续 `MultiXact*`/`Lock` 堆积或 P99 逼近门限前保持现状。

## 4. 下一候选与后续方向（均需用户明确授权）

1. **已登记下一候选 `P3-T083`（`Planned` / outline）**：发布镜像构建门禁与体积记录；位于另一本地分支上下文 `codex/renderer-image-slimming`，其既有交接见 [P3-T083-next-session.md](./P3-T083-next-session.md)。未经明确调度不要自动开工。
2. **合并 / 推送授权**：当前 `codex/high-concurrency-draft-editing` 分支包含本地未推送的 P8-T030～P8-T034 改动；合并与 push 需用户单独授权。
3. **其他方向**：按用户指定先登记 `registry.json` / Spec，再授权实施。

## 5. 可直接复制使用的下一会话启动提示词

```text
你在 /Users/xiaogang/github/jacktea/DocFabric 工作。先按 docs/README.md 的分层阅读协议阅读 AGENTS.md、docs/README.md、docs/issues/registry.json（P8-T029/P8-T034/P8-E10 与 P3-T083 条目）、docs/issues/phase-8/P8-T034.md、docs/issues/evidence/P8-T034.md、docs/issues/evidence/P8-T034-report.json 与 docs/issues/handoffs/P8-E10-closeout-next-session.md。

背景：P8-E10 的 P8-T030～P8-T034 均已在本地分支 codex/high-concurrency-draft-editing 收口（Done / self_review_passed 自审，未 push、未合并 main）。P8-T034 连续两轮 100/500/1,000 并发真实隔离全栈压测 84/84 checks 通过：1,000 并发同 Organization 两轮共 544 个采样 MultiXact* 等待恒 0、最大锁等待者 1、零 40P01、Outbox 峰值 1014 于 53ms 清零、管理端 1,000 篇首轮全收敛、Embedding 3:1 合并；父级 FOR SHARE 锁拐点裁定为“无需改锁 / 不新立 ADR”，全仓 10 项根门禁退出码 0。当前前向迁移冻结在 0013（149 表 / 42 z_core_change 触发器），0001..0013 逐字节不变；本机 Go 命令需前置 PATH="$HOME/sdk/go1.25.5/bin:$PATH" GOTOOLCHAIN=local（Go 1.25.5）。registry 下一已登记候选为 P3-T083（发布镜像构建门禁与体积记录，Planned / outline），既有交接见 docs/issues/handoffs/P3-T083-next-session.md。

请按 AGENTS.md 执行任务（未获明确指派时先核对状态并等待授权）：
1) 若用户明确调度 P3-T083：先按 docs/issues/phase-3/P3-T083.md 与 docs/issues/handoffs/P3-T083-next-session.md 核对依赖与分支上下文，认领时把 outline 补齐为 execution 并在 registry 登记 Owner、Baseline、status=In Progress；一次只做一个 Issue，完成验证后按 Review → 自审 → Done 收口并生成下一条 handoff。
2) 若用户明确授权合并或推送 codex/high-concurrency-draft-editing：先确认工作树与 main 位置，仅执行授权范围内动作；push、打 tag、发布与部署仍需单独明确授权。
3) 严格遵守红线：未经新立 ADR 不放宽 organizations/projects FOR SHARE 锁协议；不改 0001..0013 历史迁移；不重开历史 P8-EXIT 判定；不顺手重构无关模块。
```

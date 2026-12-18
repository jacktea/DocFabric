# P8-T031 收口交接 — P1：Worker 管理端搜索微批合并与 AI Chunk 延迟解耦（下一优先候选：P8-T032；已同时解锁 P8-T033）

Date: 2026-12-18
Branch: `codex/high-concurrency-draft-editing`（基于 `a6bbc8fc`，包含 `P8-T030` + `P8-T031`；**仅本地提交，未 push、未合并 `main`**）
Owner / Review: `Antigravity (T3 Code)` · `self_review_passed`（自审，非独立审查）

---

## 1. 进度摘要与收口事实

- **`P8-T030`（P0）与 `P8-T031`（P1）均已在本分支本地收口为 `Done` / `self_review_passed`（自审）**：
  - `P8-T031` 主实现提交：`3e558d55`（`feat(p8-t031): Worker Outbox 批认领、搜索微批合并与 AI Chunk 延迟解耦`），外加后续同批次文档收口提交（记录 `Done`、自审证据与本交接文件）。
  - **数据库与迁移基线**：新增单份前向迁移 [0012_admin_chunk_projection_queue.sql](../../../backend/migrations/0012_admin_chunk_projection_queue.sql)（引入持久化延迟合并队列 `admin_chunk_projection_queue` 与 2 个索引，无外键、无 `z_core_change` 触发器），全库表数 `149`，触发器保持 `42`；历史迁移 `0001`～`0011` **逐字节不变**。
  - **契约与隔离基线**：OpenAPI 维持 `0.104.0` / `295 operations`；Meilisearch 双索引物理隔离（`docfabric_admin_v1` / `docfabric_reader_v1` 与 `docfabric_admin_chunks_v1` / `docfabric_reader_chunks_v1`）与 Core 业务事务零变更。
  - **终版门禁实测（`3e558d55` 之后，全仓 `0` 失败）**：`go test -count=1 ./internal/worker/... ./internal/search/... ./internal/migrate/... ./cmd/worker/...`、`pnpm worker:smoke`（含 4 项 `TestP8T031*` 接缝 3 真库集成测试）、`pnpm core:integration`、`pnpm db:smoke`、`pnpm db:constraints`、`pnpm validate-contracts`、`pnpm lint`、`pnpm test`、`pnpm build` 与 `node --test scripts/architecture-invariants.test.mjs` 全部退出码 `0`。
  - **依赖关系推进**：
    - `P8-T030` 已解锁 **[P8-T032](../phase-8/P8-T032.md)**（P2：Core 保存事务瘦身、摘要列/轻触发器与 ADR-015 §7 去双写）；
    - 本次 `P8-T031` 收口已解锁 **[P8-T033](../phase-8/P8-T033.md)**（P3：无状态多副本、PgBouncer 事务池化与快慢 Worker 角色隔离）；
    - `P8-T032`、`P8-T033` 与 `P8-T034` 目前在 `registry.json` 均保持 `Planned` 待调度状态。

---

## 2. 本批次代码与契约锚点

| 锚点 | 说明 |
| --- | --- |
| `backend/migrations/0012_admin_chunk_projection_queue.sql` · `manifest.json` · `README.md` | 新增持久化管理端 Chunk 延迟合并队列 `admin_chunk_projection_queue`（主键 `(project_id, entity_kind, entity_id, locale)`，`dirty_version`/`attempts` 栅栏）；`0001`～`0011` 零改动 |
| `backend/internal/worker/config.go` · `config_test.go` | 新增 `OutboxBatchSize`、`SearchCoalesceWindow`、`ChunkQuietWindow`、`ChunkMaxDelay`、`ChunkBatchSize` 环境变量配置与边界测试 |
| `backend/internal/worker/outbox.go` · `worker.go` | `ClaimBatchWithLease`（`FOR UPDATE SKIP LOCKED`）、`MarkProcessedBatch`、`ReleaseLeaseBatch`、`MarkFailedAfterIfPending`、`ProcessBatch` 短认领 + 微批聚集 + 事务外批执行 + 短写事务批量确认（含 `stopping()` 复检与独立 3s 租约释放超时） |
| `backend/internal/search/{meili,project,faq_documents,api_documents,reader_project,chunker}.go` | `Meili.AddAdminBatch`（500条分批）、`DeleteAdmin*Families`（100条过滤批删）、`ANY($1::text[])` 批量真源读取、读者端 `PrepareServingPublication` / `WritePreparedServingPublication` 拆离及分实体 Chunk 靶向加载 |
| `backend/internal/worker/search_projection.go` · `reader_projection.go` | `AdminSearchBatchProjectionHandler` 与重构后的 `ReaderSearchProjectionHandler`：严格执行短只读事务读取真源/指纹 → 事务外 Meili I/O → 短写事务指纹复核与收件箱提交（保留混合批显式变体删除、并发指纹含 FAQ 分类指派与版本元数据） |
| `backend/internal/worker/chunk_projection.go` · `backend/cmd/worker/main.go` | `AdminChunkDelayEnqueuer`（AI 开关过滤、静默滑动窗口 + `MaxDelay` 上限、非草稿立即就绪、停机取消显式上抛、运行时隔离不阻 Outbox）与 `RunAdminChunkDelayQueue` / `ProcessDueAdminChunkQueue`（缓存复用、`dirty_version`/`attempts` 栅栏与写超时保护） |
| `backend/internal/worker/p8_t031_projection_batch_test.go` · `scripts/{worker-smoke,db-smoke,db-constraints,db-migrate.test}.mjs` | 接缝 3 单元及真库/Meili/Embedding 桩回归测试、`MaxConns=1` + `pg_stat_activity`/`pg_locks` 零事务持锁断言、前向迁移 `0012` 约束正反例验证 |
| `docs/issues/evidence/P8-T031.md` | 终版代码后全套验证台账、双只读子代理自审发现修复清单与历史脚本局限性说明 |

---

## 3. 下一阶段非目标边界（`P8-T032` 务必严守）

- 未经用户明确授权，不得执行 `git push`、合并 `main`、打 tag、部署或调用外部执行模型。
- 不将 `Planned` 状态的 `P8-T029`、`P8-T032`～`P8-T034` 误作已授权自动开工任务；每次仅执行用户明确指定的单个 Issue。
- **迁移号注意**：当前前向迁移已推进至 **`0012_admin_chunk_projection_queue.sql`**（全库 `149` 张表、`42` 个 `z_core_change` 触发器），`0001`～`0012` 在 `P8-T032` 中均不得改动；`P8-T032` 若新增前向迁移需使用 `0013_*.sql`（单份前向迁移追加 `body_sha256` 摘要列与轻量触发器）。
- 在 **`P8-T032`** 中：
  - 严格依据 [P8-T032.md](../phase-8/P8-T032.md) 与 [high-concurrency-draft-editing-spec.md](../../design/high-concurrency-draft-editing-spec.md)（P2 + 接缝 2），先评审增补 [ADR-015](../../adr/ADR-015-working-copy-save.md) §7 再调整 Core `SaveDocumentWorkingCopy` 双写行为；
  - 严禁修改前端防抖/OpenAPI 契约（归 `P8-T030`）、Worker Outbox/Search/Chunk 延迟逻辑（归 `P8-T031`）或部署多副本/PgBouncer 拓扑（归 `P8-T033`）；
  - 严禁擅自放宽 `organizations`/`projects` `FOR SHARE` 锁协议，严禁绕过 `z_core_change` 保留事件外发契约或削弱 `If-Match` / 退役素材守卫 / ACL 并发锁序。

---

## 4. 下一阶段优先候选任务

1. **`P8-T032`（Planned，优先建议下一任务）**：P2：Core 保存事务瘦身、摘要列/轻触发器与 ADR-015 §7 去双写——将正文 JSON 校验、规范序列化、`body_sha256` 与单次引用遍历前置至事务外；新增单份前向迁移 `0013` 增加摘要列、`O(1)` 比较替代 JSONB 深度比对并按需追踪 Asset/Drawing 引用；修订 `ADR-015` §7，仅 `title`/`audience` 变化时旋转 `documents.metadata_version` 与 `documents` 变更事件，补齐接缝 2 真库与并发 ACL 矩阵测试。
2. **`P8-T033`（Planned，已由 `P8-T031` 解锁，可按需与 `P8-T032` 并行调度或紧接执行）**：P3：无状态多副本、PgBouncer 事务池化与快慢 Worker 角色隔离。

---

## 5. 可直接复制使用的下一会话启动提示词（调度 `P8-T032`）

```text
你在 /Users/xiaogang/github/jacktea/DocFabric 工作（当前开发分支 codex/high-concurrency-draft-editing，前置提交已完成 P8-T030 与 P8-T031）。先按 docs/README.md 的分层阅读协议阅读 AGENTS.md、docs/README.md、docs/issues/registry.json 中 P8-E10（P8-T029..P8-T034）条目、docs/issues/phase-8/P8-T032.md、docs/issues/evidence/P8-T031.md、docs/issues/handoffs/P8-T032-next-session.md、docs/adr/ADR-015-working-copy-save.md，以及 docs/design/high-concurrency-draft-editing-spec.md 中的 P2 与接缝 2 章节。

背景：P8-T030（P0 前端防抖/切页/单往返令牌，commit f422b6c2）与 P8-T031（P1 Worker Outbox 批认领、搜索微批合并与迁移 0012 admin_chunk_projection_queue 延迟解耦，commit 3e558d55）均已在本分支本地收口（Done / self_review_passed 自审，未 push/未合并 main），并已解锁 P8-T032 与 P8-T033。当前前向迁移已至 0012（共 149 张表），P8-T032 若新增迁移须使用 0013_*.sql，且 0001..0012 须逐字节不变。请注意本机运行 Go 命令或根 pnpm 门禁时需前置 PATH="$HOME/sdk/go1.25.5/bin:$PATH"（使用 Go 1.25.5）。

请按 AGENTS.md 执行任务（未经明确指派时先核对状态并等待授权；若本会话指令已明确调度 P8-T032）：
1) 认领 P8-T032（在 registry.json 登记 Owner、Baseline、status=In Progress，并更新 P8-T032.md Execution Record）；严格一次只执行 P8-T032，不修改前端自动保存/OpenAPI（归 P8-T030）、Worker 批处理/延迟队列（归 P8-T031）或部署拓扑（归 P8-T033），不放宽 organizations/projects FOR SHARE 锁协议。
2) 先在 docs/adr/ADR-015-working-copy-save.md 增补 §7 修订说明（与 ADR-074 事务外边界对齐），再按 P8-T032.md 与 high-concurrency-draft-editing-spec.md（P2 + 接缝 2）实现：Core SaveDocumentWorkingCopy 事务外 CPU 前置与单次引用/校验遍历、前向迁移 0013（body_sha256 摘要列/O(1) has_unapproved_changes/轻量化引用追踪与草稿表物理存储调优，严格保持 0001..0012 逐字节不变）及纯正文保存消除不必要 documents 双写。
3) 补齐接缝 2 真实数据库与并发 ACL 交错矩阵集成测试，终版改动后运行 P8-T032.md 全部验证（pnpm db:smoke、pnpm db:constraints、pnpm validate-contracts、pnpm core:integration、pnpm lint、pnpm test、pnpm build 及 node --test scripts/architecture-invariants.test.mjs），完成后按 Review → 自审 → Done 收口并生成 P8-T033/P8-T034 交接文档（不 push、不合并、不部署）。
```

# P8-T032 收口交接 — P2：Core 保存事务瘦身、摘要列/轻触发器与 ADR-015 §7 去双写（下一优先候选：P8-T033 → P8-T034）

Date: 2026-12-18
Branch: `codex/high-concurrency-draft-editing`（包含 `P8-T030`、`P8-T031` 与 `P8-T032`；**仅本地提交/工作区，未 push、未合并 `main`**）
Owner / Review: `Antigravity (T3 Code)` · `self_review_passed`（双只读子代理自审，非独立审查）

---

## 1. 进度摘要与收口事实

- **`P8-T030`（P0）、`P8-T031`（P1）与 `P8-T032`（P2）均已在本地分支 `codex/high-concurrency-draft-editing` 收口为 `Done` / `self_review_passed`（自审）**：
  - **ADR 与数据库迁移基线**：先于实现在 [ADR-015](../../adr/ADR-015-working-copy-save.md) 增补「2026-12-18 修订（P8-T032）」显式修订 §7（纯正文保存不旋转 `documents.metadata_version`）并对齐 [ADR-074](../../adr/ADR-074-conditional-get-and-out-of-transaction-object-io.md) 事务外 CPU 边界；新增单份前向迁移 [0013_working_copy_digest_and_light_triggers.sql](../../../backend/migrations/0013_working_copy_digest_and_light_triggers.sql)（`body_sha256` 定长摘要列、`O(1)` `has_unapproved_changes`、增量式 Asset/Drawing 引用同步与 `document_working_copies` `fillfactor = 75` / `autovacuum` 调优），全库维持 `149` 张表、`42` 个 `z_core_change` 触发器；历史迁移 `0001`～`0012` **逐字节不变**。
  - **Core 事务瘦身与去双写**：`SaveDocumentWorkingCopy`（REST `PUT /documents/{id}/draft`）将请求解析、KDoc V1 + 重复块 ID 校验、PG 等价 `body_sha256`、wire-ready 序列化及单次树遍历引用提取全部前移至事务外（非法 `/body` 零 DB 连接消耗，且严格保持 `401`/`428`/`400`/`403`/`404`/`409(ARCHIVED)` 优先序）；事务内消除更新前后两次全量 JSON 编解码，纯正文修改不再更新 `documents` 表且仅发射 1 条 `document_working_copy` 事件，单往返令牌头严格按元数据变更与 `has_unapproved_changes` 翻转语义返回；严格保持 `organizations`/`projects` `FOR SHARE` 锁协议未放宽。
  - **终版全套门禁实测（全仓 `0` 失败）**：`pnpm db:smoke`、`pnpm db:constraints`、`pnpm validate-contracts`、`pnpm core:integration`（含接缝 2 `TestP8T032WorkingCopySlimTxIntegration` 5/5 子测、并发 12 文档保存交错 5 路实时 ACL 变更矩阵 0 死锁/0 5xx 与 `4350` HTTP 响应 `295/295` 校验）、`pnpm lint`、`pnpm test`、`pnpm build` 与 `node --test scripts/architecture-invariants.test.mjs` 全部退出码 `0`。
  - **当前任务推进状态**：
    - `P8-T030`（P0）、`P8-T031`（P1）、`P8-T032`（P2）均已 `Done`；
    - **[P8-T033](../phase-8/P8-T033.md)**（P3：无状态多副本、PgBouncer 事务池化与快慢 Worker 角色隔离，仅依赖 `P8-T031`）与 **[P8-T034](../phase-8/P8-T034.md)**（全栈 100/500/1,000 压测门禁，依赖 `P8-T030..P8-T033`）目前在 `registry.json` 保持 `Planned` 待调度。

---

## 2. 本批次代码与契约锚点

| 锚点 | 说明 |
| --- | --- |
| `docs/adr/ADR-015-working-copy-save.md` | 新增「2026-12-18 修订（P8-T032）」：§7 纯正文保存去双写、单往返 ETag 响应头规则、`documents.updated_at` 兼容语义与 ADR-074 事务外 CPU 边界 |
| `backend/migrations/0013_working_copy_digest_and_light_triggers.sql` · `manifest.json` · `README.md` | 新增 `core_jsonb_sha256`、`document_revisions.body_sha256`、`document_working_copies.{body_sha256,asset_ref_ids,drawing_refs}`、`O(1)` `compute_working_copy_unapproved_changes`、轻量引用同步触发器与 HOT `fillfactor = 75` 调优；`0001`～`0012` 零改动 |
| `backend/internal/core/working_copy_prepare.go` · `working_copy_prepare_test.go` | `parseAndPrepareSaveWorkingCopyBody`、`prepareKDocBody`、单次遍历 `extractKDocReferences`、`writePGJSONValue`、`workingCopyVersionFromKDocJSON`、`workingCopyVersionFromPGBytes` 与共享 `persistWorkingCopyAndETagsTx` |
| `backend/internal/core/{auth_identity,transport_adapters,domain_documents,working_copies}.go` | `hasPlausibleAuthCredentials`、`SaveDocumentWorkingCopy` 事务外前置与优先序门控、纯正文去双写、`validateProjectAssetsTx` `ORDER BY a.id COLLATE "C"` 锁序统一 |
| `backend/internal/server/p8_t032_working_copy_slim_tx_integration_test.go` · `scripts/{core-integration,db-smoke,db-constraints,db-migrate.test}.mjs` | 接缝 2 真库 5 子测套件（零 DB 连接前置拒绝、PG/Go 字节一致性、去双写与单往返令牌、零无效引用写与退役素材守卫、12 文档并发 + 5 路实时 ACL 交错矩阵）及迁移 `0013` 门禁 |
| `docs/issues/evidence/P8-T032.md` | 双只读子代理自审发现修复台账与终版后全套命令实测证据 |

---

## 3. 下一阶段非目标边界（`P8-T033` 务必严守）

- 未经用户明确授权，不得执行 `git push`、合并 `main`、打 tag、部署或调用外部执行模型。
- 不将 `Planned` 状态的 `P8-T029`、`P8-T033`、`P8-T034` 误作已授权自动开工任务；每次仅执行用户明确指定的单个 Issue。
- **迁移号注意**：当前前向迁移已冻结至 **`0013_working_copy_digest_and_light_triggers.sql`**（全库 `149` 张表、`42` 个 `z_core_change` 触发器），`0001`～`0013` 在后续任务中**均不得修改**。
- 在 **`P8-T033`** 中：
  - 严禁修改任何 OpenAPI 业务端点、KDoc Schema、前端编辑器逻辑（归 `P8-T030`）或 WorkingCopy 保存事务/触发器领域逻辑（归 `P8-T032`）；
  - 严禁在 `P8-T033` 擅自放宽 `organizations`/`projects` `FOR SHARE` 锁协议或提前跑 `P8-T034` 1,000 并发压测裁定（留待 `P8-T034` 实证）；
  - PgBouncer Transaction Pooling 适配必须保证所有 `set_config(..., true)`（如 `docfabric.actor_id`、`docfabric.precomputed_wc_meta`、`docfabric.purge_confirmed`）与 `pg_advisory_xact_lock` 严格限定在事务周期内且无跨请求 prepared statement / 会话态泄漏。

---

## 4. 下一阶段优先候选任务

1. **`P8-T033`（Planned，唯一前置编码候选，完成后即解锁 `P8-T034`）**：P3：无状态多副本、PgBouncer 事务池化与快慢 Worker 角色隔离——适配 Core Server 连接池与事务级池化协议模式（消除 prepared statement 冲突与跨请求会话污染），实现 Worker 低延迟搜索投影组 vs 重型慢任务组（Publication/PDF/AI/清理）角色隔离开关，补齐多副本 + 真实 PgBouncer 容器冒烟与快慢 Worker 隔离实测及部署/分区/只读副本运维文档。
2. **`P8-T034`（Planned，紧接 `P8-T033` 后执行）**：全栈压测门禁：100 / 500 / 1,000 并发编辑真实隔离全栈压测与锁拐点裁定。

---

## 5. 可直接复制使用的下一会话启动提示词（调度 `P8-T033`）

```text
你在 /Users/xiaogang/github/jacktea/DocFabric 工作（当前开发分支 codex/high-concurrency-draft-editing，前置提交已完成 P8-T030、P8-T031 与 P8-T032）。先按 docs/README.md 的分层阅读协议阅读 AGENTS.md、docs/README.md、docs/issues/registry.json 中 P8-E10（P8-T029..P8-T034）条目、docs/issues/phase-8/P8-T033.md、docs/issues/evidence/P8-T032.md、docs/issues/handoffs/P8-T033-next-session.md，以及 docs/design/high-concurrency-draft-editing-spec.md 中的 P3 章节。

背景：P8-T030（P0 前端防抖/切页/单往返令牌）、P8-T031（P1 Worker Outbox 批认领/搜索微批合并/迁移 0012 AI Chunk 延迟队列）与 P8-T032（P2 Core 保存事务瘦身/ADR-015 §7 去双写/迁移 0013 摘要列与轻量触发器）均已在本分支本地收口（Done / self_review_passed 自审，未 push/未合并 main）。当前前向迁移已至 0013（共 149 张表、42 个 z_core_change 触发器），0001..0013 须逐字节不变。请注意本机运行 Go 命令或根 pnpm 门禁时需前置 PATH="$HOME/sdk/go1.25.5/bin:$PATH"（使用 Go 1.25.5）。

请按 AGENTS.md 执行任务（未经明确指派时先核对状态并等待授权；若本会话指令已明确调度 P8-T033）：
1) 认领 P8-T033（在 registry.json 登记 Owner、Baseline、status=In Progress，并更新 P8-T033.md Execution Record）；严格一次只执行 P8-T033，不修改 OpenAPI/KDoc/WorkingCopy 领域逻辑（归 P8-T030/P8-T032）、不放宽 organizations/projects FOR SHARE 锁协议、不提前执行 P8-T034 全栈压测，并保持 0001..0013 逐字节不变。
2) 按 P8-T033.md 与 high-concurrency-draft-editing-spec.md（P3）实现：Core Server 数据库连接池参数与 PgBouncer Transaction Pooling 协议兼容（零 prepared statement 冲突与零跨请求事务态泄漏）、Worker 快慢职责开关（低延迟搜索投影组 vs Publication/PDF/AI/清理慢任务组）及多副本 Core + PgBouncer + 快慢 Worker 部署编排与事件表分区/只读副本运维文档。
3) 完成多副本 Core + 真实 PgBouncer Transaction Pooling 容器冒烟与快慢 Worker 隔离实测，终版改动后运行 P8-T033.md 全部验证（pnpm server:smoke、pnpm worker:smoke、pnpm lint、pnpm test、pnpm build 及 node --test scripts/architecture-invariants.test.mjs），完成后按 Review → 自审 → Done 收口并生成 P8-T034 交接文档（不 push、不合并、不部署）。
```

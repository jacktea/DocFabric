# 可观测性与企业生产运维实施计划（`v1.2-A` / `P8-E11`）

- Status: **Completed（立项与实施已完成；[`P8-T035`](../issues/phase-8/P8-T035.md)～[`P8-T040`](../issues/phase-8/P8-T040.md) 全部 Done / `self_review_passed`（自审），全闭环隔离栈验收连续 2 轮 exit `0` 与根级 10 项门禁全绿，批次收口见 [P8-E11-closeout-next-session.md](../issues/handoffs/P8-E11-closeout-next-session.md)）**
- Date: 2026-12-20
- Branch: `codex/v1.2a-observability-ops`（基于 `main@dadd0100` / `v1.0.12-beta.5`）
- ADR: [ADR-080](../adr/ADR-080-observability-audit-dlq-and-backup-ops.md)
- Spec: [observability-and-production-ops-spec.md](../design/observability-and-production-ops-spec.md)
- Epic: [P8-E11](../issues/phase-8/README.md#p8-e11)

---

## 1. 任务拆解与依赖拓扑

```mermaid
flowchart LR
    T035["P8-T035 (Done)<br/>OpenAPI 0.107.0 + 迁移 0019"]
    T036["P8-T036 (Done)<br/>三进程 /metrics + 看板/告警"]
    T037["P8-T037 (Done)<br/>审计导出 + DLQ/Webhook 后端"]
    T038["P8-T038 (Done)<br/>管理台审计/DLQ/重放 UI"]
    T039["P8-T039 (Done)<br/>三件套备份校验恢复与脚本"]
    T040["P8-T040 (Done)<br/>全闭环隔离栈验收与批次收口"]

    T035 --> T036
    T035 --> T037
    T035 --> T039
    T037 --> T038
    T036 --> T040
    T038 --> T040
    T039 --> T040
```

| Issue ID                                  | 标题                                                                        | 核心模块边界                                                                                                                                                                                                                     | 初始状态  |
| ----------------------------------------- | --------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| [`P8-T035`](../issues/phase-8/P8-T035.md) | 契约与迁移底座：OpenAPI `0.107.0` 与迁移 `0019_observability_audit_dlq.sql`（Done / `self_review_passed`（自审）· [证据](../issues/evidence/P8-T035.md)） | `api/openapi.yaml`（330 操作）、codegen、`backend/migrations/0019_*`（135 → 136 表、`z_core_change` 维持 45）、`manifest.json`、Core/Org Events Schema、fixtures、`api/PROTOCOL.md`、501 存根与冻结断言脚本                | Done |
| [`P8-T036`](../issues/phase-8/P8-T036.md) | 三进程 Prometheus `/metrics` 隔离端点与 Grafana 看板/告警模板               | `backend/go.mod`（`prometheus/client_golang`）、`backend/internal/{server,worker,observability}`、`apps/site-renderer/src/lib/metrics*`（零第三方 runtime 依赖）、`deploy/observability/`、`deploy/compose*.yaml`（仅 `expose`） | Done / [证据](../issues/evidence/P8-T036.md) |
| [`P8-T037`](../issues/phase-8/P8-T037.md) | 审计日志查询与流式导出、Outbox DLQ 与 Webhook 重放后端及清理修复            | `backend/internal/core/{audit_logs,outbox_dlq,webhook_deliveries,http_routes}*.go`、`backend/internal/worker/{outbox,history_cleanup}.go`、审计与权限/并发集成测试                                                               | Done / `self_review_passed`（自审）· [证据](../issues/evidence/P8-T037.md) |
| [`P8-T038`](../issues/phase-8/P8-T038.md) | 管理台「审计日志」「后台队列（Outbox DLQ）」与 Webhook 投递重放 UI          | `apps/admin-web/src/components/{audit,ops,notifications}/`、`constants/navigation.ts`、`AppRoot.tsx`、`services/{auditLog,outboxDlq,webhook}*`、单测                                                                             | Done / `self_review_passed`（自审）· [证据](../issues/evidence/P8-T038.md) |
| [`P8-T039`](../issues/phase-8/P8-T039.md) | PostgreSQL + RustFS + Meilisearch 三件套一致性备份、校验与恢复工具          | `backend/internal/storage`（`ListObjectsV2`）、`backend/cmd/worker`（`rebuild-search`/`object-backup`/`object-restore`/`backup-verify`）、`deploy/scripts/docfabric-backup.sh`、运维 Runbook                                     | Done / `self_review_passed`（自审）· [证据](../issues/evidence/P8-T039.md) |
| [`P8-T040`](../issues/phase-8/P8-T040.md) | `P8-E11` 全闭环真实隔离栈验收、`0018→0019` 升级与恢复演练及批次收口         | `scripts/p8-t040-observability-ops-e2e.mjs`（升级/指标隔离/审计与重放浏览器/毁库毁桶恢复演练）、10 项根级门禁、证据与收口交接；Done / `self_review_passed`（自审）· [证据](../issues/evidence/P8-T040.md) · [机读报告](../issues/evidence/P8-T040-report.json) | Done |

---

## 2. 执行与验证纪律

1. **合同先行、三线并行**：先完成 `P8-T035` 冻结 OpenAPI `0.107.0`、codegen 与迁移 `0019`；随后 `P8-T036`（`/metrics`）、`P8-T037`（审计/DLQ/Webhook 后端）与 `P8-T039`（三件套备份恢复）可互不冲突并行推进；`P8-T038` 承接 `P8-T037` 的正式契约与实现，最后由 `P8-T040` 完成全栈验收与收口。
2. **工具链前缀与门禁习惯**：所有 Go / pnpm / 集成测试命令前置 `PATH="$HOME/.go/go1.25.5/bin:$PATH" GOTOOLCHAIN=local`；日志先落盘再检查退出码，避免管道吞错。
3. **冻结断言高危清单**（`P8-T035` 必同步核对）：
   - `backend/internal/openapiimport/normalized_test.go`（操作数 `318 → 330`）
   - `scripts/openapi-contract.test.mjs`（operations / cases 数）
   - `scripts/api-protocol.test.mjs`（cases / sequences 数）
   - `scripts/search-projection-contract.test.mjs`（`coreKinds` / `coreOperations` 若变动）
   - `scripts/db-migrate.test.mjs`、`scripts/db-smoke.mjs`、`scripts/db-constraints.mjs`（迁移文件清单 `0019`、表数 `135 → 136`、触发器保持 `45`）
4. **不可破坏基线**：
   - 不改动 `0001..0018` 任何历史迁移字节；
   - 不修改历史 `P0-EXIT`～`P8-EXIT` 门禁结论；
   - 不在 `site-renderer` 新增第三方 runtime 依赖，核对镜像体积不显著偏离 arm64 `258.0 MB` / amd64 `238.4 MB`；
   - 未经用户明确授权，不执行 `git push`、合并 `main`、打 tag 或发布。
5. **各阶段关键验证**：
   - `P8-T035`：`node --test scripts/db-migrate.test.mjs && pnpm db:smoke && pnpm db:constraints && pnpm validate-contracts && pnpm codegen:check && pnpm lint`
   - `P8-T036`：Go 单测 + `site-renderer` 指标单测/构建 + `promtool`/YAML 语法核验 + renderer 镜像体积核对（若有 Docker）
   - `P8-T037`：Go 单测 + `pnpm worker:smoke` + `pnpm core:integration`（330/330 零豁免）
   - `P8-T038`：`pnpm --dir apps/admin-web test && pnpm --dir apps/admin-web build && pnpm lint`
   - `P8-T039`：`storage` / `worker` 备份校验与 `rebuild-search` 单元测试 + `bash -n deploy/scripts/docfabric-backup.sh` + 隔离容器最小演练
   - `P8-T040`：全闭环真实隔离栈脚本（含 `0018→0019` 升级、`/metrics` 隔离、审计/重放 Playwright + axe、毁库毁桶恢复演练）+ 10 项根级门禁全部 exit `0`。

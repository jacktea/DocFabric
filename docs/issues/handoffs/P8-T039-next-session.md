# P8-T039 下一会话交接提示词（`v1.2-A` / `P8-E11` PostgreSQL + RustFS + Meilisearch 三件套一致性备份、校验与恢复工具）

## 进度摘要

- `P8-E11`（`v1.2-A` 可观测性与企业生产运维）已冻结 [ADR-080](../../adr/ADR-080-observability-audit-dlq-and-backup-ops.md) · [Spec](../../design/observability-and-production-ops-spec.md) · [Plan](../../plans/observability-and-production-ops-plan.md)。
- 依赖 **`P8-T035` 已 Done / `self_review_passed`（自审）**：OpenAPI `0.107.0`（330 操作）、codegen、501 存根与迁移 `0019_observability_audit_dlq.sql`（19 迁移 / 136 表 / 45 `z_core_change`）已冻结；证据见 [P8-T035.md](../evidence/P8-T035.md)。
- `P8-T036` 已收口 **Done / `self_review_passed`（自审）**（三进程 `/metrics`、Grafana 看板/告警与 Compose 内网 `expose` 已落地，证据见 [P8-T036.md](../evidence/P8-T036.md)）；`P8-T037` 已收口 **Done / `self_review_passed`（自审）**（证据见 [P8-T037.md](../evidence/P8-T037.md)）；`P8-T038` 已收口 **Done / `self_review_passed`（自审）**（管理台审计日志、Outbox DLQ 与 Webhook 投递重放 UI 已落地，证据见 [P8-T038.md](../evidence/P8-T038.md)）。
- `P8-T039` 当前为 **`Planned`**（依赖 `P8-T035` 已满足），Owner 未分配，等待用户明确调度后认领开工；**本任务不要修改 metrics 接线或 `deploy/observability/`**。

## 代码与契约锚点

- 分支：`codex/v1.2a-observability-ops`（基于 `main@dadd0100` / `v1.0.12-beta.5`）；保留工作区已有修改，不 reset。
- 迁移基线：`backend/migrations/manifest.json` 止于 `0019_observability_audit_dlq.sql`（19 迁移 / 136 public 表 / 45 `z_core_change`；**本任务不新增迁移**）。
- 关键既有实现：
  - `backend/internal/storage/store.go`、`client.go`、`memory.go`（`ObjectStore` 接口；需增量增加分页 `ListObjectsV2`，不破坏既有方法与测试）；
  - `backend/cmd/worker/main.go`、`backend/internal/worker/`（Worker 常驻角色与配置诊断；新增 4 个一次性运维子命令：`rebuild-search` / `object-backup` / `object-restore` / `backup-verify`，支持 `--json`，不启动轮询循环）；
  - `backend/cmd/admin-search-rebuild/main.go`、`backend/cmd/reader-search-rebuild/main.go`、`backend/internal/search/`（`ReconcileProject` / `ReconcileSite` 及物理隔离双索引、可选 AI Chunk 重建）；
  - 5 张强引用对象表：`asset_versions.object_key`、`drawing_revisions.{schema,svg,png}_object_key`、`publication_build_artifacts.object_key`、`mermaid_render_cache.object_key`、未过期导出 `document_transfer_jobs.artifact_storage_key`；
  - `deploy/compose.prod.yaml`、`deploy/README.md`（既有三应用单元与 `docfabric` 用户态 CLI 纯 HTTP 客户端边界）。
- 规格锚点：[Spec §6](../../design/observability-and-production-ops-spec.md)（`docfabric-worker` 4 子命令与纯 Bash `deploy/scripts/docfabric-backup.sh` 的 `backup` / `verify` / `restore --confirm-destructive` 协议、零密钥写入 manifest/日志、恢复后强制重建 Meilisearch 双索引、RPO/RTO 与演练文档）。

## 非目标边界

- 不向用户态 `docfabric` CLI 增加任何直连 DB/S3 的运维命令或凭证环境变量（保持纯 HTTP API 客户端边界）。
- 不把 Meilisearch 二进制 dump 作为恢复真源（恢复后必须按 PostgreSQL + RustFS 真源重建双索引并验证物理隔离）。
- 不修改 `api/openapi.yaml`、契约 fixtures、`api/events/*` 或历史迁移 `0001..0019`（契约/迁移归 `P8-T035`）。
- 不实现 `/metrics`（已由 `P8-T036` 完成）、审计/DLQ/Webhook 重放 handler（`P8-T037`）或前端 UI（`P8-T038`）。
- 不引入定时 Cron 容器或第三方备份服务；不把密码、API Key、S3 Secret 写入 `backup-manifest.json` 或日志；不修改历史门禁；未经用户授权不 `git push`、合并 `main`、打 tag 或发布。

## 可直接复制的下一会话启动提示词

```text
请认领并执行 DocFabric 本地 Issue P8-T039（P8-E11 / v1.2-A PostgreSQL + RustFS + Meilisearch 三件套一致性备份、校验与恢复工具）。

开始前按 docs/README.md 分层加载：
- AGENTS.md
- docs/issues/registry.json（确认 P8-T039 为 Planned/可认领且 P8-T035 已 Done）
- docs/issues/phase-8/P8-T039.md
- docs/issues/handoffs/P8-T039-next-session.md
- docs/adr/ADR-080-observability-audit-dlq-and-backup-ops.md
- docs/design/observability-and-production-ops-spec.md（§6，及 §1 不可破坏边界）
- docs/issues/evidence/P8-T035.md

目标与边界：
- 分支 codex/v1.2a-observability-ops（基于 main@dadd0100 / v1.0.12-beta.5）；保留工作区已有修改，不 reset。
- 在 backend/internal/storage 为 ObjectStore/Client/memory 增量支持分页 ListObjectsV2 与单元测试；
- 在 docfabric-worker 内置 4 个运维子命令（只读 env 配置、不启动常驻循环、兼容 --json）：rebuild-search（--all/--project/--site/--chunks，严格双索引物理隔离）、object-backup（--out，流式导出 RustFS 对象并生成含 key/sizeBytes/sha256/mediaType 的 objects-manifest.json，零密钥）、object-restore（--in，先校验本地 SHA-256/字节再幂等流式回灌，对象先于元数据写）、backup-verify（--dir，校验 manifest/对象 SHA-256、schema_migrations 一致性与 5 张 PG 强引用对象表 100% 覆盖：asset_versions、drawing_revisions 可空 png、publication_build_artifacts、mermaid_render_cache、未过期 document_transfer_jobs）；
- 新增 deploy/scripts/docfabric-backup.sh（纯 Bash、set -euo pipefail，compose/direct 双模式，backup/verify/restore --confirm-destructive；缺确认参数 exit 2；绝不将密码/API Key/S3 Secret 写入备份 manifest 或日志）与 deploy/BACKUP-RESTORE.md Runbook（并在 deploy/README.md 链接），写清停写窗口、RPO/RTO、外部对象存储同步与演练步骤；
- 不向用户态 docfabric CLI 添加 DB/S3 直连命令或凭证；不以 Meilisearch dump 作为恢复真源；不修改 OpenAPI/迁移 0001..0019；不实现 metrics/审计 handler/UI；不 push/合并 main/打 tag/发布。
- 运行 Go/pnpm 命令前设置 PATH="$HOME/.go/go1.25.5/bin:$PATH" GOTOOLCHAIN=local。
- 完成后运行 P8-T039.md 列出的 go test ./internal/storage ./internal/worker ./cmd/worker、bash -n deploy/scripts/docfabric-backup.sh 与 pnpm lint/test/build；按 AGENTS.md 记录 Execution Record、证据 docs/issues/evidence/P8-T039.md 与自审状态，并生成下一交接提示词。
```

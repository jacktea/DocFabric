# P8-T040 下一会话交接提示词（`v1.2-A` / `P8-E11` 全闭环真实隔离栈验收、`0018→0019` 升级与恢复演练及批次收口）

## 进度摘要

- `P8-E11`（`v1.2-A` 可观测性与企业生产运维）已冻结 [ADR-080](../../adr/ADR-080-observability-audit-dlq-and-backup-ops.md) · [Spec](../../design/observability-and-production-ops-spec.md) · [Plan](../../plans/observability-and-production-ops-plan.md)。
- 前置全部子任务均已收口 **Done / `self_review_passed`（自审）**：
  - [`P8-T035`](../phase-8/P8-T035.md)：OpenAPI `0.107.0`（330 操作）、codegen 与迁移 `0019_observability_audit_dlq.sql`（19 迁移 / 136 表 / 45 `z_core_change`），证据见 [P8-T035.md](../evidence/P8-T035.md)；
  - [`P8-T036`](../phase-8/P8-T036.md)：三进程默认关闭隔离 `/metrics`、Grafana 看板/告警模板与 Compose 内网 `expose`，证据见 [P8-T036.md](../evidence/P8-T036.md)；
  - [`P8-T037`](../phase-8/P8-T037.md)：审计查询/流式导出、Outbox DLQ 分类重放/核销、Webhook 投递原地重放后端及 `history_cleanup` 外键修复（330/330 集成通过），证据见 [P8-T037.md](../evidence/P8-T037.md)；
  - [`P8-T038`](../phase-8/P8-T038.md)：管理台「审计日志」「后台队列（Outbox DLQ）」与通知投递重放 UI，证据见 [P8-T038.md](../evidence/P8-T038.md)；
  - [`P8-T039`](../phase-8/P8-T039.md)：`storage.ListObjectsV2`、`docfabric-worker` 4 运维子命令（`rebuild-search`/`object-backup`/`object-restore`/`backup-verify`）、`deploy/scripts/docfabric-backup.sh` 与 `deploy/BACKUP-RESTORE.md`，证据见 [P8-T039.md](../evidence/P8-T039.md)。
- **`P8-T040` 当前为 `Planned`**（依赖 `P8-T036`、`P8-T038`、`P8-T039` 已全部满足），Owner 未分配，等待用户明确调度后认领开工。

## 代码与契约锚点

- 分支：`codex/v1.2a-observability-ops`（基于 `main@dadd0100` / `v1.0.12-beta.5`）；保留工作区已有修改，不 reset。
- 契约与迁移基线：`api/openapi.yaml` `0.107.0`（330 操作）；`backend/migrations/manifest.json` 止于 `0019_observability_audit_dlq.sql`（19 迁移 / 136 表 / 45 `z_core_change`）。
- 本批次核心代码锚点：
  - `/metrics`：`backend/internal/observability/`、`backend/internal/{server,worker}/metrics.go`、`apps/site-renderer/src/lib/metrics.ts`、`deploy/observability/`；
  - 审计 / DLQ / Webhook 重放后端：`backend/internal/core/{audit_logs,outbox_dlq,ops_common,webhook_deliveries,http_routes}.go`、`backend/internal/worker/{history_cleanup,outbox}.go`；
  - 管理台 UI：`apps/admin-web/src/components/{audit,ops,notifications}/`、`AppRoot.tsx`、`constants/navigation.ts`（别忘在跑浏览器 E2E 或打嵌入镜像前执行 `pnpm console:embed` 同步内嵌前端资产）；
  - 备份校验与恢复：`backend/internal/storage/{store,client,memory,helpers}.go`、`backend/internal/worker/{ops_backup,ops_commands}.go`、`backend/cmd/worker/main.go`、`deploy/scripts/docfabric-backup.sh`、`deploy/BACKUP-RESTORE.md`。
- 规格与参考脚本：[Spec §7](../../design/observability-and-production-ops-spec.md)（Module A～D 与 10 项根级门禁）、参考范式 `scripts/p2-t163-editorial-productivity-e2e.mjs`。

## 非目标边界

- 不重开历史 `P0-EXIT`～`P8-EXIT` 门禁判定；不修改历史迁移 `0001..0018`。
- 不向用户态 `docfabric` CLI 增加直连 DB/S3 运维命令；不把 Meilisearch dump 当恢复真源。
- 未经用户明确授权，不执行 `git push`、合并 `main`、打 tag 或发布。

## 可直接复制的下一会话启动提示词

```text
请认领并执行 DocFabric 本地 Issue P8-T040（P8-E11 / v1.2-A 全闭环真实隔离栈验收、0018→0019 升级与恢复演练及批次收口）。

开始前按 docs/README.md 分层加载：
- AGENTS.md
- docs/issues/registry.json（确认 P8-T040 为 Planned/可认领且 P8-T036/P8-T038/P8-T039 均已 Done）
- docs/issues/phase-8/P8-T040.md
- docs/issues/handoffs/P8-T040-next-session.md
- docs/adr/ADR-080-observability-audit-dlq-and-backup-ops.md
- docs/design/observability-and-production-ops-spec.md（§7）
- docs/issues/evidence/P8-T036.md、P8-T037.md、P8-T038.md、P8-T039.md

目标与边界：
- 分支 codex/v1.2a-observability-ops（基于 main@dadd0100 / v1.0.12-beta.5）；保留工作区已有修改，不 reset。
- 新增可重复执行的真实隔离全栈验收脚本 scripts/p8-t040-observability-ops-e2e.mjs（结束后自动清理容器、卷与临时目录），覆盖 Spec §7 四大模块：
  - Module A：0018→0019 升级演练（存量种子含活跃 core_change_audit、超 30 天已处理且带审计配对的 outbox_events、死信与 webhook_deliveries；两次重放 0019 幂等、136 表/45 触发器、删用户 ON DELETE SET NULL 不违背 CHECK、history_cleanup 无 FK 报错且保留审计元数据）；
  - Module B：三进程 /metrics 隔离抓取（默认关闭、8080/4321 无 /metrics、Bearer 401/200、低基数零业务 ID Label、15s 缓存生效）；
  - Module C：审计/DLQ/Webhook 重放 API + Playwright Chromium + @axe-core/playwright 闭环（403/404 权限、CSV 公式转义与 JSON、10,000+ 422 AUDIT_EXPORT_LIMIT_EXCEEDED、Webhook 单条/批量与 409、DLQ 重放与禁重放 409、discard 后不认领、Active Publication 零漂移、1440×900 & 390×844 axe critical/serious=0、0 pageerror）；
  - Module D：三件套真实灾备恢复演练（写入文档/Asset/Drawing/Publication/活跃站点与双端索引 → docfabric-backup.sh backup → verify --online-db → 彻底清空 PG/RustFS/Meilisearch → restore --confirm-destructive → 复核 5 张对象表哈希一致与双端搜索物理隔离及结果准确）。
- 执行 10 项根级门禁全量验证：toolchain:check、validate-contracts、codegen:check、db:smoke、db:constraints、core:integration（330/330 零豁免）、worker:smoke、lint、test、build（前置 PATH="$HOME/.go/go1.25.5/bin:$PATH" GOTOOLCHAIN=local）。
- 若验收暴露联调缺陷，修复并补回归测试后复跑；连续 2 轮以上脚本 exit 0。
- 完成后按 AGENTS.md 收口 P8-E11 批次：交付 P8-T040.md 证据与 P8-T040-report.json、更新 registry.json / phase-8/README.md / STATUS.md / ROADMAP.md / ADR-080 / Spec / Plan，并生成 docs/issues/handoffs/P8-E11-closeout-next-session.md（指向下一优先批次 v1.2-B 企业身份与细粒度安全）；不重开历史门禁，未经授权不 push/合并 main/打 tag/发布。
```

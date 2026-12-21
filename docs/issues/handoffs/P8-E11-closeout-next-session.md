# P8-E11 批次收口交接 — `v1.2-A` 可观测性与企业生产运维（下一优先批次：`v1.2-B` 企业身份与细粒度安全）

- 生成时间：2026-12-21
- 已完成批次：**`P8-E11`（`v1.2-A`）** — `P8-T035`、`P8-T036`、`P8-T037`、`P8-T038`、`P8-T039`、`P8-T040` 全部 **Done / `self_review_passed`（单模型自审，非独立第二执行者审查）**
  - [`P8-T035`](../phase-8/P8-T035.md)（OpenAPI `0.107.0` 330 操作 + 迁移 `0019`；[证据](../evidence/P8-T035.md)）
  - [`P8-T036`](../phase-8/P8-T036.md)（三进程隔离 `/metrics`、Grafana 看板/告警、Renderer 纯 TS）；[证据](../evidence/P8-T036.md)
  - [`P8-T037`](../phase-8/P8-T037.md)（审计查询/CSV·JSON 导出、Outbox DLQ/Webhook 重放后端、`history_cleanup` 与 Claim 修复；[证据](../evidence/P8-T037.md)）
  - [`P8-T038`](../phase-8/P8-T038.md)（管理台审计日志、后台队列 DLQ、Webhook 投递重放 UI；[证据](../evidence/P8-T038.md)）
  - [`P8-T039`](../phase-8/P8-T039.md)（`storage.ListObjectsV2`、Worker 4 运维子命令、`docfabric-backup.sh` 与灾备 Runbook；[证据](../evidence/P8-T039.md)）
  - [`P8-T040`](../phase-8/P8-T040.md)（全闭环真实隔离栈验收、`0018→0019` 升级、真实灾备恢复演练与 10 项根门禁；[证据](../evidence/P8-T040.md) · [机读报告](../evidence/P8-T040-report.json)）
- 分支与基线：`codex/v1.2a-observability-ops`（基于 `main@dadd0100` / `v1.0.12-beta.5`）；**`P8-T035`～`P8-T040` 改动均保留在工作区未提交/未 push**；未执行 `git push`、合并 `main`、打 tag、部署或发布。
- 下一优先批次：**阶段 1 第三批次 `v1.2-B` 企业身份与细粒度安全**（`ROADMAP.md` 顺序 3）。当前**尚未立项**：未建 ADR/Spec/Plan、未在 `registry.json` 登记 Issue；须用户明确调度后先完成立项规划，不得自动开工实现。

---

## 1. 批次进度摘要

1. **契约与迁移底座（`P8-T035`）**：OpenAPI `0.106.0 → 0.107.0`（318 → **330 操作**），Go/TS codegen 再生；迁移 `0019_observability_audit_dlq.sql`（前向增量，历史 `0001..0018` 字节冻结；`135 → 136` public 表、`z_core_change` 保持 `45`），新增 `outbox_events` replay/discard 六列与索引、`webhook_deliveries` replay 三列与索引、审计查询覆盖索引、组织审计 14 项操作白名单与 `ops_replay_requests` 幂等表；Core Events `44 kinds / 121 mutation operations`。
2. **隔离 `/metrics`（`P8-T036`）**：`server` / `worker` / `site-renderer` 三进程各自独立可选内部 listener（默认关闭、可选 Bearer 恒定时间校验、`Cache-Control: no-store`、仅 `GET/HEAD /metrics`），绝不挂载 `8080`/`4321`；Go 官方 Prometheus 客户端 + 低基数封闭枚举 + 15s TTL DB 快照缓存；Renderer 纯 TS Exposition `0.0.4` 零新增 runtime 依赖；`deploy/observability/` 交付 Grafana 概览/Worker-Ops 看板、Alerting Rules、Prometheus 示例配置与接入说明；Compose 仅内网 `expose`。
3. **审计查询/导出与 DLQ/Webhook 重放后端（`P8-T037`）**：双账本签名 Keyset 查询（组织合并账本 + 项目账本）、CSV 公式注入转义与 JSON 导出、10,000 条硬上限 `422 AUDIT_EXPORT_LIMIT_EXCEEDED`、导出写事务级审计；Outbox DLQ 分类重放/批量部分成功/显式核销与强 `Idempotency-Key`；Webhook 失败投递原地重置重放（组织/项目单条与批量）；`history_cleanup` 保留审计配对过期 `outbox_events` 消除 30 天 FK 冲突；Outbox Claim 全部补 `discarded_at IS NULL`。
4. **管理台 UI（`P8-T038`）**：组织/项目「审计日志」、组织「后台队列（Outbox DLQ）」与既有通知投递记录单条/批量重放增强，覆盖加载/空/错/403/归档只读/批量部分成功保留勾选；严格权限裁剪与 `no-store`/安全元数据展示。
5. **三件套一致性备份恢复（`P8-T039`）**：`storage.ListObjectsV2` 分页列举；`docfabric-worker` 内置 `rebuild-search` / `object-backup` / `object-restore` / `backup-verify`（5 张强引用对象表 100% 覆盖校验）；纯 Bash `deploy/scripts/docfabric-backup.sh`（`compose`/`direct` 双模式、`backup`/`verify`/`restore --confirm-destructive`、零密钥 manifest）与 `deploy/BACKUP-RESTORE.md`；用户态 `docfabric` CLI 保持零 DB/S3 凭证边界。
6. **全闭环真实隔离栈验收与收口（`P8-T040`）**：
   - 新增 [`scripts/p8-t040-observability-ops-e2e.mjs`](../../../scripts/p8-t040-observability-ops-e2e.mjs)，默认完整构建并覆盖 Spec §7 Module A～D，自动清理容器/卷/临时目录；连续 **2 轮 exit 0**，每轮 **31 passes / 0 unverified / 0 pageerror / 0 console error**，1440×900 与 390×844 共 10 个采样 axe critical/serious 全为 `0`，Active Publication 快照全程零漂移。
   - `0018→0019` 升级（重放两次）验证：136 表 / 45 触发器、历史数据零丢失、`ON DELETE SET NULL` 不违 CHECK、`history_cleanup` 无 FK 错误且保留审计元数据。
   - 三进程 `/metrics` 默认关闭/主端口无 `/metrics`/独立端口 401/200/低基数/15s 缓存全部实测通过。
   - 审计/DLQ/Webhook API + Playwright 浏览器闭环、CSV 公式转义、10,001+ 422、真实 Worker 重放消费/重投、部分成功筛选保留、discard 后不认领、权限 403/404 全部通过。
   - 真实灾备演练：`backup → verify --online-db → 彻底清空 PG/RustFS/Meilisearch → restore --confirm-destructive → 5 张对象表哈希与对象字节一致 → 双索引物理隔离与搜索结果准确`。
   - 根级 10 项门禁全部 exit `0`（`core:integration` **330/330** 零豁免 / 4468 响应；`validate-contracts`、`db:smoke`、`db:constraints`、`worker:smoke`、`lint`、`test`、`build` 全绿）。

---

## 2. 关键代码、契约与证据锚点

| 锚点                                                                                                                                                                                                                                                                                                                                                                                                              | 说明                                                                                |
| :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :---------------------------------------------------------------------------------- |
| [`docs/adr/ADR-080-observability-audit-dlq-and-backup-ops.md`](../../adr/ADR-080-observability-audit-dlq-and-backup-ops.md) · [`docs/design/observability-and-production-ops-spec.md`](../../design/observability-and-production-ops-spec.md) · [`docs/plans/observability-and-production-ops-plan.md`](../../plans/observability-and-production-ops-plan.md)                                                     | `v1.2-A` 架构决策、规格与计划（已实施并验收）                                       |
| [`docs/issues/evidence/P8-T040.md`](../evidence/P8-T040.md) · [`P8-T040-report.json`](../evidence/P8-T040-report.json) · [`scripts/p8-t040-observability-ops-e2e.mjs`](../../../scripts/p8-t040-observability-ops-e2e.mjs)                                                                                                                                                                                        | 全闭环验收证据、机读报告与可重复执行隔离栈脚本                                      |
| [`api/openapi.yaml`](../../../api/openapi.yaml)（`0.107.0`, 330 操作） · [`backend/migrations/0019_observability_audit_dlq.sql`](../../../backend/migrations/0019_observability_audit_dlq.sql) · [`backend/migrations/manifest.json`](../../../backend/migrations/manifest.json)                                                                                                                                  | 正式契约与迁移基线（19 迁移 / 136 表 / 45 `z_core_change`；历史 `0001..0018` 不改） |
| [`backend/internal/observability/`](../../../backend/internal/observability/) · [`backend/internal/server/metrics.go`](../../../backend/internal/server/metrics.go) · [`backend/internal/worker/metrics.go`](../../../backend/internal/worker/metrics.go) · [`apps/site-renderer/src/lib/metrics.ts`](../../../apps/site-renderer/src/lib/metrics.ts) · [`deploy/observability/`](../../../deploy/observability/) | 三进程指标、低基数约束、15s 缓存、看板/告警与安全接入                               |
| [`backend/internal/core/audit_logs.go`](../../../backend/internal/core/audit_logs.go) · [`outbox_dlq.go`](../../../backend/internal/core/outbox_dlq.go) · [`webhook_deliveries.go`](../../../backend/internal/core/webhook_deliveries.go) · [`ops_common.go`](../../../backend/internal/core/ops_common.go)                                                                                                       | 审计查询/导出、DLQ 分类重放/核销、Webhook 原地重放与幂等租约                        |
| [`apps/admin-web/src/components/audit/`](../../../apps/admin-web/src/components/audit/) · [`ops/`](../../../apps/admin-web/src/components/ops/) · [`notifications/`](../../../apps/admin-web/src/components/notifications/) · [`services/auditLogService.ts`](../../../apps/admin-web/src/services/auditLogService.ts) · [`outboxDlqService.ts`](../../../apps/admin-web/src/services/outboxDlqService.ts)        | 管理台审计/DLQ/Webhook 重放 UI 与服务层                                             |
| [`backend/internal/storage/client.go`](../../../backend/internal/storage/client.go) · [`backend/internal/worker/ops_backup.go`](../../../backend/internal/worker/ops_backup.go) · [`ops_commands.go`](../../../backend/internal/worker/ops_commands.go) · [`deploy/scripts/docfabric-backup.sh`](../../../deploy/scripts/docfabric-backup.sh) · [`deploy/BACKUP-RESTORE.md`](../../../deploy/BACKUP-RESTORE.md)   | 三件套对象列举/备份/恢复/校验与宿主机灾备编排                                       |
| [`docs/issues/phase-8/README.md#p8-e11`](../phase-8/README.md#p8-e11) · [`docs/issues/registry.json`](../registry.json) · [`STATUS.md`](../../../STATUS.md) · [`docs/plans/ROADMAP.md`](../../plans/ROADMAP.md)                                                                                                                                                                                                   | 收口后的权威状态源与路线图（`P8-E11` 6/6 Done；下一优先 `v1.2-B` 未立项）           |

---

## 3. 非目标与不可破坏边界

- 不重开历史 `P0-EXIT`～`P8-EXIT` 门禁结论；不修改历史迁移 `0001..0018`。
- `v1.2-A` 批次已收口，不再向该批次追加功能；`v1.2-A` 分支改动保留在工作区待用户审阅/授权，未经授权不 push、不合 main、不打 tag、不部署/发布。
- 下一优先批次 **`v1.2-B` 企业身份与细粒度安全** 尚未立项：不得直接按 ROADMAP 规划自行标记 `Ready`/开工，须先由用户确认范围、冻结新 ADR/Spec/Plan 并在 `registry.json` 登记 Issue（Phase 8 扩展或新 Phase 归属须与用户确认）。
- 严守既有产品与安全边界：
  - 不新增第 5 类组织/项目角色；`space_nodes.folder` 不产生 ACL 继承、不与 Site 导航强耦合；
  - Scoped API Token / 会话撤销 / OIDC Team 映射须遵守权限即时生效与最小权限，撤权立即生效且不得泄露跨组织存在性；
  - 编校批准与线上发布分离；任何 AI/自动化流程不得绕过人工审阅激活线上站点；
  - 审计补录范围克制并禁止正文/密钥/URL/收件人/Token/Cookie 泄露；
  - 零新增重基础设施（不引入 Kafka/Redis）；历史迁移字节冻结；不把 Git/PR/CI 引入核心业务概念。
- `P8-T040` 验收已如实记录未验证项：非 Chromium 浏览器、真实外部 OIDC IdP/公网 TLS/云 S3、`promtool`（本机缺失）、本机 `:8080`/`:4321` 占用改随机主端口验证。

---

## 4. 可直接复制使用的下一会话启动提示词

```text
请对 DocFabric 阶段 1 下一优先批次「v1.2-B 企业身份与细粒度安全」执行立项规划（当前尚未立项，未经我确认范围前不要写实现代码、不要修改历史门禁或发布）。

开始前按 docs/README.md 分层加载：
- AGENTS.md
- docs/issues/registry.json（确认 P8-E11 / v1.2-A 的 P8-T035～P8-T040 均已 Done / self_review_passed 自审，当前无 In Progress 任务）
- docs/issues/handoffs/P8-E11-closeout-next-session.md
- docs/issues/evidence/P8-T040.md 与 P8-T040-report.json
- docs/plans/ROADMAP.md 阶段 1（C → A → B → D）与 v1.2-B 行
- docs/adr/README.md 与 docs/adr/ADR-080-observability-audit-dlq-and-backup-ops.md、docs/design/observability-and-production-ops-spec.md、docs/plans/observability-and-production-ops-plan.md（参考已完成批次的 ADR/Spec/Plan 与收口结构）
- .agents/skills/release/SKILL.md（发布口径与已知坑，仅作边界了解，不执行发布）

背景与边界：
- 当前分支 codex/v1.2a-observability-ops（基于 main@dadd0100 / v1.0.12-beta.5），工作区保留 P8-T035～P8-T040 的未提交改动（未 push、未合并 main、未打 tag、未发布）；保留工作区已有修改，不 reset、不覆盖他人工作。当前正式基线为 OpenAPI 0.107.0 / Core Events 44 kinds·121 operations / 迁移 0019（19 迁移 / 136 表 / 45 z_core_change）。
- v1.2-B 目标（待与我逐项确认后冻结）：企业身份与细粒度安全，包括 OIDC Groups Claim → Team 自动同步与映射规则（不新增第 5 类角色）；活跃会话查看与强制撤销（本人自查 + 组织管理员撤销）；Scoped API Token（限定 projectIds/siteIds/工具白名单 + 过期前 Webhook 告警）；可选访客临时预览链接（过期时间与撤销）或受限站 IP 白名单；按需补齐 docfabric CLI macOS/Windows 代码签名；补齐 v1.2-A 留归本批次的组织成员/团队/OIDC/API Token/登录审计补录。
- 约束：先立 ADR 明确 Scoped Token 匹配矩阵、撤权即时生效语义与审计边界；不新增第 5 类角色；不引入新重基础设施；保护密钥/正文/跨组织存在性不泄露；人工审阅与发布分离不可绕过；历史迁移 0001..0019 不改字节；未经授权不 push/合并/打 tag/部署/发布。
- 交付物：与我确认范围后产出一份 v1.2-B 的 ADR + Spec + Plan、在 registry.json 与对应 phase/README.md 登记 Epic/Issue（初始保持 Planned/Ready），并生成第一项任务的 handoff 与可直接复制的启动提示词；本会话不自动开工实现。
```

# Phase 8 — Governance & Analytics

[总入口](../README.md) · [注册表](../registry.json) · [依赖](../DEPENDENCIES.md) · [设计覆盖](../TRACEABILITY.md)

本阶段本地退出涵盖 6 个 Issue，归为 2 个 Epic；另有 Phase 8 退出后扩展 P8-E03（P8-T008 治理定位行内高亮，已于 2026-11-21 Done / self_review_passed（自审），不重开 P8-EXIT 判定）。P8-T001、P8-T002、P8-T003 已于 2026-11-15 Done / self_review_passed（自审，非独立审查）；P8-T003 交付项目治理 Dashboard、过滤清单、详情与发起复核入口。P8-T004 已于 2026-11-15 Done / self_review_passed（自审，非独立审查）：读者 PV/UV、有帮助投票、90 天原始明细、长期日聚合、Worker 调度与保留期命令；管理端 Analytics 读取 API/看板归 P8-T005。P8-T005 已于 2026-11-15 Done / self_review_passed（自审），交付访问分析读取与真实看板。P8-T006 已完成隔离联调与 [V1 运行证据汇总](../evidence/P8-T006.md)，状态 Done / self_review_passed（自审）。P8-EXIT 已 Done / self_review_passed（自审），[V1 发布就绪复判 r2](../evidence/P8-EXIT-release-readiness-r2.md) 已 Done / self_review_passed（自审），候选未就绪。[上轮复核](../evidence/P8-EXIT-release-readiness.md) 作为历史候选证据。状态始终以注册表为准。

## P8-E01

Content Governance

- [P8-T001 — 负责人、复审日期与过期规则](P8-T001.md)
- [P8-T002 — 坏链与依赖健康检测](P8-T002.md)
- [P8-T003 — 治理列表、详情与发起复核](P8-T003.md)

## P8-E02

Analytics & V1 Evidence

- [P8-T004 — 访问/反馈事件与保留期](P8-T004.md)
- [P8-T005 — Analytics 展示与统计一致性](P8-T005.md)
- [P8-T006 — 治理/分析联调与完整 V1 证据汇总](P8-T006.md)
- [P8-T007 — V1 发布阻塞：恢复干净 CI 与根检查](P8-T007.md)（阶段退出后整改）

## P8-E03

治理定位行内高亮（Phase 8 退出后扩展，2026-11-21 登记）

- [P8-T008 — 治理「定位」行内高亮链接文本](P8-T008.md)

## P8-E04

Wave 0：致命止血（安全红线、排他锁、Worker 死锁、OOM 与未提交改动收敛，Phase 8 退出后全系统整改，2026-12-12 完成并自审收口，不重开 `P8-EXIT` 本地退出判定，于 `P8-T026` 复判 V1 发布就绪；见 [全系统整改计划](../../plans/system-audit-remediation-plan.md)）。

- [P8-T009 — Wave 0 安全红线：受限站 OIDC 防泄露越权、Mermaid SVG 净化、RAG 限流防绕过与 CLI 防注入](P8-T009.md)（Done / [证据](../evidence/P8-T009.md)）
- [P8-T010 — Wave 0 后端止血：组织锁降 FOR SHARE、连接池/Server 加固、Transfer 翻页/导出修补与工作区 backend/ diff 吸收](P8-T010.md)（Done / [证据](../evidence/P8-T010.md)）
- [P8-T011 — Wave 0 Worker 止血：消除自死锁、Webhook 锁泄露、AI Watchdog 误杀、Meili Settings 缓存与清理顺序](P8-T011.md)（Done / [证据](../evidence/P8-T011.md)）
- [P8-T012 — Wave 0 读者与前端止血：site-renderer 双缓存 OOM、publication_public 读盘与 admin-web 未提交 diff 纠偏吸收](P8-T012.md)（Done / [证据](../evidence/P8-T012.md)）

## P8-E05

Wave 1：OpenAPI 0.99.0～0.100.0 契约演进、核心索引、17 张快照表重构与后端高频读 / 事务外对象 I/O 收口（2026-12-12 立项并全部完成）。

- [P8-T013 — 契约与迁移演进：数据库 0007 缺失索引/投影列与 OpenAPI 0.99.0 计数/筛选/摘要增强](P8-T013.md)（Done / [证据](../evidence/P8-T013.md)）
- [P8-T014 — 废除 17 张 *_list_snapshots 全量快照复制表，迁为 SQL 权限下推与无状态 Keyset 分页](P8-T014.md)（Done / [证据](../evidence/P8-T014.md)；17 张表已停用但未物理删除）
- [P8-T015 — 消除后端高频 N+1 SQL、将全部 S3 I/O 移出 DB 事务并支持 GET 304 与不可变缓存](P8-T015.md)（Done / [证据](../evidence/P8-T015.md)；OpenAPI `0.100.0`，[ADR-074](../../adr/ADR-074-conditional-get-and-out-of-transaction-object-io.md)；MCP 写工具上传与 Worker 进程内的对象 I/O 仍在事务内，归 Wave 4）

## P8-E06

Wave 2：`admin-web` 数据层重构、消灭全量拉取/N+1/截断与轮询/SSE/泄漏修复（2026-12-12 立项）。

- [P8-T016 — admin-web http.ts 共享缓存/去重、14 Service 全量 AbortSignal 与侧栏/总览 counts 接入](P8-T016.md)（Done / [证据](../evidence/P8-T016.md)）
- [P8-T017 — 列表/选择器真服务端分页与 300ms 防抖、消灭 listAll/4N 风暴与 18+ 处 limit=100 静默截断](P8-T017.md)（Done / [证据](../evidence/P8-T017.md)；真栈请求时间线由 `P8-T026` 复核）
- [P8-T018 — 8 处轮询统一收口、SSE 异常断流修复、AssetViewer Blob URL 泄漏与 20+ 处静默吞错治理](P8-T018.md)（Done / [证据](../evidence/P8-T018.md)；浏览器生命周期由 `P8-T026` 复核）

## P8-E07

Wave 3：编辑器/Diff/`site-renderer` 热路径优化与首屏打包瘦身（2026-12-12 立项）。

- [P8-T019 — 编辑器、kdoc-editor、kdoc-diff 与 kdoc-renderer 击键/对齐/解析热路径优化](P8-T019.md)（Done / [证据](../evidence/P8-T019.md)；浏览器帧耗由 `P8-T026` 复核）
- [P8-T020 — site-renderer ManifestIndex 预索引、前置 304、单导航树、按需 .md/payload 与 apiRef 对称修复](P8-T020.md)（Done / [证据](../evidence/P8-T020.md)）
- [P8-T021 — admin-web 路由懒加载拆包、Fixture 动态剥离、18/18 DataTable memo 生效与树/表虚拟滚动](P8-T021.md)（Done / [证据](../evidence/P8-T021.md)；首屏 338.9KB raw / 107.8KB gzip）

## P8-E08

Wave 4：Worker、Analytics、Storage、Search 与 AI 规模化加固（2026-12-12 立项）。

- [P8-T022 — Analytics 增量重算/分批写入与 30+ 幂等/会话/Outbox/Tombstone 历史表定期清理](P8-T022.md)（Done / [证据](../evidence/P8-T022.md)；迁移 `0008`）
- [P8-T023 — 流式 Storage/Transfer、Meili 批写入与 Hybrid 召回修复、AI 翻译合批、Fencing Token 与 SSRF Transport 复用](P8-T023.md)（Done / [证据](../evidence/P8-T023.md)；迁移 `0009`）

## P8-E09

Wave 5：巨型组件拆分、工程/基线收口与大规模压力验收复判（2026-12-12 立项）。

- [P8-T024 — 前 6 大巨型单体组件拆分、三套 Markdown 序列化器收口、空壳包处置与旧 Hash/硬编码清理](P8-T024.md)（Done / [证据](../evidence/P8-T024.md)）
- [P8-T025 — CLI/MCP 工具名与版本对齐、tx.Exec/JSON 吞错清理、site-entrypoint 事务化与基线文档同步](P8-T025.md)（Done / [证据](../evidence/P8-T025.md)）
- [P8-T026 — 大数据集（1,000+ 文档 / 50 空间 / 高并发）真实隔离全栈压力验收、10/10 根级门禁与 V1 发布就绪复判](P8-T026.md)（Done / `self_review_passed`（自审）· [证据](../evidence/P8-T026.md)；两轮各 `19` checks / `0` fail / `0` unverified / `0` pageerror / axe `0`，根门禁 `10/10`；V1 复判 `not_ready`，仅余 P8-EXIT r2 两项残余未关闭）
- [P8-T027 — 独立评审遗留项处置：升级迁移锁窗口、锁序与契约澄清、验收加固与修复后独立复审](P8-T027.md)（Done / `self_review_passed`（自审）· [证据](../evidence/P8-T027.md)；迁移 `0007` 实测、锁序统一与并发矩阵、OpenAPI `0.101.0` `includeBody`、`RowsAffected` Fencing）
- [P8-T028 — 治理与验收遗留收口：认证域锁序、清理与检索 P1、T026 出口指标实测与工程收尾](P8-T028.md)（Done / `self_review_passed`（自审）· [证据](../evidence/P8-T028.md)；迁移 `0010`、认证域 5 死锁环修复、Worker 清理/Fencing/AI 计费、Core 检索/RAG 限流、UI/Renderer 收口、50MB/Analytics/RAG/`demo=fixture` 实测与 `console:embed`）

## P8-E10

高并发多文档草稿编辑优化（Phase 8 退出后扩展，2026-12-18 登记，不重开 `P8-EXIT` 历史判定；triage: `ready-for-agent`；见 [高并发多文档草稿编辑优化规格](../../design/high-concurrency-draft-editing-spec.md)）。由总览父任务 `P8-T029` 拆解为 5 个垂直子切片（`P8-T030` 与 `P8-T031` 无前置阻塞，可并行立即开工）：

- [P8-T029 — 高并发多文档草稿编辑优化（百人～千人并发编辑不同文档）](P8-T029.md)（总览父任务 · Done / `self_review_passed`（自审）· [证据](../evidence/P8-T029.md)；P0～P3 子票与全栈压测门禁全部收口）
- [P8-T030 — P0：前端停笔防抖、平滑切页与单往返令牌同步](P8-T030.md)（Done / `self_review_passed`（自审）· [证据](../evidence/P8-T030.md)；OpenAPI `0.104.0` 可选强 ETag 响应头、单往返令牌同步、请求 gzip 压缩解压、2.8s/20s 停笔防抖、基线短路与平滑切页）
- [P8-T031 — P1：Worker 管理端搜索微批合并与 AI Chunk 延迟解耦](P8-T031.md)（Done / `self_review_passed`（自审）· [证据](../evidence/P8-T031.md)；Outbox `FOR UPDATE SKIP LOCKED` 批量认领与 500ms 微批合并、Meili 事务外批量写入及双端零污染隔离、迁移 `0012` `admin_chunk_projection_queue` 45s/5m 延迟静默窗口与非阻塞独立重试，并已解锁 [P8-T033](P8-T033.md)）
- [P8-T032 — P2：Core 保存事务瘦身、摘要列/轻触发器与 ADR-015 §7 去双写](P8-T032.md)（Done / `self_review_passed`（自审）· [证据](../evidence/P8-T032.md)；[ADR-015](../../adr/ADR-015-working-copy-save.md) §7 显式修订、迁移 `0013` `body_sha256`/O(1) `has_unapproved_changes`/增量引用同步与 `fillfactor=75`、事务外纯 CPU 校验/单次遍历、纯正文去双写与接缝 2 并发 ACL 交错矩阵）
- [P8-T033 — P3：无状态多副本、PgBouncer 事务池化与快慢 Worker 角色隔离](P8-T033.md)（Done / `self_review_passed`（自审）· [证据](../evidence/P8-T033.md)；Core 连接池与 PgBouncer `transaction` 协议兼容、`DOCFABRIC_WORKER_ROLES` 快慢角色拆分、Reader Chunk 延迟移交、`compose.scale.yaml` / 分区与只读副本运维基线，及双副本 Core + PgBouncer + 快慢 Worker 容器冒烟实测；已解锁 [P8-T034](P8-T034.md)）
- [P8-T034 — 全栈压测门禁：100 / 500 / 1,000 并发编辑真实隔离全栈压测与锁拐点裁定](P8-T034.md)（Done / `self_review_passed`（自审）· [证据](../evidence/P8-T034.md) · [机读报告](../evidence/P8-T034-report.json)；连续两轮 100/500/1,000 并发真实全栈压测 84/84 checks 通过，1,000 并发 `MultiXact*` 等待恒 0、零 40P01，父级 `FOR SHARE` 锁裁定无需改锁/不新立 ADR）

## P8-E11

可观测性与企业生产运维（`v1.2-A`，Phase 8 退出后扩展，2026-12-20 经用户拍板全部 7 项决策并完成立项，不重开 `P8-EXIT` 历史判定；分支 `codex/v1.2a-observability-ops`、基线 `main@dadd0100` / `v1.0.12-beta.5`）。详见 [ADR-080](../../adr/ADR-080-observability-audit-dlq-and-backup-ops.md) · [功能规格](../../design/observability-and-production-ops-spec.md) · [实施计划](../../plans/observability-and-production-ops-plan.md)。`P8-T035` 已收口 **Done / `self_review_passed`（自审）** 并冻结 OpenAPI `0.107.0`（330 操作）与迁移 `0019`；`P8-T036` 已收口 **Done / `self_review_passed`（自审）**（三进程默认关闭隔离 `/metrics`、Prometheus 客户端与低基数指标、Renderer 纯 TS Exposition 0.0.4、Grafana 看板与告警模板）；`P8-T037` 已收口 **Done / `self_review_passed`（自审）**（审计查询/CSV·JSON 流式导出、Outbox DLQ 分类重放/核销、Webhook 投递原地重放后端及 `history_cleanup`/Outbox Claim 修复，330/330 集成与 worker smoke 全绿）；`P8-T038` 已收口 **Done / `self_review_passed`（自审）**（管理台审计日志、后台队列 DLQ 与 Webhook 投递重放 UI）；`P8-T039` 已收口 **Done / `self_review_passed`（自审）**（`storage.ListObjectsV2`、`docfabric-worker` 4 运维子命令、`deploy/scripts/docfabric-backup.sh` 与 `deploy/BACKUP-RESTORE.md`）；`P8-T040` 已收口 **Done / `self_review_passed`（自审）**（全闭环真实隔离栈验收、`0018→0019` 升级、真实灾备恢复演练与 10 项根门禁；[证据](../evidence/P8-T040.md) · [机读报告](../evidence/P8-T040-report.json)）。`P8-E11` 全部 6 项已完成并生成 [P8-E11 收口交接](../handoffs/P8-E11-closeout-next-session.md)，指向下一优先批次 **`v1.2-B` 企业身份与细粒度安全**（尚未立项，待用户调度）。

- [P8-T035 — 契约与迁移底座：OpenAPI `0.107.0` 与迁移 `0019_observability_audit_dlq.sql`](P8-T035.md)（Done / `self_review_passed`（自审）· [证据](../evidence/P8-T035.md)）
- [P8-T036 — 三进程 Prometheus `/metrics` 隔离端点与 Grafana 看板/告警模板](P8-T036.md)（Done / `self_review_passed`（自审）· [证据](../evidence/P8-T036.md)）
- [P8-T037 — 审计日志查询与流式导出、Outbox DLQ 与 Webhook 重放后端及清理修复](P8-T037.md)（Done / `self_review_passed`（自审）· [证据](../evidence/P8-T037.md)）
- [P8-T038 — 管理台「审计日志」「后台队列（Outbox DLQ）」与 Webhook 投递重放 UI](P8-T038.md)（Done / `self_review_passed`（自审）· [证据](../evidence/P8-T038.md)）
- [P8-T039 — PostgreSQL + RustFS + Meilisearch 三件套一致性备份、校验与恢复工具](P8-T039.md)（Done / `self_review_passed`（自审）· [证据](../evidence/P8-T039.md)）
- [P8-T040 — `P8-E11` 全闭环真实隔离栈验收、`0018→0019` 升级与恢复演练及批次收口](P8-T040.md)（Done / `self_review_passed`（自审）· [证据](../evidence/P8-T040.md) · [机读报告](../evidence/P8-T040-report.json)）

## Exit

[P8-EXIT](../GATES.md#p8-exit) 汇总本阶段联合验收，Issue Done 不自动等于 Gate Done。

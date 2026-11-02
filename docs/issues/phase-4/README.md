# Phase 4 — Search

[总入口](../README.md) · [注册表](../registry.json) · [依赖](../DEPENDENCIES.md) · [设计覆盖](../TRACEABILITY.md)

本阶段 8 个 Issue，归为 2 个 Epic。进入阶段前逐个细化，不按此目录自动批量执行。状态始终以注册表为准。

## 执行记录

2026-10-31：P4-T001 管理/读者搜索隔离契约 **Done / self_review_passed（自审，非独立审查）**，共享分支 `codex/phase-4-search`（自 `ff59180` 开工），Owner Lead (deepseek-v4.1-flash)。合同先行交付：新 ADR-030 与 `packages/search-projection-schema/`（`manifest.json` 隔离元数据 + `admin-document.schema.json` + `reader-document.schema.json` + 13 条共享用例），校验器 `scripts/search-projection-contract.mjs` 接入根 `validate-contracts`/`test`/lint/format。三类隔离不变量成为可执行断言：跨投影文档互拒（`projection` 精确判别）、Core 31 个事件 kind 全量分类且两侧触发集互斥（读者仅激活/回滚/停用，候选快照/构建/预览永不进入检索）、重建表清单与冻结迁移比对且两侧 `neverReads` 交叉互斥。权限只在查询期解析（授权事件归 `permission` 而非 `trigger`，陈旧索引永不授权），浏览器禁直连由扫描 `apps/`、`packages/` 保证。OpenAPI **0.24.0 / 89 操作 / 57 路径**、迁移 **26 份 / 71 表**、事件 **31 来源 / 40 写操作** 全部不变；本项不交付索引写入、查询 API/页面、指标或重建矩阵，这些仍属 P4-T002～T008。证据 [P4-T001](../evidence/P4-T001.md)、[台账](../evidence/P4-T001-commands.json)、[自审](../evidence/P4-T001-review.md)；下一候选仅准备 [P4-T002 提示词](../handoffs/P4-T002-next-session.md)，未启动。Phase 4 **1/8 Done**。提交仅本地，未 push/merge/deploy，P4-EXIT 未放行。

2026-11-02：P4-T002 管理端内容投影与权限 **Done / self_review_passed（自审，非独立审查）**，共享分支 `codex/phase-4-search`（自 `f095d7b` 开工），Owner Lead (glm-5.3 / deepseek-v4.1-flash)。管理索引 `docfabric_admin_v1` 由真实 Worker 消费者 `admin-search-projection-v1` 事件驱动写入：9 个管理 trigger kind 按 manifest 允许的 operation 重投影，四编校态与精确审批指针取自 WorkingCopy 真源，`permission`/`irrelevant` 类事件确认但不重索引（权限只在查询期解析）。新增迁移 **0027**（`search_projection_inbox`，幂等收件箱，与 `publication_build_inbox` 同型无 outbox 外键）与 `cmd/admin-search-rebuild`（按 `projectId` 全量重算并删除无真源的陈旧键）。真实运行发现 Meilisearch 主键值不允许冒号，按 handoff 授权的 additive 路径新增**可选** `indexId` 引擎键（`documentKey` 逻辑身份字节不变，历史 fixture 逐字节保留，`cases.json` 15 条），Go/Node 双端共用同一派生校验。OpenAPI **0.24.0 / 89 操作 / 57 路径**、事件 **31/40**、既有 26 份迁移全部不变；查询 API/页面（P4-T003）、读者侧（P4-T004/T005）仍未交付。证据 [P4-T002](../evidence/P4-T002.md)、[台账](../evidence/P4-T002-commands.json)、[自审](../evidence/P4-T002-review.md)、固定审计 `P4-T002-audit.mjs` exit 0；真实集成 `scripts/admin-search-core.mjs` exit 0（PostgreSQL + RustFS + Meilisearch v1.55.0 + Core + Worker）。Phase 4 **2/8 Done**。提交仅本地，未 push/merge/deploy，P4-EXIT 未放行。

## P4-E01

Isolated Search Projections

- [P4-T001 — 管理/读者搜索隔离契约](P4-T001.md)
- [P4-T002 — 管理端内容投影与权限](P4-T002.md)
- [P4-T003 — 管理端搜索 API 与页面](P4-T003.md)
- [P4-T004 — 读者 Publication 索引与切换](P4-T004.md)

## P4-E02

Queries, Metrics & Acceptance

- [P4-T005 — 读者搜索 API 与界面](P4-T005.md)
- [P4-T006 — 基础搜索指标](P4-T006.md)
- [P4-T007 — 索引重建、事件重试与授权变更](P4-T007.md)
- [P4-T008 — 首个文档闭环与搜索联合验收](P4-T008.md)

## Exit

[P4-EXIT](../GATES.md#p4-exit) 汇总本阶段联合验收，Issue Done 不自动等于 Gate Done。

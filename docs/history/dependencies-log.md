# DEPENDENCIES.md 历史日志（归档）

> 2026-11-19 文档重组时从 docs/issues/DEPENDENCIES.md 拆出的顶部日志段与旧“当前入口”叙述。依赖权威来源始终是 [registry.json](../issues/registry.json)，本文件仅作历史记录，不再追加。

## 一、顶部状态日志（原文件第 1～9 行）

2026-11-09：**P7-T008/P7-T009 Done / self_review_passed（自审，非独立审查）**。控制台改为邮箱+密码（可选组织 OIDC）登录并使用 Organization-scoped `docfabric_session` cookie，删除手工 API 地址 + Bearer + Organization ID 连接模式；组织管理员可创建本地账号、编辑资料、重置密码、停用/启用；组织范围 API 令牌供第三方 Bearer 集成。OpenAPI 0.47.0 / 150 操作 / 449 cases / 1069 protocol / 37 迁移 / 101 表；`core:integration` 2539 响应 / 150 操作覆盖 / 1026 事件；管理端 416 单元测试与 `P7-T008-ui-check.mjs` PASS。P7-EXIT 原 T001–T007 判定不重开；Phase 8 未启动；未 push/merge/deploy。证据 [P7-T008](../issues/evidence/P7-T008.md)、[P7-T009](../issues/evidence/P7-T009.md)。以下为历史记录，实时状态以 [registry.json](../issues/registry.json) 为准。

2026-11-09：**P7-T007 Done / self_review_passed（自审）；P7-EXIT r2 复判 Done / self_review_passed（自审，非独立审查）**。官方 `createSitePublication` 现接受 `public|restricted` 并写入实际 manifest access；Publication V1 方案 A 允许无 policy 的 restricted（policy 仅可选 metadata、不授权）；OpenAPI 0.46.0 将 `RollbackPolicy.access.mode` 扩为 `[public, restricted]`。restricted Publication 由官方路径 + 真实 Worker 构建/激活，联合脚本 274 次合同校验交换、A–E 全 PASS；`core:integration` 2478 响应 / 141 操作 / 1026 事件 / 93 manifest。契约现为 0.46.0 / 141 操作 / 421 cases / 1016 protocol / 36 迁移 / 99 表；Phase 8 未启动，未 push/merge/deploy。证据 [P7-T007](../issues/evidence/P7-T007.md)、[P7-EXIT-r2](../issues/evidence/P7-EXIT-r2.md)。以下为历史记录，实时状态以 [registry.json](../issues/registry.json) 为准。

2026-11-09：**P7-EXIT 已执行并判定 Blocked / blocked_pending_decision**（自审，非独立审查）。标准 1/3 Pass，标准 2 仅读者运行期 Pass；两项契约/实现缺口阻断 Gate Done：① 官方 API 仍拒绝 restricted 快照并硬编码 manifest `site.access.mode=public`，ADR-022 将 restricted policy 契约归 Phase 7，Publication V1 要求 `policyId/revision` 但未定义，P7-T006 的 SQL 合成 restricted 行（无 policy）不符合 Publication V1；② `RollbackPolicy.access.mode` 仍只接受 `public`，restricted comparison 无法通过现行 Schema。需用户明确授权后另立修复任务并重跑 Gate；Phase 8 未启动。以下为历史记录，实时状态以 [registry.json](../issues/registry.json) 为准。

2026-11-09：状态核对：Phase 6 已全部 Done（P6-T001～P6-T007 与 P6-EXIT 均为 Done / self_review_passed，自审；P6-EXIT 已进入 `main@5511229`）。Phase 7 在本地 `codex/phase-7-internal-knowledge-access` 上进行：P7-T001～P7-T006 已 Done / self_review_passed（自审），P7-EXIT 已判定为 Blocked / blocked_pending_decision；Phase 7 交付未 push/merge/deploy。实时状态以 [registry.json](../issues/registry.json) 为准。

2026-10-29：P3-T009 已完成实现/验收/单独自审，Done/self_review_passed；Phase3 10/14 Done。P3-T010 为下一候选，仅准备交接，未启动；依赖不变，P3-EXIT未放行。

## 二、“当前入口”历史叙述与任务包期入口清单（原文件第 17～37 行）

2026-11-12：Project 素材库重构 [P2-E12](../issues/phase-2/README.md#p2-e12) 中 [P2-T036](../issues/phase-2/P2-T036.md)～[P2-T039](../issues/phase-2/P2-T039.md) 已 Done / self_review_passed（自审）；[P2-T040](../issues/phase-2/P2-T040.md) 仍为 Planned。查询、版本元数据与预览、管理端与选择器、一级文件夹与批量移动均已交付，下一候选 [P2-T040](../issues/phase-2/P2-T040.md) 的前置 P2-T039 已满足，实施前按 [交接](../issues/handoffs/P2-T040-next-session.md) 核对证据和现场基线。

2026-11-09：P7-T006（身份/授权/访问联合验收）Done / self_review_passed（自审，非独立审查），零契约变更；记录两项待 P7-EXIT 评估的契约/实现缺口（restricted 快照门、restricted comparison policy schema）。P7-EXIT 已执行并判定 **Blocked / blocked_pending_decision**（两项缺口均阻断，需授权修复后复判）；Phase 8 未启动。以下为历史入口记录，实时状态以注册表为准。

2026-10-31：P4-T001 已 Done / self_review_passed（自审，非独立审查；Owner Lead (deepseek-v4.1-flash)，基线 `ff59180`）——管理/读者搜索隔离契约，合同先行交付：ADR-030 + `packages/search-projection-schema`（两份封闭文档 Schema、隔离 manifest、13 条共享用例）+ `scripts/search-projection-contract.mjs` 接入根 `validate-contracts`/`test`/lint。OpenAPI 0.24.0 / 89 操作 / 57 路径、迁移 26 份 / 71 表、事件 31 来源 / 40 写操作均不变；本项不交付索引、查询 API/页面、指标或重建矩阵。P4-T001 依赖按实际范围登记为 P1-EXIT + P3-EXIT（读者侧 Active Publication 语义来自 P3-EXIT）。下一候选 P4-T002 仅准备交接，未启动。以下说明为历史背景，实时状态以注册表为准。

2026-10-29：P3-T010 已 Done / self_review_passed（自审，非独立审查；Owner ZCode (GLM-5.3)，基线 `50beb73`，候选 `0440395`）——公开 Help Center 与文档阅读，OpenAPI 0.22.0 / 87 操作 / 56 路径。T012/T013 的 T010 依赖即满足；下一候选 T012 仅交接，未启动。以下说明为历史背景，实时状态以注册表为准。

2026-10-28：按 T008 专用交接执行 P3-T008，直接依赖 P2-EXIT/T006/T007/T011 的 Done 证据已核对。规格完成执行细化；实时状态以 registry 为准。P3-T009/P3-T010 仅作为后续候选，不自动执行。

2026-10-27：P3-T011 已认领执行（Owner ZCode (GLM-5.3-Flash)，基线 `b1c6b78`）——公开访问与 Audience 风险确认，OpenAPI 0.19.0 / 78 操作，迁移 0023（23 份 / 62 表）。完成后 T008 的全部依赖（T006、T007、T011）即满足。以下初始 Ready 说明为任务包创建时的历史背景，实时状态以注册表为准。

2026-10-27：P3-T007 已 Done / self_review_passed；下一候选为 P3-T011（依赖 P2-EXIT/T001/T002 已完成，仍须逐项授权与 execution 细化）。P3-T008 尚依赖 Planned 的 T011，不能提前开工。以下初始 Ready 说明为任务包创建时的历史背景，实时状态以注册表为准。

- 初始 Ready：[P0-T001](../issues/phase-0/P0-T001.md)。其余 Issue 均 Planned，Phase 9 Epic Deferred。
- Phase 0：21 项 execution 规格；完成依赖并复核后逐项开放，不能整批标 Ready。
- Phase 1：12 项较详细规格，全部等待 [P0-EXIT](../issues/GATES.md#p0-exit) 及各自直接依赖。
- Phase 2～8：outline 必须先细化再开放。P2-T001 可在 P0-EXIT 后使用 fixture 开发 Adapter；其余 Phase 2 项等待对应 Core 交付/门禁。
- 管理搜索契约/投影/页面（P4-T001～003）依赖 P1-EXIT，可先于公开发布推进；读者搜索依赖 P3-EXIT。P4-T001 同时承载两侧隔离契约，故按其实际范围登记 P1-EXIT + P3-EXIT。
- Phase 5、6、7 均依赖 P4-EXIT，不强制 FAQ 成为 API Portal 或 Private Site 的前置。
- Phase 8 治理/统计可在 P4-EXIT 后推进，但完整 V1 证据汇总必须等待 Phase 5、6、7 的退出与本阶段全部验收。

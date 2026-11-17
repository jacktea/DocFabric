2026-11-09：**P7-T008/P7-T009 Done / self_review_passed（自审，非独立审查）**。控制台改为邮箱+密码（可选组织 OIDC）登录并使用 Organization-scoped `docfabric_session` cookie，删除手工 API 地址 + Bearer + Organization ID 连接模式；组织管理员可创建本地账号、编辑资料、重置密码、停用/启用；组织范围 API 令牌供第三方 Bearer 集成。OpenAPI 0.47.0 / 150 操作 / 449 cases / 1069 protocol / 37 迁移 / 101 表；`core:integration` 2539 响应 / 150 操作覆盖 / 1026 事件；管理端 416 单元测试与 `P7-T008-ui-check.mjs` PASS。P7-EXIT 原 T001–T007 判定不重开；Phase 8 未启动；未 push/merge/deploy。证据 [P7-T008](evidence/P7-T008.md)、[P7-T009](evidence/P7-T009.md)。以下为历史记录，实时状态以 [registry.json](registry.json) 为准。

2026-11-09：**P7-T007 Done / self_review_passed（自审）；P7-EXIT r2 复判 Done / self_review_passed（自审，非独立审查）**。官方 `createSitePublication` 现接受 `public|restricted` 并写入实际 manifest access；Publication V1 方案 A 允许无 policy 的 restricted（policy 仅可选 metadata、不授权）；OpenAPI 0.46.0 将 `RollbackPolicy.access.mode` 扩为 `[public, restricted]`。restricted Publication 由官方路径 + 真实 Worker 构建/激活，联合脚本 274 次合同校验交换、A–E 全 PASS；`core:integration` 2478 响应 / 141 操作 / 1026 事件 / 93 manifest。契约现为 0.46.0 / 141 操作 / 421 cases / 1016 protocol / 36 迁移 / 99 表；Phase 8 未启动，未 push/merge/deploy。证据 [P7-T007](evidence/P7-T007.md)、[P7-EXIT-r2](evidence/P7-EXIT-r2.md)。以下为历史记录，实时状态以 [registry.json](registry.json) 为准。

2026-11-09：**P7-EXIT 已执行并判定 Blocked / blocked_pending_decision**（自审，非独立审查）。标准 1/3 Pass，标准 2 仅读者运行期 Pass；两项契约/实现缺口阻断 Gate Done：① 官方 API 仍拒绝 restricted 快照并硬编码 manifest `site.access.mode=public`，ADR-022 将 restricted policy 契约归 Phase 7，Publication V1 要求 `policyId/revision` 但未定义，P7-T006 的 SQL 合成 restricted 行（无 policy）不符合 Publication V1；② `RollbackPolicy.access.mode` 仍只接受 `public`，restricted comparison 无法通过现行 Schema。需用户明确授权后另立修复任务并重跑 Gate；Phase 8 未启动。以下为历史记录，实时状态以 [registry.json](registry.json) 为准。

2026-11-09：状态核对：Phase 6 已全部 Done（P6-T001～P6-T007 与 P6-EXIT 均为 Done / self_review_passed，自审；P6-EXIT 已进入 `main@5511229`）。Phase 7 在本地 `codex/phase-7-internal-knowledge-access` 上进行：P7-T001～P7-T006 已 Done / self_review_passed（自审），P7-EXIT 已判定为 Blocked / blocked_pending_decision；Phase 7 交付未 push/merge/deploy。实时状态以 [registry.json](registry.json) 为准。

2026-10-29：P3-T009 已完成实现/验收/单独自审，Done/self_review_passed；Phase3 10/14 Done。P3-T010 为下一候选，仅准备交接，未启动；依赖不变，P3-EXIT未放行。

# Dependency Index

Created: 2026-10-17. 依赖权威来源为 [registry.json](registry.json)；此索引与任务正文同步维护。图中 Epic 仅分组，不是隐含依赖，不能用阶段编号猜测开工资格。

## 当前入口

2026-11-12：Project 素材库重构 [P2-E12](phase-2/README.md#p2-e12) 中 [P2-T036](phase-2/P2-T036.md)～[P2-T039](phase-2/P2-T039.md) 已 Done / self_review_passed（自审）；[P2-T040](phase-2/P2-T040.md) 仍为 Planned。查询、版本元数据与预览、管理端与选择器、一级文件夹与批量移动均已交付，下一候选 [P2-T040](phase-2/P2-T040.md) 的前置 P2-T039 已满足，实施前按 [交接](handoffs/P2-T040-next-session.md) 核对证据和现场基线。

2026-11-09：P7-T006（身份/授权/访问联合验收）Done / self_review_passed（自审，非独立审查），零契约变更；记录两项待 P7-EXIT 评估的契约/实现缺口（restricted 快照门、restricted comparison policy schema）。P7-EXIT 已执行并判定 **Blocked / blocked_pending_decision**（两项缺口均阻断，需授权修复后复判）；Phase 8 未启动。以下为历史入口记录，实时状态以注册表为准。

2026-10-31：P4-T001 已 Done / self_review_passed（自审，非独立审查；Owner Lead (deepseek-v4.1-flash)，基线 `ff59180`）——管理/读者搜索隔离契约，合同先行交付：ADR-030 + `packages/search-projection-schema`（两份封闭文档 Schema、隔离 manifest、13 条共享用例）+ `scripts/search-projection-contract.mjs` 接入根 `validate-contracts`/`test`/lint。OpenAPI 0.24.0 / 89 操作 / 57 路径、迁移 26 份 / 71 表、事件 31 来源 / 40 写操作均不变；本项不交付索引、查询 API/页面、指标或重建矩阵。P4-T001 依赖按实际范围登记为 P1-EXIT + P3-EXIT（读者侧 Active Publication 语义来自 P3-EXIT）。下一候选 P4-T002 仅准备交接，未启动。以下说明为历史背景，实时状态以注册表为准。

2026-10-29：P3-T010 已 Done / self_review_passed（自审，非独立审查；Owner ZCode (GLM-5.3)，基线 `50beb73`，候选 `0440395`）——公开 Help Center 与文档阅读，OpenAPI 0.22.0 / 87 操作 / 56 路径。T012/T013 的 T010 依赖即满足；下一候选 T012 仅交接，未启动。以下说明为历史背景，实时状态以注册表为准。

2026-10-28：按 T008 专用交接执行 P3-T008，直接依赖 P2-EXIT/T006/T007/T011 的 Done 证据已核对。规格完成执行细化；实时状态以 registry 为准。P3-T009/P3-T010 仅作为后续候选，不自动执行。

2026-10-27：P3-T011 已认领执行（Owner ZCode (GLM-5.3-Flash)，基线 `b1c6b78`）——公开访问与 Audience 风险确认，OpenAPI 0.19.0 / 78 操作，迁移 0023（23 份 / 62 表）。完成后 T008 的全部依赖（T006、T007、T011）即满足。以下初始 Ready 说明为任务包创建时的历史背景，实时状态以注册表为准。

2026-10-27：P3-T007 已 Done / self_review_passed；下一候选为 P3-T011（依赖 P2-EXIT/T001/T002 已完成，仍须逐项授权与 execution 细化）。P3-T008 尚依赖 Planned 的 T011，不能提前开工。以下初始 Ready 说明为任务包创建时的历史背景，实时状态以注册表为准。

- 初始 Ready：[P0-T001](phase-0/P0-T001.md)。其余 Issue 均 Planned，Phase 9 Epic Deferred。
- Phase 0：21 项 execution 规格；完成依赖并复核后逐项开放，不能整批标 Ready。
- Phase 1：12 项较详细规格，全部等待 [P0-EXIT](GATES.md#p0-exit) 及各自直接依赖。
- Phase 2～8：outline 必须先细化再开放。P2-T001 可在 P0-EXIT 后使用 fixture 开发 Adapter；其余 Phase 2 项等待对应 Core 交付/门禁。
- 管理搜索契约/投影/页面（P4-T001～003）依赖 P1-EXIT，可先于公开发布推进；读者搜索依赖 P3-EXIT。P4-T001 同时承载两侧隔离契约，故按其实际范围登记 P1-EXIT + P3-EXIT。
- Phase 5、6、7 均依赖 P4-EXIT，不强制 FAQ 成为 API Portal 或 Private Site 的前置。
- Phase 8 治理/统计可在 P4-EXIT 后推进，但完整 V1 证据汇总必须等待 Phase 5、6、7 的退出与本阶段全部验收。

## Gate 汇总

| Gate | 对应阶段 | 必须完成 |
|---|---|---|
| [P0-EXIT](GATES.md#p0-exit) | Architecture Bootstrap | 本阶段 21 个 Issue + Gate 联合退出标准 |
| [P1-EXIT](GATES.md#p1-exit) | Knowledge Core | 本阶段 12 个 Issue + Gate 联合退出标准 |
| [P2-EXIT](GATES.md#p2-exit) | Editor & Admin Foundation | 本阶段 15 个 Issue + Gate 联合退出标准 |
| [P3-EXIT](GATES.md#p3-exit) | Publishing | 本阶段 14 个 Issue + Gate 联合退出标准 |
| [P4-EXIT](GATES.md#p4-exit) | Search | 本阶段 8 个 Issue + Gate 联合退出标准 |
| [P5-EXIT](GATES.md#p5-exit) | FAQ | 本阶段 5 个 Issue + Gate 联合退出标准 |
| [P6-EXIT](GATES.md#p6-exit) | Developer Portal / OpenAPI | 本阶段 7 个 Issue + Gate 联合退出标准 |
| [P7-EXIT](GATES.md#p7-exit) | Internal Knowledge & Access | 本阶段 6 个 Issue + Gate 联合退出标准 |
| [P8-EXIT](GATES.md#p8-exit) | Governance & Analytics | 本阶段 6 个 Issue + Gate 联合退出标准（包含 P5/P6/P7-EXIT 的联合证据） |

## Issue 邻接表

Depends on 是直接依赖，不重复列出全部传递依赖。登记的所有依赖和 Gate 退出条件都必须满足。

| Issue | Phase | Specification | Depends on |
|---|---|---|---|
| [P0-T001](phase-0/P0-T001.md) | 0 | execution | 无 |
| [P0-T002](phase-0/P0-T002.md) | 0 | execution | [P0-T001](phase-0/P0-T001.md) |
| [P0-T003](phase-0/P0-T003.md) | 0 | execution | [P0-T002](phase-0/P0-T002.md) |
| [P0-T004](phase-0/P0-T004.md) | 0 | execution | [P0-T003](phase-0/P0-T003.md) |
| [P0-T005](phase-0/P0-T005.md) | 0 | execution | [P0-T004](phase-0/P0-T004.md) |
| [P0-T006](phase-0/P0-T006.md) | 0 | execution | [P0-T005](phase-0/P0-T005.md) |
| [P0-T007](phase-0/P0-T007.md) | 0 | execution | [P0-T004](phase-0/P0-T004.md) |
| [P0-T008](phase-0/P0-T008.md) | 0 | execution | [P0-T005](phase-0/P0-T005.md), [P0-T007](phase-0/P0-T007.md) |
| [P0-T009](phase-0/P0-T009.md) | 0 | execution | [P0-T003](phase-0/P0-T003.md), [P0-T004](phase-0/P0-T004.md) |
| [P0-T010](phase-0/P0-T010.md) | 0 | execution | [P0-T009](phase-0/P0-T009.md) |
| [P0-T011](phase-0/P0-T011.md) | 0 | execution | [P0-T010](phase-0/P0-T010.md) |
| [P0-T012](phase-0/P0-T012.md) | 0 | execution | [P0-T010](phase-0/P0-T010.md) |
| [P0-T013](phase-0/P0-T013.md) | 0 | execution | [P0-T012](phase-0/P0-T012.md) |
| [P0-T014](phase-0/P0-T014.md) | 0 | execution | [P0-T011](phase-0/P0-T011.md), [P0-T013](phase-0/P0-T013.md) |
| [P0-T015](phase-0/P0-T015.md) | 0 | execution | [P0-T013](phase-0/P0-T013.md) |
| [P0-T016](phase-0/P0-T016.md) | 0 | execution | [P0-T003](phase-0/P0-T003.md) |
| [P0-T017](phase-0/P0-T017.md) | 0 | execution | [P0-T008](phase-0/P0-T008.md) |
| [P0-T018](phase-0/P0-T018.md) | 0 | execution | [P0-T012](phase-0/P0-T012.md) |
| [P0-T019](phase-0/P0-T019.md) | 0 | execution | [P0-T014](phase-0/P0-T014.md), [P0-T015](phase-0/P0-T015.md), [P0-T016](phase-0/P0-T016.md), [P0-T017](phase-0/P0-T017.md), [P0-T018](phase-0/P0-T018.md) |
| [P0-T020](phase-0/P0-T020.md) | 0 | execution | [P0-T019](phase-0/P0-T019.md) |
| [P0-T021](phase-0/P0-T021.md) | 0 | execution | [P0-T020](phase-0/P0-T020.md) |
| [P1-T001](phase-1/P1-T001.md) | 1 | execution | [P0-EXIT](GATES.md#p0-exit) |
| [P1-T002](phase-1/P1-T002.md) | 1 | execution | [P0-EXIT](GATES.md#p0-exit), [P1-T001](phase-1/P1-T001.md), [P1-T010](phase-1/P1-T010.md) |
| [P1-T003](phase-1/P1-T003.md) | 1 | execution | [P0-EXIT](GATES.md#p0-exit), [P1-T002](phase-1/P1-T002.md) |
| [P1-T004](phase-1/P1-T004.md) | 1 | execution | [P0-EXIT](GATES.md#p0-exit), [P1-T003](phase-1/P1-T003.md), [P1-T009](phase-1/P1-T009.md) |
| [P1-T005](phase-1/P1-T005.md) | 1 | execution | [P0-EXIT](GATES.md#p0-exit), [P1-T004](phase-1/P1-T004.md) |
| [P1-T006](phase-1/P1-T006.md) | 1 | execution | [P0-EXIT](GATES.md#p0-exit), [P1-T005](phase-1/P1-T005.md), [P1-T010](phase-1/P1-T010.md) |
| [P1-T007](phase-1/P1-T007.md) | 1 | execution | [P0-EXIT](GATES.md#p0-exit), [P1-T001](phase-1/P1-T001.md), [P1-T010](phase-1/P1-T010.md) |
| [P1-T008](phase-1/P1-T008.md) | 1 | execution | [P0-EXIT](GATES.md#p0-exit), [P1-T006](phase-1/P1-T006.md) |
| [P1-T009](phase-1/P1-T009.md) | 1 | execution | [P0-EXIT](GATES.md#p0-exit), [P1-T001](phase-1/P1-T001.md), [P1-T010](phase-1/P1-T010.md) |
| [P1-T010](phase-1/P1-T010.md) | 1 | execution | [P0-EXIT](GATES.md#p0-exit), [P1-T001](phase-1/P1-T001.md) |
| [P1-T011](phase-1/P1-T011.md) | 1 | execution | [P0-EXIT](GATES.md#p0-exit), [P1-T001](phase-1/P1-T001.md), [P1-T002](phase-1/P1-T002.md), [P1-T006](phase-1/P1-T006.md), [P1-T007](phase-1/P1-T007.md), [P1-T008](phase-1/P1-T008.md), [P1-T009](phase-1/P1-T009.md), [P1-T010](phase-1/P1-T010.md) |
| [P1-T012](phase-1/P1-T012.md) | 1 | execution | [P0-EXIT](GATES.md#p0-exit), [P1-T002](phase-1/P1-T002.md), [P1-T003](phase-1/P1-T003.md), [P1-T004](phase-1/P1-T004.md), [P1-T005](phase-1/P1-T005.md), [P1-T006](phase-1/P1-T006.md), [P1-T007](phase-1/P1-T007.md), [P1-T008](phase-1/P1-T008.md), [P1-T009](phase-1/P1-T009.md), [P1-T010](phase-1/P1-T010.md), [P1-T011](phase-1/P1-T011.md) |
| [P2-T001](phase-2/P2-T001.md) | 2 | outline | [P0-EXIT](GATES.md#p0-exit) |
| [P2-T002](phase-2/P2-T002.md) | 2 | outline | [P1-EXIT](GATES.md#p1-exit) |
| [P2-T003](phase-2/P2-T003.md) | 2 | outline | [P1-EXIT](GATES.md#p1-exit), [P2-T002](phase-2/P2-T002.md) |
| [P2-T004](phase-2/P2-T004.md) | 2 | outline | [P1-EXIT](GATES.md#p1-exit), [P2-T002](phase-2/P2-T002.md) |
| [P2-T005](phase-2/P2-T005.md) | 2 | outline | [P1-EXIT](GATES.md#p1-exit), [P2-T001](phase-2/P2-T001.md), [P2-T003](phase-2/P2-T003.md) |
| [P2-T006](phase-2/P2-T006.md) | 2 | outline | [P1-EXIT](GATES.md#p1-exit), [P2-T005](phase-2/P2-T005.md), [P2-T004](phase-2/P2-T004.md) |
| [P2-T007](phase-2/P2-T007.md) | 2 | outline | [P1-EXIT](GATES.md#p1-exit), [P2-T005](phase-2/P2-T005.md) |
| [P2-T008](phase-2/P2-T008.md) | 2 | outline | [P1-EXIT](GATES.md#p1-exit), [P2-T005](phase-2/P2-T005.md) |
| [P2-T009](phase-2/P2-T009.md) | 2 | outline | [P1-EXIT](GATES.md#p1-exit), [P2-T005](phase-2/P2-T005.md) |
| [P2-T010](phase-2/P2-T010.md) | 2 | outline | [P1-EXIT](GATES.md#p1-exit), [P2-T005](phase-2/P2-T005.md), [P2-T008](phase-2/P2-T008.md) |
| [P2-T011](phase-2/P2-T011.md) | 2 | outline | [P1-EXIT](GATES.md#p1-exit), [P2-T002](phase-2/P2-T002.md) |
| [P2-T012](phase-2/P2-T012.md) | 2 | outline | [P1-EXIT](GATES.md#p1-exit), [P2-T002](phase-2/P2-T002.md), [P2-T004](phase-2/P2-T004.md) |
| [P2-T013](phase-2/P2-T013.md) | 2 | outline | [P1-EXIT](GATES.md#p1-exit), [P2-T002](phase-2/P2-T002.md) |
| [P2-T014](phase-2/P2-T014.md) | 2 | outline | [P1-EXIT](GATES.md#p1-exit), [P2-T003](phase-2/P2-T003.md), [P2-T004](phase-2/P2-T004.md), [P2-T011](phase-2/P2-T011.md) |
| [P2-T015](phase-2/P2-T015.md) | 2 | outline | [P1-EXIT](GATES.md#p1-exit), [P2-T001](phase-2/P2-T001.md), [P2-T002](phase-2/P2-T002.md), [P2-T003](phase-2/P2-T003.md), [P2-T004](phase-2/P2-T004.md), [P2-T005](phase-2/P2-T005.md), [P2-T006](phase-2/P2-T006.md), [P2-T007](phase-2/P2-T007.md), [P2-T008](phase-2/P2-T008.md), [P2-T009](phase-2/P2-T009.md), [P2-T010](phase-2/P2-T010.md), [P2-T011](phase-2/P2-T011.md), [P2-T012](phase-2/P2-T012.md), [P2-T013](phase-2/P2-T013.md), [P2-T014](phase-2/P2-T014.md) |
| [P2-T016](phase-2/P2-T016.md) | 2 | execution | [P1-EXIT](GATES.md#p1-exit) |
| [P2-T017](phase-2/P2-T017.md) | 2 | execution | [P1-EXIT](GATES.md#p1-exit) |
| [P2-T018](phase-2/P2-T018.md) | 2 | execution | [P1-EXIT](GATES.md#p1-exit), [P2-T004](phase-2/P2-T004.md) |
| [P2-T019](phase-2/P2-T019.md) | 2 | execution | [P1-EXIT](GATES.md#p1-exit), [P2-T005](phase-2/P2-T005.md) |
| [P2-T020](phase-2/P2-T020.md) | 2 | execution | [P1-EXIT](GATES.md#p1-exit), [P2-T005](phase-2/P2-T005.md), [P2-T006](phase-2/P2-T006.md) |
| [P2-T021](phase-2/P2-T021.md) | 2 | execution | [P1-EXIT](GATES.md#p1-exit), [P2-T005](phase-2/P2-T005.md) |
| [P2-T035](phase-2/P2-T035.md) | 2 | execution | [P2-EXIT](GATES.md#p2-exit), [P2-T007](phase-2/P2-T007.md), [P2-T009](phase-2/P2-T009.md), [P2-T025](phase-2/P2-T025.md), [P2-T026](phase-2/P2-T026.md), [P3-EXIT](GATES.md#p3-exit), [P5-EXIT](GATES.md#p5-exit) |
| [P2-T036](phase-2/P2-T036.md) | 2 | execution | [P2-EXIT](GATES.md#p2-exit), [P2-T035](phase-2/P2-T035.md) |
| [P2-T037](phase-2/P2-T037.md) | 2 | execution | [P2-T036](phase-2/P2-T036.md), [P2-T035](phase-2/P2-T035.md) |
| [P2-T038](phase-2/P2-T038.md) | 2 | execution | [P2-T037](phase-2/P2-T037.md), [P2-T016](phase-2/P2-T016.md), [P2-T026](phase-2/P2-T026.md), [P7-T008](phase-7/P7-T008.md) |
| [P2-T039](phase-2/P2-T039.md) | 2 | execution | [P2-T038](phase-2/P2-T038.md) |
| [P2-T040](phase-2/P2-T040.md) | 2 | execution | [P2-T039](phase-2/P2-T039.md) |
| [P2-T041](phase-2/P2-T041.md) | 2 | execution | P0-T016, P2-T002, P2-T003, P2-T013, P2-EXIT, P3-T001, P4-T009 |
| [P2-T042](phase-2/P2-T042.md) | 2 | execution | P2-EXIT, P2-T041, P2-T004, P2-T010, P2-T011, P2-T040, P5-EXIT, P6-EXIT, P7-T002, P7-EXIT |
| [P2-T043](phase-2/P2-T043.md) | 2 | execution | P2-EXIT, P2-T034, P2-T042, P5-T003 |
| [P2-T044](phase-2/P2-T044.md) | 2 | execution | P2-EXIT, P2-T008, P2-T043, P3-EXIT, P3-T005, P3-T008, P3-T009, P3-T011, P5-T003 |
| [P3-T001](phase-3/P3-T001.md) | 3 | outline | [P2-EXIT](GATES.md#p2-exit) |
| [P3-T002](phase-3/P3-T002.md) | 3 | outline | [P2-EXIT](GATES.md#p2-exit), [P3-T001](phase-3/P3-T001.md), [P2-T016](phase-2/P2-T016.md), [P2-T017](phase-2/P2-T017.md), [P2-T018](phase-2/P2-T018.md), [P2-T019](phase-2/P2-T019.md), [P2-T020](phase-2/P2-T020.md), [P2-T021](phase-2/P2-T021.md) |
| [P3-T003](phase-3/P3-T003.md) | 3 | outline | [P2-EXIT](GATES.md#p2-exit), [P3-T002](phase-3/P3-T002.md) |
| [P3-T004](phase-3/P3-T004.md) | 3 | outline | [P2-EXIT](GATES.md#p2-exit), [P3-T001](phase-3/P3-T001.md) |
| [P3-T005](phase-3/P3-T005.md) | 3 | outline | [P2-EXIT](GATES.md#p2-exit), [P3-T002](phase-3/P3-T002.md), [P3-T003](phase-3/P3-T003.md), [P3-T004](phase-3/P3-T004.md) |
| [P3-T006](phase-3/P3-T006.md) | 3 | execution | [P2-EXIT](GATES.md#p2-exit), [P3-T005](phase-3/P3-T005.md) |
| [P3-T007](phase-3/P3-T007.md) | 3 | execution | [P2-EXIT](GATES.md#p2-exit), [P3-T005](phase-3/P3-T005.md) |
| [P3-T008](phase-3/P3-T008.md) | 3 | execution | [P2-EXIT](GATES.md#p2-exit), [P3-T006](phase-3/P3-T006.md), [P3-T007](phase-3/P3-T007.md), [P3-T011](phase-3/P3-T011.md) |
| [P3-T009](phase-3/P3-T009.md) | 3 | execution | [P2-EXIT](GATES.md#p2-exit), [P3-T008](phase-3/P3-T008.md) |
| [P3-T010](phase-3/P3-T010.md) | 3 | outline | [P2-EXIT](GATES.md#p2-exit), [P3-T004](phase-3/P3-T004.md), [P3-T005](phase-3/P3-T005.md) |
| [P3-T011](phase-3/P3-T011.md) | 3 | outline | [P2-EXIT](GATES.md#p2-exit), [P3-T001](phase-3/P3-T001.md), [P3-T002](phase-3/P3-T002.md) |
| [P3-T012](phase-3/P3-T012.md) | 3 | execution | [P2-EXIT](GATES.md#p2-exit), [P3-T001](phase-3/P3-T001.md), [P3-T006](phase-3/P3-T006.md), [P3-T010](phase-3/P3-T010.md) |
| [P3-T013](phase-3/P3-T013.md) | 3 | outline | [P2-EXIT](GATES.md#p2-exit), [P3-T008](phase-3/P3-T008.md), [P3-T010](phase-3/P3-T010.md) |
| [P3-T014](phase-3/P3-T014.md) | 3 | outline | [P2-EXIT](GATES.md#p2-exit), [P3-T001](phase-3/P3-T001.md), [P3-T002](phase-3/P3-T002.md), [P3-T003](phase-3/P3-T003.md), [P3-T004](phase-3/P3-T004.md), [P3-T005](phase-3/P3-T005.md), [P3-T006](phase-3/P3-T006.md), [P3-T007](phase-3/P3-T007.md), [P3-T008](phase-3/P3-T008.md), [P3-T009](phase-3/P3-T009.md), [P3-T010](phase-3/P3-T010.md), [P3-T011](phase-3/P3-T011.md), [P3-T012](phase-3/P3-T012.md), [P3-T013](phase-3/P3-T013.md) |
| [P4-T001](phase-4/P4-T001.md) | 4 | execution | [P1-EXIT](GATES.md#p1-exit), [P3-EXIT](GATES.md#p3-exit) |
| [P4-T002](phase-4/P4-T002.md) | 4 | outline | [P1-EXIT](GATES.md#p1-exit), [P4-T001](phase-4/P4-T001.md) |
| [P4-T003](phase-4/P4-T003.md) | 4 | outline | [P1-EXIT](GATES.md#p1-exit), [P4-T002](phase-4/P4-T002.md) |
| [P4-T004](phase-4/P4-T004.md) | 4 | outline | [P3-EXIT](GATES.md#p3-exit), [P4-T001](phase-4/P4-T001.md) |
| [P4-T005](phase-4/P4-T005.md) | 4 | outline | [P3-EXIT](GATES.md#p3-exit), [P4-T004](phase-4/P4-T004.md) |
| [P4-T006](phase-4/P4-T006.md) | 4 | outline | [P3-EXIT](GATES.md#p3-exit), [P4-T003](phase-4/P4-T003.md), [P4-T005](phase-4/P4-T005.md) |
| [P4-T007](phase-4/P4-T007.md) | 4 | outline | [P3-EXIT](GATES.md#p3-exit), [P4-T002](phase-4/P4-T002.md), [P4-T004](phase-4/P4-T004.md) |
| [P4-T008](phase-4/P4-T008.md) | 4 | outline | [P3-EXIT](GATES.md#p3-exit), [P4-T003](phase-4/P4-T003.md), [P4-T005](phase-4/P4-T005.md), [P4-T006](phase-4/P4-T006.md), [P4-T007](phase-4/P4-T007.md) |
| [P4-T009](phase-4/P4-T009.md) | 4 | execution | [P4-EXIT](GATES.md#p4-exit), [P4-T003](phase-4/P4-T003.md), [P2-T003](phase-2/P2-T003.md) |
| [P5-T001](phase-5/P5-T001.md) | 5 | outline | [P4-EXIT](GATES.md#p4-exit) |
| [P5-T002](phase-5/P5-T002.md) | 5 | execution | [P4-EXIT](GATES.md#p4-exit), [P5-T001](phase-5/P5-T001.md) |
| [P5-T003](phase-5/P5-T003.md) | 5 | execution | [P4-EXIT](GATES.md#p4-exit), [P5-T002](phase-5/P5-T002.md) |
| [P5-T004](phase-5/P5-T004.md) | 5 | outline | [P4-EXIT](GATES.md#p4-exit), [P5-T003](phase-5/P5-T003.md) |
| [P5-T005](phase-5/P5-T005.md) | 5 | outline | [P4-EXIT](GATES.md#p4-exit), [P5-T004](phase-5/P5-T004.md) |
| [P6-T001](phase-6/P6-T001.md) | 6 | execution | [P4-EXIT](GATES.md#p4-exit) |
| [P6-T002](phase-6/P6-T002.md) | 6 | execution | [P4-EXIT](GATES.md#p4-exit), [P6-T001](phase-6/P6-T001.md) |
| [P6-T003](phase-6/P6-T003.md) | 6 | execution | [P4-EXIT](GATES.md#p4-exit), [P6-T002](phase-6/P6-T002.md) |
| [P6-T004](phase-6/P6-T004.md) | 6 | execution | [P4-EXIT](GATES.md#p4-exit), [P6-T002](phase-6/P6-T002.md) |
| [P6-T005](phase-6/P6-T005.md) | 6 | execution | [P4-EXIT](GATES.md#p4-exit), [P6-T003](phase-6/P6-T003.md) |
| [P6-T006](phase-6/P6-T006.md) | 6 | execution | [P4-EXIT](GATES.md#p4-exit), [P6-T004](phase-6/P6-T004.md), [P6-T005](phase-6/P6-T005.md) |
| [P6-T007](phase-6/P6-T007.md) | 6 | execution | [P4-EXIT](GATES.md#p4-exit), [P6-T006](phase-6/P6-T006.md) |
| [P7-T001](phase-7/P7-T001.md) | 7 | execution | [P4-EXIT](GATES.md#p4-exit) |
| [P7-T002](phase-7/P7-T002.md) | 7 | execution | [P4-EXIT](GATES.md#p4-exit), [P7-T001](phase-7/P7-T001.md) |
| [P7-T003](phase-7/P7-T003.md) | 7 | execution | [P4-EXIT](GATES.md#p4-exit), [P7-T001](phase-7/P7-T001.md) |
| [P7-T004](phase-7/P7-T004.md) | 7 | execution | [P4-EXIT](GATES.md#p4-exit), [P7-T003](phase-7/P7-T003.md) |
| [P7-T005](phase-7/P7-T005.md) | 7 | execution | [P4-EXIT](GATES.md#p4-exit), [P7-T004](phase-7/P7-T004.md) |
| [P7-T006](phase-7/P7-T006.md) | 7 | execution | [P4-EXIT](GATES.md#p4-exit), [P7-T002](phase-7/P7-T002.md), [P7-T005](phase-7/P7-T005.md) |
| [P7-T007](phase-7/P7-T007.md) | 7 | execution | [P7-T006](phase-7/P7-T006.md) |
| [P7-T008](phase-7/P7-T008.md) | 7 | execution | [P7-EXIT](GATES.md#p7-exit) |
| [P7-T009](phase-7/P7-T009.md) | 7 | execution | [P7-T008](phase-7/P7-T008.md) |
| [P8-T001](phase-8/P8-T001.md) | 8 | execution（Done / self_review_passed） | [P4-EXIT](GATES.md#p4-exit) |
| [P8-T002](phase-8/P8-T002.md) | 8 | execution（Done / self_review_passed） | [P4-EXIT](GATES.md#p4-exit), [P8-T001](phase-8/P8-T001.md) |
| [P8-T003](phase-8/P8-T003.md) | 8 | execution | [P4-EXIT](GATES.md#p4-exit), [P8-T002](phase-8/P8-T002.md) |
| [P8-T004](phase-8/P8-T004.md) | 8 | execution（Done / self_review_passed） | [P4-EXIT](GATES.md#p4-exit) |
| [P8-T005](phase-8/P8-T005.md) | 8 | outline | [P4-EXIT](GATES.md#p4-exit), [P8-T004](phase-8/P8-T004.md) |
| [P8-T006](phase-8/P8-T006.md) | 8 | execution | [P4-EXIT](GATES.md#p4-exit), [P8-T003](phase-8/P8-T003.md), [P8-T005](phase-8/P8-T005.md), [P5-EXIT](GATES.md#p5-exit), [P6-EXIT](GATES.md#p6-exit), [P7-EXIT](GATES.md#p7-exit) |
| [P8-T007](phase-8/P8-T007.md) | 8 | execution（阶段退出后整改） | [P8-EXIT](GATES.md#p8-exit), [P2-T052](phase-2/P2-T052.md) |

## 调度与变更

依赖满足不自动构成实现授权。领取明确指定的 Ready 项，记录 Owner/基线；完成后提交 Review，复核后 Done。下一任务仅列为候选。契约变化时检查直接/传递依赖的规格，更新注册表、目标任务与本表，禁止删去失败证据来放行 Gate。

## 文档链接增补依赖（2026-11-16）

仅规划，全部 Planned；[Spec](../design/document-links-spec.md)。P2-T047 → P3-T015 → P2-T048 → P2-T049；P3-T016 单独依赖 P3-T015，设计完成不授权实施。完整历史前置依赖以 registry 为准。首项候选 [P2-T047](phase-2/P2-T047.md)，待用户实施授权并复核依赖证据后转 Ready；[新会话提示词](handoffs/P2-T047-next-session.md)。本批不重开 P2/P3/P8 历史 Gate。

## 空间与组织设置增补（2026-11-16）

[计划](settings-completion-plan.md)。全部初始 Planned，未授权实施。

- P2-T050 ← P2-EXIT, P1-T002, P7-T001, P2-T046
- P2-T051 ← P2-T050
- P7-T010 ← P7-EXIT, P7-T009, P2-T046
- P7-T011 ← P7-T010
- P2-T052 ← P2-T051, P7-T011

## 2026-11-17 P2-E16 管理端统一改造

[实施计划](admin-ui-system-plan.md)；全部 execution / Planned，下一候选 T053，依赖须现场复核。历史 Gate 不重开。

| Issue | Depends on |
| --- | --- |
| [P2-T053](phase-2/P2-T053.md) | P2-EXIT, P7-EXIT, P8-T007, P2-T046, P2-T052, P3-T019 |
| [P2-T054](phase-2/P2-T054.md) | P2-T053 |
| [P2-T055](phase-2/P2-T055.md) | P2-T054 |
| [P2-T056](phase-2/P2-T056.md) | P2-T055 |
| [P2-T057](phase-2/P2-T057.md) | P2-T056 |
| [P2-T058](phase-2/P2-T058.md) | P2-T056, P7-EXIT, P7-T011 |
| [P2-T059](phase-2/P2-T059.md) | P2-T056, P5-EXIT |
| [P2-T060](phase-2/P2-T060.md) | P2-T056, P2-T052, P8-EXIT |
| [P2-T061](phase-2/P2-T061.md) | P2-T056, P2-T040 |
| [P2-T062](phase-2/P2-T062.md) | P2-T056, P6-EXIT |
| [P2-T063](phase-2/P2-T063.md) | P2-T056, P3-EXIT, P3-T019 |
| [P2-T064](phase-2/P2-T064.md) | P2-T057, P2-T059, P2-T061 |
| [P2-T065](phase-2/P2-T065.md) | P2-T064, P2-T063, P2-T062 |
| [P2-T066](phase-2/P2-T066.md) | P2-T057, P2-T058, P2-T059, P2-T060, P2-T061, P2-T062, P2-T063, P2-T064, P2-T065 |
| [P2-T067](phase-2/P2-T067.md) | P2-T066 |

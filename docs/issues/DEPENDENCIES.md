# Dependency Index

Created: 2026-10-17. 依赖权威来源为 [registry.json](registry.json)；此索引与任务正文同步维护。图中 Epic 仅分组，不是隐含依赖，不能用阶段编号猜测开工资格。顶部历史日志已随 2026-11-19 清理删除（registry 与 evidence 完整覆盖，需要时可查 git 历史）。

## 当前入口

全部已登记 Issue 与 Gate 中，历史批次均为 Done；`P3-E06`（`P3-T026`、`P3-T027`）两项均已 Done / `self_review_passed`，联合收口已于 2026-11-20 完成（Done / `self_review_passed`，自审，证据 [P3-E06](evidence/P3-E06.md)）；`P3-E07` 部署打包收口（`P3-T028`、`P3-T029`）于 2026-11-20 登记并已完成两项（Done / `self_review_passed`，零契约变更，证据 [P3-T028](evidence/P3-T028.md)、[P3-T029](evidence/P3-T029.md)）；`P3-E08` 站点 slug 与默认托管地址 1:1 派生收敛（`P3-T030`、`P3-T031`）于 2026-11-20 登记并已完成两项（Done / `self_review_passed`，自审；证据 [P3-T030](evidence/P3-T030.md)、[P3-T031](evidence/P3-T031.md)）。2026-11-21 登记 `P3-E09`（`P3-T032`～`P3-T036`）：按 [ADR-055](../adr/ADR-055-author-centric-document-links-and-excerpts.md) 退役跨站点引用，改为作者侧文档身份链接、发布期文字降级与 Publication V2 冻结段落摘录；`P3-T032` 已完成合同/迁移、`P3-T033` 已完成 Core/Worker 构建语义、`P3-T034` 已完成 Admin 编校与站点预览、`P3-T035` 已完成 Reader/共享渲染器 V2 摘录浮层与跨站运行时代码删除（均 Done / `self_review_passed`，自审，证据 [P3-T032](evidence/P3-T032.md)、[P3-T033](evidence/P3-T033.md)、[P3-T034](evidence/P3-T034.md)、[P3-T035](evidence/P3-T035.md)），`P3-T036` 已完成（Done / `self_review_passed`，自审，证据 [P3-T036](evidence/P3-T036.md)）；P3-E09 批次五项全部完成并收口，registry 当前无 Planned/Ready 任务，后续由用户调度。批次增补依赖见下方各节。

## Gate 汇总

| Gate                        | 对应阶段                    | 必须完成                                                               |
| --------------------------- | --------------------------- | ---------------------------------------------------------------------- |
| [P0-EXIT](GATES.md#p0-exit) | Architecture Bootstrap      | 本阶段 21 个 Issue + Gate 联合退出标准                                 |
| [P1-EXIT](GATES.md#p1-exit) | Knowledge Core              | 本阶段 12 个 Issue + Gate 联合退出标准                                 |
| [P2-EXIT](GATES.md#p2-exit) | Editor & Admin Foundation   | 本阶段 15 个 Issue + Gate 联合退出标准                                 |
| [P3-EXIT](GATES.md#p3-exit) | Publishing                  | 本阶段 14 个 Issue + Gate 联合退出标准                                 |
| [P4-EXIT](GATES.md#p4-exit) | Search                      | 本阶段 8 个 Issue + Gate 联合退出标准                                  |
| [P5-EXIT](GATES.md#p5-exit) | FAQ                         | 本阶段 5 个 Issue + Gate 联合退出标准                                  |
| [P6-EXIT](GATES.md#p6-exit) | Developer Portal / OpenAPI  | 本阶段 7 个 Issue + Gate 联合退出标准                                  |
| [P7-EXIT](GATES.md#p7-exit) | Internal Knowledge & Access | 本阶段 6 个 Issue + Gate 联合退出标准                                  |
| [P8-EXIT](GATES.md#p8-exit) | Governance & Analytics      | 本阶段 6 个 Issue + Gate 联合退出标准（包含 P5/P6/P7-EXIT 的联合证据） |

## Issue 邻接表

Depends on 是直接依赖，不重复列出全部传递依赖。登记的所有依赖和 Gate 退出条件都必须满足。

| Issue                         | Phase | Specification                          | Depends on                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ----------------------------- | ----- | -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [P0-T001](phase-0/P0-T001.md) | 0     | execution                              | 无                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| [P0-T002](phase-0/P0-T002.md) | 0     | execution                              | [P0-T001](phase-0/P0-T001.md)                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| [P0-T003](phase-0/P0-T003.md) | 0     | execution                              | [P0-T002](phase-0/P0-T002.md)                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| [P0-T004](phase-0/P0-T004.md) | 0     | execution                              | [P0-T003](phase-0/P0-T003.md)                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| [P0-T005](phase-0/P0-T005.md) | 0     | execution                              | [P0-T004](phase-0/P0-T004.md)                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| [P0-T006](phase-0/P0-T006.md) | 0     | execution                              | [P0-T005](phase-0/P0-T005.md)                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| [P0-T007](phase-0/P0-T007.md) | 0     | execution                              | [P0-T004](phase-0/P0-T004.md)                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| [P0-T008](phase-0/P0-T008.md) | 0     | execution                              | [P0-T005](phase-0/P0-T005.md), [P0-T007](phase-0/P0-T007.md)                                                                                                                                                                                                                                                                                                                                                                                                                  |
| [P0-T009](phase-0/P0-T009.md) | 0     | execution                              | [P0-T003](phase-0/P0-T003.md), [P0-T004](phase-0/P0-T004.md)                                                                                                                                                                                                                                                                                                                                                                                                                  |
| [P0-T010](phase-0/P0-T010.md) | 0     | execution                              | [P0-T009](phase-0/P0-T009.md)                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| [P0-T011](phase-0/P0-T011.md) | 0     | execution                              | [P0-T010](phase-0/P0-T010.md)                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| [P0-T012](phase-0/P0-T012.md) | 0     | execution                              | [P0-T010](phase-0/P0-T010.md)                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| [P0-T013](phase-0/P0-T013.md) | 0     | execution                              | [P0-T012](phase-0/P0-T012.md)                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| [P0-T014](phase-0/P0-T014.md) | 0     | execution                              | [P0-T011](phase-0/P0-T011.md), [P0-T013](phase-0/P0-T013.md)                                                                                                                                                                                                                                                                                                                                                                                                                  |
| [P0-T015](phase-0/P0-T015.md) | 0     | execution                              | [P0-T013](phase-0/P0-T013.md)                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| [P0-T016](phase-0/P0-T016.md) | 0     | execution                              | [P0-T003](phase-0/P0-T003.md)                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| [P0-T017](phase-0/P0-T017.md) | 0     | execution                              | [P0-T008](phase-0/P0-T008.md)                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| [P0-T018](phase-0/P0-T018.md) | 0     | execution                              | [P0-T012](phase-0/P0-T012.md)                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| [P0-T019](phase-0/P0-T019.md) | 0     | execution                              | [P0-T014](phase-0/P0-T014.md), [P0-T015](phase-0/P0-T015.md), [P0-T016](phase-0/P0-T016.md), [P0-T017](phase-0/P0-T017.md), [P0-T018](phase-0/P0-T018.md)                                                                                                                                                                                                                                                                                                                     |
| [P0-T020](phase-0/P0-T020.md) | 0     | execution                              | [P0-T019](phase-0/P0-T019.md)                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| [P0-T021](phase-0/P0-T021.md) | 0     | execution                              | [P0-T020](phase-0/P0-T020.md)                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| [P1-T001](phase-1/P1-T001.md) | 1     | execution                              | [P0-EXIT](GATES.md#p0-exit)                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| [P1-T002](phase-1/P1-T002.md) | 1     | execution                              | [P0-EXIT](GATES.md#p0-exit), [P1-T001](phase-1/P1-T001.md), [P1-T010](phase-1/P1-T010.md)                                                                                                                                                                                                                                                                                                                                                                                     |
| [P1-T003](phase-1/P1-T003.md) | 1     | execution                              | [P0-EXIT](GATES.md#p0-exit), [P1-T002](phase-1/P1-T002.md)                                                                                                                                                                                                                                                                                                                                                                                                                    |
| [P1-T004](phase-1/P1-T004.md) | 1     | execution                              | [P0-EXIT](GATES.md#p0-exit), [P1-T003](phase-1/P1-T003.md), [P1-T009](phase-1/P1-T009.md)                                                                                                                                                                                                                                                                                                                                                                                     |
| [P1-T005](phase-1/P1-T005.md) | 1     | execution                              | [P0-EXIT](GATES.md#p0-exit), [P1-T004](phase-1/P1-T004.md)                                                                                                                                                                                                                                                                                                                                                                                                                    |
| [P1-T006](phase-1/P1-T006.md) | 1     | execution                              | [P0-EXIT](GATES.md#p0-exit), [P1-T005](phase-1/P1-T005.md), [P1-T010](phase-1/P1-T010.md)                                                                                                                                                                                                                                                                                                                                                                                     |
| [P1-T007](phase-1/P1-T007.md) | 1     | execution                              | [P0-EXIT](GATES.md#p0-exit), [P1-T001](phase-1/P1-T001.md), [P1-T010](phase-1/P1-T010.md)                                                                                                                                                                                                                                                                                                                                                                                     |
| [P1-T008](phase-1/P1-T008.md) | 1     | execution                              | [P0-EXIT](GATES.md#p0-exit), [P1-T006](phase-1/P1-T006.md)                                                                                                                                                                                                                                                                                                                                                                                                                    |
| [P1-T009](phase-1/P1-T009.md) | 1     | execution                              | [P0-EXIT](GATES.md#p0-exit), [P1-T001](phase-1/P1-T001.md), [P1-T010](phase-1/P1-T010.md)                                                                                                                                                                                                                                                                                                                                                                                     |
| [P1-T010](phase-1/P1-T010.md) | 1     | execution                              | [P0-EXIT](GATES.md#p0-exit), [P1-T001](phase-1/P1-T001.md)                                                                                                                                                                                                                                                                                                                                                                                                                    |
| [P1-T011](phase-1/P1-T011.md) | 1     | execution                              | [P0-EXIT](GATES.md#p0-exit), [P1-T001](phase-1/P1-T001.md), [P1-T002](phase-1/P1-T002.md), [P1-T006](phase-1/P1-T006.md), [P1-T007](phase-1/P1-T007.md), [P1-T008](phase-1/P1-T008.md), [P1-T009](phase-1/P1-T009.md), [P1-T010](phase-1/P1-T010.md)                                                                                                                                                                                                                          |
| [P1-T012](phase-1/P1-T012.md) | 1     | execution                              | [P0-EXIT](GATES.md#p0-exit), [P1-T002](phase-1/P1-T002.md), [P1-T003](phase-1/P1-T003.md), [P1-T004](phase-1/P1-T004.md), [P1-T005](phase-1/P1-T005.md), [P1-T006](phase-1/P1-T006.md), [P1-T007](phase-1/P1-T007.md), [P1-T008](phase-1/P1-T008.md), [P1-T009](phase-1/P1-T009.md), [P1-T010](phase-1/P1-T010.md), [P1-T011](phase-1/P1-T011.md)                                                                                                                             |
| [P2-T001](phase-2/P2-T001.md) | 2     | outline                                | [P0-EXIT](GATES.md#p0-exit)                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| [P2-T002](phase-2/P2-T002.md) | 2     | outline                                | [P1-EXIT](GATES.md#p1-exit)                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| [P2-T003](phase-2/P2-T003.md) | 2     | outline                                | [P1-EXIT](GATES.md#p1-exit), [P2-T002](phase-2/P2-T002.md)                                                                                                                                                                                                                                                                                                                                                                                                                    |
| [P2-T004](phase-2/P2-T004.md) | 2     | outline                                | [P1-EXIT](GATES.md#p1-exit), [P2-T002](phase-2/P2-T002.md)                                                                                                                                                                                                                                                                                                                                                                                                                    |
| [P2-T005](phase-2/P2-T005.md) | 2     | outline                                | [P1-EXIT](GATES.md#p1-exit), [P2-T001](phase-2/P2-T001.md), [P2-T003](phase-2/P2-T003.md)                                                                                                                                                                                                                                                                                                                                                                                     |
| [P2-T006](phase-2/P2-T006.md) | 2     | outline                                | [P1-EXIT](GATES.md#p1-exit), [P2-T005](phase-2/P2-T005.md), [P2-T004](phase-2/P2-T004.md)                                                                                                                                                                                                                                                                                                                                                                                     |
| [P2-T007](phase-2/P2-T007.md) | 2     | outline                                | [P1-EXIT](GATES.md#p1-exit), [P2-T005](phase-2/P2-T005.md)                                                                                                                                                                                                                                                                                                                                                                                                                    |
| [P2-T008](phase-2/P2-T008.md) | 2     | outline                                | [P1-EXIT](GATES.md#p1-exit), [P2-T005](phase-2/P2-T005.md)                                                                                                                                                                                                                                                                                                                                                                                                                    |
| [P2-T009](phase-2/P2-T009.md) | 2     | outline                                | [P1-EXIT](GATES.md#p1-exit), [P2-T005](phase-2/P2-T005.md)                                                                                                                                                                                                                                                                                                                                                                                                                    |
| [P2-T010](phase-2/P2-T010.md) | 2     | outline                                | [P1-EXIT](GATES.md#p1-exit), [P2-T005](phase-2/P2-T005.md), [P2-T008](phase-2/P2-T008.md)                                                                                                                                                                                                                                                                                                                                                                                     |
| [P2-T011](phase-2/P2-T011.md) | 2     | outline                                | [P1-EXIT](GATES.md#p1-exit), [P2-T002](phase-2/P2-T002.md)                                                                                                                                                                                                                                                                                                                                                                                                                    |
| [P2-T012](phase-2/P2-T012.md) | 2     | outline                                | [P1-EXIT](GATES.md#p1-exit), [P2-T002](phase-2/P2-T002.md), [P2-T004](phase-2/P2-T004.md)                                                                                                                                                                                                                                                                                                                                                                                     |
| [P2-T013](phase-2/P2-T013.md) | 2     | outline                                | [P1-EXIT](GATES.md#p1-exit), [P2-T002](phase-2/P2-T002.md)                                                                                                                                                                                                                                                                                                                                                                                                                    |
| [P2-T014](phase-2/P2-T014.md) | 2     | outline                                | [P1-EXIT](GATES.md#p1-exit), [P2-T003](phase-2/P2-T003.md), [P2-T004](phase-2/P2-T004.md), [P2-T011](phase-2/P2-T011.md)                                                                                                                                                                                                                                                                                                                                                      |
| [P2-T015](phase-2/P2-T015.md) | 2     | outline                                | [P1-EXIT](GATES.md#p1-exit), [P2-T001](phase-2/P2-T001.md), [P2-T002](phase-2/P2-T002.md), [P2-T003](phase-2/P2-T003.md), [P2-T004](phase-2/P2-T004.md), [P2-T005](phase-2/P2-T005.md), [P2-T006](phase-2/P2-T006.md), [P2-T007](phase-2/P2-T007.md), [P2-T008](phase-2/P2-T008.md), [P2-T009](phase-2/P2-T009.md), [P2-T010](phase-2/P2-T010.md), [P2-T011](phase-2/P2-T011.md), [P2-T012](phase-2/P2-T012.md), [P2-T013](phase-2/P2-T013.md), [P2-T014](phase-2/P2-T014.md) |
| [P2-T016](phase-2/P2-T016.md) | 2     | execution                              | [P1-EXIT](GATES.md#p1-exit)                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| [P2-T017](phase-2/P2-T017.md) | 2     | execution                              | [P1-EXIT](GATES.md#p1-exit)                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| [P2-T018](phase-2/P2-T018.md) | 2     | execution                              | [P1-EXIT](GATES.md#p1-exit), [P2-T004](phase-2/P2-T004.md)                                                                                                                                                                                                                                                                                                                                                                                                                    |
| [P2-T019](phase-2/P2-T019.md) | 2     | execution                              | [P1-EXIT](GATES.md#p1-exit), [P2-T005](phase-2/P2-T005.md)                                                                                                                                                                                                                                                                                                                                                                                                                    |
| [P2-T020](phase-2/P2-T020.md) | 2     | execution                              | [P1-EXIT](GATES.md#p1-exit), [P2-T005](phase-2/P2-T005.md), [P2-T006](phase-2/P2-T006.md)                                                                                                                                                                                                                                                                                                                                                                                     |
| [P2-T021](phase-2/P2-T021.md) | 2     | execution                              | [P1-EXIT](GATES.md#p1-exit), [P2-T005](phase-2/P2-T005.md)                                                                                                                                                                                                                                                                                                                                                                                                                    |
| [P2-T035](phase-2/P2-T035.md) | 2     | execution                              | [P2-EXIT](GATES.md#p2-exit), [P2-T007](phase-2/P2-T007.md), [P2-T009](phase-2/P2-T009.md), [P2-T025](phase-2/P2-T025.md), [P2-T026](phase-2/P2-T026.md), [P3-EXIT](GATES.md#p3-exit), [P5-EXIT](GATES.md#p5-exit)                                                                                                                                                                                                                                                             |
| [P2-T036](phase-2/P2-T036.md) | 2     | execution                              | [P2-EXIT](GATES.md#p2-exit), [P2-T035](phase-2/P2-T035.md)                                                                                                                                                                                                                                                                                                                                                                                                                    |
| [P2-T037](phase-2/P2-T037.md) | 2     | execution                              | [P2-T036](phase-2/P2-T036.md), [P2-T035](phase-2/P2-T035.md)                                                                                                                                                                                                                                                                                                                                                                                                                  |
| [P2-T038](phase-2/P2-T038.md) | 2     | execution                              | [P2-T037](phase-2/P2-T037.md), [P2-T016](phase-2/P2-T016.md), [P2-T026](phase-2/P2-T026.md), [P7-T008](phase-7/P7-T008.md)                                                                                                                                                                                                                                                                                                                                                    |
| [P2-T039](phase-2/P2-T039.md) | 2     | execution                              | [P2-T038](phase-2/P2-T038.md)                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| [P2-T040](phase-2/P2-T040.md) | 2     | execution                              | [P2-T039](phase-2/P2-T039.md)                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| [P2-T041](phase-2/P2-T041.md) | 2     | execution                              | P0-T016, P2-T002, P2-T003, P2-T013, P2-EXIT, P3-T001, P4-T009                                                                                                                                                                                                                                                                                                                                                                                                                 |
| [P2-T042](phase-2/P2-T042.md) | 2     | execution                              | P2-EXIT, P2-T041, P2-T004, P2-T010, P2-T011, P2-T040, P5-EXIT, P6-EXIT, P7-T002, P7-EXIT                                                                                                                                                                                                                                                                                                                                                                                      |
| [P2-T043](phase-2/P2-T043.md) | 2     | execution                              | P2-EXIT, P2-T034, P2-T042, P5-T003                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| [P2-T044](phase-2/P2-T044.md) | 2     | execution                              | P2-EXIT, P2-T008, P2-T043, P3-EXIT, P3-T005, P3-T008, P3-T009, P3-T011, P5-T003                                                                                                                                                                                                                                                                                                                                                                                               |
| [P3-T001](phase-3/P3-T001.md) | 3     | outline                                | [P2-EXIT](GATES.md#p2-exit)                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| [P3-T002](phase-3/P3-T002.md) | 3     | outline                                | [P2-EXIT](GATES.md#p2-exit), [P3-T001](phase-3/P3-T001.md), [P2-T016](phase-2/P2-T016.md), [P2-T017](phase-2/P2-T017.md), [P2-T018](phase-2/P2-T018.md), [P2-T019](phase-2/P2-T019.md), [P2-T020](phase-2/P2-T020.md), [P2-T021](phase-2/P2-T021.md)                                                                                                                                                                                                                          |
| [P3-T003](phase-3/P3-T003.md) | 3     | outline                                | [P2-EXIT](GATES.md#p2-exit), [P3-T002](phase-3/P3-T002.md)                                                                                                                                                                                                                                                                                                                                                                                                                    |
| [P3-T004](phase-3/P3-T004.md) | 3     | outline                                | [P2-EXIT](GATES.md#p2-exit), [P3-T001](phase-3/P3-T001.md)                                                                                                                                                                                                                                                                                                                                                                                                                    |
| [P3-T005](phase-3/P3-T005.md) | 3     | outline                                | [P2-EXIT](GATES.md#p2-exit), [P3-T002](phase-3/P3-T002.md), [P3-T003](phase-3/P3-T003.md), [P3-T004](phase-3/P3-T004.md)                                                                                                                                                                                                                                                                                                                                                      |
| [P3-T006](phase-3/P3-T006.md) | 3     | execution                              | [P2-EXIT](GATES.md#p2-exit), [P3-T005](phase-3/P3-T005.md)                                                                                                                                                                                                                                                                                                                                                                                                                    |
| [P3-T007](phase-3/P3-T007.md) | 3     | execution                              | [P2-EXIT](GATES.md#p2-exit), [P3-T005](phase-3/P3-T005.md)                                                                                                                                                                                                                                                                                                                                                                                                                    |
| [P3-T008](phase-3/P3-T008.md) | 3     | execution                              | [P2-EXIT](GATES.md#p2-exit), [P3-T006](phase-3/P3-T006.md), [P3-T007](phase-3/P3-T007.md), [P3-T011](phase-3/P3-T011.md)                                                                                                                                                                                                                                                                                                                                                      |
| [P3-T009](phase-3/P3-T009.md) | 3     | execution                              | [P2-EXIT](GATES.md#p2-exit), [P3-T008](phase-3/P3-T008.md)                                                                                                                                                                                                                                                                                                                                                                                                                    |
| [P3-T010](phase-3/P3-T010.md) | 3     | outline                                | [P2-EXIT](GATES.md#p2-exit), [P3-T004](phase-3/P3-T004.md), [P3-T005](phase-3/P3-T005.md)                                                                                                                                                                                                                                                                                                                                                                                     |
| [P3-T011](phase-3/P3-T011.md) | 3     | outline                                | [P2-EXIT](GATES.md#p2-exit), [P3-T001](phase-3/P3-T001.md), [P3-T002](phase-3/P3-T002.md)                                                                                                                                                                                                                                                                                                                                                                                     |
| [P3-T012](phase-3/P3-T012.md) | 3     | execution                              | [P2-EXIT](GATES.md#p2-exit), [P3-T001](phase-3/P3-T001.md), [P3-T006](phase-3/P3-T006.md), [P3-T010](phase-3/P3-T010.md)                                                                                                                                                                                                                                                                                                                                                      |
| [P3-T013](phase-3/P3-T013.md) | 3     | outline                                | [P2-EXIT](GATES.md#p2-exit), [P3-T008](phase-3/P3-T008.md), [P3-T010](phase-3/P3-T010.md)                                                                                                                                                                                                                                                                                                                                                                                     |
| [P3-T014](phase-3/P3-T014.md) | 3     | outline                                | [P2-EXIT](GATES.md#p2-exit), [P3-T001](phase-3/P3-T001.md), [P3-T002](phase-3/P3-T002.md), [P3-T003](phase-3/P3-T003.md), [P3-T004](phase-3/P3-T004.md), [P3-T005](phase-3/P3-T005.md), [P3-T006](phase-3/P3-T006.md), [P3-T007](phase-3/P3-T007.md), [P3-T008](phase-3/P3-T008.md), [P3-T009](phase-3/P3-T009.md), [P3-T010](phase-3/P3-T010.md), [P3-T011](phase-3/P3-T011.md), [P3-T012](phase-3/P3-T012.md), [P3-T013](phase-3/P3-T013.md)                                |
| [P4-T001](phase-4/P4-T001.md) | 4     | execution                              | [P1-EXIT](GATES.md#p1-exit), [P3-EXIT](GATES.md#p3-exit)                                                                                                                                                                                                                                                                                                                                                                                                                      |
| [P4-T002](phase-4/P4-T002.md) | 4     | outline                                | [P1-EXIT](GATES.md#p1-exit), [P4-T001](phase-4/P4-T001.md)                                                                                                                                                                                                                                                                                                                                                                                                                    |
| [P4-T003](phase-4/P4-T003.md) | 4     | outline                                | [P1-EXIT](GATES.md#p1-exit), [P4-T002](phase-4/P4-T002.md)                                                                                                                                                                                                                                                                                                                                                                                                                    |
| [P4-T004](phase-4/P4-T004.md) | 4     | outline                                | [P3-EXIT](GATES.md#p3-exit), [P4-T001](phase-4/P4-T001.md)                                                                                                                                                                                                                                                                                                                                                                                                                    |
| [P4-T005](phase-4/P4-T005.md) | 4     | outline                                | [P3-EXIT](GATES.md#p3-exit), [P4-T004](phase-4/P4-T004.md)                                                                                                                                                                                                                                                                                                                                                                                                                    |
| [P4-T006](phase-4/P4-T006.md) | 4     | outline                                | [P3-EXIT](GATES.md#p3-exit), [P4-T003](phase-4/P4-T003.md), [P4-T005](phase-4/P4-T005.md)                                                                                                                                                                                                                                                                                                                                                                                     |
| [P4-T007](phase-4/P4-T007.md) | 4     | outline                                | [P3-EXIT](GATES.md#p3-exit), [P4-T002](phase-4/P4-T002.md), [P4-T004](phase-4/P4-T004.md)                                                                                                                                                                                                                                                                                                                                                                                     |
| [P4-T008](phase-4/P4-T008.md) | 4     | outline                                | [P3-EXIT](GATES.md#p3-exit), [P4-T003](phase-4/P4-T003.md), [P4-T005](phase-4/P4-T005.md), [P4-T006](phase-4/P4-T006.md), [P4-T007](phase-4/P4-T007.md)                                                                                                                                                                                                                                                                                                                       |
| [P4-T009](phase-4/P4-T009.md) | 4     | execution                              | [P4-EXIT](GATES.md#p4-exit), [P4-T003](phase-4/P4-T003.md), [P2-T003](phase-2/P2-T003.md)                                                                                                                                                                                                                                                                                                                                                                                     |
| [P5-T001](phase-5/P5-T001.md) | 5     | outline                                | [P4-EXIT](GATES.md#p4-exit)                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| [P5-T002](phase-5/P5-T002.md) | 5     | execution                              | [P4-EXIT](GATES.md#p4-exit), [P5-T001](phase-5/P5-T001.md)                                                                                                                                                                                                                                                                                                                                                                                                                    |
| [P5-T003](phase-5/P5-T003.md) | 5     | execution                              | [P4-EXIT](GATES.md#p4-exit), [P5-T002](phase-5/P5-T002.md)                                                                                                                                                                                                                                                                                                                                                                                                                    |
| [P5-T004](phase-5/P5-T004.md) | 5     | outline                                | [P4-EXIT](GATES.md#p4-exit), [P5-T003](phase-5/P5-T003.md)                                                                                                                                                                                                                                                                                                                                                                                                                    |
| [P5-T005](phase-5/P5-T005.md) | 5     | outline                                | [P4-EXIT](GATES.md#p4-exit), [P5-T004](phase-5/P5-T004.md)                                                                                                                                                                                                                                                                                                                                                                                                                    |
| [P6-T001](phase-6/P6-T001.md) | 6     | execution                              | [P4-EXIT](GATES.md#p4-exit)                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| [P6-T002](phase-6/P6-T002.md) | 6     | execution                              | [P4-EXIT](GATES.md#p4-exit), [P6-T001](phase-6/P6-T001.md)                                                                                                                                                                                                                                                                                                                                                                                                                    |
| [P6-T003](phase-6/P6-T003.md) | 6     | execution                              | [P4-EXIT](GATES.md#p4-exit), [P6-T002](phase-6/P6-T002.md)                                                                                                                                                                                                                                                                                                                                                                                                                    |
| [P6-T004](phase-6/P6-T004.md) | 6     | execution                              | [P4-EXIT](GATES.md#p4-exit), [P6-T002](phase-6/P6-T002.md)                                                                                                                                                                                                                                                                                                                                                                                                                    |
| [P6-T005](phase-6/P6-T005.md) | 6     | execution                              | [P4-EXIT](GATES.md#p4-exit), [P6-T003](phase-6/P6-T003.md)                                                                                                                                                                                                                                                                                                                                                                                                                    |
| [P6-T006](phase-6/P6-T006.md) | 6     | execution                              | [P4-EXIT](GATES.md#p4-exit), [P6-T004](phase-6/P6-T004.md), [P6-T005](phase-6/P6-T005.md)                                                                                                                                                                                                                                                                                                                                                                                     |
| [P6-T007](phase-6/P6-T007.md) | 6     | execution                              | [P4-EXIT](GATES.md#p4-exit), [P6-T006](phase-6/P6-T006.md)                                                                                                                                                                                                                                                                                                                                                                                                                    |
| [P7-T001](phase-7/P7-T001.md) | 7     | execution                              | [P4-EXIT](GATES.md#p4-exit)                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| [P7-T002](phase-7/P7-T002.md) | 7     | execution                              | [P4-EXIT](GATES.md#p4-exit), [P7-T001](phase-7/P7-T001.md)                                                                                                                                                                                                                                                                                                                                                                                                                    |
| [P7-T003](phase-7/P7-T003.md) | 7     | execution                              | [P4-EXIT](GATES.md#p4-exit), [P7-T001](phase-7/P7-T001.md)                                                                                                                                                                                                                                                                                                                                                                                                                    |
| [P7-T004](phase-7/P7-T004.md) | 7     | execution                              | [P4-EXIT](GATES.md#p4-exit), [P7-T003](phase-7/P7-T003.md)                                                                                                                                                                                                                                                                                                                                                                                                                    |
| [P7-T005](phase-7/P7-T005.md) | 7     | execution                              | [P4-EXIT](GATES.md#p4-exit), [P7-T004](phase-7/P7-T004.md)                                                                                                                                                                                                                                                                                                                                                                                                                    |
| [P7-T006](phase-7/P7-T006.md) | 7     | execution                              | [P4-EXIT](GATES.md#p4-exit), [P7-T002](phase-7/P7-T002.md), [P7-T005](phase-7/P7-T005.md)                                                                                                                                                                                                                                                                                                                                                                                     |
| [P7-T007](phase-7/P7-T007.md) | 7     | execution                              | [P7-T006](phase-7/P7-T006.md)                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| [P7-T008](phase-7/P7-T008.md) | 7     | execution                              | [P7-EXIT](GATES.md#p7-exit)                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| [P7-T009](phase-7/P7-T009.md) | 7     | execution                              | [P7-T008](phase-7/P7-T008.md)                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| [P8-T001](phase-8/P8-T001.md) | 8     | execution（Done / self_review_passed） | [P4-EXIT](GATES.md#p4-exit)                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| [P8-T002](phase-8/P8-T002.md) | 8     | execution（Done / self_review_passed） | [P4-EXIT](GATES.md#p4-exit), [P8-T001](phase-8/P8-T001.md)                                                                                                                                                                                                                                                                                                                                                                                                                    |
| [P8-T003](phase-8/P8-T003.md) | 8     | execution                              | [P4-EXIT](GATES.md#p4-exit), [P8-T002](phase-8/P8-T002.md)                                                                                                                                                                                                                                                                                                                                                                                                                    |
| [P8-T004](phase-8/P8-T004.md) | 8     | execution（Done / self_review_passed） | [P4-EXIT](GATES.md#p4-exit)                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| [P8-T005](phase-8/P8-T005.md) | 8     | outline                                | [P4-EXIT](GATES.md#p4-exit), [P8-T004](phase-8/P8-T004.md)                                                                                                                                                                                                                                                                                                                                                                                                                    |
| [P8-T006](phase-8/P8-T006.md) | 8     | execution                              | [P4-EXIT](GATES.md#p4-exit), [P8-T003](phase-8/P8-T003.md), [P8-T005](phase-8/P8-T005.md), [P5-EXIT](GATES.md#p5-exit), [P6-EXIT](GATES.md#p6-exit), [P7-EXIT](GATES.md#p7-exit)                                                                                                                                                                                                                                                                                              |
| [P8-T007](phase-8/P8-T007.md) | 8     | execution（阶段退出后整改）            | [P8-EXIT](GATES.md#p8-exit), [P2-T052](phase-2/P2-T052.md)                                                                                                                                                                                                                                                                                                                                                                                                                    |

## 调度与变更

依赖满足不自动构成实现授权。领取明确指定的 Ready 项，记录 Owner/基线；完成后提交 Review，复核后 Done。下一任务仅列为候选。契约变化时检查直接/传递依赖的规格，更新注册表、目标任务与本表，禁止删去失败证据来放行 Gate。

## 文档链接增补依赖（2026-11-16）

仅规划，全部 Planned；[Spec](../design/document-links-spec.md)。P2-T047 → P3-T015 → P2-T048 → P2-T049；P3-T016 单独依赖 P3-T015，设计完成不授权实施。完整历史前置依赖以 registry 为准。首项候选 [P2-T047](phase-2/P2-T047.md)，待用户实施授权并复核依赖证据后转 Ready；[新会话提示词](handoffs/P2-T047-next-session.md)。本批不重开 P2/P3/P8 历史 Gate。

## 空间与组织设置增补（2026-11-16）

[计划](../plans/settings-completion-plan.md)。全部初始 Planned，未授权实施。

- P2-T050 ← P2-EXIT, P1-T002, P7-T001, P2-T046
- P2-T051 ← P2-T050
- P7-T010 ← P7-EXIT, P7-T009, P2-T046
- P7-T011 ← P7-T010
- P2-T052 ← P2-T051, P7-T011

## 2026-11-17 P2-E16 管理端统一改造

[实施计划](../plans/admin-ui-system-plan.md)；全部 execution / Planned，下一候选 T053，依赖须现场复核。历史 Gate 不重开。

| Issue                         | Depends on                                                                      |
| ----------------------------- | ------------------------------------------------------------------------------- |
| [P2-T053](phase-2/P2-T053.md) | P2-EXIT, P7-EXIT, P8-T007, P2-T046, P2-T052, P3-T019                            |
| [P2-T054](phase-2/P2-T054.md) | P2-T053                                                                         |
| [P2-T055](phase-2/P2-T055.md) | P2-T054                                                                         |
| [P2-T056](phase-2/P2-T056.md) | P2-T055                                                                         |
| [P2-T057](phase-2/P2-T057.md) | P2-T056                                                                         |
| [P2-T058](phase-2/P2-T058.md) | P2-T056, P7-EXIT, P7-T011                                                       |
| [P2-T059](phase-2/P2-T059.md) | P2-T056, P5-EXIT                                                                |
| [P2-T060](phase-2/P2-T060.md) | P2-T056, P2-T052, P8-EXIT                                                       |
| [P2-T061](phase-2/P2-T061.md) | P2-T056, P2-T040                                                                |
| [P2-T062](phase-2/P2-T062.md) | P2-T056, P6-EXIT                                                                |
| [P2-T063](phase-2/P2-T063.md) | P2-T056, P3-EXIT, P3-T019                                                       |
| [P2-T064](phase-2/P2-T064.md) | P2-T057, P2-T059, P2-T061                                                       |
| [P2-T065](phase-2/P2-T065.md) | P2-T064, P2-T063, P2-T062                                                       |
| [P2-T066](phase-2/P2-T066.md) | P2-T057, P2-T058, P2-T059, P2-T060, P2-T061, P2-T062, P2-T063, P2-T064, P2-T065 |
| [P2-T067](phase-2/P2-T067.md) | P2-T066                                                                         |

## 2026-11-18 P2-E17 实体短 ID 策略与管理端可读性治理

六项均为 `Done / self_review_passed`。Phase C-2 完成本地退出验收。[实施计划](../plans/id-readability-plan.md) · [P2-T073 验证证据](evidence/P2-T073.md)

| Issue                         | Depends on       |
| ----------------------------- | ---------------- |
| [P2-T068](phase-2/P2-T068.md) | P2-T067          |
| [P2-T069](phase-2/P2-T069.md) | P2-T068          |
| [P2-T070](phase-2/P2-T070.md) | P2-T069, P3-EXIT |
| [P2-T071](phase-2/P2-T071.md) | P2-T068, P8-EXIT |
| [P2-T072](phase-2/P2-T072.md) | P2-T070, P2-T071 |
| [P2-T073](phase-2/P2-T073.md) | P2-T069, P2-T072 |

## 2026-11-19 P3-E05 统一站点渲染运行时、受管访问入口与后台直达闭环

六项均已 Done / `self_review_passed`（自审），批次于 2026-11-20 收口；证据 [P3-T025](evidence/P3-T025.md)。[实施计划](../plans/site-runtime-delivery-plan.md) · [Spec](../design/site-runtime-and-entrypoints-spec.md) · [ADR-053](../adr/ADR-053-unified-site-runtime-and-entrypoints.md)

| Issue                         | Depends on                         |
| ----------------------------- | ---------------------------------- |
| [P3-T020](phase-3/P3-T020.md) | P3-EXIT, P3-T018, P7-EXIT, P2-T073 |
| [P3-T021](phase-3/P3-T021.md) | P3-T020                            |
| [P3-T022](phase-3/P3-T022.md) | P3-T021, P7-T009, P8-EXIT          |
| [P3-T023](phase-3/P3-T023.md) | P3-T020, P2-T067                   |
| [P3-T024](phase-3/P3-T024.md) | P3-T020, P3-T023, P2-T067          |
| [P3-T025](phase-3/P3-T025.md) | P3-T022, P3-T024                   |

## 2026-11-20 P3-E06 站点访问入口生命周期：还原与释放

`P3-T026` 与 `P3-T027` 均已完成（Done / `self_review_passed`，证据 [P3-T026](evidence/P3-T026.md)、[P3-T027](evidence/P3-T027.md)）；`P3-E06` 联合收口已于 2026-11-20 完成（真实栈联合验收，自审，证据 [P3-E06](evidence/P3-E06.md)），不重开 `P3-EXIT` 历史结论。[实施计划](../plans/site-entrypoint-lifecycle-plan.md) · [Spec](../design/site-entrypoint-lifecycle-spec.md) · [ADR-053 增补](../adr/ADR-053-unified-site-runtime-and-entrypoints.md#addendum-2026-11-20--访问入口生命周期撤销还原与释放p3-e06-规划)

| Issue                         | Depends on               |
| ----------------------------- | ------------------------ |
| [P3-T026](phase-3/P3-T026.md) | P3-T024, P3-T025（Done） |
| [P3-T027](phase-3/P3-T027.md) | P3-T026（Done）          |

## 2026-11-20 P3-E07 部署打包收口：管理端嵌入 Core 与三单元交付

`P3-T028` 管理端内嵌 `/admin` 与 `P3-T029` renderer/Go 镜像 + compose `apps` profile 均已完成（Done / `self_review_passed`，零契约变更，证据 [P3-T028](evidence/P3-T028.md)、[P3-T029](evidence/P3-T029.md)）；批次门槛复核已于 2026-11-20 在基线 `76b607e` 上完成，交付验证全部复现（容器 e2e 15 PASS、`core:integration` 3549/189/1493、admin 565、renderer 104、契约与 lint 全 0），Pass / `self_review_passed`（自审，证据 [P3-E07](evidence/P3-E07.md)）。后续由用户调度。[实施计划](../plans/deployment-packaging-plan.md) · [Spec](../design/deployment-packaging-spec.md) · [ADR-054](../adr/ADR-054-console-embedding-and-deployment-packaging.md)

| Issue                         | Depends on                       |
| ----------------------------- | -------------------------------- |
| [P3-T028](phase-3/P3-T028.md) | P7-T009（Done）                  |
| [P3-T029](phase-3/P3-T029.md) | P3-T028（Done）, P3-T025（Done） |

## 2026-11-20 P3-E08 站点 slug 与默认托管地址 1:1 派生收敛

`P3-T030`（迁移/契约/Core）与 `P3-T031`（Admin/联合验收）于 2026-11-20 登记，均已 Done / `self_review_passed`（自审，非独立审查；证据 [P3-T030](evidence/P3-T030.md)、[P3-T031](evidence/P3-T031.md)）。目标语义：`managed_default` 改为 slug 一对一原地派生（无撤销/还原/释放），`custom_domain`/`external` 保留三态生命周期；`sites.slug` 组织内唯一，`(host, basePath)` 地址空间全局唯一。[实施计划](../plans/site-slug-derived-address-plan.md) · [ADR-053 增补](../adr/ADR-053-unified-site-runtime-and-entrypoints.md#addendum-2026-11-20--站点-slug-与默认托管地址-11-派生p3-e08-规划)

| Issue                         | Depends on                       |
| ----------------------------- | -------------------------------- |
| [P3-T030](phase-3/P3-T030.md) | P3-T025（Done）, P3-T027（Done） |
| [P3-T031](phase-3/P3-T031.md) | P3-T030                          |

## 2026-11-21 P3-E09 作者侧文档链接、发布期降级与冻结段落摘录

`P3-T032`～`P3-T036` 于 2026-11-21 登记；`P3-T032`、`P3-T033`、`P3-T034`、`P3-T035` 已完成（Done / `self_review_passed`，自审，证据 [P3-T032](evidence/P3-T032.md)、[P3-T033](evidence/P3-T033.md)、[P3-T034](evidence/P3-T034.md)、[P3-T035](evidence/P3-T035.md)），`P3-T036` 已完成（Done / `self_review_passed`，自审，证据 [P3-T036](evidence/P3-T036.md)）。按 [ADR-055](../adr/ADR-055-author-centric-document-links-and-excerpts.md) 退役 ADR-049 跨站点引用：KDoc 保持 V1，`documentRef` 要求 `blockId`；Publication 升 V2 并新增冻结 `excerpts[]`；文档间链接目标缺失退化为作者文字且不阻断构建；跨站点语法/入口/follow-arrive/handoff/三张表整体删除，旧 V2 内容按[实施计划](../plans/document-links-excerpts-plan.md)清理。T032 合同/迁移、T033 Core/Worker 构建语义、T034 Admin 编校与站点预览、T035 Reader V2 浮层与跨站运行时代码删除、T036 真实栈联合验收与数据清理演练均已落地；P3-E09 批次已收口。

| Issue                         | Depends on                                                                  |
| ----------------------------- | --------------------------------------------------------------------------- |
| [P3-T032](phase-3/P3-T032.md) | P3-T031（Done）；T032 本身 Done / `self_review_passed`                      |
| [P3-T033](phase-3/P3-T033.md) | P3-T032（Done）；T033 本身 Done / `self_review_passed`                      |
| [P3-T034](phase-3/P3-T034.md) | P3-T032, P3-T033（Done）；T034 本身 Done / `self_review_passed`             |
| [P3-T035](phase-3/P3-T035.md) | P3-T032, P3-T033（Done）；T035 本身 Done / `self_review_passed`             |
| [P3-T036](phase-3/P3-T036.md) | P3-T033, P3-T034, P3-T035（均 Done）；T036 本身 Done / `self_review_passed` |

P3-E09 五项全部 Done / `self_review_passed`（自审）；批次已收口。

## 2026-11-23 P2-E19 彻底退役项目产品版本（ProjectVersion）与 Publication V3 升级

`P2-T080`～`P2-T085` 于 2026-11-23 登记并已全部完成（六项均 `Done` / `self_review_passed`，自审；批次收口证据 [P2-T085](evidence/P2-T085.md)）。按 [ADR-057](../adr/ADR-057-retire-product-versions-and-publication-v3.md) 彻底退役 `ProjectVersion`（Superseded ADR-013，废止冻结规则 #8），新立 Publication V3 与 FAQ Payload V3（V1/V2 保留只读与回滚兼容），OpenAPI 升级至 `0.80.0`，迁移 `0060` 原地清理 3 表 1 枚举与关联列并清洗 `sites.draft`。[Spec](../design/retire-product-versions-spec.md) · [实施计划](../plans/retire-product-versions-plan.md) · [首项交接](handoffs/P2-T080-next-session.md)

| Issue                         | Depends on                                  |
| ----------------------------- | ------------------------------------------- |
| [P2-T080](phase-2/P2-T080.md) | P2-EXIT（Done）, P2-T079（Done）            |
| [P2-T081](phase-2/P2-T081.md) | P2-T080                                     |
| [P2-T082](phase-2/P2-T082.md) | P2-T080, P2-T081                            |
| [P2-T083](phase-2/P2-T083.md) | P2-T080, P2-T081, P2-T082                   |
| [P2-T084](phase-2/P2-T084.md) | P2-T081, P2-T082, P2-T083                   |
| [P2-T085](phase-2/P2-T085.md) | P2-T080, P2-T081, P2-T082, P2-T083, P2-T084 |

## 2026-11-24 P3-E10 站点模板体系、受控外观与读者端阅读体验升级

`P3-T038`～`P3-T043` 于 2026-11-24 立项登记，`P3-T038` 已 Done / `self_review_passed`（OpenAPI `0.81.0` / Publication V3 外观扩展 / 迁移 `0061`，证据 [P3-T038](evidence/P3-T038.md)），开放 `P3-T039`、`P3-T040`（`P3-T039`～`P3-T043` 仍为 `Planned` 待授权开工）。按 [ADR-058](../adr/ADR-058-site-templates-appearance-and-reader-ux.md) 落实 5 套双模式预设模板、受控外观 `SiteAppearance`、可折叠文档树（Folder 仅折叠 / 父文档可打开可折叠）与 4 项阅读交互；[Spec](../design/site-templates-spec.md) · [实施计划](../plans/site-templates-plan.md) · [首项交接](handoffs/P3-T038-next-session.md)

| Issue                         | Depends on                         |
| ----------------------------- | ---------------------------------- |
| [P3-T038](phase-3/P3-T038.md) | P3-T025（Done）, P2-T085（Done）   |
| [P3-T039](phase-3/P3-T039.md) | P3-T038                            |
| [P3-T040](phase-3/P3-T040.md) | P3-T038                            |
| [P3-T041](phase-3/P3-T041.md) | P3-T040                            |
| [P3-T042](phase-3/P3-T042.md) | P3-T039, P3-T040                   |
| [P3-T043](phase-3/P3-T043.md) | P3-T039, P3-T040, P3-T041, P3-T042 |

## 2026-11-25 P9-E02～P9-E04 Phase 9 AI 能力（先写作翻译、后知识问答）

`P9-T001`～`P9-T010` 于 2026-11-25 立项登记（保留 `P9-E01` 实时协同 Yjs 为 `Deferred`）。阶段 A（`P9-T001`～`P9-T006`）均已 `Done` / `self_review_passed`。2026-11-26 经用户确认，阶段 B（`P9-E04`：`P9-T007`～`P9-T010`）推后至 `P2-E20` 完成并合并回 `codex/phase-9-ai` 之后启动，迁移号顺延至 `0064`、OpenAPI 顺延至 `0.85.0`。[ADR-059](../adr/ADR-059-ai-authoring-translation-and-rag-knowledge-assistant.md) · [Spec](../design/ai-capabilities-spec.md) · [实施计划](../plans/ai-capabilities-plan.md) · [P9-T007 交接](handoffs/P9-T007-next-session.md)

| Issue                         | Depends on                                                                     |
| ----------------------------- | ------------------------------------------------------------------------------ |
| [P9-T001](phase-9/P9-T001.md) | P3-T043（Done）, P8-EXIT（Done）                                               |
| [P9-T002](phase-9/P9-T002.md) | P9-T001                                                                        |
| [P9-T003](phase-9/P9-T003.md) | P9-T002                                                                        |
| [P9-T004](phase-9/P9-T004.md) | P9-T002                                                                        |
| [P9-T005](phase-9/P9-T005.md) | P9-T003, P9-T004                                                               |
| [P9-T006](phase-9/P9-T006.md) | P9-T005                                                                        |
| [P9-T007](phase-9/P9-T007.md) | P9-T002（Done）, P9-T006（Done）, P2-T090（Done，已合并回 `codex/phase-9-ai`） |
| [P9-T008](phase-9/P9-T008.md) | P9-T003（Done）, P9-T007                                                       |
| [P9-T009](phase-9/P9-T009.md) | P9-T008                                                                        |
| [P9-T010](phase-9/P9-T010.md) | P9-T006（Done）, P9-T009                                                       |

## 2026-11-26 P2-E20 内容两级删除（回收站 → 彻底删除）、单语种移除与站点强制解绑

`P2-T086`～`P2-T090` 于 2026-11-26 立项登记，按 [ADR-060](../adr/ADR-060-content-deletion-trash-and-force-unbind.md) 为 Document（含单语种）、FAQ（含单语种）与 API 文档建立统一两级删除与回收站、文档子节点 `promote`/`cascade` 与活跃站点 `force:true` 同事务原子解绑（OpenAPI `0.84.0` / 迁移 `0063`）。已在 `codex/content-deletion-trash` 全部完成（Done / `self_review_passed`，联合验收证据 [P2-T090](evidence/P2-T090.md)）并合并回 `codex/phase-9-ai`。下一顺延候选为 [`P9-T007`](phase-9/P9-T007.md)（[交接](handoffs/P9-T007-next-session.md)，`Planned` 待授权）。[Spec](../design/content-deletion-and-trash-spec.md) · [实施计划](../plans/content-deletion-and-trash-plan.md)

| Issue                         | Depends on                       |
| ----------------------------- | -------------------------------- |
| [P2-T086](phase-2/P2-T086.md) | P2-T085（Done）, P9-T006（Done） |
| [P2-T087](phase-2/P2-T087.md) | P2-T086                          |
| [P2-T088](phase-2/P2-T088.md) | P2-T086                          |
| [P2-T089](phase-2/P2-T089.md) | P2-T087, P2-T088                 |
| [P2-T090](phase-2/P2-T090.md) | P2-T087, P2-T088, P2-T089        |

## 2026-11-27 P2-E21 管理端工作区空间优化与布局治理

`P2-T091`～`P2-T095` 于 2026-11-27 立项登记于分支 `codex/admin-workspace-layout`（零后端 / 零契约 / 零数据库迁移变更），五项均已完成（Done / `self_review_passed`，联合验收证据 [P2-T095](evidence/P2-T095.md)）。[Spec](../design/admin-workspace-layout-spec.md) · [实施计划](../plans/admin-workspace-layout-plan.md)

| Issue                         | Depends on                       |
| ----------------------------- | -------------------------------- |
| [P2-T091](phase-2/P2-T091.md) | P2-T078（Done）, P9-T010（Done） |
| [P2-T092](phase-2/P2-T092.md) | P2-T091                          |
| [P2-T093](phase-2/P2-T093.md) | P2-T091                          |
| [P2-T094](phase-2/P2-T094.md) | P2-T092, P2-T093                 |
| [P2-T095](phase-2/P2-T095.md) | P2-T094                          |

## 2026-11-27 P2-E22 复用内容（Snippet）双模式插入与解除关联

`P2-T096`～`P2-T098` 于 2026-11-27 立项登记、2026-11-28 批次收口（零后端 / 零 OpenAPI 契约 / 零 KDoc Schema / 零数据库迁移变更）。三项均 `Done` / `self_review_passed`（自审）：[P2-T096](phase-2/P2-T096.md) · [P2-T097](phase-2/P2-T097.md) · [P2-T098](phase-2/P2-T098.md)（真实栈 Chromium + `@axe-core/playwright` 连续两轮 `23/23 PASS / 0 unverified`，[证据](evidence/P2-T098.md)）。[Spec](../design/snippet-dual-mode-insertion-spec.md) · [实施计划](../plans/snippet-dual-mode-insertion-plan.md)

| Issue                         | Depends on                                        |
| ----------------------------- | ------------------------------------------------- |
| [P2-T096](phase-2/P2-T096.md) | P2-T010（Done）, P2-T034（Done）, P2-T094（Done） |
| [P2-T097](phase-2/P2-T097.md) | P2-T096                                           |
| [P2-T098](phase-2/P2-T098.md) | P2-T097                                           |

## 2026-11-28 P2-E23 文档差异对比重构（统一多视图富文本 Diff 与全屏专注模式）

`P2-T099`～`P2-T102` 于 2026-11-28 立项登记（零后端 / 零 OpenAPI 契约 / 零 KDoc Schema / 零 Publication / 零 `packages/kdoc-renderer` / 零数据库迁移变更）；四项已于 2026-11-28 全部 Done / `self_review_passed`（自审）收口，`P2-T102` 真实栈联合验收连续两轮 `44/44 PASS / 0 unverified / 0 pageerror`（[证据](evidence/P2-T102.md)）。批次收口交接见 [P2-E23-closeout-next-session.md](handoffs/P2-E23-closeout-next-session.md)；registry 中当前无 `Planned` / `Ready` / `In Progress` 任务。[Spec](../design/document-diff-redesign-spec.md) · [实施计划](../plans/document-diff-redesign-plan.md)

| Issue                         | Depends on                                                         |
| ----------------------------- | ------------------------------------------------------------------ |
| [P2-T099](phase-2/P2-T099.md) | P2-T010（Done）, P2-T034（Done）, P2-T094（Done）, P2-T098（Done） |
| [P2-T100](phase-2/P2-T100.md) | P2-T099                                                            |
| [P2-T101](phase-2/P2-T101.md) | P2-T100                                                            |
| [P2-T102](phase-2/P2-T102.md) | P2-T101                                                            |

## 2026-11-29 P2-E24 & P2-E25 管理端文档导入导出（Markdown / Word `.docx` / Typst PDF）

`P2-T103`～`P2-T113` 于 2026-11-29 完成 `/grill-me` 拍板与 `/plan` 批准立项（仅立项落盘，零业务代码/契约/迁移变更）。按两阶段交付：阶段 1 `P2-E24`（`P2-T103`～`P2-T108`，底座 + 全格式导出与整库带目录 Typst PDF，OpenAPI `0.88.0` / 迁移 `0066`）→ 阶段 2 `P2-E25`（`P2-T109`～`P2-T113`，全格式两步预检导入与双向对称建树，OpenAPI `0.89.0`）。`P2-T103` 已完成（`Done` / `self_review_passed`，自审）：OpenAPI `0.88.0` / 迁移 `0066`（66 迁移 / 133 表）；`P2-T104`（纯 Go 导出转换引擎）与 `P2-T105`（Typst PDF 出版引擎与 `worker` 离线容器升级）亦已完成（`Done` / `self_review_passed`，自审）；`P2-T106`（Core 导出 API、Worker 异步导出流水线与 24h 制品留存清理）已完成（`Done` / `self_review_passed`，自审；证据 [P2-T106.md](evidence/P2-T106.md)）；`P2-T107`（Admin-Web 全触点导出界面、整库配置弹窗与任务抽屉）亦已完成（`Done` / `self_review_passed`，自审；证据 [P2-T107.md](evidence/P2-T107.md)）；`P2-T108` 已完成（`Done` / `self_review_passed`，自审；阶段 1 真实栈联合验收连续两轮 38/38 PASS，证据 [P2-T108.md](evidence/P2-T108.md)、脚本 [P2-T108-acceptance.mjs](evidence/P2-T108-acceptance.mjs)、报告 [P2-T108-report.json](evidence/P2-T108-report.json)），阶段 1 `P2-E24` 收口；`P2-T109` 已完成阶段 2 导入契约收口（OpenAPI `0.89.0` / 242 操作 / 790 cases / 1802 protocol cases；4 个导入操作、27 个 Schema、5 个导入错误码与 19 项降级告警分类、策略先行护栏、零迁移变更；`Done` / `self_review_passed`，自审；证据 [P2-T109.md](evidence/P2-T109.md)）；`P2-T110` 已完成纯 Go 导入解析引擎（goldmark MD / 对称 ZIP 建树 / OOXML `.docx`，`Done` / `self_review_passed`，自审；证据 [P2-T110.md](evidence/P2-T110.md)）；`P2-T111` 已完成 Core 两步预检与落盘、图片 SHA-256 去重/SSRF 降级与 Worker 批量 ZIP 建树（`Done` / `self_review_passed`，自审；证据 [P2-T111.md](evidence/P2-T111.md)）；`P2-T112` 已完成 Admin-Web 两步导入向导与文档 `KdocDiffView` 覆盖对比 UI（`Done` / `self_review_passed`，自审；证据 [P2-T112.md](evidence/P2-T112.md)）。2026-11-30 用户直报插入 `P2-T114`（导出 PDF 排版调优、文内锚点跳转修复与模板 locale 文案）已完成（`Done` / `self_review_passed`，自审；证据 [P2-T114.md](evidence/P2-T114.md)）；阶段 2 收口项 `P2-T113`（阶段 2 文档导入全闭环与双向往返真实栈联合验收）已完成（`Done` / `self_review_passed`，自审；连续两轮真实隔离全栈全绿，覆盖单篇 `.md`/真实 `.docx` 两步预检导入、`Space → MD ZIP → 新 Space` 双向往返与同包 `documentLink` 跳转、图片 SHA-256 去重、外链 SSRF 降级、恶意归档/暂存过期拦截、覆盖 `If-Match` + `412` 冲突恢复、权限/归档/检索/Publication 零变化与 1440/390 × 明暗 axe 0；证据 [P2-T113.md](evidence/P2-T113.md)、脚本 [P2-T113-acceptance.mjs](evidence/P2-T113-acceptance.mjs)、报告 [P2-T113-report.json](evidence/P2-T113-report.json)），阶段 2 `P2-E25` 与文档导入导出体系（`P2-E24` + `P2-E25`）整体收口（交接 [P2-E25-closeout-next-session.md](handoffs/P2-E25-closeout-next-session.md)）。[ADR-061](../adr/ADR-061-document-import-export-and-typst-publishing.md) · [Spec](../design/document-import-export-spec.md) · [实施计划](../plans/document-import-export-plan.md)

| Issue                         | Depends on                                                                                    |
| ----------------------------- | --------------------------------------------------------------------------------------------- |
| [P2-T103](phase-2/P2-T103.md) | P2-T079（Done）, P2-T090（Done）, P2-T102（Done）→ **Done**                                   |
| [P2-T104](phase-2/P2-T104.md) | P2-T103（Done）→ **Done**                                                                     |
| [P2-T105](phase-2/P2-T105.md) | P2-T103（Done）→ **Done**                                                                     |
| [P2-T106](phase-2/P2-T106.md) | P2-T104（Done）, P2-T105（Done）→ **Done**                                                    |
| [P2-T107](phase-2/P2-T107.md) | P2-T106（Done）→ **Done**                                                                     |
| [P2-T108](phase-2/P2-T108.md) | P2-T107（Done）→ **Done**                                                                     |
| [P2-T109](phase-2/P2-T109.md) | P2-T108（Done）→ **Done**                                                                     |
| [P2-T110](phase-2/P2-T110.md) | P2-T109（Done）→ **Done**                                                                     |
| [P2-T111](phase-2/P2-T111.md) | P2-T110（Done）→ **Done**（`self_review_passed`，自审）                                       |
| [P2-T112](phase-2/P2-T112.md) | P2-T111（Done）→ **Done**（`self_review_passed`，自审）                                       |
| [P2-T114](phase-2/P2-T114.md) | P2-T104（Done）, P2-T105（Done）→ **Done**（2026-11-30 用户直报插入项，`self_review_passed`） |
| [P2-T113](phase-2/P2-T113.md) | P2-T112（Done）, P2-T114（Done）→ **Done**（`self_review_passed`，自审）                      |

## 2026-12-01 P2-E26 文档划词批注与异步评论体系

`P2-T115`～`P2-T120` 于 2026-12-01 完成产品边界对齐与立项规划落盘（零业务代码/契约/迁移变更）。OpenAPI 增量升至 `0.92.0`、前向迁移 `0068_document_annotations.sql`（68 迁移 / 137 表）。`P2-T115` 设为 `Ready`（待用户授权开工，交接 [P2-T115-next-session.md](handoffs/P2-T115-next-session.md)），`P2-T116`～`P2-T120` 设为 `Planned`。[ADR-062](../adr/ADR-062-document-inline-annotations-and-comments.md) · [Spec](../design/document-annotations-spec.md) · [实施计划](../plans/document-annotations-plan.md)

| Issue                         | Depends on                                                                                                 |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------- |
| [P2-T115](phase-2/P2-T115.md) | P2-T079（Done）, P2-T090（Done）, P2-T095（Done）, P2-T102（Done）→ **Done**（`self_review_passed`，自审） |
| [P2-T116](phase-2/P2-T116.md) | P2-T115（Done）→ **Done**（`self_review_passed`，自审）                                                    |
| [P2-T117](phase-2/P2-T117.md) | P2-T115（Done）→ **Ready**                                                                                 |
| [P2-T118](phase-2/P2-T118.md) | P2-T116（Done）, P2-T117                                                                                   |
| [P2-T119](phase-2/P2-T119.md) | P2-T116, P2-T118                                                                                           |
| [P2-T120](phase-2/P2-T120.md) | P2-T119                                                                                                    |

## 2026-12-02 P9-E05 Phase 9 AI 二期：跨实体知识生成（文档 → FAQ 草稿 & OpenAPI → 入门指南）

`P9-T011`～`P9-T016` 于 2026-12-02 完成四项产品边界拍板与立项规划落盘（零业务代码/契约变更，零新增数据库迁移，继续延后 Vision 素材 AltText）。OpenAPI 增量规划升至 `0.93.0`（复用迁移 `0062`）。`P9-T011`～`P9-T016` 六项已 **Done / `self_review_passed`（自审）**：契约 OpenAPI `0.93.0` / 261 操作、纯 Go 生成引擎、Core/Worker 运行时、Admin-Web 两套向导，以及零 Embedding / 零 Vision 真实隔离栈连续两轮联合验收与批次收口（[P9-T016 证据](evidence/P9-T016.md) · [批次交接](handoffs/P9-E05-closeout-next-session.md)）。[ADR-063](../adr/ADR-063-ai-phase2-cross-entity-generation.md) · [Spec](../design/ai-phase2-cross-entity-spec.md) · [实施计划](../plans/ai-phase2-cross-entity-plan.md)

| Issue                         | Depends on                                                        |
| ----------------------------- | ----------------------------------------------------------------- |
| [P9-T011](phase-9/P9-T011.md) | P9-T010（Done）, P2-T120（Done）→ **Done / `self_review_passed`** |
| [P9-T012](phase-9/P9-T012.md) | P9-T011（Done）→ **Done / `self_review_passed`**                  |
| [P9-T013](phase-9/P9-T013.md) | P9-T012（Done）→ **Done / `self_review_passed`**                  |
| [P9-T014](phase-9/P9-T014.md) | P9-T013（Done）→ **Done / `self_review_passed`**                  |
| [P9-T015](phase-9/P9-T015.md) | P9-T013（Done）→ **Done / `self_review_passed`**                  |
| [P9-T016](phase-9/P9-T016.md) | P9-T014, P9-T015 → **Done / `self_review_passed`**                |

## 2026-12-02 P9-E06 P9-T006 遗留缺陷收口（Phase 9 阶段 A 退出后扩展）

P9-T006 验收记录的两个遗留缺陷：AI 选区 Enter 内容丢失、`translate-variant` Snippet 目标语种校验不对称。按 [ADR-018](../adr/ADR-018-snippet-revisions-references.md) 精确修订语义阻断不可保存草稿；编辑器只收拢 AI 路径产生的不可见 range。零 OpenAPI / 零迁移变更。

| Issue                         | Depends on                                       |
| ----------------------------- | ------------------------------------------------ |
| [P9-T017](phase-9/P9-T017.md) | P9-T006（Done）→ **Done / `self_review_passed`** |

## 2026-12-04 P2-E27 画板内容块与私有组件集成（`drawingBlock` / Vendored Tarball）

`P2-T121`～`P2-T126` 于 2026-12-04 完成立项规划落盘，并已在特性分支 `codex/drawing-board-block` 完成 [`P2-T121`](phase-2/P2-T121.md)（Done / `self_review_passed`，[证据](evidence/P2-T121.md)）、[`P2-T122`](phase-2/P2-T122.md)（Done / `self_review_passed`，[证据](evidence/P2-T122.md)）与 [`P2-T123`](phase-2/P2-T123.md)（Done / `self_review_passed`，[证据](evidence/P2-T123.md)）：OpenAPI `0.95.0`（266 操作，全量 `core:integration` 0 豁免）、前向迁移 `0002_drawings.sql`（2 迁移 / 140 表 / 42 `z_core_change`）、Core 画板运行时与 RustFS 三产物落盘及 Publication V3 / Worker SVG 冻结构建。当前 `P2-T124` 设为 `Ready`（待用户授权开工，交接 [P2-T124-next-session.md](handoffs/P2-T124-next-session.md)），`P2-T125`～`P2-T126` 设为 `Planned`。[ADR-064](../adr/ADR-064-drawing-board-block.md) · [Spec](../design/drawing-board-block-spec.md) · [实施计划](../plans/drawing-board-block-plan.md)

| Issue                         | Depends on                                  |
| ----------------------------- | ------------------------------------------- |
| [P2-T121](phase-2/P2-T121.md) | P2-T120（Done）, P9-T016（Done）→ **Done**  |
| [P2-T122](phase-2/P2-T122.md) | P2-T121（Done）→ **Done**                   |
| [P2-T123](phase-2/P2-T123.md) | P2-T122（Done）→ **Done**                   |
| [P2-T124](phase-2/P2-T124.md) | P2-T121（Done）, P2-T123（Done）→ **Ready** |
| [P2-T125](phase-2/P2-T125.md) | P2-T123（Done）, P2-T124                    |
| [P2-T126](phase-2/P2-T126.md) | P2-T125                                     |

## 2026-12-06 P2-E28 嵌套容器块交互闭环、规则约束与全链路导出治理

`P2-T127`～`P2-T131` 已在分支 `codex/nested-container-blocks` 全部完成（`Done` / `self_review_passed`，零 OpenAPI、零数据库迁移变更；OpenAPI 保持 `0.95.0`、迁移保持 `0002`）。收口项 [`P2-T131`](phase-2/P2-T131.md) 已完成真实隔离全栈连续两轮联合验收（`18/18` checks PASS / 0 fail / 0 unverified / 0 `pageerror` / `axe` 0 critical·serious）与根级全量九项门禁验证（[联合验收证据](evidence/P2-T131.md) · [批次收口交接](handoffs/P2-E28-closeout-next-session.md)）。[ADR-065](../adr/ADR-065-nested-container-blocks-authoring-and-export.md) · [Spec](../design/nested-container-blocks-spec.md) · [实施计划](../plans/nested-container-blocks-plan.md)

| Issue                         | Depends on                                 |
| ----------------------------- | ------------------------------------------ |
| [P2-T127](phase-2/P2-T127.md) | P2-T126（Done）→ **Done**                  |
| [P2-T128](phase-2/P2-T128.md) | P2-T127（Done）→ **Done**                  |
| [P2-T129](phase-2/P2-T129.md) | P2-T128（Done）→ **Done**                  |
| [P2-T130](phase-2/P2-T130.md) | P2-T127（Done）→ **Done**                  |
| [P2-T131](phase-2/P2-T131.md) | P2-T129（Done）, P2-T130（Done）→ **Done** |

## 2026-12-07 P2-E29 传统富文本模式、可嵌入编辑器与独立可集成文档对比组件

`P2-T132`～`P2-T137` 于 2026-12-07 经 `/grill-me` 完成 7 项边界拍板并于新特性分支 `codex/embeddable-editor-and-diff`（基于已合入 `P2-E28` 的 `main@d8c90bfc` / `v1.0.2`）完成立项规划落盘（零 OpenAPI 变更、零数据库迁移变更、零 KDoc V1 Core 契约放松）。六项已于 2026-12-07 全部 `Done` / `self_review_passed`：`P2-T137` 完成独立外部宿主三形态 + 一次性真实隔离全栈连续两轮联合验收与批次收口（证据 [P2-T137](evidence/P2-T137.md)）。[ADR-066](../adr/ADR-066-classic-editor-embeddable-components-and-standalone-diff.md) · [Spec](../design/embeddable-editor-and-standalone-diff-spec.md) · [实施计划](../plans/embeddable-editor-and-diff-plan.md)

| Issue                         | Depends on                                                                    |
| ----------------------------- | ----------------------------------------------------------------------------- |
| [P2-T132](phase-2/P2-T132.md) | P2-T131（Done）→ **Done**                                                     |
| [P2-T133](phase-2/P2-T133.md) | P2-T132（Done）→ **Done**                                                     |
| [P2-T134](phase-2/P2-T134.md) | P2-T132（Done）→ **Done**                                                     |
| [P2-T135](phase-2/P2-T135.md) | P2-T134（Done）→ **Done**                                                     |
| [P2-T136](phase-2/P2-T136.md) | P2-T133（Done）, P2-T135（Done）→ **Done**                                    |
| [P2-T137](phase-2/P2-T137.md) | P2-T136（Done）→ **Done**（[交接](handoffs/P2-E29-closeout-next-session.md)） |

## 2026-12-09 P2-E30 全站界面排版、组件槽位与读者端阅读网格一致性收敛

`P2-T138`～`P2-T143` 于 2026-12-09 完成设计基线确认与立项登记（零后端 / 零 OpenAPI 契约 / 零数据库迁移 / 零 Publication 结构变更）。[decisions.md Addendum 2026-12-09](../design/decisions.md#addendum-2026-12-09--全站界面排版组件槽位与读者端阅读网格一致性收敛p2-e30--approved) · [实施计划](../plans/ui-consistency-remediation-plan.md)

| Issue                         | Depends on                                                                |
| ----------------------------- | ------------------------------------------------------------------------- |
| [P2-T138](phase-2/P2-T138.md) | P2-T067（Done）, P2-T095（Done）→ **Done**（[证据](evidence/P2-T138.md)） |
| [P2-T139](phase-2/P2-T139.md) | P2-T138（Done）→ **Ready**（[交接](handoffs/P2-T139-next-session.md)）    |
| [P2-T140](phase-2/P2-T140.md) | P2-T138（Done）→ **Ready**（[交接](handoffs/P2-T140-next-session.md)）    |
| [P2-T141](phase-2/P2-T141.md) | P2-T139, P2-T140                                                          |
| [P2-T142](phase-2/P2-T142.md) | P2-T141                                                                   |
| [P2-T143](phase-2/P2-T143.md) | P2-T142                                                                   |

## 2026-12-09 P2-E31 列表三级循环与重排、标题多级编号、分栏布局块及 WPS 导入链接修复

`P2-T144`～`P2-T149` 已于 2026-12-10 **全部 `Done` / `self_review_passed`**（零数据库迁移、零新增 OpenAPI 路径，批次收口交接见 [P2-E31-closeout-next-session.md](handoffs/P2-E31-closeout-next-session.md)）。[ADR-067](../adr/ADR-067-heading-numbering-list-cycles-and-columns-block.md) · [实施计划](../plans/editor-numbering-columns-and-wps-import-plan.md)

| Issue                         | Depends on                                                                                                      |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------- |
| [P2-T144](phase-2/P2-T144.md) | P2-T143（Done）→ **Done**（[证据](evidence/P2-T144.md)）                                                        |
| [P2-T145](phase-2/P2-T145.md) | P2-T144（Done）→ **Done**（[证据](evidence/P2-T145.md)）                                                        |
| [P2-T146](phase-2/P2-T146.md) | P2-T145（Done）→ **Done**（[证据](evidence/P2-T146.md)）                                                        |
| [P2-T147](phase-2/P2-T147.md) | P2-T145（Done）→ **Done**（[证据](evidence/P2-T147.md)）                                                        |
| [P2-T148](phase-2/P2-T148.md) | P2-T146, P2-T147（Done）→ **Done**（[证据](evidence/P2-T148.md)）                                               |
| [P2-T149](phase-2/P2-T149.md) | P2-T148（Done）→ **Done**（[证据](evidence/P2-T149.md) · [收口交接](handoffs/P2-E31-closeout-next-session.md)） |

## 2026-12-10 P3-E11 站点 SEO、实时 301 重定向与 AI-Ready 静态分发

`P3-T044`～`P3-T049` 于 2026-12-10 完成边界拍板与立项登记（[ADR-068](../adr/ADR-068-seo-redirects-and-ai-ready-distribution.md) · [功能规格](../design/seo-redirects-and-ai-ready-spec.md) · [实施计划](../plans/seo-redirects-and-ai-ready-plan.md)）。`P3-T044` 已于 2026-12-10 完成（Done / `self_review_passed`，证据 [P3-T044](evidence/P3-T044.md)），现 **`P3-T045`**（[交接](handoffs/P3-T045-next-session.md)）与 **`P3-T046`**（[交接](handoffs/P3-T046-next-session.md)）均已 **`Ready`** 可并行推进。

| Issue | Depends on |
| --- | --- |
| [P3-T044](phase-3/P3-T044.md) | [P3-T043](phase-3/P3-T043.md)（Done）, [P2-T149](phase-2/P2-T149.md)（Done）→ **Done / `self_review_passed`**（[证据](evidence/P3-T044.md)） |
| [P3-T045](phase-3/P3-T045.md) | [P3-T044](phase-3/P3-T044.md)（Done）→ **Ready**（[交接](handoffs/P3-T045-next-session.md)） |
| [P3-T046](phase-3/P3-T046.md) | [P3-T044](phase-3/P3-T044.md)（Done）→ **Ready**（[交接](handoffs/P3-T046-next-session.md)） |
| [P3-T047](phase-3/P3-T047.md) | [P3-T045](phase-3/P3-T045.md), [P3-T046](phase-3/P3-T046.md) |
| [P3-T048](phase-3/P3-T048.md) | [P3-T045](phase-3/P3-T045.md) |
| [P3-T049](phase-3/P3-T049.md) | [P3-T047](phase-3/P3-T047.md), [P3-T048](phase-3/P3-T048.md) |

## 2026-12-12 P3-E15 管理侧 MCP 建模与素材能力扩展及本地传图桥接

`P3-T070`～`P3-T074` 于 2026-12-12 完成立项登记（[ADR-072](../adr/ADR-072-mcp-authoring-and-asset-ingestion.md) · [功能规格](../design/mcp-authoring-and-assets-spec.md) · [实施计划](../plans/mcp-authoring-and-assets-plan.md)）。`P3-T070` 与 `P3-T071` 已完成，现 **`P3-T072`** 为 **`Ready`** 待调度。

| Issue | Depends on |
| --- | --- |
| [P3-T070](phase-3/P3-T070.md) | [P3-T069](phase-3/P3-T069.md)（Done）→ **Done / `self_review_passed`**（[证据](evidence/P3-T070.md)） |
| [P3-T071](phase-3/P3-T071.md) | [P3-T070](phase-3/P3-T070.md)（Done）→ **Done / `self_review_passed`**（[证据](evidence/P3-T071.md)） |
| [P3-T072](phase-3/P3-T072.md) | [P3-T071](phase-3/P3-T071.md)（Done）→ **Ready**（[交接](handoffs/P3-T072-next-session.md)） |
| [P3-T073](phase-3/P3-T073.md) | [P3-T072](phase-3/P3-T072.md) |
| [P3-T074](phase-3/P3-T074.md) | [P3-T072](phase-3/P3-T072.md), [P3-T073](phase-3/P3-T073.md) |

## 2026-12-14 P3-E17 Agent Skill 随 docfabric CLI 分发与一条命令安装

`P3-T078`～`P3-T081` 于 2026-12-14 完成立项登记（[ADR-077](../adr/ADR-077-agent-skill-bundled-with-cli-and-one-command-install.md) · [功能规格](../design/agent-skill-install-spec.md) · [实施计划](../plans/agent-skill-install-plan.md)）。用户同日拍板开工；`P3-T078`～`P3-T081` 已于同日全部完成（均 `Done / self_review_passed`），批次收口交接见 [P3-E17-closeout-next-session.md](handoffs/P3-E17-closeout-next-session.md)。

| Issue | Depends on |
| --- | --- |
| [P3-T078](phase-3/P3-T078.md) | [P3-T077](phase-3/P3-T077.md)（Done）, [P3-T073](phase-3/P3-T073.md)（Done）→ **Done / `self_review_passed`**（[证据](evidence/P3-T078.md)） |
| [P3-T079](phase-3/P3-T079.md) | [P3-T078](phase-3/P3-T078.md)（Done）→ **Done / `self_review_passed`**（[证据](evidence/P3-T079.md)） |
| [P3-T080](phase-3/P3-T080.md) | [P3-T078](phase-3/P3-T078.md)（Done）, [P3-T079](phase-3/P3-T079.md)（Done）→ **Done / `self_review_passed`**（[证据](evidence/P3-T080.md)） |
| [P3-T081](phase-3/P3-T081.md) | [P3-T079](phase-3/P3-T079.md)（Done）, [P3-T080](phase-3/P3-T080.md)（Done）→ **Done / `self_review_passed`**（[证据](evidence/P3-T081.md)） |

## 2026-12-12 P8-E04～P8-E09 全系统性能、实现偏差与架构缺陷专项整改

基于 `codex/perf-bugfix` 完成全仓只读审查后，立项登记 Phase 8 退出后专项整改批次 `P8-E04`～`P8-E09`（Wave 0～5，[全系统整改计划](../plans/system-audit-remediation-plan.md)）及后续独立评审收口 `P8-T027` / `P8-T028`。以上 20 项已在 `codex/perf-bugfix` 本地分支全部完成并标 `Done`（以 [registry.json](registry.json) 为准）；历史 `P8-EXIT` 本地退出判定不变，V1 发布就绪复判仍为 `not_ready`（仅余 `P8-EXIT` r2 两项残余）。

| Issue | Depends on |
| --- | --- |
| [P8-T009](phase-8/P8-T009.md) | [P8-T008](phase-8/P8-T008.md), [P3-T074](phase-3/P3-T074.md) → **Done** |
| [P8-T010](phase-8/P8-T010.md) | [P8-T008](phase-8/P8-T008.md), [P3-T074](phase-3/P3-T074.md) → **Done** |
| [P8-T011](phase-8/P8-T011.md) | [P8-T008](phase-8/P8-T008.md), [P3-T074](phase-3/P3-T074.md) → **Done** |
| [P8-T012](phase-8/P8-T012.md) | [P8-T008](phase-8/P8-T008.md), [P3-T074](phase-3/P3-T074.md) → **Done** |
| [P8-T013](phase-8/P8-T013.md) | [P8-T010](phase-8/P8-T010.md) → **Done** |
| [P8-T014](phase-8/P8-T014.md) | [P8-T013](phase-8/P8-T013.md) → **Done** |
| [P8-T015](phase-8/P8-T015.md) | [P8-T010](phase-8/P8-T010.md), [P8-T013](phase-8/P8-T013.md), [P8-T014](phase-8/P8-T014.md) → **Done** |
| [P8-T016](phase-8/P8-T016.md) | [P8-T012](phase-8/P8-T012.md), [P8-T014](phase-8/P8-T014.md) → **Done** |
| [P8-T017](phase-8/P8-T017.md) | [P8-T014](phase-8/P8-T014.md), [P8-T015](phase-8/P8-T015.md), [P8-T016](phase-8/P8-T016.md) → **Done** |
| [P8-T018](phase-8/P8-T018.md) | [P8-T012](phase-8/P8-T012.md), [P8-T016](phase-8/P8-T016.md) → **Done** |
| [P8-T019](phase-8/P8-T019.md) | [P8-T009](phase-8/P8-T009.md), [P8-T012](phase-8/P8-T012.md) → **Done** |
| [P8-T020](phase-8/P8-T020.md) | [P8-T009](phase-8/P8-T009.md), [P8-T012](phase-8/P8-T012.md) → **Done** |
| [P8-T021](phase-8/P8-T021.md) | [P8-T016](phase-8/P8-T016.md), [P8-T017](phase-8/P8-T017.md), [P8-T019](phase-8/P8-T019.md) → **Done** |
| [P8-T022](phase-8/P8-T022.md) | [P8-T011](phase-8/P8-T011.md), [P8-T015](phase-8/P8-T015.md) → **Done** |
| [P8-T023](phase-8/P8-T023.md) | [P8-T011](phase-8/P8-T011.md), [P8-T015](phase-8/P8-T015.md) → **Done** |
| [P8-T024](phase-8/P8-T024.md) | [P8-T018](phase-8/P8-T018.md), [P8-T021](phase-8/P8-T021.md) → **Done** |
| [P8-T025](phase-8/P8-T025.md) | [P8-T009](phase-8/P8-T009.md), [P8-T015](phase-8/P8-T015.md), [P8-T023](phase-8/P8-T023.md) → **Done** |
| [P8-T026](phase-8/P8-T026.md) | [P8-T020](phase-8/P8-T020.md), [P8-T021](phase-8/P8-T021.md), [P8-T022](phase-8/P8-T022.md), [P8-T023](phase-8/P8-T023.md), [P8-T024](phase-8/P8-T024.md), [P8-T025](phase-8/P8-T025.md) → **Done** |
| [P8-T027](phase-8/P8-T027.md) | [P8-T026](phase-8/P8-T026.md) → **Done** |
| [P8-T028](phase-8/P8-T028.md) | [P8-T027](phase-8/P8-T027.md) → **Done** |

## 2026-12-18 P8-E10 高并发多文档草稿编辑优化（百人～千人并发编辑不同文档）

针对百人乃至千人同时编辑各自不同 `Document` 的场景立项规划 `P8-E10`（Phase 8 退出后扩展，不重开 `P8-EXIT` 历史判定；triage: `ready-for-agent`；[功能规格](../design/high-concurrency-draft-editing-spec.md)）。总览父任务 [P8-T029](phase-8/P8-T029.md) 拆解为 5 个垂直端到端交付子票：`P8-T030` 与 `P8-T031` 处于当前并发前线（无前置子票阻塞），待用户调度授权后可并行认领开工。

| Issue | Depends on |
| --- | --- |
| [P8-T029](phase-8/P8-T029.md)（父任务） | [P8-T028](phase-8/P8-T028.md)（Done）→ **Planned**（triage: `ready-for-agent`） |
| [P8-T030](phase-8/P8-T030.md) | [P8-T028](phase-8/P8-T028.md)（Done；无前置子票，可立即开工）→ **Planned**（triage: `ready-for-agent`） |
| [P8-T031](phase-8/P8-T031.md) | [P8-T028](phase-8/P8-T028.md)（Done；无前置子票，可立即开工）→ **Planned**（triage: `ready-for-agent`） |
| [P8-T032](phase-8/P8-T032.md) | [P8-T030](phase-8/P8-T030.md) → **Planned**（triage: `ready-for-agent`） |
| [P8-T033](phase-8/P8-T033.md) | [P8-T031](phase-8/P8-T031.md) → **Planned**（triage: `ready-for-agent`） |
| [P8-T034](phase-8/P8-T034.md) | [P8-T030](phase-8/P8-T030.md), [P8-T031](phase-8/P8-T031.md), [P8-T032](phase-8/P8-T032.md), [P8-T033](phase-8/P8-T033.md) → **Planned**（triage: `ready-for-agent`） |

## 2026-12-18 P2-E32 PDF（Typst）导出链路鲁棒性增强与故障隔离降级体系

`P2-T150`～`P2-T151` 已于 2026-12-18 在本地分支完成双阶段实现、全仓门禁验证与自审收口（[PDF 导出链路鲁棒性增强与故障隔离规格](../design/pdf-export-robustness-spec.md) · [ADR-061](../adr/ADR-061-document-import-export-and-typst-publishing.md) · [批次收口交接](handoffs/P2-E32-closeout-next-session.md)）。

| Issue | Depends on |
| --- | --- |
| [P2-T150](phase-2/P2-T150.md) | [P2-T149](phase-2/P2-T149.md) → **Done** |
| [P2-T151](phase-2/P2-T151.md) | [P2-T150](phase-2/P2-T150.md) → **Done** |

## 2026-12-18 P2-E33 DocFabric 原生无损导入导出格式（`.dfpkg`）

经 `/grill-me` 确认 16 项边界后立项规划 `P2-E33`（Phase 2 退出后扩展，不重开 `P2-EXIT` 或 `P8-EXIT`；triage: `ready-for-agent`；当前全部 `Planned` 待用户授权调度）。[ADR-078](../adr/ADR-078-native-lossless-package-format.md) · [Spec](../design/native-lossless-package-spec.md) · [实施计划](../plans/native-lossless-package-plan.md)。

| Issue | Depends on |
| --- | --- |
| [P2-T152](phase-2/P2-T152.md) | [P2-T151](phase-2/P2-T151.md)（`Done`）→ **Planned**（triage: `ready-for-agent`） |
| [P2-T153](phase-2/P2-T153.md) | [P2-T152](phase-2/P2-T152.md) → **Planned**（triage: `ready-for-agent`） |
| [P2-T154](phase-2/P2-T154.md) | [P2-T152](phase-2/P2-T152.md), [P2-T153](phase-2/P2-T153.md) → **Planned**（triage: `ready-for-agent`） |
| [P2-T155](phase-2/P2-T155.md) | [P2-T152](phase-2/P2-T152.md), [P2-T153](phase-2/P2-T153.md) → **Planned**（triage: `ready-for-agent`） |
| [P2-T156](phase-2/P2-T156.md) | [P2-T154](phase-2/P2-T154.md), [P2-T155](phase-2/P2-T155.md) → **Planned**（triage: `ready-for-agent`） |
| [P2-T157](phase-2/P2-T157.md) | [P2-T156](phase-2/P2-T156.md) → **Planned**（triage: `ready-for-agent`） |

## 2026-12-20 P8-E11 可观测性与企业生产运维（`v1.2-A`）

经用户确认全部 7 项立项决策后在分支 `codex/v1.2a-observability-ops`（基线 `main@dadd0100` / `v1.0.12-beta.5`）完成立项登记（Phase 8 退出后扩展，不重开 `P8-EXIT` 历史判定；[ADR-080](../adr/ADR-080-observability-audit-dlq-and-backup-ops.md) · [功能规格](../design/observability-and-production-ops-spec.md) · [实施计划](../plans/observability-and-production-ops-plan.md)）。当前 **`P8-T035`** 为 **`Ready`** 待调度开工，其完成后 `P8-T036`、`P8-T037`、`P8-T039` 可并行推进。

| Issue | Depends on |
| --- | --- |
| [P8-T035](phase-8/P8-T035.md) | [P2-T163](phase-2/P2-T163.md)（`Done`）, [P8-T034](phase-8/P8-T034.md)（`Done`）→ **Ready**（[交接](handoffs/P8-T035-next-session.md)） |
| [P8-T036](phase-8/P8-T036.md) | [P8-T035](phase-8/P8-T035.md) → **Planned** |
| [P8-T037](phase-8/P8-T037.md) | [P8-T035](phase-8/P8-T035.md) → **Planned** |
| [P8-T038](phase-8/P8-T038.md) | [P8-T037](phase-8/P8-T037.md) → **Planned** |
| [P8-T039](phase-8/P8-T039.md) | [P8-T035](phase-8/P8-T035.md) → **Planned** |
| [P8-T040](phase-8/P8-T040.md) | [P8-T036](phase-8/P8-T036.md), [P8-T038](phase-8/P8-T038.md), [P8-T039](phase-8/P8-T039.md) → **Done**（`self_review_passed` 自审；[证据](evidence/P8-T040.md)） |

## 2026-12-21 P2-E35 可复用 KDoc / Transfer Go 子模块与前端编辑器/Diff SDK 解耦及 Go 1.27.5 升级

经用户确认全部评审项后在分支 `codex/kdoc-sdk-extraction`（基线 `main@586f528c` / `v1.0.12`）完成立项登记（不重开历史 `P2-EXIT` / `P8-EXIT`；[ADR-081](../adr/ADR-081-reusable-kdoc-transfer-sdk-and-go127.md) · [功能规格](../design/reusable-kdoc-transfer-and-editor-sdk-spec.md) · [实施计划](../plans/reusable-kdoc-transfer-and-editor-sdk-plan.md)）。当前已完成 **`P2-T164`**（`Done` / `self_review_passed` 自审；[证据](evidence/P2-T164.md)），**`P2-T165`** 已解除依赖进入 **`Ready`**，其余保持 `Planned`。

| Issue | Depends on |
| --- | --- |
| [P2-T164](phase-2/P2-T164.md) | [P2-T163](phase-2/P2-T163.md)（`Done`）, [P8-T040](phase-8/P8-T040.md)（`Done`）→ **Done**（`self_review_passed` 自审；[证据](evidence/P2-T164.md)） |
| [P2-T165](phase-2/P2-T165.md) | [P2-T164](phase-2/P2-T164.md)（`Done`）→ **Ready**（[交接](handoffs/P2-T165-next-session.md)） |
| [P2-T166](phase-2/P2-T166.md) | [P2-T165](phase-2/P2-T165.md) → **Planned** |
| [P2-T167](phase-2/P2-T167.md) | [P2-T166](phase-2/P2-T166.md) → **Planned** |
| [P2-T168](phase-2/P2-T168.md) | [P2-T164](phase-2/P2-T164.md) → **Planned** |

## 2026-12-23 P2-E36 企业多类型文档与独立画板支持

经 `/grill-me` 三轮共 18 项决策对齐与 `/to-spec` 完成规格发布与本地登记（Phase 2 退出后扩展，不重开历史 `P2-EXIT` 或 `P8-EXIT`；triage: `ready-for-agent`；当前 `Planned`，待用户调度后立正式 ADR 与实施计划并拆分子任务）。[Spec](../design/multi-type-documents-spec.md)。

| Issue | Depends on |
| --- | --- |
| [P2-T169](phase-2/P2-T169.md) | [P2-T126](phase-2/P2-T126.md)（`Done`）, [P2-T157](phase-2/P2-T157.md)（`Done`）, [P2-T168](phase-2/P2-T168.md)（`Done`）→ **Planned**（triage: `ready-for-agent`） |
| [P2-T170](phase-2/P2-T170.md) | [P2-T126](phase-2/P2-T126.md)（`Done`）, [P2-T157](phase-2/P2-T157.md)（`Done`）, [P2-T168](phase-2/P2-T168.md)（`Done`）→ **Planned**（triage: `ready-for-agent`，前线可率先调度） |
| [P2-T171](phase-2/P2-T171.md) | [P2-T170](phase-2/P2-T170.md) → **Planned**（triage: `ready-for-agent`） |
| [P2-T172](phase-2/P2-T172.md) | [P2-T170](phase-2/P2-T170.md), [P2-T171](phase-2/P2-T171.md) → **Planned**（triage: `ready-for-agent`） |
| [P2-T173](phase-2/P2-T173.md) | [P2-T170](phase-2/P2-T170.md) → **Planned**（triage: `ready-for-agent`） |
| [P2-T174](phase-2/P2-T174.md) | [P2-T171](phase-2/P2-T171.md), [P2-T172](phase-2/P2-T172.md), [P2-T173](phase-2/P2-T173.md) → **Planned**（triage: `ready-for-agent`） |
| [P2-T175](phase-2/P2-T175.md) | [P2-T172](phase-2/P2-T172.md), [P2-T173](phase-2/P2-T173.md) → **Planned**（triage: `ready-for-agent`） |
| [P2-T176](phase-2/P2-T176.md) | [P2-T174](phase-2/P2-T174.md) → **Planned**（triage: `ready-for-agent`） |
| [P2-T177](phase-2/P2-T177.md) | [P2-T174](phase-2/P2-T174.md), [P2-T175](phase-2/P2-T175.md), [P2-T176](phase-2/P2-T176.md) → **Planned**（triage: `ready-for-agent`） |

## 2026-12-25 P2-E37 KDoc Block 级运行时权限控制、通用分段容器与双轨多文档聚合

经 8 轮 `/grill-me` 设计对齐与 `/to-tickets` 在分支 `jacktea/kdoc-enhance`（基线 `d779da98`）完成立项登记（Phase 2 退出后扩展，不重开历史 `P2-EXIT` 或 `P8-EXIT`；零数据库迁移、零管理端 OpenAPI 变更；[ADR-083](../adr/ADR-083-kdoc-block-permissions-sections-and-document-composition.md) · [功能规格](../design/kdoc-block-permissions-and-composition-spec.md) · [实施计划](../plans/kdoc-block-permissions-and-composition-plan.md)）。当前 **`P2-T178`** 为 **`Ready`** 待调度开工，其与 `P2-T179` 完成后 **`P2-T180` / `P2-T181`** 与 **`P2-T182`** 可并行推进。

| Issue | Depends on |
| --- | --- |
| [P2-T178](phase-2/P2-T178.md) | [P2-T168](phase-2/P2-T168.md)（`Done`）→ **Ready**（triage: `ready-for-agent` · [交接](handoffs/P2-T178-next-session.md)） |
| [P2-T179](phase-2/P2-T179.md) | [P2-T178](phase-2/P2-T178.md) → **Planned**（triage: `ready-for-agent`） |
| [P2-T180](phase-2/P2-T180.md) | [P2-T178](phase-2/P2-T178.md), [P2-T179](phase-2/P2-T179.md) → **Planned**（triage: `ready-for-agent`，可与 `P2-T182` 并行） |
| [P2-T181](phase-2/P2-T181.md) | [P2-T180](phase-2/P2-T180.md) → **Planned**（triage: `ready-for-agent`，可与 `P2-T182` 并行） |
| [P2-T182](phase-2/P2-T182.md) | [P2-T178](phase-2/P2-T178.md), [P2-T179](phase-2/P2-T179.md) → **Planned**（triage: `ready-for-agent`，可与 `P2-T180`/`P2-T181` 并行） |
| [P2-T183](phase-2/P2-T183.md) | [P2-T181](phase-2/P2-T181.md), [P2-T182](phase-2/P2-T182.md) → **Planned**（triage: `ready-for-agent`） |

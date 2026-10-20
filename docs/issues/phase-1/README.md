# Phase 1 — Knowledge Core

P1-EXIT 门禁复核已 **Done / self_review_passed**（Owner Gemini 4 Argon (High)；对 `P1-T001`～`P1-T012` 为跨模型独立复核，对本 Gate 材料自身为单独自审，非独立审查）：受控补勾 `P1-T002`/`T003`/`T007`/`T009` 验收复选框并修正 `P1-T003` ADR-012 相对链接；根六项、`pnpm core:integration`（12 套套件、1260 条响应、49 操作、477 条事件与配对审计）与四项 smoke 全部 exit 0，见 [P1-EXIT 证据](../evidence/P1-EXIT.md) 与 [复核记录](../evidence/P1-EXIT-review.md)。仅准备 [P2-T001 下一会话提示词](../handoffs/P2-T001-next-session.md)，不自动启动 Phase 2。

P1-T012 已完成真实 API 联合场景和全部验收命令，Review 后单独同模型自审通过，
**Done / self_review_passed（非独立审查）**；Phase 1 当前 **12/12 Done**。
1260 条真实响应（保留旧 1140）、477 条事件/配对审计与 P1-EXIT 退出矩阵见
[T012 证据](../evidence/P1-T012.md)。四类列表已按既有 ASCII 合同修正。
候选 `55e51e0`，自审/交接修正 `30f7e9b`；P1-EXIT 仍 Planned/unowned，
十二项依赖已复核但不自动放行。仅准备 [Gate 新会话提示词](../handoffs/P1-EXIT-next-session.md)。
以下保留历史执行记录，实时状态以 registry 为准。

P1-T011 已完成核心 Outbox producer、正式 V1 事件/审计契约与事务验证；候选 `fb3d52e`
经单独同模型自审，`271ccee` 修正当前运行说明；**Done / self_review_passed（非独立审查）**。
当前 Done **11/12**，证据见 [T011](../evidence/P1-T011.md)。P1-EXIT 未放行；
T012 依赖均已复核，仅准备 [新会话提示词](../handoffs/P1-T012-next-session.md)，保持 Planned/unowned。
下方保留历史交付记录。

P1-T008 已完成：Snippet 草稿/批准精确修订、引用位置与消费者显式升级校验，
从实际基线 fde271ced6ef59fdb74fecc0a57d4685f45e1f6d 开工，候选 157993a 经单独同模型自审，
55654e8 修正后复验通过；**Done / self_review_passed（自审，非独立审查）**。
当前 Done **10/12**；仅准备 [P1-T011 交接](../handoffs/P1-T011-next-session.md)，未认领。
P1-EXIT 未放行。下方保留各项当时的历史交付与下一项记录。

P1-T007 经 Review 后单独同模型自审通过，**Done / self_review_passed（非独立审查）**：OpenAPI 0.10.0 的
Project 级 Asset 库（创建/列表/读取/默认 AltText、追加不可变版本、精确 (assetId, version) 字节读取，
真实 RustFS 对象存储）、986 条真实响应及全部根/smoke 证据见 [本项](P1-T007.md)。
当前 Done **9/12**；P1-EXIT 未放行。
P1-T008 只准备[交接提示词](../handoffs/P1-T008-next-session.md)，未认领或执行。
以下段落保留 T007 开工前的交接背景；实时状态以 registry.json 为准。

P1-T006 经 Review 后单独同模型自审通过，**Done / self_review_passed（非独立审查）**：OpenAPI 0.9.0 的精确 Revision
和正式编校动作、886 条真实响应及全部根/smoke 证据见 [本项](P1-T006.md)。
P1-T007 只准备[交接提示词](../handoffs/P1-T007-next-session.md)，未认领或执行。
以下段落保留 T006 开工前的交接背景；实时状态以 registry.json 为准。

P1-T005 已经 Review 后同模型单独自审通过，Done / self_review_passed（非独立审查）；
真实条件保存与完整冲突上下文及 706 条 HTTP 响应证据见 [本项](P1-T005.md)。

[总入口](../README.md) · [注册表](../registry.json) · [依赖](../DEPENDENCIES.md) · [设计覆盖](../TRACEABILITY.md)

本阶段 12 个 Issue，归为 4 个 Epic。P0-EXIT 已 Done；P1-T001 / P1-T010 / P1-T002 / P1-T003 / P1-T009 / P1-T004 / P1-T005 Done / 自审通过（7/12），其余仍 Planned。Phase 1 全部任务共用 `codex/phase-1-knowledge-core`，每项仍须单独授权及开工复核。状态始终以注册表为准。下一候选仅准备 [P1-T006 交接](../handoffs/P1-T006-next-session.md)，不自动执行。

## P1-E01

Scope & Authorization

- [P1-T001 — 组织/项目作用域与基础身份](P1-T001.md)
- [P1-T002 — Space 生命周期与归档约束](P1-T002.md)
- [P1-T010 — 四类角色与基础有效权限](P1-T010.md)

## P1-E02

Documents & Editorial Lifecycle

- [P1-T003 — Collection membership 与结构操作](P1-T003.md)
- [P1-T004 — Document identity、Variant 与元数据](P1-T004.md)
- [P1-T005 — WorkingCopy 保存与乐观并发](P1-T005.md)
- [P1-T006 — 精确 Revision 提审与批准/退回](P1-T006.md)

## P1-E03

Assets, Snippets & Versions

- [P1-T007 — Asset 存储、版本与默认 AltText](P1-T007.md)
- [P1-T008 — Snippet 修订与消费者引用 API](P1-T008.md)
- [P1-T009 — 产品版本与默认初始值](P1-T009.md)

## P1-E04

Events & Core Acceptance

- [P1-T011 — 核心变更事件与审计边界](P1-T011.md)
- [P1-T012 — Knowledge Core API 联合验收](P1-T012.md)

## Exit

[P1-EXIT](../GATES.md#p1-exit) 汇总本阶段联合验收，Issue Done 不自动等于 Gate Done。

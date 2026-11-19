# Phase 7 — Internal Knowledge & Access

[总入口](../README.md) · [注册表](../registry.json) · [依赖](../DEPENDENCIES.md) · [设计覆盖](../TRACEABILITY.md)

本阶段原 7 个 Issue（P7-E01/E02），另加 P7-E03 控制台身份扩展，共 9 个 Issue / 3 个 Epic。P7-T001～P7-T007 已 Done / self_review_passed（自审，非独立审查）；P7-EXIT 于 2026-11-09 首轮判定 Blocked（restricted Publication 无产品发布路径、`RollbackPolicy` 仅 public），P7-T007 按方案 A 关闭两项阻塞项后，r2 复判 **Done / self_review_passed**（自审，非独立审查）：三项标准均 Pass，官方 restricted Publication 经真实 Worker 构建/激活。按用户 2026-11-09 的指示，在 Phase 8 之前新增 P7-E03 的两项控制台身份扩展：P7-T008（本地账号、密码登录与控制台会话）与 P7-T009（组织成员账号与第三方 API 令牌）均已 **Done / self_review_passed**（自审，非独立审查）；它们不重开 P7-EXIT 已覆盖的 T001–T007 判定。Phase 8 未启动；状态始终以注册表为准。

## P7-E01

Membership & Identity

- [P7-T001 — Team 与继承授权增强](P7-T001.md)
- [P7-T002 — 成员与有效权限解释](P7-T002.md)
- [P7-T003 — OIDC/SSO 基础身份集成](P7-T003.md)

## P7-E02

Private Runtime & Acceptance

- [P7-T004 — Private Site SSR/Hybrid 与访问控制](P7-T004.md)
- [P7-T005 — 受限搜索与权限收回](P7-T005.md)
- [P7-T006 — 身份/授权/访问联合验收](P7-T006.md)
- [P7-T007 — restricted Publication 合同与官方发布路径](P7-T007.md)

## P7-E03

Console Accounts & Sessions（Phase 8 前的用户授权扩展）

- [P7-T008 — 本地账号、密码登录与控制台会话](P7-T008.md)
- [P7-T009 — 组织成员账号与第三方 API 令牌管理](P7-T009.md)

## Exit

[P7-EXIT](../GATES.md#p7-exit) 汇总本阶段联合验收，Issue Done 不自动等于 Gate Done。

## P7-E04

组织基本资料与设置闭环（2026-11-16 退出后增补）。[统一计划](../../plans/settings-completion-plan.md)；初始均 Planned，未认领，不改变历史 Gate。

- [P7-T010 — 组织基本资料正式契约与持久化](P7-T010.md)
- [P7-T011 — 组织设置页面与导航闭环](P7-T011.md)

# 知识空间与组织设置补齐计划

2026-11-16 登记 · **P2-T050～T052 与 P7-T010/T011 五项均已 Done / self_review_passed，[P2-T052](../issues/evidence/P2-T052.md) 联合验收通过**。本计划保留为交付依据；实际状态以 [registry](../issues/registry.json) 为准。依据[缺口核查与完整设计](../design/space-organization-settings-spec.md)、[ADR-050 提案](../adr/ADR-050-space-organization-settings.md)。

| 顺序 | Issue | 交付 | 前置 |
|---|---|---|---|
| 1 | [P2-T050](../issues/phase-2/P2-T050.md) | 空间正式合同、迁移与真实 API | P2-EXIT、P1-T002、P7-T001、P2-T046 |
| 2 | [P2-T051](../issues/phase-2/P2-T051.md) | 空间创建/设置与新文档默认值 | P2-T050 |
| 3 | [P7-T010](../issues/phase-7/P7-T010.md) | 组织资料合同、迁移与真实 API | P7-EXIT、P7-T009、P2-T046 |
| 4 | [P7-T011](../issues/phase-7/P7-T011.md) | 组织设置独立页面/路由与名称刷新 | P7-T010 |
| 5 | [P2-T052](../issues/phase-2/P2-T052.md) | 两条链路真实联合验收 | P2-T051、P7-T011 |

两条服务链在依赖上独立，上表为建议单任务执行顺序，不授权多模型并发。登记时全部 execution / Planned、Owner 未认领；开工须核对依赖证据、实际合同、Git 基线与 ADR 提案后转 Ready→In Progress。**（收口：五项均已交付，含正式合同、迁移与真实 API/页面。）**

新增设计沿用冻结的组织/项目边界、四类角色、负责人非授权、归档和发布隔离。ADR-011 name-only 是需要正式扩展的合同边界，不直接在前端绕过；若发现冻结规则冲突，暂停受影响部分并记录。正式实施时同步 ADR 状态及兼容/迁移说明。

完成每项更新 Execution Record、registry、STATUS；先 Review 再自审 Done、本地提交、不推送；提供下一会话提示词，不自动开下一项。联合验收只判断本范围完成，不覆盖此前 V1 release-readiness 的其他失败。

下一候选：[P2-T050 复制提示词](../issues/handoffs/P2-T050-next-session.md)。

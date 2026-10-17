# ADR-005 — Search as Rebuildable Projection

- Status: Accepted（搜索隔离与统计方向已采纳；索引及 Search API 尚未交付）
- Date: 2026-10-17
- Scope: 管理/读者搜索真源、隔离、权限与统计口径

## Context

搜索性能需要派生索引，但索引不能成为知识真源。管理者需要检索草稿和审核内容，读者只能看到当前 Site 发布内容；共享过滤开关容易泄露未授权标题、片段或计数。[最终冻结决定](../design/decisions.md#2026-10-17-人工评审确认与设计基线冻结approved)规则 9、10 及[状态矩阵](../design/STATE-ACCEPTANCE-MATRIX.md)明确数据范围与 Analytics 口径。

## Decision

1. Meilisearch 是可重建 Projection；管理投影以 Core 的可访问业务内容为真源，读者投影以 Site Publication 快照为真源。丢失索引可重建，不可用搜索索引恢复或修改领域事实。通过 Outbox / Worker 更新并处理重试、幂等、过期事件与重建，见 [ADR-002](ADR-002-modular-monolith.md)。
2. 管理端支持当前 Project 按用户 Space 权限检索全部编校状态，包含 WorkingCopy、审核中及其他编校态；Document 服从 Project / Space / Document 的有效权限。FAQ / API 是 Project 独立来源，按对应基础授权过滤，不硬塞 Space，Space 过滤只适用于 Document。适用类型、产品版本、Locale、编校态等筛选不能拓宽用户权限。
3. 读者端严格只索引和查询当前 Site 的 Active Publication 及当前读者授权范围，不能查 WorkingCopy、审核中内容、其他 Site 或未激活候选。激活与历史制品回滚后，查询绑定相应精确 Publication；旧索引、重建中索引或失败任务不能让读者查询回退到草稿或其他 release。具体切换协议由 Phase 3 / 4 实现验证。
4. 两套索引及查询逻辑**物理隔离**：采用独立索引和独立管理/读者查询入口与执行路径，不能在一份混合索引上靠前端参数切换身份。物理隔离指数据索引与查询路径，不要求此时额外决定独立搜索集群。浏览器不直接访问 Meilisearch；受控服务端负责身份、权限、Site / Publication 范围与结果过滤。Audience 只是分类，不能替代访问授权。
5. 权限过滤必须涵盖结果标题、摘要、高亮、分页、聚合与计数。不能先算全量再隐藏行；索引权限可能滞后，服务端必须以有效权限为界，收回权限后不得继续泄露。拒绝与错误路径不得泄露无权内容或“隐藏结果”数量。后续需验证索引更新、授权变更、重建、激活/回滚并发中的隔离。
6. 搜索统计沿用规则 10：无结果率 = 返回 0 条结果的检索次数 / 总检索次数；返回数量必须来自该请求可访问范围，不使用无权数据凑计数。完整 Analytics 留 Phase 8；PV 按页面加载计，UV 按匿名会话/用户日去重，文档有帮助率 = 有帮助投票 / 总投票数，原始明细保留 90 天、按日聚合长期保留。Phase 4 基础搜索统计应沿用此口径，不能提前声称完整 Analytics 已完成。

## Consequences

可独立重建投影，并保持编校数据与读者内容隔离。代价是两条索引/查询链路和授权变更处理，且投影延迟必须显式处理。数据物理分开不自动保证权限正确，还需结果与计数层的拒绝路径验证；截图、mock 或“索引存在”不足以证明隔离。

## Alternatives

- 一个混合索引加 `isAdmin` 开关：误传/漏传参数即可泄露内容，拒绝。
- Reader 查询 Core 最新批准内容：可能包含未激活或其他站点内容，不符合 Publication 范围，拒绝。
- 搜索索引作为真源、浏览器直接查询：无法统一权限与重建边界，拒绝。

## Follow-ups

Phase 4 实现两类 Search API、索引及授权/重建/切换验证，依赖 [ADR-003](ADR-003-publication-manifest.md)与 [ADR-008](ADR-008-openapi-first.md)；Phase 8 完整验证指标与保留期。当前没有索引、查询或 Analytics 运行证据。

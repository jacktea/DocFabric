# ADR-029 — 站点显式停用与归档读者边界

- Status: Accepted（P3-T012 交付实现）
- Date: 2026-10-29
- Scope: Site 公开服务开关、Project/Space 归档对读者与后续构建的影响

## Context

[最终冻结决定](../design/decisions.md#2026-10-17-人工评审确认与设计基线冻结approved)规则 7 与 [ADR-003](ADR-003-publication-manifest.md) 第 8 条规定：Project/Space 归档冻结新建、编辑与新发布构建，但既有线上站点保持原样可访问；下线必须在站点管理中显式执行"停用站点"。[ADR-011](ADR-011-space-lifecycle.md) 把归档定为单向命令并声明"停用站点仍属 Phase 3"；[ADR-028](ADR-028-public-reader-serving.md) 交付了匿名公开读取并把"停用后的公开读取语义"留给本 ADR。P3-T012 需要在不发明产品规则的前提下补齐这一显式命令及其确切读取状态。

## Decision

1. **停用是唯一的可访问性开关**：新增 `POST /sites/{siteId}/deactivate`（`deactivateSite`，OpenAPI 0.23.0），必填 `Idempotency-Key`，封闭正文 `{confirmed: true, reason: string ≤500}`（空串允许，语义与回滚命令词表一致）。首次成功在同一事务内写不可变 `site_deactivations` 记录（捕获当时的 `publicationId`/`buildId` 精确 head，无 head 时两者皆 null）并把 `sites.serving_state` 置 `deactivated`，返回 201；`sites` 行更新事件与记录事件共享同一 `site-deactivate` operation/mutation（对齐激活配对先例）。
2. **授权与归档准入**：当前项目管理员或站点负责人（与构建/激活/回滚相同的 admission）；非两者 403。**Project 归档不阻止停用**：归档的默认义务是保留线上站点，停用正是其显式下线路径（ADR-011 边界），因此归档项目中仍可停用；这与归档冻结"新发布构建"不冲突——停用不构建、不切换指针、不改写任何制品。
3. **幂等与 no-op**：同 key 24 小时内按持久重放表 `site_deactivate_requests` 精确重放（重放前复查授权与站点存在性）；同 key 不同指纹 409 `IDEMPOTENCY_KEY_REUSED`。对已停用站点换新 key 是授权 no-op：返回既有记录与 200，不追加行、不产生新事件——停用没有第二次业务效果。
4. **停用后公开读取的确切状态**：`serving_state='deactivated'` 的站点在两个匿名公开操作上与未知站点、无激活 head、restricted 模式共享同一同形 404（不泄露存在性），判定先于任何对象存储访问——停用站点的制品缺口不会被 503 暴露。ADR-028 第 3/7 条据此修订。制品完整性要求对其余（未停用）站点不变。
5. **停用不冻结编校与发布**：草稿、来源、导航、主题、快照、构建、激活与回滚的行为、授权与归档检查完全不变；停用期间 head 仍可切换（记录捕获的只是停用时刻的 head）。已停用站点的公开读取保持 404，与 head 指向无关。
6. **单向命令，无恢复路径**：冻结基线只定义了停用，未定义恢复服务命令；数据库层以 `site_deactivations` 每站点唯一行与 serving_state 单向迁移触发器强制不可恢复。误停用的修复与 [ADR-011](ADR-011-space-lifecycle.md) 的误归档同样需等待未来正式合同扩展，本 ADR 不发明恢复语义。
7. **归档影响不变量（本项验证而非新规则）**：Space 归档后新快照解析排除该 Space 并计入 `resolution.archivedSpaces`/summary，构建 `warnings` 含 `archived_sources`；pin 住已归档 Space 文档的旧快照拒绝新构建（既有 SOURCE_ARCHIVED）；Project 归档后既有站点公开读取仍 200、新构建 409 ARCHIVED；两者均不改写已激活制品。

## Consequences

读者可访问性从"有 head 即可读"变为"serving 且有可验证 head 才可读"；静态导出链在停用站点上硬失败（导出器取不到 head），这是预期行为。代价是 `Site` 表示新增必填 `servingState`（0.23.0 additive）、事件枚举扩至 31 来源/40 写操作、迁移 0026（26 份/71 表）。管理端站点设置页呈现生命周期/服务状态与危险操作入口（原型 `e41b45ff`「站点生命周期与在线状态」区块与边界说明照录）。fixture 只证明契约形状；真实链路由 `TestSiteDeactivationIntegration` 与 `scripts/site-reader-core.mjs` 的停用/归档段覆盖。

## Alternatives

- 归档即停站：违反冻结规则 7（归档保留线上站点、避免生产断网），拒绝。
- 用 `sites.lifecycle` 复用归档枚举表达停用：混淆"冻结写入"与"暂停读取"两个正交维度，且 sites 无归档命令，拒绝。
- 停用后公开读取返回 503 或专用问题类型：把"人为下线"伪装成故障并泄露存在性，与 ADR-028 同形 404 边界冲突，拒绝。
- 提供恢复服务命令：冻结基线未定义，属发明产品规则，拒绝（记为未来合同扩展）。

## Follow-ups

Phase 4 读者搜索投影按 serving 状态排除停用站点；受限站点运行时鉴权（Phase 7）在公开读取路径前叠加访问判定；如产品需要恢复服务，须以新 ADR 与 additive 合同显式定义。

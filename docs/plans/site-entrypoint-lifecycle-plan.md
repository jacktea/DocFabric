# 站点访问入口生命周期实施计划（P3-E06）

2026-11-20 · 规划登记；`P3-T026` 与 `P3-T027` 均已交付（Done / `self_review_passed`，OpenAPI `0.74.0` / 189 操作、迁移 `0054`，证据 [P3-T026](../issues/evidence/P3-T026.md)、[P3-T027](../issues/evidence/P3-T027.md)）；`P3-E06` 联合收口已于 2026-11-20 完成（真实栈联合验收，Done / `self_review_passed`，自审；证据 [P3-E06](../issues/evidence/P3-E06.md)）。依据 [入口生命周期 Spec](../design/site-entrypoint-lifecycle-spec.md) 与 [ADR-053 增补](../adr/ADR-053-unified-site-runtime-and-entrypoints.md#addendum-2026-11-20--访问入口生命周期撤销还原与释放p3-e06-规划)。

## 基线与归属

在 `codex/site-runtime-delivery@6e01b7f` 之后、契约 **0.72.0 / 187 操作**、迁移 **0052（52 迁移 / 130 表）** 的既有事实上增补 Epic **`P3-E06`（站点访问入口生命周期：还原与释放）**，含 **`P3-T026`、`P3-T027`** 两项 `execution` 级本地任务。

不新建 Phase，不重开 `P3-EXIT`/`P7-EXIT`/`P8-EXIT` 历史 Gate，不改变 V1 发布就绪的独立判定口径，也不包含站点物理硬删除与多 slug 别名（见 Spec §8）。

## 任务顺序与依赖

| 顺序 | Issue | 交付内容 | 前置依赖 |
| --- | --- | --- | --- |
| 1 | [P3-T026](../issues/phase-3/P3-T026.md) | 入口还原：迁移 0053、OpenAPI 0.73.0、Core `restoreSiteEntrypoint`、Admin「已撤销历史」还原动作（**Done / `self_review_passed`**） | `P3-T024`, `P3-T025` |
| 2 | [P3-T027](../issues/phase-3/P3-T027.md) | 入口释放（彻底删除语义）：迁移 0054、OpenAPI 0.74.0、Core `releaseSiteEntrypoint`、部分唯一索引、`allocateSiteSlug` 与 `db-constraints` 同步、Admin 释放与「已释放」区（**Done / `self_review_passed`**） | `P3-T026` |

`P3-T026` 必须先完成：`P3-T027` 的终态约束与触发器写在同一函数 `core_site_entrypoint_scope_guard` 上，且共享同一状态机语义与 DTO 枚举扩展。

## 批次门槛与安全边界

1. **安全底线不可退化**：同一 `(host, base_path)` 在 `state <> 'released'` 范围内唯一；`custom_domain`/`external` 必须 `verified=true` 才参与解析。还原的自定义域名一律回到「待验证」，`verification_token` 重新签发。
2. **物理行保留**：`0045` identity 触发器继续禁止 `DELETE` 与 `(id, site_id, host, base_path, created_at)` 变更；释放是状态终态而非删行。
3. **释放只能从撤销走**：`active` 行必须返回 `409 ENTRYPOINT_NOT_REVOKED`，避免一键误删正在服务的地址；释放需手输 `host + basePath` 精确确认。
4. **不变量不变**：入口状态变更不改写任何历史 `Publication`、候选制品或 `sites.slug`；归档项目/站点冻结写入；跨站 handoff 与运行时不重启、TTL 内即时生效。
5. **计数与断言同步**：`db-constraints.mjs` 中「撤销不可逆」断言改为新语义并新增部分唯一索引/终态断言；`db-smoke` 表清单不变。
6. **验证口径**：
   - `P3-T026`/`P3-T027` 各自执行定向验证（包级 lint/test/build、定向 Go 集成、`validate-contracts`、`db:constraints`、Admin 组件测试），并由实现者按仓库惯例记录 Execution Record 与 evidence；
   - 两项完成后做一次真实栈联合验收：还原即时生效、自定义域名重新验证前后解析差异、释放后跨站点复用同一地址、审计事件可核对；不改写历史 Gate 结论。
   - **批次状态（2026-11-20）**：联合验收已完成并通过（同一真实栈串联两项、渲染器不重启；80 条 report PASS / 0 unverified；自审），证据 [P3-E06](../issues/evidence/P3-E06.md)；`P3-EXIT`/`P7-EXIT`/`P8-EXIT` 历史结论未改写。
7. **交付约定**：逐项经用户授权后 `Planned → Ready → In Progress`；完成后先标 `Review`，复核差异与证据后标 `Done`（自审须注明）；同步 registry、phase README、DEPENDENCIES 与 STATUS 快照；不自动 push/合并/部署。

## 契约与迁移节奏

| Issue | OpenAPI | 迁移 | 新增操作/状态 |
| --- | --- | --- | --- |
| `P3-T026` | `0.73.0`（188 操作） | `0053_site_entrypoint_restore.sql` | `restoreSiteEntrypoint` |
| `P3-T027` | `0.74.0`（189 操作） | `0054_site_entrypoint_release.sql` | `releaseSiteEntrypoint`、`state='released'`/`releasedAt`、`ENTRYPOINT_NOT_REVOKED` |

fixture `cases.json` / `protocol.json` 与 TS/Go 生成代码的计数由实现时按 `pnpm validate-contracts` / `pnpm codegen:check` 实际结果登记，不在计划中预设。

## 后续候选（不纳入本批次）

- 多 slug 别名（`sites.slug` 单值 → 入口别名集合）；
- 站点物理硬删除（Publications、Analytics、搜索索引、其他站点冻结跨站引用的处理）；
- `released` 历史行的归档/压缩策略。

均需另立 Issue 并经用户授权，不因本批次登记自动进入队列。

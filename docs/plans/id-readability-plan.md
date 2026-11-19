# 实体短 ID 策略与管理端可读性治理实施计划

2026-11-18 · 本地交付及联合验收已收口。依据 [Spec](../design/id-readability-and-slug-spec.md) 与 [ADR-052](../adr/ADR-052-entity-id-readability-slugs.md)。

## 基线与归属

在 `codex/admin-ui-shadcn`（`P2-E16` 退出收口之后）规划增补 Epic **`P2-E17`（实体短 ID 策略与管理端可读性治理）**，承接 Phase A（纯前端去噪与导航中文兜底）、Phase B（业务序列号与读模型展示名补齐）、Phase C（短 ID 生成器切换与 Document/Collection 可读 Slug 体系）。本增补不新建 Phase 9，不重开已通过的 `P2-EXIT` / `P3-EXIT` / `P8-EXIT` 等历史 Gate。

## 任务顺序与依赖

六项全部完成，状态为 `Done / self_review_passed`（单独自审）。[registry.json](../issues/registry.json) 记录各项依赖与执行状态。

| 顺序 | 阶段      | Issue                         | 交付                                                               | 前置依赖             |
| ---- | --------- | ----------------------------- | ------------------------------------------------------------------ | -------------------- |
| 1    | Phase A-1 | [P2-T068](../issues/phase-2/P2-T068.md) | 共享 `<CopyableId />` 原语与成员/团队/空间/内容列表去噪            | `P2-T067`            |
| 2    | Phase A-2 | [P2-T069](../issues/phase-2/P2-T069.md) | 站点发布/快照前端视觉反转与导航中文 Slug 兜底修复                  | `P2-T068`            |
| 3    | Phase B-1 | [P2-T070](../issues/phase-2/P2-T070.md) | 发布快照与构建单调业务序号（`snapshotNo` / `buildNo`）契约与持久化 | `P2-T069`, `P3-EXIT` |
| 4    | Phase B-2 | [P2-T071](../issues/phase-2/P2-T071.md) | Core 读模型关联显示名补齐与引用/健康诊断可读化                     | `P2-T068`, `P8-EXIT` |
| 5    | Phase C-1 | [P2-T072](../issues/phase-2/P2-T072.md) | 业务实体短 ID 生成器（`newEntityID`）与 KDoc/派生短 ID 切换        | `P2-T070`, `P2-T071` |
| 6    | Phase C-2 | [P2-T073](../issues/phase-2/P2-T073.md) | Document / Collection 可读 Slug 体系、动态集合路由与联合验收       | `P2-T069`, `P2-T072` |

## 批次门槛与边界

- **Phase A（`P2-T068` / `P2-T069`）**：零 OpenAPI 与数据库变更。必须核实交互回归、`@axe-core/playwright` 零违规与既有的 409/412/403 权限断言全部保留，不靠修改测试断言掩盖回归。
- **Phase B（`P2-T070` / `P2-T071`）**：Additive OpenAPI 与增量迁移（从 `0049` 起顺延）。必须验证并发分配业务序号、存量数据回填及**未授权目标零标题泄露**。
- **Phase C（`P2-T072` / `P2-T073`）**：切换实体 ID 与 KDoc 块 ID 生成器，补齐 Document/Collection Slug 契约与动态集合路由。必须在真实 PostgreSQL + Core + Worker + Admin Web + Astro Renderer 上完成新旧 ID 共存、空库/升级迁移与公开站点可读路由联合验收。
- **交付约定**：每项开工前先复核依赖 Done 证据与 Git 状态再置 `Ready -> In Progress`；完成后先 `Review`，自审范围、差异、验证与依赖后才可 `Done`（标注“自审，非独立审查”），同步 Execution Record、`registry.json`、`STATUS.md` 与 `ADR-052` 状态，仅本地提交。

P2-E17 的最后一项为 P2-T073。真实全栈退出凭证见 [P2-T073 验证证据](../issues/evidence/P2-T073.md)。V1 发布就绪沿用独立判定。

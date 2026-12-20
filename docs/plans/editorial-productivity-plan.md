# 高频编校与审阅工作流提效实施计划（`v1.2-C` / `P2-E34`）

- Status: **Completed（`P2-T158`～`P2-T163` 全部 `Done / self_review_passed` 自审，`P2-E34` 批次收口；证据 [P2-T163.md](../issues/evidence/P2-T163.md) · 收口交接 [P2-E34-closeout-next-session.md](../issues/handoffs/P2-E34-closeout-next-session.md)）**
- Date: 2026-12-20
- Branch: `codex/v1.2c-editorial-productivity`（基于 `main@35d05c03`）
- ADR: [ADR-079](../adr/ADR-079-editorial-productivity-templates-bulk-review-command.md)
- Spec: [editorial-productivity-spec.md](../design/editorial-productivity-spec.md)
- Epic: [P2-E34](../issues/phase-2/README.md#p2-e34)

---

## 1. 任务拆解与依赖拓扑

```mermaid
flowchart LR
    T158["P2-T158 (Done)<br/>OpenAPI 0.106.0 + 迁移 0018"]
    T159["P2-T159 (Done)<br/>文档模板库后端 + .dfpkg 复用"]
    T160["P2-T160 (Done)<br/>批量操作编排 + 审阅指派/门槛后端"]
    T161["P2-T161 (Done)<br/>Admin-Web 模板库 + 批量操作 UI"]
    T162["P2-T162 (Done)<br/>Admin-Web 审阅流 + 全局命令面板"]
    T163["P2-T163 (Done)<br/>全闭环隔离栈验收与批次收口"]

    T158 --> T159
    T158 --> T160
    T159 --> T161
    T160 --> T161
    T160 --> T162
    T161 --> T163
    T162 --> T163
```

| Issue ID                                  | 标题                                                                        | 核心模块边界                                                                                                         | 状态      |
| ----------------------------------------- | --------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- | --------- |
| [`P2-T158`](../issues/phase-2/P2-T158.md) | 契约与迁移底座：OpenAPI `0.106.0` 与迁移 `0018_editorial_productivity.sql`  | `api/openapi.yaml`（含项目级模板路由、`reviewer-candidates`、`ProjectCounts` 增量）、codegen、`backend/migrations/0018_*`（复合外键、引用触发器、`revision_action_requests` 与 `rotate_document_editorial_context` 扩展、无 `ON DELETE SET NULL` 决策列）、`manifest.json`、`scripts/db-{migrate,smoke,constraints}*` | Done |
| [`P2-T159`](../issues/phase-2/P2-T159.md) | 文档模板库 Core API、内置种子模板与 `.dfpkg` 导入导出复用                   | `backend/internal/core/document_templates*.go`（`/projects/{projectId}/document-templates/...`、`builtin_*` ID、`409 BUILTIN_TEMPLATE_READ_ONLY`）、`nativepkg`（`templateMeta` / 多语种 `locale` / ADR-078 D6）、Worker noop ack 核验                                                                    | Done      |
| [`P2-T160`](../issues/phase-2/P2-T160.md) | 批量操作编排端点、审阅指派与未解决批注批准门槛后端                          | `backend/internal/core/{documents_bulk,revisions,project_editorial_settings,documents,counts,document_governance}.go`（独立短事务、子幂等键优先查表、团队成员 `core_project_role`、`reviewer-candidates`、ETag 隔离、变体联合筛选）、审计与并发测试                                                 | Done      |
| [`P2-T161`](../issues/phase-2/P2-T161.md) | 管理台文档模板管理/建文入口与 `DocumentBulkActionBar` 全动作升级            | `apps/admin-web/src/components/{templates,documents}/`（抽离共享成员/审阅人选择器、团队成员设负责人、广播 `NAV_COUNTS_CHANGED_EVENT`、受限文档提示与 `.dfpkg` `locale` 参数）、`services/{template,document}*`、单测                                                                             | Done      |
| [`P2-T162`](../issues/phase-2/P2-T162.md) | 管理台审阅指派/待我审阅/编校策略 UI 与独立 `CommandPalette`（`Cmd/Ctrl+K`） | `apps/admin-web/src/components/{shell/CommandPalette,documents,settings,editor}/`（`reviewer-candidates`、`ProjectCounts`、独立 `"editorial"` Tab、`.closest(".ProseMirror")`、Zen `Escape`、Dirty Guard 与 `P2-T057` 语义 token 守卫）                                                       | Done      |
| [`P2-T163`](../issues/phase-2/P2-T163.md) | `P2-E34` 全闭环真实隔离栈验收、`0017→0018` 升级演练与批次收口               | `core:integration`、`db:smoke`、浏览器 Playwright 全栈脚本（含删用户/软删清指针、受限文档选人、批注不破 `412`、多语种联合筛选、Zen/DirtyGuard）、无障碍、文档与交接收口                                                                                                                         | Done      |

---

## 2. 执行与验证纪律

1. **串行优先、合同先行**：先完成 `P2-T158` 锁定 OpenAPI `0.106.0`、codegen 与迁移 `0018`，再启动 `P2-T159` / `P2-T160`，最后接入前端 `P2-T161` / `P2-T162` 并以 `P2-T163` 收口。2026-12-20 设计评审的全部 P0/P1/P2 修订口径已锁定于 [ADR-079 Addendum](../adr/ADR-079-editorial-productivity-templates-bulk-review-command.md#addendum--design-review-clarifications-2026-12-20)，各任务直接依修订规格实现，无需在编码期临时拍板。
2. **严守历史基线**：不改动 `0001..0017` 任何历史迁移字节；不修改冻结的 `docs/design/REVIEW-INDEX.md`；不破坏 `ProjectQuickSearch.tsx` 与 `p2-t057-shell-hub-search.test.ts`。
3. **关键验证点**：
   - `P2-T158`：`node --test scripts/db-migrate.test.mjs && pnpm db:smoke && pnpm db:constraints && pnpm validate-contracts && pnpm codegen:check`
   - `P2-T159` / `P2-T160`：对应 Go 单测 + `pnpm core:integration`（零 OpenAPI 操作豁免）
   - `P2-T161` / `P2-T162`：`pnpm --dir apps/admin-web test && pnpm --dir apps/admin-web build && pnpm lint`
   - `P2-T163`（已完成）：一次性隔离全栈（PG + RustFS + Meilisearch + Go server/worker + built `admin-web`）全闭环验收（连续 3 轮 exit 0、0 pageerror、axe 0）、`0017→0018` 升级库验证、根级全量门禁全部 exit 0（[证据](../issues/evidence/P2-T163.md)）。
4. **收口交付**：所有任务标 `Done` 前须完成复核（注明自审或独立审查），并按 `AGENTS.md` 更新目标 Issue、`registry.json`、`phase-2/README.md`、`STATUS.md` 与下一候选交接文件（届时下一优先候选批次为 **`v1.2-A` 可观测性与企业生产运维**）。

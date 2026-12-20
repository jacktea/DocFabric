# P2-T163 下一会话交接提示词（`P2-E34` 全闭环真实隔离栈验收、`0017→0018` 升级演练与批次收口）

## 进度摘要

- `P2-E34`（`v1.2-C`）已完成 `P2-T158`（OpenAPI `0.106.0` / codegen / 迁移 `0018`）、`P2-T159`（模板库 Core API / 4 套 `builtin_*` 模板 / `.dfpkg` 模板导入导出 / 事件与 Worker noop ack）、`P2-T160`（批量编排 / 审阅指派与候选人 / 编校策略 GET-PUT / Editorial 写并发隔离 / `block` 批准门槛 / 列表联合过滤与计数 / Core Events 43 kinds·115 operations）、`P2-T161`（Admin-Web 文档模板库管理/建文入口/另存模板、`DocumentBulkActionBar` 六动作真实批量接口、逐项结果与失败项保留勾选、共享成员/审阅人选择器）与 `P2-T162`（管理台「全部 / 待我审阅 / 我负责的 / 审核中」实时 `ProjectCounts` 页签与 `assignedReviewerUserId`/`hasOpenAnnotations` 服务端联合筛选、提审/改派/接单/取消指派 UI、`warn` 确认与 `block` 阻断引导及 `409 UNRESOLVED_ANNOTATIONS_BLOCK_APPROVAL` 处理、退回修改驳回模板 chips、项目设置独立 `"editorial"` Tab、独立 `CommandPalette.tsx` 与 `Cmd/Ctrl+K` 避让/Dirty Guard/Zen `Escape`）。五项均为 **Done / `self_review_passed`（自审）**，本地提交于分支 `codex/v1.2c-editorial-productivity`，未 push、未合并 `main`、未打 tag。
- `P2-T162` 验证：`pnpm --dir apps/admin-web test` **926/926** 通过、`pnpm --dir apps/admin-web build` 通过、`PATH="$HOME/.go/go1.25.5/bin:$PATH" GOTOOLCHAIN=local pnpm lint` 通过（[证据](../evidence/P2-T162.md)）。
- `P2-T163` 当前为 **`Planned`**，依赖 `P2-T161` 与 `P2-T162` 均已完成；本任务尚未开工，等待用户明确调度后按规则认领。

## 代码与契约锚点

- 分支：`codex/v1.2c-editorial-productivity`（基于 `main@35d05c03`；保留工作区已有改动，不 reset）。
- 后端已就绪：
  - OpenAPI `0.106.0`（313 操作）与迁移 `0018_editorial_productivity.sql`（`document_templates`、`document_variants.assigned_reviewer_user_id/assigned_at`、`document_editorial_decisions.reviewer_user_id`、`project_editorial_settings`、`revision_action_requests` 扩展）；
  - 模板端点 `/projects/{projectId}/document-templates/...`（内置 `builtin_prd` / `builtin_sop` / `builtin_postmortem` / `builtin_release_notes`）；批量 `POST /projects/{projectId}/documents/bulk`；编校设置 `GET/PUT /projects/{projectId}/editorial-settings`；审阅候选 `GET /documents/{documentId}/editorial/reviewer-candidates`；审阅指派 `PUT /documents/{documentId}/editorial/reviewer?locale=...`；`GET /projects/{projectId}/counts` 含 `assignedToMeDocuments`/`ownedByMeDocuments`；`GET /projects/{projectId}/documents` 支持 `assignedReviewerUserId`/`hasOpenAnnotations` 与 `locale` 联合过滤；`approve` 在 `block` 策略下返回 `409 UNRESOLVED_ANNOTATIONS_BLOCK_APPROVAL` + `unresolvedCount`。
- 前端已交付锚点：
  - `apps/admin-web/src/components/shell/CommandPalette.tsx`（挂 `ProjectAppShell`，`TopBar` 触发按钮）；
  - `apps/admin-web/src/components/documents/DocumentManagementView.tsx` / `DocumentToolbar.tsx` / `DocumentTable.tsx`；
  - `apps/admin-web/src/components/editor/ReviewerAssignmentBar.tsx`、`document-editor-parts/SubmitReviewDialog.tsx`、`ContentReviewWorkbench.tsx`、`RevisionReview.tsx`；
  - `apps/admin-web/src/components/settings/ProjectSettingsView.tsx`（`"basic"` / `"ai"` / `"editorial"`）与 `ProjectEditorialSettingsSection.tsx`；
  - `apps/admin-web/src/services/{documentService,editorService,projectAdminService}.ts` 及 fixture 适配；
  - 既有硬守卫：`ProjectQuickSearch.tsx` 保持原样、`p2-t057-shell-hub-search.test.ts`、`p2-t118-document-annotations.test.ts`、`p2-t141-admin-phase2-closure.test.ts`、`p2-t162-editorial-command-palette.test.ts` 以及 `.agents/skills/release/SKILL.md` 发布门禁边界。
- 证据基线：[P2-T158](../evidence/P2-T158.md) · [P2-T159](../evidence/P2-T159.md) · [P2-T160](../evidence/P2-T160.md) · [P2-T161](../evidence/P2-T161.md) · [P2-T162](../evidence/P2-T162.md)。
- 规格/计划：[ADR-079](../../adr/ADR-079-editorial-productivity-templates-bulk-review-command.md) · [editorial-productivity-spec.md](../../design/editorial-productivity-spec.md) §5 · [editorial-productivity-plan.md](../../plans/editorial-productivity-plan.md)。

## 非目标边界

- 不改动 `P0-EXIT`～`P8-EXIT` 历史门禁结论；不回改历史迁移 `0001..0017`；不发明新的产品规则或 URI/格式。
- 不实现额外的产品功能；如发现前后端联调缺陷，仅在 `P2-T163` 验收范围内修复并如实记录证据与回归测试。
- 未经用户明确授权不得 push、合并 `main`、打 tag、发布或调用外部执行模型（发布流程仅在用户明确要求时按 `.agents/skills/release/SKILL.md` 执行）。
- 保留工作区已有修改，不 reset/覆盖/清理他人工作；新建分支（如需要）默认 `codex/` 前缀。

## 可直接复制的下一会话启动提示词

```text
请认领并执行 DocFabric 本地 Issue P2-T163（P2-E34 / v1.2-C 全闭环真实隔离栈验收、0017→0018 升级演练与批次收口）。

开始前按 docs/README.md 分层加载：
- AGENTS.md
- docs/issues/registry.json（确认 P2-T163 为 Planned，依赖 P2-T161 与 P2-T162 均已 Done，等用户调度后再认领）
- docs/issues/phase-2/P2-T163.md
- docs/issues/evidence/P2-T158.md、P2-T159.md、P2-T160.md、P2-T161.md、P2-T162.md
- docs/issues/handoffs/P2-T163-next-session.md
- docs/adr/ADR-079-editorial-productivity-templates-bulk-review-command.md
- docs/design/editorial-productivity-spec.md §5
- docs/plans/editorial-productivity-plan.md

目标与边界：
- 当前分支 codex/v1.2c-editorial-productivity（基于 main@35d05c03）；保留工作区已有修改，不 reset 他人工作。
- 在一次性真实隔离全栈（PostgreSQL + RustFS + Meilisearch + Go server/worker + built admin-web）完成：
  1) 0001..0017 建库写入样本后执行 0018 升级，核验默认策略 warn、历史数据零丢失、新表约束与 z_core_change 触发器；
  2) pnpm core:integration（OpenAPI 0.106.0 全量操作零豁免）；
  3) 两轮可复现 Playwright 浏览器验收（零 pageerror、axe 0 critical/serious）：模板建文/另存/删除保护/.dfpkg 导入导出与权限/归档；批量 6 动作（含团队派生成员、部分成功保留勾选、submit_review 幂等重放、move_to_trash 遇站点引用不强解绑、侧栏计数实时刷新）；审阅指派/待我审阅联合筛选/warn·block 策略/editorial Tab/驳回模板/解决批注后批准；CommandPalette 跨空间导航、快捷建文 Dirty Guard、编辑区 Cmd/Ctrl+K 仍打开超链接、Cmd/Ctrl+Shift+K 唤起面板、Zen Escape 不误退并归还焦点、移动端视口；全程 Active Publication 不被意外修改；
  4) 根级全量门禁与批次收口文档同步（registry.json、phase-2/README.md、STATUS.md、ROADMAP.md、P2-E34-closeout-next-session.md 指向下一优先批次 v1.2-A）。
- 不实现额外产品功能；不改下降历史门禁；不改历史迁移 0001..0017；未经授权不 push/合并 main/打 tag/发布。
- 完成后如实记录 Execution Record、证据文件 docs/issues/evidence/P2-T163.md 与自审/独立审查状态，更新 registry/STATUS/phase README/ROADMAP 与批次收口交接，并在回复中附上下一批次交接提示词。
```

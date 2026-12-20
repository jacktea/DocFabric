# P2-T161 下一会话交接提示词（管理台文档模板管理/建文入口与 `DocumentBulkActionBar` 全动作升级）

## 进度摘要

- `P2-E34`（`v1.2-C`）已完成 `P2-T158`（OpenAPI `0.106.0` / codegen / 迁移 `0018`）、`P2-T159`（9 个模板 API / 4 套 `builtin_*` 模板 / `.dfpkg` 模板导入导出 / 模板事件与 Worker noop ack）与 `P2-T160`（批量编排 / 审阅指派 / 编校策略 GET-PUT / Editorial ETag 隔离 / block 批准门槛 / 列表联合过滤与计数 / Core Events 43 kinds·115 operations）。三项均为 **Done / `self_review_passed`（自审）**，本地提交于分支 `codex/v1.2c-editorial-productivity`，未 push、未合并 `main`、未打 tag。
- `P2-T160` 严格 `pnpm core:integration` 已 exit `0`：全部 `313/313` OpenAPI 操作 live HTTP 抓包零豁免、4449 响应校验、43 kinds / 115 operations Core Events 全覆盖（[证据](../evidence/P2-T160.md)）。
- `P2-T161` 当前为 **`Planned`**，依赖 `P2-T159`、`P2-T160` 已完成；本任务尚未开工，等待用户明确调度后按规则认领。

## 代码与契约锚点

- 分支：`codex/v1.2c-editorial-productivity`（基于 `main@35d05c03`；保留工作区已有改动，不 reset）。
- 后端已冻结并实现：OpenAPI `0.106.0`（313 operations）中 9 个模板操作位于 `backend/internal/core/document_templates.go` / `document_template_builtins.go`；批量操作 `backend/internal/core/documents_bulk.go`（`POST /projects/{projectId}/documents/bulk`，≤50 篇、6 类动作、逐篇独立短事务部分成功明细）；审阅指派与候选在后端已具备（`/documents/{documentId}/editorial/reviewer-candidates`、`PUT .../editorial/reviewer`）；项目成员/审阅人候选与模板接口均可直接消费。
- 前端锚点：`apps/admin-web/src/components/documents/DocumentBulkActionBar.tsx`、`apps/admin-web/src/services/documentService.ts`、`apps/admin-web/src/components/settings/ProjectSettingsView.tsx`、`apps/admin-web/src/components/shell/ProjectAppShell.tsx`、`apps/admin-web/src/tests/p2-t057-shell-hub-search.test.ts`；模板服务/组件目录范式参考既有 Admin-Web 服务与 `packages/core-client/src/schema.gen.ts` 已再生类型。
- 契约/夹具：`api/openapi.yaml`、`api/fixtures/cases.json`、`packages/core-client/src/schema.gen.ts`；事件契约 `api/events/change.schema.json` 与 `docs/adr/ADR-079-editorial-productivity-templates-bulk-review-command.md` Addendum。
- 既有约束：`ProjectQuickSearch.tsx` 保持原样；作者界面禁止 AST/S3/Schema/WorkingCopy/Keyset/ETag 等内部术语；不引入 Git/PR/CI 概念；批量栏禁止出现批准/发布动作。

## 非目标边界

- 不改后端契约/迁移与已完成 Core API（除为接入发现的真实阻塞并须先报告）；不改 `P2-T162` 的审阅/命令面板/项目设置 `"editorial"` Tab（本任务仅做模板入口与 `DocumentBulkActionBar` 六动作升级；可抽离共享成员/审阅人选择器组件供 P2-T162 复用）。
- 不修改 `ProjectQuickSearch.tsx`、`p2-t057-shell-hub-search.test.ts`、`KdocEditor.tsx` 既有 `Mod-K` 超链接行为；不新增第 5 类角色、不扩展 ADR-071 Webhook 枚举、不修改历史迁移 `0001..0017`、不 push/合并/tag/发布。
- 模板库后端由 `P2-T159` 完成，本任务只做管理台 UI/服务接入；批量动作必须消费真实 `POST /projects/{projectId}/documents/bulk`，不得退回前端串行逐篇写或静默吞失败。

## 可直接复制的下一会话启动提示词

```text
请认领并执行 DocFabric 本地 Issue P2-T161（P2-E34 / v1.2-C 管理台文档模板管理/建文入口与 DocumentBulkActionBar 全动作升级）。

开始前按 docs/README.md 分层加载：
- AGENTS.md
- docs/issues/registry.json（确认 P2-T161 为 Planned，依赖 P2-T159、P2-T160 已 Done，等用户调度后再认领）
- docs/issues/phase-2/P2-T161.md
- docs/issues/evidence/P2-T159.md
- docs/issues/evidence/P2-T160.md
- docs/issues/handoffs/P2-T161-next-session.md
- docs/adr/ADR-079-editorial-productivity-templates-bulk-review-command.md（D1/D2 与 2026-12-20 Addendum）
- docs/design/editorial-productivity-spec.md（§3.1、§3.2、§4.1、§4.2）

目标与边界：
- 当前分支 codex/v1.2c-editorial-productivity（基于 main@35d05c03）；保留工作区已有修改，不 reset 他人工作。
- 在 apps/admin-web 实现模板库管理/预览/编辑/删除/导入导出/从模板建文/另存模板入口，并接入 POST /projects/{projectId}/documents/bulk 的六类动作（assign_owner/team member picker、set_governance_dates、set_audience、move_to_node、submit_review、move_to_trash）；结果明细、失败项保留勾选、NAV_COUNTS_CHANGED_EVENT 广播；抽离共享项目成员/审阅人选择器组件供 P2-T162 复用。
- 不实现 P2-T162 的审阅指派/待我审阅/编校策略 UI 与 CommandPalette；不改 ProjectQuickSearch.tsx 与既有 p2-t057 断言；不改模板后端实现、不修改历史迁移 0001..0017，不 push/合并/tag。
- 完成后运行 pnpm --dir apps/admin-web test、pnpm --dir apps/admin-web build、pnpm lint，记录 Execution Record、证据文件与自审状态，更新 registry/STATUS/phase README 与后续交接，提交代码（不 push、不合并 main、不打 tag）。
```

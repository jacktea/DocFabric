# P2-T162 下一会话交接提示词（管理台审阅指派/待我审阅/编校策略 UI 与独立 `CommandPalette`）

## 进度摘要

- `P2-E34`（`v1.2-C`）已完成 `P2-T158`（OpenAPI `0.106.0` / codegen / 迁移 `0018`）、`P2-T159`（模板库 Core API / 4 套 `builtin_*` 模板 / `.dfpkg` 模板导入导出 / 事件与 Worker noop ack）、`P2-T160`（批量编排 / 审阅指派与候选人 / 编校策略 GET-PUT / Editorial ETag 隔离 / block 批准门槛 / 列表联合过滤与计数 / Core Events 43 kinds·115 operations）与 `P2-T161`（Admin-Web 文档模板库管理/建文入口/另存模板、`DocumentBulkActionBar` 六动作真实批量接口、逐项结果与失败项保留勾选、共享成员/审阅人选择器）。四项均为 **Done / `self_review_passed`（自审）**，本地提交于分支 `codex/v1.2c-editorial-productivity`，未 push、未合并 `main`、未打 tag。
- `P2-T161` 验证：`pnpm --dir apps/admin-web test` 918/918 通过、`pnpm --dir apps/admin-web build` 通过、`PATH="$HOME/.go/go1.25.5/bin:$PATH" GOTOOLCHAIN=local pnpm lint` 通过（[证据](../evidence/P2-T161.md)）。
- `P2-T162` 当前为 **`Planned`**，依赖 `P2-T160` 已完成；本任务尚未开工，等待用户明确调度后按规则认领。

## 代码与契约锚点

- 分支：`codex/v1.2c-editorial-productivity`（基于 `main@35d05c03`；保留工作区已有改动，不 reset）。
- 后端已冻结并实现：
  - `GET /projects/{projectId}/editorial-settings` / `PUT /projects/{projectId}/editorial-settings`（强 `If-Match`，仅 Project Administrator，`unresolvedAnnotationPolicy: off|warn|block`，`rejectionTemplates[]` ≤20）；
  - `GET /documents/{documentId}/editorial/reviewer-candidates`（仅返回对目标文档具备实时 `approve` 权成员，支持 `q`/`limit`/`cursor`）；
  - `PUT /documents/{documentId}/editorial/reviewer?locale=...`（统一按 `submit_review` 鉴权，强 `If-Match` + `Idempotency-Key`，仅 `in_review`，`reviewerUserId:null` 取消，重复指派 no-op）；
  - `GET /projects/{projectId}/counts` 返回 `assignedToMeDocuments` / `ownedByMeDocuments`；`GET /projects/{projectId}/documents` 支持 `assignedReviewerUserId=me|unassigned|<userId>` 与 `hasOpenAnnotations=true|false`；
  - `applyEditorialAction` 响应 `Editorial` 含 `assignedReviewerUserId` / `assignedReviewerDisplayName` / `assignedAt` / `unresolvedAnnotationCount` / `unresolvedAnnotationPolicy`，`approve` 的 `block` 策略返回 `409 UNRESOLVED_ANNOTATIONS_BLOCK_APPROVAL` + `unresolvedCount`。
- 前端可复用锚点（P2-T161 已交付）：
  - `apps/admin-web/src/components/members/ProjectMemberPicker.tsx`（`ProjectMemberPicker` / `ReviewerPicker`，后者接受 `ReviewerCandidateOption[]`，可直接传入文档级 `reviewer-candidates`）；
  - `apps/admin-web/src/components/members/memberDirectoryModel.ts`（`loadAllProjectMembers`、`projectReviewerCandidates`、`memberSourcesSummary`、`reviewerCandidateOptions`）与 `useProjectMembers.ts`；
  - `apps/admin-web/src/components/documents/DocumentManagementView.tsx`（文档快捷视图/筛选/列表，当前 `filters` 尚无 `assignedReviewerUserId` / `hasOpenAnnotations`）、`DocumentBulkActionBar.tsx`（批量子幂等键模式可参考）；
  - `apps/admin-web/src/services/documentService.ts`（`HttpDocumentService` 可扩展 reviewer-candidates / reviewer assign / editorial settings 或新增独立 service 并接入 `consoleServices`）、`editorService.ts`（`Editorial` 类型来自 codegen，已含新字段）。
- 契约/夹具：`api/openapi.yaml`（0.106.0）、`api/fixtures/cases.json`、`packages/core-client/src/schema.gen.ts`、`docs/adr/ADR-079-editorial-productivity-templates-bulk-review-command.md` Addendum、`docs/design/editorial-productivity-spec.md` §4.3/§4.4。
- 既有约束：`ProjectQuickSearch.tsx` 保持原样，不破 `p2-t057-shell-hub-search.test.ts`；不改 `KdocEditor.tsx` 既有 `Mod-K` 超链接行为；作者界面禁止 AST/S3/Schema/WorkingCopy/Keyset/ETag 等内部术语；不新增第 5 类角色；不扩展 ADR-071 Webhook 枚举；不引入 Git/PR/CI 概念。

## 非目标边界

- 不改后端已完成 Core API/OpenAPI/迁移；如发现真实阻塞须先记录并报告。
- 不实现 P2-T163 的真实隔离全栈/浏览器联合验收或批次收口；不改历史迁移 `0001..0017`；不 push/合并/tag/发布。
- 保留 P2-T161 模板/批量入口与共享选择器行为，不重构无关模块。

## 可直接复制的下一会话启动提示词

```text
请认领并执行 DocFabric 本地 Issue P2-T162（P2-E34 / v1.2-C 管理台审阅指派/待我审阅/编校策略 UI 与独立 CommandPalette（Cmd/Ctrl+K））。

开始前按 docs/README.md 分层加载：
- AGENTS.md
- docs/issues/registry.json（确认 P2-T162 为 Planned，依赖 P2-T160 已 Done，等用户调度后再认领）
- docs/issues/phase-2/P2-T162.md
- docs/issues/evidence/P2-T160.md
- docs/issues/evidence/P2-T161.md
- docs/issues/handoffs/P2-T162-next-session.md
- docs/adr/ADR-079-editorial-productivity-templates-bulk-review-command.md（D3/D4 与 2026-12-20 Addendum）
- docs/design/editorial-productivity-spec.md（§3.3、§4.3、§4.4）
- docs/design/decisions.md Addendum 2026-12-09 与 apps/admin-web/src/tests/p2-t057-shell-hub-search.test.ts

目标与边界：
- 当前分支 codex/v1.2c-editorial-productivity（基于 main@35d05c03）；保留工作区已有修改，不 reset 他人工作。
- 在 apps/admin-web 实现：文档台账「全部 / 待我审阅 / 我负责的 / 审核中」实时计数页签（消费 ProjectCounts 的 assignedToMeDocuments/ownedByMeDocuments，不用假 0）与 assignedReviewerUserId/hasOpenAnnotations 服务端联合筛选；提审/改派/接单/取消指派 UI（复用 P2-T161 抽离的 ReviewerPicker，调用 reviewer-candidates/reviewer 端点，强 If-Match + Idempotency-Key）；审阅态指派审阅人显示；批准时 warn 确认提示（含打开批注侧栏）与 block 阻断引导（处理 409 UNRESOLVED_ANNOTATIONS_BLOCK_APPROVAL）；退回修改弹窗接入项目驳回意见模板快捷填入；ProjectSettingsView 新增独立 "editorial" Tab（配置 unresolvedAnnotationPolicy 与 ≤20 条 rejectionTemplates，强 If-Match，切 Tab 脏态拦截，仅 Administrator 可保存）；新增独立 components/shell/CommandPalette.tsx 挂载 ProjectAppShell/TopBar（编辑区外 Cmd/Ctrl+K、编辑区内保留 KdocEditor Mod-K 并支持 Cmd/Ctrl+Shift+K、role="dialog"、Escape preventDefault 兼容 Zen、焦点归还、Dirty Guard、防抖检索，禁止改写 ProjectQuickSearch.tsx 与 p2-t057 断言）。
- 不实现 P2-T163 的隔离全栈/浏览器联合验收；不改后端契约/迁移与历史迁移 0001..0017；不 push/合并/tag。
- 完成后运行 pnpm --dir apps/admin-web test、pnpm --dir apps/admin-web build、pnpm lint（按仓库要求前置 Go 1.25.5 PATH），记录 Execution Record、证据文件 docs/issues/evidence/P2-T162.md 与自审状态，更新 registry/STATUS/phase README 与后续交接，提交代码（不 push、不合并 main、不打 tag）。
```

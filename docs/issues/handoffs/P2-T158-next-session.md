# P2-T158 下一会话交接提示词（`v1.2-C` / `P2-E34` 首发任务）

## 进度摘要

- 阶段 0（`v1.0.x` 稳态加固与残余清债）已于 `2026-12-20` 本地提交并快进合入 `main@35d05c03`（未 push / 未发布）。
- 阶段 1 首发批次 **`v1.2-C`（高频编校与审阅工作流提效）** 已在分支 `codex/v1.2c-editorial-productivity` 完成立项规划并冻结：
  - [ADR-079](../../adr/ADR-079-editorial-productivity-templates-bulk-review-command.md)
  - [editorial-productivity-spec.md](../../design/editorial-productivity-spec.md)
  - [editorial-productivity-plan.md](../../plans/editorial-productivity-plan.md)
  - Epic `P2-E34`（`P2-T158`～`P2-T163`）已登记至 `docs/issues/registry.json` 与 `docs/issues/phase-2/README.md`。
- `P2-T158` 当前状态为 **`Ready`**（待用户明确授权后认领开工）；`P2-T159`～`P2-T163` 为 `Planned`。

## 代码与契约锚点

- OpenAPI 基线：`api/openapi.yaml`（`0.105.0`，299 操作）→ 目标 **`0.106.0`**（向后兼容增量）。
- 迁移基线：`backend/migrations/manifest.json`（止于 `0017_drop_legacy_list_snapshots.sql`，132 public 表，42 `z_core_change`）→ 新增前向迁移 **`0018_editorial_productivity.sql`**。
- 关键参考表：`backend/migrations/0001_core.sql` 中的 `documents`、`document_variants`、`document_editorial_decisions`、`document_annotation_threads`、`revision_action_requests`、`project_ai_settings`、`spaces`、`projects` 与 `rotate_document_editorial_context()`。
- 后续模块锚点：`backend/internal/core/{documents,revisions,document_governance,counts,document_annotations}.go`、`apps/admin-web/src/components/documents/DocumentBulkActionBar.tsx`、`apps/admin-web/src/components/settings/ProjectSettingsView.tsx`、`apps/admin-web/src/tests/p2-t057-shell-hub-search.test.ts`、`packages/kdoc-editor/src/react/KdocEditor.tsx:1063`。

## 非目标边界

- 不修改历史迁移 `0001..0017` 任何字节。
- 本任务不实现业务 handler 或前端页面（分别归 `P2-T159`～`P2-T162`）。
- 不新增 `.dfpkg` `formatVersion`，不新增第 5 类角色，不扩展 `ADR-071` 的 8 类 Webhook 事件枚举，批量枚举禁止 `approve`/`publish`。
- 未经用户授权不执行 `git push`、合并 `main`、打 tag 或发布。

## 可直接复制的下一会话启动提示词

```text
请认领并执行 DocFabric 本地 Issue P2-T158（P2-E34 / v1.2-C 契约与迁移底座）。

开始前先按 docs/README.md 分层加载：
- AGENTS.md
- docs/issues/registry.json（确认 P2-T158 为 Ready 且依赖 P2-T157 已 Done）
- docs/issues/phase-2/P2-T158.md
- docs/adr/ADR-079-editorial-productivity-templates-bulk-review-command.md
- docs/design/editorial-productivity-spec.md

目标与边界：
- 分支：codex/v1.2c-editorial-productivity（基于 main@35d05c03）
- 完成 api/openapi.yaml 0.105.0 -> 0.106.0 增量契约与 Go/TS codegen（模板端点统一在 /projects/{projectId}/document-templates/... 下，内置模板 ID 用 builtin_*，新增 reviewer-candidates 与 ProjectCounts 增量，VariantSummary 承载变体级审阅人与批注数，Document 根级无单数审阅人字段）
- 新增前向迁移 backend/migrations/0018_editorial_productivity.sql 与更新 manifest.json、db-migrate/smoke/constraints 断言（不改 0001..0017 任何字节）
- 严守 2026-12-20 评审收敛口径：bulk 枚举禁 approve/publish；project_editorial_settings 默认 unresolved_annotation_policy='warn'；document_templates 挂复合外键 + asset_references/drawing_references 触发器；document_editorial_decisions.reviewer_user_id 不带 ON DELETE SET NULL；document_variants 挂置空 assigned_at 的 BEFORE UPDATE 触发器、状态一致性 CHECK 与 rotate_document_editorial_context 扩展；revision_action_requests 扩展允许 'assign-reviewer' 与 'bulk-submit-review'
- 工具链：运行 Go/集成命令前设置 PATH="$HOME/.go/go1.25.5/bin:$PATH" GOTOOLCHAIN=local
- 完成后运行 validate-contracts、codegen:check、db-migrate.test.mjs、db:smoke、db:constraints、lint，按 AGENTS.md 记录 Execution Record、证据文件与自审状态，并生成 P2-T159/P2-T160 交接提示词。不要 push、合并 main 或打 tag。
```

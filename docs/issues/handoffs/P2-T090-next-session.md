# P2-T090 下一会话交接文档

- 候选任务：[P2-T090 — 内容两级删除与回收站真实栈全链路联合验收、`0062→0063` 升级演练与合并收口](../phase-2/P2-T090.md)
- 当前状态：`Planned`（所有前置依赖 `P2-T087`、`P2-T088`、`P2-T089` 均已 `Done` / `self_review_passed`，等待用户明确调度开启）
- 所属批次：`P2-E20`（分支 `codex/content-deletion-trash`，本地已提交 `P2-T086`～`P2-T089`，未 push；收口时本地合并回 `codex/phase-9-ai`）

## 1. 当前进度摘要

- `P2-T086`：OpenAPI `0.84.0` 与迁移 `0063`（软删字段、`deleted_at IS NULL` 部分索引、`core_capture_faq_change` 触发器等）已落地，见 [P2-T086 Evidence](../evidence/P2-T086.md)。
- `P2-T087`：Core 文档/单语种两级删除、`promote`/`cascade` 子文档策略、活跃站点 `NODE_IN_USE` 与 `force: true` 原子解绑、空间回收站、深链同形 404、`cancelDocumentAIJobs`/`cancelVariantAIJobs` 与空间导出过滤已落地，见 [P2-T087 Evidence](../evidence/P2-T087.md)。
- `P2-T088`：Core FAQ/单语种/API 定义 15 项操作、`deleted_at IS NULL` 全表清理、Meilisearch 增量/全量索引防重现、Worker AI 翻译竞态防复活与 `TestFaqDeletionIntegration`/`TestApiDefinitionDeletionIntegration` 已落地，见 [P2-T088 Evidence](../evidence/P2-T088.md)。
- `P2-T089`：Admin-Web `trashService.ts`（`@docfabric/core-client` `0.84.0`）、共享弹窗（`DeleteDocumentModal` / `DeleteApiDefinitionModal` / `DeleteFaqModal` / `DeleteVariantModal` / `PurgeConfirmDialog` / `EmptyTrashDialog`）、`SpaceTreePanel`/`DocumentEditor`/`DocumentTable`/`SpaceTrashTab`/`DocumentDeepLinkResolver`/`FaqManagementView`/`FaqEditorView`/`ApiDefinitionManagementView`/`ApiDefinitionDetailView` 全套删除/单语种/回收站 UI 与 617 条 admin-web 单测已落地并通过 `lint` / `test` / `build`（含 `176` TSX UI 边界闭环），见 [P2-T089 Evidence](../evidence/P2-T089.md)。

## 2. 关键代码与契约锚点

- 架构与功能规范：
  - [ADR-060 — 内容两级删除与回收站、站点绑定强制解绑与单语种保留规则](../../adr/ADR-060-content-deletion-trash-and-force-unbind.md)
  - [content-deletion-and-trash-spec.md](../../design/content-deletion-and-trash-spec.md)
  - [content-deletion-and-trash-plan.md](../../plans/content-deletion-and-trash-plan.md)
- 关键后端与前端入口：
  - `backend/migrations/0063_content_deletion_and_trash.sql`
  - `backend/internal/core/{document_deletion.go,faq_deletion.go,api_definition_deletion.go}`
  - `backend/internal/worker/{search_projection.go,ai_jobs.go}`
  - `apps/admin-web/src/services/trashService.ts`
  - `apps/admin-web/src/components/trash/{DeleteDocumentModal.tsx,DeleteVariantModal.tsx,TrashConfirmDialogs.tsx,trashFormatters.ts}`
  - `apps/admin-web/src/components/spaces/SpaceTrashTab.tsx`
  - `apps/admin-web/src/components/shell/DocumentDeepLinkResolver.tsx`
- 既有真实栈联合验收参考脚本（可复用启动、容器隔离库与 Playwright+axe 框架）：
  - `scripts/p9-t006-ai-milestone-e2e.mjs` / `scripts/p2-t079-space-unified-tree-e2e.mjs`

## 3. 非目标与注意事项

- 不推进、不启动 `P9-T007` 代码实现；仅更新合并后 `codex/phase-9-ai` 上的下一候选提示词。
- 不向任何远端执行 `git push`（需用户另行明确授权）。
- 注意检查工具链环境：`Go 1.25.5` 位于 `/Users/xiaogang/sdk/go1.25.5/bin`（执行根级 `pnpm lint/test/build` 与 Go 命令前需确保 `PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH"` 与 `GOTOOLCHAIN=local`）。
- 若需修复实测缺陷，必须保留 `apps/site-renderer` 读者端既有 V3 协议兼容性，且彻底删除不得破坏既有 `publication_*` 历史快照与回滚。

## 4. 下一会话可直接复制的启动提示词

```text
请执行 P2-T090（内容两级删除与回收站真实栈全链路联合验收、0062→0063 升级演练与合并收口）。

开始前请先按 AGENTS.md 与 docs/README.md 要求读取：
1. AGENTS.md、docs/issues/registry.json（P2-T090）、docs/issues/phase-2/P2-T090.md、docs/issues/handoffs/P2-T090-next-session.md
2. docs/adr/ADR-060-content-deletion-trash-and-force-unbind.md、docs/design/content-deletion-and-trash-spec.md、docs/plans/content-deletion-and-trash-plan.md
3. 确认当前处于 codex/content-deletion-trash 分支，P2-T086～P2-T089 均为 Done，然后认领 P2-T090 为 In Progress。

执行目标与范围：
- 编写并执行 scripts/p2-t090-content-deletion-e2e.mjs，在隔离 PostgreSQL（同时验证空库 0001..0063 与含存量内容/历史已激活 V3 站点的 0062→0063 无损升级）+ RustFS + Meilisearch + 真实 docfabric-server / docfabric-worker / 单一多站点 site-renderer + 生产构建 admin-web + Playwright Chromium 下完成连续两轮全绿验收：
  1. Document 一级删除、树与 slug 立即释放、Meilisearch 管理搜索收敛、旧深链「已移入回收站」引导页与还原；
  2. promote / cascade 子文档策略及含无权自定义权限子文档时 cascade 返回 403 原子回滚；
  3. 站点显式绑定（subtree / page / api_definition）默认 409、无站点管理权 force:true 返回 403、管理员勾选强制解绑同事务解除站点草稿绑定且既有已激活线上站点 200 与回滚零中断；
  4. Document & FAQ 单语种删除（最后 1 语种 409、中断进行中翻译任务防复活、恢复回落 draft、直接重建 Re-open 保持修订号单调递增、彻底删除后从 rev #1 起步）；
  5. FAQ & API 两级删除、API 还原 slugReallocated 提示、二级彻底删除与清空回收站（含历史修订清源表、core_change_audit 保留、线上站点与历史回滚完好、孤儿素材释放与已发布素材保留）；
  6. Viewer 403 / 归档 409 / If-Match 412 / 清空空间回收站 skippedCount 零泄露、1440×900 与 390×844 布局零溢出、弹窗焦点恢复及 @axe-core/playwright 0 critical/serious 违规。
- 运行（Go 命令前置 PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH" GOTOOLCHAIN=local）：
  - node scripts/p2-t090-content-deletion-e2e.mjs（连续两轮）
  - pnpm validate-contracts && pnpm codegen:check && pnpm db:smoke && pnpm db:constraints && pnpm core:integration
  - pnpm lint && pnpm test && pnpm build
- 编写 docs/issues/evidence/P2-T090.md，自审并标记 P2-T090 为 Done，更新 registry.json、STATUS.md、docs/issues/phase-2/README.md、docs/issues/DEPENDENCIES.md、docs/design/content-deletion-and-trash-spec.md 与 docs/plans/content-deletion-and-trash-plan.md；本地将 codex/content-deletion-trash 合并回 codex/phase-9-ai（不要 push 远端），复核合并后状态并更新 docs/issues/handoffs/P9-T007-next-session.md（保持 P9-T007 为 Planned，不要开始 P9-T007）。
```

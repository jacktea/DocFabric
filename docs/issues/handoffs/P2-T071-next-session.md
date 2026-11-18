# 下一会话提示词：P2-T071

```text
在 /Users/xiaogang/github/jacktea/DocFabric 仅执行 P2-T071「Core 读模型关联显示名补齐与引用/健康诊断可读化」。不要自动执行后续任务。

先读 AGENTS.md、README.md、STATUS.md、PLAN.md、docs/issues/README.md、registry.json、phase-2/README.md、phase-2/P2-T071.md、docs/issues/id-readability-plan.md、docs/design/id-readability-and-slug-spec.md、docs/adr/ADR-052-entity-id-readability-slugs.md，以及 P2-T068、P2-T070、P8-EXIT 的最终 Done 证据。

沿用当前活动分支（先核对 git status 与实际 HEAD，不 reset、覆盖或清理其他任务的工作）。复核 registry 中 P2-T068 与 P8-EXIT 的 Done 证据后，将 P2-T071 由 Planned→Ready→In Progress，登记 Owner 与精确基线。

本项为 Phase B-2（Additive OpenAPI 扩展 + Core 读模型关联显示名水合与严格权限掩码 + 前端全页面可读展示改造）：
1. 契约与生成物：
   - 更新 `api/openapi.yaml`、`api/PROTOCOL.md`，按 Additive 可选字段补齐 `Site.ownerDisplayName`（注意 `currentSnapshotNo` 已由 `P2-T070` 落地于 `Site`）、`SiteDeactivation.deactivatedByDisplayName`、`SiteAudienceRisk` 确认人/列表 `confirmedByDisplayName`、`PublicationBuild.createdByDisplayName`、`EditorialDecision.actorDisplayName`、`AdminSearchHit`（`spaceName`/`apiDefinitionName`/`faqCategoryNames`/`applicableProductVersionKeys`）、`DependencyHealthIssue` / `PublicationReferenceDiagnostic`（`targetTitle`/`sourceTitle`/`blockExcerpt`）与 `SnippetReference`（`documentTitle`/`blockExcerpt`）；执行 `pnpm codegen` 并通过 `pnpm codegen:check` 与 `pnpm validate-contracts`。
2. 后端水合与权限掩码红线：
   - 更新 `backend/internal/core/{sites,site_deactivation,site_audience_risk,publication_builds,revisions,faq_revisions,admin_search,document_governance,publication_health,snippets}.go`（及必要的 `backend/internal/search/`）；
   - 历史已注销/缺失成员显式回退 `"已移除成员"`（或保留 `<CopyableId />` 审计）；对调用方无权限读取的跨空间/隐藏文档目标，`targetTitle` 与 `blockExcerpt` 必须为 `null`/空（与缺失目标同态），严禁泄露未授权文档标题；新增/补充 Go 权限掩码与集成测试。
3. 前端接入：
   - 更新 `SiteManagementView.tsx`、`SiteAccessTab.tsx`、`PublicationHistoryPanel.tsx`、`RevisionReview.tsx`、`ProjectSearchView.tsx`、`DocumentEditor.tsx`、`GovernanceDashboardView.tsx`、`PublicationReferenceDiagnostics.tsx`、`SnippetManagementView.tsx`、`SiteSourcesTab.tsx`，优先显示可读名称与块上下文摘要，消除常规主体内容中的 `usr_...` / `s_...` / `fct_...` / `pv_...` / `targetId` / `b-<uuid>` 裸外键展示。

验证与交付：
- 执行 `pnpm toolchain:check`、`pnpm format`、`pnpm lint`、`pnpm test`、`pnpm build`、`pnpm validate-contracts`、`pnpm codegen:check`。
- 执行真实 Docker PostgreSQL / RustFS / Meilisearch / Core / Worker / Chromium 集成验证：`pnpm db:smoke`、`pnpm db:constraints`、`pnpm core:integration`（重点覆盖跨空间权限掩码、管理端搜索、治理看板坏链诊断与站点发布引用诊断）及受影响管理端页面浏览器回归。
- 记录工作目录、命令、退出码、候选 SHA、未验证项与证据到 `docs/issues/evidence/P2-T071.md` 和 `P2-T071-commands.json`。
- 完成后先标 Review，单独自审范围/差异/验证与依赖（注明自审，非独立审查），再标 Done；同步 Execution Record、`registry.json`、`STATUS.md` 与 `ADR-052`。只做本地提交，不 push/merge/deploy。结束时给出下一候选 P2-T072 的可复制提示词。
```

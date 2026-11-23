# P2-T084 下一会话交接与启动提示词

## 当前进度摘要

- **分支与基线**：`codex/retire-product-versions` @ `d447ce42`（本地提交，未 push）。
- **前置任务状态**（均已 `Done` 并自审通过 `self_review_passed`）：
  - `P2-T080`：退役契约收口（OpenAPI `0.80.0` / `@docfabric/core-client` 重生、`packages/publication-schema` V3 & FAQ V3、`packages/search-projection-schema` & `api/events/change.schema.json` 清理、`0060_retire_product_versions.sql`）。
  - `P2-T081`（`f36e8bb4`）：Core 项目与内容模块退役产品版本。
  - `P2-T082`（`d73c89e6`）：Core + Worker 发布构建升级 Publication V3 / FAQ V3，移除站点版本过滤层并保留 V1/V2/V3 回滚兼容。
  - `P2-T083`（`d447ce42`，[证据](../evidence/P2-T083.md)）：清理 `backend/internal/search/` 与 `backend/internal/core/search.go` 版本维度，清理 `search_query_metrics.product_version_filter`，Reader 搜索投影适配 Manifest V1/V2/V3（含 FAQ V1/V3 与 API V1），并跑通后端全套单元与 `pnpm core:integration`（51/51 集成套件全绿，含 `TestFaqPublicationIntegration` 与 `TestPublicationHistoryV3CompatIntegration`）。

## 下一任务（P2-T084）范围与已知落点提示

- **目标文档**：先按 `AGENTS.md` 分层阅读协议加载 `docs/issues/registry.json`（`P2-T084`）→ `docs/issues/phase-2/P2-T084.md` → `docs/adr/ADR-057-retire-product-versions-and-publication-v3.md` → `docs/design/retire-product-versions-spec.md` → `docs/plans/retire-product-versions-plan.md`，并按需阅读 `docs/design/REVIEW-INDEX.md`、`docs/design/STATE-ACCEPTANCE-MATRIX.md` 与 `docs/design/decisions.md`。
- **代码检索落点（以 `P2-T084.md` 为准并结合现场验证）**：
  - `apps/admin-web/src/`：已知包含版本字段/组件/服务引用的文件有 `types.ts`、`fixtures/{mockData,editorFixture}.ts`、`editor/{draftRecovery,editorSession}.ts`、`services/{projectAdminService,spaceService,searchService,onboardingService,siteService,overviewService,apiDefinitionService,projectService,faqService,documentService}.ts`、`components/versions/VersionManagementView.tsx`、`components/settings/ProjectSettingsView.tsx`、`components/sites/{siteActivation.ts,SitePreviewTab.tsx,sitePreview.ts,siteSources.ts,PublicationReferenceDiagnostics.tsx,SiteManagementView.tsx,SiteSourcesTab.tsx,sitePublications.ts}`、`components/editor/{RevisionReview,DocumentEditor}.tsx`、`components/api/{ApiDefinitionManagementView,ApiDefinitionDetailView,apiDefinitionList}.{ts,tsx}`、`components/faqs/{FaqEditorView,faqList}.{ts,tsx}`、`components/dev/ShowcasePatternsSection.tsx`、`components/shell/WorkspaceSlot.tsx`、`components/search/ProjectSearchView.tsx` 等（同时检查 `P2-T084.md` 列出的 `ProjectSidebar.tsx`、`ProjectAppShell.tsx`、`DocumentToolbar.tsx` 与 `src/tests/` 下受影响测试及 `scripts/version-management-browser.mjs`）。
  - `apps/site-renderer/src/`：已知包含版本或 Manifest 版本逻辑的文件有 `types.ts`、`lib/loader.ts`、`components/Header.astro`、`pages/{index,[...slug],search}.astro` 与 `tests/{site,manifest-loader,reader-loader,faq,multi-site,p3-t022-gateway,p3-t035-reader-v2}.test.ts`。
- **非目标（留待 `P2-T085`）**：
  - 不在本项执行全链路 Docker Compose 真栈与 `0059→0060` 跨版本升级演练（归 `P2-T085`）。
  - 后端 Core / Worker / Search 已在 `P2-T081`–`P2-T083` 闭环，除非发现契约阻塞且有充分证据，否则不越界修改后端逻辑。

---

## 下一会话启动提示词（可直接复制使用）

```markdown
执行 **P2-T084**（Admin-Web 清理版本界面并适配 OpenAPI 0.80.0 与 Site-Renderer 适配 Publication V3，`P2-E19` / 依赖 `P2-T080`、`P2-T081`、`P2-T082`、`P2-T083` 均已 Done）。继续在当前分支 `codex/retire-product-versions`（基线 `d447ce42`）推进，**本地提交，不 push**。

按 `AGENTS.md` 分层阅读协议加载：`docs/issues/registry.json` 的 `P2-T084` 条目 → `docs/issues/phase-2/P2-T084.md` → `docs/adr/ADR-057-retire-product-versions-and-publication-v3.md` → `docs/design/retire-product-versions-spec.md` → `docs/plans/retire-product-versions-plan.md`（涉及 UI/行为改动时同步核对 `docs/design/decisions.md`、`docs/design/REVIEW-INDEX.md`、`docs/design/STATE-ACCEPTANCE-MATRIX.md`）。先在 `registry.json` 与 `P2-T084.md` Execution Record 登记认领（Owner、开始状态 `In Progress`、基线 `codex/retire-product-versions@d447ce42`）。

## 上游基线提醒

1. `P2-T080` 已更新 OpenAPI 至 `0.80.0` 并重新生成 `packages/core-client`（`186` ops，移除 `/versions` 端点与项目/文档/FAQ/API/站点/搜索版本字段）；`packages/publication-schema` 已定义 Publication V3 与 FAQ Payload V3（不再包含 `productVersions`、`productVersionId`、`excludedVersionMismatch`、`version_excluded`）。
2. `P2-T081`（`f36e8bb4`）、`P2-T082`（`d73c89e6`）与 `P2-T083`（`d447ce42`）已完成后端 Core、Worker、Search 与 `pnpm core:integration` 全套集成闭环，Reader 与 Publication 已兼容 V1/V2/V3。
3. 本项聚焦前端双端适配：`apps/admin-web` 与 `apps/site-renderer`（以及 `P2-T084.md` 明确范围），不要越界执行 `P2-T085` 的 Compose 全链路与 `0059→0060` 升级演练。

## 推进要求

1. 清理 `apps/admin-web` 中已退役的产品版本管理界面（菜单/路由/组件/状态/测试）、项目默认版本设置、文档/FAQ/API 编辑器与列表适用版本选择器/列、站点来源与诊断（如 `excludedVersionMismatch` / `version_excluded`）及搜索命中/筛选中的版本字段，并基于 `@docfabric/core-client`（`0.80.0`）跑通类型检查、构建、单元测试与适用状态覆盖（加载/空/错/鉴权、冲突、焦点、响应式）。
2. 适配 `apps/site-renderer` 支持 Publication V3 与 FAQ Payload V3（同时保留对历史 V1/V2 Publication 的兼容），移除 Reader 侧产品版本切换器与版本过滤遗留，跑通构建与测试；若涉及浏览器/视觉 UI 改动，按 `P2-T084.md` 与项目规范做实际渲染验证。
3. 验证完成后记录实测目录、命令、退出码与结果到 `docs/issues/evidence/P2-T084.md`，更新 `P2-T084.md` Execution Record、`registry.json`（先 `Review`，自审后 `Done`）与 `docs/issues/phase-2/README.md`，本地提交不 push，并在交付末尾生成 `docs/issues/handoffs/P2-T085-next-session.md` 与 `P2-T085` 启动提示词。
```

# 下一会话提示词：P2-T069

```text
在 /Users/xiaogang/github/jacktea/DocFabric 仅执行 P2-T069「站点发布/快照前端视觉反转与导航中文 Slug 兜底修复」。不要自动执行后续任务。

先读 AGENTS.md、README.md、STATUS.md、PLAN.md、docs/issues/README.md、registry.json、phase-2/README.md、phase-2/P2-T069.md、docs/issues/id-readability-plan.md、docs/design/id-readability-and-slug-spec.md、docs/adr/ADR-052-entity-id-readability-slugs.md，以及 P2-T068 的最终 Done 证据。

沿用当前活动分支（先核对 git status、实际 HEAD 与 P2-T068 提交，不 reset、覆盖或清理其他任务的工作）。复核 registry 中 P2-T068 的 Done 证据后，将 P2-T069 由 Planned→Ready→In Progress，登记 Owner 与精确基线。

本项为 Phase A-2（零 OpenAPI、零 Go 后端与零数据库变更）：
1. 发布与站点视觉反转：
   - `SitePublicationTab.tsx`：快照列表按时间序列赋予前端过渡序号 `快照 #N` + 创建时间作为主视觉，`pub_...` 改用 `<CopyableId />` 置底或放摘要右上角；
   - `PublicationBuildPanel.tsx`：构建列表主标题改为 `构建 #M` + 状态 + 时间，`bld_...` 与制品 SHA-256 改用 `<CopyableId />`；
   - `PublicationHistoryPanel.tsx`：当前激活栏与历史卡片主标题改为快照/构建时间与状态，ID 改为 `<CopyableId />`；
   - `SitePreviewTab.tsx`、`SiteManagementView.tsx`、`SiteThemeTab.tsx`、`SiteSourcesTab.tsx`、`overview/ProjectOverviewView.tsx`：移除长 `pub_...` / `pv_...` 直接拼接，能从已加载版本/站点上下文解析出可读名称的优先展示名称，其余使用 `<CopyableId />`。
2. 站点导航中文 Slug 兜底修复：
   - `siteNavigation.ts` & `SiteNavigationTab.tsx`：升级 `slugify` 支持中文拼音/音译或可读短占位 `/page-{n}`，不再把 `doc.documentId` 当作默认回退路由；移除或折叠属性面板中的 `nodeId`（`gen_...`）与 `s_... / c_...` 裸 ID，集合范围优先显示集合/空间可读名称。
3. 不修改 `backend/internal/core/site_navigation.go` / `publications.go` 动态集合子路由与服务端 `snapshotNo`/`buildNo`（分别归 P2-T073 与 P2-T070），不改动已激活 Publication 快照、Manifest V1 Schema 或 Astro Renderer。

验证与交付：
- 执行 `pnpm format`、`pnpm lint`、`pnpm test`、`pnpm build`（含 `site-navigation.test.ts`、相关发布单测与 UI 边界检查）及真实 Core / PostgreSQL / Worker / Chromium 站点全链路回归（覆盖导航中文标题添加保存、快照生成、构建、激活、回滚历史与 `@axe-core/playwright` 0 违规）。
- 记录工作目录、命令、退出码、候选 SHA、未验证项与证据到 `docs/issues/evidence/P2-T069.md` 和 `P2-T069-commands.json`。
- 完成后先标 Review，单独自审范围/差异/验证与依赖（注明自审，非独立审查），再标 Done；同步 Execution Record、`registry.json` 与 `STATUS.md`。只做本地提交，不 push/merge/deploy。结束时给出下一候选 P2-T070 的可复制提示词。
```

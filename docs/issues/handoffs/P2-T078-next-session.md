# P2-T078 下一会话交接提示词

> 用法：在新会话中整段粘贴分隔线以下的提示词即可开启任务。前序 `P2-T074`、`P2-T075`、`P2-T076`、`P2-T077` 已在本地分支 `codex/space-unified-tree` 提交（未 push）；执行前请先核对 `git status` 与当前提交基线。

---

执行 **P2-T078（Admin-Web 侧栏重构、空间“左树右编”工作台、复制/多语言与站点子树 UI，批次 P2-E18 / Phase 2 退出后增补）**。

按 `AGENTS.md` 与 `docs/README.md` 分层阅读协议加载：
1. `docs/issues/registry.json` 中的 `P2-T078` 条目；
2. `docs/issues/phase-2/P2-T078.md`、`docs/issues/phase-2/README.md#p2-e18` 与前序证据 `docs/issues/evidence/{P2-T075.md,P2-T076.md,P2-T077.md}`；
3. `docs/adr/ADR-056-space-unified-tree-and-authoring.md`、`docs/design/space-unified-tree-spec.md`、`docs/plans/space-unified-tree-plan.md`、`docs/design/admin-ui-system-spec.md`、`docs/design/decisions.md`、`docs/design/REVIEW-INDEX.md`、`docs/design/STATE-ACCEPTANCE-MATRIX.md`；
4. 契约与生成类型上下文：`api/openapi.yaml`、`packages/contracts/src/`（TS 生成物）、`apps/admin-web/src/services/{coreApiTypes.ts,spaceService.ts,documentService.ts,siteService.ts,editorService.ts}`。

先在 `docs/issues/registry.json` 与 `docs/issues/phase-2/P2-T078.md` 的 Execution Record 登记认领（Owner、状态 `In Progress`、基线取当前 `codex/space-unified-tree` HEAD）。继续在当前分支 `codex/space-unified-tree` 本地提交，**不要 push，不要自动开启 P2-T079**。

## 前序（P2-T074～P2-T077）已落地前提与边界

- **后端全量 API 与生成物已就绪**：
  - OpenAPI `0.79.0`（190 个操作）、迁移 `0059_space_unified_tree.sql` 及 TS 生成类型均已落地，全部 190 个 Core 操作与全量 `pnpm core:integration`（3654 HTTP 响应 / 108 V1-V2 Manifest / 1620 `core.change.v1` 事件）均已全绿通过；
  - 空间树服务：`GET /spaces/{spaceId}/tree?locale=...`（返回受限权限掩码与上浮后树及 `etag`）、`POST /spaces/{spaceId}/folders`（24h `Idempotency-Key`）、`PATCH /spaces/{spaceId}/nodes/{nodeId}`（强 `If-Match` 重命名/改 Slug/重排/移动）、`DELETE /spaces/{spaceId}/nodes/{folderId}`（强 `If-Match`，非空 `409 FOLDER_NOT_EMPTY`、站点引用 `409 NODE_IN_USE`）、`POST /spaces/{spaceId}/documents`（可选 `parentNodeId`、`position`）；
  - 复制与多语言：`POST /documents/{documentId}/duplicate`（含块 ID + `#blockId` 锚点重映射、同/跨空间、单/全语言、干净 `draft` 重置）、`POST /documents/{documentId}/variants`（支持从草稿/已批准修订复制底稿或空白创建，`409 VARIANT_ALREADY_EXISTS`）；
  - 站点来源与导航：`SiteSource` 与 `SiteNavigationNode` 已切换为 `kind: "subtree"`（`spaceId` + `rootNodeId`）。
- **本项专注范围（`apps/admin-web`）**：
  - 本项仅修改 `apps/admin-web`（及必要的测试/fixture），**不要回改 `backend/`、`api/` 或 `apps/site-renderer`**。

## 核心设计与交互约束（Spec / ADR-056 / P2-T078）

1. **侧栏重构与路由兼容（`ProjectSidebar.tsx`、`ProjectAppShell.tsx`、`WorkspaceSlot.tsx`、`App.tsx`）**：
   - 侧栏新增一级「知识空间」核心入口：直达当前项目可见活跃空间（超过 6 个时展示前 6 个 +「查看全部 N 个空间」入口）及「全部空间 / 新建空间」；
   - 原「文档」菜单改名为「全部文档」并降级至内容资产区次级聚合位置（不再作为主写作入口）；
   - 规范路由：`#/projects/{projectId}/spaces/{spaceId}`、`.../docs/{documentId}?locale=...`、`/review`、`/folders/{folderId}`、`/{overview|permissions|settings}`；
   - 完整兼容深链 `#/projects/{projectId}/documents/{documentId}`（保留 `locale`/`blockId`/`referenceType`/`targetId` 等查询参数，确保全站搜索命中、内容治理 `P8-T008` 行内定位与站内跳转无缝落入所属空间左树右编工作台）。
2. **知识空间“左树右编”一体化工作台（`SpaceWorkspaceView` 及子组件）**：
   - 顶部空间条提供「文档工作区（默认）/ 概览 / 权限 / 设置」切换与左树收起按钮；响应式遵循 ≥1024px 常驻可折叠、<1024px 降级为顶栏「文档目录」抽屉。
   - **左侧统一树（`folder` + `document`）**：实时关键字过滤（命中子节点自动展开祖先）、`+ 新建文档`、`+ 新建文件夹`、单节点强高亮、按树内当前语言展示标题与轻量「未译」标记及编校态圆点、节点菜单（Folder：新建子文档/子文件夹/重命名/编辑 Slug/移动排序/删除空目录；Document：新建子文档/复制文档/移动排序/审校视图/复制链接）。
   - **指针拖拽 + 键盘无障碍排序/移动**：严格阻止将 `Folder` 拖入或移入 `Document` 之下；携带强 `If-Match` 写入，遇 `412 RESOURCE_CONFLICT` 保留用户意图并提示一键刷新；切换节点或语言前若编辑器有未保存变更，弹出 Dirty Guard（「保存并切换」/「放弃未保存修改并切换」/「取消」），严禁静默丢草稿。
   - **右侧主区**：选中 `Folder` 展示文件夹内容清单与快捷新建/删除空目录；选中 `Document` 直接呈现 Block-first 编辑器或审校视图。
3. **多语言、复制文档与 Properties 抽屉（`DocumentEditor.tsx`、`EditorProperties.tsx`、`CreateDocumentModal.tsx`）**：
   - 文档顶部集成语言切换器与「+ 添加语言」弹窗（从已有语言草稿/已批准修订复制底稿，或空白草稿，已存在语言置灰）；切到未译语言显示一键创建译文占位卡；
   - Action Bar「更多」与左树节点菜单接入「复制文档」弹窗（标题、目标空间/父节点、全部语言或仅当前语言、明确提示零继承审批历史与文档级权限）；
   - Properties 抽屉移除全部 Collection/Primary/次级归属区块，改为只读空间 + 路径面包屑 +「移动位置」。
4. **「全部文档」与站点子树配置 & Collection 死代码彻底清退**：
   - `DocumentManagementView.tsx` / `DocumentToolbar.tsx` / `DocumentTable.tsx` 移除 Collection 列与筛选，改为展示「空间 / 位置路径」，点击文档跳入对应空间工作台；
   - `SiteSourcesTab.tsx` 与 `SiteNavigationTab.tsx`（及 `siteSources.ts` / `siteNavigation.ts`）替换 `collection` 为 `subtree` 树选择器；
   - 删除 `AddDocumentMembershipModal.tsx`、改造或替换 `SpaceContentStructureTab.tsx`、清理 `mockData.ts` / `editorFixture.ts` 及所有服务层与测试中的多对多 Collection 死代码，并补齐覆盖左树右编、Dirty Guard、412 冲突、拖拽/键盘禁把 Folder 放 Document 下、复制与多语言、站点 `subtree` 的单测/组件测试。

## 收尾要求

- 执行 `pnpm --filter @docfabric/admin-web lint && pnpm --filter @docfabric/admin-web test && pnpm --filter @docfabric/admin-web build` 与根级 `pnpm lint && pnpm test && pnpm build && pnpm validate-contracts && pnpm codegen:check`（涉及 Go 工具链命令前置 `PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH"`）；
- 写入 `docs/issues/evidence/P2-T078.md`，按 `Review → 自审 → Done / self_review_passed` 更新 `P2-T078.md`、`registry.json`（`P2-T078` 完成后可推进 `P2-T079` 为 `Ready`）、`phase-2/README.md` 与 `docs/issues/handoffs/P2-T079-next-session.md`，本地提交，不 push。

# P2-T079 下一会话交接提示词

> 用法：在新会话中整段粘贴分隔线以下的提示词即可开启任务。前序 `P2-T074`～`P2-T078` 均已在本地分支 `codex/space-unified-tree` 完成并提交（未 push）；执行前请先核对 `git status` 与当前提交基线。

---

执行 **P2-T079（空间统一树、复制与多语言全链路真实栈联合验收，批次 P2-E18 末项 / Phase 2 退出后增补）**。

按 `AGENTS.md` 与 `docs/README.md` 分层阅读协议加载：
1. `docs/issues/registry.json` 中的 `P2-T079` 条目；
2. `docs/issues/phase-2/P2-T079.md`、`docs/issues/phase-2/README.md#p2-e18` 与前序证据 `docs/issues/evidence/{P2-T074.md,P2-T075.md,P2-T076.md,P2-T077.md,P2-T078.md}`；
3. `docs/adr/ADR-056-space-unified-tree-and-authoring.md`、`docs/design/space-unified-tree-spec.md`、`docs/plans/space-unified-tree-plan.md`；
4. 现有真实栈联合验收脚本参考（如 `docs/issues/evidence/P3-T025.md`、`docs/issues/evidence/P3-T036.md`、`docs/issues/evidence/P3-T037.md` 及对应 E2E 验证脚本）。

先在 `docs/issues/registry.json` 与 `docs/issues/phase-2/P2-T079.md` 的 Execution Record 登记认领（Owner、状态 `In Progress`、基线取当前 `codex/space-unified-tree` HEAD）。继续在当前分支 `codex/space-unified-tree` 本地提交，**不要 push**。

## 前序（P2-T074～P2-T078）已落地前提

- **契约与数据库（P2-T074）**：OpenAPI `0.79.0`（190 操作）、Core Events V1（41 kinds / 71 ops）、迁移 `0059_space_unified_tree.sql`（单父级 `space_nodes` + 触发器 `core_space_node_hierarchy()` + 24h 幂等表，四张旧 Collection 表已删除）及 Go/TS codegen 全部就绪。
- **后端全链路（P2-T075～P2-T077）**：Core 空间树 CRUD / 权限掩码与上浮、兄弟 ETag 轮换与 412 冲突、`duplicateDocument`（块 ID + `#blockId` 锚点重映射 / 零历史修订与权限例外继承）、`createDocumentVariant`（复制底稿 / 空白 / 409）以及 `site_sources`/`site_navigation` 的 `subtree` 解析、空目录剪枝、4 层拍平与 `NODE_IN_USE` 保护已全部通过 `pnpm core:integration`（3654 HTTP 响应 / 108 V1-V2 Manifest / 1620 事件）。
- **管理端 UI（P2-T078）**：
  - 侧栏一级「知识空间」直达与「全部文档」降级；
  - 空间「左树右编」工作台（`SpaceWorkspaceView.tsx`、`SpaceTreePanel.tsx`、`SpaceFolderView.tsx`、`SpaceNodeModals.tsx`、`spaceTreeModel.ts`），支持 Pointer 拖拽与键盘重排/移动、禁止将 Folder 拖入 Document 下、412 并发冲突保留意图与刷新、3 选项 Dirty Guard、`>=1024px` 折叠与 `<1024px` 抽屉；
  - 规范路由 `#/projects/{projectId}/spaces/{spaceId}/docs/{documentId}` 与 `/folders/{folderId}`，同时保留旧深链 `#/projects/{projectId}/documents/{documentId}`（及 `locale`/`blockId`/`referenceType`/`targetId`/`anchor` 等参数）兼容解析（`DocumentDeepLinkResolver.tsx`）；
  - 文档顶部语言切换 + `AddLocaleVariantModal.tsx`（`+ 添加语言` / 未译占位卡）、`DuplicateDocumentModal.tsx`、Properties 移除 Collection 改为空间 + 路径面包屑 +「移动位置」、站点 `SiteSourcesTab.tsx`/`SiteNavigationTab.tsx` 全量 `subtree` 选择器；
  - `apps/admin-web` 588 tests 全 PASS、`162` 份 TSX UI 边界清单 PASS、`vite build` PASS，零残留 Collection UI 死代码。

## 本项（P2-T079）核心验收清单

1. **空库与 `0058 → 0059` 存量升级双路径演练**：
   - 隔离 PostgreSQL 空库执行 `0001..0059` 并跑通 `pnpm db:smoke`、`pnpm db:constraints`；
   - 隔离构造含旧 `collections`、`collection_documents`（含主/次多挂载）、`site_sources(kind='collection')` 与 `site_navigation(kind='collection')` 的 `0058` 存量库，升级执行 `0059`，核对文档零丢失且唯一归位、站点配置无损转换为 `subtree`、旧四表彻底不存在。
2. **真实隔离栈 + Chromium 端到端全链路 E2E（覆盖 `space-unified-tree-spec.md` §6 T01～T08）**：
   - 使用隔离 PostgreSQL + RustFS + Meilisearch + 真实 Go Core/Worker + 单一多站点 Site Renderer + 生产构建 `apps/admin-web`（Vite build）+ Chromium：
   - **T01～T04**：侧栏进入空间工作台 → 新建 Folder / 根/Folder/Document 下新建 Document → Pointer 拖拽与键盘重排/移动 → 验证 UI 与接口均严禁 Folder 置于 Document 下（422）→ 同父兄弟并发修改 412 保留意图与一键刷新 → 空目录删除（204）与非空 `409 FOLDER_NOT_EMPTY` / 站点引用 `409 NODE_IN_USE` → 归档冻结（409）→ 受限父文档隐藏且可读子文档上浮掩码不泄密 → 未保存编辑切换树节点/语言弹出 Dirty Guard；
   - **T05～T06**：同空间与跨空间、全语言与单语言复制文档，核对 KDoc 块 ID 与文内 `#blockId` 跳转有效且无历史修订/文档例外权限继承；为已有文档新增第二语言（复制底稿 + 空白创建 + 重复 409）→ 编辑提审批准 → 发布后在 Reader 验证语言切换/缺失告警/显式回退；
   - **T07～T08**：站点配置 `subtree` 来源与动态导航 → 构建激活 → Reader 验证多层嵌套侧栏、空目录自动剪枝、未批准父文档跳过不阻断子文档、历史 V1/V2 Publication 回滚零回归；验证「全部文档」跨空间筛选跳转、全站搜索命中跳转、内容治理 `P8-T008` 行内定位深链落位；1440px 与 390px 响应式及 `@axe-core/playwright` 0 违规。
3. **根级全门禁与 `P2-E18` 批次收口**：
   - 工具链提示：系统默认 Go 版本如非 `1.25.5`，执行所有 Go/契约命令时务必前置 `PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH"`；
   - 运行根六项（`toolchain:check`、`lint`、`test`、`build`、`validate-contracts`、`codegen:check`）、`pnpm db:smoke`、`pnpm db:constraints`、`pnpm core:integration`；
   - 写入 `docs/issues/evidence/P2-T079.md` 与 `docs/issues/evidence/P2-T079-commands.json`（目标 `100% PASS / 0 unverified`），按 `Review → 自审 → Done / self_review_passed` 更新 `P2-T079.md`、`registry.json`、`docs/issues/phase-2/README.md`、`docs/plans/space-unified-tree-plan.md` 与 `STATUS.md`（收口 `P2-E18`），本地提交，不 push。

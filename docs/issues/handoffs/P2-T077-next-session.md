# P2-T077 下一会话交接提示词

> 用法：在新会话中整段粘贴分隔线以下的提示词即可开启任务。前序 `P2-T074`、`P2-T075`、`P2-T076` 已在本地分支 `codex/space-unified-tree` 提交（未 push）；执行前请先核对 `git status` 与当前提交基线。

---

执行 **P2-T077（Site Sources 与 Site Navigation 子树化解析及快照构建，批次 P2-E18 / Phase 2 退出后增补）**。

按 `AGENTS.md` 与 `docs/README.md` 分层阅读协议加载：
1. `docs/issues/registry.json` 中的 `P2-T077` 条目；
2. `docs/issues/phase-2/P2-T077.md`、`docs/issues/phase-2/README.md#p2-e18` 与前序证据 `docs/issues/evidence/P2-T075.md`、`docs/issues/evidence/P2-T076.md`；
3. `docs/adr/ADR-056-space-unified-tree-and-authoring.md`、`docs/design/space-unified-tree-spec.md`、`docs/plans/space-unified-tree-plan.md`；
4. 代码与契约上下文：`api/openapi.yaml`、`backend/migrations/0059_space_unified_tree.sql`、`backend/internal/core/{site_sources.go,site_navigation.go,publications.go,space_tree.go,documents.go}`、`scripts/core-integration.mjs`。

先在 `docs/issues/registry.json` 与 `docs/issues/phase-2/P2-T077.md` 的 Execution Record 登记认领（Owner、状态 `In Progress`、基线取当前 `codex/space-unified-tree` HEAD）。继续在当前分支 `codex/space-unified-tree` 本地提交，**不要 push，不要自动开启 P2-T078**。

## 前序（P2-T074 / P2-T075 / P2-T076）已落地前提与边界

- **契约、迁移与 Core 空间树/创作能力已就绪**：
  - OpenAPI `0.79.0` 与 `0059_space_unified_tree.sql` 已将 `SiteSource` / `SiteNavigation` 切换为 `kind: "subtree"`（`spaceId` + `rootNodeId`）并删除全部四张旧 Collection 表；
  - `P2-T075` 已在 `space_tree.go` 落地统一单父级树与 `deleteSpaceFolder` 引用保护（扫描同项目 `site_sources` 与嵌套 `site_navigation` 的 `subtree.rootNodeId` 返回 `409 NODE_IN_USE`）；
  - `P2-T076` 已落地 `duplicateDocument` 与 `createDocumentVariant`，且全量 Core 190 个 OpenAPI 操作已无 `P2-E18` 相关 501 边界。
- **当前发布与测试边界（待 P2-T077 替换与收口）**：
  - `backend/internal/core/site_sources.go`、`site_navigation.go`、`publications.go` 在 `P2-T074` 仅完成了编译与 SQL 最小适配（例如 `navigationSubtreeMembers` 仍为扁平查询，尚未按 `space_nodes` 真实树层级与 `position` 展开 `folder → group` 与 `document → page(children[])`、剪枝空目录、跳过未批准父文档上浮及拍平超过 4 层的深层子树）；
  - `backend/internal/server/` 中尚余依赖旧 `membership`/`collection`/`collectionId` 的历史集成测试文件（如 `site_sources_integration_test.go`、`site_navigation_integration_test.go`、`site_publications_integration_test.go`、`working_copies_integration_test.go`、`revisions_integration_test.go`、`snippets_integration_test.go`、`knowledge_core_integration_test.go` 等），请在 `P2-T077` 一并升级为 `space_nodes` / `subtree` 语义，并最终跑通全量 `pnpm core:integration`（含 RustFS、Meilisearch 与全部 OpenAPI / Publication / Core Events 校验）。
  - `apps/admin-web`（归 `P2-T078`）与 `apps/site-renderer` 均不在本项改动范围。

## 核心业务约束（ADR-056 / P2-T077，勿违背）

1. **Site Sources 子树化解析（`backend/internal/core/site_sources.go`）**：
   - `kind = "subtree"` 必须指向同项目指定 `spaceId` 下真实存在的 `space_nodes`（`folder` 或 `document`），否则返回 422 `/sources`。
   - 使用 `WITH RECURSIVE` 从 `rootNodeId` 向下收集子树内全部 `kind = 'document'` 节点（若 `rootNodeId` 自身为 `document`，必须包含其自身）；与 `space` 或其他 `subtree` 来源重叠时按 `documentId` 去重，保持 `rawReferences` / `dedupedCandidates`、六桶分类、归档 Space 排除与权限掩码语义不变。
2. **Site Navigation 子树化与动态展开（`backend/internal/core/site_navigation.go`、`publications.go`）**：
   - 解析预览与 Publication 快照构建展开 `subtree` 节点时，严格按 `space_nodes` 真实父子层级和 `position ASC, id COLLATE "C" ASC` 顺序展开：
     - `folder` 展开为 `group` 节点；若其下不存在任何本次 Publication 可见文档，自动剪枝（不生成空分组）；
     - `document` 展开为 `page` 节点，优先使用可读 `slug`，并沿用 `P3-T037` 的嵌套 `children[]` 承载其下可见子文档；
     - 未进入本次可见集合的父文档（草稿、归档、版本不符或无批准译文）自动跳过，其下可见子文档自动上浮挂接到最近可见父级，不阻塞构建；
     - 超过站点导航 4 层深度上限的子节点按先序安全拍平至第 4 层；路由冲突按既有短摘要消歧；保证单树内 200 节点上限与 `nodeId`/`route` 唯一性约束。
3. **Folder 删除联动与历史不可变回归**：
   - 确认被 `site_sources` 或嵌套 `site_navigation` 的 `subtree.rootNodeId` 引用的空 Folder 删除返回 `409 NODE_IN_USE`，移除引用后返回 `204`；
   - 历史 V1/V2 Publication Manifest 保持逐字节不变，回滚与公开 Reader 读取零回归。

## 工具链提醒与收尾要求

- 系统默认 Go 为 `1.26.10`，`.go-version` 要求 `1.25.5`；执行所有 `go` / `core:integration` / `validate-contracts` / `codegen` 命令时前置 `PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH"`。
- 执行全量 `pnpm core:integration`（确认全部 Go 集成套件、`LIVE_CONTRACT` 190 操作与 `core.change.v1` 事件、V1/V2 Manifest 校验均全绿）与 `pnpm validate-contracts && pnpm codegen:check`、写入 `docs/issues/evidence/P2-T077.md`、按 `Review → 自审 → Done / self_review_passed` 更新 `P2-T077.md`/`registry.json`（`P2-T077` 完成后其依赖 `P2-T075`、`P2-T076`、`P2-T077` 均已完成，可将 `P2-T078` 推进为 `Ready`）/`phase-2/README.md`/`docs/issues/handoffs/P2-T078-next-session.md`，本地提交，不 push。

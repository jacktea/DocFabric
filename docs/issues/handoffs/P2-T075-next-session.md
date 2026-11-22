# P2-T075 下一会话交接提示词

> 用法：在新会话中整段粘贴分隔线以下的提示词即可开启任务。前序 `P2-T074` 已在本地分支 `codex/space-unified-tree` 提交（未 push）；执行前请先核对 `git status` 与当前提交基线。

---

执行 **P2-T075（Core 空间统一树服务与权限掩码，批次 P2-E18 / Phase 2 退出后增补）**。

按 `AGENTS.md` 与 `docs/README.md` 分层阅读协议加载：
1. `docs/issues/registry.json` 中的 `P2-T075` 条目；
2. `docs/issues/phase-2/P2-T075.md`、`docs/issues/phase-2/README.md#p2-e18` 与前序证据 `docs/issues/evidence/P2-T074.md`；
3. `docs/adr/ADR-056-space-unified-tree-and-authoring.md`、`docs/design/space-unified-tree-spec.md`、`docs/plans/space-unified-tree-plan.md`；
4. 代码与契约上下文：`api/openapi.yaml`、`backend/migrations/0059_space_unified_tree.sql`、`backend/internal/core/{core.go,projects.go,projects_http.go,collections.go,documents.go}`、`backend/internal/coreapi/api.gen.go`。

先在 `docs/issues/registry.json` 与 `docs/issues/phase-2/P2-T075.md` 的 Execution Record 登记认领（Owner、状态 `In Progress`、基线取当前 `codex/space-unified-tree` HEAD）。继续在当前分支 `codex/space-unified-tree` 本地提交，**不要 push，不要自动开启 P2-T076**。

## 前序（P2-T074）已落地前提与边界

- **契约与数据库已就绪**：OpenAPI `0.79.0`（190 操作）、`0059_space_unified_tree.sql`（`space_nodes`、`core_space_node_hierarchy()`、`space_folder_create_requests`、`document_duplicate_requests`、`document_variant_create_requests`，且四张旧 Collection 表已删除）及 `coreapi`/`core-client` 生成物均已通过验证。
- **当前 Go 编译边界（待 P2-T075 替换）**：
  - `backend/internal/core/core.go` 中的 `GetSpaceTree`、`CreateSpaceFolder`、`UpdateSpaceNode`、`DeleteSpaceFolder` 当前返回 `nil, ErrNotImplemented`（501）；请在 P2-T075 接入 `projectOperation` 与真实 PostgreSQL 事务实现（`DuplicateDocument`/`CreateDocumentVariant` 归 `P2-T076`，暂维持 501）。
  - `backend/internal/core/projects_http.go` 中尚未登记 `/spaces/{spaceId}/tree`、`/spaces/{spaceId}/folders`、`/spaces/{spaceId}/nodes/{nodeId}` 的 `ProjectHandler` 路由（目前回落 `fallback` 转交 `coreapi` 触发 501）；P2-T075 需将其纳入 `ProjectHandler` 与 `project.go` 分发，`problem()` 已预置 `FOLDER_NOT_EMPTY`、`NODE_IN_USE`、`VARIANT_ALREADY_EXISTS`。
  - `backend/internal/core/collections.go` 精简为 Document 读模型装配（当前无权限过滤，P2-T075 需落实权限掩码与上浮语义）；`documents.go` 的 `createDocument` 与 `listDocuments` 已做最小 `parentNodeId`/`subtreeRootNodeId` SQL 适配，P2-T075 需补齐 `position` 事务内密集插入重排、目录禁止挂文档下 422 校验、权限感知 `subtreeRootNodeId` 过滤及完整事件字段/审计动作。
  - `backend/internal/server/*_test.go` 在 P2-T074 未运行/未改写（仍可能包含旧 Collection 集成用例或引用），P2-T075 需清理/改写空间树与权限集成测试并通过 Go 集成验证；`apps/admin-web` 仍待 `P2-T078`，本项不改写 `admin-web` 或 `site-renderer`。

## 核心业务约束（ADR-056 / P2-T075，勿违背）

1. **严格权限掩码与可见树重整（`GET /spaces/{spaceId}/tree`）**：
   - Space 不可见返回统一 **masked 404**；
   - 文档无权限则彻底不返回其 `nodeId`、标题、`slug` 或摘要计数；
   - 受限父文档下的可读后代文档**向最近可见祖先上浮**（`floating=true` 或规范约定的可见 `parentNodeId` / `ancestorPath`；不得在返回树与 `Document.ancestorPath` 中泄露不可见父文档节点）；
   - Folder 本身不持有 ACL，在 Space 可见时遵循统一读权限；支持可选 `locale` 参数按请求语言输出 `displayTitle`（缺失时 `missingRequestedLocale=true` 与受控回退标签），节点严格按同父 `position ASC, id ASC` 排序，输出摘要仅统计当前主体可见节点数。
2. **结构写接口与密集位序维护**：
   - `POST /spaces/{spaceId}/folders`：写 `edit` 权限（注意按 ADR-056 确认空间结构治理角色是管理员还是 Space edit，严格核对 `P2-T075.md` 与 `space-unified-tree-spec.md`），新发 `f_` 短 ID（`newEntityID("f")`），强制 `parentNodeId` 不可指向 `document` 节点（422），支持 24h `space_folder_create_requests` 幂等重放与归档 409。
   - `PATCH /spaces/{spaceId}/nodes/{nodeId}`：强 `If-Match`（428/412）、`folder` 改名/改 slug/移动/重排与 `document` 移动/重排同父混合密集 1 基 `position` 重编号，同 Space 约束、`folder` 禁止置于 `document` 下（422）、禁环路（422）、原子轮换被变更节点 `metadata_version`。
   - `DELETE /spaces/{spaceId}/nodes/{nodeId}`：仅限 `kind='folder'`（422 拒绝文档节点）；非空返回 409 `FOLDER_NOT_EMPTY`；被任一 `site_sources` / `site_navigation` 引用返回 409 `NODE_IN_USE`（需扫描现行结构中的 `rootNodeId`）；强 `If-Match`（428/412）；重排剩余兄弟位序。
   - `POST /spaces/{spaceId}/documents` & `GET /documents/{documentId}` & `GET /{projects,spaces}/.../documents`：补齐可选 `position`（校验 `1..siblingCount+1` 并重排）、禁止 `folder` 等非法 `parentNodeId` 规则之外的所有边界、权限过滤的 `ancestorPath` 与 `subtreeRootNodeId`（对不可见文档 root 返回空/404 或按 spec 处理，禁止泄露存在性）。

## 工具链提醒与收尾要求

- 系统默认 Go 为 `1.26.10`，`.go-version` 要求 `1.25.5`；执行所有 `go` / `validate-contracts` / `codegen` 命令时前置 `PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH"`。
- 执行 `P2-T075.md` 指定 Go 集成验证及 `core:integration` 相关用例、写入 `docs/issues/evidence/P2-T075.md`、按 `Review → 自审 → Done / self_review_passed` 更新 `P2-T075.md`/`registry.json`（推进 `P2-T076` 为 `Ready`）/`docs/issues/handoffs/P2-T076-next-session.md`，本地提交，不 push。

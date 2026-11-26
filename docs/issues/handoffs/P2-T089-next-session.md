# Handoff: P2-T089 Next Session

## 当前进度摘要

- **所属批次**：`P2-E20`（内容两级删除与回收站，分支 `codex/content-deletion-trash`，本地提交未 push）。
- **已完成前置任务**：
  - [P2-T086](../phase-2/P2-T086.md)（Done / `self_review_passed`）：冻结 OpenAPI `0.84.0`（225 个操作）、`@docfabric/core-client` 生成物、迁移 `0063_content_deletion_and_trash.sql`（[ADR-060](../../adr/ADR-060-content-deletion-trash-and-force-unbind.md)）。
  - [P2-T087](../phase-2/P2-T087.md)（Done / `self_review_passed`）：Core 文档（含单语种）两级删除、子文档 `promote`/`cascade`、活跃站点 `force: true` 原子解绑与空间回收站（[证据](../evidence/P2-T087.md)）。
  - [P2-T088](../phase-2/P2-T088.md)（Done / `self_review_passed`）：Core FAQ（含单语种）与 API 文档两级删除/回收站、`getFaq` `deletedVariants` 摘要、`ApiDefinition` `slugReallocated` 与活跃站点来源强删解绑、Meilisearch 增量/全量收敛及 Worker AI 翻译防复活（`pnpm core:integration` 全 225 操作、`pnpm worker:smoke`、`pnpm db:smoke`、`pnpm db:constraints`、`validate-contracts`、`codegen:check`、`lint`/`test`/`build` 均 exit 0；[证据](../evidence/P2-T088.md)）。
- **下一候选任务**：[P2-T089](../phase-2/P2-T089.md)（`Planned`，依赖 `P2-T087`、`P2-T088` 均已就绪，待用户明确调度后认领）。

## 代码与契约锚点

- **任务与设计文档**：
  - [P2-T089 Issue](../phase-2/P2-T089.md)
  - [ADR-060](../../adr/ADR-060-content-deletion-trash-and-force-unbind.md)
  - [content-deletion-and-trash-spec.md](../../design/content-deletion-and-trash-spec.md) §2
  - [admin-ui-system-spec.md](../../design/admin-ui-system-spec.md) 与 `apps/admin-web/scripts/check-ui-boundaries.mjs`
- **前端与后端对接锚点**：
  - OpenAPI `0.84.0` / `@docfabric/core-client` 生成物：`packages/core-client/src/schema.gen.ts` 与相关 client 方法。
  - 核心新操作与响应模型：
    - Document / Space Trash：`getDocumentDeletePreflight`、`deleteDocument`（`childMode`: `promote` | `cascade`, `force`）、`restoreDocument`（返回 `restoredParentNodeId`, `slugReallocated`）、`purgeDocument`、`deleteDocumentVariant`、`restoreDocumentVariant`、`purgeDocumentVariant`、`listSpaceTrash`、`emptySpaceTrash`；`Document.deletedVariants` 摘要。
    - FAQ Trash：`deleteFaq`、`restoreFaq`、`purgeFaq`、`deleteFaqVariant`、`restoreFaqVariant`、`purgeFaqVariant`、`listProjectFaqTrash`、`emptyProjectFaqTrash`；`Faq.deletedVariants` 摘要。
    - API Definition Trash：`getApiDefinitionDeletePreflight`、`deleteApiDefinition`（`force`）、`restoreApiDefinition`（`slugReallocated`）、`purgeApiDefinition`、`listProjectApiDefinitionTrash`、`emptyProjectApiDefinitionTrash`。
  - 关键错误码与并发字段：`If-Match` 强 ETag 校验、`409 NODE_IN_USE`（附 `bindings[]` 与 `canForceUnbindSites`）、`409 LAST_ACTIVE_VARIANT`、`409 ALREADY_IN_TRASH` / `409 NOT_IN_TRASH`、`409 ARCHIVED`、`412 RESOURCE_CONFLICT`、`403 FORBIDDEN`、`404 NOT_FOUND`。
- **关键前端目录**：
  - `apps/admin-web/src/services/`（Service 与问题映射）
  - `apps/admin-web/src/components/{spaces,editor,documents,shell,faqs,api}/`
  - `apps/admin-web/src/tests/`

## 非目标与约束边界

- **不修改 `apps/site-renderer`**（零读者端协议改动）。
- **不新增跨组织或全局后台超级回收站**。
- 严格遵守 `apps/admin-web/scripts/check-ui-boundaries.mjs` 与 `@docfabric/ui`（shadcn）语义体系：禁止硬编码色值、禁止原生 `window.confirm`、所有弹窗需正确处理键盘焦点恢复与 390/1440 响应式布局。
- 严格按照 `AGENTS.md` 执行流程：认领更新 `registry.json` 与 `P2-T089.md`，完成后通过单测与根校验并生成 `P2-T090` 交接文件，不自动开始执行 `P2-T090`，不向远端 push。

## 下一会话可直接复制的启动提示词

```text
请执行 P2-T089（Admin-Web 删除预检/强制解绑弹窗、单语种删除与空间/FAQ/API 回收站界面）。

开始前请先按 AGENTS.md 与 docs/README.md 要求读取：
1. AGENTS.md、docs/issues/registry.json（P2-T089）、docs/issues/phase-2/P2-T089.md、docs/issues/handoffs/P2-T089-next-session.md
2. docs/adr/ADR-060-content-deletion-trash-and-force-unbind.md、docs/design/content-deletion-and-trash-spec.md（§2）、docs/design/admin-ui-system-spec.md 与 apps/admin-web/scripts/check-ui-boundaries.mjs
3. 确认当前处于 codex/content-deletion-trash 分支，P2-T087 与 P2-T088 已 Done，然后认领 P2-T089 为 In Progress。

执行目标与范围：
- 在 apps/admin-web/src/services/ 基于 @docfabric/core-client 0.84.0 接入 Document / FAQ / API 全量 preflight、delete、restore、purge、variant delete/restore/purge 与 trash list/empty 接口，准确处理 If-Match、409 NODE_IN_USE / LAST_ACTIVE_VARIANT / ARCHIVED、412 RESOURCE_CONFLICT 与 403 FORBIDDEN。
- 落地 SpaceTreePanel / DocumentEditor / DocumentTable 删除入口、DeleteDocumentModal（子文档 promote/cascade 切换、软引用提示、活跃站点绑定与站点管理员 force 勾选框）、编辑器单语种删除及「已删除语言」就地恢复/彻底删除、SpaceTrashTab（徽标与分栏）、DocumentDeepLinkResolver 回收站引导页；以及 FaqManagementView / FaqEditorView 和 ApiDefinitionManagementView / ApiDefinitionDetailView 的删除预检、单语种与回收站界面（含 slugReallocated 提示）。
- 补齐组件单测并全部通过，不修改 apps/site-renderer。

收尾要求：
- 运行 pnpm --filter @docfabric/admin-web lint && pnpm --filter @docfabric/admin-web test && pnpm --filter @docfabric/admin-web build 以及 pnpm lint && pnpm test && pnpm build，全部退出码 0。
- 编写 docs/issues/evidence/P2-T089.md，自审并标记 P2-T089 为 Done，更新 registry.json 与 STATUS.md 快照，生成 docs/issues/handoffs/P2-T090-next-session.md（保持 P2-T090 为 Planned），本地 commit，不要 push 到远端，也不要自动开始 P2-T090。
```

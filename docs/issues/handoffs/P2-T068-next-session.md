# 下一会话提示词：P2-T068

```text
在 /Users/xiaogang/github/jacktea/DocFabric 仅执行 P2-T068「共享 CopyableId 原语与成员/团队/空间/内容列表去噪」。不要自动执行后续任务。

先读 AGENTS.md、README.md、STATUS.md、PLAN.md、docs/issues/README.md、registry.json、phase-2/README.md、phase-2/P2-T068.md、docs/issues/id-readability-plan.md、docs/design/id-readability-and-slug-spec.md、docs/adr/ADR-052-entity-id-readability-slugs.md，以及 P2-T067 的最终 Done 证据。

沿用当前活动分支（先核对 git status、实际 HEAD 与 P2-T067 提交，不 reset、覆盖或清理其他任务的工作）。复核 registry 中 P2-T067 的 Done 证据后，将 P2-T068 由 Planned→Ready→In Progress，登记 Owner 与精确基线。

本项为 Phase A-1（零 OpenAPI、零 Go 后端与零数据库变更）：
1. 新增共享 `<CopyableId />` 组件（短显截断、完整值 Tooltip、一键复制及可访问状态播报），符合 `@docfabric/ui` 与 `patterns/*` 规范，通过 UI 边界检查。
2. 清理常规界面中的不必要裸 ID：
   - `TeamsHub.tsx` 团队列表卡片移除裸 `tm_...`，成员列表仅同名时补充次级区分信息；
   - `MembersPermissionsView.tsx` 下拉框移除无条件 `(tm_...)`/`(usr_...)` 拼接，文档作用域取消手工输入 45 位 `documentId`，改为可搜索的空间/文档选择器；
   - `SpaceContentStructureTab.tsx`、`SnippetManagementView.tsx`、`DocumentReferencePicker.tsx`、`CrossSiteDocumentTargetPicker.tsx`、`DocumentEditor.tsx`、`ApiDefinitionDetailView.tsx`、`IdentityIntegration.tsx` 移除常规列表/下拉中的裸 ID；
   - `ProjectSettingsView.tsx` 优先显示组织名称而非 `organizationId`；`OrganizationSettings.tsx`、`VersionManagementView.tsx`、`AssetManagementView.tsx`（SHA-256）接入 `<CopyableId />`。
3. 站点发布/快照与导航中文 Slug 归 P2-T069，读模型缺失显示名归 P2-T071，本项不篡改后端契约。

验证与交付：
- 执行 `pnpm format`、`pnpm lint`、`pnpm test`、`pnpm build`（含 `admin-web` 单测与 UI 边界检查）及真实 Core / PostgreSQL / Chromium 回归（验证复制按钮、文档权限选择器、键盘焦点、403/404/409 语义与 `@axe-core/playwright` 0 违规）。
- 记录工作目录、命令、退出码、候选 SHA、未验证项与证据到 `docs/issues/evidence/P2-T068.md` 和 `P2-T068-commands.json`。
- 完成后先标 Review，单独自审范围/差异/验证与依赖（注明自审，非独立审查），再标 Done；同步 Execution Record、`registry.json` 与 `STATUS.md`。只做本地提交，不 push/merge/deploy。结束时给出下一候选 P2-T069 的可复制提示词。
```

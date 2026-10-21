# P2-T012 自审记录（单独自审，非独立审查）

- 日期：2026-10-21；审查者：ZCode (GLM-5.3)（与实现者同一模型，单独自审）。
- 审查对象：工作树相对固定基线 `133995f1c09047243bcf1fd2c6a67478b1e9ef40` 的全部变更（24 个文件）。
- 结论：**通过**；发现并修复 3 处缺陷（见下），修复后全链路复验 exit 0。

## 审查范围与结果

1. **范围一致性**：全部变更在 Issue 声明的模块边界内（permissionService、members 视图、Space 权限 tab 对齐、路由/图标/截图与 Core 脚本、文档与证据）；无无关模块重构。`api/openapi.yaml`、`api/PROTOCOL.md`、`packages/core-client/src/schema.gen.ts`、15 个迁移与全部历史截图逐字节未动（审计 SHA-1 保护 1075 个文件）。
2. **冻结规则与验收红线逐条核对**：
   - 不出现第五默认角色：矩阵断言 4 角色 × 9 动作；原型的 Publisher 不实现。✓
   - Collection 无 ACL / Audience 不入策略：原则卡与单测（标签不入 sources）。✓
   - 无权操作不能仅靠前端隐藏：治理表单不按角色禁用；真实 Core 中降级后的同一页面由服务器 403 拒绝（动作检查 + 授权表单双路径实测）。✓
   - Team/OIDC 留 Phase 7：页面横幅明示，无占位伪功能。✓
   - 最后管理员 409 可触达可解释：UI 面板 + 零变更 SQL 断言。✓
   - 契约缺口（成员名册/邀请/导出）按 P2-T006 先例如实标注，未用 mock 假装完成。✓
3. **fixture 与真实服务器语义对齐**：`FixturePermissionService` 与 `backend/internal/core/permissions.go` 逐行为对照（custom 阻断、restricted 保留管理员、管理员专属动作、动作排序、masked 404、admission 差异、generation/ETag 绑定）；HTTP 服务形状经单测 mock fetch 与真实 Core 376 次交换双验证。
4. **自审发现并修复的缺陷**：
   - `MembersPermissionsView` 作用域选择器基于 `baseService` 而非当前 `perms` 派生——「连接 Core API」后仍会渲染 fixture 命名下拉框（选项在服务器上不存在）。改为从 `perms` 派生，HTTP 模式切换为原始 ID 输入。
   - `SpacePermissionsTab` 面板的 fixture service 仅在挂载时捕获一次 mode——切换空间访问策略后面板显示过期模式。改为按当前 mode 重建（连接 Core 后保持 HTTP 服务并在 mode 变化时重新 GET）。
   - 授权表单跨作用域残留的 `grantMode` 可能组合出非法 payload（如文档的 custom 带到空间作用域）。改为仅在当前作用域合法选项内发送，并在切换作用域时重置。
5. **诚实记录的过程事故**：prettier 曾重排整个 `registry.json`（与既有逐条展开格式冲突），已恢复为仅目标条目 4 行的最小差异并复验 JSON 有效性与 lint 通过；一次 `git stash` 往返已 drop 且未丢失内容。
6. **修复后复验**：根六项 + `pnpm --dir apps/admin-web test`（97/97）+ `node scripts/admin-web-screenshots.mjs`（7 张 P2-T012 截图重生成，69 张前序截图逐字节保留）+ `node scripts/admin-editor-core.mjs`（376 次交换）+ `node docs/issues/evidence/P2-T012-audit.mjs` 全部 exit 0。

## 边界声明

本自审由实现者同一模型单独完成，不构成独立审查；权限、并发的最终裁决语义以真实 Core（P1-T010 交付的服务器实现）为准，本任务的前端与 fixture 均为其消费方。

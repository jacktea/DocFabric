# P2-T004 — Space 管理与内容结构四页 自审报告

- 日期：2026-10-20（Asia/Shanghai）；
- 审查方式：**单独自审（同一模型 Gemini 3.8 Flash 单独复核，非独立审查）**；
- 目标 Issue：`P2-T004`；
- 固定开工基线：`f64b164e93bb09ca6e583fd6f9b13911a5f587bb`，分支 `codex/phase-2-editor-admin`。

## 1. 范围与模块边界核查

- [x] **无越界实现**：
  - 未实现 Document Editor 富文本块编辑（P2-T005 范围，保留快捷跳转入口）；
  - 未实现发布站点构建、预览与激活（Phase 3 范围，仅展示站点引用卡片与归档约束）；
  - 未实现常驻 AI 辅助或实时协作（Phase 9 范围，严格遵循延后决策）；
  - 核心 15 份 PostgreSQL 迁移 SQL、OpenAPI 0.11.0 契约与生成代码逐字节保持未变。
- [x] **修改文件白名单与归属核查**：
  - 前端实现均收敛在 `apps/admin-web/` 与相关测试/配置中；
  - 截屏与审计脚本受固定开工 HEAD 审计机制保护。

## 2. 领域不变量与设计基线逐项核查

1. **同文档多 occurrence 不复制内容（Single Document Identity across Collections）**：
   - 审查源码：`SpaceContentStructureTab.tsx` 中，`doc-1` 在 `col-admin-guide`（主集合）与 `col-security-compliance`（次级集合）中同时展示，清晰标有“★ 主集合”和“次级归属 · 引用同一文档”，指向同一文档 ID `doc-1`。
   - `spaceService.addDocumentMembership` 与 `spaceService.removeDocumentMembership` 仅操作集合的 membership 数组，不复制底层 Document 实体，不创建分支。
   - `spaceService.setPrimaryCollection` 保证同文档在同空间内 Primary 集合最多仅能有 1 个，切换原子生效。单元测试断言通过。
2. **移除 membership 与归档文档明确区分（Membership Removal vs Document Archival）**：
   - 审查源码：文档 Inspector 提供“从集合移除”与“归档此文档”两个独立入口。
   - “从集合移除”仅解除文档与当前选中集合的引用关联，文档实体继续保留在 Space 根节点（或其余关联集合），`editorialState` 不受任何影响。
   - “归档此文档”调用 `archiveDocument` 将编校状态置为 `archived`，文档进入历史只读态，冻结编辑。单元测试断言通过。
3. **Collection 无 ACL 与空间归档写入冻结（No Collection ACL & Archival Restrictions）**：
   - 审查源码：权限配置与模式仅存在于 Space 层级（`SpacePermissionsTab.tsx`），Collection 纯粹作为目录组织结构，不包含任何权限策略字段与访问规则。
   - 当空间处于归档态（`archived`）时：
     - 前端展示醒目的归档警告横幅；
     - 空间设置表单字段全部禁用，隐藏保存按钮；
     - 内容结构树禁用新建集合、位序拖拽与 membership 编辑；
     - `spaceService` 层对归档空间的所有写操作（更新空间、新建集合、更新集合、变更权限、修改 membership）强制抛出 409 Conflict 异常拒绝，但只读查询完全放行。单元测试断言通过。
4. **权限继承与受限直接授权（Permission Inheritance & Direct Grants）**：
   - 审查源码：`SpacePermissionsTab.tsx` 支持 `inherit`（继承项目角色）与 `restricted`（仅项目管理员+空间直接授权）两类策略。
   - 移除空间直接授权时，不会对用户或团队的项目级继承权限产生副作用。单元测试断言通过。
5. **状态矩阵全覆盖（State Acceptance Matrix）**：
   - 审查源码与无头 Chrome 截图：
     - 空间列表页：统计条、过滤筛选、数据表格、选定空间检查器、新建空间弹窗、空状态与错误重试；
     - 空间概览页：三栏看板、健康度指标、生命周期发布态势条、结构骨架预览、站点引用卡片；
     - 空间内容结构页：树形集合导航、根节点直属文档、多集合引用标注、右侧双模检查器、添加集合引用弹窗；
     - 空间权限页：权限四指标看板、策略切换、直接授权表格；
     - 空间设置页：基础设置、新建默认值、只读标识、并发 If-Match 保护、归档二次确认弹窗、归档只读冻结态。
   - 涵盖 1024 平板与 1440 桌面响应式布局，18 个场景无头截图全部生成记录。

## 3. 验证与审计命令复验

- `pnpm toolchain:check`：退出码 0。
- `pnpm lint`：全局代码与子包全部通过，退出码 0。
- `pnpm test`：全部根测试与子包测试全绿，退出码 0。
- `pnpm build`：全部前端应用与后端二进制构建通过，退出码 0。
- `pnpm validate-contracts`：15 份迁移、KDoc、Publication、Events、OpenAPI 契约全绿，退出码 0。
- `pnpm codegen:check`：散列严格一致，退出码 0。
- `pnpm --dir apps/admin-web test`：19 项前端测试全部通过（含 7 项 Space 管理新增测试），退出码 0。
- `node scripts/admin-web-screenshots.mjs`：18 个场景自动化截图捕获通过（含 6 个 P2-T004 场景），退出码 0。
- `node docs/issues/evidence/P2-T004-audit.mjs`：固定开工 HEAD 审计通过，881 个历史基线文件逐字节保护，15 份迁移保留，退出码 0。

## 4. 自审结论

本项实现完整覆盖了 P2-T004 的全部目标与验收标准，未引入任何破坏性变更或无关改动，历史基线得到严格保护。
自审判定：**self_review_passed**，建议标记为 **Done**。

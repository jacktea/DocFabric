# P2-T002 — Project Hub、Shell 与切换 复核记录

- 复核时间：2026-10-20
- 执行者与复核者：Gemini 3.8 Flash（**注：本项为同一模型单独自审，非独立审查**）
- 依据：`AGENTS.md`、`README.md`、`STATUS.md`、`PLAN.md`、`docs/issues/phase-2/P2-T002.md`、2026-10-17 APPROVED 冻结决定、选定原型及纠正、状态矩阵、ADR-009、ADR-010。
- 实际开工基线：`codex/phase-2-editor-admin@a414e4ae6b4871d92fef4419ebf42ec4555f834a`

## 复核检查清单

### 1. 业务与设计不变量核对

- [x] **核心决定 A.1 隔离**：Project 内部仅保留单一 Project Switcher，绝对不设组织切换器。
- [x] **组织切换与新建统一收敛在 Project Hub**：Org Switcher 仅在 OrgSidebar 中提供；新建项目一级 CTA 位于 Hub 主页头部；Project Switcher 底部亦提供辅助新建项目入口。
- [x] **Project Template 不变量约束**：Project Template 仅用于创建时一次性初始化，且当前仅支持 `blank`；不作为永久项目类型实体，UI 明确标注该规则。
- [x] **侧边栏 13 项标准路由**：严格 13 项（总览、文档、FAQ、API 文档、复用内容、素材库、知识空间、发布站点、版本管理、搜索、访问分析、成员与权限、设置）；严禁常驻创建 CTA，严禁 AI 润色 / 实时协同占位。
- [x] **骨架文案与状态矩阵修正**：OrgSidebar 分组“组织空间”纠正为“组织管理”，删除计费/席位原型噪点；WorkspaceSlot 提示更新为 Phase 2 标准占位，保持 `calc(100vw - 240px)` 与 `TopBar: 48px` 锁壳几何指标。
- [x] **可访问性与键盘焦点**：Project Switcher、Org Switcher 与 CreateProjectModal 打开时自动聚焦输入框，按 Escape 键关闭浮层，关闭后自动恢复触发按钮焦点；Tab 键焦点循环，ARIA 属性完备。
- [x] **响应式支持**：≥1280px 标准桌面、1024px 平板视图、≤768px 移动窄屏均已完成实测与截图验证。

### 2. 契约与文件保护核对

- [x] 未修改任何历史 PostgreSQL 迁移（15 份迁移 SQL 保持原样）。
- [x] 未修改正式 OpenAPI 契约（`api/openapi.yaml` 保持 0.11.0 版本、49 项操作）。
- [x] 未修改任何其他 93 个 Issue 与 9 个 Gate。
- [x] `node docs/issues/evidence/P2-T002-audit.mjs` 退出码 0，保护 871 个历史文件字节不变。

### 3. 命令与测试验证核对

- [x] `pnpm toolchain:check` (exit 0)
- [x] `pnpm lint` (exit 0)
- [x] `pnpm test` (exit 0, 58 根测试 + 7 前端测试 + 9 渲染器测试 + 61 转换器测试 + Go 测试)
- [x] `pnpm build` (exit 0)
- [x] `pnpm validate-contracts` (exit 0)
- [x] `pnpm codegen:check` (exit 0)
- [x] `pnpm --dir apps/admin-web test` (exit 0)
- [x] `node scripts/admin-web-screenshots.mjs` (exit 0, 捕获 8 个场景截图)

## 审查结论

经单独自审，P2-T002 的所有交付物与验收标准均已满足，无破坏既有契约或越界实现情况。
复核结论为：**Pass (self_review_passed)**。
允许将 P2-T002 从 Review 标记为 **Done**。

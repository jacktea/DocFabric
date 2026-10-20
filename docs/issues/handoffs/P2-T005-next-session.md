# 下一会话提示词 — P2-T005（仅准备，不自动执行）

在 `/Users/xiaogang/github/jacktea/DocFabric` 只执行
**P2-T005 — Block-first Document Editor**。

继续使用已获用户授权的 Phase 2 共用分支 `codex/phase-2-editor-admin`；
后续所有 Phase 2 任务都在此分支开发，不为每项任务新建分支，不自动执行其他 Backlog，
不推送、合并、部署或派发外部执行模型。完成本项后只准备下一可执行任务的新会话提示词。

## 当前 Git 基线与准入

- Phase 2 共用分支已建立远端跟踪，基础 HEAD 延续自 Phase 1 交付基线。
- P2-T001（KDoc-Tiptap Adapter）、P2-T002（Project App Shell & Hub）、P2-T003（文档管理聚合列表）与 P2-T004（Space 管理与内容结构四页）均已交付完成（Done / self_review_passed）。
- **实际开工 HEAD 必须现场固定**，不冒充新任务基线。

开工先运行：

```sh
git status --short --branch
git rev-parse HEAD
git log -4 --oneline
node docs/issues/evidence/P2-T004-audit.mjs
```

必须确认分支正确、已有修改得到保护、P2-T004 为 Done/self_review_passed，
前序固定审计 exit 0，之后才修改新任务文件；不要在 P2-T005 修改后重跑或改写旧审计。

## 必读

1. `AGENTS.md`、`README.md`、`STATUS.md`、`PLAN.md`、
   `docs/issues/README.md`、`docs/issues/registry.json`、
   `docs/issues/phase-2/README.md`、`docs/issues/phase-2/P2-T005.md`。
2. `docs/issues/evidence/P2-T004.md`、`P2-T004-review.md`、`P2-T004-commands.json`。
3. `docs/design/decisions.md` 的 APPROVED 冻结决定（尤其第 2 条 KDoc/Tiptap 转换约束、第 3 条 WorkingCopy 与 Revision 提审机制、第 10 条 Document/Space/Collection 归属与多 occurrence 模型）、
   `docs/design/REVIEW-INDEX.md`、`docs/design/STATE-ACCEPTANCE-MATRIX.md`，
   文档编辑器关联原型：选定 ID `2a1a373c9e1b44b6a5c595b7ebe21bdc`。
4. `@docfabric/kdoc-tiptap` 转换包实现与测试（来自 P2-T001 交付物）、`api/openapi.yaml`（`getDocument`, `updateDocumentWorkingCopy`, `submitDocumentForReview` 等）。

## 细化、依赖与范围

P2-T005 当前应为 Planned / outline / owner=null / review=not_started；
前置依赖 `P1-EXIT`、`P2-T001` 与 `P2-T003` 均已 Done，完成该 Issue 的 Refinement Before Ready：
把模块/接口/逐项验收/UI 状态/真实命令补齐，specification 改 execution，复核后
Planned → Ready → In Progress 并登记 Owner 和实际 HEAD。

范围是 Block-first Document Editor 核心体验：
- 顶部 Action Bar：标题、草稿保存状态、当前 Locale 与适用版本、提交审核/归档动作；**严格禁止出现全局发布（Publish）按钮、AI 写作助手或实时协同头像**；
- 左侧可收起 Space Context（显示当前文档所属 Space 及所在 Collections，支持切换当前活动 occurrence 目录上下文）；
- 中间 Block-first 富文本编辑区（基于 Tiptap + `@docfabric/kdoc-tiptap`，支持标准段落、标题、列表、代码块、引用、表格等，块 ID 稳定，禁止任意 HTML）；
- 浮动上下文菜单（Bubble Menu）与快捷块插入菜单（Slash Menu / Block Inserter）；
- 右侧可折叠文档 Properties 检查器（文档元数据、语言变体、所属集合、版本与修订记录入口）；
- **核心业务不变量约束**：
  1. 切换 occurrence 只改变当前 Active Context 视图上下文，底层文档 identity 唯一，绝不新建 WorkingCopy；
  2. 保存 WorkingCopy 仅持久化草稿内容，不产生不可变 Revision；提交审核（Submit for Review）才冻结并产生精确 Revision；
  3. 状态矩阵覆盖：加载骨架、空文档引导、输入编辑、自动/手动保存草稿、保存冲突（ETag/If-Match 保护）、提交审核确认、归档只读冻结态。

不越界实现复杂的 Snippet/Asset 深度嵌入升级逻辑（P2-T006/T007）、
发布站点构建（Phase 3）或常驻 AI/实时协同协同（Phase 9）。

## 验收、自审与本地提交

- 根六项：`pnpm toolchain:check`、`pnpm lint`、`pnpm test`、`pnpm build`、
  `pnpm validate-contracts`、`pnpm codegen:check`；
- 补充前端单元测试（覆盖编辑器加载、KDoc 双向转换、Occurrence 切换不复制、草稿保存与提交审核不变量）；
- 扩展 `scripts/admin-web-screenshots.mjs` 捕获编辑器视觉场景（包含全景、菜单、Properties、归档态等）并更新 `report.json`；
- 新建固定开工 HEAD 的 P2-T005 audit、commands 与证据；
- 完成后先 Review 做本地候选提交，再单独自审（注明“自审，非独立审查”），通过后 Done；
- 准备下一可执行任务的新会话提示词。

# 下一会话提示词 — P2-T003（仅准备，不自动执行）

在 `/Users/xiaogang/github/jacktea/DocFabric` 只执行
**P2-T003 — 文档管理聚合列表**。

继续使用已获用户授权的 Phase 2 共用分支 `codex/phase-2-editor-admin`；
后续所有 Phase 2 任务都在此分支开发，不为每项任务新建分支，不自动执行其他 Backlog，
不推送、合并、部署或派发外部执行模型。完成本项后只准备下一可执行任务的新会话提示词。

## 当前 Git 基线与准入

- Phase 2 共用分支已建立远端跟踪，基础 HEAD 延续自 Phase 1 交付基线。
- P2-T001 与 P2-T002 均已交付完成（Done / self_review_passed），统一 Project App Shell、
  Project Hub、项目切换器及核心服务适配层已就绪。
- **实际开工 HEAD 必须现场固定**，不冒充新任务基线。

开工先运行：

```sh
git status --short --branch
git rev-parse HEAD
git log -4 --oneline
node docs/issues/evidence/P2-T002-audit.mjs
```

必须确认分支正确、已有修改得到保护、P2-T002 为 Done/self_review_passed，
前序固定审计 exit 0，之后才修改新任务文件；不要在 P2-T003 修改后重跑或改写旧审计。

## 必读

1. `AGENTS.md`、`README.md`、`STATUS.md`、`PLAN.md`、
   `docs/issues/README.md`、`docs/issues/registry.json`、
   `docs/issues/phase-2/README.md`、`docs/issues/phase-2/P2-T003.md`。
2. `docs/issues/evidence/P2-T002.md`、`P2-T002-review.md`、`P2-T002-commands.json`。
3. `docs/design/decisions.md` 的 APPROVED 冻结决定（尤其第 10、11 条关于 Document/Space/Collection 归属模型及聚合管理视图决定）、
   `docs/design/REVIEW-INDEX.md`、`docs/design/STATE-ACCEPTANCE-MATRIX.md`，
   文档管理关联原型：选定 ID `1bfebb39ecba44d7bc775b4dd6c84205` 及对应文档 `docs/design/screens/document-management-v1.md`。
4. 正式 `api/openapi.yaml`（`listProjectDocuments`, `listSpaceDocuments`, `createDocument`）、
   `docs/adr/ADR-014-documents-and-working-copies.md`、`docs/adr/ADR-010-effective-permissions.md`。

## 细化、依赖与范围

P2-T003 当前应为 Planned / outline / owner=null / review=not_started；
前置依赖 `P1-EXIT` 与 `P2-T002` 均已 Done，完成该 Issue 的 Refinement Before Ready：
把模块/接口/逐项验收/UI 状态/真实命令补齐，specification 改 execution，复核后
Planned → Ready → In Progress 并登记 Owner 和实际 HEAD。

范围是 Project-wide Document 管理视图：
- 默认一行表示一个 Document identity；
- 聚合展示 Space 归属、多 Collection membership、多语言 DocumentVariant；
- 编校状态严格使用“草稿 / 审核中 / 已批准 / 已归档”，禁止使用全局“已发布”；
- Collection Filter 依赖 Space Filter；
- 状态矩阵：加载/首个空状态/筛选无结果/错误重试/有权限操作；
- 遵守权限过滤（同形 404/403）。

不越界实现完整的 Document Editor（P2-T005）、Space 结构编辑四页（P2-T004）、
发布站点（Phase 3）或实时协同（Phase 9）。

## 验收、自审与本地提交

- 根六项：`pnpm toolchain:check`、`pnpm lint`、`pnpm test`、`pnpm build`、
  `pnpm validate-contracts`、`pnpm codegen:check`；
- 补充前端单元测试、原型核对、键盘焦点与响应式验证；
- 新建固定开工 HEAD 的 P2-T003 audit、commands 与证据；
- 完成后先 Review 做本地候选提交，再单独自审（注明“自审，非独立审查”），通过后 Done；
- 准备下一可执行任务的新会话提示词。

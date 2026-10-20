# 下一会话提示词 — P2-T004（仅准备，不自动执行）

在 `/Users/xiaogang/github/jacktea/DocFabric` 只执行
**P2-T004 — Space 管理与内容结构四页**。

继续使用已获用户授权的 Phase 2 共用分支 `codex/phase-2-editor-admin`；
后续所有 Phase 2 任务都在此分支开发，不为每项任务新建分支，不自动执行其他 Backlog，
不推送、合并、部署或派发外部执行模型。完成本项后只准备下一可执行任务的新会话提示词。

## 当前 Git 基线与准入

- Phase 2 共用分支已建立远端跟踪，基础 HEAD 延续自 Phase 1 交付基线。
- P2-T001、P2-T002 与 P2-T003 均已交付完成（Done / self_review_passed），Project App Shell、
  Project Hub、项目切换器及文档管理聚合列表已就绪。
- **实际开工 HEAD 必须现场固定**，不冒充新任务基线。

开工先运行：

```sh
git status --short --branch
git rev-parse HEAD
git log -4 --oneline
node docs/issues/evidence/P2-T003-audit.mjs
```

必须确认分支正确、已有修改得到保护、P2-T003 为 Done/self_review_passed，
前序固定审计 exit 0，之后才修改新任务文件；不要在 P2-T004 修改后重跑或改写旧审计。

## 必读

1. `AGENTS.md`、`README.md`、`STATUS.md`、`PLAN.md`、
   `docs/issues/README.md`、`docs/issues/registry.json`、
   `docs/issues/phase-2/README.md`、`docs/issues/phase-2/P2-T004.md`。
2. `docs/issues/evidence/P2-T003.md`、`P2-T003-review.md`、`P2-T003-commands.json`。
3. `docs/design/decisions.md` 的 APPROVED 冻结决定（尤其第 10 条 Document/Space/Collection 归属模型及归档边界）、
   `docs/design/REVIEW-INDEX.md`、`docs/design/STATE-ACCEPTANCE-MATRIX.md`，
   空间管理关联原型：选定 ID `5381cb407acd4f02b3c9dacdaa087597`（空间管理列表）、
   `55434780443a4991890f936bc704e50c`（空间概览）、
   `1677ec2b21ab4fd4b0f515b45758fb12`（空间内容结构）、
   `1f3ef54bcad747e49515014e99126178`（空间权限）、
   `fe3eb236c4dc46f6b843ff5a5cc600ff`（空间设置）。
4. 正式 `api/openapi.yaml`（`listSpaces`, `createSpace`, `getSpace`, `updateSpace`, `archiveSpace`, `listCollections`, `createCollection`）、
   `docs/adr/ADR-011-space-lifecycle.md`、`docs/adr/ADR-012-collection-structure-membership.md`、`docs/adr/ADR-010-effective-permissions.md`。

## 细化、依赖与范围

P2-T004 当前应为 Planned / outline / owner=null / review=not_started；
前置依赖 `P1-EXIT` 与 `P2-T002` 均已 Done，完成该 Issue 的 Refinement Before Ready：
把模块/接口/逐项验收/UI 状态/真实命令补齐，specification 改 execution，复核后
Planned → Ready → In Progress 并登记 Owner 和实际 HEAD。

范围是 Space 管理与内容结构四页：
- Space 列表管理；
- Space 概览（概况指标、最近文档、集合分布）；
- Space 内容结构（树形集合导航、根文档展示、多集合引用与同文档不复制、添加已有文档 membership）；
- Space 权限与设置/归档（归档冻结编辑与新发布解析，区别于移除 membership）；
- Collection 不形成 ACL 或发布路由；
- 状态矩阵：加载/空/错/权限过滤。

不越界实现完整的 Document Editor 富文本编辑（P2-T005）、
发布站点（Phase 3）或实时协同（Phase 9）。

## 验收、自审与本地提交

- 根六项：`pnpm toolchain:check`、`pnpm lint`、`pnpm test`、`pnpm build`、
  `pnpm validate-contracts`、`pnpm codegen:check`；
- 补充前端单元测试、原型核对、键盘焦点与响应式验证；
- 新建固定开工 HEAD 的 P2-T004 audit、commands 与证据；
- 完成后先 Review 做本地候选提交，再单独自审（注明“自审，非独立审查”），通过后 Done；
- 准备下一可执行任务的新会话提示词。

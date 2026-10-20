# 下一会话提示词 — P2-T002（仅准备，不自动执行）

在 `/Users/xiaogang/github/jacktea/DocFabric` 只执行
**P2-T002 — Project Hub、Shell 与切换**。

继续使用已获用户授权的 Phase 2 共用分支 `codex/phase-2-editor-admin`；
后续所有 Phase 2 任务都在此分支开发，不为每项任务新建分支，不自动执行其他 Backlog，
不推送、合并、部署或派发外部执行模型。完成本项后只准备下一可执行任务的新会话提示词。

## 当前 Git 基线与准入

- Phase 1 已按用户授权推送并快进合并远端 main：
  `9b509bfaa99cdbf4fe6cecdfb9508c1046d0b27e`。
- Phase 2 共用分支已从该点创建并建立同名远端跟踪。
- P2-T001 的 Review 候选为 `d59837498b7e1e8aec7771928e7606a0f1c3f071`，
  其后附有本项 Done/自审/本交接的本地收口提交。
  **实际开工 HEAD 必须现场固定**，不得用上述早期提交冒充新任务基线。

开工先运行：

```sh
git status --short --branch
git rev-parse HEAD
git log -4 --oneline
node docs/issues/evidence/P2-T001-audit.mjs
```

必须确认分支正确、已有修改得到保护、P2-T001 为 Done/self_review_passed，
前序固定审计 exit 0，之后才修改新任务文件；不要在 P2-T002 修改后重跑或改写旧审计。
旧 Phase 1 审计还包含合并前 main/分支约束，不适合新分支当前上下文；
历史成功证据见 P1-EXIT 与 P2-T001 记录，不改写它们。

## 必读

1. `AGENTS.md`、`README.md`、`STATUS.md`、`PLAN.md`、
   `docs/issues/README.md`、`docs/issues/registry.json`、
   `docs/issues/phase-2/README.md`、`docs/issues/phase-2/P2-T002.md`。
2. `docs/issues/GATES.md#p1-exit`、`docs/issues/evidence/P1-EXIT.md` 与
   `P1-EXIT-review.md`；`docs/issues/evidence/P2-T001.md`、
   `P2-T001-review.md`、`P2-T001-commands.json`。
3. `docs/design/decisions.md` 的 APPROVED 冻结决定、
   `docs/design/REVIEW-INDEX.md`、`docs/design/STATE-ACCEPTANCE-MATRIX.md`，
   对应 Hub/Shell/组织切换/项目切换页面及附带纠正：
   Shell `56ee1707da574ef894916e0c41cb9e51`，
   Hub `40d2538ce25d448aa1792a7798d11432`，
   组织浮层 `5dd46fc9aeaf4c1b8296a782163f52b4`，
   项目浮层 `31cf40a88063478583b8063f78d5694c`。
4. 正式 `api/openapi.yaml`、`api/PROTOCOL.md`、
   `packages/core-client`、`apps/admin-web` 与实际组织/项目认证能力；
   `docs/adr/ADR-009-initial-identity.md`、
   `ADR-010-effective-permissions.md` 及 `docs/issues/phase-1/P1-T001.md` 的证据。
   需要时再读相关 ADR，使用仓库实际路径，不臆造阶段计划文件。

## 细化、依赖与范围

P2-T002 当前应为 Planned / outline / owner=null / review=not_started；
唯一登记前置 P1-EXIT 已 Done，但仍须读取正式依赖证据与现场验证，
完成该 Issue 的 Refinement Before Ready：把模块/接口/逐项验收/UI 状态/真实命令补齐，
specification 改 execution，复核后 Planned → Ready → In Progress 并登记 Owner 和实际 HEAD。

范围是组织级 Project Hub 与统一 Project Shell、搜索/过滤/Grid/List、组织/项目切换边界：
Project 内只有 Project Switcher；组织切换/新建入口在 Hub；Project Template 只初始化，
不成为永久项目类型。尊重实际身份/组织成员/Project ACL，不把组织角色当 Project 授权。
使用已交付正式 API 与生成客户端，不把 fixture/mock 宣称为业务集成。
发现缺少前置接口或冻结冲突时，记录实际文件、影响与恢复条件，暂停受影响部分；
不在页面里发明临时领域规则。

不越界实现文档编辑器、文档列表/Space 管理完整功能、自动保存、发布、搜索索引、
素材/Snippet 管理或 Phase 9。已交付 Adapter 不等于 Tiptap 编辑器已实现。

## 验收、自审与本地提交

- 根六项：`pnpm toolchain:check`、`pnpm lint`、`pnpm test`、`pnpm build`、
  `pnpm validate-contracts`、`pnpm codegen:check`；
  补充实际 Admin/真实 API/浏览器场景与必要权限失败验证，记录 cwd/命令/退出码。
- 核对批准原型及纠正，实测加载/空/错误/401/403、切换隔离、搜索过滤、
  键盘焦点/关闭浮层/焦点恢复、适用响应式。截图只能证明视觉状态。
- 新建固定实际开工 HEAD 的 P2-T002 audit、commands 与证据，保护其他 93 个 Issue、
  9 Gate、15 迁移、历史证据及正式合同；必要关联改动需明确说明与生成复验。
- 完成实现与验证后先 Review 并做本地候选提交；再单独自审（注明“自审，非独立审查”）
  或独立复核；通过后 Done，同步 registry、Issue、STATUS、README、Phase 2 入口。
- 准备下一候选（如依赖已满足的 P2-T003）的可复制新会话提示词，不自动认领或执行。
  完成后报告本地提交与验证、未覆盖边界、下一提示词路径。

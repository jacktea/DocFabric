# 下一会话提示词 — P2-EXIT（仅准备，不自动执行）

在 `/Users/xiaogang/github/jacktea/DocFabric` 只执行 **P2-EXIT — Editor & Admin Foundation 联合门禁判定**。沿用已授权共用分支 `codex/phase-2-editor-admin`；不新建逐项分支；不推送、合并、部署或派发外部执行模型；不开启 Phase 3 任何工作。

## Git 基线与准入

P2-T015 已完成自审（Done / self_review_passed），所有变更均已包含在本地提交中（若尚未提交，先按仓库惯例本地提交 T015 变更，不 amend 前序提交）。**以现场 HEAD 为门禁判定的实际基线**：

```sh
git status --short --branch
git rev-parse HEAD
git log -6 --oneline
node docs/issues/evidence/P2-T015-audit.mjs
```

确认分支正确、工作树干净、固定实际 HEAD，且 P1-EXIT 与 P2-T001～P2-T015 全部 Done（registry 中 Phase 2 15/15 + P1-EXIT）且前序 P2-T015 审计 exit 0 后才开始判定。判定过程中不改写或重跑 P2-T001～P2-T015 的历史审计（各自固定其基线，后序 Issue 变更使其失效是预期行为；前序完成时的 exit 0 记录即其证据）。

## 必读与判定输入

- `AGENTS.md`、`README.md`、`STATUS.md`、`PLAN.md`、`docs/issues/README.md`、`registry.json`、[GATES.md](../GATES.md) 的 [P1-EXIT](../GATES.md#p1-exit)（已 Done 的记录）与 [P2-EXIT](../GATES.md#p2-exit)。
- Phase 2 全部 15 项证据与自审：`docs/issues/evidence/P2-T001.md`～`P2-T015.md` 及各自 `-review.md`；重点复核——
  - T003（列表原型与冻结口径）↔ T015（列表接入真实 Core 的口径决定与偏差记录 #1–#6）；
  - T005–T008（编辑器/自动保存/冲突/精确审阅语义）在 T015 闭环段中的复验结论；
  - T013（共享状态/焦点/响应式基建）与 T014（概览聚合口径、不发明统计纪律）在 T015 各环节的复验结论；
  - 各项 `-review.md` 中登记的已知限制是否在 P2-EXIT 层面可接受或有明确后续归属（Phase 3+）。
- `docs/design/decisions.md`（2026-10-17 冻结基线）、`REVIEW-INDEX.md`、`STATE-ACCEPTANCE-MATRIX.md`。
- 复验手段（判定需要新证据时才执行，命令以仓库根为 cwd）：
  - `pnpm toolchain:check && pnpm lint && pnpm test && pnpm build && pnpm validate-contracts && pnpm codegen:check`
  - `pnpm --dir apps/admin-web test`
  - `node scripts/admin-editor-core.mjs`（真实 Core 闭环，613 请求/响应契约校验）
  - `node scripts/admin-web-screenshots.mjs`（90 场景，历史冻结）

## 判定范围（GATES P2-EXIT 联合退出标准逐条）

1. **Hub/Space/文档/资源/设置接入真实 Core API，编辑保存、冲突恢复、提审审阅可复验**：Hub（projectService/T002）、Space（T004 演示边界如实记录——判定其"接入"口径是否以 T004 证据中登记的限制为准或需补验）、文档（T005–T008 编辑器真实双服务 + T015 列表真实聚合）、资源（T009）、设置/版本（T011）、成员与权限（T012）、概览聚合（T014）。逐项指出证据位置；如某项按 T004 方式记录为 fixture 边界，必须在 Gate 记录中显式接受或列出补充验收项。
2. **block-first、上下文导航、五类 Audience、Locale 与安全冲突语义符合设计**：以 T005–T008 证据与冻结决定对照。
3. **适用加载/空/错/无权、键盘焦点与响应式实测；概览中未开放的后续模块明确标记**：以 T013/T014/T015 证据核对（401/403 分流、未开放模块、`page.keyboard` 与三档溢出实测、90 场景截图）。

## 产出与边界

- 逐条给出 Pass / Fail / 补充验收项，引用具体证据路径（evidence 文件、脚本 PASS 行、审计输出），写入 GATES.md P2-EXIT 的 Evidence Record 与 registry.json 的 `P2-EXIT` 门禁状态。
- 判定只读证据 + 必要的复验命令；**不修改业务代码**；若发现 Fail，只登记缺陷与归属 Issue，不越权修复。
- 完成后只准备下一阶段（Phase 3）的首个交接提示词，不执行 Phase 3 任何任务。变更仅本地，未推送/合并/部署。

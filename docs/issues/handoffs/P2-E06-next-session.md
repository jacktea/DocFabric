# 下一会话提示词 — P2-E06 批次（仅准备，不自动执行）

在 `/Users/xiaogang/github/jacktea/DocFabric` 只执行 **P2-E06 — P2-T023 → P2-T022** 两项。
本提示词在用户授权后执行；一次只完成本批次两项任务，不自动遍历 Backlog，不推送、合并或部署，不调用外部执行模型。
保护全部已有提交、历史证据、契约与 16 份数据库迁移。

## 执行模式（沿用 2026-10-23 用户拍板的调度者模式）

主 agent 只做调度与复验、不写业务代码；每个 Issue 依次：

1. 派一个全新实现的 general-purpose 子 agent（提示词自包含：Issue 文件路径 + 本协议 + 验证命令，不依赖会话记忆）；
2. 调度者亲自抽查（git log、registry 推进、新审计 exit 0、diff 与 Issue 范围对照）；
3. 再派第二个全新上下文的只读评审子 agent（评审 diff/证据并复跑验证命令）；通过后关闭登记。

关闭口径如实写 **Done / self_review_passed（自审（跨上下文），非独立审查）**。缺陷退回实现子 agent 修复，不得带缺陷 Done；遇产品范围冲突按 `AGENTS.md` 记录并暂停受影响实现。执行顺序：先 P2-T023（单处 DOM 修复），后 P2-T022（审阅全文视图）。

## 必须读取与当前基线

1. `AGENTS.md`、`STATUS.md`、`docs/issues/README.md`、`docs/issues/registry.json`。
2. 本批次两个 Issue（根因与行号已写入，按此执行，不重开范围）：`docs/issues/phase-2/P2-T023.md`、`docs/issues/phase-2/P2-T022.md`；批次说明 `docs/issues/phase-2/README.md#p2-e06`。
3. 依赖交付物：`docs/issues/evidence/P2-T008.md`（审阅视图与修订读取）、`docs/issues/evidence/P2-T005.md`（编辑器与修订历史弹窗）；状态基建 `apps/admin-web/src/components/common/`（T013 交付，新页面禁止手写加载/错误/空态/浮层）。
4. 开工现场核对（预期工作区干净，HEAD 为 `9d8e96e` 或其后仅含交接文档的提交）：

```sh
git status --short --branch
git rev-parse HEAD
PATH="$HOME/.go/go1.25.5/bin:$PATH" node docs/issues/evidence/P2-T021-audit.mjs
```

- 机器默认 Go 为 1.26.10，仓库固定 1.25.5——**所有 lint/test 命令必须带 PATH 前缀**，否则 toolchain 检查失败。
- `P2-T021-audit.mjs` 复跑允许的**唯一**失败：本批次登记漂移（`registry.json`、`STATUS.md`、`phase-2/README.md`、新增 `P2-T022.md`/`P2-T023.md` 共 5 文件）；出现其他差异即停。

## 每 Issue 协议

- Registry 生命周期：`Planned → Ready → In Progress`（登记诚实 owner 与实际基线）`→ Review → Done`；`depends_on` 均已满足（T023：P1-EXIT、P2-T008；T022：P1-EXIT、P2-T005、P2-T008）。
- 证据三件套：`docs/issues/evidence/P2-T0xx.md`（叙述）、`-commands.json`（含真实中间失败）、`-audit.mjs`（固定本轮开工基线；逐字节保护全部历史文件；白名单=本项源文件 + 本项 registry 条目 + 本项 Issue/证据文件；Done 生命周期放宽 status/review/owner）。
- 验证命令（每项记录 cwd/命令/退出码，中间失败如实入台账）：
  - `PATH="$HOME/.go/go1.25.5/bin:$PATH" pnpm lint`
  - `pnpm --dir apps/admin-web test`（E05 收官时 178/178，本批次新增后计数顺延）
  - `node scripts/admin-web-screenshots.mjs`（always-capture 前缀改指当前任务；历史 PNG 冻结复用；评审复跑后用 `git checkout --` 恢复证据字节）
  - `node scripts/admin-editor-browser.mjs` 直接运行是 **export-only no-op**——旅程经 `admin-web-screenshots.mjs` 执行，记录时不得声称直接运行。
  - `node scripts/admin-editor-core.mjs` 预期恰失败于第 816 行"Core 无 site 表"断言（与 `0016_sites.sql` 的在案冲突，**不得修改断言**）；真实 Core 相关验收按"未验证（已知冲突）"登记，由契约形状路由仿真 + Authorization 捕获断言覆盖（E05 先例）。
- 提交：每 Issue 两笔本地提交（实现候选 + 关闭登记，`feat(...)`/`docs(issues): close ...`），批次末一笔 STATUS 收官；**仅本地，不 push**。
- 本批次零契约/迁移改动；若实现中发现确需契约变更，停止并报告，不自行扩展。

## Issue 要点（细节以各自 Issue 文件为准）

- **P2-T023**：`RevisionReview.tsx:393-401` 头部返回按钮删除 span 内字面量 `← `（保留 `arrow_back` 图标）；加负断言（按钮 DOM 恰一个箭头、不含 `←` 字面量）；不触碰错误态按钮（:346）与其他页面。
- **P2-T022**：审阅视图加"全文 / 差异"切换（全文模式在同一只读画布渲染目标修订完整 body，复用只读渲染管线，禁止可编辑/自动保存路径）+ `DocumentEditor.tsx:2681-2717` 修订历史弹窗行内"查看全文"入口；断言全文块数==契约修订 body 块数、切换不丢目标修订、修订 #1（无基准）可达；401/403 走共享拒绝态，文案不泄露资源。Non-goals：不做任意双修订互选对比、不做 restore、不改契约。

## 收尾

批次两项 Done 后：更新 `STATUS.md` Current Stage 收官段、`docs/issues/phase-2/README.md#p2-e06` 不变（列表即权威）、registry 两项 Done/self_review_passed；报告结果并仅准备下一候选（`P3-T002`，outline 待细化）的新会话提示词，不自动启动。

## 会话中断恢复（无状态安全）

新会话读 `registry.json`：两项仍 Planned/Ready 即从头按序执行；某项已 Done 则跳过做下一项；某项 In Progress/Review 则盘点其未提交工作（`git status`/`git log`）后按本协议续做或重做，保留并注明前任半成品归属（P2-T021 先例）。

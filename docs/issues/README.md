# DocFabric Local Issues

Created: 2026-10-17

本目录是供不同模型读取的本地 Issue Backlog。它覆盖 Phase 0～8 的主要任务及 Phase 9 的后置 Epic；Phase 0～8 的全部 Issue 与 Gate 已完成，后续扩展批次继续在此登记。不代表已创建 GitHub Issue。

## 入口

- [文档地图](../README.md)：docs 全目录职责、文档生命周期与分层阅读协议；本目录各文件的定位先看它。
- [任务注册表](registry.json)：任务 ID、状态、规格成熟度、依赖、Owner 与文件路径的权威来源。
- [依赖索引](DEPENDENCIES.md)：阶段门禁、当前入口和完整邻接表。
- [设计覆盖](TRACEABILITY.md)：52 个选定原型与 10 项业务规则的任务映射。
- [阶段门禁](GATES.md)：验收责任、证据和退出标准。
- 模型交接与推荐表已归档：[HANDOFF](../history/HANDOFF.md)（P0-T001 首项指令，已执行完毕）、[MODEL-ASSIGNMENTS](../history/MODEL-ASSIGNMENTS.md)（94 项模型推荐，全部任务收口后失效）。新批次的交接提示词放 [handoffs/](handoffs/)，模型选择由用户调度时决定。
- [Issue 模板](ISSUE-TEMPLATE.md)：后续拆分与状态记录格式。
- [执行证据](evidence/README.md)：各 Issue/Gate 的验证证据链及规则。
- [仓库执行规则](../../AGENTS.md)：所有执行模型的共同边界。

## 状态与执行资格

阶段目录按 Phase 0～9 组织；实时状态以注册表为准。Phase 0～8 的全部 Issue（含 post-gate 扩展批次）与 9 个 Gate 均已 Done / self_review_passed；Phase 9 为 Deferred Epic。规格成熟度列保留任务包准备时的历史粒度，仅作背景。

| 阶段目录 | 当前状态 | 任务包期规格粒度 |
|---|---|---|
| [Phase 0](phase-0/README.md) | 21/21 Done + P0-EXIT | execution |
| [Phase 1](phase-1/README.md) | 12/12 Done + P1-EXIT | 详细规格 |
| [Phase 2](phase-2/README.md) | 原批 15/15 + post-gate 批次 P2-E05～E17 全部 Done | outline（批次为 execution） |
| [Phase 3](phase-3/README.md) | 14/14 + P3-E04～E08 Done；P3-E09 执行中（`P3-T032` Done，T033～T036 Planned / 未分配） | outline（批次为 execution） |
| [Phase 4](phase-4/README.md) | 9/9 Done + P4-EXIT | outline（后三项 execution） |
| [Phase 5](phase-5/README.md) | 5/5 Done + P5-EXIT | outline（后为 execution） |
| [Phase 6](phase-6/README.md) | 7/7 Done + P6-EXIT | execution |
| [Phase 7](phase-7/README.md) | 9/9 Done（含 P7-E03）+ P7-EXIT | execution |
| [Phase 8](phase-8/README.md) | 原批 8/8 + `P8-E04`～`P8-E09`（`P8-T009`～`P8-T028` 共 20 项）全部 Done + P8-EXIT | execution |
| [Phase 9](phase-9/README.md) | `P9-E01`（Yjs 协同）维持 Deferred；`P9-E02`～`P9-E06`（`P9-T001`～`P9-T017` AI 能力，17 项）全部 Done | execution（AI）/ Deferred（Yjs） |

| Status | 含义 |
|---|---|
| Planned | 已列入计划，尚未开放执行；可能等待依赖、正式契约或规格复核 |
| Ready | 规格完整、依赖及适用门禁已 Done，已完成开工复核，可领取 |
| In Progress | 已认领并实际实施，有 Owner 与基线 |
| Review | 实现和验证证据已提交，等待复核 |
| Done | 验收与复核已完成，有可定位证据 |
| Blocked | 已尝试执行但遇具体阻塞；记录原因、所需输入及恢复条件 |
| Deferred | 远期范围，不进入当前执行队列 |

规格成熟度与状态分开：`execution` 表示可操作的详细说明，`outline` 表示进入阶段前仍须细化。Phase 0 的 21 项均为 execution，但当前仅 P0-T001 为 Ready；后续项在依赖完成并复核后由执行者更新为 Ready。Phase 1 是较详细的 planned 任务；Phase 2～8 为 outline；Phase 9 仅保留 Deferred Epic。

依赖以 `registry.json` 的 `depends_on` 为准，包含 Issue 或 Gate ID。Epic 是归组，不替代依赖。文档中的链接方便阅读；若生成后依赖有调整，同步注册表、目标 Issue 和依赖索引，不能存在相互冲突的多个状态源。Issue 的 Execution Record 记录证据，不另设一套权威状态。

## 执行流程

1. 阅读目标及所有前置资料，检查依赖 Done 的证据；不要仅凭 ID/状态猜测接口可用。
2. 将 outline 补齐为 execution，记录正式契约、验证命令和适用设计状态。若发生拆分，保留原 ID 作为父任务并添加明确子项，不重用编号。
3. 依赖满足、规格复核完成后标 Ready；认领时登记 Owner 与工作基线，标 In Progress。
4. 完成范围内实现、适当测试、文档和 fixture；将实际结果写入 Execution Record，再标 Review。
5. 审查差异和证据后标 Done；更新当前状态与后续候选任务，为下一条优先候选任务生成 `docs/issues/handoffs/<NEXT-ID>-next-session.md` 与可复制启动提示词，但不自动启动依赖任务。
6. Gate 只有在其任务完成且联合退出标准通过后才可 Done。

## 预期根命令

P0-T002 负责建立根级 `pnpm lint`、`pnpm test`、`pnpm build`、`pnpm validate-contracts`。Go / TS / Migration 等实际子命令由工具链基线与 README 明确记录。P0-T001 在根脚本落地前采用自身的结构/解析检查。任何模型执行时都必须先检查工具与命令是否存在。

后续 Issue 的验证项是应覆盖的场景，不意味着测试文件已存在。选择命令时使用当时真实脚本，并记录 cwd、命令与退出码；不伪造具体测试路径。

## 计划边界

- 设计以最终人工确认章节优先；旧候选 JSON、历史 Pending 或自动评审不重开已拍板事项。
- 初始任务包（2026-10-17 登记）及其后全部 post-gate 批次均已执行收口；本仓库未创建远端 GitHub Issue，任务全程本地登记。后续扩展批次继续在此目录按 Issue 模板登记。
- 完整 V1 发布按 P8-EXIT 汇总覆盖与证据，Phase 4 只形成首个文档闭环；这不新增发布日期或把 Phase 9 纳入 V1。

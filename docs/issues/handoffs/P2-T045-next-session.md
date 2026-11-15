# DocFabric 下一项交接

P2-T045「读者端与 API 定义详情视觉收敛」已完成并本地提交，Phase 2 / P2-E13 的视觉批次到此收束。下一项为 Phase 8 的 P8-T001「负责人、复审日期与过期规则」，当前登记为 Planned / outline；需要单独执行授权，先细化并复核至 Ready，再认领实施。

```text
在 /Users/xiaogang/github/jacktea/DocFabric 继续 P8-T001「负责人、复审日期与过期规则」。当前登记为 Planned / outline，收到单独执行授权后先核对注册表状态、依赖门禁与实际 HEAD，再把规格细化为 execution、登记 Ready 并认领开工。

先读 AGENTS.md、README.md、STATUS.md、PLAN.md 的 Phase 8、docs/issues/README.md、registry.json、phase-8/README.md 和 P8-T001.md；复核 P7-EXIT、P4-EXIT、P2-T045 的 Done 证据（docs/issues/evidence/P2-T044.md、P2-T045.md、P4-EXIT.md），以及最终设计决定、REVIEW-INDEX、STATE-ACCEPTANCE-MATRIX 中内容治理、到期复审、文档编辑与 Publication 的选定原型和附带纠正。

从 codex/phase-7-internal-knowledge-access 的最新本地提交继续；开工时记录实际 HEAD、Owner 与基线，保留既有 .gitignore 修改、未跟踪的 .agents/ 和 logs/，不 reset、覆盖或清理其他任务的工作。范围限 Owner、Review Date、Expiration、Needs Review 与到期检测；健康标记与编校状态、审核修订、当前线上 Publication 各自独立。坏链/依赖检测、治理列表与发起复核、Analytics 和 Phase 9 留给对应 Issue。发现冻结规则或契约冲突时记录具体文件、冲突点与影响，不自行发明产品规则。

在隔离真实 Core（必要时 PostgreSQL/Worker）验证负责人、复审日期、到期边界、归档、历史与 Publication 不变性；涉及 UI 时核对批准样式、加载/空/错、键盘焦点和窄屏。执行仓库实际根命令及适用的 lint/test/build/集成，记录命令、cwd、退出码、失败项与证据路径；截图不能证明权限或发布原子性。

先标 Review，复核范围、差异、验证证据与依赖后才标 Done，注明自审或独立审查，并同步目标 Issue、registry.json、STATUS.md 与适用 ADR/fixture。只提交本 Issue 的本地改动，保持远端、部署与推送状态不变；完成后报告验证、提交、未验证项及再下一项的可复制提示词。
```

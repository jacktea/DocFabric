# P8-EXIT 下一会话提示词

在 `/Users/xiaogang/github/jacktea/DocFabric` 本地只处理 P8-EXIT 联合退出判定。收到单独执行授权后，核对分支 `codex/phase-7-internal-knowledge-access`、实际 HEAD 和暂存区，确认 HEAD 包含 P8-T006 的 Done 交付。预期契约为 OpenAPI 0.57.0 / 171 操作 / 529 cases / 1210 protocol / 44 迁移 / 120 表 / 41 事件来源 / 60 写操作。保留已有 `.gitignore`、`.agents/` 和 `logs/`。

先读 AGENTS、README、STATUS、PLAN Phase 8、本地 Issue 执行约定、registry、GATES 的 P8-EXIT、TRACEABILITY、最终设计决定和状态矩阵。复核 P4/P5/P6/P7-EXIT、P8-T001 至 P8-T006 以及 ADR-044～047，重点读 P8-T006 的总证据、命令台账和逐项缺口。以 Gate 自己的三条标准核对治理与访问分析、52 个模板/10 项规则及跨阶段权限、并发、发布原子性、回滚、可访问性和响应式。区分当前真实复验、历史真实证据和 fixture。复验影响判定的缺口并记录影响范围；若未达到标准，记录具体阻塞与恢复条件。未经授权不扩大为产品改动或 Phase 9。

使用仓库实际命令及隔离环境，记录 cwd、命令、退出码、证据和未验证项。根 lint 的锁文件格式漂移须复查并如实记录。同步 GATES、registry、STATUS 和必要证据，明确标记 Review 后复核；达到退出标准才标 Done，注明自审或独立审查。只本地提交此 Gate 范围改动，交付退出判定、证据和残余事项。无推送、合并、部署或发布授权。

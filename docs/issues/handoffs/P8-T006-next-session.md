# P8-T006 下一会话提示词

在 `/Users/xiaogang/github/jacktea/DocFabric` 本地只处理 P8-T006「治理/分析联调与完整 V1 证据汇总」。当前为 Planned / outline。收到单独执行授权后，先核对实际 HEAD、暂存区和工作树。预期分支为 `codex/phase-7-internal-knowledge-access`，HEAD 包含 P8-T005 的本地交付和 Done 记录，契约基线为 OpenAPI 0.57.0 / 171 操作 / cases 529 / protocol 1210 / 44 迁移 / 120 表 / 41 事件来源 / 60 写操作。保留已有 `.gitignore` 修改、`.agents/` 和 `logs/`。

先读 `AGENTS.md`、`README.md`、`STATUS.md`、`PLAN.md` Phase 8、`docs/issues/README.md`、`registry.json`、`GATES.md`、`TRACEABILITY.md`、Phase 8 `README.md` 和 `P8-T006.md`。核对 P4-EXIT、P5-EXIT、P6-EXIT、P7-EXIT 的 Done 证据，以及 P8-T001 至 P8-T005 的 Issue 与实际验收，重点读取 P8-T003 治理和 P8-T005 Analytics 证据及 ADR-044 至 ADR-047。依据最终冻结决定、原型索引和状态矩阵细化为 execution，登记 Ready 后认领。

在隔离真实 Core/PostgreSQL/Worker/Meili 与 Chromium 上联调治理与访问分析，复核 UTC 分桶、期间访客日、两种比率分母、90 天文本、站点和权限范围、只读不变性及可访问/窄屏。复用 P8-T005 的 `DOCFABRIC_ANALYTICS_BROWSER=1 pnpm core:integration`。逐项为 52 个原型和 10 项冻结规则回填可定位的运行证据，复验适用的权限、并发、发布原子性和回滚；明确列出失败、缺口、未验证及环境限制。本项范围为联调与证据汇总；P8-EXIT 由独立门禁证据和单独授权判定。

运行仓库实际根命令及适用真实集成，记录 cwd、命令、退出码和证据。既有根 lint 的 `pnpm-lock.yaml` 格式漂移按实记录，查验受影响模块的 lint 与 Go vet。更新 Issue、registry 和 STATUS，先标 Review，复核后才标 Done，注明自审或独立审查。只提交本 Issue 本地改动，保持远端和部署状态。完成后给出验证、提交、缺口和下一步可复制提示词，等用户另行启动。

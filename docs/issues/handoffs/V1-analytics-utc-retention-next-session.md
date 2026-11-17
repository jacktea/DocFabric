# V1 发布阻塞 · Analytics 保留期 UTC 日界

```text
在 /Users/xiaogang/github/jacktea/DocFabric，仅在我明确授权后登记并执行单独的本地 Issue「V1 发布阻塞：Analytics 保留期 UTC 日界」。先读 AGENTS.md、README.md、STATUS.md、PLAN.md、docs/issues/README.md、registry.json、Phase 8 Plan、GATES.md、P8-EXIT r2 报告与命令台账，以及 ADR-047、P8-T004/P8-T005 和 P8-T007 的 Issue 与证据。定位 backend/internal/server/zzzzzzzzzzzzzz_analytics_events_integration_test.go 的 search_aggregation_and_retention_boundary，并核对 r2 的 utc-2344 与 utc-0016 原始诊断。

以 codex/phase-7-internal-knowledge-access 最新完整 HEAD 为基线，确认包含 P2-T052 自审、52eb142cc53258e0972c21771c3b970842408616 和 P8-T007 的本地 Done 提交。核对 P8-T004、P8-T005、P8-EXIT 和 P8-T007 的证据，登记正式 ID、Ready、Owner、完整 SHA、已有工作区和暂存差异，保留其他会话的修改。

范围限于 Analytics UTC 日界和保留期测试。用确定性时钟覆盖 cutoff 两侧落在同一 UTC 日、23:44 UTC 与 00:16 UTC 的跨日样本。断言每个实际 UTC 桶、90 天精确清理边界、聚合先于删除及二次执行幂等。只有复验证据证明运行时违反 ADR-047 时才修改相应运行逻辑。Portal 和发布页标识、素材目录原件请求仍各自另行授权。

用固定工具链和隔离真实 PostgreSQL 复跑正式 pnpm core:integration、保留期 CLI 验收 node docs/issues/evidence/P8-T004-retention-check.mjs 及适用的根检查。记录实际候选、cwd、命令、退出码、日志与未覆盖项。先标 Review，再单独自审差异、时间样本和验证证据，同步 Issue Execution Record、registry.json、STATUS.md，仅本地提交，并附下一条需单独授权的提示词。
```

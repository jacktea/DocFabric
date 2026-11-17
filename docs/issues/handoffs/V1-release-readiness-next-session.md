# V1 发布就绪复判下一会话提示词

P2-T052 收尾时注册表无 Ready 或 Planned Issue，9 个阶段 Gate 均已 Done。以下为需另行授权的候选，目标沿用 P8-EXIT 的 V1 发布就绪复判。

```text
在 /Users/xiaogang/github/jacktea/DocFabric 仅执行 P8-EXIT 的 V1 发布就绪复判。以 docs/issues/evidence/P8-EXIT-release-readiness.md 的既有判定为起点，核对当前候选与已知缺口。P8-EXIT 的本地阶段退出结论保持历史证据。

先读 AGENTS.md、README.md、STATUS.md、PLAN.md、docs/issues/README.md、docs/issues/registry.json、docs/issues/GATES.md、docs/issues/phase-8/README.md、docs/issues/evidence/P8-EXIT.md 和 docs/issues/evidence/P8-EXIT-release-commands.json。复核 P5/P6/P7-EXIT（P7 用 r2）、P8-T006、P3-T019 及 docs/issues/evidence/P2-T052.md 的 Done 与自审证据，涉及 Portal 标识和读者指标时核对 ADR-047、P6-T006 与现行 OpenAPI。以 codex/phase-7-internal-knowledge-access 的最新完整 HEAD 为候选，先确认 P2-T052 联合验收和自审提交已进入候选，记录分支、SHA、前置、Owner 与已有工作区差异。用独立 detached worktree 验证干净候选。

范围为复判与证据。按实际 CI 顺序冻结安装和运行根检查，复验已登记的锁文件格式、根 TypeScript、干净安装构建/测试顺序、Analytics UTC 日界、Portal 公开制品标识和素材目录原件请求。按历史命令台账运行适用的真实 Core、PostgreSQL、Worker 和 Chromium 旅程。记录每个缺口的当前结论、恢复条件、命令、cwd、退出码、候选 SHA 与证据路径。历史 fixture、目标 IdP、非 Chromium、读屏、生产 TLS/反代/CDN 等按实际证据范围记录。产品修复各自另立任务并授权。

先登记 Review。单独自审差异、依赖和证据后更新本次发布复核及相应状态，明确候选是否就绪和残余条件。仅本地提交复核证据与状态记录。交接下一项需单独授权的任务，附可复制提示词。
```

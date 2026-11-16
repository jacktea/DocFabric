# 下一会话提示词（复制使用）

```text
在 /Users/xiaogang/github/jacktea/DocFabric 仅执行 P2-T050「空间元数据正式契约与持久化」。不要自动执行后续 Issue。
先读 AGENTS.md、README.md、STATUS.md、PLAN.md、docs/issues/README.md、registry.json、phase-2/README.md、phase-2/P2-T050.md、settings-completion-plan.md、docs/design/space-organization-settings-spec.md、最终 decisions、REVIEW-INDEX、STATE-ACCEPTANCE-MATRIX，以及 ADR-010/011/039/050、api/openapi.yaml、api/PROTOCOL.md、现有 migrations/events。
Git 规划参考基线为 codex/phase-7-internal-knowledge-access@00da7b8d966c233741f255d2910ec04e30766af4；规划提交在其后，先查当前 HEAD/状态。保留已有 STATUS、状态矩阵、DEPENDENCIES、TRACEABILITY 及文档链接规划/证据/交接等修改，不 reset 或混入自己的提交。
复核 P2-EXIT、P1-T002、P7-T001、P2-T046 的 Done 证据及当前正式合同，检查 ADR-050 提案与冻结规则一致后才 Planned→Ready→In Progress，登记 Owner/实际基线；若发现规则冲突记录并暂停受影响实现。
只交付 Space metadata 的正式 schema/codegen/fixtures、forward migration、真实 API 和合法候选查询；不提前实现空间 UI、组织资料或组织设置。不绕过当前 name-only 契约。slug 项目内唯一且创建后不可改；负责人/团队仅维护元数据，不授予权限；默认值不追写旧文档/Publication。按 Spec 处理 ETag、幂等、归档、撤权和存量升级。
按 Issue 运行实际合同/生成物/根检查、数据库与 Core integration，记录 cwd、命令、退出码、证据、失败项和兼容限制。满足 S01–S05 服务端验收后标 Review，单独自审范围/差异/证据，明确非独立审查，才标 Done。
同步 Issue Execution Record、registry、STATUS、ADR，完成本地提交，不 push/merge/deploy。结束提供可复制的下一会话提示词（P2-T051），包含目标、必读、Git 基线、边界、依赖、验收/自审和本地提交要求；不要自动开始下一项。
```

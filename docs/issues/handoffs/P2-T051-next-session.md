# P2-T051 下一会话提示词

```text
在 /Users/xiaogang/github/jacktea/DocFabric 仅执行 P2-T051「空间表单与新建文档默认值接入」。

先读 AGENTS.md、README.md、STATUS.md、PLAN.md、docs/issues/README.md、docs/issues/registry.json、docs/issues/phase-2/README.md、P2-T051.md、P2-T050.md 及证据、docs/issues/settings-completion-plan.md、docs/design/space-organization-settings-spec.md、最终 decisions、REVIEW-INDEX、STATE-ACCEPTANCE-MATRIX、相关空间与文档创建原型及纠正、ADR-010/011/039/042/050、OpenAPI 0.65.0、api/PROTOCOL.md、生成的 Space/CreateSpace/UpdateSpace 和 listSpaceOwnerCandidates 合同。

在 codex/phase-7-internal-knowledge-access 核对当前 HEAD、工作区、P2-T050 Done / self_review_passed 与实际迁移 0047。P2-T050 实施候选为 585fc48870b9ac78466a957345a097669e2bd4f8，以包含本交接的当前 HEAD 为开工基线，登记完整 SHA 和 Owner，再按 Planned → Ready → In Progress 认领。保留已有 STATUS、状态矩阵、DEPENDENCIES、TRACEABILITY 和文档链接规划修改。复核依赖和冻结规则，发现冲突就记录并暂停受影响部分。

接通真实空间创建及设置、所有新建 Document 入口和合法维护人/团队候选。slug 创建后只读。负责人失效时保留关联并用候选查询确认可用性。保持 If-Match/412 显式冲突处理，并给改变后的创建请求使用新幂等键。文档新建先读 Space 设置，显式输入优先，null 语言跟随 Project，切换 Space 只更新未编辑默认值并防止旧异步响应覆盖。显式提交 audience/locale，保留 Project 产品版本默认和同 Space Collection 规则。沿用控制台主题和已批准布局。范围止于 P2-T051，组织资料、组织设置、联合验收和下一 Issue 均留待各自授权。

用真实 Core/PostgreSQL 和浏览器验证 S01–S05、U01–U02，覆盖全部创建入口、权限、竞态、错误恢复、键盘焦点、响应式和现有内容/Publication 不变。运行 Issue 规定的实际合同、生成和根检查，记录 cwd、命令、退出码、候选 SHA、证据及限制。实现后先 Review，再单独自审范围、差异、依赖及证据，通过后标 Done / self_review_passed，明确自审性质。同步 Execution Record、registry、STATUS，本地提交。不要 push、merge、deploy 或自动开始后续 Issue。结束提供可复制的下一会话提示词。
```

# P7-T010 下一会话提示词

```text
在 /Users/xiaogang/github/jacktea/DocFabric 仅执行 P7-T010「组织基本资料正式契约与持久化」。

先读 AGENTS.md、README.md、STATUS.md、PLAN.md、docs/issues/README.md、docs/issues/registry.json、docs/issues/phase-7/README.md、docs/issues/phase-7/P7-T010.md、docs/issues/settings-completion-plan.md、docs/design/space-organization-settings-spec.md、最终 decisions、REVIEW-INDEX、STATE-ACCEPTANCE-MATRIX、ADR-010/039/042/050、现行 api/openapi.yaml、api/PROTOCOL.md 和迁移/会话合同。核对 P7-EXIT、P7-T009、P2-T046 的 Done 证据及适用门禁，同时查阅 P2-T050/P2-T051 证据了解已交付空间边界。

在 codex/phase-7-internal-knowledge-access 复核最新 HEAD、工作区、P2-T051 的本地交付及实际 OpenAPI/迁移基线。以读到并核实的当前 HEAD 为基线，登记完整 SHA 与 Owner。只有目标获得本会话授权、依赖证据齐备且规格符合冻结决定时，按 Planned → Ready → In Progress 认领。保留他人已有 STATUS、状态矩阵、DEPENDENCIES、TRACEABILITY 及文档链接规划修改。发现规则冲突时记录具体位置及影响，暂停受影响部分。

范围为 Organization 基本资料 GET/PATCH、持久化和迁移、强 ETag/If-Match、组织管理员写权限、会话名称重新读取、审计/事件、正式 OpenAPI/生成物与 fixture。依 ADR-050 和补充设计复核名称、纯文本描述、跨组织同形 404、事务及兼容语义。维持现有身份权限和发布边界。组织设置 UI、联合验收、组织删除/账单/SCIM 和后续 Issue 留待各自授权。

用真实 Core/PostgreSQL 验证 O02/O03 的 API 部分，包括组织管理员与项目管理员的区别、跨组织与撤权、并发冲突、no-op/事务回滚、空库及存量升级、会话显示名重新读取与既有内容和 Publication 持久性。按 Issue 执行合同、生成、根检查、迁移及 Core 集成，记录 cwd、命令、退出码、候选 SHA、证据和失败/限制。

先标 Review，再单独复核范围、候选差异、依赖、兼容性及证据。通过后标 Done / self_review_passed 并明确为自审。同步 Execution Record、registry、STATUS、ADR/fixture，本地提交。不要 push、merge、deploy 或自动开始后续 Issue。结束提供可复制的 P7-T011 下一会话提示词。
```

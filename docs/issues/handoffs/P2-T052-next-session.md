# P2-T052 下一会话提示词

```text
在 /Users/xiaogang/github/jacktea/DocFabric 仅执行 P2-T052「空间与组织设置联合验收」。

先读 AGENTS.md、README.md、STATUS.md、PLAN.md、docs/issues/README.md、docs/issues/registry.json、docs/issues/phase-2/README.md、docs/issues/phase-2/P2-T052.md、docs/issues/phase-7/README.md、docs/issues/settings-completion-plan.md、docs/design/space-organization-settings-spec.md、最终人工冻结决定、REVIEW-INDEX、STATE-ACCEPTANCE-MATRIX、ADR-010/011/039/042/043/050、api/openapi.yaml 和 api/PROTOCOL.md。复核 P2-T050、P2-T051、P7-T010、P7-T011 的 Issue、证据与命令台账，以及 P2-EXIT、P7-EXIT r2 的适用证据。

在 codex/phase-7-internal-knowledge-access 检查 git status 与最新完整 HEAD，确认 P2-T051 实施候选 0779c6d、本地自审交付 bf827cb，和 P7-T011 实施候选 2c201d4212053a8fe4dd177b1a13c5325e7135c0及后续本地自审交付均已进入当前基线。复核实际 OpenAPI 0.66.0 / 175 操作及 0048 / 127 表。本会话有明确授权且依赖与门禁满足后才按 Planned → Ready → In Progress 认领，登记 Owner 和完整基线。保留其他会话已有 STATUS、状态矩阵、DEPENDENCIES、TRACEABILITY 和文档链接规划改动。遇冻结冲突记录并暂停受影响工作。

用真实 Core、PostgreSQL、Worker 和 Chromium 完整复跑 S01–S05/O01–O03/U01–U02。分别运行 scripts/admin-search-query-core.mjs --space-settings 和 --organization-settings，按 P2-T052 补齐联合证据。覆盖管理员与成员四角色、组织和 Project 角色隔离、资料保存与强 ETag、默认值继承与显式覆盖、既有内容及实际 Active Publication 对照、归档/撤权、四个组织入口、跨组织草稿隔离、并发与失败路径、响应式和键盘。组织切换经项目中心。对照批准 Shell 与补充设计；截图只用于视觉，ACL、持久化与发布以真实服务证据判定。范围内可修复联合验收发现的缺口。组织删除/账单/SCIM、空间恢复/迁移、发布语义和其他模块留待对应授权。

运行 Issue 规定的合同、生成、根检查和真实服务/浏览器命令，记录 cwd、命令、退出码、候选 SHA、证据与限制。现场复判既有根 lint、根 TypeScript 与 Analytics UTC 日界附近的 Core 集成失败。仅在实际通过后按 Review → 单独自审 → Done / self_review_passed 交付。同步 Execution Record、registry、STATUS、证据和状态矩阵中 P2-T052 相关段落。仅本地提交，结束提供下一会话提示词或说明可执行候选；本轮联合验收不给出 V1 发布批准。
```

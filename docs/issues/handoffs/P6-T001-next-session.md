# 下一会话提示词 — P6-T001 规格准备

在 `/Users/xiaogang/github/jacktea/DocFabric`，经用户授权后，仅处理 **P6-T001 — API Definition 版本与修订模型**。当前注册表中该项为 `Planned / outline`。本提示词先用于规格准备和准入复核。实现需要该项成为 Ready，并取得对应授权。

## 必须读取

- `AGENTS.md`、`README.md`、`STATUS.md`、`PLAN.md` 的 Phase 6、`docs/issues/README.md`、`registry.json`、`DEPENDENCIES.md`、`phase-6/README.md`、`phase-6/P6-T001.md` 与相关 `GATES.md` 证据。
- P6-T001 注册依赖为 **P4-EXIT**。复核 `docs/issues/evidence/P4-EXIT.md` 和 P5-EXIT 的交接证据，确认当前集成基线及其边界。
- 冻结设计决定、`REVIEW-INDEX.md`、`STATE-ACCEPTANCE-MATRIX.md` 及 API 定义管理 `a44b3ca3da2b470d8d19ba12cbac5ab9`、修订与验证 `af237d437d9c4e8eab235e17cafc5371` 的选定稿和修正。
- ADR-003、008、022、028、030 与当前实际存在的 OpenAPI、协议/事件、迁移、Publication V1 与搜索投影合同。核实 API 扩展入口及尚待交付的合同。

## Git 基线与范围

- 运行 `git status --short --branch`、`git rev-parse HEAD`、`git log -3 --oneline`。P5-EXIT 的现场 HEAD 是 `e9c1193b608a81be54affeaeab491232c09249a9`，分支 `codex/phase-5-faq`，P5-T004/T005 和 Gate 证据仍有未提交交付。先核对实际集成基线并保留全部既有修改。按已授权的工作区/分支继续。新分支使用 `codex/` 前缀，基线须包含相应前置交付。
- 只细化 Project 级 `ApiDefinitionVersion`、不可变 `DefinitionRevision`、验证结果和产品版本映射。验收须分别证明 API 版本、Definition Revision、产品版本、Document Revision、Publication 的 identity 与生命周期独立，API 无文档式提审状态机。
- 将 P6-T002 的导入/校验流程及后续管理 UI、契约阅读、发布、门户、搜索保留给各自 Issue。禁止以临时私有格式替代正式契约。保持 FAQ/文档与当前 Publication 的冻结行为。

## 验收、复核与提交

- 基于实际存在的契约，写明落点、依赖、验收场景和命令。覆盖跨 Project 权限、不可变性、产品版本映射、失败路径和旧 Publication 的隔离。适用 UI 状态按批准原型和状态矩阵验收。
- 记录实际 cwd、命令、退出码、证据路径与未验证项。若规格完成且前置门禁满足，经规格自审后按流程登记 Ready。获得实现授权后另行认领并登记 Owner 与 HEAD。实现完成先标 Review，复核差异、合同、验证及依赖后才标 Done，注明自审或独立审查。
- 同步目标 Issue、注册表和 STATUS。若获本地提交授权，只提交本任务交付和证据，核对暂存范围并记录 commit SHA。此前的未提交交付须经单独授权纳入提交。无需启动后续 Issue，下一项只交接提示词。

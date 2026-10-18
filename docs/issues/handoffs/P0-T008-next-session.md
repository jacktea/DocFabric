# 下一会话提示词 — P0-T008（只准备，不执行）

在 `/Users/xiaogang/github/jacktea/DocFabric` 执行本地 Issue **P0-T008（Publication
Fixture）**，仅完成这一项。先核对实际 registry/依赖/PHASE-0 推荐顺序和本次明确授权，
不把候选当认领，不自动遍历 Backlog。T007 完成后预期依赖候选为 T008/T009/T016；
Publication 线 T007 → T008 优先。若实际状态变化，按真实资格及推荐顺序复核重选。

先读 AGENTS.md、README.md、STATUS.md、PLAN.md、docs/issues/README.md、registry.json、
目标 P0-T008、PHASE-0、ADR 索引与八份正文（尤其 001/003/004/007/008）、
最终设计决定 2026-10-17 冻结章节、选定原型及附带纠正、状态矩阵和适用页面。
冻结设计无需重等批准。必读 T004/T005/T006/T007 Issue、evidence、commands、audit，
包括 T005-review-fixes 及其 commands，不能只用 T005 初次自审结论。
读 toolchain、正式 KDoc Schema/README/MIGRATION/examples/49 条 fixtures/三份诊断
回归/23 条 migration 用例、现有 TS/Go validator/migration/两个 matrix CLI 及全部
工具脚本/测试。T007 必读 packages/publication-schema/README.md、schema.json、
examples 四例、scripts/publication-contract.mjs 及测试、ADR-003 的 V1 边界。

沿用授权分支 `codex/p0-t001-workspace`。T007 前置干净基线：
`4ed9d78859737fd427b6505909869730db2b5562`（T006）。最新 T007 提交用：

```sh
git log -1 --format='%H %s' -- docs/issues/handoffs/P0-T008-next-session.md
git status --short --branch
git rev-parse HEAD
```

提交自身 SHA 不写入同一提交；精确交付值另见上轮最终回复。新会话登记真实 cwd、
分支/HEAD/状态，保留后来修改，不 reset/覆盖/清理他人工作。提交后可复跑
`node docs/issues/evidence/P0-T007-audit.mjs`，其固定 T007 前置基线，保护旧 KDoc、
迁移和历史证据，检查其他 93 Issue/9 Gate/Epic 不变。不要把旧 T003～T006 审计
“其他 Issue 不变”当成后续全局回归，不改旧审计。T008 建立自己的固定实际基线审计。

T008 唯一实际依赖列表以 registry 为准，预期 [P0-T005, P0-T007]，必须读交付与
验证证据确认均 Done，再 Planned → Ready → In Progress，记录 Owner、模型、
cwd 与基线。T001/002 同模型自审 Done，T003/004 后经 Gemini 4 Argon (High)
独立复核；T005 修正、T006、T007 为**自审，非独立审查**。核对最终 registry/
证据，不把交接说明替代验证，P0-EXIT 未放行。

范围：按 PHASE-0/T008 交付可供 Renderer 独立开发的 AirPLM 完整 Publication
fixture，至少 Getting Started、用户指南、创建用户文章、Callout/Steps/Image/
Related Document、基础 Theme Token、Navigation Tree、精确 Snippet/Asset 及
AltText 覆写、Locale 正常/缺失隐藏/显式回退与预期解析结果。沿用正式 T007 合同，
不能建私有格式或把 T007 最小例子冒充完整 fixture。资源路径/摘要若需要真实消费，
交付匹配字节并验证，不能沿用 T007 说明用摘要冒充真实制品。

保留 KDoc 正式 30 节点/7 Marks、49 条 TS/Go fixture 与精确诊断（~0/~1 转义，
数字 token 无精度损失比较、同值原 UTF-8 token、其他 UTF-8、短前缀优先）及三份
回归；保留 current=1 migration、合法 V1 独立无损复制/失败 null/输入不变、
23 条共享完整输出一致、原 49 条保护与幂等/隔离。保留真实 `go build ./...`、
精确依赖/lockfile、checkJs/noEmit 和工具发现。Publication 新 fixture 必须扩展
真实 validate-contracts 覆盖，不能豁免 unowned/缺输入/错误预期检查。当前 Publication
只有 Node 离线检查，若新增双端共用行为，需共享用例/完整输出一致，不单端加规则。

固定 Document/Snippet 精确已批准修订、Asset 版本与有效 AltText、独立 API Definition
Revision；FAQ/API 为 Project 来源，Space 仅贡献 Document；不混 WorkingCopy/latest。
Locale target/actual/fallback 与告警隐藏保持一致；Audience 与 access 分开，公开非
Public 的管理员风险确认留 Phase 3。Manifest 不包含构建状态/active 指针/自动激活
意图，固定包与候选/历史/Active 分离，Renderer 不访问 Core 数据库。全部冻结语义
继续遵循 AGENTS/最终决定，发现真实合同冲突记录文件/冲突/影响，暂停受影响部分，
不自行造产品规则。

非目标：真实构建/激活/回滚、FAQ/API 完整业务、数据库 Migration/服务器、授权/
批准/归属/原子性集成验收、UI 实现、AI/实时协同、其他 Ticket 或 P0-EXIT。
本地明确单项授权，无 push/发布/部署/远程 Issue/外部执行模型。

执行 Issue/PHASE-0 全部验收及适用根 toolchain:check/lint/test/真实 build/
validate-contracts；T007 实际根结果见其 commands（不要凭本提示词声称通过）。
完整记录 cwd、命令、根退出码、结果、失败/未验证与证据；不可用如实未验证。
实现验证后先 Review，再单独复核全部差异含新文件、范围、验收、前置证据、
registry/STATUS/ADR/Contract 一致；同一模型标“自审，非独立审查”，通过才 Done。
同步目标 Issue、registry、STATUS 与必要 ADR/Contract/fixture，Gate 不自动放行。
最后创建本地 Git 提交，报告精确 SHA/分支/工作区状态/验证限制，并按真实依赖和
推荐顺序把下一任务新会话提示词写仓库文件，含可复现提交定位；仅准备，不执行。

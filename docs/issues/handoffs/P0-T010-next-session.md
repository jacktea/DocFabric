# 下一会话提示词 — P0-T010（只准备，不执行）

在 `/Users/xiaogang/github/jacktea/DocFabric` 执行本地 Issue **P0-T010（统一错误与并发协议）**，
仅完成这一项；本文件只准备，不执行。新会话先确认明确单项授权，核对实际 registry、
依赖与 PHASE-0 推荐顺序；T009 Done 后预期候选 T010/T016/T017，优先 OpenAPI 线
T010。候选不是认领，状态变化时复核执行资格与顺序。

先读 AGENTS.md、README.md、STATUS.md、PLAN.md、docs/issues/README.md、registry、
P0-T010、PHASE-0 全部相关验收、ADR 索引及八份正文（尤其 001/002/004/006/008）、
2026-10-17 最终冻结章节、REVIEW-INDEX/附带纠正、状态矩阵和文档/编校/冲突/
Project/Space 适用页面。设计前置已满足，无需重等审批。

沿用 `codex/p0-t001-workspace`。T009 实际前置干净基线为
`26a3368b1429db87e1227c3e5c69f50728eab23f`（T008），T009 交付提交可复现定位：

```sh
git log -1 --format='%H %s' -- docs/issues/handoffs/P0-T010-next-session.md
git status --short --branch
git rev-parse HEAD
```

提交自身 SHA 不写入同一提交；精确交付值见该轮最终回复。登记实际 cwd、分支/HEAD/
状态，保留后续修改，不 reset/覆盖/清理他人工作。可先复跑
`node docs/issues/evidence/P0-T009-audit.mjs`；它固定 T009 实际前置，保护 KDoc/
迁移/Publication/历史证据并检查其他 93 Issue/9 Gate/32 Epic 不变。后续为 T010
另建固定实际基线审计，不修改旧审计，也不把其“其他 Issue 不变”当作全局回归。

T010 实际依赖以 registry 为准，预期 `[P0-T009]`。必读 T009 Issue、evidence、
commands、audit 与真实 `api/openapi.yaml`、`api/README.md`、56 条 fixtures、
`scripts/openapi-contract.mjs`/测试、toolchain 接入及精确 lockfile。首批 15 操作是
父计划 14 操作加 T009 会话明确授权的 Document PATCH（membership 更新）；不得遗漏
Project GET/PATCH、Space GET/POST、两种文档列表、唯一 Space 创建、Document GET/PATCH、
WorkingCopy GET/PUT 和 Revision POST/GET。

读 T003/004 交付及后续 Gemini 4 Argon (High) 独立复核；T005 review-fixes/commands、
T006/T007/T008 的真实交付/证据/commands/audit。T001/002 为同模型自审，T005 修正与
T006/T007/T008/T009 为**自审，非独立审查**。核对依赖 Done、规格/阶段前置后才
Planned → Ready → In Progress，登记 Owner、模型、cwd、基线。P0-EXIT 未放行。

读取正式 KDoc Schema/README/MIGRATION/examples、49 条 fixtures/三份诊断回归、
23 条迁移用例、TS/Go validator/migration 与两个 matrix CLI、全部工具脚本/测试、
Publication Schema/README/T007 四例、T008 AirPLM 三包/expected/cases/真实素材/API
占位字节与检查器。保留它们的精确诊断排序、无损独立复制、失败 null、输入不变、
完整输出/幂等隔离及真实资源摘要；旧证据逐字节保留。

范围严格按 T010：application/problem+json、ETag/If-Match、409 DOCUMENT_CONFLICT、
Cursor pagination、Idempotency-Key，更新正式 OpenAPI、协议说明及冲突/错误 fixture，
真实接入验证。T009 的 expectedWorkingCopyVersion/workingCopyVersion 与
expectedApprovedRevision/approvedRevision 是初始语义承接，必须形成唯一一致的 HTTP
并发映射，避免两个互相独立的写锁协议；批准基准不能替代 WorkingCopy 并发基准。
补 metadata PATCH 并发、列表 Cursor 完整性、POST 幂等边界、权限/归档/冲突失败
分流与不泄露受限对象的 masking。失败时保留输入，仅同 Document/Locale/批准基准
可比较；最新 WorkingCopy 与精确批准基准只能在授权后返回。新 Branch、自动创建
Revision、静默覆盖、差异 UI、真实服务、T011 codegen 均不在范围。

T010 后必须复验 T009 路由、模型引用与全部请求响应示例。Document 唯一 Space，
membership 同 Space/identity、Primary 可空且最多一个；WorkingCopy 保存不产生
Revision；提审固定精确 Revision，批准不发布。FAQ/API 为 Project 独立来源，
API DefinitionRevision 独立；Audience 与 access 分离；Renderer 不访问 Core DB。
不混 WorkingCopy/latest、Active 指针、自动激活意图。Locale/产品适用版本/归档冻结
和四类默认角色遵守冻结规则，不自行发明动作矩阵或产品政策。若正式合同冲突，记录
文件/冲突/影响，暂停受影响部分。

新增依赖精确固定；保持 checkJs/noEmit、真实 go build、源码发现及缺输入/unowned/
错误预期防护。若新增双端共用行为，用共享用例比较完整输出。执行 T010/PHASE-0
验收与根 toolchain:check/lint/test/build/validate-contracts，记录实际 cwd、命令、
根退出码、失败/未验证项；前轮通过不能代替本次运行。

实现后先 Review，再单独复核全部差异含新文件、范围、前置证据、验收与 registry/
STATUS/ADR/Contract 一致性；无第二执行者时注明自审，非独立审查，通过才 Done。
同步本项状态与证据，Gate 不自动放行。最后创建本地 Git 提交，报告精确 SHA、分支、
工作区与限制，并依实际依赖/推荐顺序准备下一任务提示词（含可复现提交定位），只准备
不执行。无 push/发布/部署/远程 Issue/外部执行模型授权。

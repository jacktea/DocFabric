# 下一会话提示词 — P0-T009（只准备，不执行）

在 `/Users/xiaogang/github/jacktea/DocFabric` 执行本地 Issue **P0-T009（创建
api/openapi.yaml）**，仅完成这一项。先核对实际 registry、依赖与 PHASE-0 推荐顺序，
并确认新会话的明确授权。T008 完成后预期依赖候选为 T009/T016/T017；按推荐顺序
优先 OpenAPI 线 T009。候选不等于认领；若真实状态变化，复核资格及顺序再选择。

先读 AGENTS.md、README.md、STATUS.md、PLAN.md、docs/issues/README.md、registry、
P0-T009、PHASE-0 全部相关验收、ADR 索引及八份正文（尤其 001/002/004/006/008），
最终设计决定 2026-10-17 冻结章节、选定原型与附带纠正、状态矩阵和文档/编校/冲突/
Project/Space 适用页面。冻结设计前置满足，无需重等审批。

沿用授权分支 `codex/p0-t001-workspace`。T008 前置干净基线为
`a6c51527484f1f561491376ffc97a6626db43f0f`（T007）。最新 T008 交付提交可复现定位：

```sh
git log -1 --format='%H %s' -- docs/issues/handoffs/P0-T009-next-session.md
git status --short --branch
git rev-parse HEAD
```

提交自身 SHA 不写入同一提交；精确交付值见该轮最终回复。新会话登记实际 cwd、
分支/HEAD/状态，保留后来修改，不 reset/覆盖/清理他人工作。可先复跑
`node docs/issues/evidence/P0-T008-audit.mjs`，其固定 T008 实际前置基线并保护旧
KDoc/迁移/Publication 合同/历史证据，检查其他 93 Issue/9 Gate/Epic 不变。
后续不要把旧 T003～T008 的“其他 Issue 不变”审计当作新会话全局回归，也不改旧审计；
为 T009 建立自己的固定实际基线审计。

T009 实际依赖以 registry 为准，预期 `[P0-T003, P0-T004]`。必读其 Issue、evidence、
commands、audit 与真实交付；T003/004 后经 Gemini 4 Argon (High) 独立复核。
同时读取 T005（尤其 review-fixes 及 commands）、T006、T007、T008 交付/证据/
commands/audit，避免只依据初次自审或交接文字。T001/002 为同模型自审；T005 修正、
T006/T007/T008 为**自审，非独立审查**。确认依赖 Done 与规格/阶段前置后，才按
Planned → Ready → In Progress 登记 Owner、模型、cwd 与基线。P0-EXIT 未放行。

必读 toolchain、KDoc 正式 Schema/README/MIGRATION/examples、49 条 fixtures、三份
诊断回归、23 条 migration 用例，现有 TS/Go validator/migration、两个 matrix CLI 及
全部工具脚本/测试。读取 Publication Schema/README、T007 四例/Node 校验与测试、
T008 AirPLM 三包/expected/cases/真实素材/API 占位字节与检查器/测试。

范围严格按 P0-T009 与 PHASE-0 交付正式 `api/openapi.yaml`、请求响应/授权与状态说明、
必要 fixture，以及根 validate-contracts 的真实验证覆盖。不得建临时私有格式或以
占位脚本通过。API 首批路由需完整对照父计划：Project 列表/创建/更新，Project 下
Space 列表/创建，Project 文档聚合列表，Space 下创建 Document，Document 详情/
更新，WorkingCopy `/draft` 的 GET/PUT，以及 Revision 的 POST/GET。

明确 Document 唯一 Space；Collection membership 同 Space、同 identity，Primary
可空且最多一个。WorkingCopy 保存不产生 Revision；提交固定精确 Revision，批准
不发布；`/draft` 只是路径，不发明 Draft/Branch 实体。Locale、适用产品版本、授权
上下文、无权限/归档写入拒绝应可表达，不声称计划接口已可调用。保留保存冲突输入
与精确批准基准；T010 负责统一错误/并发协议，T009 应记录承接点并在 T010 后复验，
不要提前执行 T010/T011、服务端业务或 codegen spike。

保留 KDoc 30 节点/7 Marks、49 条 TS/Go 精确诊断（~0/~1、数字 token 无精度损失、
同值原 UTF-8 token、其余 UTF-8、短前缀优先）；current=1 migration 的合法 V1
独立无损复制/失败 null/输入不变/23 条共享完整输出/幂等隔离。保留 T007 正式
Publication 合同与四例，及 T008 三份完整 Manifest、预期导航/告警/固定依赖与
真实资源摘要。API Definition Revision 独立；FAQ/API 为 Project 来源，Space 仅
贡献 Document；Audience 与 access 分离；不混 WorkingCopy/latest、Active 指针或
自动激活意图。Renderer 不访问 Core 数据库。

保留真实 go build、精确依赖/lockfile、checkJs/noEmit、源码发现与缺输入/unowned/
错误预期防护；新增 OpenAPI 必须接入真实 validator，新增依赖精确固定。若引入
双端共用行为，交付共享用例并比较完整输出，不单端加规则。真实契约冲突需记录
文件、冲突和影响，暂停受影响部分，不自行发明产品规则。

执行 Issue/PHASE-0 验收及根 toolchain:check/lint/test/真实 build/validate-contracts。
记录实际 cwd、命令、根退出码、结果、失败/未验证项与证据。T008 根检查通过的
依据是其 commands，不能凭提示词声称本次也通过。实现后先 Review，再单独复核
全部差异含新文件、范围、验收、前置证据、registry/STATUS/ADR/Contract 一致性。
无第二执行者时明确“自审，非独立审查”，通过后才 Done；同步 Issue、registry、
STATUS 及必要 Contract/fixture/ADR。Gate 不自动放行。

最后创建本地 Git 提交，报告精确 SHA、分支、工作区状态与验证限制，并依真实依赖/
推荐顺序把下一任务提示词写入仓库，含可复现提交定位；只准备，不执行下一项。
本地明确单项授权，无 push/发布/部署/远程 Issue/外部执行模型。非目标包括完整
API 端点业务、数据库 Migration/服务器、真实授权/批准/发布原子性、完整搜索/
FAQ/API/Site 业务、UI、AI/实时协作、其他 Ticket 或 P0-EXIT。

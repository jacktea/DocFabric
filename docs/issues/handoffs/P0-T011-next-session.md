# 下一会话提示词 — P0-T011（只准备，不执行）

在 `/Users/xiaogang/github/jacktea/DocFabric` 执行本地 Issue **P0-T011
（Client/Server Codegen Spike）**，仅此一项；本文件只准备，不执行。新会话确认
明确单项授权，再核对实际 registry、依赖与 PHASE-0 推荐顺序。T010 Done 后依赖
候选为 T011/T012/T016/T017，优先完成 OpenAPI 线 T011。候选不是认领，不自动启动。

先读 AGENTS.md、README.md、STATUS.md、PLAN.md、docs/issues/README.md、registry、
P0-T011、PHASE-0 全部相关验收、ADR 索引与八份正文、最终冻结章节、REVIEW-INDEX/
纠正、状态矩阵及适用设计页面。设计前置已满足，无需重等审批。依赖以 registry
为准，预期 `[P0-T010]`；核对 Done 证据后才 Planned → Ready → In Progress，
登记 Owner/model、实际 cwd、分支/HEAD/状态。沿用 `codex/p0-t001-workspace`。

T010 实际前置为干净的 `99ce1c311888bae1c9da0497c192e62dbac9b2fb`（T009）。
T010 交付提交可复现定位（自身 SHA 不写入同一提交；精确值见最终回复）：

```sh
git log -1 --format='%H %s' -- docs/issues/handoffs/P0-T011-next-session.md
git status --short --branch
git rev-parse HEAD
node docs/issues/evidence/P0-T010-audit.mjs
```

该审计固定实际前置，保护全部历史非本项文件与其他 93 Issue/9 Gate/32 Epic；
只在 T011 变更前复跑，不把它的“其他 Issue 不变”当成全局回归。T011 另建自己的
固定实际基线审计；不修改旧审计/commands/evidence，不 reset/覆盖/清理后续工作。

必读 T009/T010 Issue、evidence、commands、audit，真实 api/openapi.yaml（0.2.0）、
api/README.md、api/PROTOCOL.md、原 56 条迁移后 fixture、新 140 个协议交换与
22 个序列、scripts/openapi-contract.mjs / api-protocol.mjs 及测试、toolchain、
精确 package/lockfile。核对全部 15 操作（含 Document membership PATCH）、正式
KDoc 外部引用、错误媒体类型/强 ETag/请求头、nullable union 与分页/幂等边界。

T010：PUT draft 的 If-Match 唯一替代原 expectedWorkingCopyVersion 正文；ETag
精确引用同一 workingCopyVersion。POST Revision 的 expectedWorkingCopyVersion
仍是同一未加引号 draft token，不对 Revision collection 错用 draft If-Match。
expectedApprovedRevision 只用于比较；HTTP 条件失败为 412，批准/精确保存版本
业务冲突为 409 DOCUMENT_CONFLICT。缺 If-Match 428；未授权/不可见/归档分别
403/404/409，先权限 masking 再冲突，不能泄露最新 WorkingCopy 或精确批准基准。
Cursor 是权限绑定快照遍历；四类 POST 幂等键有 24 小时成功重放和当前授权重验。
生成器不兼容时记录真实报错与取舍，不削弱这些合同来迁就生成器。

读取 T003/004 及后续 Gemini 4 Argon (High) 独立复核；T005 review-fixes、
T006/007/008/009/010 交付与证据。T001/002、T005 修正与 T006～010 为自审，非独立
审查。保留 KDoc Schema/README/MIGRATION/examples、49 条 fixture/三份诊断回归、
23 条迁移用例、TS/Go validator/migration 与 matrix CLI、Publication Schema/四例、
AirPLM 三包/expected/cases/真实资源和 API 占位字节及摘要；旧证据逐字节保留。

严格按 T011 父计划验证 OpenAPI 生成 Go server interface 与 TypeScript client
的最小真实链路；先核对实际目标/验收，不扩成生产服务或 UI。新依赖精确固定，
生成物要可复现、真实编译/类型检查；保留 checkJs/noEmit、真实 go build、源码
发现与缺输入/unowned/错误预期防护。若新建双端行为，用共享用例比较完整结果。
不得把 mock/生成类型当作 ACL、事务并发、持久化幂等或发布原子性通过证据。

保留唯一 Space、同 identity membership/可空单 Primary、保存不产生 Revision、
提审精确 Revision、批准不发布、FAQ/API Project 独立来源/DefinitionRevision、
Audience 与 access 分离、Renderer 不访问 Core DB、Locale/版本/归档/四角色冻结
语义。不混 WorkingCopy/latest、Active 指针和自动激活意图。合同冲突时记录文件、
冲突与影响，暂停受影响实现，不发明产品政策。

执行 T011/PHASE-0 验收和本次根 toolchain:check/lint/test/build/validate-contracts，
记录 cwd、命令、根退出码、失败与未验证项；前轮通过不代替本次运行。实现后先
Review，再单独复核完整差异含新文件、范围、依赖证据、验收和 registry/STATUS/
ADR/Contract 一致性；无第二执行者注明自审，非独立审查，通过才 Done。P0-EXIT
未放行。创建本地 Git 提交，报告精确 SHA/分支/工作区/限制，并依实际候选准备
下一任务提示词（含可复现交付定位），只准备不执行。无 push/发布/部署/远程 Issue/
外部执行模型授权。

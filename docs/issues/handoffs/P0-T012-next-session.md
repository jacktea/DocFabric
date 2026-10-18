# 下一会话提示词 — P0-T012（只准备，不执行）

在 `/Users/xiaogang/github/jacktea/DocFabric` 执行本地 Issue **P0-T012（第一批 PostgreSQL Migration）**，仅此一项。本文件只准备，不执行；新会话须确认明确单项授权，再核对实际 registry、依赖与 PHASE-0 顺序。T011 完成后依赖候选为 T012/T016/T017，优先 T012；候选不是认领，其他 Issue 保持 Planned。

先读 AGENTS.md、README.md、STATUS.md、PLAN.md、docs/issues/README.md、registry、P0-T012、PHASE-0 全部相关验收、ADR 索引与八份正文、最终冻结章节、REVIEW-INDEX/附带纠正、状态矩阵及适用设计页面。设计前置已满足，无需重等审批。依赖以 registry 为准，预期 `[P0-T010]`，同时读取后续 T011 兼容发现；核对 Done 证据后才 Planned → Ready → In Progress，登记 Owner/model、实际 cwd、分支/HEAD/状态。沿用 `codex/p0-t001-workspace`。

T011 实际前置为干净的 `07e5742cb1a14aae2f8c548335f1122bc743df73`（T010）。T011 交付提交可复现定位（自身 SHA 不写入同一提交，精确值见最终回复）：

```sh
git log -1 --format='%H %s' -- docs/issues/handoffs/P0-T012-next-session.md
git status --short --branch
git rev-parse HEAD
node docs/issues/evidence/P0-T011-audit.mjs
```

T011 审计固定实际前置并保护所有历史非本项文件、其他 93 Issue/9 Gate/32 Epic。只在 T012 变更前复跑，不把它的“其他 Issue 不变”当成全局回归。T012 另建自己的固定实际基线审计，不修改旧 audit/commands/evidence，不 reset/覆盖/清理后续工作。

必读 T009/T010/T011 Issue、evidence、commands、audit，真实 api/openapi.yaml（0.2.0）、api/README.md、api/PROTOCOL.md、56 条基础 fixture、140 个协议交换/22 个序列、scripts/openapi-contract.mjs / api-protocol.mjs 及测试、toolchain 和精确 package/lockfile。核对 15 操作（含 Document membership PATCH）、KDoc 外部引用、错误媒体类型/强 ETag/请求头、nullable union、分页与幂等边界。

T011 已生成 Go server/strict interface 与 TS typed fetch client（tools/codegen、backend/internal/coreapi、packages/core-client）。直接 Go 生成 KDoc `$defs` 报 unexpected reference depth；临时引用展开保留断言并有完整逆变换比较，正式合同未改。生成物不手改，`pnpm codegen` 更新、`pnpm codegen:check` 比较；manifest 记录输入摘要。Go runtime/nullable、generator 和 TS/JSON declaration 依赖已精确固定。158 个完整交换只证明 fixture-only HTTP transport 与生成类型/序列化兼容，**不证明** ACL、归档拒绝、真实事务并发、持久化幂等或发布原子性。默认 Go binding 错误是 text/plain 400；业务服务须在权限 masking 后适配正式 problem+json 和 428 等协议，不能直接复用 probe 当生产实现。

T010 并发语义必须保持：PUT draft 的 If-Match 唯一替代原 expectedWorkingCopyVersion 正文，ETag 精确对应同一 workingCopyVersion；POST Revision 的 expectedWorkingCopyVersion 仍是同一未加引号 draft token，不对 Revision collection 错用 draft If-Match。expectedApprovedRevision 只用于比较；HTTP 条件失败 412，批准/精确保存版本业务冲突 409 DOCUMENT_CONFLICT，缺 If-Match 428。未授权/不可见/归档分别 403/404/409，先权限 masking 后冲突，不泄露最新 WorkingCopy/精确批准基准。Cursor 是权限绑定快照遍历；四类 POST 幂等键有 24 小时成功重放与当前授权重验。

读取 T003/004 及后续 Gemini 4 Argon (High) 独立复核，T005 review-fixes、T006～011 交付与证据。T001/002、T005 修正及 T006～011 为自审，非独立审查。保留所有旧证据字节，以及 KDoc Schema/README/MIGRATION/examples、49 fixture/三份诊断回归、23 迁移用例、TS/Go validator/migration 与 matrix CLI、Publication Schema/四例、AirPLM 三包/expected/cases/真实资源/API 占位字节与摘要、完整 OpenAPI/协议与生成链路。

严格按 T012 与 PHASE-0 父计划逐项核对首批表、字段、关系、版本/Locale/并发与默认角色边界，不凭摘要漏掉父计划清单。先检查 PostgreSQL 与迁移工具的实际可用性，选择并精确固定所需新依赖。必须在真实空 PostgreSQL 数据库按序执行 migration smoke test、记录版本；隔离测试库，记录数据库准备、执行命令与退出码。若环境不可用如实记未验证并处理阻塞，不能以静态 SQL/mock/目录存在标 Done。T013 承接的数据约束按父计划划界，不借机实现服务/UI/发布或未授权任务；发现与正式合同冲突时记录文件、冲突和影响，暂停受影响部分，不发明产品政策。

保持唯一 Space、同 identity membership/可空单 Primary、WorkingCopy 保存不产生 Revision、提审固定精确 Revision、批准不发布、FAQ/API Project 独立来源/DefinitionRevision、Audience 与 access 分离、Renderer 不访问 Core DB、Locale/产品版本/归档/四角色冻结语义；不混 WorkingCopy/latest、Active 指针与自动激活意图。关系设计保留 Snippet 精确历史修订和 Asset 历史版本，不覆盖旧 Publication 依赖。

执行 T012/PHASE-0 验收和本次根 toolchain:check/lint/test/build/validate-contracts（含 codegen drift），记录 cwd、命令、根退出码、失败与未验证项。保持 checkJs/noEmit、真实 go build/TS 编译、源码发现与缺输入/unowned/错误预期防护。实现后先 Review，再单独复核完整差异含新文件、范围、依赖证据、验收与 registry/STATUS/ADR/Contract 一致性；无第二执行者注明自审，非独立审查，通过才 Done。P0-EXIT 未放行。创建本地 Git 提交并报告精确 SHA/分支/工作区/限制；按实际候选准备下一任务提示词（含可复现交付定位），只准备不执行。无 push/发布/部署/远程 Issue/外部执行模型授权。

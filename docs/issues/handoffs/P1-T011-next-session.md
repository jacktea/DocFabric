# 下一会话提示词 — P1-T011（仅准备，不自动执行）

在 `/Users/xiaogang/github/jacktea/DocFabric` 只执行 **P1-T011 — 核心变更事件与审计边界**。
本提示词供下一会话获用户授权后执行；不启动其他 Issue，不推送、合并或部署。
继续使用 `codex/phase-1-knowledge-core`，保留已有修改。

## 必须读取与实际基线

读取 AGENTS.md、README.md、STATUS.md、PLAN.md Phase 1、docs/issues/README.md、
registry.json、phase-1/README.md、P1-T011.md。核实 P0-EXIT / P1-T001 / T002 /
T006 / T007 / T008 / T009 / T010 的 Done 与实际验收证据，不把自审当独立审查。
正式 OpenAPI 当前 0.11.0（28 路径 / 49 操作）、PROTOCOL、158 cases / 406 exchanges /
39 sequences、生成 Go/TS 和 codegen 文档、全部 ADR（重点 002/003/004/010/011/
015/016/017/018）。读取全部 14 个迁移、manifest、README、现有 core 各写操作、
身份/权限、storage、server、Worker、Docker/环境配置及十套真实集成。
读取最终 APPROVED 设计决定、REVIEW-INDEX 和 STATE-ACCEPTANCE-MATRIX；本项不交付完整 UI。

P1-T008 从实际 fde271ced6ef59fdb74fecc0a57d4685f45e1f6d 开工；实现候选
157993a5ca09fe5864749c4901a53ee49485329f，单独自审修正
55654e80949ac45e4702a3eba4d8a6c6524f153e（旧 Snippet 修订无需新草稿即可读取、
正式响应批准配对与来源/Revision 元组约束）。随后有状态/证据/本交接收尾提交。
**不要把这些旧提交当成开工 HEAD**，现场读取并固定实际开工 SHA 建 T011 新审计：

```sh
git status --short --branch
git rev-parse HEAD
git log -1 --format='%H %s' -- backend/internal/core/snippets.go
node docs/issues/evidence/P1-T008-audit.mjs
```

main/origin/main/P0 分支应仍为 ccd4c73cfead70bde532e6acd03796dc5267a6e3；Phase 1 仅本地。
保护旧审计/证据、其余 Issue/Gate、十四旧迁移及历史 fixture 文本。依赖与规格复核后，
Planned → Ready → In Progress，登记 Owner/model/cwd/实际 SHA。只认领 T011。

## 当前交付与本项范围

T008 已交付 Project 级 Snippet 独立草稿、不可变精确修订、显式批准/归档与权限过滤的
消费者直接引用位置。消费者创建/保存/修订/提审/批准校验同 Project、同 Locale、精确已
批准 snippetRef；新批准不传播，显式升级只改 WorkingCopy 并重新提审。旧 Revision/
Publication 保持精确引用；归档 Snippet 的历史已批准引用仍可读/有效。无翻译创建、
Snippet pending/return 完整流程、FAQ/Publication/传递解析器或完整 UI。
T007 的不可变 Asset 字节仍在 S3 兼容存储（本地 RustFS）；批准不发布。

现有 outbox_events 与 P0-T015 Worker 仅提供领取/成功/失败/重试/死信/并发边界：
唯一成功 handler 为 outbox.probe，未知业务类型真实失败。**尚无核心业务 producer/
消费者或正式业务事件契约**。不要把旧 probe 或 outbox 行存在当业务集成完成。

本项只将实际内容/授权/归档等核心变更按 Issue 范围接入既有 Outbox，记录关键操作审计
上下文，明确重复消费/重试/责任边界。先核对并补正式事件与审计契约、事件身份/版本/
actor/目标/发生时间语义、现有 Worker 的注册行为及必要 forward migration，再实现；
不以私有进程内格式、mock 或预写成功记录绕过正式交付。业务 mutation、相应事件和审计
必须同事务；失败/回滚不能残留伪成功事件。幂等成功重放和被拒绝的写不能制造重复业务变更。
事件只携带后续重建需要的 identity/精确版本信息，不把敏感正文或权限标签当公开数据。
沿现有 ADR-010 权限链与归档规则，不发明新的治理权限、发布状态或业务事件平台。
不做完整搜索索引器、Site Builder、发布/激活、AI/协同或 exactly-once 保证。
如需未冻结业务规则，记录具体文件/冲突/影响并暂停受影响实现，可继续不受影响范围。

T007 已记录其他既有列表的区域排序问题；新 Snippet 列表已用 COLLATE "C"。
其余列表修正由 T012 联合验收判定，不借此重构。

## 验收、本地交付与下一项

保留十套真实 PostgreSQL + HTTP **1113 响应**（含 RustFS Assets 回归）、14 迁移 /
42 表和旧合同/fixture。新增事件/审计契约、表或 handler 时同步所有显式清单/计数。
用真实库和 HTTP 证明业务提交/事件/审计原子性、后置故障回滚、重复请求/投递、权限/
归档事件、actor 来源、Worker 未注册类型与重试/死信；不以离线 fixture 代替集成。
明确任何外部副作用的 at-least-once 与消费者去重边界，不把并发 claim 恰好一次样本升级为
全链路 exactly-once。

执行 pnpm toolchain:check/lint/test/build/validate-contracts/codegen:check、
core:integration、`PGDATABASE=docfabric_migration_smoke pnpm db:smoke`、
db:constraints、server:smoke、worker:smoke；仅临时库和隔离容器。记录 cwd/命令/退出码/
结果/失败修复/证据，环境缺失记未验证。实现后先 Review、本地候选提交，再单独自审
（注明非独立审查）或独立复核，修正并复验后才能 Done。同步本 Issue Execution Record、
registry、STATUS、ADR/Contract/fixture。只本地提交，报告实际 SHA。
完成后复核下一候选（通常 P1-T012）的全部依赖并提供可复制新会话提示词，只准备、不自动执行。

# 下一会话提示词 — P1-EXIT（仅准备，不自动执行）

在 `/Users/xiaogang/github/jacktea/DocFabric` 只执行 **P1-EXIT — Knowledge Core Exit 单独门禁判定**。
本提示词在用户授权后执行；不自动启动 Phase 2，不推送、合并或部署，不调用外部执行模型。
继续使用 `codex/phase-1-knowledge-core`，保护已有修改与历史证据。

## 必须读取与当前基线

读取 AGENTS.md、README.md、STATUS.md、PLAN.md Phase 1/2、
docs/issues/README.md、registry.json、GATES.md P0-EXIT/P1-EXIT、phase-1/README.md。
逐项复核 P1-T001～T012 的 Done、实际实现/证据和审查类型；自审不能称独立审查。
重点读取 T012 证据矩阵、命令账目、自审和固定基线审计，以及 T011 事件/审计边界。
若 T012 尚未 Done 或其自审不通过，先报告具体缺口，不把前置 Review 当成 Done。
目前 P1-EXIT 保持 Planned/unowned；依赖与规格现场复核后才 Planned → Ready → In Progress。

先检查实际状态，固定本轮实际 SHA，不把 T012 的开工基线当成开工 HEAD：

```sh
git status --short --branch
git rev-parse HEAD
git log -4 --oneline
node docs/issues/evidence/P1-T012-audit.mjs
```

T012 实际干净开工基线为 `a4b38f8c5e66b77979659e43474d374f421929db`；
实现候选 `55e51e0edcd2b97238eb9bfce852ca213170f62d`，单独同模型自审/交接修正
`30f7e9bda5a68836609acffe3c42313464698f34`，随后还有状态/证据收尾提交。
这些是审计指针；下一会话必须现场固定实际 HEAD。
main/origin/main/P0 分支仍应为 `ccd4c73cfead70bde532e6acd03796dc5267a6e3`。
保护旧审计、证据、其他 Issue/Gate、十五迁移与全部历史契约；Gate 新审计使用现场 HEAD，
不要改写 T012/旧审计以适应下一任务。

## 退出判定范围

以 GATES.md P1-EXIT 和 PLAN.md Phase 1 验收结果为正式准绳，逐项判定：

1. 真实 API 项目/空间/文档保存、精确提审/批准/退回、历史和资源管理。
2. 四角色、继承/Document custom 直接授权、并发、Project/Space 归档、未来默认版本、
   Asset 旧版本与 AltText、Snippet 精确批准与显式升级重新提审的正反例。
3. 正式 Contract/fixture 与服务一致，无完整 UI、发布、搜索或全部 V1 完成的越界声明。

当前 OpenAPI **0.11.0 / 28 路径 / 49 操作**，**158 cases / 406 exchanges / 39 sequences**；
**15 迁移 / 43 表**。T012 十二套真实 PostgreSQL/HTTP/RustFS 验证 **1260 条响应**
（旧十一套 1140 保留 + 联合 120），**477 条 Core 事件/配对审计**，18 来源/24 写操作。
实测条数可随合法场景增长，不能删旧断言凑数。四类列表已用 COLLATE "C" 修正原区域排序
偏差；联合测试刻意以 Z/a 身份证明首页及跨实例 cursor 续页的 ASCII 顺序。

保持全部冻结语义：WorkingCopy 保存不生成 Revision，审核精确快照、批准不发布，
Snippet 新批准不传播消费者；KDoc image 仅 identity/AltText，Publication 精确 Asset 版本
解析属于 Phase 3，不能虚构 KDoc version 字段或声称旧 Publication 已运行验证。
Worker 生产注册表仍仅 outbox.probe；真实 Core 事件失败/退避/死信是当前正确边界，
不可添加只确认成功的假消费者。独立 SQL sink 仅测试重投去重，不是索引器。

Gate 若发现真实缺口，应记录文件/合同条款/影响/恢复条件，并保持未放行；
不自行发明翻译、治理、发布或恢复规则。必要修复限门禁发现的相关缺口。

## 验证、审查与本地交付

在隔离数据库/容器执行并记录 cwd、命令、退出码、结果、失败修复及证据：
`pnpm toolchain:check`、`lint`、`test`、`build`、`validate-contracts`、`codegen:check`、
`core:integration`、`PGDATABASE=docfabric_migration_smoke pnpm db:smoke`、`db:constraints`、
`server:smoke`、`worker:smoke`，以及 Gate 认为必要的逐项补证。根 test 的 fixture/跳过项
不能替代真实运行。既有本地证据不冒充新 HEAD 的远端 CI；本项没有推送/远端 CI 授权。

先 Review 与本地候选提交，再单独自审（注明非独立审查）或独立复核。
逐项通过后才更新本 Gate 的 GATES Evidence Record、registry、STATUS；未通过须诚实保留
未验证/阻塞项，不能因所有 Issue Done 或测试目录存在自动放行。
只本地提交，报告实际 SHA。完成后复核 Phase 2 前置与 outline 规格，提供可复制新会话
提示词，仅准备下一明确任务，不认领、不自动执行。

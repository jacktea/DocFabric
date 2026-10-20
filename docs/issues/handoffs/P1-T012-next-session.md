# 下一会话提示词 — P1-T012（仅准备，不自动执行）

在 `/Users/xiaogang/github/jacktea/DocFabric` 只执行 **P1-T012 — Knowledge Core API 联合验收**。
本提示词供下一会话获用户授权后执行；不启动其他 Issue 或自动放行 Gate，不推送、合并或部署。
继续使用 `codex/phase-1-knowledge-core`，保留已有修改；不得调用外部执行模型。

## 必须读取与实际基线

读取 AGENTS.md、README.md、STATUS.md、PLAN.md Phase 1、docs/issues/README.md、
registry.json、GATES.md 的 P0-EXIT / P1-EXIT、phase-1/README.md、P1-T012.md。
逐项复核 P0-EXIT 与 P1-T002～T011 的 Done 和实际交付证据，连同传递依赖 T001；
自审不可说成独立审查。T011 收尾时已复核上述依赖，T012 仍为 Planned/unowned。
现场再次检查后才 Planned → Ready → In Progress，登记 Owner/model/cwd/实际 HEAD。

读取全部正式 ADR（重点 002/003/004/010～019）、OpenAPI 0.11.0（28 路径 / 49 操作）、
PROTOCOL、158 cases / 406 exchanges / 39 sequences、生成 Go/TS/codegen 文档、
KDoc/Publication Schema 与引用 fixture、全部十五迁移/manifest/README、实际 Core 写操作/
授权/存储/Server/Worker、Docker 与环境配置、十一套真实集成。
读取 APPROVED 最终设计决定、REVIEW-INDEX、STATE-ACCEPTANCE-MATRIX 和 T012 关联原型
（文档管理、修订审阅与差异及本地纠正），但本项不交付完整 UI。

T011 从实际 `ecacad5f47c1a0229827740e09e35238375ea4d7` 开工，实现候选
`fb3d52eedb83ad766d7bab085b6de0421e9fcd8b`；单独同模型自审记录/运行说明修正
`271ccee6ffe8e92421976dc73fd7c5821b9ed5f7`，随后有状态/证据/本交接收尾提交。
**这些是审计指针，不是下一会话开工 HEAD**。现场固定实际 SHA 建 T012 新审计：

```sh
git status --short --branch
git rev-parse HEAD
git log -1 --format='%H %s' -- backend/migrations/0015_core_change_audit.sql
node docs/issues/evidence/P1-T011-audit.mjs
```

main/origin/main/P0 分支仍应是 `ccd4c73cfead70bde532e6acd03796dc5267a6e3`，Phase 1 仅本地。
保护旧审计/证据、其他 Issue/Gate、十五旧迁移、HTTP fixture 与生成合同；新变更使用本项
实际基线，不修改旧审计以使其适应后续任务。仅认领 T012，不自动遍历 Backlog。

## 当前交付与联合验收范围

现有闭环包括组织/Project 身份、四角色/有效权限、双归档、Collection 结构及同 Space
membership、产品版本未来默认值、Document/Locale 元数据、WorkingCopy 条件完整保存、
不可变精确 Revision 与提交/批准/退回/Locale 归档、真实 RustFS Asset 不可变版本，以及
Project Snippet 独立草稿/精确修订/批准/归档/权限过滤消费者位置与显式升级重新提审。
Document custom 权限只用直接 Document grants（普通成员不继承上级 read/edit/review），
Project administrator 保留治理；Organization role 不自动取得 Project 准入。
WorkingCopy 保存不生成 Revision，批准不发布；Snippet 新批准不传播到旧消费者。
Asset 旧版本、历史 Revision 与 Publication 精确引用不改写。

T011 的正式内部契约为 `api/events/` Core Events V1 / ADR-019：18 类业务表来源、24 个写
操作，同事务 Outbox + `core_change_audit`，服务端凭证 actor/operation/mutation ID，payload
只有私有 identity/精确版本，不含正文、标题、Audience、role/mode 值、review reason 或凭证。
一次请求可以有多个事件；逐事件去重，不按 mutation ID 去重。回滚/拒绝/幂等成功重放不产生
伪成功变更；任意外部副作用仍是 at-least-once。可信直接 SQL 无 Core context 不属于该
producer，不承诺通用数据库审计或 owner 级防篡改。

**Worker 仍只注册 `outbox.probe`**。真实 `core.change.v1` 未注册时失败/退避/死信是正确边界，
不得加“只确认成功”的假消费者。测试中独立提交 SQL sink 仅证明重投去重，不是生产索引器。
未来多消费者 fan-out/checkpoint、过期任务/权限撤销处理与搜索/构建/发布尚未实现。

本项将现有模块组合为可复验真实 API 场景：创建 Project/Space/Document，保存 KDoc、精确
修订、提审批准/退回、不可变历史、Asset/Snippet/产品版本、权限/归档/并发/事务事件联合
验证。用真实服务/数据库/对象存储，不以 mock 或离线 fixture 代替集成。按 P1-EXIT 条件
汇总阶段退出证据供 Gate 单独判定；不因 T012 文档/目录/测试存在就自动放行。

T007 已记录其他既有列表受数据库区域排序影响；Snippet 列表已用 COLLATE "C"。
本项按正式排序合同在联合验收中判定，若发现真实失败可作必要相关修复，不借机重构。
缺失或冲突必须指明实际文件、合同条款与影响；不自行发明翻译、治理、发布、归档恢复规则。

## 验收、审查与本地交付

保留十一套真实集成 **1140 HTTP 响应**（原十套 1113 保留）、**391 事件/配对审计**的
现有证据，十五迁移 / 43 表和全部历史契约。具体实时条数随合法联合场景增长，须记录实测；
不要为了凑固定数量改变或删除既有断言。新增正式契约/迁移/场景时同步所有显式清单/计数。
真实 HTTP/数据库/对象存储须证明权限拒绝/同形隐藏、并发胜负、重试/幂等、版本与引用、
默认值/归档、业务/事件/审计回滚；截图/fixture 不能证明这些性质。

执行并记录 cwd/命令/退出码/实际结果/失败修复/证据路径：
`pnpm toolchain:check`、`lint`、`test`、`build`、`validate-contracts`、`codegen:check`、
`core:integration`、`PGDATABASE=docfabric_migration_smoke pnpm db:smoke`、`db:constraints`、
`server:smoke`、`worker:smoke`，加本项联合场景。仅临时库与隔离容器；工具/环境缺失须记未验证。
根 test 有 fixture/跳过的 DB suite，不能当真实数据库集成。长工具调用合理留预算，超时不能写通过。

先 Review 与本地候选提交，再单独自审（注明非独立审查）或独立复核；修正并复验后才能
Done。同步 T012 Execution Record、registry.json、STATUS、契约/ADR/fixture（如涉及）。
只本地提交并报告实际 SHA，不发布、不推送、不合并、不自动执行下一任务。完成后逐项复核
下一候选（通常为 P1-EXIT 的独立 Gate 判定）的资格，提供可复制新会话提示词，只准备。

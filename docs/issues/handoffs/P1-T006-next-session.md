# 下一会话提示词 — P1-T006（仅准备，不自动执行）

在 `/Users/xiaogang/github/jacktea/DocFabric` 只执行 **P1-T006 — 精确 Revision 提审与批准/退回**。
不启动其他 Issue，不推送、合并或部署。继续使用 `codex/phase-1-knowledge-core`。
本文仅准备交接，收到该任务的执行授权后再认领；必须现场核实 T005 已 Done。

## 必须读取与开工基线

读取 AGENTS.md、README.md、STATUS.md、PLAN.md Phase 1、docs/issues/README.md、
registry.json、phase-1/README.md、P1-T006.md；复核 P0-EXIT / P1-T005 / P1-T010
Done 及实际验收证据。重点读取 P1-T005.md、P1-T005-commands.json、
P1-T005-audit.mjs、ADR-015，以及 T010 的 Document 例外决策。
读取全部 ADR（重点 004/006/008/010/012/013/014/015）、正式 OpenAPI **0.8.0**、
api/PROTOCOL.md、api/README.md、102 fixture / 249 协议交换 / 28 序列；
backend/migrations/manifest.json、0001～0011 和 README；core 的 projects、
permissions、permissions_guard、projects_http、collections、documents、versions、
working_copies、kdoc validator/生成 Schema，真实 server 路由和七套 integration tests，
生成 coreapi / core-client、codegen 文档。不要改旧审计固定断言以适应新状态。

T005 从干净实际基线 `7f021e78a1f24aab126a1192c3b27de67c2b211e` 开工；
实现候选 `5de4201ab029643457229d5f34e65c95b4ac924d` 之后还有收尾本地提交，
下一会话不得拿此基线或实现候选当作最新 HEAD。记录以下实际输出：

```sh
git status --short --branch
git rev-parse HEAD
git log -1 --format='%H %s' -- backend/internal/core/working_copies.go
node docs/issues/evidence/P1-T005-audit.mjs
```

main / origin/main / codex/p0-t001-workspace 应仍固定
`ccd4c73cfead70bde532e6acd03796dc5267a6e3`；Phase 1 改动仅本地。
保留已有修改；建立固定实际开工 HEAD 的 T006 自己的审计，不重写历史。
依赖和阶段前置门禁满足后 Planned → Ready → In Progress，登记 Owner/model/cwd/实际 SHA。

产品依据：最终 APPROVED 决定、REVIEW-INDEX、STATE-ACCEPTANCE-MATRIX、精确修订审核
原型 `8dc9c4d65ee340aaa13d9ce165f2ce5e`、Editor V2 五条修正与冲突本地纠正。
没有 UI 授权，原型只约束业务语义。

## 当前交付与目标范围

T005 已实现 GET/PUT draft：完整 title/Audience/显式适用版本/KDoc 替换，
同 Document/Locale/actor 的 opaque token、强 ETag/If-Match、required nullable
expectedApprovedRevision、412 优先于 409、完整授权冲突上下文、正式 KDoc/重复块 ID
与同 Project 唯一版本引用校验、权限撤销/直接例外/归档冻结和晚期失败回滚。
保存不建 Revision、不更新编校指针、不批准或发布。T004 的 metadata ETag 与列表快照
语义已同步。最终七套真实集成 706 条响应（原六套 590 保留），根检查和全部 smoke 通过；
11 迁移 / 32 表，OpenAPI/旧 fixture/生成物保持不变。同模型自审，非独立审查。

**令牌集成要点：** document_working_copies.version 是随机存储 nonce，
workingCopyVersion 是 draftRepresentation 按完整表示 + principal/effective role 派生的
wire token。POST Revision 的 expectedWorkingCopyVersion 必须是这一个未加引号的
wire token；在同事务复用表示 helper 比较，并将它原样写进
source_working_copy_version。不能直接拿 nonce 与请求比较，不能使用另一个 metadata
ETag，也不能用批准号替代。未来多人读取同草稿的表示 token 按 actor 隔离。

**批准变化：** forward 0011 在 document_variants.approved_revision 实际变化时
轮换草稿 nonce 与 Document metadata_version，包含 1→2→1；no-op 不轮换。
不要重复发明绕过触发器的上下文缓存。T005 的额外 fr Locale、两个 Revision 和批准指针
变更只是显式 SQL 测试种子，不是已实现的审核或翻译创建接口。

实现合同已有的 POST/GET `/documents/{id}/revisions?locale=...`：
POST 从已保存草稿固定完整不可变快照，不接受未保存正文；绑定精确 Document/Locale/
wire saved token/批准基准，不发布。沿正式协议持久幂等 24h、精确成功重放、授权与归档
复查、失败不耗 key；分页按精确修订号与 15m 权限 generation 快照规则执行。
旧 SQL 约束要求每 Document/Locale 单调分配 Revision，正文不可普通 UPDATE/DELETE。

Issue 同时要求提交审核、按精确目标批准/退回、退回理由和过期上下文校验。
**现有 OpenAPI 没有这些动作端点或完整审核决定持久合同。** 开工先核实准确缺口；
按本项授权先扩展正式 OpenAPI/fixture/ADR/必要前向迁移与生成，再实现，
不以临时私有 DTO、mock 或仅改 editorial_state 冒充正式业务完成。不要替用户重开
冻结语义：审核固定精确 Revision，批准仅赋予未来发布解析资格，不能改写旧 Revision、
自动构建/激活 Site，API 定义不套文档审核。若发现冻结依据相互冲突，记录来源与影响并
暂停受影响部分；继续不受影响的授权工作。

沿 ADR-010 Document 例外链与四角色 action 校验，不以 Owner/Audience/Collection/
Organization 角色当 Project grant。无权/缺失/跨 Project/Locale 同形隐藏，错误不得泄露
草稿/修订正文/标题/计数。Project/Space 归档冻结相应写入；真实审核目标过期不可批准
另一份内容。不要自行扩大到 UI、Asset/Snippet、翻译创建、Owner 更新、发布或搜索。

## 验证与本地交付

实际 PostgreSQL/HTTP 验证：精确保存版本快照与后续草稿独立、单调并发分配、稳定历史
与精确筛选、幂等同体重放/换体拒绝/跨实例/晚期回滚、授权和归档、过期 token/批准基准、
完整冲突 payload、所有合法/非法编校转换、退回理由、精确审核与过期拒绝、批准不发布、
批准后 draft 和 metadata token 更新、旧历史不可变。不得以 SQL seed 替代范围内的
正式 HTTP 审核动作验收。保留七套 706 条真实响应回归；离线 mock 不替代集成。

执行 pnpm toolchain:check/lint/test/build/validate-contracts/codegen:check、
core:integration、`PGDATABASE=docfabric_migration_smoke pnpm db:smoke`、
db:constraints、server:smoke、worker:smoke。新增合同/迁移时同步全部显式清单/计数；
迁移 smoke 只用临时库，不用应用库。记录实际 cwd、命令、退出码、失败/修复与证据路径。
工具超时或未报告结果不能计作通过，必要时单独补跑。

实现后先 Review，再单独同模型自审或独立复核（如实注明），通过才 Done。
同步本项 Execution Record、registry、STATUS、ADR/合同/fixture，固定实际基线保护所有
其他 Issue/Gate/历史审计与迁移。只本地提交并报告实际 SHA；不推送/合并/部署。
结束后复核依赖选择下一候选，提供可复制新会话提示词，只准备、不自动执行。

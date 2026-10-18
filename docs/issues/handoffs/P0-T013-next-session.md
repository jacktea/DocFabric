# 下一会话提示词 — P0-T013（只准备，不执行）

在 `/Users/xiaogang/github/jacktea/DocFabric` 执行本地 Issue **P0-T013（数据约束）**，仅此一项。
本文件只准备，不执行；新会话须确认明确单项授权，再核对实际 registry、依赖及 PHASE-0 顺序。
T012 完成后依赖候选为 T013/T016/T017/T018，优先 T013；其他 Issue 保持 Planned，无自动认领。

先读 AGENTS.md、README.md、STATUS.md、PLAN.md、docs/issues/README.md、registry、P0-T013、
PHASE-0 全部相关验收、ADR 索引及八份正文、最终冻结章节、REVIEW-INDEX/附带纠正、状态矩阵及
适用设计页面。设计前置已满足，无需重等审批。依赖以 registry 为准，预期 `[P0-T012]`。
核对 Done 证据后才 Planned → Ready → In Progress，登记 Owner/model、实际 cwd、分支/HEAD/状态，
沿用 `codex/p0-t001-workspace`。

T012 实际前置为干净的 `e41e5b7f803834efde7c4ed6a243e891f772e378`（T011）。
T012 初次交付提交为 `7d87ef08a80c5c70562cc61bcdf6e9338b154ef8`，随后附有 P0-T006～P0-T012 独立复核修正提交（自身 SHA 不写入同一提交，精确值见最终回复）：

```sh
git log -1 --format='%H %s' -- docs/issues/handoffs/P0-T013-next-session.md
git status --short --branch
git rev-parse HEAD
node docs/issues/evidence/P0-T012-audit.mjs
```

T012 审计固定实际前置并保护历史非本项文件及其他 93 Issue/9 Gate/32 Epic；只在 T013 变更前复跑，
不要把旧审计的“其他 Issue 不变”当成后续全局回归。T013 另建自己的固定实际基线审计。
保留全部旧 audit/commands/evidence 字节；不 reset、覆盖或清理其他任务工作。

必读 T009～T012 Issue/evidence/commands/audit、backend/migrations/README.md、两条 SQL 与 manifest、
scripts/db-migrate.mjs、db-migrate.test.mjs、db-smoke.mjs、toolchain 及精确 package/lockfile。
迁移已有父计划 16 张核心表、3 张直接角色输入表及 schema_migrations，使用现有 Docker 内 PostgreSQL/psql
17.2，镜像固定摘要，无新 npm/Go 依赖。`0001_core.sql` 中 `snippet_revisions` 主键已按独立复核修正为
`PRIMARY KEY (snippet_id, revision_no, locale)`，对齐 Publication `(snippetId, revision, locale)` 同修订多语言快照契约。
`pnpm db:smoke` 隔离容器无网络/host port/host mount，finally
删除容器和匿名卷；等待最终 TCP 服务，避免初始化临时服务竞态。`pnpm db:migrate` 可按说明用于
独立测试库。Migration runner 有事务/锁、顺序/输入归属、已应用前缀摘要校验，不自动 down/reset。
新变更以追加有序 migration（如 `0003_*.sql`）为主，不改写已交付迁移绕过摘要检查；T013 需测试从空库和 T012 升级路径。

T012 真实库证据包含空库/两条版本/20 表、重跑、漂移拒绝、失败 DDL 回滚、正式 KDoc round trip、
保存不自动生成 Revision、精确 review FK、默认版本变更不迁移既有快照、Asset 历史保留及同修订多语言 Snippet 历史保留与重复拒绝。
它**不证明**不可变 UPDATE/DELETE 防护、单调分配、ACL、归档拒绝、运行时并发、持久化幂等或发布原子性。

严格按 T013 与 PHASE-0 清单验证：Organization/Project 归属、唯一 Space、同 identity 同 Space membership、
可空单 Primary、Document/Locale 唯一、`document_revisions` 与 `snippet_revisions` 的 `revision_no` 单调唯一、
`document_variants` 状态与 `approved_revision`/`review_revision` 一致性（如 `in_review` 须有 `review_revision`，`approved` 须有 `approved_revision`）、
普通 UPDATE/DELETE 不篡改 `document_revisions` / `snippet_revisions` / `asset_versions` 已固定历史正文或元数据、
WorkingCopy `version` 乐观并发、Asset 历史版本保留与 Snippet `(snippet_id, revision_no, locale)` 精确历史/不可变正文。必要最小数据访问层可纳入，
不要实现业务服务/UI/完整发布。角色仅管理员/编辑者/审核者/查看者；direct grant 不是 effective permission，
Organization 角色不直接当作 Project 权限；继承/例外/最后管理员等服务策略尚待 Phase 1，不能自行发明。
JSONB applicable version 数组的唯一性/同 Project 存在性和 KDoc 引用语义要明确数据库/服务归属；
当前 JSONB object/array CHECK 不等于正式 Schema 或业务验证。Locale 生产端正规化按正式合同。

必读真实 OpenAPI 0.2.0、api/README.md、PROTOCOL.md、56 基础 fixture、140 协议交换/22 序列、
scripts/openapi-contract.mjs/api-protocol.mjs 及测试。T011 Go/TS 生成接口与 158 fixture-only HTTP 交换
不是生产服务。默认 Go binding 是 text/plain 400，业务仍须权限 masking 后适配 problem+json/428。
PUT draft 的 If-Match 唯一替代旧 expectedWorkingCopyVersion 正文；ETag 精确引用同一 opaque version。
POST Revision 用同一未加引号 token，不对 Revision collection 错用 draft If-Match。
批准基准仅比较；412 条件失败、409 业务比较、428 缺条件，401/403/404 先鉴权/遮蔽/归档后条件与冲突。
Cursor 为权限绑定快照；四类 POST 24 小时成功重放/当前授权重验仍是服务事务义务。

保留 KDoc Schema/README/MIGRATION/examples、49 validator fixture/三份诊断回归、23 migration cases、
TS/Go validator/migration/matrix CLI、Publication Schema/四例、AirPLM 三包/expected/cases/真实资源摘要、
完整 OpenAPI 与生成链。生成物不手改，用 pnpm codegen/codegen:check；root package 摘要属于输入，
T012 仅由正常 codegen 更新该摘要，接口代码和依赖锁未变。T003/004 及 T006～012 均已在自审后经
Gemini 4 Argon (High) 独立复核；T001/002 与 T005 修正为自审，非独立审查。

保持 WorkingCopy 保存不生成 Revision、提审固定精确 Revision、批准不发布、FAQ/API Project 独立来源与
DefinitionRevision、Audience/access 分离、Renderer 不访问 Core DB、Locale/产品版本/归档冻结语义；
不把 Active 指针与自动激活意图混合，不覆盖旧 Publication 固定的 Snippet/Asset 依赖。
发现正式合同冲突，记录文件/冲突/影响并暂停受影响实现，不自行制定产品政策。

执行真实隔离 PostgreSQL 约束正反例和升级验收，记录数据库准备、命令、版本、cwd 与根退出码。
执行本次根 toolchain:check/lint/test/build/validate-contracts（含 codegen drift），不能以静态 SQL/mock
或目录存在代替真实运行。保持 checkJs/noEmit、真实 Go build/TS 编译、源码发现与缺输入/unowned/错误预期保护。
完成后先 Review，再单独自审完整差异含新文件、范围、依赖证据、验收与 registry/STATUS/ADR/Contract 一致性，
注明自审非独立审查，通过才 Done。P0-EXIT 未放行。创建本地提交，报告精确 SHA/分支/工作区/限制；
按实际候选准备下一任务提示词（含可复现定位），只准备不执行。无 push/发布/部署/远程 Issue/外部模型授权。

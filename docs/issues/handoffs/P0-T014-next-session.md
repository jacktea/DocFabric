# 下一会话提示词 — P0-T014（只准备，不执行）

在 `/Users/xiaogang/github/jacktea/DocFabric` 执行本地 Issue **P0-T014（Go Server Skeleton）**，仅此一项。
本文件只准备，不执行；新会话须确认明确单项授权，再核对实际 registry、依赖及 PHASE-0 顺序。
T013 完成后依赖候选为 T014/T015/T016/T017/T018，优先 T014；其他 Issue 保持 Planned，无自动认领。

先读 AGENTS.md、README.md、STATUS.md、PLAN.md、docs/issues/README.md、registry、P0-T014、
PHASE-0 全部相关验收、ADR 索引及八份正文、最终冻结章节、REVIEW-INDEX/附带纠正、状态矩阵及
适用设计页面。设计前置已满足，无需重等审批。依赖以 registry 为准，预期 `[P0-T011, P0-T013]`。
核对 Done 证据后才 Planned → Ready → In Progress，登记 Owner/model、实际 cwd、分支/HEAD/状态，
沿用 `codex/p0-t001-workspace`。

T013 实际前置为干净的 `f2cd1bea77a3ff736b4982e19b5498044485ebd3`（T012 复核修正提交）。
T013 交付为单个本地提交（自身 SHA 不写入同一提交，精确值见最终回复）：

```sh
git log -1 --format='%H %s' -- docs/issues/evidence/P0-T013.md
git status --short --branch
git rev-parse HEAD
node docs/issues/evidence/P0-T013-audit.mjs
```

T013 审计固定实际前置并保护历史非本项文件及其他 93 Issue/9 Gate/32 Epic；只在 T014 变更前复跑，
不要把旧审计的“其他 Issue 不变”当成后续全局回归。T014 另建自己的固定实际基线审计。
保留全部旧 audit/commands/evidence 字节；不 reset、覆盖或清理其他任务工作。

必读 T011～T013 Issue/evidence/commands/audit、backend/migrations/README.md、三条 SQL 与 manifest、
scripts/db-migrate.mjs、db-migrate.test.mjs、db-smoke.mjs、db-constraints.mjs、toolchain 及精确
package/lockfile、api/README.md、PROTOCOL.md 与 tools/codegen/README.md。迁移现为 0001/0002/0003
有序三份，`schema_migrations` 摘要固定；0003 交付存储层约束：variant 状态精确目标 CHECK、
document*revisions/asset_versions 普通 UPDATE/DELETE 拒绝、snippet_revisions 不可变正文与终态单向
批准、Document 修订逐 `(document_id, locale)` 恰为 max+1、Snippet 修订 max+1 或当前修订追加 locale。
`pnpm db:smoke`/`pnpm db:constraints` 需 Docker（隔离容器、无网络/端口/挂载、finally 清理）。
新存储变更以追加 `0004*\*.sql` 等有序迁移为主，不得改写已交付迁移绕过摘要校验。

T013 真实库证据覆盖空库与 T012 升级双路径的约束正反例与 WorkingCopy 乐观并发谓词；它**不证明**
有效 ACL/继承/例外、归档写入拒绝、运行时事务并发、token 轮换策略、24 小时持久化幂等、Cursor
权限快照或发布原子性——这些是服务/Phase 1+ 义务，Server 骨架不得声称已实现。

T014 范围：backend/ Go Server 最小入口（config loading、logging、health endpoint、database
connection、graceful shutdown、module skeleton），与 T011 生成的 server strict interface 对齐且可
编译；业务空缺不得伪装成功（默认 text/plain 400 不是业务适配，problem+json/428/权限 masking 后续
任务承接）。数据库连接使用现有迁移后的 PostgreSQL 语义，Renderer 仍不访问 Core DB。配置错误可
诊断；进程正常启动/终止且不泄露连接。实际运行 health 请求与终止场景并记录退出码，不能以静态
编译/mock 代替。无新 npm/Go 依赖时保持 lockfile 原字节；如确需依赖，精确固定版本并说明理由。

保持 WorkingCopy 保存不生成 Revision、提审固定精确 Revision、批准不发布、四类默认角色/direct
grant 非 effective permission、KDoc 为长期领域格式、Locale/产品版本/归档冻结语义。发现正式合同
冲突，记录文件/冲突/影响并暂停受影响实现，不自行制定产品政策。

执行本次根 toolchain:check/lint/test/build/validate-contracts/codegen:check（含 codegen drift）。
完成后先 Review，再单独自审完整差异含新文件、范围、依赖证据、验收与 registry/STATUS/ADR/Contract
一致性，注明自审非独立审查，通过才 Done。P0-EXIT 未放行。创建本地提交，报告精确 SHA/分支/
工作区/限制；按实际候选准备下一任务提示词（含可复现定位），只准备不执行。无 push/发布/部署/
远程 Issue/外部模型授权。

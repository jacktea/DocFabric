# 下一会话提示词 — P0-T015（只准备，不执行）

在 `/Users/xiaogang/github/jacktea/DocFabric` 执行本地 Issue **P0-T015（Worker Skeleton）**，仅此一项。
本文件只准备，不执行；新会话须确认明确单项授权，再核对实际 registry、依赖及 PHASE-0 顺序。
T014 完成后依赖候选为 T015/T016/T017/T018，按 PHASE-0 顺序优先 T015；其他 Issue 保持 Planned，无自动认领。

先读 AGENTS.md、README.md、STATUS.md、PLAN.md、docs/issues/README.md、registry、P0-T015、
PHASE-0 全部相关验收、ADR 索引及八份正文（重点 ADR-002 Worker 为模块化单体执行进程边界）、
最终冻结章节、REVIEW-INDEX/附带纠正、状态矩阵及适用设计页面。设计前置已满足，无需重等审批。
依赖以 registry 为准，预期 `[P0-T013]`。核对 Done 证据后才 Planned → Ready → In Progress，
登记 Owner/model、实际 cwd、分支/HEAD/状态，沿用 `codex/p0-t001-workspace`。

T014 实际前置为干净的 `3a8a0cc0dfaf04cc293f27fc20de83d6bc56e84d`（T013 交付提交）。
T014 交付为单个本地提交（自身 SHA 不写入同一提交，精确值见最终回复）：

```sh
git log -1 --format='%H %s' -- docs/issues/evidence/P0-T014.md
git status --short --branch
git rev-parse HEAD
node docs/issues/evidence/P0-T014-audit.mjs
```

T014 审计固定实际前置并保护历史非本项文件、三份迁移、生成绑定/probe 字节与 pnpm lockfile、
其他 93 Issue/9 Gate/32 Epic；只在 T015 变更前复跑，不要把旧审计的“其他 Issue 不变”当成后续
全局回归。T015 另建自己的固定实际基线审计。保留全部旧 audit/commands/evidence 字节；不 reset、
覆盖或清理其他任务工作。

必读 T011～T014 Issue/evidence/commands/audit、backend/README.md 与 migrations/README.md、
三条 SQL 与 manifest、scripts/db-migrate/db-smoke/db-constraints/server-smoke、toolchain 及
package/lockfile。T014 已交付 `backend/cmd/server` + `internal/server`（config/logging/health/
graceful shutdown）与 `internal/core`（生成 strict interface 全 15 操作如实 501）；backend 已有
精确固定依赖 `github.com/jackc/pgx/v5 v5.11.0`（libpq 环境变量语义，与迁移工具链同变量集），
`pnpm server:smoke` 演示了一次性容器实测模式（唯一差别：发布 127.0.0.1 随机端口供进程 TCP 连接）。

T015 范围：Worker 最小入口与 Outbox 存储操作——以 PostgreSQL `FOR UPDATE SKIP LOCKED` 领取
`outbox_events`（0001 迁移已含 project/aggregate/event/payload 与 retry/processing 字段；先读
实际 DDL，不改写已交付迁移），建立 attempt/last_error 记录、重试上限与失败处理骨架，明确关停
行为；并发 Worker 领取边界要有真实数据库测试，不把锁机制声称为 exactly-once，也不宣称完整
搜索索引器/站点构建器。业务 producer、有效权限与发布归 Phase 1+，不得伪装完成。复用 T014 的
config/logging/shutdown 模式时保持各自进程边界；无新依赖时 go.mod/go.sum 与 pnpm lockfile
保持原字节，如确需依赖精确固定版本并说明理由。

保持 WorkingCopy 保存不生成 Revision、提审固定精确 Revision、批准不发布、四类默认角色/direct
grant 非 effective permission、KDoc 为长期领域格式、Locale/产品版本/归档冻结语义。发现正式合同
冲突，记录文件/冲突/影响并暂停受影响实现，不自行制定产品政策。

执行本次根 toolchain:check/lint/test/build/validate-contracts/codegen:check（含 codegen drift）
及 Issue 指定的真实 Worker 启停/重试/并发 smoke。完成后先 Review，再单独自审完整差异含新文件、
范围、依赖证据、验收与 registry/STATUS/ADR/Contract 一致性，注明自审非独立审查，通过才 Done。
P0-EXIT 未放行。创建本地提交，报告精确 SHA/分支/工作区/限制；按实际候选准备下一任务提示词
（含可复现定位），只准备不执行。无 push/发布/部署/远程 Issue/外部模型授权。
